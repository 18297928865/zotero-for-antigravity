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
