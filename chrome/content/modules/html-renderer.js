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

    // Preserve safe inline <sup>/<sub>/<i>/<em>/<b>/<strong>/<code> tags & Markdown bold/italic/code
    s = s
      .replace(/<sup>(.*?)<\/sup>/gi, "§§SUP_OPEN§§$1§§SUP_CLOSE§§")
      .replace(/<sub>(.*?)<\/sub>/gi, "§§SUB_OPEN§§$1§§SUB_CLOSE§§")
      .replace(/<(?:i|em)>(.*?)<\/(?:i|em)>/gi, "§§EM_OPEN§§$1§§EM_CLOSE§§")
      .replace(/<(?:b|strong)>(.*?)<\/(?:b|strong)>/gi, "§§B_OPEN§§$1§§B_CLOSE§§")
      .replace(/<code>(.*?)<\/code>/gi, "§§CODE_OPEN§§$1§§CODE_CLOSE§§")
      .replace(/\*\*((?:(?!\*\*)[^\n])+?(?:\*(?=\*\*))?)\*\*/g, "§§B_OPEN§§$1§§B_CLOSE§§")
      .replace(/`([^`\n]+?)`/g, "§§CODE_OPEN§§$1§§CODE_CLOSE§§")
      .replace(/(?<![A-Za-z0-9*])\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?![A-Za-z0-9*])/g, "§§EM_OPEN§§$1§§EM_CLOSE§§");

    s = escapeHtml(s);

    s = s
      .replace(/§§SUP_OPEN§§/g, "<sup>")
      .replace(/§§SUP_CLOSE§§/g, "</sup>")
      .replace(/§§SUB_OPEN§§/g, "<sub>")
      .replace(/§§SUB_CLOSE§§/g, "</sub>")
      .replace(/§§EM_OPEN§§/g, "<em>")
      .replace(/§§EM_CLOSE§§/g, "</em>")
      .replace(/§§B_OPEN§§/g, "<strong>")
      .replace(/§§B_CLOSE§§/g, "</strong>")
      .replace(/§§CODE_OPEN§§/g, "<code>")
      .replace(/§§CODE_CLOSE§§/g, "</code>");

    return s;
  }

  function normalizeFigureKey(label) {
    let s = String(label || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/延伸数据图\s*/g, "extended data figure ")
      .replace(/(?:补充图|附图)\s*/g, "supplementary figure ")
      .replace(/图\s*/g, "figure ")
      .replace(/\bext\.?\s*data\s+/g, "extended data ")
      .replace(/\bsuppl(?:emental|ementary)?\.?\s+/g, "supplementary ")
      .replace(/\b(?:figures?|figs?\.?)\s*/g, "figure ")
      .replace(/\s+/g, " ")
      .trim();
    const m = s.match(/^((?:extended data |supplementary )?figure)\s*(s?\d+)/i);
    if (m) return `${m[1]} ${m[2]}`.toLowerCase();
    return s;
  }

  function registerFigureAnchorAliases(figureAnchorMap, label, anchorId) {
    const normKey = normalizeFigureKey(label);
    if (!normKey || !anchorId) return;
    figureAnchorMap.set(normKey, anchorId);
    // Cross-register Supplementary Figure N <-> Supplementary Figure SN <-> Figure SN aliases
    const suppNum = normKey.match(/^supplementary figure s?(\d+)$/);
    if (suppNum) {
      const n = suppNum[1];
      if (!figureAnchorMap.has(`supplementary figure ${n}`)) figureAnchorMap.set(`supplementary figure ${n}`, anchorId);
      if (!figureAnchorMap.has(`supplementary figure s${n}`)) figureAnchorMap.set(`supplementary figure s${n}`, anchorId);
      if (!figureAnchorMap.has(`figure s${n}`)) figureAnchorMap.set(`figure s${n}`, anchorId);
    }
    const figS = normKey.match(/^figure s(\d+)$/);
    if (figS) {
      const n = figS[1];
      if (!figureAnchorMap.has(`supplementary figure ${n}`)) figureAnchorMap.set(`supplementary figure ${n}`, anchorId);
      if (!figureAnchorMap.has(`supplementary figure s${n}`)) figureAnchorMap.set(`supplementary figure s${n}`, anchorId);
    }
  }

  /**
   * Link Figure references (Figure N, Figures 3D–3F, Figs. 1a–c, Extended Data Figs. 1a–c,
   * Supplementary Figures S1A–S1C, 图 3D–3F, etc.) to embedded figures.
   * Explicitly does NOT touch Table references, existing HTML tags, or split at "Fig.".
   */
  function linkFigureReferences(html, figureAnchorMap) {
    if (!figureAnchorMap || figureAnchorMap.size === 0) return html;
    // Group 1: English prefix+num (or Chinese prefix+num). Group 3 / Group 5: figure number for same-figure range backreference.
    const figRefRe =
      /(?:\b((?:Extended\s+Data|Ext\.?\s*Data|Supplementary|Supplemental|Suppl\.?)\s+)?(?:Figures?|Figs?\.?)\s*(S?\d+)([A-Za-z]?(?:(?:\s*[-–—,~]\s*|\s*,\s*(?:and|&)\s+|\s+(?:and|&|和|与)\s+)(?:\2[A-Za-z]|[A-Za-z]))*)\b)|((?:延伸数据图|补充图|附图|图)\s*(S?\d+)([A-Za-z]?(?:(?:\s*[-–—,~、]\s*|\s*(?:和|与)\s*)(?:\5[A-Za-z]|[A-Za-z]))*))/gi;

    // Only replace inside text nodes (never inside HTML tags like <a ...> or <img title="...">)
    return String(html || "")
      .split(/(<[^>]+>)/g)
      .map((part) => {
        if (!part || part.startsWith("<")) return part;
        return part.replace(figRefRe, (fullMatch) => {
          const baseKey = normalizeFigureKey(fullMatch);
          const anchor = figureAnchorMap.get(baseKey);
          if (!anchor) {
            return `<span class="ag-fig-ref ag-fig-ref-ext" title="附图引用（当前 PDF 未嵌入该图）">${fullMatch}</span>`;
          }
          return `<a class="ag-fig-ref" href="#${escapeHtml(anchor)}" title="跳转到 ${escapeHtml(fullMatch)}">${fullMatch}</a>`;
        });
      })
      .join("");
  }

  /**
   * Infer a paragraph's semantic typography role when `blockRole` is not explicitly set.
   */
  function resolveBlockRole(p) {
    if (p && p.blockRole) return p.blockRole;
    if (p && p.isHeading) return "heading-1";
    if (p && p.isCaption) return "caption";
    return "body";
  }

  /**
   * Build a clean single paragraph or heading HTML snippet (shared by both mirrored & flow layouts).
   */
  function renderParagraphNode(p, idx, figureAnchorMap, tocItems) {
    const pid = p.id || `P${String(idx + 1).padStart(4, "0")}`;
    const role = resolveBlockRole(p);
    const zhHtml = linkFigureReferences(sanitizeAcademicProseToHtml(p.zh || ""), figureAnchorMap);
    const enHtml = escapeHtml(p.en || "");
    const pageBadge = p.page ? `p.${p.page}` : "";

    if (role === "title") {
      return (
        `<div class="ag-para ag-role-title" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
        `<div class="ag-zh">${zhHtml}</div>` +
        `<details class="ag-orig"><summary>原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${enHtml}</div></details>` +
        `</div>`
      );
    }

    if (p.isHeading || role === "heading-1" || role === "heading-2") {
      const headingId = `sec-${pid.toLowerCase()}`;
      const cleanTocLabel = String(p.zh || p.en || "")
        .replace(/<[^>]+>/g, "")
        .trim()
        .slice(0, 64);
      const isSub = role === "heading-2";
      tocItems.push({ id: headingId, label: cleanTocLabel, level: isSub ? 2 : 1 });
      const tag = isSub ? "h3" : "h2";
      return (
        `<section class="ag-heading-block ${isSub ? "ag-role-h2" : "ag-role-h1"}" id="${headingId}" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
        `<${tag} class="ag-heading">${zhHtml}</${tag}>` +
        `<div class="ag-heading-en">${enHtml}</div>` +
        `</section>`
      );
    }

    if (p.isCaption || role === "caption") {
      return (
        `<div class="ag-para ag-caption" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
        `<div class="ag-zh">${zhHtml}</div>` +
        `<details class="ag-orig"><summary>原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${enHtml}</div></details>` +
        `</div>`
      );
    }

    const extraClass = role === "abstract" ? " ag-role-abstract" : "";
    return (
      `<div class="ag-para${extraClass}" data-pid="${escapeHtml(pid)}" data-page="${escapeHtml(p.page || "")}">` +
      `<div class="ag-zh">${zhHtml}</div>` +
      `<details class="ag-orig"><summary>原文对照 (${escapeHtml(pageBadge)})</summary><div class="ag-en">${enHtml}</div></details>` +
      `</div>`
    );
  }

  /**
   * Infer or normalize a document-level layoutProfile object for display and page rendering.
   */
  function resolveLayoutProfile(docData) {
    const lp = docData.layoutProfile;
    if (lp && lp.layoutType) return lp;

    const paragraphs = docData.paragraphs || [];
    const byPage = new Map();
    const THREE_COLS = new Set(["col-1", "col-2", "col-3", "col-1-2", "col-2-3"]);
    for (const p of paragraphs) {
      const pg = Number(p.page) || 1;
      if (!byPage.has(pg)) byPage.set(pg, { colCount: 1 });
      if (THREE_COLS.has(p.column)) {
        byPage.get(pg).colCount = 3;
      } else if ((p.column === "left" || p.column === "right") && byPage.get(pg).colCount < 2) {
        byPage.get(pg).colCount = 2;
      }
    }
    const pageLayouts = [];
    let threeCol = 0;
    let twoCol = 0;
    let oneCol = 0;
    for (const [pg, info] of Array.from(byPage.entries()).sort((a, b) => a[0] - b[0])) {
      if (info.colCount === 3) {
        threeCol++;
        pageLayouts.push({ page: pg, columnCount: 3, layoutType: "three-column" });
      } else if (info.colCount === 2) {
        twoCol++;
        pageLayouts.push({ page: pg, columnCount: 2, layoutType: "two-column" });
      } else {
        oneCol++;
        pageLayouts.push({ page: pg, columnCount: 1, layoutType: "single-column" });
      }
    }
    const parts = [];
    if (threeCol) parts.push(`三栏 ${threeCol} 页`);
    if (twoCol) parts.push(`双栏 ${twoCol} 页`);
    if (oneCol) parts.push(`单栏 ${oneCol} 页`);
    let layoutType = "single-column";
    let layoutLabel = "单栏排版";
    if (threeCol > 0 && twoCol === 0 && oneCol === 0) {
      layoutType = "three-column";
      layoutLabel = "三栏排版";
    } else if (threeCol > 0 && threeCol >= twoCol && threeCol >= oneCol) {
      layoutType = "three-column-mixed";
      layoutLabel = `三栏为主混合排版（${parts.join(" / ")}）`;
    } else if (twoCol > 0 && oneCol === 0 && threeCol === 0) {
      layoutType = "two-column";
      layoutLabel = "双栏排版";
    } else if (twoCol > 0 && twoCol >= oneCol) {
      layoutType = "two-column-mixed";
      layoutLabel = `双栏为主混合排版（${parts.join(" / ")}）`;
    } else if (twoCol > 0 || threeCol > 0) {
      layoutType = "single-column-mixed";
      layoutLabel = `单栏为主混合排版（${parts.join(" / ")}）`;
    }
    return {
      layoutType,
      layoutLabel,
      pageCount: pageLayouts.length || 1,
      threeColumnPages: threeCol,
      twoColumnPages: twoCol,
      singleColumnPages: oneCol,
      pageLayouts,
    };
  }

  /**
   * Render sub-bands inside a 2-column sub-area of a 3-column magazine page (e.g., Science col-1 + col-2 + col-1-2).
   */
  function renderTwoTrackSubArea(subItems, colA, colB, spanKey) {
    const bySub = new Map();
    const subOrder = [];
    for (const item of subItems) {
      const sb = Number.isFinite(Number(item.subBand)) ? Number(item.subBand) : 0;
      if (!bySub.has(sb)) {
        bySub.set(sb, { span: [], a: [], b: [] });
        subOrder.push(sb);
      }
      const bucket = bySub.get(sb);
      if (item.col === spanKey) bucket.span.push(item.html);
      else if (item.col === colA) bucket.a.push(item.html);
      else bucket.b.push(item.html);
    }
    subOrder.sort((x, y) => x - y);
    const out = [];
    for (const sb of subOrder) {
      const b = bySub.get(sb);
      if (b.a.length > 0 || b.b.length > 0) {
        out.push(
          `<div class="ag-sub-2col">` +
            `<div class="ag-col ag-col-${colA}">${b.a.join("\n")}</div>` +
            `<div class="ag-col ag-col-${colB}">${b.b.join("\n")}</div>` +
            `</div>`
        );
      }
      if (b.span.length > 0) {
        out.push(`<div class="ag-sub-full">${b.span.join("\n")}</div>`);
      }
    }
    return out.join("\n");
  }

  /**
   * Build mirrored page-by-page, band-by-band, column-by-column HTML body preserving original PDF layout.
   * Figures stay at their exact original page, band, and column (never relocated away from original position).
   */
  function buildOriginalLayoutBody(paragraphs, figures, layoutProfile, figureAnchorMap, tocItems) {
    const pageLayoutByNum = new Map();
    for (const pl of (layoutProfile && layoutProfile.pageLayouts) || []) {
      if (pl && pl.page) pageLayoutByNum.set(Number(pl.page), pl);
    }

    // Index figures:
    // - Same-page figure plates attach directly before their caption paragraph (or full-width before the caption's 2-col band)
    // - Cross-page figure plates (plate on page N, caption on page N+1) stay on their exact original plate page N!
    const figsBeforeCaptionPid = new Map();
    const standaloneFigsByPage = new Map();
    const unplacedFigures = [];

    for (const fig of figures) {
      const anchorId = "fig-" + String(fig.id || "").toLowerCase();
      const figObj = { ...fig, anchorId };
      const capPid = fig.captionParagraphId || fig.afterParagraphId || null;
      const platePage = Number(fig.page) || 0;
      const capPage = Number(fig.captionPage) || 0;

      if (platePage && capPage && platePage !== capPage) {
        if (!standaloneFigsByPage.has(platePage)) standaloneFigsByPage.set(platePage, []);
        standaloneFigsByPage.get(platePage).push(figObj);
      } else if (capPid) {
        if (!figsBeforeCaptionPid.has(capPid)) figsBeforeCaptionPid.set(capPid, []);
        figsBeforeCaptionPid.get(capPid).push(figObj);
      } else if (platePage) {
        if (!standaloneFigsByPage.has(platePage)) standaloneFigsByPage.set(platePage, []);
        standaloneFigsByPage.get(platePage).push(figObj);
      } else {
        unplacedFigures.push(figObj);
      }
    }

    // Collect all page numbers in ascending order
    const parasByPage = new Map();
    const pageSet = new Set();
    paragraphs.forEach((p, idx) => {
      const pg = Number(p.page) || 1;
      pageSet.add(pg);
      if (!parasByPage.has(pg)) parasByPage.set(pg, []);
      parasByPage.get(pg).push({ p, idx });
    });
    for (const pg of standaloneFigsByPage.keys()) {
      pageSet.add(pg);
    }

    const sortedPages = Array.from(pageSet).sort((a, b) => a - b);
    const pageSheets = [];

    const THREE_COL_NAMES = new Set(["col-1", "col-2", "col-3", "col-1-2", "col-2-3"]);

    for (const pg of sortedPages) {
      const pageEntries = parasByPage.get(pg) || [];
      const pageStandaloneFigs = standaloneFigsByPage.get(pg) || [];
      const pl = pageLayoutByNum.get(pg);
      const hasThreeColEntries = pageEntries.some((e) => THREE_COL_NAMES.has(e.p.column));
      const hasTwoColEntries = pageEntries.some((e) => e.p.column === "left" || e.p.column === "right");
      const pageColCount =
        (pl && Number(pl.columnCount)) || (hasThreeColEntries ? 3 : hasTwoColEntries ? 2 : 1);
      const pageModeLabel = pageColCount === 3 ? "三栏原版" : pageColCount === 2 ? "双栏原版" : "单栏原版";
      const pageModeClass = pageColCount === 3 ? "ag-page-3col" : pageColCount === 2 ? "ag-page-2col" : "ag-page-1col";

      // Group entries into ordered horizontal bands using bandIndex
      const bandMap = new Map();
      const bandOrder = [];
      const ensureBand = (bIdx) => {
        if (!bandMap.has(bIdx)) {
          bandMap.set(bIdx, {
            fullTop: [],
            full: [],
            left: [],
            right: [],
            threeItems: [], // [{ col, subBand, html }]
          });
          bandOrder.push(bIdx);
        }
        return bandMap.get(bIdx);
      };

      const pushToBand = (band, col, subBand, html) => {
        if (THREE_COL_NAMES.has(col)) {
          band.threeItems.push({ col, subBand: Number.isFinite(Number(subBand)) ? Number(subBand) : 0, html });
        } else if (col === "left") {
          band.left.push(html);
        } else if (col === "right") {
          band.right.push(html);
        } else {
          band.full.push(html);
        }
      };

      const NARROW_SINGLE_COLS = new Set(["left", "right", "col-1", "col-2", "col-3"]);

      for (const fig of pageStandaloneFigs) {
        const bIdx = Number.isFinite(Number(fig.bandIndex)) ? Number(fig.bandIndex) : 0;
        const band = ensureBand(bIdx);
        const col = fig.column || "full";
        const plateHtml = renderFigurePlate(fig, figureAnchorMap);
        // Promote narrow 1-column figures to full-width above the prose so multi-panel figures are large & legible
        if (col === "full" || NARROW_SINGLE_COLS.has(col)) band.fullTop.push(plateHtml);
        else pushToBand(band, col, fig.subBandIndex || 0, plateHtml);
      }

      for (const entry of pageEntries) {
        const { p, idx } = entry;
        const pid = p.id || `P${String(idx + 1).padStart(4, "0")}`;
        const bIdx = Number.isFinite(Number(p.bandIndex)) ? Number(p.bandIndex) : 0;
        const subIdx = Number.isFinite(Number(p.subBandIndex)) ? Number(p.subBandIndex) : 0;
        const band = ensureBand(bIdx);
        const col = THREE_COL_NAMES.has(p.column) || p.column === "left" || p.column === "right" ? p.column : "full";

        // Place figures anchored to this paragraph; promote narrow 1-column figures + their caption to full-width
        const attachedFigs = figsBeforeCaptionPid.get(pid) || [];
        let promotedToFullTop = false;
        for (const fig of attachedFigs) {
          const plateHtml = renderFigurePlate(fig, figureAnchorMap);
          const figCol = fig.column || col;
          if (figCol === "full" || NARROW_SINGLE_COLS.has(figCol)) {
            band.fullTop.push(plateHtml);
            promotedToFullTop = true;
          } else {
            pushToBand(band, THREE_COL_NAMES.has(figCol) ? figCol : col, subIdx, plateHtml);
          }
        }

        const paraHtml = renderParagraphNode(p, idx, figureAnchorMap, tocItems);
        if (promotedToFullTop && (p.isCaption || resolveBlockRole(p) === "caption")) {
          band.fullTop.push(paraHtml);
        } else {
          pushToBand(band, col, subIdx, paraHtml);
        }
      }

      bandOrder.sort((a, b) => a - b);
      const bandHtmlChunks = [];
      for (const bIdx of bandOrder) {
        const band = bandMap.get(bIdx);
        if (band.fullTop.length > 0) {
          bandHtmlChunks.push(`<div class="ag-band ag-band-full" data-band="${bIdx}">${band.fullTop.join("\n")}</div>`);
        }
        if (band.threeItems.length > 0) {
          const has12 = band.threeItems.some((it) => it.col === "col-1-2");
          const has23 = band.threeItems.some((it) => it.col === "col-2-3");
          if (has12 && !has23) {
            const left12 = band.threeItems.filter((it) => it.col === "col-1" || it.col === "col-2" || it.col === "col-1-2");
            const right3 = band.threeItems.filter((it) => it.col === "col-3").map((it) => it.html);
            bandHtmlChunks.push(
              `<div class="ag-band ag-band-3col-12" data-band="${bIdx}">` +
                `<div class="ag-col-span12">${renderTwoTrackSubArea(left12, "col-1", "col-2", "col-1-2")}</div>` +
                `<div class="ag-col ag-col-3">${right3.join("\n")}</div>` +
                `</div>`
            );
          } else if (has23 && !has12) {
            const left1 = band.threeItems.filter((it) => it.col === "col-1").map((it) => it.html);
            const right23 = band.threeItems.filter((it) => it.col === "col-2" || it.col === "col-3" || it.col === "col-2-3");
            bandHtmlChunks.push(
              `<div class="ag-band ag-band-3col-23" data-band="${bIdx}">` +
                `<div class="ag-col ag-col-1">${left1.join("\n")}</div>` +
                `<div class="ag-col-span23">${renderTwoTrackSubArea(right23, "col-2", "col-3", "col-2-3")}</div>` +
                `</div>`
            );
          } else if (has12 && has23) {
            // Both col-1-2 and col-2-3 coexist in the same band (e.g., 2-column body below a 3-track figure):
            // render losslessly as a 2-column band so ZERO paragraphs are ever dropped!
            const leftTrack = band.threeItems
              .filter((it) => it.col === "col-1" || it.col === "col-1-2")
              .map((it) => it.html);
            const rightTrack = band.threeItems
              .filter((it) => it.col === "col-2" || it.col === "col-2-3" || it.col === "col-3")
              .map((it) => it.html);
            bandHtmlChunks.push(
              `<div class="ag-band ag-band-2col" data-band="${bIdx}">` +
                `<div class="ag-col ag-col-left">${leftTrack.join("\n")}</div>` +
                `<div class="ag-col ag-col-right">${rightTrack.join("\n")}</div>` +
                `</div>`
            );
          } else {
            const c1 = [];
            const c2 = [];
            const c3 = [];
            for (const it of band.threeItems) {
              if (it.col === "col-2") c2.push(it.html);
              else if (it.col === "col-3") c3.push(it.html);
              else c1.push(it.html);
            }
            bandHtmlChunks.push(
              `<div class="ag-band ag-band-3col" data-band="${bIdx}">` +
                `<div class="ag-col ag-col-1">${c1.join("\n")}</div>` +
                `<div class="ag-col ag-col-2">${c2.join("\n")}</div>` +
                `<div class="ag-col ag-col-3">${c3.join("\n")}</div>` +
                `</div>`
            );
          }
        }
        if (band.left.length > 0 || band.right.length > 0) {
          bandHtmlChunks.push(
            `<div class="ag-band ag-band-2col" data-band="${bIdx}">` +
              `<div class="ag-col ag-col-left">${band.left.join("\n")}</div>` +
              `<div class="ag-col ag-col-right">${band.right.join("\n")}</div>` +
              `</div>`
          );
        }
        if (band.full.length > 0) {
          bandHtmlChunks.push(`<div class="ag-band ag-band-full" data-band="${bIdx}">${band.full.join("\n")}</div>`);
        }
      }

      pageSheets.push(
        `<section class="ag-page-sheet ${pageModeClass}" id="page-${pg}" data-page="${pg}">` +
          `<div class="ag-page-bar"><span>第 ${pg} 页</span><span class="ag-page-layout-tag">${pageModeLabel}</span></div>` +
          `<div class="ag-page-content">${bandHtmlChunks.join("\n")}</div>` +
          `</section>`
      );
    }

    if (unplacedFigures.length > 0) {
      pageSheets.push(
        `<section class="ag-page-sheet ag-page-1col">` +
          `<div class="ag-page-bar"><span>附录插图</span><span class="ag-page-layout-tag">原位插图</span></div>` +
          `<div class="ag-page-content"><div class="ag-band ag-band-full">` +
          unplacedFigures.map((fig) => renderFigurePlate(fig, figureAnchorMap)).join("\n") +
          `</div></div></section>`
      );
    }

    return pageSheets;
  }

  /**
   * Build legacy continuous single-column flow HTML body with optional near-prose Main Figure placement.
   */
  function buildFlowLayoutBody(paragraphs, figures, figureAnchorMap, tocItems) {
    const figuresByParaId = new Map();
    const relocatedCaptionIds = new Set();
    const captionParaById = new Map();
    const unplacedFigures = [];

    for (const p of paragraphs) {
      if (p.isCaption && p.id) captionParaById.set(p.id, p);
    }

    function findFirstMentionParagraphId(figLabel) {
      const m = String(figLabel || "").match(/(?:Figure|Fig\.?)\s*(\d+)/i);
      if (!m) return null;
      const num = m[1];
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

    const bodyChunks = [];
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const pid = p.id || `P${String(i + 1).padStart(4, "0")}`;

      if (relocatedCaptionIds.has(pid)) {
        continue;
      }

      if (p.isCaption) {
        const attachedFigs = figuresByParaId.get(pid) || [];
        for (const fig of attachedFigs) {
          bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
        }
        bodyChunks.push(renderParagraphNode(p, i, figureAnchorMap, tocItems));
      } else {
        bodyChunks.push(renderParagraphNode(p, i, figureAnchorMap, tocItems));
        if (!p.isHeading) {
          const attachedFigs = figuresByParaId.get(pid) || [];
          for (const fig of attachedFigs) {
            bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
          }
        }
      }
    }

    for (const fig of unplacedFigures) {
      bodyChunks.push(renderFigurePlate(fig, figureAnchorMap));
    }

    return bodyChunks;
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
    const preserveOriginalLayout = docData.preserveOriginalLayout !== false;
    const layoutProfile = resolveLayoutProfile(docData);

    // Map every figure label to its anchor ID for inline figure reference links
    const figureAnchorMap = new Map();
    for (const fig of figures) {
      const anchorId = "fig-" + String(fig.id || "").toLowerCase();
      registerFigureAnchorAliases(figureAnchorMap, fig.label || "", anchorId);
    }

    const tocItems = [];
    const bodyChunks = preserveOriginalLayout
      ? buildOriginalLayoutBody(paragraphs, figures, layoutProfile, figureAnchorMap, tocItems)
      : buildFlowLayoutBody(paragraphs, figures, figureAnchorMap, tocItems);

    // Post-translation summary/audit strictly placed at the very bottom
    let summaryHtml = "";
    if (postSummary) {
      tocItems.push({ id: "ag-post-summary", label: "全文汇报总结与要点", level: 1 });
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
      .map(
        (item) =>
          `<li class="${item.level === 2 ? "ag-toc-sub" : ""}"><a href="#${escapeHtml(item.id)}">${escapeHtml(item.label)}</a></li>`
      )
      .join("\n");

    const figTocHtml = figures
      .map((f) => {
        const anchorId = "fig-" + String(f.id || "").toLowerCase();
        return `<li><a href="#${escapeHtml(anchorId)}">${escapeHtml(f.label || f.id)}</a></li>`;
      })
      .join("\n");

    const bodyClass = preserveOriginalLayout ? "ag-mirror-mode" : "ag-flow-mode";

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="generator" content="Zotero for Antigravity" />
  <meta name="zotero-antigravity-item-key" content="${escapeHtml(meta.parentItemKey || "")}" />
  <meta name="zotero-antigravity-layout" content="${escapeHtml(layoutProfile.layoutType || "single-column")}" />
  <title>[译文] ${escapeHtml(title)}</title>
  <style>
    :root {
      --bg: #eef2f6;
      --card: #ffffff;
      --text: #1f2937;
      --muted: #6b7280;
      --border: #dde3ec;
      --accent: #2563eb;
      --accent-soft: #eff6ff;
      --orig-bg: #f8fafc;
      --sheet-shadow: 0 4px 18px rgba(15, 23, 42, 0.06);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f172a;
        --card: #1e293b;
        --text: #f3f4f6;
        --muted: #9ca3af;
        --border: #334155;
        --accent: #60a5fa;
        --accent-soft: #1e3a5f;
        --orig-bg: #162032;
        --sheet-shadow: 0 4px 18px rgba(0, 0, 0, 0.32);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      line-height: 1.75;
      font-size: 15.5px;
    }
    .ag-layout {
      display: grid;
      grid-template-columns: 232px minmax(0, 1fr);
      max-width: 1420px;
      margin: 0 auto;
      gap: 22px;
      padding: 20px;
    }
    @media (max-width: 960px) {
      .ag-layout { grid-template-columns: 1fr; padding: 12px; }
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
    .ag-toc h3 { margin: 0 0 8px; font-size: 12.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
    .ag-toc ul { list-style: none; padding: 0; margin: 0 0 12px; }
    .ag-toc li { margin: 3px 0; }
    .ag-toc li.ag-toc-sub { padding-left: 12px; font-size: 12.5px; opacity: 0.9; }
    .ag-toc a { color: var(--text); text-decoration: none; display: block; padding: 2px 5px; border-radius: 4px; }
    .ag-toc a:hover { background: var(--accent-soft); color: var(--accent); }
    .ag-main {
      min-width: 0;
    }
    body.ag-flow-mode .ag-main {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 28px 34px;
      box-shadow: var(--sheet-shadow);
    }
    .ag-header {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 18px;
      box-shadow: var(--sheet-shadow);
    }
    body.ag-flow-mode .ag-header {
      border: none;
      border-bottom: 1px solid var(--border);
      border-radius: 0;
      padding: 0 0 16px;
      box-shadow: none;
    }
    .ag-header-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .ag-header h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.35; flex: 1; min-width: 240px; }
    .ag-layout-toggle {
      border: 1px solid var(--accent);
      background: var(--accent-soft);
      color: var(--accent);
      border-radius: 999px;
      padding: 5px 12px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s, color 0.15s;
    }
    .ag-layout-toggle:hover {
      background: var(--accent);
      color: #ffffff;
    }
    .ag-meta { font-size: 12.5px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 10px 14px; }
    .ag-layout-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent);
      font-weight: 600;
    }
    .ag-tip {
      margin-top: 10px;
      font-size: 12.5px;
      background: var(--accent-soft);
      color: var(--accent);
      padding: 8px 12px;
      border-radius: 8px;
    }
    /* Original-layout mirrored page sheets */
    .ag-page-sheet {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px 28px 26px;
      margin-bottom: 20px;
      box-shadow: var(--sheet-shadow);
    }
    .ag-page-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      color: var(--muted);
      padding-bottom: 8px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }
    .ag-page-layout-tag {
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--orig-bg);
      border: 1px solid var(--border);
      font-size: 11px;
    }
    .ag-band { margin-bottom: 14px; }
    .ag-band:last-child { margin-bottom: 0; }
    .ag-band-2col {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 24px;
      align-items: start;
    }
    .ag-band-3col {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 18px;
      align-items: start;
    }
    .ag-band-3col-12 {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }
    .ag-band-3col-23 {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
      gap: 18px;
      align-items: start;
    }
    .ag-sub-2col {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
      margin-bottom: 10px;
    }
    .ag-sub-full { margin-bottom: 10px; min-width: 0; }
    .ag-col-span12, .ag-col-span23, .ag-col { min-width: 0; }
    .ag-band-2col .ag-para,
    .ag-band-3col .ag-para,
    .ag-band-3col-12 .ag-para,
    .ag-band-3col-23 .ag-para {
      text-align: justify;
      font-size: 14px;
      line-height: 1.7;
      margin-bottom: 11px;
      padding: 5px 7px;
    }
    @media (max-width: 920px) {
      .ag-band-3col, .ag-band-3col-12, .ag-band-3col-23, .ag-sub-2col { grid-template-columns: 1fr; gap: 10px; }
    }
    @media (max-width: 780px) {
      .ag-band-2col { grid-template-columns: 1fr; gap: 10px; }
      .ag-page-sheet { padding: 14px 16px 18px; }
    }
    /* Single-column flow override when user clicks the toggle button */
    body.ag-flow-mode .ag-page-sheet {
      background: transparent;
      border: none;
      border-radius: 0;
      padding: 0;
      margin-bottom: 12px;
      box-shadow: none;
    }
    body.ag-flow-mode .ag-page-bar {
      margin-top: 12px;
      margin-bottom: 10px;
      border-bottom: 1px dashed var(--border);
    }
    body.ag-flow-mode .ag-band-2col,
    body.ag-flow-mode .ag-band-3col,
    body.ag-flow-mode .ag-band-3col-12,
    body.ag-flow-mode .ag-band-3col-23,
    body.ag-flow-mode .ag-sub-2col {
      display: block;
    }
    body.ag-flow-mode .ag-band-2col .ag-para,
    body.ag-flow-mode .ag-band-3col .ag-para,
    body.ag-flow-mode .ag-band-3col-12 .ag-para,
    body.ag-flow-mode .ag-band-3col-23 .ag-para {
      text-align: left;
      font-size: 16px;
      line-height: 1.8;
    }
    .ag-role-title {
      font-size: 20px;
      font-weight: 700;
      line-height: 1.4;
      padding: 8px 10px;
      margin-bottom: 10px;
    }
    .ag-role-abstract {
      font-weight: 600;
      background: var(--orig-bg);
      border-left: 3px solid var(--accent);
      padding: 10px 14px;
    }
    .ag-heading-block { margin: 18px 0 8px; padding-top: 6px; border-top: 1px dashed var(--border); }
    .ag-heading-block.ag-role-h2 { margin: 12px 0 6px; padding-top: 2px; border-top: none; }
    .ag-heading { margin: 0; font-size: 17.5px; color: var(--accent); line-height: 1.35; }
    .ag-role-h2 .ag-heading { font-size: 15.5px; }
    .ag-heading-en { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .ag-para { margin: 0 0 14px; padding: 6px 10px; border-radius: 8px; transition: background 0.15s; }
    .ag-para:hover { background: var(--orig-bg); }
    .ag-caption { background: var(--orig-bg); border-left: 3px solid var(--accent); padding: 10px 14px; font-size: 13.5px; line-height: 1.65; }
    .ag-fig-ref { color: var(--accent); text-decoration: none; font-weight: 600; border-bottom: 1px dotted var(--accent); }
    .ag-fig-ref-ext { border-bottom-style: dashed; opacity: 0.85; cursor: default; }
    .ag-figure-plate {
      margin: 14px 0 12px;
      text-align: center;
      padding: 12px 14px;
      background: var(--orig-bg);
      border: 1px solid var(--border);
      border-radius: 10px;
    }
    .ag-figure-plate img {
      width: 100%;
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      display: block;
      margin: 0 auto;
      cursor: zoom-in;
    }
    .ag-band-full .ag-figure-plate img {
      width: min(100%, 920px);
    }
    /* Pure-CSS Zero-JS Click-to-Zoom Lightbox (works 100% inside Zotero's script-restricted HTML Snapshot Reader!) */
    .ag-zoom-toggle {
      position: absolute;
      opacity: 0;
      pointer-events: none;
      width: 0;
      height: 0;
      margin: 0;
    }
    .ag-zoom-wrap {
      display: block;
      position: relative;
      cursor: zoom-in;
      margin: 0;
    }
    .ag-zoom-hint {
      position: absolute;
      right: 8px;
      bottom: 8px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      background: rgba(15, 23, 42, 0.72);
      color: #ffffff;
      opacity: 0;
      transition: opacity 0.16s ease;
      pointer-events: none;
    }
    .ag-zoom-wrap:hover .ag-zoom-hint { opacity: 1; }
    .ag-zoom-toggle:checked + .ag-zoom-wrap {
      position: fixed;
      inset: 0;
      z-index: 99999;
      background: rgba(15, 23, 42, 0.88);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px;
      cursor: zoom-out;
      overflow: auto;
    }
    .ag-zoom-toggle:checked + .ag-zoom-wrap img {
      width: auto !important;
      max-width: 96vw !important;
      max-height: 92vh !important;
      height: auto !important;
      object-fit: contain;
      background: #ffffff;
      border-radius: 8px;
      box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
      cursor: zoom-out;
    }
    .ag-zoom-toggle:checked + .ag-zoom-wrap .ag-zoom-hint {
      position: static;
      margin-top: 10px;
      opacity: 0.92;
      background: rgba(255, 255, 255, 0.16);
    }
    .ag-zoom-toggle:checked + .ag-zoom-wrap .ag-zoom-hint::after {
      content: "（点击任意处或按 Esc 关闭）";
    }
    .ag-figure-label { font-size: 12px; color: var(--muted); margin-top: 8px; }
    details.ag-orig { margin-top: 5px; font-size: 13px; }
    details.ag-orig summary { cursor: pointer; color: var(--muted); user-select: none; font-size: 11.5px; }
    details.ag-orig[open] { background: var(--orig-bg); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
    .ag-en { margin-top: 6px; color: var(--muted); font-family: Georgia, "Times New Roman", serif; line-height: 1.6; text-align: left; }
    .ag-summary-section {
      margin-top: 24px;
      padding: 22px 26px;
      background: var(--card);
      border: 1px solid var(--border);
      border-top: 3px solid var(--accent);
      border-radius: 12px;
      box-shadow: var(--sheet-shadow);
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
<body class="${bodyClass}">
  <div class="ag-layout">
    <aside class="ag-toc">
      <h3>目录导航</h3>
      <ul>${tocHtml || "<li>全文译文</li>"}</ul>
      ${figTocHtml ? `<h3>论文插图 (${figures.length})</h3><ul>${figTocHtml}</ul>` : ""}
    </aside>
    <main class="ag-main">
      <header class="ag-header">
        <div class="ag-header-top">
          <h1>${escapeHtml(title)}</h1>
          ${
            preserveOriginalLayout
              ? `<button type="button" id="ag-layout-toggle" class="ag-layout-toggle" title="在原版镜像排版与单栏流式阅读之间自由切换">当前：原版镜像排版（点此切单栏）</button>`
              : ""
          }
        </div>
        <div class="ag-meta">
          <span class="ag-layout-pill">原文排版：${escapeHtml(layoutProfile.layoutLabel || "单栏排版")}</span>
          <span>生成工具：Zotero for Antigravity</span>
          <span>模型：${escapeHtml(meta.model || "Antigravity")}</span>
          <span>段落数：${paragraphs.length}</span>
          <span>插图数：${figures.length}</span>
          <span>生成时间：${escapeHtml(meta.translatedAt || new Date().toLocaleString())}</span>
        </div>
        <div class="ag-tip">提示：译文已按原文的页码、单/双栏结构与图表原始位置进行镜像排版。直接选中任意中文译文即可即时查看对应英文原文（本地缓存，不消耗 AI 额度）。</div>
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
      var toggleBtn = document.getElementById("ag-layout-toggle");
      if (toggleBtn) {
        toggleBtn.addEventListener("click", function () {
          var isFlow = document.body.classList.toggle("ag-flow-mode");
          document.body.classList.toggle("ag-mirror-mode", !isFlow);
          toggleBtn.textContent = isFlow
            ? "当前：单栏流式阅读（点此还原原版排版）"
            : "当前：原版镜像排版（点此切单栏）";
        });
      }

      // Bonus Esc shortcut when opened in a script-enabled browser (pure-CSS checkbox zoom already works without JS!)
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") {
          var openToggles = document.querySelectorAll(".ag-zoom-toggle:checked");
          for (var z = 0; z < openToggles.length; z++) openToggles[z].checked = false;
        }
      });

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
    const zoomId = "ag-zoom-" + escapeHtml((fig.anchorId || fig.id || "fig").replace(/[^A-Za-z0-9_-]/g, "_"));
    return (
      `<figure class="ag-figure-plate" id="${escapeHtml(fig.anchorId || "")}">` +
      (src
        ? `<input type="checkbox" id="${zoomId}" class="ag-zoom-toggle" />` +
          `<label for="${zoomId}" class="ag-zoom-wrap" title="点击放大 / 再次点击还原">` +
          `<img src="${escapeHtml(src)}" alt="${escapeHtml(fig.label || "Figure")}" loading="lazy" decoding="async" />` +
          `<span class="ag-zoom-hint">点击放大</span>` +
          `</label>`
        : "") +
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
    resolveLayoutProfile,
    renderTranslatedHtml,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
