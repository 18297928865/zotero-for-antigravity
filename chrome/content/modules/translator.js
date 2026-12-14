/* global Zotero, IOUtils, PathUtils */
/**
 * Zotero for Antigravity - Holistic Full-Paper Translation Pipeline
 *
 * Key guarantees:
 * 1. Feeds the whole paper holistically (single pass for normal papers, or 2-3 macro-sections
 *    with shared paper outline + terminology continuity for ultra-long papers — NEVER fragmented).
 * 2. Produces deterministic [Pxxxx] paragraph alignment saved locally for instant zero-AI lookup.
 * 3. Embeds verified cropped figures into the translated HTML attachment.
 * 4. Separates post-translation summary cleanly at the end (never interleaved in translated body).
 * 5. Attaches the translated document directly to the original Zotero parent item.
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const TRANSLATION_TAG = "_antigravity_translation";
  const SOURCE_PDF_TAG_PREFIX = "_ag_src_";
  const TRANSLATION_TITLE_PREFIX = "[Antigravity 译文] ";

  function listPdfAttachments(item) {
    if (!item) return [];
    let parentItem = item;
    if (item.isAttachment && item.isAttachment()) {
      if (item.parentItemID) {
        parentItem = Zotero.Items.get(item.parentItemID) || item;
      } else if (item.attachmentContentType === "application/pdf") {
        return [item];
      }
    } else if (item.isNote && item.isNote() && item.parentItemID) {
      parentItem = Zotero.Items.get(item.parentItemID) || item;
    }

    if (!parentItem || !parentItem.getAttachments) return [];
    const pdfs = [];
    for (const id of parentItem.getAttachments()) {
      const att = Zotero.Items.get(id);
      if (att && !att.deleted && att.attachmentContentType === "application/pdf") {
        pdfs.push(att);
      }
    }
    return pdfs;
  }

  function getAttachmentDisplayName(att) {
    if (!att) return "Untitled.pdf";
    const title = (att.getField && att.getField("title")) || "";
    const filename = (typeof att.attachmentFilename === "string" && att.attachmentFilename) || "";
    return (title || filename || att.key || "PDF").trim();
  }

  function resolveParentAndPdf(item, preferredPdfKey = null) {
    if (!item) return { parentItem: null, pdfAttachment: null };
    let parentItem = item;
    let pdfAttachment = null;

    if (item.isAttachment && item.isAttachment()) {
      if (item.attachmentContentType === "application/pdf") {
        pdfAttachment = item;
      }
      if (item.parentItemID) {
        parentItem = Zotero.Items.get(item.parentItemID) || item;
      }
    } else if (item.isNote && item.isNote() && item.parentItemID) {
      parentItem = Zotero.Items.get(item.parentItemID) || item;
    }

    if (preferredPdfKey && parentItem && parentItem.getAttachments) {
      for (const id of parentItem.getAttachments()) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted && att.key === preferredPdfKey && att.attachmentContentType === "application/pdf") {
          pdfAttachment = att;
          break;
        }
      }
    }

    if (!pdfAttachment && parentItem && parentItem.getAttachments) {
      const pdfs = listPdfAttachments(parentItem);
      if (pdfs.length > 0) pdfAttachment = pdfs[0];
    }

    return { parentItem, pdfAttachment };
  }

  function getSourcePdfKeyFromTranslation(attItem) {
    if (!attItem || !attItem.getTags) return null;
    try {
      const tags = attItem.getTags() || [];
      for (const t of tags) {
        const name = typeof t === "string" ? t : t && t.tag;
        if (name && name.startsWith(SOURCE_PDF_TAG_PREFIX)) {
          return name.slice(SOURCE_PDF_TAG_PREFIX.length) || null;
        }
      }
    } catch (_e) {
      // ignore
    }
    return null;
  }

  function findExistingTranslationAttachment(parentItem, pdfKey = null) {
    if (!parentItem || !parentItem.getAttachments) return null;
    let fallbackLegacy = null;
    for (const id of parentItem.getAttachments()) {
      const att = Zotero.Items.get(id);
      if (!att || att.deleted) continue;
      const title = att.getField ? att.getField("title") || "" : "";
      const hasTag = att.hasTag && att.hasTag(TRANSLATION_TAG);
      if (!hasTag && !title.startsWith(TRANSLATION_TITLE_PREFIX)) continue;

      const srcKey = getSourcePdfKeyFromTranslation(att);
      if (pdfKey) {
        if (srcKey === pdfKey) return att;
        if (!srcKey && !fallbackLegacy) fallbackLegacy = att;
      } else {
        return att;
      }
    }
    return pdfKey ? fallbackLegacy : null;
  }

  /**
   * Partition paragraphs into minimal holistic macro-batches ONLY if the paper exceeds `maxChunkChars` (default 95,000).
   * For 99% of academic papers, this returns 1 single whole-paper batch (zero fragmentation!).
   */
  function buildHolisticBatches(paragraphs, maxChunkChars = 95000) {
    const totalChars = paragraphs.reduce((acc, p) => acc + (p.text || "").length + 12, 0);
    if (totalChars <= maxChunkChars) {
      return [paragraphs];
    }

    const batches = [];
    let current = [];
    let currentChars = 0;

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const len = (p.text || "").length + 12;
      const shouldSplit =
        current.length > 0 &&
        ((p.isHeading && currentChars >= maxChunkChars * 0.65) || currentChars + len > maxChunkChars);

      if (shouldSplit) {
        batches.push(current);
        current = [];
        currentChars = 0;
      }
      current.push(p);
      currentChars += len;
    }
    if (current.length > 0) batches.push(current);
    return batches;
  }

  function buildPaperOutline(paragraphs) {
    const headings = paragraphs
      .filter((p) => p.isHeading)
      .map((p) => `- ${p.text} (p.${p.page})`)
      .slice(0, 30);
    return headings.length > 0 ? headings.join("\n") : "(Single continuous document)";
  }

  function buildBatchPrompt({ batch, batchIndex, totalBatches, title, outline, layoutLabel, presetPrompt, glossaryHint, prevContextPairs }) {
    const formattedParas = batch
      .map((p) => {
        const tag = p.isHeading ? "HEADING" : p.isCaption ? "CAPTION" : "PARA";
        const colTag = p.column && p.column !== "full" ? `|${p.column}` : "";
        return `[${p.id}|${tag}|p.${p.page}${colTag}]\n${p.text}`;
      })
      .join("\n\n");

    const systemPrompt = [
      "你是一位严谨的学术文献逐字翻译专家，服务于博士生组会文献精读与汇报。",
      "【用户自定义翻译要求】",
      presetPrompt,
      "",
      "【硬性输出格式与质量规范】",
      "1. 必须忠于原文逐字翻译每一个编号段落，严禁合并、省略、改写或总结正文内容，严禁在正文段落之间穿插总结、评论或批判审计。",
      "2. 严格保留每个段落的原始编号标签 `[Pxxxx]` 独占一行或位于段首，紧跟对应中文译文，便于系统做 1:1 精确原文对齐。",
      "3. 保留所有 Figure / Fig. / Extended Data Fig. / Supplementary Fig. / Table 引用编号（如 Fig. 1a、Extended Data Fig. 2）。",
      "4. 专业符号、受体亚型、统计量与基因名请使用纯净 Unicode 或 HTML <sup>/<sub>/<i>（如 5-HT<sub>2A</sub>、UPR<sup>mt</sup>、<i>hsp-16</i>、±、μM、Å、K<sub>i</sub>、EC<sub>50</sub>），严禁输出原始 LaTeX `$...$` 代码、裸露 Markdown 星号（如 *hsp-16*、**加粗**）或反引号。",
      "5. 仔细推敲英文嵌套比较结构、否定对照结构（rather than A in X, we observed B）与指代关系，确保中文句法清晰无歧义。",
      "6. 如果个别段落中残存了无意义的页眉、页脚、PMC/Europe PMC/bioRxiv 手稿水印或孤立坐标数字，请直接跳过不要翻译，也绝对不要输出“（页眉）”之类的标注。",
    ].join("\n");

    const userParts = [
      `论文标题：${title}`,
      layoutLabel ? `已自动识别的原文排版方式：${layoutLabel}（系统将在译文 HTML 中保持原文分栏与图表原位，请严格按 [Pxxxx] 逐段忠实翻译，不要打乱、合并或重排段落顺序）。` : "",
      totalBatches > 1
        ? `当前为超长论文的宏观连贯译段第 ${batchIndex + 1}/${totalBatches} 部分（请严格结合全文大纲、前文衔接语境与已确立术语表保持全文风格与译名 100% 统一）。`
        : "以下为整篇论文清洗核验后的完整正文，请通读全文后一次性从头到尾逐段精确翻译，保持全文术语与语境完全连贯。",
      "",
      "【全文章节大纲】",
      outline,
    ].filter((x, idx) => idx === 0 || x !== "" || idx === 3);

    if (glossaryHint) {
      userParts.push("", "【前文已确立术语表（全文必须保持译名一致）】", glossaryHint);
    }

    if (prevContextPairs && prevContextPairs.length > 0) {
      const ctxStr = prevContextPairs
        .map((pair) => `原文：${pair.en.slice(0, 320)}\n前文译文：${pair.zh.slice(0, 320)}`)
        .join("\n---\n");
      userParts.push("", "【紧邻前文衔接上下文（仅供保持语境连贯，请勿重复输出以下段落）】", ctxStr);
    }

    userParts.push(
      "",
      "【待翻译正文（请严格按 [Pxxxx] 编号逐段输出纯译文，不要遗漏任何编号）】",
      formattedParas
    );

    return { systemPrompt, prompt: userParts.join("\n") };
  }

  /**
   * Parse `[P0001]` tagged AI output back into a map { P0001: "中文译文..." }.
   */
  function parseTaggedTranslation(rawOutput, expectedParagraphs) {
    const resultMap = new Map();
    const text = String(rawOutput || "").replace(/\r\n/g, "\n");
    const markerRe = /\[(P\d{3,5})(?:\|[^\]]*)?\]\s*/g;
    const matches = [];
    let m;
    while ((m = markerRe.exec(text)) !== null) {
      matches.push({ id: m[1], start: m.index, contentStart: markerRe.lastIndex });
    }

    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const end = i + 1 < matches.length ? matches[i + 1].start : text.length;
      const body = text.slice(cur.contentStart, end).trim();
      if (body) {
        resultMap.set(cur.id, body);
      }
    }

    // Fallback if model omitted [Pxxxx] tags: align non-empty paragraphs in order
    if (resultMap.size === 0 && expectedParagraphs.length > 0) {
      const rawParas = text
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (let i = 0; i < expectedParagraphs.length && i < rawParas.length; i++) {
        resultMap.set(expectedParagraphs[i].id, rawParas[i]);
      }
    }

    return resultMap;
  }

  function extractGlossarySnippet(translatedPairs) {
    const terms = [];
    const termRe = /([\u4e00-\u9fff]{2,12})\s*[（(]([A-Za-z][A-Za-z0-9\-\s]{2,36})[）)]/g;
    const seen = new Set();
    for (const pair of translatedPairs) {
      let m;
      while ((m = termRe.exec(pair.zh || "")) !== null) {
        const key = m[2].toLowerCase().trim();
        if (!seen.has(key)) {
          seen.add(key);
          terms.push(`${m[1]} (${m[2].trim()})`);
          if (terms.length >= 35) return terms.join("；");
        }
      }
    }
    return terms.join("；");
  }

  async function buildPostSummary({ title, alignedParagraphs, preset, providerId, model }) {
    const compactBody = alignedParagraphs
      .map((p) => `[p.${p.page}] ${p.zh}`)
      .join("\n")
      .slice(0, 32000);

    const systemPrompt =
      "你是博士生学术文献汇报指导专家。基于下方已经逐字翻译完毕的论文内容，撰写精炼、结构化的【组会汇报全文总结与实验设计批判性思考】，仅放在译文最末尾。不要重复逐字翻译正文。";

    const prompt = [
      `论文标题：${title}`,
      `用户预设要求参考：${preset.prompt}`,
      "",
      "请输出以下结构（纯中文，保留英文关键术语与 Figure 编号）：",
      "## 1. 核心科学问题与主要发现",
      "## 2. 实验逻辑与关键图表脉络（按 Figure 梳理）",
      "## 3. 实验设计潜在局限与批判性审视（单一变量控制、生理相关性、标志物/工具特异性、潜在混杂因素）",
      "## 4. 博士生组会答辩高频提问与应对要点",
      "",
      "【全文译文参考】",
      compactBody,
    ].join("\n");

    const res = await NS.AIClient.generate({
      task: "translate",
      providerId,
      model,
      systemPrompt,
      prompt,
    });
    return res.text || "";
  }

  async function attachTranslatedHtmlToZotero(parentItem, htmlContent, baseFilename, pdfKey = null) {
    const safeName = String(baseFilename || "translated_paper")
      .replace(/\.pdf$/i, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 80);
    const tmpDir = PathUtils.join(NS.MemoryManager.getBaseCacheDir(), "tmp");
    await NS.MemoryManager.ensureDir(tmpDir);
    const htmlPath = PathUtils.join(tmpDir, `${safeName}_${pdfKey || "doc"}_zh.html`);
    await IOUtils.writeUTF8(htmlPath, htmlContent);

    try {
      // Only replace a previous translation of THIS SPECIFIC PDF attachment (keep Main & Extended Data separate!)
      const existing = findExistingTranslationAttachment(parentItem, pdfKey);
      if (existing) {
        const existingSrcKey = getSourcePdfKeyFromTranslation(existing);
        if (!pdfKey || !existingSrcKey || existingSrcKey === pdfKey) {
          try {
            existing.deleted = true;
            await existing.saveTx();
          } catch (_e) {
            // non-fatal
          }
        }
      }

      const att = await Zotero.Attachments.importFromFile({
        file: htmlPath,
        libraryID: parentItem.libraryID,
        parentItemID: parentItem.id,
        title: TRANSLATION_TITLE_PREFIX + safeName,
      });

      if (att) {
        if (att.addTag) {
          att.addTag(TRANSLATION_TAG);
          if (pdfKey) att.addTag(SOURCE_PDF_TAG_PREFIX + pdfKey);
        }
        await att.saveTx();
      }
      return att;
    } finally {
      try {
        await IOUtils.remove(htmlPath, { ignoreAbsent: true });
      } catch (_e) {
        // ignore
      }
    }
  }

  /**
   * Stage 1: Extract & cleanly filter PDF paragraphs + figures BEFORE translation so the user
   * (or automatic audit) can inspect and verify there is zero figure-label/header/footnote pollution.
   */
  async function extractPaperForReview(item, options = {}) {
    const { parentItem, pdfAttachment } = resolveParentAndPdf(item, options.pdfAttachmentKey || null);
    if (!parentItem || !pdfAttachment) {
      throw new Error("未找到可提取的 PDF 附件，请先选中包含 PDF 的文献条目或具体 PDF 附件。");
    }
    const pdfPath = await pdfAttachment.getFilePathAsync();
    if (!pdfPath || !(await IOUtils.exists(pdfPath))) {
      throw new Error("PDF 文件不存在或尚未下载到本地。");
    }

    const settings = NS.Config.loadSettings();
    const preset = NS.Config.getPreset(settings, options.presetId || settings.activePresetId);
    const cacheKey = NS.MemoryManager.makeCacheKey(parentItem.key, pdfAttachment.key);
    const cacheDir = await NS.MemoryManager.getPaperCacheDir(cacheKey);

    const allPdfs = listPdfAttachments(parentItem);
    const pdfLabel = getAttachmentDisplayName(pdfAttachment);
    const rawItemTitle = (parentItem.getField && parentItem.getField("title")) || "";
    const isLikelySupplementPdf = /(?:extended\s+data|supplementary|supplemental|appendix|si\b)/i.test(pdfLabel);

    const parsed = await NS.Bridge.invokeBridge({
      action: "parse-pdf",
      pdfPath,
      outputDir: cacheDir,
      expectedTitle: isLikelySupplementPdf ? "" : rawItemTitle,
      extractFigures: preset.embedFigures !== false,
      figureDpi: Number(settings.figureDpi || 150),
      skipReferences: preset.skipReferences !== false,
      skipBackmatter: preset.skipBackmatter !== false,
    });

    if (!parsed.ok) {
      throw new Error(parsed.error || "PDF 正文提取失败");
    }
    if (!parsed.paragraphs || parsed.paragraphs.length === 0) {
      throw new Error("未能从 PDF 中提取有效正文文本（可能为纯扫描件图片型 PDF）。");
    }

    const itemTitle = rawItemTitle || parsed.title || pdfLabel || "Untitled";
    // When an item has multiple PDFs (e.g. Main + Extended Data), include the specific PDF filename cleanly!
    const paperTitle = allPdfs.length > 1 ? `${itemTitle} — ${pdfLabel.replace(/\.pdf$/i, "")}` : itemTitle;
    const attachBaseName = allPdfs.length > 1 ? pdfLabel.replace(/\.pdf$/i, "") : itemTitle;

    return {
      parentItem,
      pdfAttachment,
      paperKey: parentItem.key,
      pdfKey: pdfAttachment.key,
      pdfLabel,
      cacheKey,
      cacheDir,
      paperTitle,
      attachBaseName,
      preset,
      parsed,
    };
  }

  /**
   * One-click full paper translation orchestrator (also accepts pre-verified `options.extracted`).
   */
  async function translatePaperItem(item, options = {}) {
    const settings = NS.Config.loadSettings();
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
    let pw = null;
    if (typeof Zotero !== "undefined" && Zotero.ProgressWindow && !options.silentProgress) {
      pw = new Zotero.ProgressWindow({ closeOnClick: false });
      pw.changeHeadline("Zotero for Antigravity：全文翻译进行中");
      pw.show();
    }

    const updateProgress = (msg) => {
      onProgress(msg);
      if (pw) {
        try {
          pw.addDescription(msg);
        } catch (_e) {
          // ignore
        }
      }
    };

    try {
      let extracted = options.extracted;
      if (!extracted) {
        updateProgress("1/5 正在自动识别原文排版方式（单/双栏、分带与图表位置）并提取清洗正文...");
        extracted = await extractPaperForReview(item, options);
      } else {
        updateProgress("1/5 已载入排版识别与核验通过的待翻译文段...");
      }

      const { parentItem, pdfAttachment, paperKey, pdfKey, pdfLabel, cacheDir, paperTitle, attachBaseName, preset, parsed } = extracted;
      const rep = parsed.extractionReport || {};
      const layoutProfile = parsed.layoutProfile || null;
      const layoutLabel = (layoutProfile && layoutProfile.layoutLabel) || rep.layoutLabel || "单栏排版";
      const cleanedNotice =
        rep.removedFigureText || rep.removedHeaderFooter || rep.removedNoiseFragments || rep.removedAdjacentArticleBlocks
          ? `（已过滤图内文字 ${rep.removedFigureText || 0}、页眉脚注 ${rep.removedHeaderFooter || 0}、噪点 ${
              rep.removedNoiseFragments || 0
            }${
              rep.removedAdjacentArticleBlocks
                ? `、相邻杂志文章片段 ${rep.removedAdjacentArticleBlocks}`
                : ""
            }，合并断段 ${rep.mergedContinuations || 0}）`
          : "";

      const batches = buildHolisticBatches(parsed.paragraphs, Number(settings.maxChunkChars || 95000));
      const outline = buildPaperOutline(parsed.paragraphs);

      updateProgress(
        `2/5 已识别原文排版：${layoutLabel}；共 ${parsed.paragraphs.length} 段正文与 ${parsed.figures.length} 张插图${cleanedNotice}，开始${
          batches.length === 1 ? "整篇一次性" : ` ${batches.length} 段宏观连贯`
        }翻译...`
      );

      const translatedMap = new Map();
      let glossaryHint = "";
      let prevContextPairs = [];
      let usedModel = "";
      let usedProvider = "";

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const batch = batches[bIdx];
        if (batches.length > 1) {
          updateProgress(`2/5 正在翻译宏观段落组 ${bIdx + 1}/${batches.length}（携带全文大纲与衔接语境）...`);
        }
        const { systemPrompt, prompt } = buildBatchPrompt({
          batch,
          batchIndex: bIdx,
          totalBatches: batches.length,
          title: paperTitle,
          outline,
          layoutLabel,
          presetPrompt: preset.prompt,
          glossaryHint,
          prevContextPairs,
        });

        const res = await NS.AIClient.generate({
          task: "translate",
          providerId: options.providerId,
          model: options.model,
          systemPrompt,
          prompt,
        });

        usedModel = res.model || usedModel;
        usedProvider = res.providerId || usedProvider;

        const batchMap = parseTaggedTranslation(res.text, batch);
        for (const [k, v] of batchMap.entries()) {
          translatedMap.set(k, v);
        }

        // Seamless missing-paragraph continuation if model truncated a huge single-pass response
        const missing = batch.filter((p) => !translatedMap.has(p.id));
        if (missing.length > 0 && missing.length < batch.length) {
          updateProgress(`2/5 正在自动补全余下 ${missing.length} 段（保持无缝语境衔接）...`);
          const doneTail = batch
            .filter((p) => translatedMap.has(p.id))
            .slice(-3)
            .map((p) => ({ en: p.text, zh: translatedMap.get(p.id) }));
          const contReq = buildBatchPrompt({
            batch: missing,
            batchIndex: bIdx,
            totalBatches: batches.length,
            title: paperTitle,
            outline,
            layoutLabel,
            presetPrompt: preset.prompt,
            glossaryHint: glossaryHint || extractGlossarySnippet(doneTail),
            prevContextPairs: doneTail,
          });
          const contRes = await NS.AIClient.generate({
            task: "translate",
            providerId: options.providerId,
            model: options.model,
            systemPrompt: contReq.systemPrompt,
            prompt: contReq.prompt,
          });
          const contMap = parseTaggedTranslation(contRes.text, missing);
          for (const [k, v] of contMap.entries()) {
            translatedMap.set(k, v);
          }
        }

        // Accumulate terminology glossary + last 2 paragraphs context for subsequent macro-batches
        if (bIdx + 1 < batches.length) {
          const pairs = batch.map((p) => ({ en: p.text, zh: translatedMap.get(p.id) || "" }));
          const nextGloss = extractGlossarySnippet(pairs);
          if (nextGloss) {
            glossaryHint = glossaryHint ? glossaryHint + "；" + nextGloss : nextGloss;
          }
          prevContextPairs = pairs.slice(-2);
        }
      }

      // Build complete aligned paragraphs (carrying exact original PDF layout geometry)
      let alignedParagraphs = parsed.paragraphs.map((p) => ({
        id: p.id,
        page: p.page,
        section: p.section,
        column: p.column || "full",
        bandIndex: Number.isFinite(Number(p.bandIndex)) ? Number(p.bandIndex) : 0,
        subBandIndex: Number.isFinite(Number(p.subBandIndex)) ? Number(p.subBandIndex) : 0,
        blockRole: p.blockRole || (p.isHeading ? "heading-1" : p.isCaption ? "caption" : "body"),
        fontScale: p.fontScale || 1.0,
        isBold: Boolean(p.isBold),
        isHeading: Boolean(p.isHeading),
        isCaption: Boolean(p.isCaption),
        figureLabel: p.figureLabel || null,
        en: p.text,
        zh: translatedMap.get(p.id) || p.text,
      }));

      // Mandatory Step 3/5: Per-paragraph post-translation sentence integrity & split-sentence audit + auto-repair
      let integrityReport = null;
      if (NS.IntegrityChecker && typeof NS.IntegrityChecker.auditTranslatedParagraphs === "function") {
        updateProgress(`3/5 正在逐段检测 ${alignedParagraphs.length} 个译文分段是否存在残缺或完整句子被拆分...`);
        let audit = NS.IntegrityChecker.auditTranslatedParagraphs(alignedParagraphs);
        let repairedCount = 0;

        if (!audit.ok) {
          const repairIds = new Set();

          // 1. Automatically merge any split-sentence pairs back into complete paragraphs
          if (audit.splitPairs && audit.splitPairs.length > 0) {
            const mergedRes = NS.IntegrityChecker.mergeSplitPairs(alignedParagraphs, audit.splitPairs);
            alignedParagraphs = mergedRes.paragraphs;
            for (const id of mergedRes.mergedIds) repairIds.add(id);

            // Re-sync figure captionParagraphId / afterParagraphId after re-indexing
            for (const fig of parsed.figures || []) {
              if (!fig.label) continue;
              const matchCap = alignedParagraphs.find(
                (p) => p.isCaption && p.figureLabel === fig.label && (!fig.captionPage || p.page === fig.captionPage)
              );
              if (matchCap) {
                fig.captionParagraphId = matchCap.id;
                fig.afterParagraphId = matchCap.id;
              }
            }
          }

          // 2. Also collect any single paragraphs whose Chinese translation still has truncation/unbalanced brackets
          const postMergeAudit = NS.IntegrityChecker.auditTranslatedParagraphs(alignedParagraphs);
          for (const itemIssue of postMergeAudit.paragraphIssues || []) {
            if (itemIssue && itemIssue.id) repairIds.add(itemIssue.id);
          }

          const toRepair = alignedParagraphs.filter((p) => repairIds.has(p.id)).slice(0, 20);
          if (toRepair.length > 0) {
            updateProgress(
              `3/5 检测到 ${toRepair.length} 处断句/残缺分段，正在自动合并并重新完整翻译修复...`
            );
            try {
              const repairBatch = toRepair.map((p) => ({
                id: p.id,
                page: p.page,
                isHeading: p.isHeading,
                isCaption: p.isCaption,
                text: p.en,
              }));
              const repairPromptObj = buildBatchPrompt({
                batch: repairBatch,
                batchIndex: 0,
                totalBatches: 1,
                title: paperTitle,
                outline,
                layoutLabel,
                presetPrompt:
                  preset.prompt +
                  "\n\n【强制完整性修复指令】以下段落是经过断句合并与完整性复检后需要修复的分段。请严格逐字完整翻译每一段，确保每段首尾句子语义完整、括号成对闭合、绝不截断句子或遗漏末尾成分。",
                glossaryHint,
                prevContextPairs: [],
              });
              const repairRes = await NS.AIClient.generate({
                task: "translate",
                providerId: options.providerId,
                model: options.model,
                systemPrompt: repairPromptObj.systemPrompt,
                prompt: repairPromptObj.prompt,
              });
              const repairedMap = parseTaggedTranslation(repairRes.text, repairBatch);
              for (const p of alignedParagraphs) {
                if (repairedMap.has(p.id)) {
                  p.zh = repairedMap.get(p.id);
                  repairedCount++;
                }
              }
            } catch (_repairErr) {
              // Non-fatal: keep merged/existing text and record remaining issues in integrityReport
            }
          }

          audit = NS.IntegrityChecker.auditTranslatedParagraphs(alignedParagraphs);
        }

        integrityReport = {
          ok: audit.ok,
          totalChecked: audit.totalChecked,
          passedCount: audit.passedCount,
          repairedCount,
          issueParagraphCount: audit.issueParagraphCount,
          splitPairCount: audit.splitPairCount,
          remainingIssueIds: (audit.paragraphIssues || []).map((x) => x.id),
          summary:
            repairedCount > 0
              ? `${audit.summary}（已自动修复 ${repairedCount} 处）`
              : audit.summary,
        };
        updateProgress(`3/5 完整性检测完成：${integrityReport.summary}`);
      }

      // Optional post-translation summary/audit strictly at the end
      let postSummary = "";
      if (preset.appendSummaryAtEnd) {
        updateProgress("4/5 正在生成文末汇报总结与核心要点...");
        try {
          postSummary = await buildPostSummary({
            title: paperTitle,
            alignedParagraphs,
            preset,
            providerId: options.providerId,
            model: options.model,
          });
        } catch (_sumErr) {
          postSummary = "";
        }
      } else {
        updateProgress("4/5 正在组装双语对齐索引与嵌入论文插图...");
      }

      // Convert extracted figure files to compact data URIs ONLY for the self-contained HTML attachment
      // (alignment.json stores disk paths only to keep RAM & JSON tiny!)
      const figuresForHtml = [];
      for (const fig of parsed.figures || []) {
        let dataUri = "";
        if (fig.imagePath && (await IOUtils.exists(fig.imagePath))) {
          const b64 = await NS.AIClient.readFileAsBase64(fig.imagePath);
          const mime = NS.AIClient.guessMimeType(fig.imagePath);
          dataUri = `data:${mime};base64,${b64}`;
        }
        figuresForHtml.push({ ...fig, dataUri });
      }

      const translatedAt = new Date().toISOString();
      const alignmentRecord = {
        version: 1,
        parentItemKey: paperKey,
        pdfAttachmentKey: pdfKey || pdfAttachment.key,
        pdfLabel: pdfLabel || getAttachmentDisplayName(pdfAttachment),
        title: paperTitle,
        presetId: preset.id,
        presetName: preset.name,
        providerId: usedProvider,
        model: usedModel,
        translatedAt,
        pageCount: parsed.pageCount,
        layoutProfile,
        articleBoundary: parsed.articleBoundary || null,
        preserveOriginalLayout: settings.preserveOriginalLayout !== false,
        skippedSections: parsed.skippedSections || [],
        paragraphs: alignedParagraphs,
        figures: parsed.figures || [], // disk paths only -> minimal memory
        postSummary,
        integrityReport,
      };

      await NS.MemoryManager.saveAlignment(paperKey, alignmentRecord, pdfKey || pdfAttachment.key);

      const htmlContent = NS.HtmlRenderer.renderTranslatedHtml({
        title: paperTitle,
        meta: {
          parentItemKey: paperKey,
          pdfAttachmentKey: pdfKey || pdfAttachment.key,
          model: usedModel,
          providerId: usedProvider,
          translatedAt: new Date(translatedAt).toLocaleString(),
        },
        layoutProfile,
        preserveOriginalLayout: settings.preserveOriginalLayout !== false,
        paragraphs: alignedParagraphs,
        figures: figuresForHtml,
        postSummary,
      });

      // Also save disk copy of HTML inside cache dir for instant sidebar loading
      await IOUtils.writeUTF8(PathUtils.join(cacheDir, "translation.html"), htmlContent);

      let attachment = null;
      if (settings.autoAttachTranslation !== false) {
        updateProgress(`5/5 正在将《${attachBaseName || paperTitle}》译文放入原文献附件...`);
        attachment = await attachTranslatedHtmlToZotero(
          parentItem,
          htmlContent,
          attachBaseName || paperTitle,
          pdfKey || pdfAttachment.key
        );
      }

      updateProgress("翻译完成！已保存到原文献附件并建立本地双向选词缓存。");
      if (pw) pw.startCloseTimer(4500);

      return {
        ok: true,
        alignment: alignmentRecord,
        attachment,
      };
    } catch (err) {
      if (pw) {
        try {
          pw.addDescription("失败：" + (err && err.message ? err.message : String(err)));
          pw.startCloseTimer(8000);
        } catch (_e) {
          // ignore
        }
      }
      throw err;
    }
  }

  /**
   * Re-render the self-contained translated HTML attachment directly from local cached alignment.json
   * + local extracted figure files (0 AI calls, instant refresh after renderer/layout upgrades!).
   */
  async function rerenderTranslationAttachment(item, options = {}) {
    const { parentItem, pdfAttachment } = resolveParentAndPdf(item, options.pdfAttachmentKey || null);
    if (!parentItem) {
      throw new Error("未找到对应的文献条目。");
    }
    const paperKey = parentItem.key;
    const pdfKey = (options.pdfAttachmentKey || (pdfAttachment && pdfAttachment.key)) || null;
    const alignment = await NS.MemoryManager.loadAlignment(paperKey, pdfKey);
    if (!alignment || !Array.isArray(alignment.paragraphs) || alignment.paragraphs.length === 0) {
      throw new Error("未找到本地已缓存的译文数据，请先执行一次全文翻译。");
    }

    const settings = NS.Config.loadSettings();
    const cacheKey = NS.MemoryManager.makeCacheKey(paperKey, pdfKey);
    const cacheDir = await NS.MemoryManager.getPaperCacheDir(cacheKey);

    const figuresForHtml = [];
    for (const fig of alignment.figures || []) {
      let dataUri = "";
      if (fig.imagePath && (await IOUtils.exists(fig.imagePath))) {
        const b64 = await NS.AIClient.readFileAsBase64(fig.imagePath);
        const mime = NS.AIClient.guessMimeType(fig.imagePath);
        dataUri = `data:${mime};base64,${b64}`;
      }
      figuresForHtml.push({ ...fig, dataUri });
    }

    const paperTitle = alignment.title || (parentItem.getField && parentItem.getField("title")) || "Untitled";
    const allPdfs = listPdfAttachments(parentItem);
    const pdfLabel = alignment.pdfLabel || (pdfAttachment ? getAttachmentDisplayName(pdfAttachment) : "");
    const attachBaseName = allPdfs.length > 1 && pdfLabel ? pdfLabel.replace(/\.pdf$/i, "") : paperTitle;

    const htmlContent = NS.HtmlRenderer.renderTranslatedHtml({
      title: paperTitle,
      meta: {
        parentItemKey: paperKey,
        pdfAttachmentKey: pdfKey || alignment.pdfAttachmentKey || "",
        model: alignment.model || "Antigravity",
        providerId: alignment.providerId || "antigravity",
        translatedAt: new Date(alignment.translatedAt || Date.now()).toLocaleString(),
      },
      layoutProfile: alignment.layoutProfile || null,
      preserveOriginalLayout: settings.preserveOriginalLayout !== false,
      paragraphs: alignment.paragraphs,
      figures: figuresForHtml,
      postSummary: alignment.postSummary || "",
    });

    await IOUtils.writeUTF8(PathUtils.join(cacheDir, "translation.html"), htmlContent);
    const attachment = await attachTranslatedHtmlToZotero(parentItem, htmlContent, attachBaseName, pdfKey);
    return { ok: true, attachment };
  }

  NS.Translator = {
    TRANSLATION_TAG,
    SOURCE_PDF_TAG_PREFIX,
    TRANSLATION_TITLE_PREFIX,
    listPdfAttachments,
    getAttachmentDisplayName,
    getSourcePdfKeyFromTranslation,
    resolveParentAndPdf,
    findExistingTranslationAttachment,
    buildHolisticBatches,
    parseTaggedTranslation,
    extractPaperForReview,
    translatePaperItem,
    rerenderTranslationAttachment,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
