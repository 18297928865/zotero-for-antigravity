import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadIntegrity() {
  const ctx = vm.createContext({ globalThis: undefined });
  ctx.globalThis = ctx;
  const code = fs.readFileSync(path.join(ROOT, "chrome/content/modules/integrity-checker.js"), "utf8");
  vm.runInContext(code, ctx, { filename: "integrity-checker.js" });
  return ctx.ZoteroAntigravity.IntegrityChecker;
}

const IC = loadIntegrity();

test("Detects exact DELE1 truncated start ('hydrazone)...' / '腙）并未引起...') and truncated end ('...以及经典的。')", () => {
  const brokenPara = {
    id: "P0005",
    page: 1,
    isHeading: false,
    isCaption: false,
    en: "hydrazone) did not trigger profound changes in HSPD1, as well as the canonical",
    zh: "腙）并未引起热休克蛋白 HSPD1 丰度的显著变化，以及经典的。",
  };

  const res = IC.checkSingleParagraph(brokenPara);
  assert.equal(res.ok, false);
  const codes = res.issues.map((x) => x.code);
  assert.ok(codes.includes("en_truncated_start"));
  assert.ok(codes.includes("en_truncated_end"));
  assert.ok(codes.includes("zh_truncated_start"));
  assert.ok(codes.includes("zh_truncated_end"));
});

test("Detects and automatically merges complete sentences split across two paragraphs (including across floating caption)", () => {
  const paras = [
    {
      id: "P0001",
      page: 1,
      isHeading: true,
      isCaption: false,
      en: "Genome-wide perturbation screens",
      zh: "全基因组扰动筛选",
    },
    {
      id: "P0002",
      page: 1,
      isHeading: false,
      isCaption: false,
      en: "Whereas treating HAP1 cells with CCCP (carbonyl cyanide m-chlorophenyl",
      zh: "尽管用 CCCP（羰基氰化物间氯苯",
    },
    {
      id: "P0003",
      page: 2,
      isHeading: false,
      isCaption: true,
      figureLabel: "Fig. 1",
      en: "Fig. 1 | Genetic screens identify DELE1.",
      zh: "Fig. 1 | 遗传学筛选鉴定出 DELE1。",
    },
    {
      id: "P0004",
      page: 2,
      isHeading: false,
      isCaption: false,
      en: "hydrazone) did not change HSPD1, it strongly induced CHOP.",
      zh: "腙）并未改变 HSPD1，但它强烈诱导了 CHOP。",
    },
  ];

  const audit = IC.auditTranslatedParagraphs(paras);
  assert.equal(audit.ok, false);
  assert.equal(audit.splitPairCount, 1);
  assert.equal(audit.splitPairs[0].firstId, "P0002");
  assert.equal(audit.splitPairs[0].secondId, "P0004");

  const { paragraphs: merged, mergedIds } = IC.mergeSplitPairs(paras, audit.splitPairs);
  assert.equal(merged.length, 3);
  assert.deepEqual(Array.from(mergedIds), ["P0002"]);
  assert.equal(
    merged[1].en,
    "Whereas treating HAP1 cells with CCCP (carbonyl cyanide m-chlorophenyl hydrazone) did not change HSPD1, it strongly induced CHOP."
  );
  // Floating caption remains intact!
  assert.equal(merged[2].isCaption, true);
});

test("Passes clean, complete translated paragraphs with 0 issues", () => {
  const clean = [
    {
      id: "P0001",
      page: 1,
      isHeading: true,
      isCaption: false,
      en: "Results",
      zh: "结果",
    },
    {
      id: "P0002",
      page: 1,
      isHeading: false,
      isCaption: false,
      en: "Whereas treating HAP1 cells with CCCP (carbonyl cyanide m-chlorophenyl hydrazone) did not trigger profound changes in HSPD1, all stressors strongly induced CHOP (Extended Data Fig. 1a).",
      zh: "尽管用 CCCP（羰基氰化物间氯苯腙）处理 HAP1 细胞并未引起 HSPD1 丰度的显著变化，但所有应激原均强烈诱导了 CHOP（Extended Data Fig. 1a）。",
    },
  ];
  const audit = IC.auditTranslatedParagraphs(clean);
  assert.equal(audit.ok, true);
  assert.equal(audit.issueParagraphCount, 0);
  assert.equal(audit.splitPairCount, 0);
});

test("Detects mid-paragraph spurious ellipsis ('表明当 ATFS-1 能够…… 为了研究') and fused broken words ('canTo')", () => {
  const brokenMid = {
    id: "P0013",
    page: 4,
    isHeading: false,
    isCaption: false,
    en: "Mutating the NLS prevented expression, indicating that when ATFS-1 canTo examine the physiological role of ATFS-1 during stress, we raised wild-type worms.",
    zh: "突变 NLS 阻止了表达，表明当 ATFS-1 能够…… 为了研究 ATFS-1 在应激期间的生理作用，我们培养了野生型线虫。",
  };
  const res = IC.checkSingleParagraph(brokenMid);
  assert.equal(res.ok, false);
  const codes = res.issues.map((x) => x.code);
  assert.ok(codes.includes("zh_spurious_ellipsis"));
  assert.ok(codes.includes("en_mid_fused_word"));

  // Legitimate biomedical camelCase like mRNA/cDNA/siRNA/mNeon must NOT trigger false positives
  const legitBio = {
    id: "P0014",
    page: 4,
    isHeading: false,
    isCaption: false,
    en: "We quantified mRNA and cDNA levels using qPCR in cells expressing mNeon and eGFP fusion constructs.",
    zh: "我们利用 qPCR 定量检测了表达 mNeon 与 eGFP 融合构建体细胞中的 mRNA 与 cDNA 水平。",
  };
  assert.equal(IC.checkSingleParagraph(legitBio).ok, true);
});
