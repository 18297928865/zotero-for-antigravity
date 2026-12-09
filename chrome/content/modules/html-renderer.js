/**
 * Zotero for Antigravity - Self-Contained Interactive Translated HTML Renderer
 *
 * Features:
 * - Clean academic formatting (zero raw LaTeX `$` garble -> crisp Unicode / <sup> / <sub>)
 * - Accurate figure embedding at corresponding caption/section positions
 * - Figure reference links (Extended Data Fig. N / Supplementary Fig. N / Figure N) without touching Tables
 * - Dual-layer ZH -> EN selection lookup when ONLY the translated file is open:
 *     1) CSP-proof collapsible original English `<details>` per paragraph
 *     2) Interactive text-selection popover powered by embedded JSON alignment table (zero AI!)
 * - Post-translation summary/audit strictly separated at the very end (never interleaved in body!)
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Clean accidental raw LaTeX `$` markup into crisp Unicode & safe HTML <sup>/<sub>.
   */
  function sanitizeAcademicProseToHtml(text) {
    let s = String(text || "");

    // First replace common inline LaTeX commands before escaping HTML
    const latexSymbols = [
      [/\$\\pm\$/g, "±"],
      [/\$\\times\$/g, "×"],
      [/\$\\cdot\$/g, "·"],
      [/\$\\mu\$/g, "μ"],
      [/\$\\alpha\$/g, "α"],
      [/\$\\beta\$/g, "β"],
      [/\$\\gamma\$/g, "γ"],
      [/\$\\delta\$/g, "δ"],
      [/\$\\Delta\$/g, "Δ"],
      [/\$\\sigma\$/g, "σ"],
      [/\$\\kappa\$/g, "κ"],
      [/\$\\lambda\$/g, "λ"],
      [/\$\\tau\$/g, "τ"],
      [/\$\\omega\$/g, "ω"],
      [/\$\\Omega\$/g, "Ω"],
      [/\$\\dagger\$/g, "†"],
      [/\$\\ddagger\$/g, "‡"],
      [/\$\\le\$/g, "≤"],
      [/\$\\ge\$/g, "≥"],
      [/\$\\approx\$/g, "≈"],
      [/\$\\neq\$/g, "≠"],
      [/\$\\sim\$/g, "~"],
      [/\$\\AA\$/g, "Å"],
      [/\$\\circ\$/g, "°"],
      [/\$\^\{([^}]+)\}\$/g, "§§SUP_OPEN§§$1§§SUP_CLOSE§§"],
      [/\$_\{([^}]+)\}\$/g, "§§SUB_OPEN§§$1§§SUB_CLOSE§§"],
      [/\$\^([0-9+\-†‡*,]+)\$/g, "§§SUP_OPEN§§$1§§SUP_CLOSE§§"],
      [/\$_([0-9A-Za-z]+)\$/g, "§§SUB_OPEN§§$1§§SUB_CLOSE§§"],
    ];
    for (const [re, rep] of latexSymbols) {
      s = s.replace(re, rep);
    }

    // Preserve safe inline <sup>/<sub> tags if model already emitted them
    s = s
      .replace(/<sup>(.*?)<\/sup>/gi, "§§SUP_OPEN§§$1§§SUP_CLOSE§§")
      .replace(/<sub>(.*?)<\/sub>/gi, "§§SUB_OPEN§§$1§§SUB_CLOSE§§")
      .replace(/\*\*(.+?)\*\*/g, "§§B_OPEN§§$1§§B_CLOSE§§");

    s = escapeHtml(s);

    s = s
      .replace(/§§SUP_OPEN§§/g, "<sup>")
      .replace(/§§SUP_CLOSE§§/g, "</sup>")
      .replace(/§§SUB_OPEN§§/g, "<sub>")
      .replace(/§§SUB_CLOSE§§/g, "</sub>")
      .replace(/§§B_OPEN§§/g, "<strong>")
      .replace(/§§B_CLOSE§§/g, "</strong>");

    return s;
  }

  function normalizeFigureKey(label) {
    return String(label || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/\bfigs?\.\s*/g, "figure ")
      .replace(/\bfig\s+/g, "figure ")
      .replace(/supplemental/g, "supplementary")
      .trim();
  }

  /**
   * Link Figure references (Figure N, Extended Data Fig. N, Supplementary Fig. N) to embedded figures.
   * Explicitly does NOT touch Table references or split at "Fig.".
   */
  function linkFigureReferences(html, figureAnchorMap) {
    if (!figureAnchorMap || figureAnchorMap.size === 0) return html;
    const figRefRe =
      /\b((?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Figure|Fig\.?)\s+[S]?\d+[A-Za-z]?)\b/gi;
    return html.replace(figRefRe, (fullMatch) => {
      // Strip trailing subpanel letter (e.g., "Figure 2a" -> "figure 2") for anchor lookup
      const baseKey = normalizeFigureKey(fullMatch).replace(/([0-9])[a-z]$/i, "$1");
      const anchor = figureAnchorMap.get(baseKey);
      if (!anchor) return fullMatch;
      return `<a class="ag-fig-ref" href="#${escapeHtml(anchor)}" title="跳转到 ${escapeHtml(fullMatch)}">${fullMatch}</a>`;
    });
  }

  /**
   * Build clean self-contained HTML for Zotero attachment storage & standalone viewing.
   */
  function renderTranslatedHtml(docData) {
    const title = docData.title || "Translated Academic Paper";
    const meta = docData.meta || {};
    const paragraphs = docData.paragraphs || [];
    const figures = docData.figures || [];
    const postSummary = (docData.postSummary || "").trim();

    // Map figures by anchor ID and compute smart near-prose placement for Main Figures
    const figureAnchorMap = new Map();
    const figuresByParaId = new Map();
    const relocatedCaptionIds = new Set();
    const captionParaById = new Map();
    const unplacedFigures = [];

    for (const p of paragraphs) {
      if (p.isCaption && p.id) captionParaById.set(p.id, p);
    }

    // Helper: find first main-body paragraph mentioning a main figure (e.g., "Fig. 1", "Figure 1a")
    function findFirstMentionParagraphId(figLabel) {
      const m = String(figLabel || "").match(/(?:Figure|Fig\.?)\s*(\d+)/i);
      if (!m) return null;
      const num = m[1];
      // Match "Fig. 1", "Fig 1", "Figure 1a", "Figs. 1" but NOT "Extended Data Fig. 1" or "Supplementary Fig. 1"
      const re = new RegExp(`(?<!Extended\\s+Data\\s+)(?<!Supplementary\\s+)(?<!Supplemental\\s+)\\b(?:Figures?|Figs?\\.?)\\s*${num}(?![0-9])`, "i");
      for (const p of paragraphs) {
        if (p.isHeading || p.isCaption) continue;
        if (re.test(p.en || "") || re.test(p.zh || "")) {
          return p.id;
        }
      }
      return null;
    }

    for (const fig of figures) {
      const anchorId = "fig-" + String(fig.id || "").toLowerCase();
      const normKey = normalizeFigureKey(fig.label || "").replace(/([0-9])[a-z]$/i, "$1");
      if (normKey) figureAnchorMap.set(normKey, anchorId);

      const isExtended = /(?:extended\s+data|supplementary|supplemental)/i.test(fig.label || "");
      const isMain = fig.isMainFigure !== undefined ? Boolean(fig.isMainFigure) : !isExtended;
      const capPid = fig.captionParagraphId || fig.afterParagraphId || null;
      const capPara = capPid ? captionParaById.get(capPid) : null;

      let targetPid = fig.afterParagraphId || null;
      let bundledCaptionPara = null;

      if (isMain) {
        const mentionPid = findFirstMentionParagraphId(fig.label);
        if (mentionPid) {
          targetPid = mentionPid;
          if (capPara) {
            bundledCaptionPara = capPara;
            relocatedCaptionIds.add(capPara.id);
          }
        }
      }

      const figObj = { ...fig, anchorId, bundledCaptionPara };
      if (targetPid) {
        if (!figuresByParaId.has(targetPid)) {
          figuresByParaId.set(targetPid, []);
        }
        figuresByParaId.get(targetPid).push(figObj);
      } else {
        unplacedFigures.push(figObj);
      }
    }

    // Build clean TOC entries (strip badge metadata)
    const tocItems = [];
    const bodyChunks = [];

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const pid = p.id || `P${String(i + 1).padStart(4, "0")}`;

      // If this caption was relocated into its near-prose Main Figure block, skip duplicate at old position
      if (relocatedCaptionIds.has(pid)) {
        continue;
      }

      const zhHtml = linkFigureReferences(sanitizeAcademicProseToHtml(p.zh || ""), figureAnchorMap);
      const enHtml = escapeHtml(p.en || "");
      const pageBadge = p.page ? `p.${p.page}` : "";

      if (p.isHeading) {
        const headingId = `sec-${pid.toLowerCase()}`;
        const cleanTocLabel = String(p.zh || p.en || "")
          .replace(/<[^>]+>/g, "")
          .trim()
          .slice(0, 64);
        tocItems.push({ id: headingId, label: cleanTocLabel });
        bodyChunks.push(
          `<section class="ag-heading-block" id="${headingId}" data-pid="${escapeHtml(pid)}">` +
            `<h2 class="ag-heading">${zhHtml}</h2>` +
            `<div class="ag-heading-en">${enHtml}</div>` +
            `</section>`
        );
      } else if (p.isCaption) {
        // Non-relocated caption (e.g. Extended Data Fig. N): render plate right before caption
        const attachedFigs = figuresByParaId.get(pid) || [];
        for (const fig of attachedFigs) {
          bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
        }
        bodyChunks.push(
          `<div class="ag-para ag-caption" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
            `<div class="ag-zh">${zhHtml}</div>` +
            `<details class="ag-orig"><summary>原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${enHtml}</div></details>` +
            `</div>`
        );
      } else {
        bodyChunks.push(
          `<div class="ag-para" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
            `<div class="ag-zh">${zhHtml}</div>` +
            `<details class="ag-orig"><summary>原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${enHtml}</div></details>` +
            `</div>`
        );
        // Main Figures referenced in this paragraph appear RIGHT HERE immediately after the prose!
        const attachedFigs = figuresByParaId.get(pid) || [];
        for (const fig of attachedFigs) {
          bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
        }
      }
    }

    for (const fig of unplacedFigures) {
      bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
    }

    // Post-translation summary/audit strictly placed at the very bottom
    let summaryHtml = "";
    if (postSummary) {
      tocItems.push({ id: "ag-post-summary", label: "全文汇报总结与要点" });
      const summaryLines = postSummary
        .split(/\n{2,}/)
        .map((blk) => blk.trim())
        .filter(Boolean)
        .map((blk) => {
          if (/^#{1,3}\s+/.test(blk)) {
            return `<h3>${sanitizeAcademicProseToHtml(blk.replace(/^#{1,3}\s+/, ""))}</h3>`;
          }
          return `<p>${sanitizeAcademicProseToHtml(blk).replace(/\n/g, "<br>")}</p>`;
        })
        .join("\n");
      summaryHtml = `
      <section id="ag-post-summary" class="ag-summary-section">
        <h2>全文汇报总结与核心要点</h2>
        <div class="ag-summary-body">${summaryLines}</div>
      </section>`;
    }

    // Compact embedded alignment JSON for zero-AI Chinese-selection -> English-original popover
    const embeddedAlign = paragraphs.map((p) => ({
      id: p.id,
      page: p.page || null,
      en: p.en || "",
      zh: p.zh || "",
    }));
    const safeAlignJson = JSON.stringify(embeddedAlign).replace(/<\/script>/gi, "<\\/script>");

    const tocHtml = tocItems
      .map((item) => `<li><a href="#${escapeHtml(item.id)}">${escapeHtml(item.label)}</a></li>`)
      .join("\n");

    const figTocHtml = figures
      .map((f) => {
        const anchorId = "fig-" + String(f.id || "").toLowerCase();
        return `<li><a href="#${escapeHtml(anchorId)}">${escapeHtml(f.label || f.id)}</a></li>`;
      })
      .join("\n");

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="generator" content="Zotero for Antigravity" />
  <meta name="zotero-antigravity-item-key" content="${escapeHtml(meta.parentItemKey || "")}" />
  <title>[译文] ${escapeHtml(title)}</title>
  <style>
    :root {
      --bg: #fafbfc;
      --card: #ffffff;
      --text: #1f2937;
      --muted: #6b7280;
      --border: #e5e7eb;
      --accent: #2563eb;
      --accent-soft: #eff6ff;
      --orig-bg: #f8fafc;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111827;
        --card: #1f2937;
        --text: #f3f4f6;
        --muted: #9ca3af;
        --border: #374151;
        --accent: #60a5fa;
        --accent-soft: #1e3a5f;
        --orig-bg: #162032;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      line-height: 1.8;
      font-size: 16px;
    }
    .ag-layout {
      display: grid;
      grid-template-columns: 240px minmax(0, 1fr);
      max-width: 1220px;
      margin: 0 auto;
      gap: 24px;
      padding: 20px;
    }
    @media (max-width: 900px) {
      .ag-layout { grid-template-columns: 1fr; }
      .ag-toc { position: static !important; max-height: none !important; }
    }
    .ag-toc {
      position: sticky;
      top: 16px;
      align-self: start;
      max-height: calc(100vh - 32px);
      overflow-y: auto;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      font-size: 13px;
    }
    .ag-toc h3 { margin: 0 0 8px; font-size: 13px; color: var(--muted); text-transform: uppercase; }
    .ag-toc ul { list-style: none; padding: 0; margin: 0 0 12px; }
    .ag-toc li { margin: 4px 0; }
    .ag-toc a { color: var(--text); text-decoration: none; display: block; padding: 2px 4px; border-radius: 4px; }
    .ag-toc a:hover { background: var(--accent-soft); color: var(--accent); }
    .ag-main {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 28px 34px;
      min-width: 0;
    }
    .ag-header { border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 22px; }
    .ag-header h1 { margin: 0 0 8px; font-size: 24px; line-height: 1.35; }
    .ag-meta { font-size: 13px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 12px; }
    .ag-tip {
      margin-top: 10px;
      font-size: 12.5px;
      background: var(--accent-soft);
      color: var(--accent);
      padding: 8px 12px;
      border-radius: 8px;
    }
    .ag-heading-block { margin: 28px 0 12px; padding-top: 8px; border-top: 1px dashed var(--border); }
    .ag-heading { margin: 0; font-size: 19px; color: var(--accent); }
    .ag-heading-en { font-size: 13px; color: var(--muted); margin-top: 2px; }
    .ag-para { margin: 0 0 16px; padding: 6px 10px; border-radius: 8px; transition: background 0.15s; }
    .ag-para:hover { background: var(--orig-bg); }
    .ag-caption { background: var(--orig-bg); border-left: 3px solid var(--accent); padding: 10px 14px; font-size: 14.5px; }
    .ag-fig-ref { color: var(--accent); text-decoration: none; font-weight: 600; border-bottom: 1px dotted var(--accent); }
    .ag-figure-plate {
      margin: 20px 0 12px;
      text-align: center;
      padding: 12px;
      background: var(--orig-bg);
      border: 1px solid var(--border);
      border-radius: 10px;
    }
    .ag-figure-plate img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      display: block;
      margin: 0 auto;
    }
    .ag-figure-label { font-size: 12.5px; color: var(--muted); margin-top: 8px; }
    details.ag-orig { margin-top: 6px; font-size: 13.5px; }
    details.ag-orig summary { cursor: pointer; color: var(--muted); user-select: none; font-size: 12px; }
    details.ag-orig[open] { background: var(--orig-bg); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
    .ag-en { margin-top: 6px; color: var(--muted); font-family: Georgia, "Times New Roman", serif; line-height: 1.65; }
    .ag-summary-section {
      margin-top: 36px;
      padding-top: 20px;
      border-top: 2px solid var(--accent);
    }
    .ag-summary-section h2 { color: var(--accent); margin-top: 0; }
    #ag-en-popover {
      position: fixed;
      right: 20px;
      bottom: 20px;
      width: min(460px, calc(100vw - 40px));
      max-height: 44vh;
      overflow-y: auto;
      background: var(--card);
      border: 1.5px solid var(--accent);
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0,0,0,0.18);
      padding: 12px 14px;
      z-index: 9999;
      display: none;
      font-size: 13.5px;
    }
    #ag-en-popover .pop-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 600;
      color: var(--accent);
      margin-bottom: 6px;
    }
    #ag-en-popover .pop-close {
      border: none;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      font-size: 16px;
    }
    #ag-en-popover .pop-en {
      font-family: Georgia, "Times New Roman", serif;
      line-height: 1.6;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div class="ag-layout">
    <aside class="ag-toc">
      <h3>目录导航</h3>
      <ul>${tocHtml || "<li>全文译文</li>"}</ul>
      ${figTocHtml ? `<h3>论文插图 (${figures.length})</h3><ul>${figTocHtml}</ul>` : ""}
    </aside>
    <main class="ag-main">
      <header class="ag-header">
        <h1>${escapeHtml(title)}</h1>
        <div class="ag-meta">
          <span>生成工具：Zotero for Antigravity</span>
          <span>模型：${escapeHtml(meta.model || "Antigravity")}</span>
          <span>段落数：${paragraphs.length}</span>
          <span>插图数：${figures.length}</span>
          <span>生成时间：${escapeHtml(meta.translatedAt || new Date().toLocaleString())}</span>
        </div>
        <div class="ag-tip">提示：直接用鼠标选中任意中文译文，即可即时查看对应英文原文（本地缓存，不消耗 AI 额度）；也可展开每段下方的“原文对照”。</div>
      </header>
      <article id="ag-body">
        ${bodyChunks.join("\n")}
      </article>
      ${summaryHtml}
    </main>
  </div>

  <div id="ag-en-popover" role="dialog" aria-label="对应英文原文">
    <div class="pop-head">
      <span id="ag-pop-title">对应英文原文</span>
      <button class="pop-close" id="ag-pop-close" title="关闭">&times;</button>
    </div>
    <div class="pop-en" id="ag-pop-body"></div>
  </div>

  <script type="application/json" id="ag-align-data">${safeAlignJson}</script>
  <script>
    (function () {
      var dataEl = document.getElementById("ag-align-data");
      if (!dataEl) return;
      var items = [];
      try { items = JSON.parse(dataEl.textContent || "[]"); } catch (e) { return; }
      var byId = {};
      for (var i = 0; i < items.length; i++) byId[items[i].id] = items[i];
      var pop = document.getElementById("ag-en-popover");
      var popTitle = document.getElementById("ag-pop-title");
      var popBody = document.getElementById("ag-pop-body");
      var closeBtn = document.getElementById("ag-pop-close");
      closeBtn.addEventListener("click", function () { pop.style.display = "none"; });

      function findParaNode(node) {
        while (node && node !== document.body) {
          if (node.nodeType === 1 && node.getAttribute && node.getAttribute("data-pid")) return node;
          node = node.parentNode;
        }
        return null;
      }

      document.addEventListener("mouseup", function () {
        var sel = window.getSelection();
        if (!sel || sel.isCollapsed) return;
        var text = String(sel.toString() || "").trim();
        if (text.length < 2) return;
        var paraNode = findParaNode(sel.anchorNode);
        if (!paraNode) return;
        var pid = paraNode.getAttribute("data-pid");
        var entry = byId[pid];
        if (!entry || !entry.en) return;
        popTitle.textContent = "对应英文原文 (" + pid + (entry.page ? ", p." + entry.page : "") + ")";
        popBody.textContent = entry.en;
        pop.style.display = "block";
      });
    })();
  </script>
