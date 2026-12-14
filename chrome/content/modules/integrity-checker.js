/**
 * Zotero for Antigravity - Per-Paragraph Post-Translation Sentence Integrity Checker
 *
 * Automatically tests EVERY translated paragraph and every adjacent paragraph pair
 * after translation to detect:
 *   1. Left-truncated / headless fragments (e.g. "hydrazone) did not...", "腙）并未引起...")
 *   2. Right-truncated / unfinished sentences (e.g. "...as well as the canonical", "...以及经典的。")
 *   3. Unbalanced parentheses / quotes / brackets
 *   4. Complete sentences split across two paragraphs (including across floating figure captions)
 *   5. Severe translation truncation / omission compared to source length
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const EN_DANGLING_END_RE =
    /\b(?:the|a|an|of|in|on|at|to|for|with|by|from|as|and|or|nor|but|that|which|who|whose|where|when|while|whereas|although|though|because|since|into|onto|upon|over|under|between|among|through|during|without|within|via|than|its|their|our|his|her|these|those|this|such|both|either|neither|canonical|classic|classical|well-known|following|including)\s*$/i;

  // Catches dangling Chinese modifiers/conjunctions right at end or right before a forced period ("以及经典的。")
  const ZH_DANGLING_END_RE =
    /(?:(?:以及|和|与|及|或|或者|在|对|对于|将|把|被|向|由|通过|根据|按照|随着|包括|例如|但是|然而|但|而|并且|且|因为|由于|如果|虽然|尽管|从而|进而|甚至|还是|而是)\s*[。.]?|(?:的|地|得|之)\s*[。.]|[，、；：,\-;:]\s*)$/;

  function countChar(str, ch) {
    let n = 0;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === ch) n++;
    }
    return n;
  }

  function hasStrayClosingBeforeOpening(str, openCh, closeCh) {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (c === openCh) depth++;
      else if (c === closeCh) {
        if (depth === 0) return true;
        depth--;
      }
    }
    return false;
  }

  function stripHtmlTags(str) {
    return String(str || "").replace(/<[^>]+>/g, "").trim();
  }

  function isEnglishLeftTruncated(en) {
    const s = String(en || "").trim();
    if (!s) return false;
    if (/^[a-z]/.test(s)) return true;
    if (/^[),;:\]]/.test(s)) return true;
    if (hasStrayClosingBeforeOpening(s, "(", ")")) return true;
    if (hasStrayClosingBeforeOpening(s, "[", "]")) return true;
    return false;
  }

  function isEnglishRightTruncated(en) {
    const s = String(en || "").trim();
    if (!s) return false;
    if (countChar(s, "(") > countChar(s, ")")) return true;
    if (countChar(s, "[") > countChar(s, "]")) return true;
    if (/[A-Za-z]-$/.test(s)) return true;
    const core = s.replace(/(?:[\s"”’\)\]]+|(?<=[.!?])\d+(?:[–—,\-]\d+)*)+$/g, "").trim();
    if (!core) return false;
    if (/[,;]$/.test(core)) return true;
    if (EN_DANGLING_END_RE.test(core)) return true;
    if (!/[.!?:。！？]$/.test(core) && !/[.!?][0-9,\-–—\s]*$/.test(s)) return true;
    return false;
  }

  function isChineseLeftTruncated(zh) {
    const s = stripHtmlTags(zh);
    if (!s) return false;
    if (/^[）)】\]，、；。.,;:]/.test(s)) return true;
    if (hasStrayClosingBeforeOpening(s, "（", "）")) return true;
    if (hasStrayClosingBeforeOpening(s, "(", ")")) return true;
    if (hasStrayClosingBeforeOpening(s, "【", "】")) return true;
    return false;
  }

  // Catches mid-paragraph fused broken-line joins (e.g. "when ATFS-1 canTo examine", "in theThe")
  // Explicitly ignores legitimate biomedical camelCase like mRNA/cDNA/siRNA/kDa/mNeon/pH/qPCR/eGFP/iPSC
  const EN_MID_FUSED_WORD_RE =
    /\b(?:can|could|will|would|shall|should|may|might|must|the|and|for|with|from|into|onto|that|this|these|those|when|where|which|while|whose|have|has|had|were|was|are|been|being|not|but|also|than|then|their|there|they|such|both|each|more|most|some|only|even|very|after|before|under|over|between|through|during|without|within|because|however|although|whereas|therefore|thus|here|still|just)(?:The|To|In|Of|For|With|From|As|At|By|On|We|It|Our|This|That|These|Those|However|Although|Whereas|Because|During|After|Before|When|Where|While|Thus|Therefore|Indeed|Moreover|Furthermore|Next|Here|All|Both|Each|Many|Most|Some|Such|Since|Although|Despite|Instead|Finally|Taken)\b/;

  function hasSpuriousChineseEllipsis(en, zh) {
    const z = stripHtmlTags(zh);
    const e = String(en || "");
    if (!/(?:……|\.{3,}|…)/.test(z)) return false;
    // Allow ellipsis only if the English original actually contained an ellipsis
    if (/(?:\.{3,}|…)/.test(e)) return false;
    return true;
  }

  function hasMidParagraphFusedWord(en) {
    return EN_MID_FUSED_WORD_RE.test(String(en || ""));
  }

  function isChineseRightTruncated(zh) {
    const s = stripHtmlTags(zh);
    if (!s) return false;
    if (countChar(s, "（") > countChar(s, "）")) return true;
    if (countChar(s, "(") > countChar(s, ")")) return true;
    if (countChar(s, "“") > countChar(s, "”")) return true;
    if (countChar(s, "「") > countChar(s, "」")) return true;
    if (countChar(s, "《") > countChar(s, "》")) return true;
    if (ZH_DANGLING_END_RE.test(s)) return true;
    return false;
  }

  /**
   * Test a single translated paragraph for truncation, unbalanced delimiters, or severe omission.
   */
  function checkSingleParagraph(para) {
    if (!para || para.isHeading) {
      return { id: para && para.id, ok: true, issues: [] };
    }
    const en = String(para.en || "").trim();
    const zh = stripHtmlTags(para.zh || "");
    const issues = [];

    if (!zh) {
      issues.push({ code: "empty_translation", message: "译文为空" });
    } else {
      if (isEnglishLeftTruncated(en)) {
        issues.push({ code: "en_truncated_start", message: "英文段首疑似残缺/截断（小写开头或孤立右括号）" });
      }
      if (isEnglishRightTruncated(en)) {
        issues.push({ code: "en_truncated_end", message: "英文段尾疑似未结束（无句末标点、未闭合括号或悬空词）" });
      }
      if (isChineseLeftTruncated(zh)) {
        issues.push({ code: "zh_truncated_start", message: "中文段首存在孤立右括号或残缺句首" });
      }
      if (isChineseRightTruncated(zh)) {
        issues.push({ code: "zh_truncated_end", message: "中文段尾疑似残缺/截断（悬空“的。”/连词或未闭合括号）" });
      }
      if (hasSpuriousChineseEllipsis(en, zh)) {
        issues.push({ code: "zh_spurious_ellipsis", message: "中文段中出现原文不存在的省略号（疑似原文漏行或翻译中断）" });
      }
      if (hasMidParagraphFusedWord(en)) {
        issues.push({ code: "en_mid_fused_word", message: "英文段中存在跨栏断词粘连（疑似中间漏行）" });
      }
      // Severe omission check for substantial body paragraphs (>120 English chars)
      if (!para.isCaption && en.length >= 120 && zh.length < Math.max(18, Math.floor(en.length * 0.14))) {
        issues.push({
          code: "zh_too_short",
          message: `译文过短疑似漏译（原文 ${en.length} 字符，译文仅 ${zh.length} 字符）`,
        });
      }
    }

    return {
      id: para.id,
      page: para.page || null,
      ok: issues.length === 0,
      issues,
    };
  }

  /**
   * Scan adjacent body paragraphs (including across up to 2 floating captions) to detect
   * complete sentences that were erroneously split into two separate paragraphs.
   */
  function detectSplitSentencePairs(paragraphs) {
    const pairs = [];
    const list = paragraphs || [];

    for (let i = 0; i < list.length; i++) {
      const p1 = list[i];
      if (!p1 || p1.isHeading || p1.isCaption) continue;

      // Find next body paragraph (skipping up to 2 floating captions; never crossing a heading)
      let nextIdx = -1;
      let captionsBetween = 0;
      for (let j = i + 1; j < list.length; j++) {
        const cand = list[j];
        if (!cand) continue;
        if (cand.isHeading) break;
        if (cand.isCaption) {
          captionsBetween++;
          if (captionsBetween > 2) break;
          continue;
        }
        nextIdx = j;
        break;
      }

      if (nextIdx < 0) continue;
      const p2 = list[nextIdx];
      if (p1.page && p2.page && p2.page - p1.page > 2) continue;

      const p1RightBroken = isEnglishRightTruncated(p1.en) || isChineseRightTruncated(p1.zh);
      const p2LeftBroken = isEnglishLeftTruncated(p2.en) || isChineseLeftTruncated(p2.zh);

      // Strong signal of a split sentence across p1 -> p2
      if (p1RightBroken || (captionsBetween === 0 && p2LeftBroken)) {
        pairs.push({
          firstIndex: i,
          secondIndex: nextIdx,
          firstId: p1.id,
          secondId: p2.id,
          captionsBetween,
          reason:
            p1RightBroken && p2LeftBroken
              ? "前段段尾未结束且后段段首为残缺续句（完整句子被拆分）"
              : p1RightBroken
                ? "前段段尾未闭合/悬空，与后段属于同一完整句子"
                : "后段段首为残缺续句，应与前段合并",
        });
      }
    }
    return pairs;
  }

  /**
   * Run full mandatory post-translation integrity audit on EVERY paragraph and paragraph pair.
   */
  function auditTranslatedParagraphs(paragraphs) {
    const list = paragraphs || [];
    const paragraphIssues = [];
    let totalChecked = 0;
    let passedCount = 0;

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p || p.isHeading) continue;
      totalChecked++;
      const res = checkSingleParagraph(p);
      if (res.ok) {
        passedCount++;
      } else {
        paragraphIssues.push({ index: i, ...res });
      }
    }

    const splitPairs = detectSplitSentencePairs(list);
    const ok = paragraphIssues.length === 0 && splitPairs.length === 0;

    return {
      ok,
      totalChecked,
      passedCount,
      issueParagraphCount: paragraphIssues.length,
      splitPairCount: splitPairs.length,
      paragraphIssues,
      splitPairs,
      summary: ok
        ? `逐段完整性检测通过（共检 ${totalChecked} 段，0 句残缺，0 处拆句）`
        : `检测到 ${paragraphIssues.length} 段疑似残缺、${splitPairs.length} 处完整句子被拆分`,
    };
  }

  function joinEnglishSources(en1, en2) {
    const a = String(en1 || "").trimEnd();
    const b = String(en2 || "").trimStart();
    if (/[A-Za-z]-$/.test(a)) {
      return a.slice(0, -1) + b;
    }
    return a + " " + b;
  }

  /**
   * Merge split-sentence pairs back into single complete paragraphs (returning new array + IDs needing re-translation).
   */
  function mergeSplitPairs(paragraphs, splitPairs) {
    if (!splitPairs || splitPairs.length === 0) {
      return { paragraphs: paragraphs.slice(), mergedIds: [] };
    }

    // Build chained merge targets (in case 3 consecutive fragments belong to 1 sentence)
    const cloned = paragraphs.map((p) => ({ ...p }));
    const dropIndices = new Set();
    const mergedTargets = new Set();

    // Follow root target index if previous index was already merged into an earlier root
    const rootOf = new Map();
    const findRoot = (idx) => {
      let cur = idx;
      while (rootOf.has(cur)) cur = rootOf.get(cur);
      return cur;
    };

    for (const pair of splitPairs) {
      const r1 = findRoot(pair.firstIndex);
      const r2 = pair.secondIndex;
      if (r1 === r2 || dropIndices.has(r2)) continue;
      cloned[r1].en = joinEnglishSources(cloned[r1].en, cloned[r2].en);
      cloned[r1]._needsRepair = true;
      dropIndices.add(r2);
      rootOf.set(r2, r1);
      mergedTargets.add(r1);
    }

    const kept = [];
    const mergedIds = [];
    for (let i = 0; i < cloned.length; i++) {
      if (dropIndices.has(i)) continue;
      kept.push(cloned[i]);
    }
    for (let idx = 0; idx < kept.length; idx++) {
      const newId = "P" + String(idx + 1).padStart(4, "0");
      kept[idx].id = newId;
      if (kept[idx]._needsRepair) {
        mergedIds.push(newId);
        delete kept[idx]._needsRepair;
      }
    }

    return { paragraphs: kept, mergedIds };
  }

  NS.IntegrityChecker = {
    isEnglishLeftTruncated,
    isEnglishRightTruncated,
    isChineseLeftTruncated,
    isChineseRightTruncated,
    hasSpuriousChineseEllipsis,
    hasMidParagraphFusedWord,
    checkSingleParagraph,
    detectSplitSentencePairs,
    auditTranslatedParagraphs,
    mergeSplitPairs,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
