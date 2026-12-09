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

test("sanitizeAcademicProseToHtml eliminates raw LaTeX $ garble cleanly", () => {
  const raw = "受体 5-HT$_{2A}$ 结合亲和力 K$_{i}$ = 12 $\\pm$ 0.5 $\\mu$M，距离 2.8 $\\AA$，作者$^{1,2,\\dagger}$";
  const html = AG.HtmlRenderer.sanitizeAcademicProseToHtml(raw);
  assert.ok(!html.includes("$"));
  assert.ok(html.includes("5-HT<sub>2A</sub>"));
  assert.ok(html.includes("K<sub>i</sub>"));
  assert.ok(html.includes("±"));
  assert.ok(html.includes("μM"));
  assert.ok(html.includes("Å"));
  assert.ok(html.includes("<sup>"));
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

test("Main Figure is placed right next to the first discussing prose paragraph rather than dumped at the end", () => {
  const html = AG.HtmlRenderer.renderTranslatedHtml({
    title: "Near-Prose Figure Placement Test",
    meta: { parentItemKey: "ITEM02", model: "gemini-4-neon-high" },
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
  assert.ok(idxDiscuss > 0 && idxFigPlate > idxDiscuss && idxFigPlate < idxNextPara, "Main Fig. 1 must appear immediately after P0002 and before P0003");
  // Caption must be bundled with Fig. 1 and NOT duplicated inside visible article body
  const articleBody = html.slice(html.indexOf('<article id="ag-body">'), html.indexOf("</article>"));
  const capMatches = articleBody.match(/睡眠期间的瞳孔动态/g) || [];
  assert.equal(capMatches.length, 1);
});