</body>
</html>`;
  }

  function renderFigurePlate(fig, figureAnchorMap) {
    const src = fig.dataUri || fig.imageSrc || "";
    const capPara = fig.bundledCaptionPara;
    let capHtml = "";
    if (capPara) {
      const capZh = linkFigureReferences(sanitizeAcademicProseToHtml(capPara.zh || ""), figureAnchorMap);
      const capEn = escapeHtml(capPara.en || "");
      const pageBadge = capPara.page ? `p.${capPara.page}` : "";
      capHtml =
        `<div class="ag-para ag-caption" style="text-align:left;margin-top:10px;margin-bottom:0;" data-pid="${escapeHtml(capPara.id)}" data-page="${escapeHtml(capPara.page || "")}">` +
        `<div class="ag-zh">${capZh}</div>` +
        `<details class="ag-orig"><summary>图注原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${capEn}</div></details>` +
        `</div>`;
    }
    if (!src && !capHtml) return "";
    return (
      `<figure class="ag-figure-plate" id="${escapeHtml(fig.anchorId || "")}">` +
      (src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(fig.label || "Figure")}" loading="lazy" decoding="async" />` : "") +
      `<figcaption class="ag-figure-label">${escapeHtml(fig.label || "")}${fig.page ? `（原文第 ${fig.page} 页）` : ""}</figcaption>` +
      capHtml +
      `</figure>`
    );
  }

  NS.HtmlRenderer = {
    escapeHtml,
    sanitizeAcademicProseToHtml,
    normalizeFigureKey,
    linkFigureReferences,
    renderTranslatedHtml,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
