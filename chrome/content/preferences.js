/* global Zotero */
/**
 * Zotero for Antigravity - Preferences Pane Controller
 * Loaded via bootstrap.js with explicit UTF-8 encoding and exposed at Zotero.Antigravity.PrefsUI.
 */
(function (globalScope) {
  "use strict";

  const NS = (globalScope.ZoteroAntigravity = globalScope.ZoteroAntigravity || {});

  function ns() {
    return (typeof Zotero !== "undefined" && Zotero.Antigravity) || NS;
  }

  function createController(doc) {
    function $(id) {
      return doc ? doc.getElementById(id) : null;
    }

    function populateProviderSelect(selectEl, providers, selectedId) {
      if (!selectEl) return;
      selectEl.replaceChildren();
      for (const p of providers) {
        const opt = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
        opt.value = p.id;
        opt.textContent = p.name + (p.enabled || p.type === "antigravity" ? "" : " (未启用)");
        if (p.id === selectedId) opt.selected = true;
        selectEl.appendChild(opt);
      }
    }

    function populateModelSelect(selectEl, provider, selectedModel) {
      if (!selectEl) return;
      selectEl.replaceChildren();
      const models = (provider && provider.models) || [];
      if (models.length === 0) {
        const opt = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
        opt.value = selectedModel || "";
        opt.textContent = selectedModel || "（请先点击检查/刷新模型列表）";
        selectEl.appendChild(opt);
        return;
      }
      let found = false;
      for (const m of models) {
        const opt = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
        opt.value = m.id;
        opt.textContent = (m.isNew ? "[NEW] " : "") + (m.name && m.name !== m.id ? `${m.id} — ${m.name}` : m.id);
        if (m.id === selectedModel) {
          opt.selected = true;
          found = true;
        }
        selectEl.appendChild(opt);
      }
      if (!found && selectedModel) {
        const opt = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
        opt.value = selectedModel;
        opt.textContent = selectedModel;
        opt.selected = true;
        selectEl.appendChild(opt);
      }
    }

  function renderAll() {
    const AG = ns();
    if (!AG || !AG.Config) return;
    const s = AG.Config.loadSettings();

    // 1. Active model routing
    populateProviderSelect($("ag-translate-provider"), s.providers, s.activeTranslateProviderId);
    populateModelSelect(
      $("ag-translate-model"),
      AG.Config.getProvider(s, s.activeTranslateProviderId),
      s.activeTranslateModel
    );
    populateProviderSelect($("ag-chat-provider"), s.providers, s.activeChatProviderId);
    populateModelSelect(
      $("ag-chat-model"),
      AG.Config.getProvider(s, s.activeChatProviderId),
      s.activeChatModel
    );

    $("ag-auto-check-models").checked = Boolean(s.autoCheckModelsEnabled);
    $("ag-check-interval-days").value = String(s.modelCheckIntervalDays || 7);

    const lastStr = s.lastModelCheckAt
      ? new Date(s.lastModelCheckAt).toLocaleString()
      : "尚未检查";
    const newCount = (s.newlyDiscoveredModels || []).length;
    $("ag-model-check-status").textContent =
      `上次模型检查时间：${lastStr}` +
      (newCount > 0
        ? `\n最近发现的新模型（${newCount}）：` +
          s.newlyDiscoveredModels
            .slice(0, 5)
            .map((m) => `[${m.providerName}] ${m.modelId}`)
            .join("；")
        : "");

    // 2. Provider editor
    const curEditId = $("ag-edit-provider-select").value || "antigravity";
    populateProviderSelect($("ag-edit-provider-select"), s.providers, curEditId);
    loadProviderEditor(s, $("ag-edit-provider-select").value);

    // 3. Presets
    const presetSel = $("ag-preset-select");
    const prevPresetId = presetSel.value || s.activePresetId;
    presetSel.replaceChildren();
    for (const p of s.presets) {
      const opt = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
      opt.value = p.id;
      opt.textContent = p.name + (p.id === s.activePresetId ? "（默认）" : "");
      if (p.id === prevPresetId) opt.selected = true;
      presetSel.appendChild(opt);
    }
    loadPresetEditor(s, presetSel.value);

    // 4. Academic rules sync, cross-paper memory & multi-turn Q&A
    if ($("ag-ai-first-pure-vision")) {
      $("ag-ai-first-pure-vision").checked = s.aiFirstPureVisionMode !== false;
    }
    if ($("ag-ai-first-pages-per-batch")) {
      const ppb =
        s.aiFirstPagesPerBatch !== undefined && Number.isFinite(Number(s.aiFirstPagesPerBatch))
          ? Math.max(4, Math.min(12, Math.floor(Number(s.aiFirstPagesPerBatch))))
          : 8;
      $("ag-ai-first-pages-per-batch").value = String(ppb);
    }
    if ($("ag-sync-global-rules")) {
      $("ag-sync-global-rules").checked = s.syncGlobalAntigravityRules !== false;
    }
    if ($("ag-free-flow-mode")) {
      $("ag-free-flow-mode").checked = Boolean(s.freeFlowTranslationMode);
    }
    if ($("ag-collection-memory")) {
      $("ag-collection-memory").checked = s.collectionMemoryEnabled !== false;
    }
    if ($("ag-qa-memory-turns")) {
      const turns =
        s.qaMemoryTurns !== undefined && Number.isFinite(Number(s.qaMemoryTurns))
          ? Math.max(0, Math.min(100, Math.floor(Number(s.qaMemoryTurns))))
          : 20;
      $("ag-qa-memory-turns").value = String(turns);
    }
    if ($("ag-custom-glossary")) {
      $("ag-custom-glossary").value = s.customGlossary || "";
    }

    // 5. Performance & memory
    $("ag-max-ram-papers").value = String(s.maxCachedPapersInRam || 2);
    $("ag-figure-dpi").value = String(s.figureDpi || 150);
    $("ag-max-chunk-chars").value = String(s.maxChunkChars || 95000);
    $("ag-python-path").value = s.pythonPath || "";
    if ($("ag-ai-native-vision")) {
      $("ag-ai-native-vision").checked = s.aiNativeVisionMode !== false;
    }
    if ($("ag-preserve-original-layout")) {
      $("ag-preserve-original-layout").checked = s.preserveOriginalLayout !== false;
    }
    updateRamStats();
  }

  function loadProviderEditor(settings, providerId) {
    const AG = ns();
    const p = AG.Config.getProvider(settings, providerId);
    if (!p) return;

    $("ag-prov-name").value = p.name || "";
    $("ag-prov-type").value = p.type || "openai";
    $("ag-prov-enabled").checked = Boolean(p.enabled);
    $("ag-prov-ag-mode").value = p.antigravityMode || "auto";
    $("ag-prov-agy-path").value = p.agyPath || "";
    $("ag-prov-local-openai").value = p.localOpenaiUrl || "";
    $("ag-prov-ag-key").value = p.type === "antigravity" ? p.apiKey || "" : "";
    $("ag-prov-baseurl").value = p.baseUrl || "";
    $("ag-prov-apikey").value = p.type !== "antigravity" ? p.apiKey || "" : "";
    $("ag-prov-models-count").textContent = `已缓存模型数：${(p.models || []).length}`;
    $("ag-btn-del-provider").disabled = !p.isCustom;

    const isAg = p.type === "antigravity";
    $("ag-antigravity-only").style.display = isAg ? "grid" : "none";
    $("ag-api-only").style.display = isAg ? "none" : "grid";
  }

  function loadPresetEditor(settings, presetId) {
    const AG = ns();
    const p = AG.Config.getPreset(settings, presetId);
    if (!p) return;
    $("ag-preset-name").value = p.name || "";
    $("ag-preset-prompt").value = p.prompt || "";
    $("ag-preset-skip-refs").checked = p.skipReferences !== false;
    $("ag-preset-skip-back").checked = p.skipBackmatter !== false;
    $("ag-preset-embed-figs").checked = p.embedFigures !== false;
    $("ag-preset-append-sum").checked = Boolean(p.appendSummaryAtEnd);
  }

  function updateRamStats() {
    const AG = ns();
    if (!AG || !AG.MemoryManager) return;
    const stats = AG.MemoryManager.getStats();
    $("ag-ram-stats").textContent = `当前热缓存：译文 ${stats.hotAlignmentsInRam}/${stats.maxCachedPapersInRam} 篇 · 问答 ${stats.hotChatsInRam}/${stats.maxCachedPapersInRam} 篇（无后台常驻进程）`;
  }

  function saveRoutingSettings() {
    const AG = ns();
    const s = AG.Config.loadSettings();
    s.activeTranslateProviderId = $("ag-translate-provider").value;
    s.activeTranslateModel = $("ag-translate-model").value;
    s.activeChatProviderId = $("ag-chat-provider").value;
    s.activeChatModel = $("ag-chat-model").value;
    s.autoCheckModelsEnabled = $("ag-auto-check-models").checked;
    s.modelCheckIntervalDays = Math.max(1, Number($("ag-check-interval-days").value || 7));
    AG.Config.saveSettings(s);
  }

  function bindEvents() {
    const AG = ns();

    $("ag-translate-provider").addEventListener("change", () => {
      const s = AG.Config.loadSettings();
      const prov = AG.Config.getProvider(s, $("ag-translate-provider").value);
      populateModelSelect($("ag-translate-model"), prov, prov.selectedModel || (prov.models[0] && prov.models[0].id));
      saveRoutingSettings();
    });
    $("ag-translate-model").addEventListener("change", saveRoutingSettings);

    $("ag-chat-provider").addEventListener("change", () => {
      const s = AG.Config.loadSettings();
      const prov = AG.Config.getProvider(s, $("ag-chat-provider").value);
      populateModelSelect($("ag-chat-model"), prov, prov.selectedModel || (prov.models[0] && prov.models[0].id));
      saveRoutingSettings();
    });
    $("ag-chat-model").addEventListener("change", saveRoutingSettings);
    $("ag-auto-check-models").addEventListener("change", saveRoutingSettings);
    $("ag-check-interval-days").addEventListener("change", saveRoutingSettings);

    // Manual Check All Models
    $("ag-btn-check-models").addEventListener("click", async () => {
      const btn = $("ag-btn-check-models");
      btn.disabled = true;
      $("ag-model-check-status").textContent = "正在检查本机 Antigravity 与所有已启用 API 的最新模型...";
      try {
        const res = await AG.AIClient.checkAllModelsForUpdates({ force: true, silent: true });
        renderAll();
        const lines = (res.results || []).map((r) =>
          r.ok
            ? `✓ ${r.providerName}：共 ${r.totalModels} 个模型（新增 ${r.addedCount} 个）`
            : `✗ ${r.providerName}：${r.error}`
        );
        $("ag-model-check-status").textContent =
          `检查完成（${new Date().toLocaleTimeString()}），本次共发现 ${res.newModels.length} 个新模型：\n` +
          lines.join("\n");
      } catch (err) {
        $("ag-model-check-status").textContent = "检查失败：" + (err && err.message ? err.message : String(err));
      } finally {
        btn.disabled = false;
      }
    });

    // Environment health check
    $("ag-btn-health").addEventListener("click", async () => {
      $("ag-model-check-status").textContent = "正在检测本机 Python / PyMuPDF / Antigravity CLI / SDK...";
      try {
        const s = AG.Config.loadSettings();
        const agProv = AG.Config.getProvider(s, "antigravity");
        const h = await AG.Bridge.invokeBridge({ action: "health", agyPath: agProv.agyPath || "" });
        if (!h.ok) {
          $("ag-model-check-status").textContent = "检测失败：" + (h.error || "未知错误");
          return;
        }
        $("ag-model-check-status").textContent = [
          `Python 版本：${h.pythonVersion}`,
          `PyMuPDF (PDF 布局与插图提取)：${h.pymupdfInstalled ? "✓ 已安装" : "✗ 未安装 (pip install pymupdf)"}`,
          `Pillow (图片压缩)：${h.pillowInstalled ? "✓ 已安装" : "✗ 未安装 (pip install pillow)"}`,
          `Antigravity CLI (agy)：${h.agyInstalled ? "✓ 已找到 (" + h.agyPath + ")" : "✗ 未安装 (PowerShell: irm https://antigravity.google/cli/install.ps1 | iex)"}`,
          `Antigravity Python SDK (google-antigravity)：${h.sdkInstalled ? "✓ 已安装 (默认模型: " + (h.sdkDefaultModel || "default") + ")" : "✗ 未安装 (pip install google-antigravity)"}`,
        ].join("\n");
      } catch (err) {
        $("ag-model-check-status").textContent = "检测异常：" + (err && err.message ? err.message : String(err));
      }
    });

    // Provider Editor
    $("ag-edit-provider-select").addEventListener("change", () => {
      loadProviderEditor(AG.Config.loadSettings(), $("ag-edit-provider-select").value);
    });

    $("ag-prov-type").addEventListener("change", () => {
      const isAg = $("ag-prov-type").value === "antigravity";
      $("ag-antigravity-only").style.display = isAg ? "grid" : "none";
      $("ag-api-only").style.display = isAg ? "none" : "grid";
    });

    $("ag-btn-save-provider").addEventListener("click", () => {
      const s = AG.Config.loadSettings();
      const id = $("ag-edit-provider-select").value;
      const p = AG.Config.getProvider(s, id);
      if (!p) return;
      p.name = $("ag-prov-name").value.trim() || p.name;
      p.type = $("ag-prov-type").value;
      p.enabled = $("ag-prov-enabled").checked;
      if (p.type === "antigravity") {
        p.antigravityMode = $("ag-prov-ag-mode").value;
        p.agyPath = $("ag-prov-agy-path").value.trim();
        p.localOpenaiUrl = $("ag-prov-local-openai").value.trim();
        p.apiKey = $("ag-prov-ag-key").value.trim();
      } else {
        p.baseUrl = $("ag-prov-baseurl").value.trim().replace(/\/+$/, "");
        p.apiKey = $("ag-prov-apikey").value.trim();
      }
      AG.Config.saveSettings(s);
      renderAll();
      $("ag-model-check-status").textContent = `已保存服务商「${p.name}」配置。`;
    });

    $("ag-btn-fetch-one").addEventListener("click", async () => {
      const s = AG.Config.loadSettings();
      const p = AG.Config.getProvider(s, $("ag-edit-provider-select").value);
      if (!p) return;
      $("ag-model-check-status").textContent = `正在拉取「${p.name}」的模型列表...`;
      try {
        const models = await AG.AIClient.fetchModelsForProvider(p);
        const { merged, added } = AG.Config.diffDiscoveredModels(p.models, models);
        p.models = merged;
        if (!p.selectedModel && merged.length > 0) p.selectedModel = merged[0].id;
        AG.Config.saveSettings(s);
        renderAll();
        $("ag-model-check-status").textContent = `已刷新「${p.name}」：共 ${merged.length} 个模型（新增 ${added.length} 个）。`;
      } catch (err) {
        $("ag-model-check-status").textContent = `拉取失败：${err && err.message ? err.message : err}`;
      }
    });

    $("ag-btn-add-provider").addEventListener("click", () => {
      const created = AG.Config.addCustomProvider({
        name: "自定义 OpenAI 兼容 API",
        type: "openai",
        baseUrl: "https://api.moonshot.cn/v1",
        apiKey: "",
      });
      renderAll();
      $("ag-edit-provider-select").value = created.id;
      loadProviderEditor(AG.Config.loadSettings(), created.id);
    });

    $("ag-btn-del-provider").addEventListener("click", () => {
      const id = $("ag-edit-provider-select").value;
      if (AG.Config.deleteCustomProvider(id)) {
        renderAll();
      }
    });

    // Presets
    $("ag-preset-select").addEventListener("change", () => {
      loadPresetEditor(AG.Config.loadSettings(), $("ag-preset-select").value);
    });

    $("ag-btn-new-preset").addEventListener("click", () => {
      const created = AG.Config.upsertPreset({
        name: "自定义翻译要求 " + new Date().toLocaleTimeString(),
        prompt: AG.Config.DEFAULT_PHD_PROMPT,
      });
      renderAll();
      $("ag-preset-select").value = created.id;
      loadPresetEditor(AG.Config.loadSettings(), created.id);
    });

    $("ag-btn-save-preset").addEventListener("click", () => {
      const id = $("ag-preset-select").value;
      AG.Config.upsertPreset({
        id,
        name: $("ag-preset-name").value,
        prompt: $("ag-preset-prompt").value,
        skipReferences: $("ag-preset-skip-refs").checked,
        skipBackmatter: $("ag-preset-skip-back").checked,
        embedFigures: $("ag-preset-embed-figs").checked,
        appendSummaryAtEnd: $("ag-preset-append-sum").checked,
      });
      renderAll();
      $("ag-model-check-status").textContent = "已保存当前翻译预设。";
    });

    $("ag-btn-set-default-preset").addEventListener("click", () => {
      const id = $("ag-preset-select").value;
      const s = AG.Config.loadSettings();
      const cur = AG.Config.getPreset(s, id);
      AG.Config.upsertPreset({ ...cur, isDefault: true });
      renderAll();
      $("ag-model-check-status").textContent = `已将「${cur.name}」设为默认翻译要求。`;
    });

    $("ag-btn-del-preset").addEventListener("click", () => {
      if (AG.Config.deletePreset($("ag-preset-select").value)) {
        renderAll();
      }
    });

    function applyMemoryAndRulesToSettings(s) {
      if ($("ag-ai-first-pure-vision")) {
        s.aiFirstPureVisionMode = $("ag-ai-first-pure-vision").checked;
      }
      if ($("ag-ai-first-pages-per-batch")) {
        const parsedPpb = Number($("ag-ai-first-pages-per-batch").value);
        s.aiFirstPagesPerBatch = Number.isFinite(parsedPpb)
          ? Math.max(4, Math.min(12, Math.floor(parsedPpb)))
          : 8;
      }
      if ($("ag-sync-global-rules")) {
        s.syncGlobalAntigravityRules = $("ag-sync-global-rules").checked;
      }
      if ($("ag-free-flow-mode")) {
        s.freeFlowTranslationMode = $("ag-free-flow-mode").checked;
      }
      if ($("ag-collection-memory")) {
        s.collectionMemoryEnabled = $("ag-collection-memory").checked;
      }
      if ($("ag-qa-memory-turns")) {
        const parsed = Number($("ag-qa-memory-turns").value);
        s.qaMemoryTurns = Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.floor(parsed))) : 20;
      }
      if ($("ag-custom-glossary")) {
        s.customGlossary = $("ag-custom-glossary").value.trim();
      }
    }

    if ($("ag-btn-save-memory")) {
      $("ag-btn-save-memory").addEventListener("click", () => {
        const s = AG.Config.loadSettings();
        applyMemoryAndRulesToSettings(s);
        AG.Config.saveSettings(s);
        renderAll();
        $("ag-model-check-status").textContent = `已保存全局规则同步、跨文献记忆、自定义术语与多轮对话记忆长度（${s.qaMemoryTurns} 轮）。`;
      });
    }

    // Performance & Memory
    $("ag-btn-save-perf").addEventListener("click", () => {
      const s = AG.Config.loadSettings();
      applyMemoryAndRulesToSettings(s);
      s.maxCachedPapersInRam = Math.max(1, Math.min(8, Number($("ag-max-ram-papers").value || 2)));
      s.figureDpi = Math.max(96, Math.min(300, Number($("ag-figure-dpi").value || 150)));
      s.maxChunkChars = Math.max(10000, Math.min(200000, Number($("ag-max-chunk-chars").value || 95000)));
      s.pythonPath = $("ag-python-path").value.trim();
      if ($("ag-ai-native-vision")) {
        s.aiNativeVisionMode = $("ag-ai-native-vision").checked;
      }
      if ($("ag-preserve-original-layout")) {
        s.preserveOriginalLayout = $("ag-preserve-original-layout").checked;
      }
      AG.Config.saveSettings(s);
      AG.Bridge.resetCache();
      updateRamStats();
      $("ag-model-check-status").textContent = "已保存性能、排版、内存与路径设置。";
    });

    $("ag-btn-clear-ram").addEventListener("click", () => {
      AG.MemoryManager.clearRamCaches();
      updateRamStats();
      $("ag-model-check-status").textContent = "已立即释放插件内存中的热缓存（磁盘译文与问答文件保留不受影响）。";
    });
  }

    return { renderAll, bindEvents };
  }

  function init(win) {
    try {
      const doc = (win && win.document) || (typeof document !== "undefined" ? document : null);
      if (!doc) return;
      const pane = doc.getElementById("zotero-antigravity-prefpane");
      const ctrl = createController(doc);
      ctrl.renderAll();
      if (!pane || pane.getAttribute("data-ag-bound") !== "1") {
        ctrl.bindEvents();
        if (pane) pane.setAttribute("data-ag-bound", "1");
      }
    } catch (err) {
      if (typeof Zotero !== "undefined" && Zotero.logError) {
        Zotero.logError(err);
      }
    }
  }

  NS.PrefsUI = { init };
  globalScope.ZoteroAntigravityPrefs = NS.PrefsUI;
})(typeof globalThis !== "undefined" ? globalThis : this);
