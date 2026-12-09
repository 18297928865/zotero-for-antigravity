/* global Zotero, IOUtils, Services */
/**
 * Zotero for Antigravity - Low-Memory Right Sidebar UI
 *
 * Registers via official `Zotero.ItemPaneManager.registerSection` so it seamlessly
 * appears alongside BOTH the Library item pane AND open PDF/HTML Reader tabs!
 *
 * 3-Tab Layout:
 *   1. 对照译文 (Translation) - One-click translate, view side-by-side with open PDF,
 *      instant search, click paragraph to view English original, send figure to AI/Image Note.
 *   2. AI 文献问答 (Q&A) - Auto-detects active paper, accepts selected text, PDF image
 *      annotations, clipboard paste (Ctrl+V), or extracted paper figures. Save single Q&A
 *      to note OR let AI synthesize multiple checked Q&As into one structured note!
 *   3. 图片笔记 (Image Notes) - Paste/drop/pick image or paper figure, optional AI auto-caption,
 *      save natively to Zotero Notes (`data-attachment-key`).
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const PANE_ID = "zotero-antigravity-sidebar";
  let _registeredPaneId = null;

  // Lightweight ephemeral UI state for ONLY the currently visible paper (cleared on switch!)
  const uiState = {
    currentParentItem: null,
    currentPaperKey: null,
    activeTab: "translation", // "translation" | "qa" | "image-note"
    bodyEl: null,
    doc: null,
    pendingQuote: "",
    pendingPage: null,
    pendingImages: [], // array of disk file paths
    pendingNoteImagePath: "",
    lastLookupHit: null,
    translating: false,
    asking: false,
  };

  function el(doc, tag, attrs = {}, text = "") {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "className") node.className = v;
      else if (k === "style") node.style.cssText = v;
      else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (text) node.textContent = text;
    return node;
  }

  function injectStyles(doc) {
    if (!doc || doc.getElementById("ag-sidebar-style")) return;
    const link = doc.createElement("link");
    link.id = "ag-sidebar-style";
    link.rel = "stylesheet";
    link.href = (NS.chromeURI || (NS.rootURI || "") + "chrome/content/") + "sidebar.css";
    (doc.head || doc.documentElement).appendChild(link);
  }

  function resolveRegularParent(item) {
    if (!item) return null;
    if (item.isAttachment && item.isAttachment() && item.parentItemID) {
      return Zotero.Items.get(item.parentItemID) || item;
    }
    if (item.isNote && item.isNote() && item.parentItemID) {
      return Zotero.Items.get(item.parentItemID) || item;
    }
    return item;
  }

  async function renderCurrentView() {
    const body = uiState.bodyEl;
    const doc = uiState.doc;
    const parentItem = uiState.currentParentItem;
    if (!body || !doc) return;

    injectStyles(doc);
    // Explicitly drop old DOM nodes so Gecko GC frees memory immediately
    body.replaceChildren();

    if (!parentItem) {
      body.appendChild(el(doc, "div", { className: "ag-empty" }, "请选中或打开一篇文献以启用 Antigravity 助手。"));
      return;
    }

    const container = el(doc, "div", { className: "ag-root" });

    // Top paper badge
    const title = (parentItem.getField && parentItem.getField("title")) || "当前文献";
    const settings = NS.Config.loadSettings();
    const activeProv = NS.Config.getProvider(settings, settings.activeChatProviderId);

    const header = el(doc, "div", { className: "ag-top-bar" });
    header.appendChild(el(doc, "div", { className: "ag-paper-title", title }, title));
    header.appendChild(
      el(
        doc,
        "div",
        { className: "ag-model-pill" },
        `AI：${activeProv.name} / ${settings.activeChatModel || activeProv.selectedModel || "default"}`
      )
    );
    container.appendChild(header);

    // 3-Tab Switcher
    const tabBar = el(doc, "div", { className: "ag-tabs" });
    const tabs = [
      { id: "translation", label: "对照译文" },
      { id: "qa", label: "AI 文献问答" },
      { id: "image-note", label: "图片笔记" },
    ];
    for (const t of tabs) {
      const btn = el(
        doc,
        "button",
        {
          type: "button",
          className: "ag-tab-btn" + (uiState.activeTab === t.id ? " active" : ""),
          onClick: () => {
            uiState.activeTab = t.id;
            renderCurrentView();
          },
        },
        t.label
      );
      tabBar.appendChild(btn);
    }
    container.appendChild(tabBar);

    // Active tab body
    const panel = el(doc, "div", { className: "ag-panel" });
    container.appendChild(panel);
    body.appendChild(container);

    if (uiState.activeTab === "translation") {
      await renderTranslationTab(doc, panel, parentItem);
    } else if (uiState.activeTab === "qa") {
      await renderQATab(doc, panel, parentItem);
    } else {
      await renderImageNoteTab(doc, panel, parentItem);
    }
  }

  // ===========================================================================
  // TAB 1: Translation Side-by-Side Viewer
  // ===========================================================================

  async function renderTranslationTab(doc, panel, parentItem) {
    const settings = NS.Config.loadSettings();
    const paperKey = parentItem.key;

    // Action bar: preset selector + translate button + open attachment button
    const controls = el(doc, "div", { className: "ag-controls" });
    const presetSel = el(doc, "select", { className: "ag-select" });
    for (const preset of settings.presets) {
      const opt = el(doc, "option", { value: preset.id }, preset.name);
      if (preset.id === settings.activePresetId) opt.selected = true;
      presetSel.appendChild(opt);
    }
    controls.appendChild(presetSel);

    const btnRow = el(doc, "div", { className: "ag-btn-row" });
    const translateBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          if (uiState.translating) return;
          uiState.translating = true;
          translateBtn.disabled = true;
          statusBar.style.display = "block";
          statusBar.textContent = "正在启动全文整体翻译...";
          try {
            await NS.Translator.translatePaperItem(parentItem, {
              presetId: presetSel.value,
              onProgress: (msg) => {
                statusBar.textContent = msg;
              },
            });
            await renderCurrentView();
          } catch (err) {
            statusBar.textContent = "翻译失败：" + (err && err.message ? err.message : String(err));
          } finally {
            uiState.translating = false;
            translateBtn.disabled = false;
          }
        },
      },
      uiState.translating ? "翻译进行中..." : "一键翻译全文"
    );
    if (uiState.translating) translateBtn.disabled = true;
    btnRow.appendChild(translateBtn);

    const existingAtt = NS.Translator.findExistingTranslationAttachment(parentItem);
    if (existingAtt) {
      btnRow.appendChild(
        el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-btn",
            onClick: () => {
              if (Zotero.Reader && Zotero.Reader.open) {
                Zotero.Reader.open(existingAtt.id);
              }
            },
          },
          "打开译文附件"
        )
      );
    }
    controls.appendChild(btnRow);

    const statusBar = el(doc, "div", { className: "ag-status", style: "display:none;" });
    controls.appendChild(statusBar);
    panel.appendChild(controls);

    const alignment = await NS.MemoryManager.loadAlignment(paperKey);
    if (!alignment) {
      panel.appendChild(
        el(
          doc,
          "div",
          { className: "ag-hint-card" },
          "尚未翻译本文献。点击上方「一键翻译全文」后：\n• 自动按全文整体语境逐字翻译（跳过参考文献、致谢、贡献与利益冲突）\n• 自动截取论文插图并嵌入对应位置\n• 自动作为附件存入当前文献\n• 后续在 PDF 或译文中划词时，直接本地零 AI 毫秒级对照显示！"
        )
      );
      return;
    }

    // Highlight banner if triggered by PDF selection lookup
    if (uiState.lastLookupHit && uiState.lastLookupHit.paperKey === paperKey) {
      const hit = uiState.lastLookupHit.hit;
      const banner = el(doc, "div", { className: "ag-lookup-banner" });
      banner.appendChild(
        el(
          doc,
          "div",
          { className: "ag-lookup-title" },
          `本地选中对照（${hit.direction === "zh->en" ? "中→英" : "英→中"}${hit.page ? ` · p.${hit.page}` : ""}）`
        )
      );
      banner.appendChild(
        el(
          doc,
          "div",
          { className: "ag-lookup-text" },
          hit.direction === "zh->en" ? hit.fullOriginal : hit.fullTranslation
        )
      );
      panel.appendChild(banner);
    }

    // Fast local filter input inside translated view
    const searchInput = el(doc, "input", {
      type: "search",
      className: "ag-input",
      placeholder: "筛选译文或英文关键词（本地检索）...",
    });
    panel.appendChild(searchInput);

    const listEl = el(doc, "div", { className: "ag-trans-list" });
    panel.appendChild(listEl);

    const figuresByPara = new Map();
    for (const fig of alignment.figures || []) {
      if (!fig.afterParagraphId) continue;
      if (!figuresByPara.has(fig.afterParagraphId)) figuresByPara.set(fig.afterParagraphId, []);
      figuresByPara.get(fig.afterParagraphId).push(fig);
    }

    const renderList = (query) => {
      listEl.replaceChildren();
      const q = String(query || "").trim().toLowerCase();
      const paras = alignment.paragraphs || [];

      for (const p of paras) {
        if (q && !(p.zh || "").toLowerCase().includes(q) && !(p.en || "").toLowerCase().includes(q)) {
          continue;
        }
        const card = el(doc, "div", {
          className:
            "ag-trans-item" +
            (p.isHeading ? " is-heading" : "") +
            (p.isCaption ? " is-caption" : ""),
          "data-pid": p.id,
        });

        const zhDiv = el(doc, "div", { className: "ag-trans-zh" }, p.zh || "");
        card.appendChild(zhDiv);

        const metaRow = el(doc, "div", { className: "ag-trans-meta" });
        metaRow.appendChild(el(doc, "span", {}, `${p.id} · p.${p.page || "?"}`));

        const enBox = el(doc, "div", { className: "ag-trans-en", style: "display:none;" }, p.en || "");
        metaRow.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-link-btn",
              onClick: () => {
                enBox.style.display = enBox.style.display === "none" ? "block" : "none";
              },
            },
            "原文"
          )
        );
        metaRow.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-link-btn",
              onClick: () => {
                attachSelectionToQA({
                  parentItem,
                  selectedText: p.en || p.zh,
                  page: p.page,
                });
              },
            },
            "问 AI"
          )
        );

        card.appendChild(metaRow);
        card.appendChild(enBox);
        listEl.appendChild(card);

        // Render attached figure card lazily if present
        const figs = figuresByPara.get(p.id) || [];
        for (const fig of figs) {
          const figCard = el(doc, "div", { className: "ag-fig-card" });
          figCard.appendChild(
            el(doc, "div", { className: "ag-fig-title" }, `${fig.label || fig.id} (p.${fig.page})`)
          );
          if (fig.imagePath) {
            const img = el(doc, "img", {
              src: "file:///" + String(fig.imagePath).replace(/\\/g, "/"),
              loading: "lazy",
              decoding: "async",
              className: "ag-fig-thumb",
            });
            figCard.appendChild(img);
          }
          const figBtns = el(doc, "div", { className: "ag-btn-row" });
          figBtns.appendChild(
            el(
              doc,
              "button",
              {
                type: "button",
                className: "ag-link-btn",
                onClick: () => {
                  attachSelectionToQA({
                    parentItem,
                    selectedText: fig.caption || fig.label,
                    imagePath: fig.imagePath,
                    page: fig.page,
                  });
                },
              },
              "用此图问 AI"
            )
          );
          figBtns.appendChild(
            el(
              doc,
              "button",
              {
                type: "button",
                className: "ag-link-btn",
                onClick: async () => {
                  await NS.NotesService.addImageNote(parentItem, {
                    imagePath: fig.imagePath,
                    title: fig.label || "论文插图",
                    caption: fig.caption || "",
                    page: fig.page,
                    targetNoteId: "new",
                  });
                  statusBar.style.display = "block";
                  statusBar.textContent = `已将 ${fig.label} 保存为图片笔记！`;
                },
              },
              "存图片笔记"
            )
          );
          figCard.appendChild(figBtns);
          listEl.appendChild(figCard);
        }
      }

      if (alignment.postSummary && !q) {
        const sumCard = el(doc, "div", { className: "ag-summary-card" });
        sumCard.appendChild(el(doc, "h4", {}, "文末汇报总结与核心要点"));
        sumCard.appendChild(el(doc, "div", { className: "ag-pre-wrap" }, alignment.postSummary));
        listEl.appendChild(sumCard);
      }
    };

    searchInput.addEventListener("input", () => renderList(searchInput.value));
    renderList("");
  }

  // ===========================================================================
  // TAB 2: Interactive AI Q&A + Single/Multi-Turn Note Synthesis
  // ===========================================================================

  async function renderQATab(doc, panel, parentItem) {
    const paperKey = parentItem.key;
    const history = await NS.MemoryManager.loadChatHistory(paperKey);
    const alignment = await NS.MemoryManager.loadAlignment(paperKey);
    const childNotes = NS.NotesService.listChildNotes(parentItem);

    // Note target selector + Synthesize Selected Q&As button
    const topActions = el(doc, "div", { className: "ag-qa-toolbar" });
    const noteSel = el(doc, "select", { className: "ag-select ag-select-sm", title: "写入笔记目标" });
    noteSel.appendChild(el(doc, "option", { value: "new" }, "目标：新建子笔记"));
    for (const n of childNotes) {
      noteSel.appendChild(el(doc, "option", { value: String(n.id) }, "追加：" + n.title));
    }
    topActions.appendChild(noteSel);

    const synthBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-accent",
        onClick: async () => {
          const selected = history.filter((t) => t.selectedForSynthesis);
          if (selected.length === 0) {
            qaStatus.textContent = "请先勾选至少一条需要整合的问答记录。";
            qaStatus.style.display = "block";
            return;
          }
          synthBtn.disabled = true;
          qaStatus.style.display = "block";
          qaStatus.textContent = `正在让 AI 整合 ${selected.length} 条问答并写入 Zotero 笔记...`;
          try {
            await NS.NotesService.synthesizeQAsToNote(parentItem, selected, {
              targetNoteId: noteSel.value,
            });
            qaStatus.textContent = `已成功将 ${selected.length} 条问答 AI 整合并写入笔记！`;
          } catch (err) {
            qaStatus.textContent = "整合失败：" + (err && err.message ? err.message : String(err));
          } finally {
            synthBtn.disabled = false;
          }
        },
      },
      "AI 整合选中问答→笔记"
    );
    topActions.appendChild(synthBtn);
    panel.appendChild(topActions);

    const qaStatus = el(doc, "div", { className: "ag-status", style: "display:none;" });
    panel.appendChild(qaStatus);

    // Chat history list
    const list = el(doc, "div", { className: "ag-chat-list" });
    if (history.length === 0) {
      list.appendChild(
        el(
          doc,
          "div",
          { className: "ag-hint-card" },
          "已自动识别当前文献！你可以：\n• 直接就整篇论文向 AI 提问\n• 在 PDF 中划词后点「问 Antigravity」\n• 在 PDF 中框选图片标注后右键「用此图片问 AI」\n• 在下方输入框直接 Ctrl+V 粘贴截图提问"
        )
      );
    } else {
      for (const turn of history) {
        const card = el(doc, "div", { className: "ag-qa-card" });

        const qHead = el(doc, "div", { className: "ag-qa-head" });
        const chkWrap = el(doc, "label", { className: "ag-chk-label" });
        const chk = el(doc, "input", { type: "checkbox" });
        chk.checked = turn.selectedForSynthesis !== false;
        chk.addEventListener("change", async () => {
          turn.selectedForSynthesis = chk.checked;
          await NS.MemoryManager.saveChatHistory(paperKey, history);
        });
        chkWrap.appendChild(chk);
        chkWrap.appendChild(el(doc, "span", {}, "纳入整合"));
        qHead.appendChild(chkWrap);

        const saveOneBtn = el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-link-btn",
            onClick: async () => {
              saveOneBtn.disabled = true;
              try {
                await NS.NotesService.saveQATurnToNote(parentItem, turn, noteSel.value);
                turn.savedToNote = true;
                await NS.MemoryManager.saveChatHistory(paperKey, history);
                saveOneBtn.textContent = "已存入笔记 ✓";
              } catch (err) {
                qaStatus.style.display = "block";
                qaStatus.textContent = "保存笔记失败：" + (err && err.message ? err.message : String(err));
              } finally {
                saveOneBtn.disabled = false;
              }
            },
          },
          turn.savedToNote ? "再次存入笔记" : "添加到笔记"
        );
        qHead.appendChild(saveOneBtn);
        card.appendChild(qHead);

        if (turn.selectedText) {
          card.appendChild(
            el(
              doc,
              "div",
              { className: "ag-qa-quote" },
              `引用${turn.page ? ` (p.${turn.page})` : ""}：${turn.selectedText.slice(0, 220)}${
                turn.selectedText.length > 220 ? "…" : ""
              }`
            )
          );
        }
        if (turn.imagePaths && turn.imagePaths.length > 0) {
          const thumbRow = el(doc, "div", { className: "ag-thumb-row" });
          for (const p of turn.imagePaths) {
            thumbRow.appendChild(
              el(doc, "img", {
                src: "file:///" + String(p).replace(/\\/g, "/"),
                className: "ag-mini-thumb",
                loading: "lazy",
              })
            );
          }
          card.appendChild(thumbRow);
        }

        card.appendChild(el(doc, "div", { className: "ag-qa-q" }, "Q：" + turn.question));
        card.appendChild(el(doc, "div", { className: "ag-qa-a" }, turn.answer));
        list.appendChild(card);
      }
    }
    panel.appendChild(list);

    // Pending context chips (selected quote + attached images)
    const composer = el(doc, "div", { className: "ag-composer" });
    if (uiState.pendingQuote || uiState.pendingImages.length > 0) {
      const chipBar = el(doc, "div", { className: "ag-chip-bar" });
      if (uiState.pendingQuote) {
        const chip = el(
          doc,
          "span",
          { className: "ag-chip" },
          `选段${uiState.pendingPage ? `(p.${uiState.pendingPage})` : ""}：${uiState.pendingQuote.slice(0, 36)}…`
        );
        chip.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-chip-x",
              onClick: () => {
                uiState.pendingQuote = "";
                uiState.pendingPage = null;
                renderCurrentView();
              },
            },
            "×"
          )
        );
        chipBar.appendChild(chip);
      }
      uiState.pendingImages.forEach((imgPath, idx) => {
        const chip = el(doc, "span", { className: "ag-chip ag-chip-img" }, `图片 #${idx + 1}`);
        chip.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-chip-x",
              onClick: () => {
                uiState.pendingImages.splice(idx, 1);
                renderCurrentView();
              },
            },
            "×"
          )
        );
        chipBar.appendChild(chip);
      });
      composer.appendChild(chipBar);
    }

    // Pick extracted figure or local image button row
    const attachRow = el(doc, "div", { className: "ag-attach-row" });
    if (alignment && alignment.figures && alignment.figures.length > 0) {
      const figSel = el(doc, "select", { className: "ag-select ag-select-sm" });
      figSel.appendChild(el(doc, "option", { value: "" }, "+ 选择论文插图提问"));
      for (const f of alignment.figures) {
        figSel.appendChild(el(doc, "option", { value: f.imagePath }, `${f.label} (p.${f.page})`));
      }
      figSel.addEventListener("change", () => {
        if (figSel.value && !uiState.pendingImages.includes(figSel.value)) {
          uiState.pendingImages.push(figSel.value);
          renderCurrentView();
        }
      });
      attachRow.appendChild(figSel);
    }

    const fileInput = el(doc, "input", { type: "file", accept: "image/*", style: "display:none;" });
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        const saved = await NS.NotesService.writeDataUrlToTempImage(reader.result, "qa_img");
        uiState.pendingImages.push(saved);
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    attachRow.appendChild(fileInput);
    attachRow.appendChild(
      el(
        doc,
        "button",
        { type: "button", className: "ag-link-btn", onClick: () => fileInput.click() },
        "+ 上传图片"
      )
    );
    composer.appendChild(attachRow);

    const textarea = el(doc, "textarea", {
      className: "ag-textarea",
      rows: "3",
      placeholder: "向 Antigravity 询问关于本文献的问题（支持直接 Ctrl+V 粘贴截图）...",
    });

    // Support direct Ctrl+V screenshot paste into Q&A box
    textarea.addEventListener("paste", (ev) => {
      const items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
            reader.onload = async () => {
              const saved = await NS.NotesService.writeDataUrlToTempImage(reader.result, "qa_paste");
              uiState.pendingImages.push(saved);
              renderCurrentView();
            };
            reader.readAsDataURL(blob);
          }
        }
      }
    });
    composer.appendChild(textarea);

    const sendRow = el(doc, "div", { className: "ag-btn-row" });
    const sendBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          const q = textarea.value.trim();
          if (!q || uiState.asking) return;
          uiState.asking = true;
          sendBtn.disabled = true;
          qaStatus.style.display = "block";
          qaStatus.textContent = "Antigravity 正在分析文献并作答...";

          try {
            const contextSnippet = await buildPaperContextForQA(parentItem, alignment);
            const promptParts = [
              `当前论文标题：${(parentItem.getField && parentItem.getField("title")) || "Untitled"}`,
            ];
            if (uiState.pendingQuote) {
              promptParts.push(
                `用户选中的论文原文${uiState.pendingPage ? `（第 ${uiState.pendingPage} 页）` : ""}：\n"""\n${
                  uiState.pendingQuote
                }\n"""`
              );
            }
            if (uiState.pendingImages.length > 0) {
              promptParts.push(`用户同时附带了 ${uiState.pendingImages.length} 张论文图表/截图，请结合图像细节进行解析。`);
            }
            if (contextSnippet) {
              promptParts.push(`【论文全文参考上下文】\n${contextSnippet}`);
            }
            promptParts.push(`【用户问题】\n${q}`);

            const res = await NS.AIClient.generate({
              task: "chat",
              systemPrompt:
                "你是博士生学术科研助手。请基于所提供的论文上下文、用户选中文本与附带图片，用清晰、严谨、客观的中文回答问题。引用具体结论时标明对应的 Figure 编号或页码。",
              prompt: promptParts.join("\n\n"),
              imagePaths: uiState.pendingImages.slice(),
            });

            history.push({
              id: "qa_" + Date.now().toString(36),
              timestamp: Date.now(),
              question: q,
              answer: res.text || "",
              selectedText: uiState.pendingQuote || "",
              page: uiState.pendingPage || null,
              imagePaths: uiState.pendingImages.slice(),
              model: res.model || "",
              provider: res.providerId || "",
              selectedForSynthesis: true,
              savedToNote: false,
            });
            await NS.MemoryManager.saveChatHistory(paperKey, history);

            uiState.pendingQuote = "";
            uiState.pendingPage = null;
            uiState.pendingImages = [];
            await renderCurrentView();
          } catch (err) {
            qaStatus.textContent = "提问失败：" + (err && err.message ? err.message : String(err));
          } finally {
            uiState.asking = false;
            sendBtn.disabled = false;
          }
        },
      },
      uiState.asking ? "思考中..." : "发送提问"
    );
    sendRow.appendChild(sendBtn);

    if (history.length > 0) {
      sendRow.appendChild(
        el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-btn",
            onClick: async () => {
              await NS.MemoryManager.saveChatHistory(paperKey, []);
              await renderCurrentView();
            },
          },
          "清空记录"
        )
      );
    }
    composer.appendChild(sendRow);
    panel.appendChild(composer);
  }

  async function buildPaperContextForQA(parentItem, alignment) {
    if (alignment && Array.isArray(alignment.paragraphs) && alignment.paragraphs.length > 0) {
      // Compact text context from cached alignment (zero extra PDF re-parsing!)
      return alignment.paragraphs
        .map((p) => `[p.${p.page}] ${p.en}`)
        .join("\n")
        .slice(0, 26000);
    }
    // If not translated yet, try lightweight text extraction via Zotero fulltext cache or bridge
    try {
      const { pdfAttachment } = NS.Translator.resolveParentAndPdf(parentItem);
      if (pdfAttachment) {
        const pdfPath = await pdfAttachment.getFilePathAsync();
        if (pdfPath && (await IOUtils.exists(pdfPath))) {
          const parsed = await NS.Bridge.invokeBridge({
            action: "parse-pdf",
            pdfPath,
            extractFigures: false,
            skipReferences: true,
            skipBackmatter: true,
          });
          if (parsed && parsed.ok && parsed.paragraphs) {
            return parsed.paragraphs
              .map((p) => `[p.${p.page}] ${p.text}`)
              .join("\n")
              .slice(0, 26000);
          }
        }
      }
    } catch (_e) {
      // fall back to item metadata abstract
    }
    const abs = (parentItem.getField && parentItem.getField("abstractNote")) || "";
    return abs ? `Abstract: ${abs}` : "";
  }

  // ===========================================================================
  // TAB 3: Image Notes Creator
  // ===========================================================================

  async function renderImageNoteTab(doc, panel, parentItem) {
    const paperKey = parentItem.key;
    const alignment = await NS.MemoryManager.loadAlignment(paperKey);
    const childNotes = NS.NotesService.listChildNotes(parentItem);

    const status = el(doc, "div", { className: "ag-status", style: "display:none;" });
    panel.appendChild(status);

    // Drop / Paste zone
    const dropZone = el(
      doc,
      "div",
      { className: "ag-dropzone", tabindex: "0" },
      "点击选择图片、拖拽图片到此处，或聚焦此处按 Ctrl+V 粘贴截图"
    );

    const fileInput = el(doc, "input", { type: "file", accept: "image/*", style: "display:none;" });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_img");
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    panel.appendChild(fileInput);

    dropZone.addEventListener("click", () => fileInput.click());
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("dragover");
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragover");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_drop");
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    dropZone.addEventListener("paste", (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
            reader.onload = async () => {
              uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_paste");
              renderCurrentView();
            };
            reader.readAsDataURL(blob);
          }
        }
      }
    });
    panel.appendChild(dropZone);

    // Quick pick from paper extracted figures
    if (alignment && alignment.figures && alignment.figures.length > 0) {
      const figSel = el(doc, "select", { className: "ag-select" });
      figSel.appendChild(el(doc, "option", { value: "" }, "或从已提取的论文插图中选择..."));
      for (const f of alignment.figures) {
        figSel.appendChild(el(doc, "option", { value: f.imagePath }, `${f.label} (p.${f.page})`));
      }
      figSel.addEventListener("change", () => {
        if (figSel.value) {
          uiState.pendingNoteImagePath = figSel.value;
          renderCurrentView();
        }
      });
      panel.appendChild(figSel);
    }

    if (uiState.pendingNoteImagePath) {
      const preview = el(doc, "div", { className: "ag-fig-card" });
      preview.appendChild(
        el(doc, "img", {
          src: "file:///" + String(uiState.pendingNoteImagePath).replace(/\\/g, "/"),
          className: "ag-fig-thumb",
        })
      );
      panel.appendChild(preview);
    }

    const titleInput = el(doc, "input", {
      type: "text",
      className: "ag-input",
      placeholder: "图片笔记标题（如：Figure 2 机制示意图）",
    });
    panel.appendChild(titleInput);

    const captionInput = el(doc, "textarea", {
      className: "ag-textarea",
      rows: "4",
      placeholder: "输入图片说明/个人批注，或点击下方「AI 自动解读此图」...",
    });
    panel.appendChild(captionInput);

    const noteSel = el(doc, "select", { className: "ag-select" });
    noteSel.appendChild(el(doc, "option", { value: "new" }, "新建子笔记"));
    for (const n of childNotes) {
      noteSel.appendChild(el(doc, "option", { value: String(n.id) }, "追加到：" + n.title));
    }
    panel.appendChild(noteSel);

    const btnRow = el(doc, "div", { className: "ag-btn-row" });
    const aiDescribeBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn",
        onClick: async () => {
          if (!uiState.pendingNoteImagePath) {
            status.style.display = "block";
            status.textContent = "请先粘贴、拖拽或选择一张图片。";
            return;
          }
          aiDescribeBtn.disabled = true;
          status.style.display = "block";
          status.textContent = "正在调用多模态 AI 解读图片内容...";
          try {
            const res = await NS.AIClient.generate({
              task: "chat",
              systemPrompt: "你是学术图表解析专家，请用简洁准确的中文分点总结该学术图片的核心信息、坐标/分组含义及主要实验结论。",
              prompt: `请解读这张来自论文《${(parentItem.getField && parentItem.getField("title")) || ""}》的图片，用于保存为科研图片笔记。`,
              imagePaths: [uiState.pendingNoteImagePath],
            });
            captionInput.value = res.text || "";
            status.textContent = "AI 图表解读已填入，确认后点击保存即可！";
          } catch (err) {
            status.textContent = "AI 解读失败：" + (err && err.message ? err.message : String(err));
          } finally {
            aiDescribeBtn.disabled = false;
          }
        },
      },
      "AI 自动解读此图"
    );
    btnRow.appendChild(aiDescribeBtn);

    const saveBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          if (!uiState.pendingNoteImagePath) {
            status.style.display = "block";
            status.textContent = "请先选择或粘贴一张图片。";
            return;
          }
          saveBtn.disabled = true;
          status.style.display = "block";
          status.textContent = "正在压缩并保存图片笔记到 Zotero...";
          try {
            await NS.NotesService.addImageNote(parentItem, {
              imagePath: uiState.pendingNoteImagePath,
              title: titleInput.value.trim() || "科研图片笔记",
              caption: captionInput.value.trim(),
              targetNoteId: noteSel.value,
            });
            uiState.pendingNoteImagePath = "";
            titleInput.value = "";
            captionInput.value = "";
            status.textContent = "图片笔记已成功保存到当前文献的子笔记中！";
            setTimeout(() => renderCurrentView(), 800);
          } catch (err) {
            status.textContent = "保存失败：" + (err && err.message ? err.message : String(err));
          } finally {
            saveBtn.disabled = false;
          }
        },
      },
      "保存到图片笔记"
    );
    btnRow.appendChild(saveBtn);
    panel.appendChild(btnRow);
  }

  // ===========================================================================
  // Cross-Component Helpers (invoked from Reader Hooks / Context Menus)
  // ===========================================================================

  function attachSelectionToQA({ parentItem, selectedText, imagePath, page }) {
    if (parentItem) {
      uiState.currentParentItem = resolveRegularParent(parentItem);
      uiState.currentPaperKey = uiState.currentParentItem ? uiState.currentParentItem.key : null;
    }
    if (selectedText) {
      uiState.pendingQuote = selectedText;
      uiState.pendingPage = page || null;
    }
    if (imagePath && !uiState.pendingImages.includes(imagePath)) {
      uiState.pendingImages.push(imagePath);
    }
    uiState.activeTab = "qa";
    renderCurrentView();
  }

  function highlightLookupResult(paperKey, hit) {
    uiState.lastLookupHit = { paperKey, hit };
    if (uiState.currentPaperKey === paperKey && uiState.activeTab === "translation") {
      renderCurrentView();
    }
  }

  function refreshActiveSidebar(paperKey) {
    if (!paperKey || uiState.currentPaperKey === paperKey) {
      renderCurrentView();
    }
  }

  function openTabForItem(item, tabId) {
    uiState.currentParentItem = resolveRegularParent(item);
    uiState.currentPaperKey = uiState.currentParentItem ? uiState.currentParentItem.key : null;
    uiState.activeTab = tabId || "translation";
    renderCurrentView();
  }

  function registerSection(pluginID) {
    if (typeof Zotero === "undefined" || !Zotero.ItemPaneManager || !Zotero.ItemPaneManager.registerSection) {
      return;
    }
    unregisterSection();

    const iconUri = (NS.chromeURI || (NS.rootURI || "") + "chrome/content/") + "icons/antigravity.svg";
    _registeredPaneId = Zotero.ItemPaneManager.registerSection({
      paneID: PANE_ID,
      pluginID,
      header: {
        l10nID: "zotero-antigravity-section-header",
        icon: iconUri,
      },
      sidenav: {
        l10nID: "zotero-antigravity-section-sidenav",
        icon: iconUri,
      },
      onItemChange: ({ item, setEnabled }) => {
        const parent = resolveRegularParent(item);
        const show = Boolean(parent && parent.isRegularItem && parent.isRegularItem());
        setEnabled(show);
        return true;
      },
      onRender: ({ body, item }) => {
        const parent = resolveRegularParent(item);
        const newKey = parent ? parent.key : null;
        if (uiState.currentPaperKey && uiState.currentPaperKey !== newKey) {
          // Switching papers: drop temporary selection state immediately
          uiState.pendingQuote = "";
          uiState.pendingPage = null;
          uiState.pendingImages = [];
          uiState.pendingNoteImagePath = "";
          uiState.lastLookupHit = null;
        }
        uiState.currentParentItem = parent;
        uiState.currentPaperKey = newKey;
        uiState.bodyEl = body;
        uiState.doc = body.ownerDocument;
        renderCurrentView();
      },
    });
  }

  function unregisterSection() {
    if (_registeredPaneId && Zotero.ItemPaneManager && Zotero.ItemPaneManager.unregisterSection) {
      try {
        Zotero.ItemPaneManager.unregisterSection(_registeredPaneId);
      } catch (_e) {
        // ignore
      }
    }
    _registeredPaneId = null;
    if (uiState.bodyEl) {
      uiState.bodyEl.replaceChildren();
    }
    uiState.bodyEl = null;
    uiState.doc = null;
    uiState.currentParentItem = null;
    uiState.currentPaperKey = null;
  }

  NS.SidebarUI = {
    registerSection,
    unregisterSection,
    attachSelectionToQA,
    highlightLookupResult,
    refreshActiveSidebar,
    openTabForItem,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
