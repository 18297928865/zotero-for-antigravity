/**
 * Zotero for Antigravity - Bidirectional Zero-AI Local Alignment Engine
 *
 * Enables instant (<5 ms) local lookup WITHOUT re-calling any AI model:
 * - Original PDF open -> select English text -> instantly show cached Chinese translation
 * - Translated file open -> select Chinese text -> instantly show cached English original
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  function normalizeEnglish(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/-\s*\n\s*/g, "")
      .replace(/[\u2010-\u2015]/g, "-")
      .replace(/[^a-z0-9\u0370-\u03ff]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeChinese(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/<[^>]+>/g, "")
      .replace(/[\s\u3000\p{P}\p{S}]+/gu, "")
      .trim();
  }

  function buildCharNgrams(str, n = 3) {
    const set = new Set();
    if (!str) return set;
    if (str.length <= n) {
      set.add(str);
      return set;
    }
    for (let i = 0; i <= str.length - n; i++) {
      set.add(str.slice(i, i + n));
    }
    return set;
  }

  function buildWordTokens(normEn) {
    return new Set(normEn.split(" ").filter((w) => w.length >= 2));
  }

  function containmentScore(querySet, targetSet) {
    if (querySet.size === 0 || targetSet.size === 0) return 0;
    let hits = 0;
    for (const item of querySet) {
      if (targetSet.has(item)) hits++;
    }
    return hits / querySet.size;
  }

  function stripHtmlTags(str) {
    return String(str || "").replace(/<[^>]+>/g, "");
  }

  const EN_ABBREV_RE =
    /(?:^|[\s(])(?:Fig|Figs|Eq|Eqs|Tab|Tabs|Ref|Refs|al|e\.g|i\.e|vs|etc|Dr|Prof|Mr|Mrs|Ms|St|No|Vol|approx|ca|cf|resp|Suppl|Ext|[A-Z])\.$/i;

  function splitSentences(text, isZh) {
    if (!text) return [];
    const raw = String(text);
    const out = [];

    if (isZh) {
      // Split only on full sentence terminators (。！？) and newlines; do NOT split on ；
      // because English semicolons are often translated as commas and vice versa.
      const re = /[^。！？\n]+[。！？]?/g;
      let m;
      while ((m = re.exec(raw)) !== null) {
        const piece = m[0].trim();
        if (piece) out.push(piece);
      }
      return out;
    }

    // English: split on . ! ? followed by whitespace, skipping author initials ("Bret A. Unger")
    // and common academic abbreviations ("Fig. 1", "et al.", "e.g.", "i.e.").
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\n") {
        const piece = raw.slice(start, i).trim();
        if (piece) out.push(piece);
        start = i + 1;
        continue;
      }
      if ((ch === "." || ch === "!" || ch === "?") && i + 1 < raw.length && /\s/.test(raw[i + 1])) {
        const candidate = raw.slice(start, i + 1);
        if (ch === ".") {
          // Skip abbreviations and single-letter initials (e.g. "Bret A.", "Fig.", "et al.")
          if (EN_ABBREV_RE.test(candidate.trim())) continue;
          // Skip decimal numbers or version numbers
          if (i > 0 && /\d/.test(raw[i - 1]) && i + 2 < raw.length && /\d/.test(raw[i + 2])) continue;
        }
        const piece = candidate.trim();
        if (piece) out.push(piece);
        start = i + 1;
      }
    }
    const tail = raw.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  }

  /**
   * Extract language-independent anchor tokens (gene/protein symbols, acronyms, numbers, figure refs)
   * that appear verbatim in both English and Chinese scientific text.
   */
  function extractCrossLingualAnchors(str) {
    const clean = stripHtmlTags(str);
    const anchors = new Set();
    // Acronyms / gene & protein identifiers (e.g. DELE1, OMA1, HRI, eIF2α, ATF4, CRISPR, HEK293T)
    const tokenRe = /[A-Za-z0-9αβγδμ][A-Za-z0-9αβγδμ-]{1,}/g;
    let m;
    while ((m = tokenRe.exec(clean)) !== null) {
      const tok = m[0];
      const upperCount = (tok.match(/[A-Z]/g) || []).length;
      const hasDigit = /\d/.test(tok);
      const hasGreek = /[αβγδμ]/.test(tok);
      if (upperCount >= 2 || (upperCount >= 1 && (hasDigit || hasGreek)) || (hasDigit && /[A-Za-z]/.test(tok))) {
        anchors.add(tok.toLowerCase());
      }
    }
    return anchors;
  }

  function buildSentenceSpans(sents) {
    const spans = [];
    let offset = 0;
    for (const s of sents) {
      const cleanLen = Math.max(1, stripHtmlTags(s).length);
      spans.push({
        text: s,
        start: offset,
        end: offset + cleanLen,
        mid: offset + cleanLen * 0.5,
      });
      offset += cleanLen + 1;
    }
    return { spans, totalLen: Math.max(1, offset) };
  }

  function stripLeadingBylineIfShared(srcText, tgtText, queryRaw) {
    const mailIdxSrc = srcText.indexOf("✉");
    const mailIdxTgt = tgtText.indexOf("✉");
    if (mailIdxSrc > 0 && mailIdxTgt > 0 && mailIdxSrc < srcText.length * 0.5 && mailIdxTgt < tgtText.length * 0.5) {
      const normQ = normalizeEnglish(queryRaw);
      const normByline = normalizeEnglish(srcText.slice(0, mailIdxSrc + 1));
      if (!normQ || !normByline.includes(normQ)) {
        return {
          src: srcText.slice(mailIdxSrc + 1).trim(),
          tgt: tgtText.slice(mailIdxTgt + 1).trim(),
        };
      }
    }
    return { src: srcText, tgt: tgtText };
  }

  /**
   * Estimate the best matching sentence subset inside a matched paragraph when user selects a short phrase.
   * Combines character-offset alignment with cross-lingual scientific anchor matching (genes, proteins, acronyms).
   */
  function extractMatchedSentenceSlice(sourcePara, targetPara, queryRaw, isSourceZh) {
    const trimmed = stripLeadingBylineIfShared(sourcePara, targetPara, queryRaw);
    const srcSents = splitSentences(trimmed.src, isSourceZh);
    const tgtSents = splitSentences(trimmed.tgt, !isSourceZh);
    if (srcSents.length <= 1 || tgtSents.length <= 1) {
      return { excerpt: trimmed.tgt, isPartial: false, displayFull: trimmed.tgt };
    }

    const normQ = isSourceZh ? normalizeChinese(queryRaw) : normalizeEnglish(queryRaw);
    if (!normQ) return { excerpt: trimmed.tgt, isPartial: false, displayFull: trimmed.tgt };

    let bestIdx = -1;
    let bestScore = 0;
    const qNgrams = isSourceZh ? buildCharNgrams(normQ, 2) : buildWordTokens(normQ);

    for (let i = 0; i < srcSents.length; i++) {
      const ns = isSourceZh ? normalizeChinese(srcSents[i]) : normalizeEnglish(srcSents[i]);
      if (!ns) continue;
      if (ns.includes(normQ)) {
        bestIdx = i;
        bestScore = 1.0;
        break;
      }
      const sSet = isSourceZh ? buildCharNgrams(ns, 2) : buildWordTokens(ns);
      const sc = containmentScore(qNgrams, sSet);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }

    if (bestIdx < 0 || bestScore < 0.35) {
      return { excerpt: trimmed.tgt, isPartial: false, displayFull: trimmed.tgt };
    }

    const srcInfo = buildSentenceSpans(srcSents);
    const tgtInfo = buildSentenceSpans(tgtSents);
    const srcRatio = srcInfo.spans[bestIdx].mid / srcInfo.totalLen;
    const srcAnchors = extractCrossLingualAnchors(srcSents[bestIdx]);
    const queryAnchors = extractCrossLingualAnchors(queryRaw);

    let mappedIdx = 0;
    let bestMapScore = -1;

    for (let j = 0; j < tgtInfo.spans.length; j++) {
      const tgtRatio = tgtInfo.spans[j].mid / tgtInfo.totalLen;
      const posScore = Math.max(0, 1 - Math.abs(tgtRatio - srcRatio) * 1.8);

      let score = posScore;
      if (srcAnchors.size > 0) {
        const tgtAnchors = extractCrossLingualAnchors(tgtInfo.spans[j].text);
        let overlap = 0;
        for (const a of srcAnchors) {
          if (tgtAnchors.has(a)) overlap++;
        }
        const unionSize = srcAnchors.size + tgtAnchors.size - overlap;
        const sentAnchorScore = unionSize > 0 ? overlap / unionSize : 0;

        if (queryAnchors.size > 0) {
          let qHits = 0;
          for (const a of queryAnchors) {
            if (tgtAnchors.has(a)) qHits++;
          }
          const qAnchorScore = qHits / queryAnchors.size;
          score = posScore * 0.45 + sentAnchorScore * 0.35 + qAnchorScore * 0.2;
        } else {
          score = posScore * 0.55 + sentAnchorScore * 0.45;
        }
      }

      if (score > bestMapScore) {
        bestMapScore = score;
        mappedIdx = j;
      }
    }

    return {
      excerpt: tgtSents[mappedIdx] || trimmed.tgt,
      isPartial: tgtSents.length > 1,
      displayFull: trimmed.tgt,
    };
  }

  /**
   * Lookup cached Chinese translation for selected English text from original PDF.
   * ZERO AI calls.
   */
  function lookupTranslationForEnglish(alignment, selectedText, pageHint = null) {
    const paragraphs = (alignment && alignment.paragraphs) || [];
    const normQuery = normalizeEnglish(selectedText);
    if (!normQuery || paragraphs.length === 0) return null;

    const queryTokens = buildWordTokens(normQuery);
    const queryNgrams = buildCharNgrams(normQuery.replace(/\s+/g, ""), 4);

    let best = null;
    let bestScore = 0;

    for (const para of paragraphs) {
      const normEn = normalizeEnglish(para.en || para.text || "");
      if (!normEn) continue;

      let score = 0;
      if (normEn.includes(normQuery)) {
        // Exact substring hit! Prefer shorter/tighter enclosing paragraph + matching page
        score = 0.92 + Math.min(0.06, normQuery.length / Math.max(normEn.length, 1) * 0.06);
      } else if (normQuery.includes(normEn) && normEn.length >= 25) {
        score = 0.85;
      } else {
        const paraTokens = buildWordTokens(normEn);
        const tokenScore = containmentScore(queryTokens, paraTokens);
        const ngramScore =
          queryNgrams.size > 0
            ? containmentScore(queryNgrams, buildCharNgrams(normEn.replace(/\s+/g, ""), 4))
            : 0;
        score = tokenScore * 0.65 + ngramScore * 0.35;
      }

      if (pageHint && para.page && Math.abs(para.page - pageHint) <= 1) {
        score += para.page === pageHint ? 0.04 : 0.015;
      }

      if (score > bestScore) {
        bestScore = score;
        best = para;
      }
    }

    if (!best || bestScore < 0.28) return null;

    // If selection spans multiple adjacent paragraphs, collect adjacent hits too
    const matchedIndices = [paragraphs.indexOf(best)];
    if (normQuery.length > (best.en || "").length * 1.15) {
      const idx = matchedIndices[0];
      if (idx + 1 < paragraphs.length) {
        const nextNorm = normalizeEnglish(paragraphs[idx + 1].en || "");
        if (nextNorm && containmentScore(buildWordTokens(nextNorm), queryTokens) > 0.35) {
          matchedIndices.push(idx + 1);
        }
      }
    }

    const matchedParas = matchedIndices.map((i) => paragraphs[i]);
    const fullEn = matchedParas.map((p) => p.en).join("\n\n");
    const fullZh = matchedParas.map((p) => p.zh).join("\n\n");
    const slice =
      matchedParas.length === 1
        ? extractMatchedSentenceSlice(best.en || "", best.zh || "", selectedText, false)
        : { excerpt: fullZh, isPartial: false };

    return {
      direction: "en->zh",
      confidence: Math.min(1, Number(bestScore.toFixed(3))),
      paragraphIds: matchedParas.map((p) => p.id),
      page: best.page || null,
      section: best.section || "",
      matchedExcerpt: slice.excerpt,
      isPartial: slice.isPartial,
      fullTranslation: slice.displayFull || fullZh,
      fullOriginal: fullEn,
    };
  }

  /**
   * Lookup cached English original for selected Chinese text from translated document.
   * ZERO AI calls.
   */
  function lookupEnglishForChinese(alignment, selectedText) {
    const paragraphs = (alignment && alignment.paragraphs) || [];
    const normQuery = normalizeChinese(selectedText);
    if (!normQuery || paragraphs.length === 0) return null;

    const queryBigrams = buildCharNgrams(normQuery, 2);
    const queryTrigrams = buildCharNgrams(normQuery, 3);

    let best = null;
    let bestScore = 0;

    for (const para of paragraphs) {
      const normZh = normalizeChinese(para.zh || "");
      if (!normZh) continue;

      let score = 0;
      if (normZh.includes(normQuery)) {
        score = 0.94 + Math.min(0.05, normQuery.length / Math.max(normZh.length, 1) * 0.05);
      } else if (normQuery.includes(normZh) && normZh.length >= 12) {
        score = 0.86;
      } else {
        const biScore = containmentScore(queryBigrams, buildCharNgrams(normZh, 2));
        const triScore = containmentScore(queryTrigrams, buildCharNgrams(normZh, 3));
        score = biScore * 0.45 + triScore * 0.55;
      }

      if (score > bestScore) {
        bestScore = score;
        best = para;
      }
    }

    if (!best || bestScore < 0.25) return null;

    const idx = paragraphs.indexOf(best);
    const matchedIndices = [idx];
    if (normQuery.length > normalizeChinese(best.zh || "").length * 1.15 && idx + 1 < paragraphs.length) {
      const nextNorm = normalizeChinese(paragraphs[idx + 1].zh || "");
      if (nextNorm && containmentScore(buildCharNgrams(nextNorm, 2), queryBigrams) > 0.35) {
        matchedIndices.push(idx + 1);
      }
    }

    const matchedParas = matchedIndices.map((i) => paragraphs[i]);
    const fullEn = matchedParas.map((p) => p.en).join("\n\n");
    const fullZh = matchedParas.map((p) => p.zh).join("\n\n");
    const slice =
      matchedParas.length === 1
        ? extractMatchedSentenceSlice(best.zh || "", best.en || "", selectedText, true)
        : { excerpt: fullEn, isPartial: false };

    return {
      direction: "zh->en",
      confidence: Math.min(1, Number(bestScore.toFixed(3))),
      paragraphIds: matchedParas.map((p) => p.id),
      page: best.page || null,
      section: best.section || "",
      matchedExcerpt: slice.excerpt,
      isPartial: slice.isPartial,
      fullOriginal: slice.displayFull || fullEn,
      fullTranslation: fullZh,
    };
  }

  /**
   * Auto-detect language of selected text and perform the right zero-AI local lookup.
   */
  function lookupAuto(alignment, selectedText, pageHint = null) {
    const raw = String(selectedText || "").trim();
    if (!raw) return null;
    const cjkCount = (raw.match(/[\u4e00-\u9fff]/g) || []).length;
    const latinCount = (raw.match(/[A-Za-z]/g) || []).length;
    if (cjkCount > latinCount * 0.4 && cjkCount >= 2) {
      return lookupEnglishForChinese(alignment, raw);
    }
    return lookupTranslationForEnglish(alignment, raw, pageHint);
  }

  NS.Alignment = {
    normalizeEnglish,
    normalizeChinese,
    lookupTranslationForEnglish,
    lookupEnglishForChinese,
    lookupAuto,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
