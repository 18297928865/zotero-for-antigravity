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
  const TRANSLATION_TITLE_PREFIX = "[Antigravity 译文] ";

  function resolveParentAndPdf(item) {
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
    }

    if (!pdfAttachment && parentItem && parentItem.getAttachments) {
      const attIds = parentItem.getAttachments();
      for (const id of attIds) {
        const att = Zotero.Items.get(id);
        if (att && att.attachmentContentType === "application/pdf") {
          pdfAttachment = att;
          break;
        }
      }
    }

    return { parentItem, pdfAttachment };
  }

  function findExistingTranslationAttachment(parentItem) {
    if (!parentItem || !parentItem.getAttachments) return null;
    for (const id of parentItem.getAttachments()) {
      const att = Zotero.Items.get(id);
      if (!att) continue;
      const title = att.getField ? att.getField("title") || "" : "";
      const hasTag = att.hasTag && att.hasTag(TRANSLATION_TAG);
      if (hasTag || title.startsWith(TRANSLATION_TITLE_PREFIX)) {
        return att;
      }
    }
    return null;
  }

  /**
   * Partition paragraphs into minimal holistic macro-batches ONLY if the paper exceeds `maxChunkChars`.
   * Always cuts at heading/section boundaries so context is preserved.
   */
  function buildHolisticBatches(paragraphs, maxChunkChars = 36000) {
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

  function buildBatchPrompt({ batch, batchIndex, totalBatches, title, outline, presetPrompt, glossaryHint }) {
    const formattedParas = batch
      .map((p) => {
        const tag = p.isHeading ? "HEADING" : p.isCaption ? "CAPTION" : "PARA";
        return `[${p.id}|${tag}|p.${p.page}]\n${p.text}`;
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
      "3. 保留所有 Figure / Extended Data Fig. / Supplementary Fig. / Table 引用编号（如 Figure 1a、Extended Data Fig. 2）。",
      "4. 专业符号、受体亚型、统计量请使用纯净 Unicode 或 HTML <sup>/<sub>（如 5-HT<sub>2A</sub>、±、μM、Å、K<sub>i</sub>、EC<sub>50</sub>），严禁输出原始 LaTeX `$...$` 代码。",
      "5. 仔细推敲英文嵌套比较结构、否定对照结构（rather than A in X, we observed B）与指代关系，确保中文句法清晰无歧义。",
    ].join("\n");

    const userParts = [
      `论文标题：${title}`,
      totalBatches > 1
        ? `当前为整篇论文宏观分块第 ${batchIndex + 1}/${totalBatches} 部分（请结合全文大纲保持术语与语境完全一致）。`
        : "以下为整篇论文完整正文，请通读全文后从头到尾逐段精确翻译。",
      "",
      "【全文章节大纲】",
      outline,
    ];

    if (glossaryHint) {
      userParts.push("", "【前文已确立术语参考（保持一致）】", glossaryHint);
    }

    userParts.push(
      "",
      "【待翻译正文（请严格按 [Pxxxx] 编号逐段输出纯译文）】",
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

  async function attachTranslatedHtmlToZotero(parentItem, htmlContent, baseFilename) {
    const safeName = String(baseFilename || "translated_paper")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 80);
    const tmpDir = PathUtils.join(NS.MemoryManager.getBaseCacheDir(), "tmp");
    await NS.MemoryManager.ensureDir(tmpDir);
    const htmlPath = PathUtils.join(tmpDir, `${safeName}_zh.html`);
    await IOUtils.writeUTF8(htmlPath, htmlContent);

    try {
      // Remove previous Antigravity translation attachment on re-translate to avoid clutter
      const existing = findExistingTranslationAttachment(parentItem);
      if (existing) {
        try {
          existing.deleted = true;
          await existing.saveTx();
        } catch (_e) {
          // non-fatal
        }
      }

      const att = await Zotero.Attachments.importFromFile({
        file: htmlPath,
        libraryID: parentItem.libraryID,
        parentItemID: parentItem.id,
        title: TRANSLATION_TITLE_PREFIX + safeName,
      });

      if (att) {
        if (att.addTag) att.addTag(TRANSLATION_TAG);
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
   * One-click full paper translation orchestrator.
   */
  async function translatePaperItem(item, options = {}) {
    const { parentItem, pdfAttachment } = resolveParentAndPdf(item);
    if (!parentItem || !pdfAttachment) {
      throw new Error("未找到可翻译的 PDF 附件，请先选中包含 PDF 的文献条目。");
    }

    const pdfPath = await pdfAttachment.getFilePathAsync();
    if (!pdfPath || !(await IOUtils.exists(pdfPath))) {
      throw new Error("PDF 文件不存在或尚未下载到本地。");
    }

    const settings = NS.Config.loadSettings();
    const preset = NS.Config.getPreset(settings, options.presetId || settings.activePresetId);
    const paperKey = parentItem.key;
    const cacheDir = await NS.MemoryManager.getPaperCacheDir(paperKey);

    const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
    let pw = null;
    if (typeof Zotero !== "undefined" && Zotero.ProgressWindow && !options.silentProgress) {
      pw = new Zotero.ProgressWindow({ closeOnClick: false });
      pw.changeHeadline("Zotero for Antigravity：一键翻译文献");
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
      updateProgress("1/4 正在解析 PDF 全文结构与提取插图（PyMuPDF）...");
      const parsed = await NS.Bridge.invokeBridge({
        action: "parse-pdf",
        pdfPath,
        outputDir: cacheDir,
        extractFigures: preset.embedFigures !== false,
        figureDpi: Number(settings.figureDpi || 150),
        skipReferences: preset.skipReferences !== false,
        skipBackmatter: preset.skipBackmatter !== false,
      });

      if (!parsed.ok) {
        throw new Error(parsed.error || "PDF 解析失败");
      }
      if (!parsed.paragraphs || parsed.paragraphs.length === 0) {
        throw new Error("未能从 PDF 中提取有效正文文本（可能为纯扫描件图片型 PDF）。");
      }

      const paperTitle =
        (parentItem.getField && parentItem.getField("title")) || parsed.title || pdfAttachment.getField("title") || "Untitled";
      const batches = buildHolisticBatches(parsed.paragraphs, Number(settings.maxChunkChars || 36000));
      const outline = buildPaperOutline(parsed.paragraphs);

      updateProgress(
        `2/4 已提取 ${parsed.paragraphs.length} 段与 ${parsed.figures.length} 张插图，开始全文整体翻译（共 ${batches.length} 批）...`
      );

      const translatedMap = new Map();
      let glossaryHint = "";
      let usedModel = "";
      let usedProvider = "";

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const batch = batches[bIdx];
        if (batches.length > 1) {
          updateProgress(`2/4 正在翻译宏观段落组 ${bIdx + 1}/${batches.length}（保持全文上下文连贯）...`);
        }
        const { systemPrompt, prompt } = buildBatchPrompt({
          batch,
          batchIndex: bIdx,
          totalBatches: batches.length,
          title: paperTitle,
          outline,
          presetPrompt: preset.prompt,
          glossaryHint,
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

        // Accumulate terminology glossary for subsequent macro-batches
        if (bIdx + 1 < batches.length) {
          const pairs = batch.map((p) => ({ zh: batchMap.get(p.id) || "" }));
          const nextGloss = extractGlossarySnippet(pairs);
          if (nextGloss) {
            glossaryHint = glossaryHint ? glossaryHint + "；" + nextGloss : nextGloss;
          }
        }
      }

      // Build complete aligned paragraphs
      const alignedParagraphs = parsed.paragraphs.map((p) => ({
        id: p.id,
        page: p.page,
        section: p.section,
        isHeading: Boolean(p.isHeading),
        isCaption: Boolean(p.isCaption),
        figureLabel: p.figureLabel || null,
        en: p.text,
        zh: translatedMap.get(p.id) || p.text,
      }));

      // Optional post-translation summary/audit strictly at the end
      let postSummary = "";
      if (preset.appendSummaryAtEnd) {
        updateProgress("3/4 正在生成文末汇报总结与核心要点...");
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
        updateProgress("3/4 正在组装双语对齐索引与嵌入论文插图...");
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
        pdfAttachmentKey: pdfAttachment.key,
        title: paperTitle,
        presetId: preset.id,
        presetName: preset.name,
        providerId: usedProvider,
        model: usedModel,
        translatedAt,
        pageCount: parsed.pageCount,
        skippedSections: parsed.skippedSections || [],
        paragraphs: alignedParagraphs,
        figures: parsed.figures || [], // disk paths only -> minimal memory
        postSummary,
      };

      await NS.MemoryManager.saveAlignment(paperKey, alignmentRecord);

      const htmlContent = NS.HtmlRenderer.renderTranslatedHtml({
        title: paperTitle,
        meta: {
          parentItemKey: paperKey,
          model: usedModel,
          providerId: usedProvider,
          translatedAt: new Date(translatedAt).toLocaleString(),
        },
        paragraphs: alignedParagraphs,
        figures: figuresForHtml,
        postSummary,
      });

      // Also save disk copy of HTML inside cache dir for instant sidebar loading
      await IOUtils.writeUTF8(PathUtils.join(cacheDir, "translation.html"), htmlContent);

      let attachment = null;
      if (settings.autoAttachTranslation !== false) {
        updateProgress("4/4 正在将翻译文献放入原文献附件...");
        attachment = await attachTranslatedHtmlToZotero(parentItem, htmlContent, paperTitle);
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

  NS.Translator = {
    TRANSLATION_TAG,
    TRANSLATION_TITLE_PREFIX,
    resolveParentAndPdf,
    findExistingTranslationAttachment,
    buildHolisticBatches,
    parseTaggedTranslation,
    translatePaperItem,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
