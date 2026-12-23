import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadModules(relPaths) {
  const ctx = vm.createContext({ globalThis: undefined });
  ctx.globalThis = ctx;
  for (const relPath of relPaths) {
    const code = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    vm.runInContext(code, ctx, { filename: relPath });
  }
  return ctx.ZoteroAntigravity;
}

const AG = loadModules([
  "chrome/content/modules/html-renderer.js",
  "chrome/content/modules/translator.js",
]);

test("sanitizeAcademicProseToHtml eliminates raw LaTeX $ garble and Markdown/HTML italics cleanly", () => {
  const raw =
    "受体 5-HT$_{2A}$ 结合亲和力 K$_{i}$ = 12 $\\pm$ 0.5 $\\mu$M，距离 2.8 $\\AA$，作者$^{1,2,\\dagger}$，通过可诱导的 *hsp-16* 与诱导型*atfs-1(tm4525)*启动子表达 <i>MFN2</i>，**391 个依赖 *atfs-1***，N = 3，*P < 0.05";
  const html = AG.HtmlRenderer.sanitizeAcademicProseToHtml(raw);
  assert.ok(!html.includes("$"));
  assert.ok(html.includes("5-HT<sub>2A</sub>"));
  assert.ok(html.includes("K<sub>i</sub>"));
  assert.ok(html.includes("±"));
  assert.ok(html.includes("μM"));
  assert.ok(html.includes("Å"));
  assert.ok(html.includes("<sup>"));
  assert.ok(html.includes("<em>hsp-16</em>"));
  assert.ok(html.includes("<em>atfs-1(tm4525)</em>"));
  assert.ok(html.includes("<em>MFN2</em>"));
  assert.ok(html.includes("<strong>391 个依赖 <em>atfs-1</em></strong>"));
  assert.ok(!html.includes("*hsp-16*"));
  assert.ok(!html.includes("&lt;i&gt;"));
  assert.ok(html.includes("*P &lt; 0.05"), "Statistical *P < 0.05 asterisk must remain intact");
});

test("renderTranslatedHtml links Figure & Extended Data Fig. refs without linking Table refs", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Test Circadian Paper",
    meta: { parentItemKey: "ITEM01", model: "gemini-4-hydrogen" },
    paragraphs: [
      { id: "P0001", page: 1, isHeading: true, en: "Results", zh: "结果" },
      {
        id: "P0002",
        page: 2,
        isHeading: false,
        en: "As shown in Figure 1a, Extended Data Fig. 2, and Table 1.",
        zh: "如 Figure 1a、Extended Data Fig. 2 和 Table 1 所示。",
      },
      {
        id: "P0003",
        page: 2,
        isCaption: true,
        figureLabel: "Figure 1",
        en: "Figure 1. Neural activity traces.",
        zh: "Figure 1. 神经活动轨迹图。",
      },
    ],
    figures: [
      {
        id: "FIG_01",
        label: "Figure 1",
        page: 2,
        afterParagraphId: "P0003",
        dataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
      {
        id: "FIG_02",
        label: "Extended Data Fig. 2",
        page: 8,
        afterParagraphId: null,
        dataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
    ],
    postSummary: "## 核心发现\n本文揭示了关键环路机制。",
  });

  assert.ok(html.includes('href="#fig-fig_01"'));
  assert.ok(html.includes('href="#fig-fig_02"'));
  assert.ok(!html.includes('href="#fig-table'), "Table references must never be turned into figure links");
  assert.ok(html.includes('<details class="ag-orig">'));
  assert.ok(html.includes('id="ag-align-data"'));
  assert.ok(html.includes('id="ag-post-summary"'));
  // Ensure postSummary sits AFTER the article body
  assert.ok(html.indexOf("</article>") < html.indexOf('id="ag-post-summary"'));
});

