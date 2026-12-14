/* global Zotero, IOUtils, PathUtils */
/**
 * Zotero for Antigravity - Notes & Image Notes Service
 *
 * Supports:
 * 1. Saving a single Q&A turn (with optional quote & embedded image) to a child Zotero Note
 * 2. AI synthesis of multiple Q&A turns into a structured child Zotero Note
 * 3. First-class Image Notes (from PDF area selection, clipboard paste, drag-drop, file picker, or extracted figures)
 *    using Zotero's native embedded-image attachment mechanism (`data-attachment-key`) to avoid SQLite bloat.
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  function escapeHtml(str) {
    return NS.HtmlRenderer
      ? NS.HtmlRenderer.escapeHtml(str)
      : String(str || "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
  }

  function markdownToNoteHtml(md) {
    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inList = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        continue;
      }
      if (/^###\s+/.test(line)) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        out.push(`<h3>${formatInline(line.replace(/^###\s+/, ""))}</h3>`);
      } else if (/^##\s+/.test(line)) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        out.push(`<h2>${formatInline(line.replace(/^##\s+/, ""))}</h2>`);
      } else if (/^#\s+/.test(line)) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        out.push(`<h1>${formatInline(line.replace(/^#\s+/, ""))}</h1>`);
      } else if (/^[-*•]\s+/.test(line)) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${formatInline(line.replace(/^[-*•]\s+/, ""))}</li>`);
      } else {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        out.push(`<p>${formatInline(line)}</p>`);
      }
    }
    if (inList) out.push("</ul>");
    return out.join("\n");
  }

  function formatInline(text) {
    if (NS.HtmlRenderer && NS.HtmlRenderer.sanitizeAcademicProseToHtml) {
      return NS.HtmlRenderer.sanitizeAcademicProseToHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
    }
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  function listChildNotes(parentItem) {
    if (!parentItem || !parentItem.getNotes) return [];
    const noteIds = parentItem.getNotes();
    const notes = [];
    for (const id of noteIds) {
      const note = Zotero.Items.get(id);
      if (!note || note.deleted) continue;
      const title =
        (typeof note.getNoteTitle === "function" && note.getNoteTitle()) ||
        (note.getNote ? note.getNote().replace(/<[^>]+>/g, " ").trim().slice(0, 48) : "") ||
        "未命名笔记";
      notes.push({ id: note.id, key: note.key, title });
    }
    return notes;
  }

  async function getOrCreateNote(parentItem, targetNoteId, defaultTitleHtml) {
    if (targetNoteId && targetNoteId !== "new") {
      const existing = Zotero.Items.get(Number(targetNoteId));
      if (existing && !existing.deleted && existing.isNote && existing.isNote()) {
        return existing;
      }
    }
    const note = new Zotero.Item("note");
    note.libraryID = parentItem.libraryID;
    note.parentID = parentItem.id;
    note.setNote(`<div data-schema-version="9">${defaultTitleHtml || ""}</div>`);
    await note.saveTx();
    return note;
  }

  async function appendHtmlToNote(noteItem, htmlFragment) {
    const current = noteItem.getNote() || "";
    let updated;
    if (current.includes("</div>")) {
      const idx = current.lastIndexOf("</div>");
      updated = current.slice(0, idx) + "\n" + htmlFragment + "\n" + current.slice(idx);
    } else {
      updated = `<div data-schema-version="9">${current}\n${htmlFragment}</div>`;
    }
    noteItem.setNote(updated);
    await noteItem.saveTx();
    return noteItem;
  }

  /**
   * Compress & import an image natively for Zotero Notes, returning its attachment key & dimensions.
   * NOTE: Zotero 7-10's `Zotero.Attachments.importEmbeddedImage({ blob, parentItemID })` requires:
   *   1) A genuine DOM `Blob` (with `.type`, `.size`, `.slice()`)
   *   2) `parentItemID` set to the NOTE item's ID (not the parent regular paper item's ID!)
   */
  async function importImageForNote(targetNoteItem, imageFilePath, label = "image") {
    if (!imageFilePath || !(await IOUtils.exists(imageFilePath))) {
      throw new Error("图片文件不存在：" + imageFilePath);
    }
    if (!targetNoteItem || !targetNoteItem.id) {
      throw new Error("缺少目标笔记对象，无法导入内嵌图片。");
    }

    const tmpDir = PathUtils.join(NS.MemoryManager.getBaseCacheDir(), "tmp");
    await NS.MemoryManager.ensureDir(tmpDir);
    const safeLabel = String(label || "img").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40);
    const outPath = PathUtils.join(tmpDir, `${safeLabel}_${Date.now().toString(36)}.png`);

    let finalPath = imageFilePath;
    let width = null;
    let height = null;
    let shouldDeleteOut = false;

    try {
      const comp = await NS.Bridge.invokeBridge({
        action: "compress-image",
        inputPath: imageFilePath,
        outputPath: outPath,
        maxDim: 1400,
      });
      if (comp && comp.ok && (await IOUtils.exists(outPath))) {
        finalPath = outPath;
        width = comp.width || null;
        height = comp.height || null;
        shouldDeleteOut = true;
      }
    } catch (_e) {
      // Fall back to original image if Python/Pillow unavailable
    }

    try {
      let att = null;
      const mime = (NS.AIClient && NS.AIClient.guessMimeType(finalPath)) || "image/png";
      const win = typeof Zotero !== "undefined" && Zotero.getMainWindow ? Zotero.getMainWindow() : null;
      const BlobCtor = (win && win.Blob) || (typeof Blob !== "undefined" ? Blob : null);

      if (Zotero.Attachments && typeof Zotero.Attachments.importEmbeddedImage === "function" && BlobCtor) {
        const bytes = await IOUtils.read(finalPath);
        const blob = new BlobCtor([bytes], { type: mime });
        att = await Zotero.Attachments.importEmbeddedImage({
          blob,
          parentItemID: targetNoteItem.id,
        });
      }
      if (!att) {
        att = await Zotero.Attachments.importFromFile({
          libraryID: targetNoteItem.libraryID,
          parentItemID: targetNoteItem.parentID || targetNoteItem.id,
          file: finalPath,
          title: `[图片笔记] ${safeLabel}`,
        });
      }
      return {
        attachmentKey: att.key,
        attachmentId: att.id,
        width,
        height,
      };
    } finally {
      if (shouldDeleteOut) {
        try {
          await IOUtils.remove(outPath, { ignoreAbsent: true });
        } catch (_e) {
          // ignore
        }
      }
    }
  }

  /**
   * Write a base64 Data URL (e.g. from clipboard paste or drag-drop) to a temp file on disk.
   */
  async function writeDataUrlToTempImage(dataUrl, prefix = "paste") {
    const match = String(dataUrl || "").match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) {
      throw new Error("无效的图片数据格式。");
    }
    const mime = match[1].toLowerCase();
    const ext = mime.includes("jpeg") || mime.includes("jpg") ? ".jpg" : mime.includes("webp") ? ".webp" : ".png";
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const tmpDir = PathUtils.join(NS.MemoryManager.getBaseCacheDir(), "images");
    await NS.MemoryManager.ensureDir(tmpDir);
    const filePath = PathUtils.join(
      tmpDir,
      `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}${ext}`
    );
    await IOUtils.write(filePath, bytes);
    return filePath;
  }

  /**
   * Create or append an Image Note (embedded image + optional title/caption + source page).
   */
  async function addImageNote(parentItem, { imagePath, caption, title, page, targetNoteId }) {
    const noteTitle = title ? `<h2>[图片笔记] ${escapeHtml(title)}</h2>` : `<h2>[图片笔记] ${escapeHtml((parentItem.getField && parentItem.getField("title")) || "")}</h2>`;
    const note = await getOrCreateNote(parentItem, targetNoteId || "new", targetNoteId && targetNoteId !== "new" ? "" : noteTitle);
    const imported = await importImageForNote(note, imagePath, title || "image_note");
    const dimAttrs =
      imported.width && imported.height
        ? ` width="${Math.min(imported.width, 720)}"`
        : "";
    const heading = title ? `<h3>${escapeHtml(title)}${page ? ` (p.${escapeHtml(page)})` : ""}</h3>` : "";
    const imgHtml = `<p><img data-attachment-key="${escapeHtml(imported.attachmentKey)}" alt="${escapeHtml(
      title || "Image Note"
    )}"${dimAttrs}></p>`;
    const capHtml = caption ? markdownToNoteHtml(caption) : "";
    const timeHtml = `<p><em>记录于 ${escapeHtml(new Date().toLocaleString())} · Zotero for Antigravity 图片笔记</em></p>`;

    await appendHtmlToNote(note, `<hr>${heading}${imgHtml}${capHtml}${timeHtml}`);
    return note;
  }

  /**
   * Save a single Q&A turn into a Zotero child note (including quote & attached images).
   */
  async function saveQATurnToNote(parentItem, turn, targetNoteId = "new") {
    const paperTitle = (parentItem.getField && parentItem.getField("title")) || "文献问答笔记";
    const note = await getOrCreateNote(
      parentItem,
      targetNoteId,
      targetNoteId === "new" ? `<h1>[AI 问答笔记] ${escapeHtml(paperTitle)}</h1>` : ""
    );

    const parts = ["<hr>"];
    parts.push(`<h3>Q：${escapeHtml(turn.question || "")}</h3>`);
    if (turn.selectedText) {
      parts.push(
        `<blockquote><p><strong>选中原文${turn.page ? ` (p.${escapeHtml(turn.page)})` : ""}：</strong>${escapeHtml(
          turn.selectedText
        )}</p></blockquote>`
      );
    }

    for (const imgPath of turn.imagePaths || []) {
      if (await IOUtils.exists(imgPath)) {
        const imported = await importImageForNote(note, imgPath, "qa_fig");
        parts.push(`<p><img data-attachment-key="${escapeHtml(imported.attachmentKey)}" alt="QA Figure"></p>`);
      }
    }

    parts.push(`<div>${markdownToNoteHtml(turn.answer || "")}</div>`);
    parts.push(
      `<p><em>来源：Zotero for Antigravity（${escapeHtml(turn.model || "Antigravity")} · ${escapeHtml(
        new Date(turn.timestamp || Date.now()).toLocaleString()
      )}）</em></p>`
    );

    await appendHtmlToNote(note, parts.join("\n"));
    return note;
  }

  /**
   * Ask AI to integrate/synthesize multiple Q&A turns into one structured Zotero Note.
   */
  async function synthesizeQAsToNote(parentItem, turns, { targetNoteId = "new", extraInstruction = "" } = {}) {
    if (!turns || turns.length === 0) {
      throw new Error("请至少勾选 1 条问答记录再进行整合。");
    }

    const paperTitle = (parentItem.getField && parentItem.getField("title")) || "Untitled Paper";
    const qaTranscript = turns
      .map((t, idx) => {
        const lines = [`### 问答 ${idx + 1}`];
        if (t.selectedText) lines.push(`- 关联选段${t.page ? ` (p.${t.page})` : ""}：${t.selectedText}`);
        if (t.imagePaths && t.imagePaths.length > 0) lines.push(`- 关联图片数：${t.imagePaths.length}`);
        lines.push(`- 提问：${t.question}`);
        lines.push(`- 回答：${t.answer}`);
        return lines.join("\n");
      })
      .join("\n\n");

    const systemPrompt = [
      "你是严谨的学术文献笔记整理专家。",
      "请将用户围绕同一篇论文的多次 AI 问答记录进行去重、逻辑重组与深度整合，生成一份结构清晰、可直接存入 Zotero 的高质量精读笔记。",
      "要求：",
      "1. 使用清晰的二级/三级标题（## / ###）与要点列表组织内容；",
      "2. 完整保留所有关键实验数据、页码引用、Figure 编号与英文专业术语（中英对照）；",
      "3. 不要编造问答中未出现的结论；",
      "4. 数学符号与受体亚型使用纯净 Unicode 或 <sup>/<sub>，不要输出原始 `$` LaTeX 代码。",
    ].join("\n");

    const prompt = [
      `论文标题：${paperTitle}`,
      extraInstruction ? `用户附加整合要求：${extraInstruction}` : "",
      "",
      `以下共 ${turns.length} 条问答记录，请整合为一份完整的精读笔记：`,
      "",
      qaTranscript,
    ]
      .filter(Boolean)
      .join("\n");

    const res = await NS.AIClient.generate({
      task: "chat",
      systemPrompt,
      prompt,
    });

    // Also embed any unique images referenced in the synthesized turns at the bottom gallery
    const uniqueImages = [];
    const seen = new Set();
    for (const t of turns) {
      for (const p of t.imagePaths || []) {
        if (p && !seen.has(p) && (await IOUtils.exists(p))) {
          seen.add(p);
          uniqueImages.push(p);
        }
      }
    }

    const note = await getOrCreateNote(parentItem, targetNoteId, "");

    const imgFragments = [];
    for (let i = 0; i < uniqueImages.length; i++) {
      const imported = await importImageForNote(note, uniqueImages[i], `synth_fig_${i + 1}`);
      imgFragments.push(
        `<p><img data-attachment-key="${escapeHtml(imported.attachmentKey)}" alt="附图 ${i + 1}"></p>`
      );
    }

    const bodyHtml = [
      `<h1>[AI 整合精读笔记] ${escapeHtml(paperTitle)}</h1>`,
      `<p><em>由 Zotero for Antigravity（${escapeHtml(res.model || "Antigravity")}）整合 ${turns.length} 条问答生成 · ${escapeHtml(
        new Date().toLocaleString()
      )}</em></p>`,
      markdownToNoteHtml(res.text || ""),
      imgFragments.length > 0 ? `<h2>关联论文插图</h2>\n${imgFragments.join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    await appendHtmlToNote(note, bodyHtml);
    return { note, synthesizedText: res.text, model: res.model };
  }

  NS.NotesService = {
    listChildNotes,
    importImageForNote,
    writeDataUrlToTempImage,
    addImageNote,
    saveQATurnToNote,
    synthesizeQAsToNote,
    markdownToNoteHtml,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
