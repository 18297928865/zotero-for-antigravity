import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadModules(relPaths) {
  const ctx = vm.createContext({ globalThis: undefined, setTimeout, clearTimeout });
  ctx.globalThis = ctx;
  for (const relPath of relPaths) {
    const code = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    vm.runInContext(code, ctx, { filename: relPath });
  }
  return ctx.ZoteroAntigravity;
}

const AG = loadModules([
  "chrome/content/modules/config.js",
  "chrome/content/modules/memory-manager.js",
]);

test("Default settings preserve exact user PhD translation prompt and local Antigravity default", () => {
  AG.Config.resetMemoryFallbackStore();
  const s = AG.Config.loadSettings();
  assert.equal(s.activeTranslateProviderId, "antigravity");
  assert.equal(s.activeChatProviderId, "antigravity");
  assert.equal(s.modelCheckIntervalDays, 7);

  const preset = AG.Config.getPreset(s);
  assert.ok(preset.prompt.includes("我是一名博士生，正准备给文献汇报"));
  assert.ok(preset.prompt.includes("致谢、作者贡献、经费与利益冲突不需要翻译"));
  assert.ok(preset.prompt.includes("翻译时应考虑全文，不要把文献拆的很散再翻译"));
});

test("Preset CRUD and custom OpenAI-compatible provider CRUD work cleanly", () => {
  AG.Config.resetMemoryFallbackStore();
  const created = AG.Config.upsertPreset({
    name: "神经科学精读预设",
    prompt: "保留脑区英文缩写",
    isDefault: true,
  });
  let s = AG.Config.loadSettings();
  assert.equal(s.activePresetId, created.id);
  assert.equal(AG.Config.getPreset(s).name, "神经科学精读预设");

  assert.equal(AG.Config.deletePreset(created.id), true);
  s = AG.Config.loadSettings();
  assert.notEqual(s.activePresetId, created.id);

  const prov = AG.Config.addCustomProvider({
    name: "Moonshot Kimi",
    type: "openai",
    baseUrl: "https://api.moonshot.cn/v1/",
    apiKey: "test-key",
  });
  assert.equal(prov.baseUrl, "https://api.moonshot.cn/v1");
  assert.equal(AG.Config.deleteCustomProvider(prov.id), true);
});