test("renderTranslatedHtml links plural Figures/Figs., subpanel ranges, S-aliases, and Chinese refs", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Cell Paper Test",
    meta: { parentItemKey: "ITEM02", model: "gemini-4-neon-medium" },
    paragraphs: [
      {
        id: "P0001",
        page: 1,
        en: "See (Figures 3D–3F), (Figures 3D and 3F), (Figs. 1a–c), (Fig.1a, b), (Extended Data Figs. 2a–d), (Figure S1A–S1C), and Table 1.",
        zh: "详见（Figures 3D–3F）、（Figures 3D and 3F）、（Figs. 1a–c）、（Fig.1a, b）、（Extended Data Figs. 2a–d）、（Figure S1A–S1C）、（图 3D–3F）以及 Table 1。",
      },
    ],
    figures: [
      { id: "FIG_01", label: "Figure 1", page: 1, dataUri: "data:image/png;base64,iVBORw0KGgo=" },
      { id: "FIG_03", label: "Figure 3", page: 3, dataUri: "data:image/png;base64,iVBORw0KGgo=" },
      { id: "FIG_ED2", label: "Extended Data Fig. 2", page: 8, dataUri: "data:image/png;base64,iVBORw0KGgo=" },
      { id: "FIG_S1", label: "Supplementary Figure 1", page: 10, dataUri: "data:image/png;base64,iVBORw0KGgo=" },
    ],
  });

  assert.ok(html.includes('href="#fig-fig_03" title="跳转到 Figures 3D–3F">Figures 3D–3F</a>'), "Figures 3D–3F must link cleanly");
  assert.ok(html.includes('href="#fig-fig_03" title="跳转到 Figures 3D and 3F">Figures 3D and 3F</a>'));
  assert.ok(html.includes('href="#fig-fig_01" title="跳转到 Figs. 1a–c">Figs. 1a–c</a>'));
  assert.ok(html.includes('href="#fig-fig_01" title="跳转到 Fig.1a, b">Fig.1a, b</a>'));
  assert.ok(html.includes('href="#fig-fig_ed2" title="跳转到 Extended Data Figs. 2a–d">Extended Data Figs. 2a–d</a>'));
  assert.ok(html.includes('href="#fig-fig_s1" title="跳转到 Figure S1A–S1C">Figure S1A–S1C</a>'));
  assert.ok(html.includes('href="#fig-fig_03" title="跳转到 图 3D–3F">图 3D–3F</a>'));
  assert.ok(!html.includes('href="#fig-table'), "Table references must never be linked");
});

test("Holistic batching keeps normal paper in 1 single pass and parses [Pxxxx] tags accurately", () => {
  const paras = [
    { id: "P0001", page: 1, isHeading: true, text: "Introduction" },
    { id: "P0002", page: 1, isHeading: false, text: "First paragraph text." },
    { id: "P0003", page: 2, isHeading: false, text: "Second paragraph text." },
  ];
  const batches = AG.Translator.buildHolisticBatches(paras, 36000);
  assert.equal(batches.length, 1);

  const mockAiOutput = `
[P0001]
引言

[P0002]
第一段完整逐字译文。

[P0003]
第二段完整逐字译文。
`;
  const parsed = AG.Translator.parseTaggedTranslation(mockAiOutput, paras);
  assert.equal(parsed.get("P0001"), "引言");
  assert.equal(parsed.get("P0002"), "第一段完整逐字译文。");
  assert.equal(parsed.get("P0003"), "第二段完整逐字译文。");
});

