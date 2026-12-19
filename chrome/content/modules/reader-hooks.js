/* global Zotero, IOUtils */
/**
 * Zotero for Antigravity - PDF & Snapshot Reader Hooks
 *
 * Hooks into Zotero 7-10 official Reader APIs:
 * 1. `renderTextSelectionPopup`:
 *    - ZERO-AI instant bidirectional lookup right inside the selection popup!
 *      * Original PDF open -> selects English -> shows cached Chinese translation immediately
 *      * Translated HTML open -> selects Chinese -> shows cached English original immediately
 *    - "问 Antigravity" button -> sends selected text + page to Sidebar AI Q&A
 * 2. `createAnnotationContextMenu` & `renderSidebarAnnotationHeader`:
 *    - For area/image annotations: "用此图片问 AI" and "添加为图片笔记"
 *    - For text annotations: "用此高亮问 AI" and "查看本地译文"
 * 3. `renderToolbar`:
 *    - Quick one-click "翻译全文" button right in the Reader toolbar
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const REGISTERED_HANDLERS = [];

  function appendSafeFormattedText(doc, container, rawText) {
    const text = String(rawText || "");
    const tagRe = /<(sup|sub|i|em|b|strong)>([\s\S]*?)<\/\1>/gi;
    let lastIndex = 0;
    let m;
    while ((m = tagRe.exec(text)) !== null) {
      if (m.index > lastIndex) {
        container.appendChild(doc.createTextNode(text.slice(lastIndex, m.index).replace(/<[^>]+>/g, "")));
      }
      const el = doc.createElement(m[1].toLowerCase());
      el.textContent = m[2].replace(/<[^>]+>/g, "");
      container.appendChild(el);
      lastIndex = tagRe.lastIndex;
    }
    if (lastIndex < text.length) {
      container.appendChild(doc.createTextNode(text.slice(lastIndex).replace(/<[^>]+>/g, "")));
    }
  }

  function resolveParentFromReader(reader) {
    if (!reader || !reader.itemID) return { parentItem: null, attItem: null };
    const attItem = Zotero.Items.get(reader.itemID);
    if (!attItem) return { parentItem: null, attItem: null };
    const parentItem = attItem.parentItemID ? Zotero.Items.get(attItem.parentItemID) : attItem;
    return { parentItem: parentItem || attItem, attItem };
  }

  async function resolveAnnotationImagePath(annotationOrItem) {
    if (!annotationOrItem) return null;
    if (annotationOrItem.annotationImagePath && (await IOUtils.exists(annotationOrItem.annotationImagePath))) {
      return annotationOrItem.annotationImagePath;
    }
    try {
      if (Zotero.Annotations && typeof Zotero.Annotations.getCacheImagePath === "function") {
        const p = Zotero.Annotations.getCacheImagePath(annotationOrItem);
        if (p && (await IOUtils.exists(p))) return p;
      }
    } catch (_e) {
      // ignore
    }
    return null;
  }

  function isTranslatedAttachment(attItem) {
    if (!attItem) return false;
    const title = attItem.getField ? attItem.getField("title") || "" : "";
    const hasTag = attItem.hasTag && attItem.hasTag(NS.Translator.TRANSLATION_TAG);
    return Boolean(hasTag || title.startsWith(NS.Translator.TRANSLATION_TITLE_PREFIX));
  }

  function registerListener(type, handler, pluginID) {
    if (typeof Zotero === "undefined" || !Zotero.Reader || !Zotero.Reader.registerEventListener) return;
    Zotero.Reader.registerEventListener(type, handler, pluginID);
    REGISTERED_HANDLERS.push({ type, handler });
  }

  function registerAll(pluginID) {
    unregisterAll();

    // 1. Text Selection Popup: ZERO-AI instant lookup + Ask AI button
    registerListener(
      "renderTextSelectionPopup",
      (event) => {
        try {
          const { reader, doc, params, append } = event;
          const annotation = params && params.annotation;
          const selectedText = String((annotation && annotation.text) || "").trim();
          if (!selectedText || selectedText.length < 2) return;

          const { parentItem, attItem } = resolveParentFromReader(reader);
          if (!parentItem) return;

          const pageIndex =
            annotation && annotation.position && typeof annotation.position.pageIndex === "number"
              ? annotation.position.pageIndex + 1
              : null;

          if (!doc.getElementById("ag-popup-style")) {
            const pst = doc.createElement("style");
            pst.id = "ag-popup-style";
            pst.textContent = `
              .ag-pop-btn {
                padding: 3px 9px;
                border-radius: 6px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
              }
              .ag-pop-btn:active { transform: scale(0.95); }
              .ag-pop-ask {
                border: 1px solid #3b82f6;
                background: #eff6ff;
                color: #1d4ed8;
              }
              .ag-pop-ask:hover {
                background: #2563eb;
                border-color: #2563eb;
                color: #ffffff;
              }
              .ag-pop-lookup {
                border: 1px solid #10b981;
                background: #ecfdf5;
                color: #047857;
              }
              .ag-pop-lookup:hover {
                background: #059669;
                border-color: #059669;
                color: #ffffff;
              }
            `;
            (doc.head || doc.documentElement).appendChild(pst);
          }

          const wrapper = doc.createElement("div");
          wrapper.style.cssText =
            "display:flex;flex-direction:column;gap:6px;margin-top:6px;padding-top:6px;border-top:1px solid rgba(128,128,128,0.25);max-width:340px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;";

          const btnRow = doc.createElement("div");
          btnRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;align-items:center;";

          // Button 1: Ask Antigravity AI (opens right sidebar & focuses Q&A tab with real-time confirmation!)
          const askBtn = doc.createElement("button");
          askBtn.type = "button";
          askBtn.className = "ag-pop-btn ag-pop-ask";
          askBtn.textContent = "问 Antigravity";
          askBtn.addEventListener("click", async () => {
            askBtn.textContent = "已发至问答 ✓";
            try {
              if (typeof reader.setContextPaneOpen === "function") {
                await reader.setContextPaneOpen(true);
              }
              if (NS.SidebarUI && NS.SidebarUI.attachSelectionToQA) {
                NS.SidebarUI.attachSelectionToQA({
                  parentItem,
                  selectedText,
                  page: pageIndex,
                  reader,
                });
              }
            } catch (e) {
              askBtn.textContent = "发送失败";
              if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(e);
            }
          });
          btnRow.appendChild(askBtn);

          // Button 2: Instant Local Lookup (Zero AI!)
          const lookupBox = doc.createElement("div");
          lookupBox.style.cssText =
            "display:none;font-size:12.5px;line-height:1.55;max-height:170px;overflow-y:auto;padding:7px 9px;border-radius:6px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.28);white-space:pre-wrap;word-break:break-word;";

          const lookupBtn = doc.createElement("button");
          lookupBtn.type = "button";
          lookupBtn.className = "ag-pop-btn ag-pop-lookup";
          const inTranslatedDoc = isTranslatedAttachment(attItem);
          const activePdfKey = inTranslatedDoc
            ? NS.Translator.getSourcePdfKeyFromTranslation(attItem)
            : attItem && attItem.attachmentContentType === "application/pdf"
              ? attItem.key
              : null;
          lookupBtn.textContent = inTranslatedDoc ? "查看英文原文" : "查看本地译文";

          const runLocalLookup = async (silentIfMissing) => {
            const alignment = await NS.MemoryManager.loadAlignment(parentItem.key, activePdfKey);
            if (!alignment) {
              if (!silentIfMissing) {
                lookupBox.style.display = "block";
                lookupBox.textContent = "该文件尚未生成本地译文缓存，请点击工具栏或边栏「一键翻译」。";
              }
              return;
            }
            const hit = inTranslatedDoc
              ? NS.Alignment.lookupEnglishForChinese(alignment, selectedText)
              : NS.Alignment.lookupAuto(alignment, selectedText, pageIndex);
            if (!hit) {
              if (!silentIfMissing) {
                lookupBox.style.display = "block";
                lookupBox.textContent = "未在本地译文缓存中匹配到对应段落（可能属于未翻译的参考文献或页眉）。";
              }
              return;
            }
            const label = hit.direction === "zh->en" ? "对应英文原文（本地缓存 · 0 AI 消耗）" : "对应中文译文（本地缓存 · 0 AI 消耗）";
            const textToShow =
              hit.direction === "zh->en"
                ? hit.isPartial
                  ? `${hit.matchedExcerpt}\n\n[完整段]\n${hit.fullOriginal}`
                  : hit.fullOriginal
                : hit.isPartial
                  ? `${hit.matchedExcerpt}\n\n[完整段]\n${hit.fullTranslation}`
                  : hit.fullTranslation;

            lookupBox.style.display = "block";
            lookupBox.replaceChildren();
            const head = doc.createElement("div");
            head.style.cssText = "font-size:11px;font-weight:600;color:#047857;margin-bottom:4px;";
            head.textContent = `${label}${hit.page ? ` · p.${hit.page}` : ""}`;
            const body = doc.createElement("div");
            appendSafeFormattedText(doc, body, textToShow);
            lookupBox.appendChild(head);
            lookupBox.appendChild(body);

            // Also highlight in sidebar if sidebar is open
            if (NS.SidebarUI && NS.SidebarUI.highlightLookupResult) {
              NS.SidebarUI.highlightLookupResult(parentItem.key, hit);
            }
          };

          lookupBtn.addEventListener("click", () => {
            runLocalLookup(false);
          });
          btnRow.appendChild(lookupBtn);

          wrapper.appendChild(btnRow);
          wrapper.appendChild(lookupBox);
          append(wrapper);

          // Automatically show cached lookup immediately if alignment cache already exists (ZERO AI!)
          NS.MemoryManager.hasAlignment(parentItem.key, activePdfKey).then((exists) => {
            if (exists) {
              runLocalLookup(true);
            }
          });
        } catch (err) {
          if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(err);
        }
      },
      pluginID
    );

    // 2. Annotation Context Menu (handles Image / Area selection & Text Highlights)
    registerListener(
      "createAnnotationContextMenu",
      (event) => {
        try {
          const { reader, params, append } = event;
          const ids = (params && params.ids) || [];
          if (ids.length === 0) return;

          const { parentItem } = resolveParentFromReader(reader);
          if (!parentItem) return;

          const firstId = ids[0];
          const annotItem =
            Zotero.Items.getByLibraryAndKey(parentItem.libraryID, firstId) || Zotero.Items.get(firstId);
          if (!annotItem) return;

          const annotType = annotItem.annotationType || "";
          const isImage = annotType === "image";

          append({
            label: isImage ? "Antigravity：用此图片问 AI" : "Antigravity：用此选段问 AI",
            async onCommand() {
              const imagePath = isImage ? await resolveAnnotationImagePath(annotItem) : null;
              const selectedText = annotItem.annotationText || annotItem.annotationComment || "";
              const page = annotItem.annotationPageLabel ? Number(annotItem.annotationPageLabel) || null : null;
              if (typeof reader.setContextPaneOpen === "function") {
                await reader.setContextPaneOpen(true);
              }
              if (NS.SidebarUI && NS.SidebarUI.attachSelectionToQA) {
                NS.SidebarUI.attachSelectionToQA({
                  parentItem,
                  selectedText,
                  imagePath,
                  page,
                  reader,
                });
              }
            },
          });

          if (isImage) {
            append({
              label: "Antigravity：保存为图片笔记",
              async onCommand() {
                const imagePath = await resolveAnnotationImagePath(annotItem);
                if (!imagePath) {
                  Zotero.alert(null, "Antigravity 图片笔记", "未能读取该框选标注的缓存图片，请稍后重试。");
                  return;
                }
                const page = annotItem.annotationPageLabel || "";
                const caption = annotItem.annotationComment || "";
                await NS.NotesService.addImageNote(parentItem, {
                  imagePath,
                  title: `框选图表${page ? ` (p.${page})` : ""}`,
                  caption,
                  page,
                  targetNoteId: "new",
                });
                const pw = new Zotero.ProgressWindow({ closeOnClick: true });
                pw.changeHeadline("Antigravity：已添加图片笔记");
                pw.addDescription("框选图片已保存到当前文献的子笔记中。");
                pw.show();
                pw.startCloseTimer(3000);
              },
            });
          }
        } catch (err) {
          if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(err);
        }
      },
      pluginID
    );

    // 3. Reader Top Toolbar: One-click "边栏译文" (pure-text side-by-side) + "一键翻译" with hover & busy indicator
    registerListener(
      "renderToolbar",
      (event) => {
        try {
          const { reader, doc, append } = event;
          const { parentItem, attItem } = resolveParentFromReader(reader);
          if (!parentItem || isTranslatedAttachment(attItem)) return;

          if (!doc.getElementById("ag-reader-tb-style")) {
            const st = doc.createElement("style");
            st.id = "ag-reader-tb-style";
            st.textContent = `
              .ag-reader-btn {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 4px !important;
                width: auto !important;
                min-width: max-content !important;
                max-width: none !important;
                height: 26px !important;
                padding: 0 10px !important;
                margin: 0 3px !important;
                flex: 0 0 auto !important;
                white-space: nowrap !important;
                overflow: visible !important;
                box-sizing: border-box !important;
                -moz-window-dragging: no-drag !important;
                border-radius: 5px !important;
                border: 1px solid rgba(37, 99, 235, 0.42) !important;
                background: rgba(37, 99, 235, 0.08) !important;
                color: #2563eb !important;
                font-size: 12px !important;
                line-height: 1 !important;
                font-weight: 600 !important;
                cursor: pointer !important;
                transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.1s ease !important;
              }
              .ag-reader-btn:hover {
                background: #2563eb !important;
                border-color: #2563eb !important;
                color: #ffffff !important;
              }
              .ag-reader-btn:active {
                transform: scale(0.96) !important;
              }
              .ag-reader-btn[data-busy="true"] {
                background: #2563eb !important;
                color: #ffffff !important;
                opacity: 0.85 !important;
                cursor: wait !important;
              }
            `;
            (doc.head || doc.documentElement).appendChild(st);
          }

          // Button A: Open Pure-Text Side-by-Side Translation right beside the open PDF
          // Deliberately NOT adding Zotero's `.toolbar-button` class (which hardcodes `width: 28px` and clips text!)
          const sideBtn = doc.createElement("button");
          sideBtn.type = "button";
          sideBtn.className = "ag-reader-btn";
          sideBtn.title = "在右侧边栏打开纯文字对照译文（不显示图片，节省空间与内存）";
          sideBtn.textContent = "边栏译文";
          sideBtn.addEventListener("click", async () => {
            const orig = sideBtn.textContent;
            sideBtn.textContent = "展开中…";
            try {
              if (typeof reader.setContextPaneOpen === "function") {
                await reader.setContextPaneOpen(true);
              }
              const pageIdx =
                reader.state && typeof reader.state.pageIndex === "number"
                  ? reader.state.pageIndex
                  : reader._state && typeof reader._state.pageIndex === "number"
                    ? reader._state.pageIndex
                    : null;
              const currentPage = pageIdx !== null ? pageIdx + 1 : null;
              const openPdfKey = attItem && attItem.attachmentContentType === "application/pdf" ? attItem.key : null;
              if (NS.SidebarUI && NS.SidebarUI.openAndFocusSidebar) {
                NS.SidebarUI.openAndFocusSidebar(parentItem, "translation", {
                  scrollToPage: currentPage,
                  pdfKey: openPdfKey,
                });
              } else if (NS.SidebarUI && NS.SidebarUI.openTabForItem) {
                NS.SidebarUI.openTabForItem(parentItem, "translation", {
                  scrollToPage: currentPage,
                  pdfKey: openPdfKey,
                });
              }
              sideBtn.textContent = "已展开 ✓";
              setTimeout(() => {
                sideBtn.textContent = orig;
              }, 1400);
            } catch (e) {
              sideBtn.textContent = orig;
              if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(e);
            }
          });
          append(sideBtn);

          // Button B: One-click Translate Full Paper (no fixed-28px `.toolbar-button` class!)
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "ag-reader-btn";
          btn.title = "Antigravity：清洗正文并一键全文翻译，自动存入原文献附件";
          btn.textContent = "一键翻译";
          btn.addEventListener("click", async () => {
            if (btn.getAttribute("data-busy") === "true") return;
            btn.setAttribute("data-busy", "true");
            btn.disabled = true;
            const origText = btn.textContent;
            btn.textContent = "翻译中…";
            try {
              const targetItem = attItem && attItem.attachmentContentType === "application/pdf" ? attItem : parentItem;
              const openPdfKey = attItem && attItem.attachmentContentType === "application/pdf" ? attItem.key : null;
              await NS.Translator.translatePaperItem(targetItem, { pdfAttachmentKey: openPdfKey });
              if (typeof reader.setContextPaneOpen === "function") {
                await reader.setContextPaneOpen(true);
              }
              if (NS.SidebarUI && NS.SidebarUI.openAndFocusSidebar) {
                NS.SidebarUI.openAndFocusSidebar(parentItem, "translation", { pdfKey: openPdfKey });
              } else if (NS.SidebarUI && NS.SidebarUI.refreshActiveSidebar) {
                NS.SidebarUI.refreshActiveSidebar(parentItem.key);
              }
            } catch (e) {
              Zotero.alert(null, "Antigravity 翻译失败", e && e.message ? e.message : String(e));
            } finally {
              btn.removeAttribute("data-busy");
              btn.disabled = false;
              btn.textContent = origText;
            }
          });
          append(btn);
        } catch (err) {
          if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(err);
        }
      },
      pluginID
    );
  }

  function unregisterAll() {
    if (typeof Zotero !== "undefined" && Zotero.Reader && Zotero.Reader.unregisterEventListener) {
      for (const entry of REGISTERED_HANDLERS) {
        try {
          Zotero.Reader.unregisterEventListener(entry.type, entry.handler);
        } catch (_e) {
          // ignore
        }
      }
    }
    REGISTERED_HANDLERS.length = 0;
  }

  NS.ReaderHooks = {
    registerAll,
    unregisterAll,
    resolveParentFromReader,
    isTranslatedAttachment,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
