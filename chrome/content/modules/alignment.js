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

  function splitSentences(text, isZh) {
    if (!text) return [];
    const re = isZh ? /(?<=[。！？；\n])/ : /(?<=[.!?;])\s+/;
    return text
      .split(re)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /**
   * Estimate the best matching sentence subset inside a matched paragraph when user selects a short phrase.
   */
  function extractMatchedSentenceSlice(sourcePara, targetPara, queryRaw, isSourceZh) {
    const srcSents = splitSentences(sourcePara, isSourceZh);
    const tgtSents = splitSentences(targetPara, !isSourceZh);
    if (srcSents.length <= 1 || tgtSents.length <= 1) {
      return { excerpt: targetPara, isPartial: false };
    }

    const normQ = isSourceZh ? normalizeChinese(queryRaw) : normalizeEnglish(queryRaw);
    if (!normQ) return { excerpt: targetPara, isPartial: false };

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
      return { excerpt: targetPara, isPartial: false };
    }

    // Proportional mapping from source sentence index to target sentence index
    const ratio = bestIdx / Math.max(1, srcSents.length - 1);
    const mappedIdx = Math.min(tgtSents.length - 1, Math.round(ratio * (tgtSents.length - 1)));
    return {
      excerpt: tgtSents[mappedIdx] || targetPara,
      isPartial: tgtSents.length > 1,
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
      fullTranslation: fullZh,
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
      fullOriginal: fullEn,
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