test("Default preserveOriginalLayout mirrors page sheets, full-width/two-column bands, and keeps figures in original positions", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Mirrored Layout Nature Paper",
    meta: { parentItemKey: "ITEM02", model: "gemini-4-neon-high" },
    layoutProfile: {
      layoutType: "two-column-mixed",
      layoutLabel: "双栏为主混合排版（双栏 1 页 / 单栏 1 页）",
      pageCount: 2,
      twoColumnPages: 1,
      singleColumnPages: 1,
      pageLayouts: [
        { page: 1, columnCount: 2, layoutType: "two-column" },
        { page: 2, columnCount: 1, layoutType: "single-column" },
      ],
    },
    paragraphs: [
      { id: "P0001", page: 1, column: "full", bandIndex: 0, blockRole: "title", en: "Title", zh: "论文标题" },
      { id: "P0002", page: 1, column: "left", bandIndex: 1, blockRole: "body", en: "Pupil size tracked sleep substates closely (Fig. 1a).", zh: "左栏：瞳孔大小紧密追踪睡眠亚状态（Fig. 1a）。" },
      { id: "P0003", page: 1, column: "right", bandIndex: 1, blockRole: "body", en: "Right column analyzes hippocampal ripples in detail.", zh: "右栏：接下来我们详细分析了海马尖波涟漪。" },
      { id: "P0004", page: 2, column: "full", bandIndex: 0, blockRole: "caption", isCaption: true, figureLabel: "Fig. 1", en: "Fig. 1 | Pupil dynamics during sleep.", zh: "Fig. 1 | 睡眠期间的瞳孔动态。" },
    ],
    figures: [
      {
        id: "FIG_01",
        label: "Fig. 1",
        isMainFigure: true,
        column: "full",
        bandIndex: 0,
        page: 2,
        captionPage: 2,
        captionParagraphId: "P0004",
        afterParagraphId: "P0004",
        dataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
    ],
  });

  // Verify original-layout mirror structure and toggle button
  assert.ok(html.includes('class="ag-mirror-mode"'));
  assert.ok(html.includes('id="ag-layout-toggle"'));
  assert.ok(html.includes("原文排版：双栏为主混合排版（双栏 1 页 / 单栏 1 页）"));
  assert.ok(html.includes('id="page-1"'));
  assert.ok(html.includes('id="page-2"'));
  assert.ok(html.includes('class="ag-band ag-band-2col"'));
  assert.ok(html.includes('<div class="ag-col ag-col-left">'));
  assert.ok(html.includes('<div class="ag-col ag-col-right">'));

  // Verify Fig. 1 stays on its exact original page 2 (NOT relocated into page 1 prose!)
  const idxPage2 = html.indexOf('id="page-2"');
  const idxFigPlate = html.indexOf('id="fig-fig_01"');
  const idxRightCol = html.indexOf("右栏：接下来我们详细分析了海马尖波涟漪");
  assert.ok(idxRightCol > 0 && idxPage2 > idxRightCol && idxFigPlate > idxPage2, "Fig. 1 must remain on its original page 2 in mirrored layout mode");
});

test("Optional preserveOriginalLayout=false enables flow mode with near-prose Main Figure placement", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Near-Prose Figure Placement Test",
    meta: { parentItemKey: "ITEM03", model: "gemini-4-neon-high" },
    preserveOriginalLayout: false,
    paragraphs: [
      { id: "P0001", page: 1, isHeading: true, en: "Results", zh: "结果" },
      { id: "P0002", page: 1, en: "Pupil size tracked sleep substates closely (Fig. 1a).", zh: "瞳孔大小紧密追踪睡眠亚状态（Fig. 1a）。" },
      { id: "P0003", page: 2, en: "Next we analyzed hippocampal ripples in detail.", zh: "接下来我们详细分析了海马尖波涟漪。" },
      { id: "P0004", page: 5, isCaption: true, figureLabel: "Fig. 1", en: "Fig. 1 | Pupil dynamics during sleep.", zh: "Fig. 1 | 睡眠期间的瞳孔动态。" },
    ],
    figures: [
      {
        id: "FIG_01",
        label: "Fig. 1",
        isMainFigure: true,
        page: 5,
        captionParagraphId: "P0004",
        afterParagraphId: "P0004",
        dataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
    ],
  });

  const idxDiscuss = html.indexOf("瞳孔大小紧密追踪睡眠亚状态");
  const idxFigPlate = html.indexOf('id="fig-fig_01"');
  const idxNextPara = html.indexOf("接下来我们详细分析了海马尖波涟漪");
  assert.ok(idxDiscuss > 0 && idxFigPlate > idxDiscuss && idxFigPlate < idxNextPara, "In flow mode, Main Fig. 1 appears immediately after P0002 and before P0003");
  const articleBody = html.slice(html.indexOf('<article id="ag-body">'), html.indexOf("</article>"));
  const capMatches = articleBody.match(/睡眠期间的瞳孔动态/g) || [];
  assert.equal(capMatches.length, 1);
});