test("7-day automatic model update scheduler and diff detection work accurately", () => {
  const base = 1_700_000_000_000;
  const sixDays = 6 * 24 * 60 * 60 * 1000;
  const sevenDays = 7 * 24 * 60 * 60 * 1000;

  assert.equal(AG.Config.isModelCheckDue({ autoCheckModelsEnabled: true, modelCheckIntervalDays: 7, lastModelCheckAt: 0 }, base), true);
  assert.equal(AG.Config.isModelCheckDue({ autoCheckModelsEnabled: true, modelCheckIntervalDays: 7, lastModelCheckAt: base }, base + sixDays), false);
  assert.equal(AG.Config.isModelCheckDue({ autoCheckModelsEnabled: true, modelCheckIntervalDays: 7, lastModelCheckAt: base }, base + sevenDays), true);
  assert.equal(AG.Config.isModelCheckDue({ autoCheckModelsEnabled: false, modelCheckIntervalDays: 7, lastModelCheckAt: 0 }, base), false);

  const { merged, added } = AG.Config.diffDiscoveredModels(
    [{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
    [
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { id: "gemini-4-neon", name: "Gemini 4 Neon" },
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(added.length, 1);
  assert.equal(added[0].id, "gemini-4-neon");
  assert.equal(merged.find((m) => m.id === "gemini-4-neon").isNew, true);
});

test("BoundedLRU strictly bounds in-RAM papers and evicts oldest entry", () => {
  const lru = new AG.MemoryManager.BoundedLRU(2);
  lru.set("P1", { data: 1 });
  lru.set("P2", { data: 2 });
  assert.equal(lru.size(), 2);
  // Touch P1 so P2 becomes oldest
  assert.deepEqual(lru.get("P1"), { data: 1 });
  lru.set("P3", { data: 3 });
  assert.equal(lru.size(), 2);
  assert.equal(lru.get("P2"), undefined);
  assert.deepEqual(lru.get("P1"), { data: 1 });
  assert.deepEqual(lru.get("P3"), { data: 3 });
});

test("manifest.json contains all Zotero 7-10 mandatory fields (id, update_url, strict_max_version)", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const z = manifest.applications?.zotero;
  assert.ok(z?.id && /^[a-z0-9-._]*@[a-z0-9-._]+$/i.test(z.id));
  assert.ok(z?.update_url && z.update_url.startsWith("https://"));
  assert.ok(z?.strict_max_version);
});

test("bootstrap.js main/library/item menu has no illegal top-level separator", () => {
  const src = fs.readFileSync(path.join(ROOT, "bootstrap.js"), "utf8");
  const idx = src.indexOf('target: "main/library/item"');
  assert.ok(idx > 0);
  const block = src.slice(idx, src.indexOf("menuType: \"submenu\"", idx));
  assert.ok(!block.includes('menuType: "separator"'), "Top-level separator breaks Zotero GROUPED_TARGETS validation");
});

test("Fluent .ftl sidenav key uses .tooltiptext without bare text so icon button never overflows", () => {
  for (const loc of ["zh-CN", "en-US"]) {
    const ftl = fs.readFileSync(path.join(ROOT, "locale", loc, "zotero-antigravity-v2.ftl"), "utf8");
    assert.match(ftl, /^zotero-antigravity-section-sidenav\s*=\s*\r?\n\s+\.tooltiptext\s*=/m);
    assert.match(ftl, /^zotero-antigravity-section-header\s*=\s*\r?\n\s+\.label\s*=/m);
    assert.match(ftl, /^zotero-antigravity-menu-translate\s*=\s*\r?\n\s+\.label\s*=/m);
  }
});

test("sidebar-ui.js creates XHTML elements via createElementNS and targets Zotero 10 data-pane selector", () => {
  const src = fs.readFileSync(path.join(ROOT, "chrome/content/modules/sidebar-ui.js"), "utf8");
  assert.ok(src.includes('const XHTML_NS = "http://www.w3.org/1999/xhtml"'));
  assert.ok(src.includes("doc.createElementNS(XHTML_NS, tag)"));
  assert.ok(src.includes('item-pane-sidenav .btn[data-pane="${PANE_ID}"]'));
});

test("bootstrap.js loads subscripts with explicit UTF-8 charset and reader buttons avoid 28px toolbar-button clamp", () => {
  const boot = fs.readFileSync(path.join(ROOT, "bootstrap.js"), "utf8");
  assert.ok(boot.includes('loadSubScript(rootURI + relPath, scope, "UTF-8")'));
  const readerHooks = fs.readFileSync(path.join(ROOT, "chrome/content/modules/reader-hooks.js"), "utf8");
  assert.ok(!readerHooks.includes("toolbar-button ag-reader-btn"));
});

test("sidebar-ui tokenizeSidebarProse separates Figure refs, Literature citations, sup/sub, and strips PUA glyphs", () => {
  const agSidebar = loadModules(["chrome/content/modules/sidebar-ui.js"]);
  const tokens = agSidebar.SidebarUI.tokenizeSidebarProse(
    "受体 5-HT<sub>2A</sub> 见 Fig. 1a 与 Extended Data Fig. 2，详见前人研究 [12–15] 及 (Takahashi et al., 2017)，见 Table 1。\uf8f8"
  );
  assert.ok(tokens.some((t) => t.type === "sub" && t.value === "2A"));
  assert.ok(tokens.some((t) => t.type === "figref" && t.value === "Fig. 1a"));
  assert.ok(tokens.some((t) => t.type === "figref" && t.value === "Extended Data Fig. 2"));
  assert.ok(tokens.some((t) => t.type === "citeref" && t.value === "[12–15]"));
  assert.ok(tokens.some((t) => t.type === "citeref" && t.value === "(Takahashi et al., 2017)"));
  assert.ok(!tokens.some((t) => t.type === "figref" && t.value.includes("Table")));
  assert.ok(!tokens.some((t) => t.value.includes("\uf8f8")));

  // Verify inline HTML (<sup>, <i>) and Markdown (**bold**, *italic*, `code`) render cleanly with zero raw markup
  const richTokens = agSidebar.SidebarUI.tokenizeSidebarProse(
    "在 *atfs-1(tm4525)* 中，**391 个依赖 *atfs-1***，使用 `lon(RNAi)` 敲低后 UPR<sup>mt</sup> 与 <i>MFN2</i>（Fig. 1D）"
  );
  assert.ok(richTokens.some((t) => t.type === "em" && t.value === "atfs-1(tm4525)"));
  assert.ok(richTokens.some((t) => t.type === "strong" && t.value.includes("391")));
  assert.ok(richTokens.some((t) => t.type === "code" && t.value === "lon(RNAi)"));
  assert.ok(richTokens.some((t) => t.type === "sup" && t.value === "mt"));
  assert.ok(richTokens.some((t) => t.type === "em" && t.value === "MFN2"));
  assert.ok(!richTokens.some((t) => t.type === "text" && /<sup>|<i>|\*\*|`/i.test(t.value)));

  // Verify raw display/inline LaTeX ($$...$$, \text{}, \longrightarrow, \alpha, _S) renders cleanly without garble
  const latexTokens = agSidebar.SidebarUI.tokenizeSidebarProse(
    "$$\\text{线粒体应激 (寡霉素)} \\longrightarrow \\text{OMA1 切割 DELE1} \\longrightarrow \\text{DELE1}_S \\text{ 激活 HRI} \\longrightarrow \\text{eIF2}\\alpha\\text{ 磷酸化 (p-eIF2}\\alpha\\text{)} \\longrightarrow \\text{ATF4 翻译}$$"
  );
  const joined = latexTokens.map((t) => (t.type === "sub" ? `_${t.value}` : t.value)).join("");
  assert.ok(joined.includes("线粒体应激 (寡霉素) → OMA1 切割 DELE1 → DELE1_S 激活 HRI → eIF2α 磷酸化 (p-eIF2α) → ATF4 翻译"), `Got: ${joined}`);
  assert.ok(latexTokens.some((t) => t.type === "sub" && t.value === "S"));
  assert.ok(!joined.includes("\\text") && !joined.includes("\\longrightarrow") && !joined.includes("$$"));

  // Verify sidebar.css explicitly enables text selection for copying
  const css = fs.readFileSync(path.join(ROOT, "chrome/content/sidebar.css"), "utf8");
  assert.ok(/user-select:\s*text/.test(css));
  assert.ok(/-moz-user-select:\s*text/.test(css));
});

test("MemoryManager and Translator keep Main PDF and Extended Data PDF caches and attachments completely independent", () => {
  assert.equal(AG.MemoryManager.makeCacheKey("ITEM01", "PDF_MAIN"), "ITEM01__PDF_MAIN");
  assert.equal(AG.MemoryManager.makeCacheKey("ITEM01", "PDF_EXT"), "ITEM01__PDF_EXT");

  // Simulate a parent Zotero item containing BOTH Main Paper.pdf and Extended Data.pdf + separate translation HTMLs
  const mockItems = new Map();
  const mainPdf = {
    id: 101,
    key: "PDF_MAIN",
    parentItemID: 100,
    attachmentContentType: "application/pdf",
    isAttachment: () => true,
    getField: () => "Main Paper.pdf",
  };
  const extPdf = {
    id: 102,
    key: "PDF_EXT",
    parentItemID: 100,
    attachmentContentType: "application/pdf",
    isAttachment: () => true,
    getField: () => "Extended Data.pdf",
  };
  const mainTrans = {
    id: 201,
    key: "TR_MAIN",
    parentItemID: 100,
    attachmentContentType: "text/html",
    isAttachment: () => true,
    getField: () => "[Antigravity 译文] Main Paper",
    hasTag: (t) => t === "_antigravity_translation",
    getTags: () => [{ tag: "_antigravity_translation" }, { tag: "_ag_src_PDF_MAIN" }],
  };
  const extTrans = {
    id: 202,
    key: "TR_EXT",
    parentItemID: 100,
    attachmentContentType: "text/html",
    isAttachment: () => true,
    getField: () => "[Antigravity 译文] Extended Data",
    hasTag: (t) => t === "_antigravity_translation",
    getTags: () => [{ tag: "_antigravity_translation" }, { tag: "_ag_src_PDF_EXT" }],
  };
  const parentItem = {
    id: 100,
    key: "ITEM01",
    isAttachment: () => false,
    getAttachments: () => [101, 102, 201, 202],
  };
  for (const it of [parentItem, mainPdf, extPdf, mainTrans, extTrans]) mockItems.set(it.id, it);

  const ctx = vm.createContext({
    globalThis: undefined,
    Zotero: { Items: { get: (id) => mockItems.get(id) } },
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, "chrome/content/modules/translator.js"), "utf8"), ctx);
  const Tr = ctx.ZoteroAntigravity.Translator;

  const pdfs = Tr.listPdfAttachments(parentItem);
  assert.equal(pdfs.length, 2);
  assert.equal(Tr.resolveParentAndPdf(extPdf).pdfAttachment.key, "PDF_EXT");
  assert.equal(Tr.resolveParentAndPdf(parentItem, "PDF_EXT").pdfAttachment.key, "PDF_EXT");
  assert.equal(Tr.findExistingTranslationAttachment(parentItem, "PDF_MAIN").key, "TR_MAIN");
  assert.equal(Tr.findExistingTranslationAttachment(parentItem, "PDF_EXT").key, "TR_EXT");
  assert.equal(Tr.getSourcePdfKeyFromTranslation(extTrans), "PDF_EXT");
});

test("NotesService.addImageNote passes a real Blob (with .type) and note.id to Zotero.Attachments.importEmbeddedImage", async () => {
  let capturedImportArgs = null;
  let savedNoteHtml = "";

  class MockZoteroItem {
    constructor(type) {
      this.type = type;
      this.id = 9001;
      this.key = "NOTE9001";
      this._html = "";
    }
    setNote(html) {
      this._html = html;
      savedNoteHtml = html;
    }
    getNote() {
      return this._html;
    }
    async saveTx() {
      return this.id;
    }
  }

  const ctx = vm.createContext({
    globalThis: undefined,
    Blob,
    Uint8Array,
    PathUtils: { join: (...parts) => parts.join("/") },
    IOUtils: {
      exists: async () => true,
      read: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      remove: async () => {},
    },
    Zotero: {
      Item: MockZoteroItem,
      Items: { get: () => null },
      getMainWindow: () => ({ Blob }),
      Attachments: {
        importEmbeddedImage: async (params) => {
          capturedImportArgs = params;
          assert.ok(params.blob, "blob must be defined");
          assert.equal(params.blob.type, "image/png");
          assert.ok(params.blob.size > 0);
          return { id: 9002, key: "EMB_IMG_KEY" };
        },
      },
    },
  });
  ctx.globalThis = ctx;
  ctx.ZoteroAntigravity = {
    MemoryManager: {
      getBaseCacheDir: () => "/tmp/ag-cache",
      ensureDir: async () => {},
    },
    Bridge: {
      invokeBridge: async () => ({ ok: false }),
    },
    AIClient: {
      guessMimeType: () => "image/png",
    },
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "chrome/content/modules/notes-service.js"), "utf8"), ctx);

  const parentItem = { id: 100, libraryID: 1, getField: () => "Test Paper" };
  const note = await ctx.ZoteroAntigravity.NotesService.addImageNote(parentItem, {
    imagePath: "/tmp/fig1.png",
    title: "Fig. 1",
    caption: "Mitochondrial import schematic",
    page: 2,
  });

  assert.equal(note.id, 9001);
  assert.ok(capturedImportArgs);
  assert.equal(capturedImportArgs.parentItemID, 9001, "Embedded image parentItemID must be the Note ID, not parent paper ID");
  assert.ok(savedNoteHtml.includes('data-attachment-key="EMB_IMG_KEY"'));
});

test("v2.1.0 defaults include global rules sync, collection memory, free-flow option, and 20-turn Q&A memory", () => {
  AG.Config.resetMemoryFallbackStore();
  const s = AG.Config.loadSettings();
  assert.equal(s.syncGlobalAntigravityRules, true);
  assert.equal(s.freeFlowTranslationMode, false);
  assert.equal(s.collectionMemoryEnabled, true);
  assert.equal(s.customGlossary, "");
  assert.equal(s.qaMemoryTurns, 20);
});

test("SidebarUI.buildQAConversationContext enforces default 20-turn window, custom length, 0=stateless, and recency budget", () => {
  const agSidebar = loadModules(["chrome/content/modules/sidebar-ui.js"]);
  const history = Array.from({ length: 25 }, (_, i) => ({
    id: `qa_${i + 1}`,
    question: `问题 ${i + 1}`,
    answer: `回答内容 ${i + 1}`,
    selectedText: i === 24 ? "ATFS-1 nuclear translocation" : "",
    page: i === 24 ? 3 : null,
  }));

  // Default 20 turns -> keeps turns 6..25
  const ctx20 = agSidebar.SidebarUI.buildQAConversationContext(history);
  assert.equal(ctx20.includedTurns, 20);
  assert.equal(ctx20.limit, 20);
  assert.ok(!ctx20.text.includes("问题 5\n"));
  assert.ok(ctx20.text.includes("问题 6"));
  assert.ok(ctx20.text.includes("问题 25"));
  assert.ok(ctx20.text.includes("ATFS-1 nuclear translocation"));

  // Custom 5 turns -> keeps turns 21..25
  const ctx5 = agSidebar.SidebarUI.buildQAConversationContext(history, 5);
  assert.equal(ctx5.includedTurns, 5);
  assert.ok(!ctx5.text.includes("问题 20"));
  assert.ok(ctx5.text.includes("问题 21"));
  assert.ok(ctx5.text.includes("问题 25"));

  // 0 turns -> stateless
  const ctx0 = agSidebar.SidebarUI.buildQAConversationContext(history, 0);
  assert.equal(ctx0.includedTurns, 0);
  assert.equal(ctx0.text, "");

  // Tight char budget retains newest turns
  const ctxSmall = agSidebar.SidebarUI.buildQAConversationContext(history, 20, 180);
  assert.ok(ctxSmall.includedTurns >= 1 && ctxSmall.includedTurns < 20);
  assert.ok(ctxSmall.text.includes("问题 25"));
});

test("Disk-backed Collection Memory persists domain glossary & recent papers across items with zero RAM overhead", async () => {
  const disk = new Map();
  const ctx = vm.createContext({
    globalThis: undefined,
    setTimeout,
    clearTimeout,
    PathUtils: { join: (...parts) => parts.join("/") },
    IOUtils: {
      makeDirectory: async () => {},
      exists: async (p) => disk.has(p),
      readUTF8: async (p) => disk.get(p),
      writeUTF8: async (p, content) => {
        disk.set(p, content);
      },
    },
    Zotero: {
      DataDirectory: { dir: "/mock/zotero" },
      Collections: {
        get: (id) => (id === 10 ? { key: "COL_MITO", name: "线粒体应激" } : null),
      },
    },
  });
  ctx.globalThis = ctx;
  for (const rel of ["chrome/content/modules/config.js", "chrome/content/modules/memory-manager.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
  }
  const MM = ctx.ZoteroAntigravity.MemoryManager;

  await MM.updateCollectionMemory("COL_MITO", {
    collectionName: "线粒体应激",
    paperKey: "PAPER_A",
    paperTitle: "ATFS-1 regulates UPRmt",
    shortSummary: "揭示线粒体导入效率决定 ATFS-1 入核。",
    terms: [
      { zh: "线粒体未折叠蛋白反应", en: "UPRmt" },
      { zh: "导入效率", en: "import efficiency" },
    ],
  });

  // Reading memory for another paper PAPER_B in the same collection gets glossary + PAPER_A background
  const paperB = { key: "PAPER_B", getCollections: () => [10] };
  const merged = await MM.loadMergedCollectionMemoryForItem(paperB);
  assert.deepEqual(Array.from(merged.collectionNames), ["线粒体应激"]);
  assert.ok(merged.glossaryText.includes("线粒体未折叠蛋白反应 (UPRmt)"));
  assert.ok(merged.glossaryText.includes("导入效率 (import efficiency)"));
  assert.ok(merged.recentPapersText.includes("ATFS-1 regulates UPRmt"));

  // Reading memory for PAPER_A excludes itself from recentPapersText
  const paperA = { key: "PAPER_A", getCollections: () => [10] };
  const mergedA = await MM.loadMergedCollectionMemoryForItem(paperA);
  assert.equal(mergedA.recentPapersText, "");
  assert.equal(MM.getStats().hotAlignmentsInRam, 0);
});

test("preferences.xhtml is a valid Zotero XUL fragment (no <?xml?> prolog) and PrefsUI initializes cleanly", () => {
  const xhtml = fs.readFileSync(path.join(ROOT, "chrome/content/preferences.xhtml"), "utf8");
  assert.ok(!xhtml.trimStart().startsWith("<?xml"), "Zotero parseXULToFragment rejects <?xml?> prolog inside fragment");
  assert.ok(xhtml.includes('onload="Zotero.Antigravity.PrefsUI.init(window)"'));
  assert.ok(xhtml.includes('id="ag-qa-memory-turns"'));
  assert.ok(xhtml.includes('id="ag-free-flow-mode"'));
  assert.ok(xhtml.includes('id="ag-ai-first-pure-vision"'));
  assert.ok(xhtml.includes('id="ag-ai-first-pages-per-batch"'));

  AG.Config.resetMemoryFallbackStore();
  const s = AG.Config.loadSettings();
  assert.equal(s.aiFirstPureVisionMode, true);
  assert.equal(s.aiFirstPagesPerBatch, 8);

  const agPrefs = loadModules(["chrome/content/preferences.js"]);
  assert.equal(typeof agPrefs.PrefsUI.init, "function");
});

test("SidebarUI.parseMarkdownTableBlock parses exact GFM table (with bold/italic/code/HR) cleanly", () => {
  const agSidebar = loadModules(["chrome/content/modules/sidebar-ui.js"]);
  const lines = [
    "| 基因 | 染色体定位（人类基因组） | 基因结构 | 所处的局部基因组环境 |",
    "| :--- | :---: | :--- | ---: |",
    "| ***MAB21L2***（不受 HUSH 抑制） | **4 号染色体长臂** `4q31.3` | 单外显子 | 嵌套在宿主基因 *LRBA* 内含子 |",
    "| ***MAB21L1***（受 HUSH 抑制） | **13 号染色体长臂** `13q13.3` | 单外显子 | 嵌套在宿主基因 *NBEA* 内含子 |",
    "---",
  ];
  const tbl = agSidebar.SidebarUI.parseMarkdownTableBlock(lines, 0);
  assert.ok(tbl);
  assert.equal(tbl.headers.length, 4);
  assert.equal(tbl.headers[0], "基因");
  assert.deepEqual(Array.from(tbl.alignments), ["left", "center", "left", "right"]);
  assert.equal(tbl.rows.length, 2);
  assert.ok(tbl.rows[0][0].includes("MAB21L2"));
  assert.ok(tbl.rows[1][1].includes("13q13.3"));
  assert.equal(tbl.nextIdx, 4, "Table parser must stop cleanly before --- horizontal rule");

  // Also verify renderRichMarkdownInto builds real <table> + <hr> DOM nodes with zero raw pipes
  const created = [];
  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      children: [],
      style: {},
      attrs: {},
      textContent: "",
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      appendChild(c) {
        this.children.push(c);
        return c;
      },
    };
    created.push(node);
    return node;
  };
  const mockDoc = {
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  };
  const root = makeNode("div");
  agSidebar.SidebarUI.renderRichMarkdownInto(mockDoc, root, lines.join("\n"));
  assert.ok(created.some((n) => n.tagName === "TABLE" && n.className === "ag-md-table"));
  assert.ok(created.some((n) => n.tagName === "THEAD"));
  assert.ok(created.some((n) => n.tagName === "TBODY"));
  assert.ok(created.some((n) => n.tagName === "HR" && n.className === "ag-md-hr"));
});

test("SidebarUI.filterQAHistory supports case-insensitive multi-keyword AND search across question, answer, quote, and page", () => {
  const agSidebar = loadModules(["chrome/content/modules/sidebar-ui.js"]);
  const history = [
    {
      id: "qa_1",
      question: "MAB21L2 和 MAB21L1 为什么对 HUSH 敏感性不同？",
      answer: "MAB21L2 位于 4q31.3（LRBA 内含子），不受 HUSH 抑制；MAB21L1 位于 13q13.3（NBEA 内含子）。",
      selectedText: "MAB21L2 escapes HUSH-mediated silencing",
      page: 3,
    },
    {
      id: "qa_2",
      question: "OMA1 切割 DELE1 后如何激活 HRI？",
      answer: "DELE1-S 释放到胞质后结合并激活 eIF2α 激酶 HRI，进而诱导 ATF4 和 CHOP。",
      selectedText: "OMA1-dependent cleavage of DELE1 relays mitochondrial stress",
      page: 4,
    },
    {
      id: "qa_3",
      question: "这篇文章的局限性是什么？",
      answer: "主要使用 HAP1 单倍体细胞系，需在原代细胞或体内模型验证。",
      selectedText: "",
      page: null,
    },
  ];

  assert.equal(agSidebar.SidebarUI.filterQAHistory(history, "").length, 3);
  assert.equal(agSidebar.SidebarUI.filterQAHistory(history, "   ").length, 3);

  const r1 = agSidebar.SidebarUI.filterQAHistory(history, "mab21l2 4q31.3");
  assert.equal(r1.length, 1);
  assert.equal(r1[0].id, "qa_1");

  const r2 = agSidebar.SidebarUI.filterQAHistory(history, "p.4 dele1");
  assert.equal(r2.length, 1);
  assert.equal(r2[0].id, "qa_2");

  const r3 = agSidebar.SidebarUI.filterQAHistory(history, "escapes silencing");
  assert.equal(r3.length, 1);
  assert.equal(r3[0].id, "qa_1");

  const r4 = agSidebar.SidebarUI.filterQAHistory(history, "HAP1 原代");
  assert.equal(r4.length, 1);
  assert.equal(r4[0].id, "qa_3");

  const rNone = agSidebar.SidebarUI.filterQAHistory(history, "MAB21L2 DELE1");
  assert.equal(rNone.length, 0);
});

test("sidebar.css prevents Gecko flexbox horizontal overflow (no width:max-content, no title nowrap, enforces min-width:0 & ResizeObserver clamp)", () => {
  const css = fs.readFileSync(path.join(ROOT, "chrome/content/sidebar.css"), "utf8");
  assert.ok(!css.includes("width: max-content"), "width: max-content on .ag-md-table expands Gecko flex sidebar past pane width");
  assert.ok(!/\.ag-paper-title\s*\{[^}]*white-space:\s*nowrap/s.test(css), ".ag-paper-title must wrap instead of nowrap");
  assert.ok(!/\.ag-model-pill\s*\{[^}]*white-space:\s*nowrap/s.test(css), ".ag-model-pill must wrap instead of nowrap");
  assert.ok(/\.ag-root\s*\{[^}]*min-width:\s*0;[^}]*overflow-x:\s*hidden;/s.test(css));
  assert.ok(/\.ag-qa-card\s*\{[^}]*display:\s*block;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*overflow:\s*visible;/s.test(css));
  assert.ok(!/\.ag-qa-card\s*\{[^}]*\boverflow(?:-x|-y)?:\s*hidden;/s.test(css), ".ag-qa-card must use overflow:visible + display:block so cards never collapse vertically");
  assert.ok(/\.ag-chat-list\s*\{[^}]*display:\s*block;[^}]*min-width:\s*0;[^}]*overflow-x:\s*hidden;/s.test(css));

  const agSidebar = loadModules(["chrome/content/modules/sidebar-ui.js"]);
  // Stretched inner XUL boxes (680px) + outer app window (1440px) vs true visible sidebar viewport (340px)
  assert.equal(agSidebar.SidebarUI.computeClampedSidebarWidth([680, 680, 340, 1440, 1920], 18), 322);
  assert.equal(agSidebar.SidebarUI.computeClampedSidebarWidth([0, 40, 500, 1280], 18), 482);
  assert.equal(agSidebar.SidebarUI.computeClampedSidebarWidth([0, 0], 18), 0);
});
