/* global Zotero, IOUtils, PathUtils */
/**
 * Zotero for Antigravity - Low-Memory Disk-Backed Cache & Bounded LRU Manager
 *
 * Memory Strategy:
 * 1. Never hold translated HTML, figures, or chat histories for all papers in RAM.
 * 2. Keep at most `maxEntries` (default 2) alignment indexes hot in JS memory via strict LRU.
 * 3. Persist alignment JSON, chat history JSON, and extracted figures on disk under:
 *      <ZoteroDataDir>/antigravity-cache/papers/<itemKey>/
 * 4. Explicitly evict RAM entries on tab close, idle timeout, or item switch.
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  class BoundedLRU {
    constructor(maxEntries = 2) {
      this.maxEntries = Math.max(1, maxEntries);
      this._map = new Map();
    }

    setMaxEntries(n) {
      this.maxEntries = Math.max(1, n);
      this._trim();
    }

    get(key) {
      if (!this._map.has(key)) return undefined;
      const val = this._map.get(key);
      this._map.delete(key);
      this._map.set(key, val);
      return val;
    }

    set(key, value) {
      if (this._map.has(key)) {
        this._map.delete(key);
      }
      this._map.set(key, value);
      this._trim();
    }

    delete(key) {
      return this._map.delete(key);
    }

    clear() {
      this._map.clear();
    }

    size() {
      return this._map.size;
    }

    keys() {
      return Array.from(this._map.keys());
    }

    _trim() {
      while (this._map.size > this.maxEntries) {
        const oldestKey = this._map.keys().next().value;
        this._map.delete(oldestKey);
      }
    }
  }

  const alignmentLRU = new BoundedLRU(2);
  const chatLRU = new BoundedLRU(2);
  let _idleTimer = null;

  function getBaseCacheDir() {
    if (typeof Zotero !== "undefined" && Zotero.DataDirectory && Zotero.DataDirectory.dir) {
      return PathUtils.join(Zotero.DataDirectory.dir, "antigravity-cache");
    }
    return null;
  }

  async function ensureDir(dirPath) {
    if (typeof IOUtils !== "undefined" && dirPath) {
      await IOUtils.makeDirectory(dirPath, { ignoreExisting: true, createAncestors: true });
    }
    return dirPath;
  }

  async function getPaperCacheDir(paperKey) {
    const base = getBaseCacheDir();
    if (!base) return null;
    const safeKey = String(paperKey).replace(/[^A-Za-z0-9_-]/g, "_");
    const dir = PathUtils.join(base, "papers", safeKey);
    await ensureDir(dir);
    return dir;
  }

  async function writeJsonFile(filePath, data) {
    const text = JSON.stringify(data);
    await IOUtils.writeUTF8(filePath, text);
  }

  async function readJsonFile(filePath) {
    if (!filePath || typeof IOUtils === "undefined") return null;
    try {
      const exists = await IOUtils.exists(filePath);
      if (!exists) return null;
      const text = await IOUtils.readUTF8(filePath);
      return JSON.parse(text);
    } catch (_e) {
      return null;
    }
  }

  function syncLimitsFromSettings() {
    if (NS.Config) {
      const s = NS.Config.loadSettings();
      const maxPapers = Math.max(1, Math.min(8, Number(s.maxCachedPapersInRam || 2)));
      alignmentLRU.setMaxEntries(maxPapers);
      chatLRU.setMaxEntries(maxPapers);
    }
  }

  function makeCacheKey(parentKey, pdfKey) {
    const p = String(parentKey || "").trim();
    const a = String(pdfKey || "").trim();
    return a ? `${p}__${a}` : p;
  }

  async function saveAlignment(paperKey, alignmentData, pdfKey = null) {
    syncLimitsFromSettings();
    const cacheKey = makeCacheKey(paperKey, pdfKey || (alignmentData && alignmentData.pdfAttachmentKey));
    const dir = await getPaperCacheDir(cacheKey);
    if (dir) {
      const filePath = PathUtils.join(dir, "alignment.json");
      await writeJsonFile(filePath, alignmentData);
    }
    alignmentLRU.set(cacheKey, alignmentData);
    scheduleIdleTrim();
  }

  async function loadAlignment(paperKey, pdfKey = null) {
    syncLimitsFromSettings();
    const candidates = [];
    if (pdfKey) candidates.push(makeCacheKey(paperKey, pdfKey));
    candidates.push(String(paperKey));

    for (const cacheKey of candidates) {
      const cached = alignmentLRU.get(cacheKey);
      if (cached) {
        if (!pdfKey || !cached.pdfAttachmentKey || cached.pdfAttachmentKey === pdfKey) {
          scheduleIdleTrim();
          return cached;
        }
      }
      const dir = await getPaperCacheDir(cacheKey);
      if (!dir) continue;
      const data = await readJsonFile(PathUtils.join(dir, "alignment.json"));
      if (data) {
        if (!pdfKey || !data.pdfAttachmentKey || data.pdfAttachmentKey === pdfKey) {
          alignmentLRU.set(cacheKey, data);
          scheduleIdleTrim();
          return data;
        }
      }
    }
    return null;
  }

  async function hasAlignment(paperKey, pdfKey = null) {
    const candidates = pdfKey ? [makeCacheKey(paperKey, pdfKey), String(paperKey)] : [String(paperKey)];
    for (const cacheKey of candidates) {
      const cached = alignmentLRU.get(cacheKey);
      if (cached && (!pdfKey || !cached.pdfAttachmentKey || cached.pdfAttachmentKey === pdfKey)) {
        return true;
      }
      const base = getBaseCacheDir();
      if (!base || typeof IOUtils === "undefined") continue;
      const safeKey = String(cacheKey).replace(/[^A-Za-z0-9_-]/g, "_");
      const filePath = PathUtils.join(base, "papers", safeKey, "alignment.json");
      try {
        if (await IOUtils.exists(filePath)) {
          if (cacheKey === String(paperKey) && pdfKey) {
            const data = await readJsonFile(filePath);
            if (data && data.pdfAttachmentKey && data.pdfAttachmentKey !== pdfKey) continue;
          }
          return true;
        }
      } catch (_e) {
        // continue
      }
    }
    return false;
  }

  async function saveChatHistory(paperKey, history) {
    syncLimitsFromSettings();
    const s = NS.Config ? NS.Config.loadSettings() : {};
    const maxStored = Math.max(60, Math.min(200, Number(s.qaMemoryTurns || 20) + 40));
    // Bound stored turns to avoid runaway growth; drop bulky base64 thumbnails (keep disk paths only)
    const compact = (history || []).slice(-maxStored).map((turn) => ({
      id: turn.id,
      timestamp: turn.timestamp,
      question: turn.question,
      answer: turn.answer,
      selectedText: turn.selectedText || "",
      page: turn.page || null,
      imagePaths: Array.isArray(turn.imagePaths) ? turn.imagePaths : [],
      model: turn.model || "",
      provider: turn.provider || "",
      selectedForSynthesis: turn.selectedForSynthesis !== false,
      savedToNote: Boolean(turn.savedToNote),
    }));
    const dir = await getPaperCacheDir(paperKey);
    if (dir) {
      await writeJsonFile(PathUtils.join(dir, "chat-history.json"), compact);
    }
    chatLRU.set(paperKey, compact);
  }

  async function loadChatHistory(paperKey) {
    syncLimitsFromSettings();
    const cached = chatLRU.get(paperKey);
    if (cached) return cached;
    const dir = await getPaperCacheDir(paperKey);
    if (!dir) return [];
    const data = await readJsonFile(PathUtils.join(dir, "chat-history.json"));
    const list = Array.isArray(data) ? data : [];
    chatLRU.set(paperKey, list);
    return list;
  }

  function evictPaperFromRam(paperKey) {
    const prefix = String(paperKey || "");
    for (const k of alignmentLRU.keys()) {
      if (k === prefix || k.startsWith(prefix + "__")) alignmentLRU.delete(k);
    }
    for (const k of chatLRU.keys()) {
      if (k === prefix || k.startsWith(prefix + "__")) chatLRU.delete(k);
    }
  }

  function clearRamCaches() {
    alignmentLRU.clear();
    chatLRU.clear();
  }

  function scheduleIdleTrim() {
    if (typeof setTimeout !== "function") return;
    if (_idleTimer) {
      clearTimeout(_idleTimer);
      _idleTimer = null;
    }
    // After 10 minutes idle, release hot RAM caches (disk copies remain instant to reload)
    _idleTimer = setTimeout(() => {
      alignmentLRU.clear();
      chatLRU.clear();
      _idleTimer = null;
    }, 10 * 60 * 1000);
  }

  function shutdown() {
    if (_idleTimer) {
      clearTimeout(_idleTimer);
      _idleTimer = null;
    }
    clearRamCaches();
  }

  function getStats() {
    return {
      hotAlignmentsInRam: alignmentLRU.size(),
      hotChatsInRam: chatLRU.size(),
      maxCachedPapersInRam: alignmentLRU.maxEntries,
      hotPaperKeys: alignmentLRU.keys(),
    };
  }

  /**
   * Disk-backed per-Collection Domain Glossary & Paper Context Memory (zero resident RAM!).
   * Stored under <ZoteroDataDir>/antigravity-cache/collections/<collectionKey>.json
   */
  async function getCollectionsCacheDir() {
    const base = getBaseCacheDir();
    if (!base) return null;
    const dir = PathUtils.join(base, "collections");
    await ensureDir(dir);
    return dir;
  }

  async function loadCollectionMemory(collectionKey) {
    if (!collectionKey) return null;
    const dir = await getCollectionsCacheDir();
    if (!dir) return null;
    const safeKey = String(collectionKey).replace(/[^A-Za-z0-9_-]/g, "_");
    return await readJsonFile(PathUtils.join(dir, `${safeKey}.json`));
  }

  async function updateCollectionMemory(collectionKey, { collectionName = "", paperKey = "", paperTitle = "", terms = [], shortSummary = "" } = {}) {
    if (!collectionKey) return null;
    const dir = await getCollectionsCacheDir();
    if (!dir) return null;
    const safeKey = String(collectionKey).replace(/[^A-Za-z0-9_-]/g, "_");
    const filePath = PathUtils.join(dir, `${safeKey}.json`);
    const existing = (await readJsonFile(filePath)) || {
      collectionKey: safeKey,
      collectionName: collectionName || "",
      terms: {},
      papers: [],
      updatedAt: 0,
    };

    if (collectionName) existing.collectionName = collectionName;
    if (!existing.terms || typeof existing.terms !== "object") existing.terms = {};

    const now = Date.now();
    for (const item of terms || []) {
      if (!item || !item.en || !item.zh) continue;
      const normEn = String(item.en).trim().toLowerCase();
      if (normEn.length < 2 || normEn.length > 60) continue;
      const prev = existing.terms[normEn];
      existing.terms[normEn] = {
        en: String(item.en).trim(),
        zh: String(item.zh).trim(),
        count: (prev ? Number(prev.count || 1) : 0) + 1,
        updatedAt: now,
      };
    }

    // Keep top 100 most frequent/recent terms to keep disk file tiny & prompts focused
    const entries = Object.entries(existing.terms);
    if (entries.length > 100) {
      entries.sort((a, b) => (b[1].count - a[1].count) || (b[1].updatedAt - a[1].updatedAt));
      existing.terms = Object.fromEntries(entries.slice(0, 100));
    }

    if (paperKey && paperTitle) {
      const papers = Array.isArray(existing.papers) ? existing.papers.filter((p) => p.paperKey !== paperKey) : [];
      papers.unshift({
        paperKey,
        title: String(paperTitle).slice(0, 160),
        summary: String(shortSummary || "").slice(0, 260),
        updatedAt: now,
      });
      existing.papers = papers.slice(0, 6);
    }

    existing.updatedAt = now;
    await writeJsonFile(filePath, existing);
    return existing;
  }

  function resolveItemCollections(parentItem) {
    const out = [];
    if (!parentItem || typeof parentItem.getCollections !== "function") return out;
    try {
      const colIds = parentItem.getCollections() || [];
      for (const cid of colIds) {
        const col = typeof Zotero !== "undefined" && Zotero.Collections && Zotero.Collections.get(cid);
        if (col && col.key) {
          out.push({ key: col.key, name: col.name || col.key });
        }
      }
    } catch (_e) {
      // ignore
    }
    return out;
  }

  async function loadMergedCollectionMemoryForItem(parentItem) {
    const cols = resolveItemCollections(parentItem);
    if (cols.length === 0) {
      return { collectionNames: [], glossaryText: "", recentPapersText: "" };
    }
    const termMap = new Map();
    const recentPapers = [];
    const seenPapers = new Set(parentItem && parentItem.key ? [parentItem.key] : []);
    const names = [];

    for (const col of cols) {
      const mem = await loadCollectionMemory(col.key);
      if (!mem) continue;
      names.push(mem.collectionName || col.name);
      for (const [normEn, t] of Object.entries(mem.terms || {})) {
        const prev = termMap.get(normEn);
        if (!prev || t.count > prev.count || t.updatedAt > prev.updatedAt) {
          termMap.set(normEn, t);
        }
      }
      for (const p of mem.papers || []) {
        if (p && p.paperKey && !seenPapers.has(p.paperKey)) {
          seenPapers.add(p.paperKey);
          recentPapers.push(p);
        }
      }
    }

    const sortedTerms = Array.from(termMap.values())
      .sort((a, b) => (b.count - a.count) || (b.updatedAt - a.updatedAt))
      .slice(0, 45);
    const glossaryText = sortedTerms.map((t) => `${t.zh} (${t.en})`).join("；");
    const recentPapersText = recentPapers
      .slice(0, 4)
      .map((p) => `- 《${p.title}》${p.summary ? "：" + p.summary : ""}`)
      .join("\n");

    return {
      collectionNames: names,
      glossaryText,
      recentPapersText,
    };
  }

  /**
   * Read local Antigravity global translation rules (~/.gemini/config/rules/AGENTS.md) with zero subprocess overhead.
   */
  async function readGlobalAntigravityRules() {
    if (typeof IOUtils === "undefined" || typeof PathUtils === "undefined") return "";
    try {
      let homeDir = "";
      if (typeof Services !== "undefined" && Services.dirsvc && typeof Components !== "undefined" && Components.interfaces) {
        homeDir = Services.dirsvc.get("Home", Components.interfaces.nsIFile).path;
      }
      if (!homeDir) return "";
      const rulesPath = PathUtils.join(homeDir, ".gemini", "config", "rules", "AGENTS.md");
      if (!(await IOUtils.exists(rulesPath))) return "";
      const raw = await IOUtils.readUTF8(rulesPath);
      return String(raw || "").trim().slice(0, 4200);
    } catch (_e) {
      return "";
    }
  }

  NS.MemoryManager = {
    BoundedLRU,
    makeCacheKey,
    getBaseCacheDir,
    ensureDir,
    getPaperCacheDir,
    saveAlignment,
    loadAlignment,
    hasAlignment,
    saveChatHistory,
    loadChatHistory,
    loadCollectionMemory,
    updateCollectionMemory,
    resolveItemCollections,
    loadMergedCollectionMemoryForItem,
    readGlobalAntigravityRules,
    evictPaperFromRam,
    clearRamCaches,
    shutdown,
    getStats,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