test("Mirrors 3-column Science magazine layout with col-1-2 spanning title/figures and parallel col-3 prose", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "ATFS-1 Three-Column Science Paper",
    meta: { parentItemKey: "ITEM04", model: "gemini-4-neon-high" },
    layoutProfile: {
      layoutType: "three-column-mixed",
      layoutLabel: "三栏为主混合排版（三栏 2 页 / 单栏 1 页）",
      pageCount: 2,
      threeColumnPages: 2,
      twoColumnPages: 0,
      singleColumnPages: 0,
      pageLayouts: [
        { page: 1, columnCount: 3, layoutType: "three-column-mixed" },
        { page: 2, columnCount: 3, layoutType: "three-column" },
      ],
    },
    paragraphs: [
      { id: "P0001", page: 1, column: "col-1-2", bandIndex: 0, subBandIndex: 0, blockRole: "title", en: "Title", zh: "线粒体导入效率调控 UPRmt" },
      { id: "P0002", page: 1, column: "col-1", bandIndex: 0, subBandIndex: 1, blockRole: "body", en: "Col 1 prose.", zh: "第一栏正文。" },
      { id: "P0003", page: 1, column: "col-2", bandIndex: 0, subBandIndex: 1, blockRole: "body", en: "Col 2 prose.", zh: "第二栏正文。" },
      { id: "P0004", page: 1, column: "col-1-2", bandIndex: 0, subBandIndex: 2, blockRole: "caption", isCaption: true, figureLabel: "Fig. 3", en: "Fig. 3. Caption.", zh: "Fig. 3. 跨1+2栏图注。" },
      { id: "P0005", page: 1, column: "col-3", bandIndex: 0, subBandIndex: 0, blockRole: "body", en: "Col 3 prose.", zh: "第三栏并行正文。" },
    ],
    figures: [
      {
        id: "FIG_03",
        label: "Fig. 3",
        isMainFigure: true,
        column: "col-1-2",
        bandIndex: 0,
        subBandIndex: 2,
        page: 1,
        captionPage: 1,
        captionParagraphId: "P0004",
        afterParagraphId: "P0004",
        dataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
    ],
  });

  assert.ok(html.includes("原文排版：三栏为主混合排版（三栏 2 页 / 单栏 1 页）"));
  assert.ok(html.includes("ag-page-3col"));
  assert.ok(html.includes("三栏原版"));
  assert.ok(html.includes('class="ag-band ag-band-3col-12"'));
  assert.ok(html.includes('<div class="ag-sub-2col">'));
  assert.ok(html.includes('<div class="ag-col ag-col-3">'));
  assert.ok(html.includes('id="fig-fig_03"'));
});

