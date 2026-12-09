/* global Zotero, fetch, IOUtils */
/**
 * Zotero for Antigravity - Unified Multi-Provider AI Client & 7-Day Model Auto-Updater
 *
 * Supported providers:
 * 1. Local Antigravity (`antigravity`) -> Official `agy` CLI headless mode OR `google-antigravity` Python SDK
 * 2. Google Gemini API (`gemini`) -> REST v1beta generateContent + /models
 * 3. OpenAI & OpenAI-compatible APIs (`openai`) -> DeepSeek / Qwen / Kimi / SiliconFlow / OpenRouter / Ollama / Custom
 * 4. Anthropic Claude API (`anthropic`) -> REST /v1/messages + /v1/models
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  let _autoCheckTimer = null;

  function guessMimeType(filePath) {
    const lower = String(filePath || "").toLowerCase();
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".gif")) return "image/gif";
    return "image/png";
  }

  async function readFileAsBase64(filePath) {
    const bytes = await IOUtils.read(filePath);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async function httpJson(url, options = {}) {
    const resp = await fetch(url, {
      method: options.method || "GET",
      headers: options.headers || {},
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch (_e) {
      json = { raw: text };
    }
    if (!resp.ok) {
      const msg =
        (json && json.error && (json.error.message || json.error)) ||
        (json && json.message) ||
        text.slice(0, 300) ||
        `HTTP ${resp.status}`;
      throw new Error(`API 请求失败 (${resp.status}): ${msg}`);
    }
    return json;
  }

  // ===========================================================================
  // Chat / Generation Calls
  // ===========================================================================

  async function callAntigravity(provider, model, { systemPrompt, prompt, imagePaths }) {
    const res = await NS.Bridge.invokeBridge({
      action: "antigravity-chat",
      antigravityMode: provider.antigravityMode || "auto",
      agyPath: provider.agyPath || "",
      model: model || provider.selectedModel || "gemini-4-hydrogen",
      apiKey: provider.apiKey || "",
      localOpenaiUrl: provider.localOpenaiUrl || "",
      vertex: Boolean(provider.vertex),
      vertexProject: provider.vertexProject || "",
      vertexLocation: provider.vertexLocation || "",
      systemPrompt: systemPrompt || "",
      prompt: prompt || "",
      imagePaths: imagePaths || [],
      timeoutSec: 360,
    });
    if (!res.ok) {
      throw new Error(res.error || "本机 Antigravity 调用失败");
    }
    return {
      text: res.text || "",
      model: res.model || model,
      providerId: provider.id,
      backend: res.backend || "antigravity",
    };
  }

  async function callGemini(provider, model, { systemPrompt, prompt, imagePaths }) {
    if (!provider.apiKey) {
      throw new Error("请先在插件设置中填写 Google Gemini API Key。");
    }
    const base = (provider.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const modelId = model || provider.selectedModel || "gemini-2.5-pro";
    const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(
      provider.apiKey
    )}`;

    const parts = [];
    for (const imgPath of imagePaths || []) {
      const b64 = await readFileAsBase64(imgPath);
      parts.push({
        inline_data: {
          mime_type: guessMimeType(imgPath),
          data: b64,
        },
      });
    }
    parts.push({ text: prompt });

    const body = {
      contents: [{ role: "user", parts }],
    };
    if (systemPrompt) {
      body.system_instruction = { parts: [{ text: systemPrompt }] };
    }

    const data = await httpJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    const candidate = data.candidates && data.candidates[0];
    const outParts = (candidate && candidate.content && candidate.content.parts) || [];
    const text = outParts.map((p) => p.text || "").join("").trim();
    if (!text) {
      throw new Error("Gemini API 返回为空，请检查模型名称或配额。");
    }
    return { text, model: modelId, providerId: provider.id, backend: "gemini-rest" };
  }

  async function callOpenAI(provider, model, { systemPrompt, prompt, imagePaths }) {
    const base = (provider.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const modelId = model || provider.selectedModel;
    if (!modelId) {
      throw new Error(`请先在插件设置中为「${provider.name}」选择模型。`);
    }
    const headers = { "Content-Type": "application/json" };
    if (provider.apiKey) {
      headers.Authorization = `Bearer ${provider.apiKey}`;
    }

    const messages = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    if (imagePaths && imagePaths.length > 0) {
      const content = [{ type: "text", text: prompt }];
      for (const imgPath of imagePaths) {
        const b64 = await readFileAsBase64(imgPath);
        const mime = guessMimeType(imgPath);
        content.push({
          type: "image_url",
          image_url: { url: `data:${mime};base64,${b64}` },
        });
      }
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: "user", content: prompt });
    }

    const data = await httpJson(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: {
        model: modelId,
        messages,
      },
    });

    const choice = data.choices && data.choices[0];
    const text = (choice && choice.message && choice.message.content) || "";
    if (!text) {
      throw new Error(`${provider.name} 返回为空。`);
    }
    return { text: String(text).trim(), model: modelId, providerId: provider.id, backend: "openai-compat" };
  }

  async function callAnthropic(provider, model, { systemPrompt, prompt, imagePaths }) {
    if (!provider.apiKey) {
      throw new Error("请先在插件设置中填写 Anthropic API Key。");
    }
    const base = (provider.baseUrl || "https://api.anthropic.com/v1").replace(/\/+$/, "");
    const modelId = model || provider.selectedModel || "claude-sonnet-4-20250514";

    const content = [];
    for (const imgPath of imagePaths || []) {
      const b64 = await readFileAsBase64(imgPath);
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: guessMimeType(imgPath),
          data: b64,
        },
      });
    }
    content.push({ type: "text", text: prompt });

    const body = {
      model: modelId,
      max_tokens: 16384,
      messages: [{ role: "user", content }],
    };
    if (systemPrompt) {
      body.system = systemPrompt;
    }

    const data = await httpJson(`${base}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": provider.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body,
    });

    const text = (data.content || [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (!text) {
      throw new Error("Anthropic API 返回为空。");
    }
    return { text, model: modelId, providerId: provider.id, backend: "anthropic-rest" };
  }

  /**
   * Unified entrypoint for translation, Q&A, image understanding, and note synthesis.
   * @param {Object} req - { task: "translate"|"chat", providerId?, model?, systemPrompt?, prompt, imagePaths? }
   */
  async function generate(req) {
    const settings = NS.Config.loadSettings();
    const isTranslate = req.task === "translate";
    const providerId =
      req.providerId ||
      (isTranslate ? settings.activeTranslateProviderId : settings.activeChatProviderId) ||
      "antigravity";
    const provider = NS.Config.getProvider(settings, providerId);
    const model =
      req.model ||
      (isTranslate ? settings.activeTranslateModel : settings.activeChatModel) ||
      provider.selectedModel;

    if (provider.type === "antigravity") {
      return await callAntigravity(provider, model, req);
    }
    if (provider.type === "gemini") {
      return await callGemini(provider, model, req);
    }
    if (provider.type === "anthropic") {
      return await callAnthropic(provider, model, req);
    }
    return await callOpenAI(provider, model, req);
  }

  // ===========================================================================
  // Dynamic Model Discovery & 7-Day Auto-Update Checker
  // ===========================================================================

  async function fetchModelsForProvider(provider) {
    if (provider.type === "antigravity") {
      const res = await NS.Bridge.invokeBridge({
        action: "antigravity-models",
        agyPath: provider.agyPath || "",
        apiKey: provider.apiKey || "",
        localOpenaiUrl: provider.localOpenaiUrl || "",
      });
      if (!res.ok) {
        throw new Error(res.error || "无法获取本机 Antigravity 模型列表");
      }
      return res.models || [];
    }

    if (provider.type === "gemini") {
      if (!provider.apiKey) return [];
      const base = (provider.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
      const data = await httpJson(`${base}/models?key=${encodeURIComponent(provider.apiKey)}`);
      return (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => {
          const id = String(m.name || "").replace(/^models\//, "");
          return { id, name: m.displayName || id, vision: true, source: "gemini-api" };
        });
    }

    if (provider.type === "anthropic") {
      if (!provider.apiKey) return [];
      const base = (provider.baseUrl || "https://api.anthropic.com/v1").replace(/\/+$/, "");
      const data = await httpJson(`${base}/models`, {
        headers: {
          "x-api-key": provider.apiKey,
          "anthropic-version": "2023-06-01",
        },
      });
      return (data.data || []).map((m) => ({
        id: m.id,
        name: m.display_name || m.id,
        vision: true,
        source: "anthropic-api",
      }));
    }

    // OpenAI / OpenAI-compatible
    if (!provider.baseUrl) return [];
    const base = provider.baseUrl.replace(/\/+$/, "");
    const headers = { Accept: "application/json" };
    if (provider.apiKey) {
      headers.Authorization = `Bearer ${provider.apiKey}`;
    }
    const data = await httpJson(`${base}/models`, { headers });
    const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    return list
      .map((m) => {
        const id = typeof m === "string" ? m : m.id || m.name;
        if (!id) return null;
        return {
          id: String(id),
          name: (typeof m === "object" && (m.display_name || m.name)) || String(id),
          vision: true,
          source: "openai-api",
        };
      })
      .filter(Boolean);
  }

  /**
   * Check all enabled/configured providers (including local Antigravity) for new models.
   * Runs automatically every 7 days or whenever triggered manually by the user.
   */
  async function checkAllModelsForUpdates(options = {}) {
    const force = Boolean(options.force);
    const settings = NS.Config.loadSettings();
    const now = Date.now();

    if (!force && !NS.Config.isModelCheckDue(settings, now)) {
      return {
        skipped: true,
        reason: "not-due",
        lastModelCheckAt: settings.lastModelCheckAt,
        newModels: [],
        results: [],
      };
    }

    const results = [];
    const allNewModels = [];

    for (const provider of settings.providers) {
      const shouldCheck =
        provider.type === "antigravity" ||
        provider.enabled ||
        Boolean(provider.apiKey) ||
        (provider.id === "ollama" && provider.enabled);

      if (!shouldCheck) continue;

      try {
        const incoming = await fetchModelsForProvider(provider);
        const { merged, added } = NS.Config.diffDiscoveredModels(provider.models, incoming);
        provider.models = merged;
        if (!provider.selectedModel && merged.length > 0) {
          provider.selectedModel = merged[0].id;
        }
        for (const m of added) {
          allNewModels.push({
            providerId: provider.id,
            providerName: provider.name,
            modelId: m.id,
            modelName: m.name,
            discoveredAt: now,
          });
        }
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          ok: true,
          totalModels: merged.length,
          addedCount: added.length,
          addedModels: added,
        });
      } catch (err) {
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          ok: false,
          error: String(err && err.message ? err.message : err),
          totalModels: (provider.models || []).length,
          addedCount: 0,
        });
      }
    }

    settings.lastModelCheckAt = now;
    if (allNewModels.length > 0) {
      settings.newlyDiscoveredModels = allNewModels.slice(0, 50);
    }
    NS.Config.saveSettings(settings);

    if (allNewModels.length > 0 && !options.silent) {
      notifyNewModels(allNewModels);
    }

    return {
      skipped: false,
      checkedAt: now,
      newModels: allNewModels,
      results,
    };
  }

  function notifyNewModels(newModels) {
    if (typeof Zotero === "undefined" || !Zotero.ProgressWindow) return;
    try {
      const pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline("Zotero for Antigravity：发现新模型");
      const preview = newModels
        .slice(0, 4)
        .map((m) => `[${m.providerName}] ${m.modelId}`)
        .join("\n");
      const extra = newModels.length > 4 ? `\n...等共 ${newModels.length} 个新模型` : "";
      pw.addDescription(preview + extra + "\n可在插件设置中切换使用。");
      pw.show();
      pw.startCloseTimer(8000);
    } catch (_e) {
      // ignore UI notification errors
    }
  }

  function startAutoModelCheckScheduler() {
    stopAutoModelCheckScheduler();
    if (typeof setTimeout !== "function") return;

    // Defer initial check by 15s so Zotero startup has zero lag
    _autoCheckTimer = setTimeout(async () => {
      try {
        await checkAllModelsForUpdates({ force: false, silent: false });
      } catch (_e) {
        // non-fatal
      }
      // Lightweight check once every 24h while Zotero remains open (actual network call only if >= 7 days elapsed)
      _autoCheckTimer = setInterval(async () => {
        try {
          await checkAllModelsForUpdates({ force: false, silent: false });
        } catch (_e) {
          // non-fatal
        }
      }, 24 * 60 * 60 * 1000);
    }, 15000);
  }

  function stopAutoModelCheckScheduler() {
    if (_autoCheckTimer) {
      clearTimeout(_autoCheckTimer);
      clearInterval(_autoCheckTimer);
      _autoCheckTimer = null;
    }
  }

  NS.AIClient = {
    generate,
    fetchModelsForProvider,
    checkAllModelsForUpdates,
    startAutoModelCheckScheduler,
    stopAutoModelCheckScheduler,
    readFileAsBase64,
    guessMimeType,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
