import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadModule(relPath, sandbox = {}) {
  const ctx = vm.createContext(Object.assign({ globalThis: undefined }, sandbox));
  ctx.globalThis = ctx;
  const code = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  vm.runInContext(code, ctx, { filename: relPath });
  return ctx.ZoteroAntigravity;
}

const AG = loadModule("chrome/content/modules/alignment.js");

const SAMPLE_ALIGNMENT = {
  parentItemKey: "PAPER001",
  paragraphs: [
    {
      id: "P0001",
      page: 1,
      section: "Abstract",
      en: "Circadian rhythms in mammals are orchestrated by the suprachiasmatic nucleus (SCN). Here we show that CCK-expressing neurons regulate phase resetting.",
      zh: "哺乳动物的昼夜节律（circadian rhythms）由视交叉上核（suprachiasmatic nucleus, SCN）统筹调控。在此我们证明，表达胆囊收缩素（CCK）的神经元调控相位重设（phase resetting）。",
    },
    {
      id: "P0002",
      page: 2,
      section: "Results",
      en: "Optogenetic stimulation of SCN CCK neurons induced rapid phase delays in locomotor activity, as shown in Figure 2a.",
      zh: "如 Figure 2a 所示，对 SCN CCK 神经元进行光遗传学刺激（optogenetic stimulation）诱导了运动活动的快速相位延迟。",
    },
    {
      id: "P0003",
      page: 4,
      section: "Discussion",
      en: "Rather than broad inhibition across the dorsal shell, we observed selective activation of VIP-positive downstream targets.",
      zh: "在背侧壳区中，我们观察到的并非广泛抑制，而是对 VIP 阳性下游靶标的选择性激活。",
    },
  ],
};

test("EN -> ZH local lookup matches exact English selection without AI", () => {
  const hit = AG.Alignment.lookupTranslationForEnglish(
    SAMPLE_ALIGNMENT,
    "Optogenetic stimulation of SCN CCK neurons induced rapid phase delays",
    2
  );
  assert.ok(hit);
  assert.equal(hit.direction, "en->zh");
  assert.deepEqual(Array.from(hit.paragraphIds), ["P0002"]);
  assert.equal(hit.page, 2);
  assert.ok(hit.fullTranslation.includes("光遗传学刺激"));
  assert.ok(hit.confidence >= 0.9);
});

test("ZH -> EN local reverse lookup matches Chinese selection when only translation is open", () => {
  const hit = AG.Alignment.lookupEnglishForChinese(
    SAMPLE_ALIGNMENT,
    "在背侧壳区中，我们观察到的并非广泛抑制，而是对 VIP 阳性下游靶标的选择性激活"
  );
  assert.ok(hit);
  assert.equal(hit.direction, "zh->en");
  assert.deepEqual(Array.from(hit.paragraphIds), ["P0003"]);
  assert.ok(hit.fullOriginal.includes("Rather than broad inhibition"));
});

test("lookupAuto automatically routes English vs Chinese selections", () => {
  const hitEn = AG.Alignment.lookupAuto(SAMPLE_ALIGNMENT, "suprachiasmatic nucleus (SCN)", 1);
  assert.equal(hitEn.direction, "en->zh");
  assert.equal(hitEn.paragraphIds[0], "P0001");

  const hitZh = AG.Alignment.lookupAuto(SAMPLE_ALIGNMENT, "视交叉上核");
  assert.equal(hitZh.direction, "zh->en");
  assert.equal(hitZh.paragraphIds[0], "P0001");
});

test("lookup returns null cleanly for unrelated text", () => {
  const hit = AG.Alignment.lookupAuto(SAMPLE_ALIGNMENT, "quantum chromodynamics lattice gauge theory");
  assert.equal(hit, null);
});