test("buildBatchPrompt enforces syntactic rigor, syncs global rules/glossary/collection memory, and supports tagless free-flow mode", () => {
  const batch = [
    { id: "P0001", page: 1, column: "left", isHeading: false, isCaption: false, text: "Rather than import into mitochondria in stressed worms, ATFS-1 accumulated in the nucleus." },
    { id: "P0002", page: 1, column: "full", isHeading: false, isCaption: true, figureLabel: "Fig. 1", text: "Fig. 1. Nuclear localization of ATFS-1." },
  ];

  const tagged = AG.Translator.buildBatchPrompt({
    batch,
    batchIndex: 0,
    totalBatches: 1,
    title: "ATFS-1 Paper",
    outline: "Results",
    layoutLabel: "三栏排版",
    presetPrompt: "逐字翻译",
    globalRulesText: "Rule X: Always verify nested comparisons.",
    customGlossary: "import efficiency => 导入效率",
    collectionMemory: {
      collectionNames: ["线粒体应激"],
      glossaryText: "线粒体未折叠蛋白反应 (UPRmt)",
      recentPapersText: "- 《Paper 1》：核心结论",
    },
    freeFlowMode: false,
  });

  assert.ok(tagged.systemPrompt.includes("嵌套比较结构"));
  assert.ok(tagged.systemPrompt.includes("rather than A in X, we observed B"));
  assert.ok(tagged.systemPrompt.includes("Rule X: Always verify nested comparisons."));
  assert.ok(tagged.prompt.includes("import efficiency => 导入效率"));
  assert.ok(tagged.prompt.includes("线粒体未折叠蛋白反应 (UPRmt)"));
  assert.ok(tagged.prompt.includes("[P0001"));

  const freeFlow = AG.Translator.buildBatchPrompt({
    batch,
    batchIndex: 0,
    totalBatches: 1,
    title: "ATFS-1 Paper",
    outline: "Results",
    presetPrompt: "逐字翻译",
    freeFlowMode: true,
  });
  assert.ok(freeFlow.systemPrompt.includes("自由长文直译"));
  assert.ok(!freeFlow.prompt.includes("[P0001"));
  assert.ok(!freeFlow.prompt.includes("[P0002"));
});

test("alignFreeFlowTranslation aligns tagless Word-like output via Figure-caption anchors without dropping text", () => {
  const expected = [
    { id: "P0001", isCaption: false, text: "Short intro paragraph one." },
    { id: "P0002", isCaption: false, text: "Longer results paragraph two explaining mitochondrial import efficiency and nuclear translocation in detail." },
    { id: "P0003", isCaption: true, figureLabel: "Fig. 1", text: "Fig. 1. Mitochondrial import assay." },
    { id: "P0004", isCaption: false, text: "Discussion paragraph after Figure 1." },
  ];

  // Case 1: exact 1:1 natural paragraph match
  const exactRaw = [
    "简短引言第一段。",
    "更长的结果第二段，详细阐述线粒体导入效率与入核机制。",
    "Fig. 1. 线粒体导入实验。",
    "图1之后的讨论段落。",
  ].join("\n\n");
  const exactMap = AG.Translator.alignFreeFlowTranslation(exactRaw, expected);
  assert.equal(exactMap.size, 4);
  assert.equal(exactMap.get("P0003"), "Fig. 1. 线粒体导入实验。");

  // Case 2: model split P0002 into 2 paragraphs -> Fig. 1 anchor locks P0003 and preserves all translated text
  const splitRaw = [
    "简短引言第一段。",
    "结果第二段前半部分。",
    "结果第二段后半部分（紧跟阐述入核机制）。",
    "Fig. 1. 线粒体导入实验。",
    "图1之后的讨论段落。",
  ].join("\n\n");
  const splitMap = AG.Translator.alignFreeFlowTranslation(splitRaw, expected);
  assert.equal(splitMap.size, 4);
  assert.equal(splitMap.get("P0001"), "简短引言第一段。");
  assert.ok(splitMap.get("P0002").includes("结果第二段前半部分") && splitMap.get("P0002").includes("结果第二段后半部分"));
  assert.equal(splitMap.get("P0003"), "Fig. 1. 线粒体导入实验。");
  assert.equal(splitMap.get("P0004"), "图1之后的讨论段落。");
});

test("extractStructuredTerms extracts bilingual glossary terms while ignoring Figure/Table citations", () => {
  const terms = AG.Translator.extractStructuredTerms([
    {
      zh: "线粒体未折叠蛋白反应（UPRmt）受导入效率（import efficiency）调控，见图示（Fig. 1）与补充表（Table 1）。",
    },
  ]);
  assert.ok(terms.some((t) => t.zh === "线粒体未折叠蛋白反应" && t.en === "UPRmt"));
  assert.ok(terms.some((t) => t.zh === "导入效率" && t.en === "import efficiency"));
  assert.ok(!terms.some((t) => /^fig|table/i.test(t.en)));
});

