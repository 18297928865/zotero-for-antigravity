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

  async function saveAlignment(paperKey, alignmentData) {
    syncLimitsFromSettings();
    const dir = await getPaperCacheDir(paperKey);
    if (dir) {
      const filePath = PathUtils.join(dir, "alignment.json");
      await writeJsonFile(filePath, alignmentData);
    }
    alignmentLRU.set(paperKey, alignmentData);
    scheduleIdleTrim();
  }

  async function loadAlignment(paperKey) {
    syncLimitsFromSettings();
    const cached = alignmentLRU.get(paperKey);
    if (cached) {
      scheduleIdleTrim();
      return cached;
    }
    const dir = await getPaperCacheDir(paperKey);
    if (!dir) return null;
    const data = await readJsonFile(PathUtils.join(dir, "alignment.json"));
    if (data) {
      alignmentLRU.set(paperKey, data);
      scheduleIdleTrim();
    }
    return data;
  }

  async function hasAlignment(paperKey) {
    if (alignmentLRU.get(paperKey)) return true;
    const base = getBaseCacheDir();
    if (!base || typeof IOUtils === "undefined") return false;
    const safeKey = String(paperKey).replace(/[^A-Za-z0-9_-]/g, "_");
    const filePath = PathUtils.join(base, "papers", safeKey, "alignment.json");
    try {
      return await IOUtils.exists(filePath);
    } catch (_e) {
      return false;
    }
  }

  async function saveChatHistory(paperKey, history) {
    syncLimitsFromSettings();
    // Bound stored turns to avoid runaway growth; drop bulky base64 thumbnails (keep disk paths only)
    const compact = (history || []).slice(-60).map((turn) => ({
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
    alignmentLRU.delete(paperKey);
    chatLRU.delete(paperKey);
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

  NS.MemoryManager = {
    BoundedLRU,
    getBaseCacheDir,
    ensureDir,
    getPaperCacheDir,
    saveAlignment,
    loadAlignment,
    hasAlignment,
    saveChatHistory,
    loadChatHistory,
    evictPaperFromRam,
    clearRamCaches,
    shutdown,
    getStats,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
