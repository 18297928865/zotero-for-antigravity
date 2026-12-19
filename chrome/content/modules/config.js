/* global Zotero */
/**
 * Zotero for Antigravity - Configuration, Prompt Presets & Provider Registry
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const PREF_BRANCH = "extensions.zotero-antigravity.";
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  const DEFAULT_PHD_PROMPT =
    "我是一名博士生，正准备给文献汇报。帮我详细翻译并总结pdf的内容，注意：翻译时除参考文献不翻译外，其他忠于原文并逐字翻译，对于某些专业词汇可以进行解释。文章的figure引用保留,方便我对着翻译找图片.不要总结或改写文章的任何内容。对于一些不太常见的词汇可以在翻译的中文后面加一个括号,给出英文原词。可以将论文中的图插入相应位置，致谢、作者贡献、经费与利益冲突不需要翻译。翻译时应考虑全文，不要把文献拆的很散再翻译。";

  const DEFAULT_PRESETS = [
    {
      id: "phd-verbatim-default",
      name: "博士生组会逐字精译（默认）",
      prompt: DEFAULT_PHD_PROMPT,
      skipReferences: true,
      skipBackmatter: true,
      embedFigures: true,
      appendSummaryAtEnd: true,
      isDefault: true,
    },
    {
      id: "pure-verbatim-no-summary",
      name: "纯逐字直译（无文末总结）",
      prompt:
        "请通读整篇论文上下文后，忠于原文进行逐字逐句学术中文翻译。保留所有 Figure/Extended Data Fig./Supplementary Fig. 引用，不常见专业术语在中文后加括号附英文原词。不总结、不改写、不删减正文任何实验细节。参考文献、致谢、作者贡献、经费与利益冲突不翻译。",
      skipReferences: true,
      skipBackmatter: true,
      embedFigures: true,
      appendSummaryAtEnd: false,
      isDefault: false,
    },
    {
      id: "journal-club-critical",
      name: "组会汇报 + 实验设计批判性审计",
      prompt:
        DEFAULT_PHD_PROMPT +
        "\n\n此外，请在全文逐字翻译完全结束后，单独在文末附一个【组会汇报要点与实验设计批判性审计】章节（切勿穿插在正文译文中），从单一变量控制、生理相关性、标志物特异性、脱靶效应与统计学严谨性角度给出答辩应对建议。",
      skipReferences: true,
      skipBackmatter: true,
      embedFigures: true,
      appendSummaryAtEnd: true,
      isDefault: false,
    },
  ];

  const DEFAULT_PROVIDERS = [
    {
      id: "antigravity",
      name: "本机 Antigravity（默认）",
      type: "antigravity",
      enabled: true,
      antigravityMode: "auto", // "auto" | "cli" | "sdk"
      agyPath: "",
      apiKey: "",
      localOpenaiUrl: "",
      vertex: false,
      vertexProject: "",
      vertexLocation: "",
      baseUrl: "",
      models: [
        { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", vision: true },
        { id: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)", vision: true },
        { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)", vision: true },
        { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)", vision: true },
        { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)", vision: true },
        { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)", vision: true },
        { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", vision: true },
      ],
      selectedModel: "gemini-4-neon-high",
    },
    {
      id: "gemini",
      name: "Google Gemini API",
      type: "gemini",
      enabled: false,
      apiKey: "",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      models: [
        { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", vision: true },
        { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", vision: true },
      ],
      selectedModel: "gemini-2.5-pro",
    },
    {
      id: "openai",
      name: "OpenAI / 兼容 API",
      type: "openai",
      enabled: false,
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      models: [
        { id: "gpt-4.1", name: "GPT-4.1", vision: true },
        { id: "gpt-4.1-mini", name: "GPT-4.1 Mini", vision: true },
        { id: "o4-mini", name: "o4-mini", vision: true },
      ],
      selectedModel: "gpt-4.1",
    },
    {
      id: "deepseek",
      name: "DeepSeek API (OpenAI 兼容)",
      type: "openai",
      enabled: false,
      apiKey: "",
      baseUrl: "https://api.deepseek.com/v1",
      models: [
        { id: "deepseek-chat", name: "DeepSeek Chat", vision: false },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner", vision: false },
      ],
      selectedModel: "deepseek-chat",
    },
    {
      id: "anthropic",
      name: "Anthropic Claude API",
      type: "anthropic",
      enabled: false,
      apiKey: "",
      baseUrl: "https://api.anthropic.com/v1",
      models: [
        { id: "claude-sonnet-4-20250514", name: "Claude Sonnet 4", vision: true },
        { id: "claude-3-7-sonnet-20250219", name: "Claude 3.7 Sonnet", vision: true },
      ],
      selectedModel: "claude-sonnet-4-20250514",
    },
    {
      id: "ollama",
      name: "Ollama 本地模型 (OpenAI 兼容)",
      type: "openai",
      enabled: false,
      apiKey: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      models: [],
      selectedModel: "",
    },
  ];

  const DEFAULT_SETTINGS = {
    activeTranslateProviderId: "antigravity",
    activeTranslateModel: "gemini-4-neon-high",
    activeChatProviderId: "antigravity",
    activeChatModel: "gemini-4-hydrogen-medium",
    activePresetId: "phd-verbatim-default",
    pythonPath: "",
    autoCheckModelsEnabled: true,
    modelCheckIntervalDays: 7,
    lastModelCheckAt: 0,
    maxCachedPapersInRam: 2,
    figureDpi: 150,
    maxChunkChars: 95000, // Whole paper in 1 single holistic pass for 99% of academic papers (zero fragmentation!)
    aiFirstPureVisionMode: true, // v3.0 AI-First Native Full-Page Translation: send PDF page images directly for Word-style translation (NO Python body/caption/header filtering), then map layout & align post-translation!
    aiFirstPagesPerBatch: 8, // Pages per visual batch for long papers (>10 pages); <=10 pages always translate in 1 single pass
    aiNativeVisionMode: true, // Send rendered PDF page images alongside text in legacy mode so multimodal AI verifies every line directly against original pages!
    preserveOriginalLayout: true, // Automatically detect & mirror the original PDF's layout (single/two/three-column & exact figure placement)
    syncGlobalAntigravityRules: true, // Auto-sync local ~/.gemini/config/rules/AGENTS.md academic translation rules
    freeFlowTranslationMode: false, // Optional Word-like tagless free-flow translation with automatic post-alignment
    collectionMemoryEnabled: true, // Persist & share domain glossary + recent paper context across papers in the same Zotero Collection
    customGlossary: "", // User-defined term translation overrides (one per line, e.g. "import efficiency => 导入效率")
    qaMemoryTurns: 20, // Configurable multi-turn continuous Q&A memory length (default 20 turns, 0 = single-turn)
    autoAttachTranslation: true,
    providers: DEFAULT_PROVIDERS,
    presets: DEFAULT_PRESETS,
    newlyDiscoveredModels: [], // [{ providerId, providerName, modelId, discoveredAt }]
  };

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function hasZoteroPrefs() {
    return typeof Zotero !== "undefined" && Zotero && Zotero.Prefs && typeof Zotero.Prefs.get === "function";
  }

  let _memoryFallbackStore = null;

  function getPrefRaw(key, fallback) {
    if (hasZoteroPrefs()) {
      try {
        const val = Zotero.Prefs.get(PREF_BRANCH + key, true);
        return val === undefined ? fallback : val;
      } catch (_e) {
        return fallback;
      }
    }
    if (!_memoryFallbackStore) _memoryFallbackStore = {};
    return key in _memoryFallbackStore ? _memoryFallbackStore[key] : fallback;
  }

  function setPrefRaw(key, value) {
    if (hasZoteroPrefs()) {
      Zotero.Prefs.set(PREF_BRANCH + key, value, true);
      return;
    }
    if (!_memoryFallbackStore) _memoryFallbackStore = {};
    _memoryFallbackStore[key] = value;
  }

  function mergeSettings(saved) {
    const merged = deepClone(DEFAULT_SETTINGS);
    if (!saved || typeof saved !== "object") return merged;

    for (const key of Object.keys(merged)) {
      if (key === "providers" || key === "presets") continue;
      if (saved[key] !== undefined) {
        merged[key] = saved[key];
      }
    }

    // Merge providers preserving user customizations & custom providers
    if (Array.isArray(saved.providers) && saved.providers.length > 0) {
      const byId = new Map();
      for (const p of merged.providers) byId.set(p.id, p);
      for (const sp of saved.providers) {
        if (!sp || !sp.id) continue;
        if (byId.has(sp.id)) {
          byId.set(sp.id, Object.assign({}, byId.get(sp.id), sp));
        } else {
          byId.set(sp.id, sp);
        }
      }
      merged.providers = Array.from(byId.values());
    }

    // Merge presets
    if (Array.isArray(saved.presets) && saved.presets.length > 0) {
      merged.presets = saved.presets;
    }

    return merged;
  }

  function loadSettings() {
    const raw = getPrefRaw("settingsJson", "");
    if (!raw) return deepClone(DEFAULT_SETTINGS);
    try {
      return mergeSettings(JSON.parse(raw));
    } catch (_e) {
      return deepClone(DEFAULT_SETTINGS);
    }
  }

  function saveSettings(settings) {
    const clean = mergeSettings(settings);
    setPrefRaw("settingsJson", JSON.stringify(clean));
    return clean;
  }

  function getProvider(settings, providerId) {
    const s = settings || loadSettings();
    return s.providers.find((p) => p.id === providerId) || s.providers[0];
  }

  function getPreset(settings, presetId) {
    const s = settings || loadSettings();
    const targetId = presetId || s.activePresetId;
    return s.presets.find((p) => p.id === targetId) || s.presets[0];
  }

  function upsertPreset(preset) {
    const s = loadSettings();
    const id = preset.id || "preset-" + Date.now().toString(36);
    const entry = {
      id,
      name: (preset.name || "未命名预设").trim(),
      prompt: (preset.prompt || DEFAULT_PHD_PROMPT).trim(),
      skipReferences: preset.skipReferences !== false,
      skipBackmatter: preset.skipBackmatter !== false,
      embedFigures: preset.embedFigures !== false,
      appendSummaryAtEnd: Boolean(preset.appendSummaryAtEnd),
      isDefault: Boolean(preset.isDefault),
    };
    const idx = s.presets.findIndex((p) => p.id === id);
    if (idx >= 0) {
      s.presets[idx] = entry;
    } else {
      s.presets.push(entry);
    }
    if (entry.isDefault) {
      s.activePresetId = id;
      for (const p of s.presets) p.isDefault = p.id === id;
    }
    saveSettings(s);
    return entry;
  }

  function deletePreset(presetId) {
    const s = loadSettings();
    if (s.presets.length <= 1) return false;
    s.presets = s.presets.filter((p) => p.id !== presetId);
    if (s.activePresetId === presetId) {
      s.activePresetId = s.presets[0].id;
      s.presets[0].isDefault = true;
    }
    saveSettings(s);
    return true;
  }

  function addCustomProvider(provider) {
    const s = loadSettings();
    const id = provider.id || "custom-" + Date.now().toString(36);
    const entry = {
      id,
      name: (provider.name || "自定义 OpenAI 兼容 API").trim(),
      type: provider.type || "openai",
      enabled: true,
      apiKey: provider.apiKey || "",
      baseUrl: (provider.baseUrl || "").trim().replace(/\/+$/, ""),
      models: Array.isArray(provider.models) ? provider.models : [],
      selectedModel: provider.selectedModel || "",
      isCustom: true,
    };
    const idx = s.providers.findIndex((p) => p.id === id);
    if (idx >= 0) {
      s.providers[idx] = Object.assign({}, s.providers[idx], entry);
    } else {
      s.providers.push(entry);
    }
    saveSettings(s);
    return entry;
  }

  function deleteCustomProvider(providerId) {
    const s = loadSettings();
    const target = s.providers.find((p) => p.id === providerId);
    if (!target || !target.isCustom) return false;
    s.providers = s.providers.filter((p) => p.id !== providerId);
    if (s.activeTranslateProviderId === providerId) {
      s.activeTranslateProviderId = "antigravity";
      s.activeTranslateModel = getProvider(s, "antigravity").selectedModel;
    }
    if (s.activeChatProviderId === providerId) {
      s.activeChatProviderId = "antigravity";
      s.activeChatModel = getProvider(s, "antigravity").selectedModel;
    }
    saveSettings(s);
    return true;
  }

  function isModelCheckDue(settings, nowMs) {
    const s = settings || loadSettings();
    if (!s.autoCheckModelsEnabled) return false;
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const days = Math.max(1, Number(s.modelCheckIntervalDays || 7));
    const intervalMs = days * 24 * 60 * 60 * 1000;
    return !s.lastModelCheckAt || now - s.lastModelCheckAt >= intervalMs;
  }

  function diffDiscoveredModels(existingModels, incomingModels) {
    const existingIds = new Set((existingModels || []).map((m) => m.id));
    const added = [];
    const merged = [];
    const seen = new Set();

    for (const m of incomingModels || []) {
      if (!m || !m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      const isNew = !existingIds.has(m.id);
      const item = {
        id: String(m.id),
        name: String(m.name || m.id),
        vision: m.vision !== false,
        source: m.source || "api",
        isNew,
      };
      merged.push(item);
      if (isNew) added.push(item);
    }

    // Preserve previously cached models only if incoming list was empty
    if (merged.length === 0 && Array.isArray(existingModels)) {
      return { merged: deepClone(existingModels), added: [] };
    }
    return { merged, added };
  }

  function resetMemoryFallbackStore() {
    _memoryFallbackStore = null;
  }

  NS.Config = {
    PREF_BRANCH,
    SEVEN_DAYS_MS,
    DEFAULT_PHD_PROMPT,
    DEFAULT_PRESETS,
    DEFAULT_PROVIDERS,
    DEFAULT_SETTINGS,
    loadSettings,
    saveSettings,
    getProvider,
    getPreset,
    upsertPreset,
    deletePreset,
    addCustomProvider,
    deleteCustomProvider,
    isModelCheckDue,
    diffDiscoveredModels,
    resetMemoryFallbackStore,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