test("buildOriginalLayoutBody NEVER drops paragraphs when col-1-2 and col-2-3 coexist in the same band", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Guo 2020 Regression Test",
    meta: { parentItemKey: "ITEM05", model: "gemini-4-neon-high" },
    layoutProfile: {
      layoutType: "two-column-mixed",
      layoutLabel: "双栏为主混合排版",
      pageCount: 1,
      pageLayouts: [{ page: 2, columnCount: 3, layoutType: "three-column-mixed" }],
    },
    paragraphs: [
      { id: "P0011", page: 2, column: "col-1-2", bandIndex: 0, en: "Left-span para 11", zh: "左跨栏第11段译文。" },
      { id: "P0012", page: 2, column: "col-2-3", bandIndex: 0, en: "Right-span para 12", zh: "右跨栏第12段译文。" },
      { id: "P0013", page: 2, column: "col-1-2", bandIndex: 0, en: "Left-span para 13", zh: "左跨栏第13段译文。" },
      { id: "P0014", page: 2, column: "col-2-3", bandIndex: 0, en: "Right-span para 14", zh: "右跨栏第14段译文。" },
    ],
    figures: [],
  });

  const articleBody = html.slice(html.indexOf('<article id="ag-body">'), html.indexOf("</article>"));
  for (const pid of ["P0011", "P0012", "P0013", "P0014"]) {
    assert.ok(articleBody.includes(`data-pid="${pid}"`), `${pid} must NEVER be silently dropped from rendered HTML!`);
  }
});

test("v3.0 buildAIFirstPageBatches keeps <=10 pages in 1 single pass and folds tiny trailing pages cleanly", () => {
  const makeImgs = (n) => Array.from({ length: n }, (_, i) => ({ page: i + 1, path: `/tmp/p${i + 1}.webp` }));

  const b6 = AG.Translator.buildAIFirstPageBatches(makeImgs(6), 8);
  assert.equal(b6.length, 1);
  assert.equal(b6[0].length, 6);

  const b10 = AG.Translator.buildAIFirstPageBatches(makeImgs(10), 8);
  assert.equal(b10.length, 1);
  assert.equal(b10[0].length, 10);

  const b24 = AG.Translator.buildAIFirstPageBatches(makeImgs(24), 8);
  assert.equal(b24.length, 3);
  assert.deepEqual(
    Array.from(b24, (x) => x.length),
    [8, 8, 8]
  );

  // 17 pages with batch size 8 -> folds 1-page tail into [8, 9]
  const b17 = AG.Translator.buildAIFirstPageBatches(makeImgs(17), 8);
  assert.equal(b17.length, 2);
  assert.deepEqual(
    Array.from(b17, (x) => x.length),
    [8, 9]
  );
});

test("v3.0 buildAIFirstPrompt uses pure Word-style visual instructions with zero [Pxxxx] tags", () => {
  const req = AG.Translator.buildAIFirstPrompt({
    pageNums: [1, 2, 3, 4, 5],
    totalPages: 5,
    batchIndex: 0,
    totalBatches: 1,
    title: "OMA1–DELE1–HRI pathway",
    presetPrompt: "逐字翻译",
    globalRulesText: "Rule 1: Strict syntactic fidelity.",
    customGlossary: "DELE1 => DELE1",
    collectionMemory: {
      collectionNames: ["线粒体应激"],
      glossaryText: "整合应激反应 (ISR)",
      recentPapersText: "- 《ATFS-1》：导入效率调控",
    },
  });
  assert.ok(!req.prompt.includes("[P0001"));
  assert.ok(req.systemPrompt.includes("[[PAGE N]]"));
  assert.ok(req.systemPrompt.includes("纯视觉自主过滤"));
  assert.ok(req.systemPrompt.includes("Rule 1: Strict syntactic fidelity."));
  assert.ok(req.prompt.includes("DELE1 => DELE1"));
  assert.ok(req.prompt.includes("整合应激反应 (ISR)"));
});