test("sentence alignment handles author initials, semicolons, and merged byline accurately", () => {
  const guoAlignment = {
    parentItemKey: "4LBBXZFV",
    paragraphs: [
      {
        id: "P0002",
        page: 1,
        section: "Abstract",
        en: "Xiaoyan Guo1,2, Giovanni Aviles1,2, Yi Liu3, Ruilin Tian1,2,4, Bret A. Unger2,5, Yu-Hsiu T. Lin6, Arun P. Wiita6, Ke Xu2,5, M. Almira Correia3,7,8,9 & Martin Kampmann1,2,10 ✉ In mammalian cells, mitochondrial dysfunction triggers the integrated stress response, in which the phosphorylation of eukaryotic translation initiation factor 2α (eIF2α) results in the induction of the transcription factor ATF41–3. However, how mitochondrial stress is relayed to ATF4 is unknown. Here we show that HRI is the eIF2α kinase that is necessary and sufficient for this relay. In a genome-wide CRISPR interference screen, we identified factors upstream of HRI: OMA1, a mitochondrial stress-activated protease; and DELE1, a little-characterized protein that we found was associated with the inner mitochondrial membrane. Mitochondrial stress stimulates OMA1-dependent cleavage of DELE1 and leads to the accumulation of DELE1 in the cytosol, where it interacts with HRI and activates the eIF2α kinase activity of HRI. In addition, DELE1 is required for ATF4 translation downstream of eIF2α phosphorylation. Blockade of the OMA1–DELE1–HRI pathway triggers an alternative response in which specific molecular chaperones are induced. The OMA1–DELE1–HRI pathway therefore represents a potential therapeutic target that could enable finetuning of the integrated stress response for beneficial outcomes in diseases that involve mitochondrial dysfunction.",
        zh: "Xiaoyan Guo<sup>1,2</sup>, Giovanni Aviles<sup>1,2</sup>, Yi Liu<sup>3</sup>, Ruilin Tian<sup>1,2,4</sup>, Bret A. Unger<sup>2,5</sup>, Yu-Hsiu T. Lin<sup>6</sup>, Arun P. Wiita<sup>6</sup>, Ke Xu<sup>2,5</sup>, M. Almira Correia<sup>3,7,8,9</sup> & Martin Kampmann<sup>1,2,10</sup> ✉ 在哺乳动物细胞中，线粒体功能障碍会触发整合应激反应（integrated stress response，ISR），在此过程中，真核翻译起始因子 2α（eIF2α）的磷酸化会诱导转录因子 ATF4 的表达<sup>1–3</sup>。然而，线粒体应激信号究竟如何传递至 ATF4 仍不清楚。本研究表明，HRI 是该信号传递过程中充分且必要的 eIF2α 激酶。通过全基因组 CRISPR 干扰（CRISPRi）筛选，我们鉴定出位于 HRI 上游的调控因子：受线粒体应激激活的蛋白酶 OMA1，以及一个此前鲜有表征、且我们发现与线粒体内膜相关的蛋白 DELE1。线粒体应激可刺激 OMA1 依赖性的 DELE1 剪切，并促使 DELE1 在胞质（cytosol）中积累；随后，DELE1 在胞质中与 HRI 相互作用，激活 HRI 的 eIF2α 激酶活性。此外，在 eIF2α 磷酸化下游，ATF4 的翻译也需要 DELE1 的参与。阻断 OMA1–DELE1–HRI 通路会触发一种替代性应激反应，诱导特定分子伴侣（molecular chaperones）的表达。因此，OMA1–DELE1–HRI 通路代表了一个潜在的治疗靶点，有望在涉及线粒体功能障碍的疾病中实现对整合应激反应的精细调控，从而获得有益的临床结局。",
      },
    ],
  };

  const hit = AG.Alignment.lookupAuto(
    guoAlignment,
    "and DELE1, a little-characterized protein that we found was associated with the inner mitochondrial membrane.",
    1
  );
  assert.ok(hit);
  assert.equal(hit.direction, "en->zh");
  assert.ok(hit.matchedExcerpt.includes("与线粒体内膜相关的蛋白 DELE1"), `Got: ${hit.matchedExcerpt}`);
  assert.ok(!hit.matchedExcerpt.includes("在胞质中与 HRI 相互作用"));
  assert.ok(hit.fullTranslation.startsWith("在哺乳动物细胞中"), `Expected byline stripped, got: ${hit.fullTranslation.slice(0, 40)}`);

  const hitNext = AG.Alignment.lookupAuto(
    guoAlignment,
    "where it interacts with HRI and activates the eIF2α kinase activity of HRI.",
    1
  );
  assert.ok(hitNext);
  assert.ok(hitNext.matchedExcerpt.includes("随后，DELE1 在胞质中与 HRI 相互作用"), `Got: ${hitNext.matchedExcerpt}`);
});