test("v3.0 parseAndPostAlignAIFirstOutput maps Word-style Markdown to original 2-col layout, binds figures, and aligns EN<->ZH losslessly", () => {
  const aiMarkdown = `
[[PAGE 1]]
# 线粒体应激通过 OMA1–DELE1–HRI 通路传递至胞质

线粒体功能障碍激活综合应激反应（ISR），其中 HRI 激酶发挥核心作用。

随后我们进行了全基因组 CRISPRi 筛选，鉴定出关键因子 DELE1。

[[PAGE 2]]
## OMA1 依赖性的 DELE1 剪切

Fig. 1 | OMA1 在线粒体应激下剪切 DELE1 并激活 HRI。a，免疫印迹显示 DELE1<sub>S</sub> 在胞质中蓄积。

通过免疫印迹对 DELE1-mClover 进行表征时，我们发现了长短两种形式 DELE1<sub>L</sub> 和 DELE1<sub>S</sub>。

敲低线粒体蛋白酶 OMA1 阻断了 DELE1 剪切以及下游 ATF4 的诱导（Fig. 1）。
`;

  const layoutProfile = {
    layoutType: "two-column",
    layoutLabel: "双栏排版",
    pageCount: 2,
    twoColumnPages: 2,
    singleColumnPages: 0,
    threeColumnPages: 0,
    pageLayouts: [
      { page: 1, columnCount: 2, layoutMode: "two-column" },
      { page: 2, columnCount: 2, layoutMode: "two-column" },
    ],
  };

  const rawPageBlocks = {
    "1": [
      { text: "Mitochondrial stress is relayed to the cytosol by an OMA1–DELE1–HRI pathway" },
      { text: "Mitochondrial dysfunction activates the integrated stress response (ISR) via the eIF2a kinase HRI." },
      { text: "We conducted a genome-wide CRISPRi screen and identified DELE1 as an essential mediator." },
    ],
    "2": [
      { text: "OMA1-dependent cleavage of DELE1" },
      { text: "Fig. 1 | OMA1 cleaves DELE1 upon mitochondrial stress and activates HRI. a, Immunoblot of DELE1S." },
      { text: "Characterization of DELE1-mClover by immunoblotting revealed DELE1L and DELE1S forms." },
      { text: "Knockdown of the mitochondrial protease OMA1 blocked DELE1 cleavage and ATF4 induction (Fig. 1)." },
    ],
  };

  const figures = [
    {
      id: "FIG_01",
      label: "Fig. 1",
      isMainFigure: true,
      page: 2,
      captionPage: 2,
      dataUri: "data:image/png;base64,iVBORw0KGgo=",
    },
  ];

  const post = AG.Translator.parseAndPostAlignAIFirstOutput(aiMarkdown, {
    pageNums: [1, 2],
    layoutProfile,
    rawPageBlocks,
    figures,
  });

  assert.equal(post.paragraphs.length, 7);
  assert.equal(post.paragraphs[0].blockRole, "title");
  assert.equal(post.paragraphs[0].column, "full");
  assert.equal(post.paragraphs[3].isHeading, true);
  assert.equal(post.paragraphs[3].page, 2);

  const figCap = post.paragraphs.find((p) => p.isCaption);
  assert.ok(figCap && figCap.figureLabel === "Fig. 1");
  assert.ok(figCap.en.includes("OMA1 cleaves DELE1"), "Cross-lingual post-aligner must match Fig. 1 EN caption");
  assert.equal(post.figures.length, 1);
  assert.equal(post.figures[0].captionParagraphId, figCap.id);

  // Verify 2-col distribution on page 2 has BOTH left and right paragraphs and 100% render in HTML
  const p2Cols = new Set(post.paragraphs.filter((p) => p.page === 2).map((p) => p.column));
  assert.ok(p2Cols.has("left") && p2Cols.has("right"));

  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "OMA1–DELE1–HRI",
    meta: { parentItemKey: "ITEM_V3", model: "gemini-4-neon-high" },
    layoutProfile,
    preserveOriginalLayout: true,
    paragraphs: post.paragraphs,
    figures: post.figures,
  });
  const articleBody = html.slice(html.indexOf('<article id="ag-body">'), html.indexOf("</article>"));
  for (const p of post.paragraphs) {
    assert.ok(articleBody.includes(`data-pid="${p.id}"`), `v3.0 rendered HTML must include ${p.id}`);
  }
  assert.ok(articleBody.includes('id="fig-fig_01"'));
  // Verify pure-CSS zero-JS click-to-zoom lightbox (works inside Zotero's script-restricted HTML Snapshot Reader!)
  assert.ok(html.includes('.ag-zoom-toggle:checked + .ag-zoom-wrap'), "Pure-CSS lightbox selector must exist");
  assert.ok(articleBody.includes('class="ag-zoom-toggle"'), "Figure plate must include checkbox zoom toggle");
  assert.ok(articleBody.includes('class="ag-zoom-wrap"'), "Figure plate must wrap img inside label for zero-JS click zoom");
});

test("rebindFiguresAndLayout places side-by-side Fig. 1 (left) & Fig. 2 (right) in band 0 and full-width Fig. 3 in band 0 above 2-col body", () => {
  const layoutProfile = {
    layoutType: "two-column",
    layoutLabel: "双栏排版",
    pageCount: 3,
    pageLayouts: [
      { page: 2, columnCount: 2 },
      { page: 3, columnCount: 2 },
    ],
  };
  const paras = [
    { id: "P0011", page: 2, isCaption: true, figureLabel: "Fig. 1", zh: "Fig. 1 | 图一图注很长很长……" },
    { id: "P0012", page: 2, isCaption: true, figureLabel: "Fig. 2", zh: "Fig. 2 | 图二图注也很长……" },
    { id: "P0013", page: 2, isCaption: false, zh: "正文第一段内容，讨论 HRI 激酶。" },
    { id: "P0014", page: 2, isCaption: false, zh: "正文第二段内容，讨论 DELE1 筛选。" },
    { id: "P0015", page: 2, isCaption: false, zh: "正文第三段内容，讨论 AAVS1 整合。" },
    { id: "P0016", page: 3, isCaption: true, figureLabel: "Fig. 3", zh: "Fig. 3 | 通栏宽图图注。" },
    { id: "P0017", page: 3, isCaption: false, zh: "第3页正文左栏。" },
    { id: "P0018", page: 3, isCaption: false, zh: "第3页正文右栏。" },
  ];
  const figs = [
    { id: "FIG_01", label: "Fig. 1", page: 2, column: "left", dataUri: "data:image/png;base64,iVBORw0KGgo=" },
    { id: "FIG_02", label: "Fig. 2", page: 2, column: "right", dataUri: "data:image/png;base64,iVBORw0KGgo=" },
    { id: "FIG_03", label: "Fig. 3", page: 3, column: "full", dataUri: "data:image/png;base64,iVBORw0KGgo=" },
  ];

  const res = AG.Translator.rebindFiguresAndLayout(paras, figs, layoutProfile, 1);
  const p11 = res.paragraphs.find((p) => p.id === "P0011");
  const p12 = res.paragraphs.find((p) => p.id === "P0012");
  const p13 = res.paragraphs.find((p) => p.id === "P0013");
  const p15 = res.paragraphs.find((p) => p.id === "P0015");
  const p16 = res.paragraphs.find((p) => p.id === "P0016");
  const p17 = res.paragraphs.find((p) => p.id === "P0017");

  // Page 2: Fig. 1 (left) and Fig. 2 (right) side-by-side in band 0; body prose in band 1 below!
  assert.equal(p11.column, "left");
  assert.equal(p11.bandIndex, 0);
  assert.equal(p12.column, "right");
  assert.equal(p12.bandIndex, 0);
  assert.equal(p13.bandIndex, 1);
  assert.equal(p15.bandIndex, 1);

  // Page 3: full-width Fig. 3 in band 0 (full); body prose in band 1 below!
  assert.equal(p16.column, "full");
  assert.equal(p16.bandIndex, 0);
  assert.equal(p17.bandIndex, 1);
  assert.equal(res.figures.find((f) => f.label === "Fig. 2").column, "right");
});
