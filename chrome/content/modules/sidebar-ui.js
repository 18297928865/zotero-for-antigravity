/* global Zotero, IOUtils, Services */
/**
 * Zotero for Antigravity - Low-Memory Right Sidebar UI
 *
 * Registers via official `Zotero.ItemPaneManager.registerSection` so it seamlessly
 * appears alongside BOTH the Library item pane AND open PDF/HTML Reader tabs!
 *
 * 3-Tab Layout:
 *   1. 对照译文 (Translation) - One-click translate, view side-by-side with open PDF,
 *      instant search, click paragraph to view English original, send figure to AI/Image Note.
 *   2. AI 文献问答 (Q&A) - Auto-detects active paper, accepts selected text, PDF image
 *      annotations, clipboard paste (Ctrl+V), or extracted paper figures. Save single Q&A
 *      to note OR let AI synthesize multiple checked Q&As into one structured note!
 *   3. 图片笔记 (Image Notes) - Paste/drop/pick image or paper figure, optional AI auto-caption,
 *      save natively to Zotero Notes (`data-attachment-key`).
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  const PANE_ID = "zotero-antigravity-sidebar";
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const CSS_VERSION = "3.1.6";
  let _registeredPaneId = null;

  // Track all live mounted section instances (Library pane + each open PDF Reader context pane!)
  const mountedPanes = new Map(); // bodyEl -> { body, doc, tabType, item }

  // Lightweight ephemeral UI state for ONLY the currently visible paper (cleared on switch!)
  const uiState = {
    currentParentItem: null,
    currentPaperKey: null,
    selectedPdfKey: null, // specific PDF attachment key under current parent item (e.g. Main vs Extended Data)
    activeTab: "translation", // "translation" | "qa" | "image-note"
    pendingQuote: "",
    pendingPage: null,
    pendingImages: [], // array of disk file paths
    pendingNoteImagePath: "",
    lastLookupHit: null,
    pendingExtraction: null, // pre-translation extracted preview for user verification
    scrollToPage: null,
    scrollQAToLatest: false,
    qaSearchQuery: "",
    translating: false,
    extracting: false,
    asking: false,
  };

  /**
   * Convert a LaTeX math expression (inside $$...$$ or $...$) into clean readable Unicode + <sup>/<sub>.
   */
  function convertLatexMathExpr(expr) {
    let s = String(expr || "");
    // Unwrap \text{...}, \mathrm{...}, \mathbf{...}, \textbf{...}, \textit{...}, \operatorname{...}
    for (let pass = 0; pass < 4; pass++) {
      const next = s.replace(
        /\\(?:text|mathrm|mathbf|textbf|textit|mathit|mathsf|mathtt|operatorname)\s*\{([^{}]*)\}/g,
        "$1"
      );
      if (next === s) break;
      s = next;
    }
    // Simple fractions and square roots
    s = s.replace(/\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "($1)/($2)");
    s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, "√($1)");
    // Labeled arrows
    s = s.replace(/\\xrightarrow\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, (_, lbl) => (lbl.trim() ? ` —(${lbl.trim()})→ ` : " → "));
    s = s.replace(/\\xleftarrow\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, (_, lbl) => (lbl.trim() ? ` ←(${lbl.trim()})— ` : " ← "));

    const cmdMap = [
      [/\\longrightarrow\b/g, " → "],
      [/\\longleftarrow\b/g, " ← "],
      [/\\longleftrightarrow\b/g, " ↔ "],
      [/\\Longrightarrow\b/g, " ⇒ "],
      [/\\Longleftarrow\b/g, " ⇐ "],
      [/\\Longleftrightarrow\b/g, " ⇔ "],
      [/\\rightleftharpoons\b|\\leftrightharpoons\b/g, " ⇄ "],
      [/\\rightarrow\b|\\to\b/g, " → "],
      [/\\leftarrow\b/g, " ← "],
      [/\\leftrightarrow\b/g, " ↔ "],
      [/\\Rightarrow\b/g, " ⇒ "],
      [/\\Leftarrow\b/g, " ⇐ "],
      [/\\uparrow\b/g, "↑"],
      [/\\downarrow\b/g, "↓"],
      [/\\pm\b/g, "±"],
      [/\\mp\b/g, "∓"],
      [/\\times\b/g, "×"],
      [/\\cdot\b/g, "·"],
      [/\\div\b/g, "÷"],
      [/\\alpha\b/g, "α"],
      [/\\beta\b/g, "β"],
      [/\\gamma\b/g, "γ"],
      [/\\delta\b/g, "δ"],
      [/\\varepsilon\b|\\epsilon\b/g, "ε"],
      [/\\zeta\b/g, "ζ"],
      [/\\eta\b/g, "η"],
      [/\\theta\b/g, "θ"],
      [/\\iota\b/g, "ι"],
      [/\\kappa\b/g, "κ"],
      [/\\lambda\b/g, "λ"],
      [/\\mu\b/g, "μ"],
      [/\\nu\b/g, "ν"],
      [/\\xi\b/g, "ξ"],
      [/\\pi\b/g, "π"],
      [/\\rho\b/g, "ρ"],
      [/\\sigma\b/g, "σ"],
      [/\\tau\b/g, "τ"],
      [/\\varphi\b|\\phi\b/g, "φ"],
      [/\\chi\b/g, "χ"],
      [/\\psi\b/g, "ψ"],
      [/\\omega\b/g, "ω"],
      [/\\Gamma\b/g, "Γ"],
      [/\\Delta\b/g, "Δ"],
      [/\\Theta\b/g, "Θ"],
      [/\\Lambda\b/g, "Λ"],
      [/\\Pi\b/g, "Π"],
      [/\\Sigma\b/g, "Σ"],
      [/\\Phi\b/g, "Φ"],
      [/\\Psi\b/g, "Ψ"],
      [/\\Omega\b/g, "Ω"],
      [/\\dagger\b/g, "†"],
      [/\\ddagger\b/g, "‡"],
      [/\\leq\b|\\le\b/g, "≤"],
      [/\\geq\b|\\ge\b/g, "≥"],
      [/\\approx\b/g, "≈"],
      [/\\neq\b|\\ne\b/g, "≠"],
      [/\\equiv\b/g, "≡"],
      [/\\propto\b/g, "∝"],
      [/\\sim\b/g, "~"],
      [/\\infty\b/g, "∞"],
      [/\\partial\b/g, "∂"],
      [/\\AA\b/g, "Å"],
      [/\\circ\b|\\degree\b/g, "°"],
      [/\\left\b|\\right\b/g, ""],
      [/\\(?:quad|qquad)\b/g, " "],
      [/\\[,;:!]/g, ""],
      [/\\([%&_#{}])/g, "$1"],
    ];
    for (const [re, rep] of cmdMap) {
      s = s.replace(re, rep);
    }

    // Convert superscripts and subscripts into <sup>/<sub>
    s = s.replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>");
    s = s.replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>");
    s = s.replace(/\^([0-9+\-†‡*,A-Za-z])/g, "<sup>$1</sup>");
    s = s.replace(/_([0-9A-Za-z]+)/g, "<sub>$1</sub>");

    // Clean leftover empty braces and redundant spaces
    s = s.replace(/\{\}/g, "").replace(/[ \t]{2,}/g, " ").trim();
    return s;
  }

  /**
   * Normalize accidental raw LaTeX block/inline formulas ($$...$$, $...$) into crisp Unicode / <sup> / <sub> before DOM tokenization.
   */
  function normalizeInlineSymbols(rawText) {
    let s = String(rawText || "").replace(/[\ue000-\uf8ff\ufffd]/g, "");
    // 1. Display math blocks $$...$$ (single or multi-line)
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, inner) => convertLatexMathExpr(inner));
    // 2. Bracketed math \[...\] and \(...\)
    s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, inner) => convertLatexMathExpr(inner));
    s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_, inner) => convertLatexMathExpr(inner));
    // 3. Inline math $...$ (avoid matching currency like "$100 to $200" by requiring LaTeX/math syntax or single token)
    s = s.replace(/\$([^$\n]{1,300}?)\$/g, (full, inner) => {
      if (/[\\^_{}]|^[A-Za-z0-9α-ωΑ-Ω+\-*/=<>≤≥±×·~]+$/.test(inner.trim())) {
        return convertLatexMathExpr(inner);
      }
      return full;
    });
    return s;
  }

  /**
   * Tokenize translated prose / AI Q&A text into structured DOM tokens so HTML tags
   * (<sup>, <sub>, <i>, <em>, <b>, <strong>, <code>), Markdown (**bold**, *italic*, `code`),
   * Figure references, and Literature citations render cleanly with zero raw markup or PUA garble (XSS-safe).
   */
  function tokenizeSidebarProse(rawText) {
    const clean = normalizeInlineSymbols(rawText);
    const tokens = [];
    // Order matters: HTML tags & Markdown spans first, then Figure refs, then Literature citations
    const combinedRe =
      /(<(sup|sub|i|em|b|strong|code)>([\s\S]{1,160}?)<\/\2>)|(\*\*((?:(?!\*\*)[^\n]){1,240}?(?:\*(?=\*\*))?)\*\*)|(`([^`\n]{1,120}?)`)|((?<![A-Za-z0-9*])\*([^*\n]{1,120}?)\*(?![A-Za-z0-9*]))|(\b(?:(?:Extended\s+Data|Ext\.?\s*Data|Supplementary|Supplemental|Suppl\.?)\s+)?(?:Figures?|Figs?\.?)\s*S?\d+[A-Za-z]?(?:(?:\s*[-–—,~]\s*|\s*,\s*(?:and|&)\s+|\s+(?:and|&|和|与)\s+)(?:S?\d+[A-Za-z]|[A-Za-z]))*\b|(?:延伸数据图|补充图|附图|图)\s*S?\d+[A-Za-z]?(?:(?:\s*[-–—,~、]\s*|\s*(?:和|与)\s*)(?:S?\d+[A-Za-z]|[A-Za-z]))*)|(\[\s*\d+(?:\s*[-–—,;\s]+\d+)*\s*\]|[（(][^（）()]{2,90}?(?:et\s+al\.?|等人|\b(?:19|20)\d{2}[a-z]?)[^（）()]{0,60}?[）)])/gi;

    let lastIdx = 0;
    let m;
    while ((m = combinedRe.exec(clean)) !== null) {
      if (m.index > lastIdx) {
        tokens.push({ type: "text", value: clean.slice(lastIdx, m.index) });
      }
      if (m[1]) {
        const tag = m[2].toLowerCase();
        const mapped = tag === "i" ? "em" : tag === "b" ? "strong" : tag;
        tokens.push({ type: mapped, value: m[3] });
      } else if (m[4]) {
        tokens.push({ type: "strong", value: m[5] });
      } else if (m[6]) {
        tokens.push({ type: "code", value: m[7] });
      } else if (m[8]) {
        // Avoid turning "*P < 0.05" or lone leading asterisk into italic
        const inner = m[9];
        if (/^\s|\s$/.test(inner)) {
          tokens.push({ type: "text", value: m[8] });
        } else {
          tokens.push({ type: "em", value: inner });
        }
      } else if (m[10]) {
        tokens.push({ type: "figref", value: m[10] });
      } else if (m[11]) {
        tokens.push({ type: "citeref", value: m[11] });
      }
      lastIdx = combinedRe.lastIndex;
    }
    if (lastIdx < clean.length) {
      tokens.push({ type: "text", value: clean.slice(lastIdx) });
    }
    return tokens;
  }

  function isReferenceParagraph(p) {
    if (!p) return false;
    const sec = String(p.section || "");
    if (/^(?:references?|bibliography|literature\s+cited|works\s+cited|参考文献)$/i.test(sec.trim())) {
      return true;
    }
    const en = String(p.en || "").trim();
    if (/^\d{1,3}\.\s+[A-Z][a-z]+,\s+[A-Z]\./.test(en)) return true;
    return false;
  }

  function appendFormattedProse(doc, targetEl, rawText, depth = 0) {
    const tokens = tokenizeSidebarProse(rawText);
    for (const tok of tokens) {
      if (tok.type === "text") {
        targetEl.appendChild(doc.createTextNode(tok.value));
      } else if (tok.type === "sup" || tok.type === "sub" || tok.type === "code") {
        // Allow nested <sup>/<sub> inside <code> (e.g. `ATFS-1<sup>1–100</sup>::GFP`)
        if (tok.type === "code" && depth < 2 && /<(?:sup|sub)>/i.test(tok.value)) {
          const node = el(doc, "code", {});
          appendFormattedProse(doc, node, tok.value, depth + 1);
          targetEl.appendChild(node);
        } else {
          targetEl.appendChild(el(doc, tok.type, {}, tok.value));
        }
      } else if (tok.type === "strong" || tok.type === "em") {
        const node = el(doc, tok.type, {});
        if (depth < 2) {
          appendFormattedProse(doc, node, tok.value, depth + 1);
        } else {
          node.textContent = tok.value;
        }
        targetEl.appendChild(node);
      } else if (tok.type === "figref") {
        targetEl.appendChild(el(doc, "span", { className: "ag-inline-figref", title: "图片引用" }, tok.value));
      } else if (tok.type === "citeref") {
        targetEl.appendChild(el(doc, "span", { className: "ag-inline-citeref", title: "参考文献引用" }, tok.value));
      }
    }
  }

  /**
   * Parse a GFM Markdown table starting at `startIdx` in `lines`.
   * Returns `{ headers, alignments, rows, nextIdx }` or `null` if not a valid table.
   */
  function parseMarkdownTableBlock(lines, startIdx) {
    if (!Array.isArray(lines) || startIdx + 1 >= lines.length) return null;
    const headerLine = String(lines[startIdx] || "").trim();
    const delimLine = String(lines[startIdx + 1] || "").trim();
    if (!headerLine.includes("|") || !delimLine.includes("|")) return null;

    const splitCells = (line) => {
      let s = line.trim();
      if (s.startsWith("|")) s = s.slice(1);
      if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
      const cells = [];
      let cur = "";
      for (let i = 0; i < s.length; i++) {
        if (s[i] === "\\" && s[i + 1] === "|") {
          cur += "|";
          i++;
        } else if (s[i] === "|") {
          cells.push(cur.trim());
          cur = "";
        } else {
          cur += s[i];
        }
      }
      cells.push(cur.trim());
      return cells;
    };

    const delimCells = splitCells(delimLine);
    if (delimCells.length < 2) return null;
    if (!delimCells.every((c) => /^:?-{2,}:?$/.test(c))) return null;

    const headers = splitCells(headerLine);
    if (headers.length < 2) return null;

    const colCount = Math.max(headers.length, delimCells.length);
    const alignments = Array.from({ length: colCount }, (_, ci) => {
      const d = delimCells[ci] || "---";
      if (d.startsWith(":") && d.endsWith(":")) return "center";
      if (d.endsWith(":")) return "right";
      return "left";
    });

    const rows = [];
    let idx = startIdx + 2;
    while (idx < lines.length) {
      const rowLine = String(lines[idx] || "").trim();
      if (!rowLine || !rowLine.includes("|")) break;
      if (/^[-*_]{3,}$/.test(rowLine)) break;
      const cells = splitCells(rowLine);
      if (cells.length === 1 && !cells[0]) break;
      while (cells.length < colCount) cells.push("");
      rows.push(cells.slice(0, colCount));
      idx++;
    }

    while (headers.length < colCount) headers.push("");
    return { headers: headers.slice(0, colCount), alignments, rows, nextIdx: idx };
  }

  /**
   * Render multi-line Markdown / academic AI answers (headings, GFM tables, horizontal rules,
   * bullet/numbered lists, paragraphs, bold, italic gene names, inline code, sup/sub, Figure refs)
   * into clean XSS-safe XHTML DOM nodes.
   */
  function renderRichMarkdownInto(doc, container, rawText) {
    const normalized = normalizeInlineSymbols(String(rawText || "").replace(/\r\n/g, "\n"));
    const lines = normalized.split("\n");
    let currentList = null;
    let currentListType = null;

    const flushList = () => {
      if (currentList) {
        container.appendChild(currentList);
        currentList = null;
        currentListType = null;
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        flushList();
        continue;
      }

      // GFM Markdown table block (scrollable native HTML <table> so multi-column tables stay crisp in narrow sidebar)
      const tbl = parseMarkdownTableBlock(lines, i);
      if (tbl) {
        flushList();
        const wrap = el(doc, "div", { className: "ag-md-table-wrap" });
        const table = el(doc, "table", { className: "ag-md-table" });
        const thead = el(doc, "thead", {});
        const headTr = el(doc, "tr", {});
        tbl.headers.forEach((hText, ci) => {
          const th = el(doc, "th", { style: `text-align:${tbl.alignments[ci] || "left"};` });
          appendFormattedProse(doc, th, hText);
          headTr.appendChild(th);
        });
        thead.appendChild(headTr);
        table.appendChild(thead);

        if (tbl.rows.length > 0) {
          const tbody = el(doc, "tbody", {});
          for (const row of tbl.rows) {
            const tr = el(doc, "tr", {});
            row.forEach((cellText, ci) => {
              const td = el(doc, "td", { style: `text-align:${tbl.alignments[ci] || "left"};` });
              appendFormattedProse(doc, td, cellText);
              tr.appendChild(td);
            });
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
        }
        wrap.appendChild(table);
        container.appendChild(wrap);
        i = tbl.nextIdx - 1;
        continue;
      }

      // Standalone horizontal divider (--- / ***)
      if (/^[-*_]{3,}$/.test(trimmed)) {
        flushList();
        container.appendChild(el(doc, "hr", { className: "ag-md-hr" }));
        continue;
      }

      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        flushList();
        const hTag = headingMatch[1].length <= 2 ? "h4" : "h5";
        const hEl = el(doc, hTag, { className: "ag-md-h" });
        appendFormattedProse(doc, hEl, headingMatch[2]);
        container.appendChild(hEl);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (currentListType !== "ul") {
          flushList();
          currentList = el(doc, "ul", { className: "ag-md-list" });
          currentListType = "ul";
        }
        const li = el(doc, "li", {});
        appendFormattedProse(doc, li, ulMatch[1]);
        currentList.appendChild(li);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (currentListType !== "ol") {
          flushList();
          currentList = el(doc, "ol", { className: "ag-md-list" });
          currentListType = "ol";
        }
        const li = el(doc, "li", {});
        appendFormattedProse(doc, li, olMatch[1]);
        currentList.appendChild(li);
        continue;
      }
      flushList();
      const pEl = el(doc, "p", { className: "ag-md-p" });
      appendFormattedProse(doc, pEl, trimmed);
      container.appendChild(pEl);
    }
    flushList();
  }

  function el(doc, tag, attrs = {}, text = "") {
    const node = doc.createElementNS ? doc.createElementNS(XHTML_NS, tag) : doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "className") node.className = v;
      else if (k === "style") node.style.cssText = v;
      else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (text) node.textContent = text;
    return node;
  }

  function getSidebarCssHref() {
    const base = NS.chromeURI || (NS.rootURI || "") + "chrome/content/";
    return `${base}sidebar.css?v=${encodeURIComponent(NS.version || CSS_VERSION)}`;
  }

  function injectStyles(doc, body) {
    if (!doc) return;
    const href = getSidebarCssHref();
    const existing = doc.getElementById("ag-sidebar-style");
    if (!existing) {
      const link = doc.createElementNS ? doc.createElementNS(XHTML_NS, "link") : doc.createElement("link");
      link.id = "ag-sidebar-style";
      link.setAttribute("rel", "stylesheet");
      link.setAttribute("href", href);
      (doc.head || doc.documentElement).appendChild(link);
    } else if (existing.getAttribute("href") !== href) {
      existing.setAttribute("href", href);
    }
    // Also inject inside shadow root if Zotero mounts `body` inside a shadow root
    if (body && body.getRootNode) {
      const rootNode = body.getRootNode();
      if (rootNode && rootNode !== doc && rootNode.querySelector) {
        const sExisting = rootNode.querySelector("#ag-sidebar-style-shadow");
        if (!sExisting) {
          const slink = doc.createElementNS ? doc.createElementNS(XHTML_NS, "link") : doc.createElement("link");
          slink.id = "ag-sidebar-style-shadow";
          slink.setAttribute("rel", "stylesheet");
          slink.setAttribute("href", href);
          rootNode.appendChild(slink);
        } else if (sExisting.getAttribute("href") !== href) {
          sExisting.setAttribute("href", href);
        }
      }
    }
  }

  function resolveRegularParent(item) {
    if (!item) return null;
    if (item.isAttachment && item.isAttachment() && item.parentItemID) {
      return Zotero.Items.get(item.parentItemID) || item;
    }
    if (item.isNote && item.isNote() && item.parentItemID) {
      return Zotero.Items.get(item.parentItemID) || item;
    }
    return item;
  }

  function pruneDisconnectedPanes() {
    for (const [bodyEl] of mountedPanes.entries()) {
      if (!bodyEl || !bodyEl.isConnected) {
        mountedPanes.delete(bodyEl);
      }
    }
  }

  /**
   * Compute the true visible sidebar width by finding the narrowest enclosing
   * ancestor viewport (ignoring stretched inner XUL boxes and outer whole-window containers).
   */
  function computeClampedSidebarWidth(ancestorWidths, paddingPx = 18) {
    let minW = Infinity;
    for (const raw of ancestorWidths || []) {
      const w = Math.floor(Number(raw) || 0);
      if (w >= 180 && w < minW) {
        minW = w;
      }
    }
    if (!Number.isFinite(minW)) return 0;
    return Math.max(160, minW - paddingPx);
  }

  function bindResponsiveWidthClamp(body, container) {
    if (!body || !container) return;
    const collectAncestors = () => {
      const nodes = [];
      let cur = body;
      for (let i = 0; i < 8 && cur; i++) {
        nodes.push(cur);
        cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      }
      return nodes;
    };

    const applyWidth = () => {
      if (!container.isConnected) return;
      const ancestors = collectAncestors();
      const widths = ancestors.map((n) => (n && typeof n.clientWidth === "number" ? n.clientWidth : 0));
      const target = computeClampedSidebarWidth(widths, 18);
      if (target > 0) {
        container.style.width = target + "px";
        container.style.maxWidth = target + "px";
      }
    };

    applyWidth();
    const win = body.ownerDocument && body.ownerDocument.defaultView;
    const RO = (win && win.ResizeObserver) || (typeof ResizeObserver !== "undefined" ? ResizeObserver : null);
    if (RO && !body._agResizeObserver) {
      try {
        const ro = new RO(() => applyWidth());
        const ancestors = collectAncestors();
        for (const n of ancestors) {
          if (n && n !== container) {
            try {
              ro.observe(n);
            } catch (_e) {
              // ignore unobservable shadow/root nodes
            }
          }
        }
        body._agResizeObserver = ro;
      } catch (_e) {
        // ignore
      }
    }
    if (typeof setTimeout === "function") {
      setTimeout(applyWidth, 50);
    }
  }

  function disconnectWidthClamp(body) {
    if (body && body._agResizeObserver) {
      try {
        body._agResizeObserver.disconnect();
      } catch (_e) {
        // ignore
      }
      body._agResizeObserver = null;
    }
  }

  async function renderIntoPane(paneInfo) {
    const { body, doc } = paneInfo;
    if (!body || !doc || !body.isConnected) return;

    const seq = (paneInfo._renderSeq = (paneInfo._renderSeq || 0) + 1);
    const parentItem = resolveRegularParent(paneInfo.item) || uiState.currentParentItem;

    try {
      injectStyles(doc, body);
      // Build entire UI inside a detached fragment and swap atomically so concurrent renders never duplicate DOM!
      const frag = doc.createDocumentFragment();

      if (!parentItem) {
        frag.appendChild(el(doc, "div", { className: "ag-empty" }, "请选中或打开一篇文献以启用 Antigravity 助手。"));
      } else {
        // Top paper badge
        const title = (parentItem.getField && parentItem.getField("title")) || "当前文献";
        const settings = NS.Config.loadSettings();
        const activeProv = NS.Config.getProvider(settings, settings.activeChatProviderId);

        const header = el(doc, "div", { className: "ag-top-bar" });
        header.appendChild(el(doc, "div", { className: "ag-paper-title", title }, title));
        header.appendChild(
          el(
            doc,
            "div",
            { className: "ag-model-pill" },
            `AI：${activeProv.name} / ${settings.activeChatModel || activeProv.selectedModel || "default"}`
          )
        );
        frag.appendChild(header);

        // 3-Tab Switcher
        const tabBar = el(doc, "div", { className: "ag-tabs" });
        const tabs = [
          { id: "translation", label: "对照译文" },
          { id: "qa", label: "AI 文献问答" },
          { id: "image-note", label: "图片笔记" },
        ];
        for (const t of tabs) {
          const btn = el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-tab-btn" + (uiState.activeTab === t.id ? " active" : ""),
              onClick: () => {
                uiState.activeTab = t.id;
                renderCurrentView();
              },
            },
            t.label
          );
          tabBar.appendChild(btn);
        }
        frag.appendChild(tabBar);

        // Active tab body
        const panel = el(doc, "div", { className: "ag-panel" });
        frag.appendChild(panel);

        if (uiState.activeTab === "translation") {
          await renderTranslationTab(doc, panel, parentItem);
        } else if (uiState.activeTab === "qa") {
          await renderQATab(doc, panel, parentItem);
        } else {
          await renderImageNoteTab(doc, panel, parentItem);
        }
      }

      // Guard against stale async render completing after a newer render started
      if (paneInfo._renderSeq !== seq || !body.isConnected) return;

      let container = body.querySelector ? body.querySelector(".ag-root") : null;
      const prevChatList = container && container.querySelector ? container.querySelector(".ag-chat-list") : null;
      const prevTransList = container && container.querySelector ? container.querySelector(".ag-trans-list") : null;
      const prevChatScrollTop = prevChatList ? prevChatList.scrollTop : 0;
      const prevTransScrollTop = prevTransList ? prevTransList.scrollTop : 0;

      if (body && body.style) {
        body.style.width = "100%";
        body.style.minWidth = "0";
        body.style.maxWidth = "100%";
        body.style.boxSizing = "border-box";
        body.style.overflowX = "hidden";
      }
      if (!container) {
        container = el(doc, "div", { className: "ag-root" });
        body.appendChild(container);
      }
      container.replaceChildren(frag);
      bindResponsiveWidthClamp(body, container);

      // Restore scroll position or smoothly land directly on the newly received Q&A reply (never jump to top!)
      if (uiState.activeTab === "qa") {
        const newChatList = container.querySelector ? container.querySelector(".ag-chat-list") : null;
        if (newChatList) {
          const applyQAScroll = () => {
            if (!newChatList.isConnected) return;
            if (uiState.scrollQAToLatest) {
              const cards = newChatList.querySelectorAll(".ag-qa-card");
              const lastCard = cards.length > 0 ? cards[cards.length - 1] : null;
              if (lastCard) {
                // Land right at the top of the latest reply card so user reads the new answer immediately
                newChatList.scrollTop = Math.max(0, lastCard.offsetTop - newChatList.offsetTop - 4);
                try {
                  if (typeof lastCard.scrollIntoView === "function") {
                    lastCard.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }
                } catch (_scErr) {
                  // ignore
                }
              } else {
                newChatList.scrollTop = newChatList.scrollHeight;
              }
            } else if (prevChatScrollTop > 0) {
              newChatList.scrollTop = prevChatScrollTop;
            }
          };
          applyQAScroll();
          if (typeof setTimeout === "function") {
            setTimeout(applyQAScroll, 35);
          }
        }
      } else if (uiState.activeTab === "translation" && prevTransScrollTop > 0) {
        const newTransList = container.querySelector ? container.querySelector(".ag-trans-list") : null;
        if (newTransList) newTransList.scrollTop = prevTransScrollTop;
      }
    } catch (err) {
      if (typeof Zotero !== "undefined" && Zotero.logError) Zotero.logError(err);
      try {
        const errBox = el(
          doc,
          "div",
          { className: "ag-status", style: "color:#b91c1c;border-color:#ef4444;background:rgba(239,68,68,0.1);" },
          "Antigravity 边栏渲染异常：" + (err && err.message ? err.message : String(err))
        );
        body.appendChild(errBox);
      } catch (_e2) {
        // ignore
      }
    }
  }

  async function renderCurrentView() {
    pruneDisconnectedPanes();
    const shouldClearQAScroll = uiState.scrollQAToLatest;
    for (const paneInfo of mountedPanes.values()) {
      await renderIntoPane(paneInfo);
    }
    if (shouldClearQAScroll) {
      if (typeof setTimeout === "function") {
        setTimeout(() => {
          uiState.scrollQAToLatest = false;
        }, 120);
      } else {
        uiState.scrollQAToLatest = false;
      }
    }
  }

  // ===========================================================================
  // TAB 1: Translation Side-by-Side Viewer
  // ===========================================================================

  async function renderTranslationTab(doc, panel, parentItem) {
    const settings = NS.Config.loadSettings();
    const paperKey = parentItem.key;

    // Resolve all PDF attachments under this item so user can translate Main Paper & Extended Data separately!
    const pdfList = NS.Translator.listPdfAttachments(parentItem);
    let activePdfKey = uiState.selectedPdfKey;
    if (!activePdfKey || !pdfList.some((a) => a.key === activePdfKey)) {
      activePdfKey = pdfList.length > 0 ? pdfList[0].key : null;
      uiState.selectedPdfKey = activePdfKey;
    }

    // Action bar: PDF file selector (when item has PDFs) + preset selector + translate buttons
    const controls = el(doc, "div", { className: "ag-controls" });

    if (pdfList.length > 0) {
      const pdfSel = el(doc, "select", {
        className: "ag-select",
        title: "选择该条目下要翻译或对照查看的具体 PDF 文件（如正文 / Extended Data）",
      });
      for (const att of pdfList) {
        const translated = await NS.MemoryManager.hasAlignment(paperKey, att.key);
        const name = NS.Translator.getAttachmentDisplayName(att);
        const opt = el(
          doc,
          "option",
          { value: att.key },
          `${pdfList.length > 1 ? "文件：" : ""}${name}（${translated ? "✓ 已译" : "未译"}）`
        );
        if (att.key === activePdfKey) opt.selected = true;
        pdfSel.appendChild(opt);
      }
      pdfSel.addEventListener("change", () => {
        uiState.selectedPdfKey = pdfSel.value || null;
        uiState.pendingExtraction = null;
        uiState.lastLookupHit = null;
        uiState.scrollToPage = null;
        renderCurrentView();
      });
      controls.appendChild(pdfSel);
    }

    const presetSel = el(doc, "select", { className: "ag-select" });
    for (const preset of settings.presets) {
      const opt = el(doc, "option", { value: preset.id }, preset.name);
      if (preset.id === settings.activePresetId) opt.selected = true;
      presetSel.appendChild(opt);
    }
    controls.appendChild(presetSel);

    const btnRow = el(doc, "div", { className: "ag-btn-row" });
    const translateBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          if (uiState.translating) return;
          uiState.translating = true;
          translateBtn.disabled = true;
          statusBar.style.display = "block";
          statusBar.textContent = "正在启动所选 PDF 的全文整体翻译...";
          try {
            await NS.Translator.translatePaperItem(parentItem, {
              presetId: presetSel.value,
              pdfAttachmentKey: uiState.selectedPdfKey,
              onProgress: (msg) => {
                statusBar.textContent = msg;
              },
            });
            await renderCurrentView();
          } catch (err) {
            statusBar.textContent = "翻译失败：" + (err && err.message ? err.message : String(err));
          } finally {
            uiState.translating = false;
            translateBtn.disabled = false;
          }
        },
      },
      uiState.translating ? "翻译进行中..." : pdfList.length > 1 ? "翻译所选文件" : "一键翻译全文"
    );
    if (uiState.translating) translateBtn.disabled = true;
    btnRow.appendChild(translateBtn);

    // Pre-translation extract & inspect button (check cleaned paragraphs before calling AI)
    const previewBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn",
        onClick: async () => {
          if (uiState.extracting || uiState.translating) return;
          uiState.extracting = true;
          previewBtn.disabled = true;
          statusBar.style.display = "block";
          statusBar.textContent = "正在提取并自动清洗所选 PDF 的待翻译文段（不消耗 AI）...";
          try {
            const extracted = await NS.Translator.extractPaperForReview(parentItem, {
              presetId: presetSel.value,
              pdfAttachmentKey: uiState.selectedPdfKey,
            });
            uiState.pendingExtraction = { paperKey, pdfKey: uiState.selectedPdfKey, extracted };
            await renderCurrentView();
          } catch (err) {
            statusBar.textContent = "提取失败：" + (err && err.message ? err.message : String(err));
          } finally {
            uiState.extracting = false;
            previewBtn.disabled = false;
          }
        },
      },
      uiState.extracting ? "提取中..." : "先提取检查文段"
    );
    btnRow.appendChild(previewBtn);

    const existingAtt = NS.Translator.findExistingTranslationAttachment(parentItem, uiState.selectedPdfKey);
    if (existingAtt) {
      btnRow.appendChild(
        el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-btn",
            onClick: () => {
              if (Zotero.Reader && Zotero.Reader.open) {
                Zotero.Reader.open(existingAtt.id);
              }
            },
          },
          "打开含图译文附件"
        )
      );
      const rerenderBtn = el(
        doc,
        "button",
        {
          type: "button",
          className: "ag-btn",
          title: "利用本地缓存秒级重新渲染含图译文 HTML（应用最新斜体/富文本与原版排版修复，不消耗 AI）",
          onClick: async () => {
            rerenderBtn.disabled = true;
            statusBar.style.display = "block";
            statusBar.textContent = "正在用最新渲染器免 AI 重建含图译文 HTML 附件...";
            try {
              const res = await NS.Translator.rerenderTranslationAttachment(parentItem, {
                pdfAttachmentKey: uiState.selectedPdfKey,
              });
              statusBar.textContent = "✓ 已免 AI 刷新译文 HTML 附件（已清除旧版星号并应用最新排版）！";
              if (res && res.attachment && Zotero.Reader && Zotero.Reader.open) {
                Zotero.Reader.open(res.attachment.id);
              }
              await renderCurrentView();
            } catch (err) {
              statusBar.textContent = "刷新失败：" + (err && err.message ? err.message : String(err));
            } finally {
              rerenderBtn.disabled = false;
            }
          },
        },
        "刷新译文排版(免AI)"
      );
      btnRow.appendChild(rerenderBtn);

      const recropBtn = el(
        doc,
        "button",
        {
          type: "button",
          className: "ag-btn",
          title: "仅用最新裁剪引擎重新提取原 PDF 高清插图并自动纠正图表分栏排版，完全不消耗 AI 额度（约 2 秒）",
          onClick: async () => {
            recropBtn.disabled = true;
            statusBar.style.display = "block";
            statusBar.textContent = "正在仅重新裁剪原 PDF 高清插图并重建图表排版（免 AI）...";
            try {
              const res = await NS.Translator.recropFiguresOnly(parentItem, {
                pdfAttachmentKey: uiState.selectedPdfKey,
              });
              statusBar.textContent = `✓ 已重新裁剪并回填 ${res.figureCount || 0} 张高清插图（免 AI）！`;
              if (res && res.attachment && Zotero.Reader && Zotero.Reader.open) {
                Zotero.Reader.open(res.attachment.id);
              }
              await renderCurrentView();
            } catch (err) {
              statusBar.textContent = "重裁插图失败：" + (err && err.message ? err.message : String(err));
            } finally {
              recropBtn.disabled = false;
            }
          },
        },
        "仅重裁插图(免AI)"
      );
      btnRow.appendChild(recropBtn);
    }
    controls.appendChild(btnRow);

    const statusBar = el(doc, "div", { className: "ag-status", style: "display:none;" });
    controls.appendChild(statusBar);
    panel.appendChild(controls);

    // If user requested Pre-Translation Extraction Inspection, render interactive review panel FIRST!
    if (
      uiState.pendingExtraction &&
      uiState.pendingExtraction.paperKey === paperKey &&
      (!uiState.pendingExtraction.pdfKey || uiState.pendingExtraction.pdfKey === uiState.selectedPdfKey)
    ) {
      const ext = uiState.pendingExtraction.extracted;
      const rep = ext.parsed.extractionReport || {};
      const lp = ext.parsed.layoutProfile || {};
      const ab = ext.parsed.articleBoundary || {};
      const layoutLabel = lp.layoutLabel || rep.layoutLabel || "单栏排版";
      const batches = NS.Translator.buildHolisticBatches(ext.parsed.paragraphs, Number(settings.maxChunkChars || 95000));
      const boundaryNotes = [];
      if (ab.trimmedBeforeTitleCount > 0) boundaryNotes.push(`标题前相邻文章 ${ab.trimmedBeforeTitleCount} 段`);
      if (ab.trimmedAfterArticle) boundaryNotes.push(`引用后相邻文章（第 ${ab.stoppedAtPage || "?"} 页截断）`);
      const boundaryLine = boundaryNotes.length > 0 ? `\n• 杂志排版边界隔离：已剔除 ${boundaryNotes.join("、")}` : "";

      const reviewCard = el(doc, "div", { className: "ag-summary-card" });
      reviewCard.appendChild(el(doc, "h4", {}, "译前排版识别与文段清洗检查（确认无误后再调用 AI）"));
      reviewCard.appendChild(
        el(
          doc,
          "div",
          { className: "ag-pre-wrap", style: "font-size:11.5px;margin-bottom:8px;" },
          `• 自动识别原文排版：${layoutLabel}（译文附件将按原版页码、分栏与图表原位镜像输出）\n` +
            `• 保留纯净段落：${ext.parsed.paragraphs.length} 段（约 ${ext.parsed.totalChars} 字符）\n` +
            `• 已自动剔除：图内文字 ${rep.removedFigureText || 0} 处 · 页眉/脚注 ${rep.removedHeaderFooter || 0} 处 · 噪点 ${rep.removedNoiseFragments || 0} 处${boundaryLine}\n` +
            `• 自动合并跨栏断段：${rep.mergedContinuations || 0} 处\n` +
            `• 识别论文插图：主图 ${rep.mainFigures || 0} 张 · 附图 ${rep.extendedFigures || 0} 张（保持原文原始位置）\n` +
            `• 预计翻译批次数：${batches.length} 批${batches.length === 1 ? "（整篇一次性翻译，不拆分）" : ""}`
        )
      );

      const reviewBtns = el(doc, "div", { className: "ag-btn-row", style: "margin-bottom:8px;" });
      const confirmBtn = el(
        doc,
        "button",
        {
          type: "button",
          className: "ag-btn ag-btn-primary",
          onClick: async () => {
            if (uiState.translating) return;
            uiState.translating = true;
            confirmBtn.disabled = true;
            statusBar.style.display = "block";
            statusBar.textContent = "已确认文段，正在开始整篇翻译...";
            try {
              await NS.Translator.translatePaperItem(parentItem, {
                presetId: presetSel.value,
                extracted: ext,
                onProgress: (msg) => {
                  statusBar.textContent = msg;
                },
              });
              uiState.pendingExtraction = null;
              await renderCurrentView();
            } catch (err) {
              statusBar.textContent = "翻译失败：" + (err && err.message ? err.message : String(err));
            } finally {
              uiState.translating = false;
              confirmBtn.disabled = false;
            }
          },
        },
        "确认无误，开始翻译"
      );
      reviewBtns.appendChild(confirmBtn);
      reviewBtns.appendChild(
        el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-btn",
            onClick: () => {
              uiState.pendingExtraction = null;
              renderCurrentView();
            },
          },
          "关闭检查"
        )
      );
      reviewCard.appendChild(reviewBtns);

      const previewList = el(doc, "div", { className: "ag-trans-list", style: "max-height:42vh;" });
      ext.parsed.paragraphs.forEach((p, idx) => {
        const row = el(doc, "div", { className: "ag-trans-item" });
        const head = el(doc, "div", { className: "ag-trans-meta", style: "margin-top:0;justify-content:space-between;" });
        const badge = p.isHeading ? "标题" : p.isCaption ? `图注 ${p.figureLabel || ""}` : "正文";
        const colMap = {
          left: "左栏",
          right: "右栏",
          "col-1": "第1栏",
          "col-2": "第2栏",
          "col-3": "第3栏",
          "col-1-2": "1+2跨栏",
          "col-2-3": "2+3跨栏",
          full: "通栏",
        };
        const colLabel = colMap[p.column] || "通栏";
        head.appendChild(el(doc, "span", {}, `${p.id} · p.${p.page} · ${colLabel} · ${badge}`));
        head.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-link-btn",
              onClick: () => {
                ext.parsed.paragraphs.splice(idx, 1);
                ext.parsed.totalChars = ext.parsed.paragraphs.reduce((a, x) => a + (x.text || "").length, 0);
                renderCurrentView();
              },
            },
            "× 剔除此段"
          )
        );
        row.appendChild(head);
        row.appendChild(
          el(
            doc,
            "div",
            { style: "font-size:11.5px;margin-top:3px;opacity:0.9;" },
            (p.text || "").slice(0, 220) + ((p.text || "").length > 220 ? "…" : "")
          )
        );
        previewList.appendChild(row);
      });
      reviewCard.appendChild(previewList);
      panel.appendChild(reviewCard);
      return;
    }

    const alignment = await NS.MemoryManager.loadAlignment(paperKey, uiState.selectedPdfKey);
    if (!alignment) {
      panel.appendChild(
        el(
          doc,
          "div",
          { className: "ag-hint-card" },
          "尚未翻译本文献。你可以：\n• 点击「先提取检查文段」核验清洗后的正文再翻译\n• 或直接点击「一键翻译全文」\n\n边栏对照模式仅展示纯净中文文字（不放图片），方便在左侧看原 PDF 图表、右侧高效对照中文译文！"
        )
      );
      return;
    }

    // Highlight banner if triggered by PDF selection lookup
    if (uiState.lastLookupHit && uiState.lastLookupHit.paperKey === paperKey) {
      const hit = uiState.lastLookupHit.hit;
      const banner = el(doc, "div", { className: "ag-lookup-banner" });
      banner.appendChild(
        el(
          doc,
          "div",
          { className: "ag-lookup-title" },
          `本地选中对照（${hit.direction === "zh->en" ? "中→英" : "英→中"}${hit.page ? ` · p.${hit.page}` : ""}）`
        )
      );
      banner.appendChild(
        el(
          doc,
          "div",
          { className: "ag-lookup-text" },
          hit.direction === "zh->en" ? hit.fullOriginal : hit.fullTranslation
        )
      );
      panel.appendChild(banner);
    }

    // Pure-text mode bar: search + quick page filter/jump (NO images in sidebar for clean side-by-side PDF reading!)
    const filterRow = el(doc, "div", { className: "ag-btn-row" });
    const searchInput = el(doc, "input", {
      type: "search",
      className: "ag-input",
      style: "flex:1;",
      placeholder: "筛选纯文字译文/英文关键词...",
    });
    const pageSet = Array.from(new Set((alignment.paragraphs || []).map((p) => p.page).filter(Boolean))).sort(
      (a, b) => a - b
    );
    const pageSel = el(doc, "select", { className: "ag-select ag-select-sm", style: "width:auto;min-width:74px;" });
    pageSel.appendChild(el(doc, "option", { value: "" }, "全部页"));
    for (const pg of pageSet) {
      const opt = el(doc, "option", { value: String(pg) }, `第 ${pg} 页`);
      if (uiState.scrollToPage && Number(uiState.scrollToPage) === pg) opt.selected = true;
      pageSel.appendChild(opt);
    }
    filterRow.appendChild(searchInput);
    filterRow.appendChild(pageSel);
    panel.appendChild(filterRow);

    // Compact color legend + per-paragraph sentence integrity badge
    const legend = el(doc, "div", { className: "ag-color-legend" });
    legend.appendChild(el(doc, "span", { className: "ag-leg-body" }, "正文"));
    legend.appendChild(el(doc, "span", { className: "ag-inline-figref" }, "图片引用"));
    legend.appendChild(el(doc, "span", { className: "ag-leg-caption" }, "图注"));
    legend.appendChild(el(doc, "span", { className: "ag-inline-citeref" }, "参考文献"));
    if (NS.IntegrityChecker && typeof NS.IntegrityChecker.auditTranslatedParagraphs === "function") {
      const checkBtn = el(
        doc,
        "button",
        {
          type: "button",
          className: "ag-link-btn",
          style: "margin-left:auto;",
          onClick: () => {
            const report = NS.IntegrityChecker.auditTranslatedParagraphs(alignment.paragraphs || []);
            statusBar.style.display = "block";
            if (report.ok) {
              statusBar.textContent = "✓ " + report.summary;
            } else {
              const details = (report.paragraphIssues || [])
                .slice(0, 6)
                .map((x) => `${x.id}(p.${x.page || "?"}): ${x.issues.map((i) => i.message).join("；")}`)
                .join("\n");
              statusBar.textContent = `⚠ ${report.summary}\n${details}\n提示：点击「翻译所选文件」可按新版排版引擎自动合并修复。`;
            }
          },
        },
        "复检断句"
      );
      legend.appendChild(checkBtn);
    }
    panel.appendChild(legend);

    if (alignment.layoutProfile && alignment.layoutProfile.layoutLabel) {
      const ab = alignment.articleBoundary || {};
      const trimTags = [];
      if (alignment.aiFirstPureVisionUsed) {
        trimTags.push("AI 原生全页直译 v3.0");
      } else {
        if (alignment.aiNativeVisionUsed) trimTags.push("AI 原页视觉对照");
        if (alignment.freeFlowMode) trimTags.push("自由长文直译");
      }
      if (alignment.syncedGlobalRules) trimTags.push("已同步全局规则");
      if (Array.isArray(alignment.collectionMemoryNames) && alignment.collectionMemoryNames.length > 0) {
        trimTags.push(`文件夹记忆:${alignment.collectionMemoryNames[0]}`);
      }
      if (ab.trimmedBeforeTitleCount > 0) trimTags.push(`已剔除标题前他文 ${ab.trimmedBeforeTitleCount} 段`);
      if (ab.trimmedAfterArticle) trimTags.push("已截断引用后他文");
      panel.appendChild(
        el(
          doc,
          "div",
          {
            className: "ag-status",
            style: "background:rgba(37,99,235,0.08);border-color:rgba(37,99,235,0.28);color:var(--ag-accent,#1d4ed8);",
          },
          `原版排版识别：${alignment.layoutProfile.layoutLabel}${alignment.preserveOriginalLayout !== false ? "（译文已保持原版排版）" : "（单栏流式）"}${
            trimTags.length > 0 ? " · " + trimTags.join(" / ") : ""
          }`
        )
      );
    }

    if (alignment.integrityReport && alignment.integrityReport.summary) {
      const rep = alignment.integrityReport;
      panel.appendChild(
        el(
          doc,
          "div",
          {
            className: "ag-status",
            style: rep.ok
              ? "background:rgba(16,185,129,0.10);border-color:rgba(16,185,129,0.35);color:#047857;"
              : "background:rgba(245,158,11,0.12);border-color:rgba(245,158,11,0.45);color:#b45309;",
          },
          (rep.ok ? "✓ " : "⚠ ") + rep.summary
        )
      );
    }

    const listEl = el(doc, "div", { className: "ag-trans-list" });
    panel.appendChild(listEl);

    const renderList = (query, pageFilter) => {
      listEl.replaceChildren();
      const q = String(query || "").trim().toLowerCase();
      const pf = pageFilter ? Number(pageFilter) : null;
      const paras = alignment.paragraphs || [];

      for (const p of paras) {
        if (pf && Number(p.page) !== pf) continue;
        if (q && !(p.zh || "").toLowerCase().includes(q) && !(p.en || "").toLowerCase().includes(q)) {
          continue;
        }
        const isRef = isReferenceParagraph(p);
        const card = el(doc, "div", {
          className:
            "ag-trans-item" +
            (p.isHeading ? " is-heading" : "") +
            (p.isCaption ? " is-caption" : "") +
            (isRef ? " is-reference" : ""),
          "data-pid": p.id,
        });

        if (p.isCaption) {
          card.appendChild(el(doc, "div", { className: "ag-caption-badge" }, `图注${p.figureLabel ? " · " + p.figureLabel : ""}`));
        } else if (isRef) {
          card.appendChild(el(doc, "div", { className: "ag-ref-badge" }, "参考文献"));
        }

        // Clean pure-text display with color-coded Figure refs & Literature citations (NO images in sidebar!)
        const zhDiv = el(doc, "div", { className: "ag-trans-zh" });
        appendFormattedProse(doc, zhDiv, p.zh || "");
        card.appendChild(zhDiv);

        const metaRow = el(doc, "div", { className: "ag-trans-meta" });
        const roleTag = p.isCaption && p.figureLabel ? ` · ${p.figureLabel} 图注` : "";
        metaRow.appendChild(el(doc, "span", {}, `${p.id} · p.${p.page || "?"}${roleTag}`));

        const enBox = el(doc, "div", { className: "ag-trans-en", style: "display:none;" }, p.en || "");
        const toggleEnBtn = el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-link-btn",
            onClick: () => {
              const hidden = enBox.style.display === "none";
              enBox.style.display = hidden ? "block" : "none";
              toggleEnBtn.textContent = hidden ? "收起原文" : "原文";
            },
          },
          "原文"
        );
        metaRow.appendChild(toggleEnBtn);
        metaRow.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-link-btn",
              onClick: () => {
                attachSelectionToQA({
                  parentItem,
                  selectedText: p.en || p.zh,
                  page: p.page,
                });
              },
            },
            "问 AI"
          )
        );

        card.appendChild(metaRow);
        card.appendChild(enBox);
        listEl.appendChild(card);
      }

      if (alignment.postSummary && !q && !pf) {
        const sumCard = el(doc, "div", { className: "ag-summary-card" });
        sumCard.appendChild(el(doc, "h4", {}, "文末汇报总结与核心要点"));
        const sumBody = el(doc, "div", { className: "ag-md-body" });
        renderRichMarkdownInto(doc, sumBody, alignment.postSummary);
        sumCard.appendChild(sumBody);
        listEl.appendChild(sumCard);
      }
    };

    searchInput.addEventListener("input", () => renderList(searchInput.value, pageSel.value));
    pageSel.addEventListener("change", () => {
      uiState.scrollToPage = pageSel.value ? Number(pageSel.value) : null;
      renderList(searchInput.value, pageSel.value);
    });
    renderList("", pageSel.value);
  }

  // ===========================================================================
  // TAB 2: Interactive AI Q&A + Single/Multi-Turn Note Synthesis
  // ===========================================================================

  /**
   * Build bounded multi-turn continuous conversation memory from disk-backed Q&A history.
   * Keeps the most recent `maxTurns` turns (default 20, 0 = stateless) within `maxTotalChars`
   * so long multi-turn discussions remain coherent while keeping prompt size & RAM bounded.
   */
  function buildQAConversationContext(history, maxTurns = 20, maxTotalChars = 24000) {
    const parsedLimit = Number(maxTurns);
    const limit = Number.isFinite(parsedLimit) ? Math.max(0, Math.min(100, Math.floor(parsedLimit))) : 20;
    if (limit === 0 || !Array.isArray(history) || history.length === 0) {
      return { text: "", includedTurns: 0, limit };
    }
    const recent = history.slice(-limit);
    const chosen = [];
    let usedChars = 0;

    // Select from newest to oldest so the latest context is always preserved under budget
    for (let i = recent.length - 1; i >= 0; i--) {
      const turn = recent[i] || {};
      const q = String(turn.question || "").trim().slice(0, 600);
      const a = String(turn.answer || "").trim().slice(0, 1400);
      if (!q && !a) continue;
      const quotePart = turn.selectedText
        ? `\n引用原文${turn.page ? ` (p.${turn.page})` : ""}：${String(turn.selectedText).trim().slice(0, 220)}`
        : "";
      const block = `Q：${q}${quotePart}\nA：${a}`;
      if (chosen.length > 0 && usedChars + block.length + 20 > maxTotalChars) {
        break;
      }
      chosen.push(block);
      usedChars += block.length + 20;
    }

    chosen.reverse();
    const formatted = chosen.map((blk, idx) => `[第 ${idx + 1} 轮]\n${blk}`).join("\n\n");
    return { text: formatted, includedTurns: chosen.length, limit };
  }

  function parseQASearchTerms(query) {
    return String(query || "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  /**
   * Filter a paper's Q&A history by space-separated keywords (case-insensitive AND match)
   * across question, answer, quoted selection, and page tag (`p.N`).
   */
  function filterQAHistory(history, query) {
    if (!Array.isArray(history)) return [];
    const terms = parseQASearchTerms(query);
    if (terms.length === 0) return history.slice();
    return history.filter((turn) => {
      if (!turn) return false;
      const haystack = [
        turn.question || "",
        turn.answer || "",
        turn.selectedText || "",
        turn.page ? `p.${turn.page} 第${turn.page}页` : "",
      ]
        .join("\n")
        .toLowerCase();
      return terms.every((t) => haystack.includes(t));
    });
  }

  function highlightTermsInElement(doc, container, terms) {
    if (!container || !Array.isArray(terms) || terms.length === 0) return;
    const escaped = terms
      .slice()
      .sort((a, b) => b.length - a.length)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (escaped.length === 0) return;
    const re = new RegExp(`(${escaped.join("|")})`, "gi");

    const textNodes = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.nodeValue && re.test(node.nodeValue)) {
          textNodes.push(node);
        }
        re.lastIndex = 0;
        return;
      }
      const tag = String(node.tagName || "").toUpperCase();
      if (tag === "MARK" || tag === "BUTTON" || tag === "INPUT" || tag === "SCRIPT" || tag === "STYLE") {
        return;
      }
      const kids = node.childNodes;
      if (kids && kids.length) {
        for (let i = 0; i < kids.length; i++) walk(kids[i]);
      }
    };
    walk(container);

    for (const tn of textNodes) {
      const parent = tn.parentNode;
      if (!parent) continue;
      const text = tn.nodeValue || "";
      re.lastIndex = 0;
      let lastIdx = 0;
      let m;
      const frag = doc.createDocumentFragment();
      while ((m = re.exec(text)) !== null) {
        if (m.index > lastIdx) {
          frag.appendChild(doc.createTextNode(text.slice(lastIdx, m.index)));
        }
        const mark = el(doc, "mark", { className: "ag-qa-hit" }, m[0]);
        frag.appendChild(mark);
        lastIdx = m.index + m[0].length;
        if (m[0].length === 0) re.lastIndex++;
      }
      if (lastIdx < text.length) {
        frag.appendChild(doc.createTextNode(text.slice(lastIdx)));
      }
      parent.replaceChild(frag, tn);
    }
  }

  async function renderQATab(doc, panel, parentItem) {
    const paperKey = parentItem.key;
    const settings = NS.Config.loadSettings();
    const history = await NS.MemoryManager.loadChatHistory(paperKey);
    const alignment = await NS.MemoryManager.loadAlignment(paperKey, uiState.selectedPdfKey);
    const childNotes = NS.NotesService.listChildNotes(parentItem);

    // Note target selector + Synthesize Selected Q&As button
    const topActions = el(doc, "div", { className: "ag-qa-toolbar" });
    const noteSel = el(doc, "select", { className: "ag-select ag-select-sm", title: "写入笔记目标" });
    noteSel.appendChild(el(doc, "option", { value: "new" }, "目标：新建子笔记"));
    for (const n of childNotes) {
      noteSel.appendChild(el(doc, "option", { value: String(n.id) }, "追加：" + n.title));
    }
    topActions.appendChild(noteSel);

    const synthBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-accent",
        onClick: async () => {
          const selected = history.filter((t) => t.selectedForSynthesis);
          if (selected.length === 0) {
            qaStatus.textContent = "请先勾选至少一条需要整合的问答记录。";
            qaStatus.style.display = "block";
            return;
          }
          synthBtn.disabled = true;
          qaStatus.style.display = "block";
          qaStatus.textContent = `正在让 AI 整合 ${selected.length} 条问答并写入 Zotero 笔记...`;
          try {
            await NS.NotesService.synthesizeQAsToNote(parentItem, selected, {
              targetNoteId: noteSel.value,
            });
            qaStatus.textContent = `已成功将 ${selected.length} 条问答 AI 整合并写入笔记！`;
          } catch (err) {
            qaStatus.textContent = "整合失败：" + (err && err.message ? err.message : String(err));
          } finally {
            synthBtn.disabled = false;
          }
        },
      },
      "AI 整合选中问答→笔记"
    );
    topActions.appendChild(synthBtn);
    panel.appendChild(topActions);

    // Configurable continuous multi-turn memory bar (default 20 turns, disk-backed, zero RAM bloat)
    const initialMemTurns =
      settings.qaMemoryTurns !== undefined && Number.isFinite(Number(settings.qaMemoryTurns))
        ? Math.max(0, Math.min(100, Math.floor(Number(settings.qaMemoryTurns))))
        : 20;
    const memBar = el(doc, "div", {
      className: "ag-btn-row",
      style: "align-items:center;gap:6px;font-size:11.5px;margin-bottom:6px;flex-wrap:wrap;",
    });
    memBar.appendChild(el(doc, "span", { style: "opacity:0.85;" }, "连续对话记忆："));
    const memInput = el(doc, "input", {
      type: "number",
      className: "ag-input",
      min: "0",
      max: "100",
      value: String(initialMemTurns),
      title: "设置连续对话记忆轮数（默认 20；设为 0 表示每次单轮独立问答；范围 0-100）",
      style: "width:54px;padding:2px 5px;font-size:11.5px;text-align:center;",
    });
    memBar.appendChild(memInput);
    memBar.appendChild(el(doc, "span", { style: "opacity:0.85;" }, "轮"));
    const memHint = el(
      doc,
      "span",
      { style: "opacity:0.72;margin-left:auto;" },
      initialMemTurns === 0
        ? "单轮独立问答"
        : `已载入 ${Math.min(history.length, initialMemTurns)}/${initialMemTurns} 轮上下文`
    );
    memInput.addEventListener("change", () => {
      const clamped = Math.max(0, Math.min(100, Math.floor(Number(memInput.value || 0))));
      memInput.value = String(clamped);
      const s = NS.Config.loadSettings();
      s.qaMemoryTurns = clamped;
      NS.Config.saveSettings(s);
      memHint.textContent =
        clamped === 0 ? "单轮独立问答" : `已载入 ${Math.min(history.length, clamped)}/${clamped} 轮上下文`;
    });
    memBar.appendChild(memHint);
    panel.appendChild(memBar);

    const qaStatus = el(doc, "div", { className: "ag-status", style: "display:none;" });
    panel.appendChild(qaStatus);

    // Search bar for Q&A history (live client-side filter, preserves input focus & composer draft)
    const searchRow = el(doc, "div", {
      className: "ag-qa-search-row",
    });
    const qaSearchInput = el(doc, "input", {
      type: "search",
      className: "ag-input ag-qa-search-input",
      placeholder: "搜索本篇问答（问题 / 回答 / 引用，空格分多词）...",
      value: uiState.qaSearchQuery || "",
    });
    const qaMatchBadge = el(doc, "span", { className: "ag-qa-search-count" }, "");
    const qaClearBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-link-btn ag-qa-search-clear",
        style: "display:none;",
        onClick: () => {
          qaSearchInput.value = "";
          uiState.qaSearchQuery = "";
          renderChatCards("");
          qaSearchInput.focus();
        },
      },
      "清空"
    );
    searchRow.appendChild(qaSearchInput);
    searchRow.appendChild(qaMatchBadge);
    searchRow.appendChild(qaClearBtn);
    if (history.length > 0) {
      panel.appendChild(searchRow);
    }

    // Chat history list
    const list = el(doc, "div", { className: "ag-chat-list" });
    const renderChatCards = (rawQuery) => {
      list.replaceChildren();
      const qStr = String(rawQuery || "");
      const terms = parseQASearchTerms(qStr);
      const filtered = filterQAHistory(history, qStr);

      if (terms.length > 0) {
        qaMatchBadge.textContent = `${filtered.length}/${history.length}`;
        qaMatchBadge.style.display = "inline-block";
        qaClearBtn.style.display = "inline-block";
      } else {
        qaMatchBadge.textContent = "";
        qaMatchBadge.style.display = "none";
        qaClearBtn.style.display = "none";
      }

      if (history.length === 0) {
        list.appendChild(
          el(
            doc,
            "div",
            { className: "ag-hint-card" },
            "已自动识别当前文献！你可以：\n• 直接就整篇论文向 AI 提问\n• 在 PDF 中划词后点「问 Antigravity」\n• 在 PDF 中框选图片标注后右键「用此图片问 AI」\n• 在下方输入框直接 Ctrl+V 粘贴截图提问"
          )
        );
        return;
      }

      if (filtered.length === 0) {
        const emptyCard = el(doc, "div", { className: "ag-hint-card" });
        emptyCard.appendChild(
          el(doc, "div", { style: "margin-bottom:6px;" }, `未找到包含「${qStr.trim()}」的问答记录（共 ${history.length} 条）。`)
        );
        emptyCard.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-btn",
              onClick: () => {
                qaSearchInput.value = "";
                uiState.qaSearchQuery = "";
                renderChatCards("");
                qaSearchInput.focus();
              },
            },
            "清空搜索条件"
          )
        );
        list.appendChild(emptyCard);
        return;
      }

      for (const turn of filtered) {
        const card = el(doc, "div", { className: "ag-qa-card" });

        const qHead = el(doc, "div", { className: "ag-qa-head" });
        const chkWrap = el(doc, "label", { className: "ag-chk-label" });
        const chk = el(doc, "input", { type: "checkbox" });
        chk.checked = turn.selectedForSynthesis !== false;
        chk.addEventListener("change", async () => {
          turn.selectedForSynthesis = chk.checked;
          await NS.MemoryManager.saveChatHistory(paperKey, history);
        });
        chkWrap.appendChild(chk);
        chkWrap.appendChild(el(doc, "span", {}, "纳入整合"));
        qHead.appendChild(chkWrap);

        const saveOneBtn = el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-link-btn",
            onClick: async () => {
              saveOneBtn.disabled = true;
              saveOneBtn.textContent = "保存中…";
              try {
                await NS.NotesService.saveQATurnToNote(parentItem, turn, noteSel.value);
                turn.savedToNote = true;
                await NS.MemoryManager.saveChatHistory(paperKey, history);
                saveOneBtn.textContent = "已存入笔记 ✓";
              } catch (err) {
                saveOneBtn.textContent = "保存失败";
                qaStatus.style.display = "block";
                qaStatus.textContent = "保存笔记失败：" + (err && err.message ? err.message : String(err));
              } finally {
                saveOneBtn.disabled = false;
              }
            },
          },
          turn.savedToNote ? "再次存入笔记" : "添加到笔记"
        );
        qHead.appendChild(saveOneBtn);
        card.appendChild(qHead);

        if (turn.selectedText) {
          const quoteDiv = el(
            doc,
            "div",
            { className: "ag-qa-quote" },
            `引用${turn.page ? ` (p.${turn.page})` : ""}：${turn.selectedText.slice(0, 220)}${
              turn.selectedText.length > 220 ? "…" : ""
            }`
          );
          if (terms.length > 0) highlightTermsInElement(doc, quoteDiv, terms);
          card.appendChild(quoteDiv);
        }
        if (turn.imagePaths && turn.imagePaths.length > 0) {
          const thumbRow = el(doc, "div", { className: "ag-thumb-row" });
          for (const p of turn.imagePaths) {
            thumbRow.appendChild(
              el(doc, "img", {
                src: "file:///" + String(p).replace(/\\/g, "/"),
                className: "ag-mini-thumb",
                loading: "lazy",
              })
            );
          }
          card.appendChild(thumbRow);
        }

        const qDiv = el(doc, "div", { className: "ag-qa-q" }, "Q：" + turn.question);
        if (terms.length > 0) highlightTermsInElement(doc, qDiv, terms);
        card.appendChild(qDiv);

        const ansDiv = el(doc, "div", { className: "ag-qa-a ag-md-body" });
        renderRichMarkdownInto(doc, ansDiv, turn.answer || "");
        if (terms.length > 0) highlightTermsInElement(doc, ansDiv, terms);
        card.appendChild(ansDiv);
        list.appendChild(card);
      }
    };

    qaSearchInput.addEventListener("input", () => {
      uiState.qaSearchQuery = qaSearchInput.value || "";
      renderChatCards(uiState.qaSearchQuery);
    });
    qaSearchInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && qaSearchInput.value) {
        ev.preventDefault();
        qaSearchInput.value = "";
        uiState.qaSearchQuery = "";
        renderChatCards("");
      }
    });

    renderChatCards(uiState.qaSearchQuery);
    panel.appendChild(list);

    // Pending context chips (selected quote + attached images)
    const composer = el(doc, "div", { className: "ag-composer" });
    if (uiState.pendingQuote || uiState.pendingImages.length > 0) {
      const chipBar = el(doc, "div", { className: "ag-chip-bar" });
      if (uiState.pendingQuote) {
        const chip = el(
          doc,
          "span",
          { className: "ag-chip" },
          `选段${uiState.pendingPage ? `(p.${uiState.pendingPage})` : ""}：${uiState.pendingQuote.slice(0, 36)}…`
        );
        chip.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-chip-x",
              onClick: () => {
                uiState.pendingQuote = "";
                uiState.pendingPage = null;
                renderCurrentView();
              },
            },
            "×"
          )
        );
        chipBar.appendChild(chip);
      }
      uiState.pendingImages.forEach((imgPath, idx) => {
        const chip = el(doc, "span", { className: "ag-chip ag-chip-img" }, `图片 #${idx + 1}`);
        chip.appendChild(
          el(
            doc,
            "button",
            {
              type: "button",
              className: "ag-chip-x",
              onClick: () => {
                uiState.pendingImages.splice(idx, 1);
                renderCurrentView();
              },
            },
            "×"
          )
        );
        chipBar.appendChild(chip);
      });
      composer.appendChild(chipBar);
    }

    // Pick extracted figure or local image button row
    const attachRow = el(doc, "div", { className: "ag-attach-row" });
    if (alignment && alignment.figures && alignment.figures.length > 0) {
      const figSel = el(doc, "select", { className: "ag-select ag-select-sm" });
      figSel.appendChild(el(doc, "option", { value: "" }, "+ 选择论文插图提问"));
      for (const f of alignment.figures) {
        const lbl = `${f.label} (p.${f.page})`;
        figSel.appendChild(el(doc, "option", { value: f.imagePath }, lbl.length > 44 ? lbl.slice(0, 42) + "…" : lbl));
      }
      figSel.addEventListener("change", () => {
        if (figSel.value && !uiState.pendingImages.includes(figSel.value)) {
          uiState.pendingImages.push(figSel.value);
          renderCurrentView();
        }
      });
      attachRow.appendChild(figSel);
    }

    const fileInput = el(doc, "input", { type: "file", accept: "image/*", style: "display:none;" });
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        const saved = await NS.NotesService.writeDataUrlToTempImage(reader.result, "qa_img");
        uiState.pendingImages.push(saved);
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    attachRow.appendChild(fileInput);
    attachRow.appendChild(
      el(
        doc,
        "button",
        { type: "button", className: "ag-link-btn", onClick: () => fileInput.click() },
        "+ 上传图片"
      )
    );
    composer.appendChild(attachRow);

    const textarea = el(doc, "textarea", {
      className: "ag-textarea",
      rows: "3",
      placeholder: "向 Antigravity 询问关于本文献的问题（支持直接 Ctrl+V 粘贴截图）...",
    });

    // Support direct Ctrl+V screenshot paste into Q&A box
    textarea.addEventListener("paste", (ev) => {
      const items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
            reader.onload = async () => {
              const saved = await NS.NotesService.writeDataUrlToTempImage(reader.result, "qa_paste");
              uiState.pendingImages.push(saved);
              renderCurrentView();
            };
            reader.readAsDataURL(blob);
          }
        }
      }
    });
    composer.appendChild(textarea);

    const sendRow = el(doc, "div", { className: "ag-btn-row" });
    const sendBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          const q = textarea.value.trim();
          if (!q || uiState.asking) return;
          uiState.asking = true;
          sendBtn.disabled = true;
          qaStatus.style.display = "block";
          qaStatus.textContent = "Antigravity 正在分析文献并作答...";

          try {
            const latestSettings = NS.Config.loadSettings();
            const memTurns =
              latestSettings.qaMemoryTurns !== undefined && Number.isFinite(Number(latestSettings.qaMemoryTurns))
                ? Math.max(0, Math.min(100, Math.floor(Number(latestSettings.qaMemoryTurns))))
                : 20;
            const convCtx = buildQAConversationContext(history, memTurns);
            if (convCtx.includedTurns > 0) {
              qaStatus.textContent = `Antigravity 正在结合最近 ${convCtx.includedTurns} 轮连续对话记忆分析文献...`;
            }

            const contextSnippet = await buildPaperContextForQA(parentItem, alignment);
            const customGlossary = String(latestSettings.customGlossary || "").trim();
            const globalRulesText =
              latestSettings.syncGlobalAntigravityRules !== false &&
              NS.MemoryManager &&
              typeof NS.MemoryManager.readGlobalAntigravityRules === "function"
                ? await NS.MemoryManager.readGlobalAntigravityRules()
                : "";
            const collectionMemory =
              latestSettings.collectionMemoryEnabled !== false &&
              NS.MemoryManager &&
              typeof NS.MemoryManager.loadMergedCollectionMemoryForItem === "function"
                ? await NS.MemoryManager.loadMergedCollectionMemoryForItem(parentItem)
                : null;

            const promptParts = [
              `当前论文标题：${(parentItem.getField && parentItem.getField("title")) || "Untitled"}`,
            ];
            if (customGlossary) {
              promptParts.push(`【用户自定义术语与偏好表（最高优先级）】\n${customGlossary}`);
            }
            if (collectionMemory && (collectionMemory.glossaryText || collectionMemory.recentPapersText)) {
              const colInfo = [];
              if (collectionMemory.glossaryText) colInfo.push(`同文件夹术语表：${collectionMemory.glossaryText}`);
              if (collectionMemory.recentPapersText) colInfo.push(`同文件夹近期文献背景：\n${collectionMemory.recentPapersText}`);
              promptParts.push(
                `【Zotero 同文件夹跨文献记忆${
                  collectionMemory.collectionNames && collectionMemory.collectionNames.length > 0
                    ? `（${collectionMemory.collectionNames.join(" / ")}）`
                    : ""
                }】\n${colInfo.join("\n")}`
              );
            }
            if (uiState.pendingQuote) {
              promptParts.push(
                `用户选中的论文原文${uiState.pendingPage ? `（第 ${uiState.pendingPage} 页）` : ""}：\n"""\n${
                  uiState.pendingQuote
                }\n"""`
              );
            }
            if (uiState.pendingImages.length > 0) {
              promptParts.push(`用户同时附带了 ${uiState.pendingImages.length} 张论文图表/截图，请结合图像细节进行解析。`);
            }
            if (contextSnippet) {
              promptParts.push(`【论文全文参考上下文】\n${contextSnippet}`);
            }
            if (convCtx.text) {
              promptParts.push(
                `【本篇文献最近 ${convCtx.includedTurns} 轮连续对话记忆（请衔接前文讨论继续作答，勿重复已讲过的背景）】\n${convCtx.text}`
              );
            }
            promptParts.push(`【用户当前问题】\n${q}`);

            const qaSystemParts = [
              "你是博士生学术科研助手。请基于所提供的论文上下文、同文件夹领域背景、连续对话记忆、用户选中文本与附带图片，用清晰、严谨、客观的中文回答问题。引用具体结论时标明对应的 Figure 编号或页码。",
            ];
            if (globalRulesText) {
              qaSystemParts.push("", "【已自动同步的本机 Antigravity 全局学术规范（AGENTS.md）】", globalRulesText);
            }

            const res = await NS.AIClient.generate({
              task: "chat",
              systemPrompt: qaSystemParts.join("\n"),
              prompt: promptParts.join("\n\n"),
              imagePaths: uiState.pendingImages.slice(),
            });

            history.push({
              id: "qa_" + Date.now().toString(36),
              timestamp: Date.now(),
              question: q,
              answer: res.text || "",
              selectedText: uiState.pendingQuote || "",
              page: uiState.pendingPage || null,
              imagePaths: uiState.pendingImages.slice(),
              model: res.model || "",
              provider: res.providerId || "",
              selectedForSynthesis: true,
              savedToNote: false,
            });
            await NS.MemoryManager.saveChatHistory(paperKey, history);

            uiState.pendingQuote = "";
            uiState.pendingPage = null;
            uiState.pendingImages = [];
            uiState.qaSearchQuery = "";
            uiState.scrollQAToLatest = true;
            await renderCurrentView();
          } catch (err) {
            qaStatus.textContent = "提问失败：" + (err && err.message ? err.message : String(err));
          } finally {
            uiState.asking = false;
            sendBtn.disabled = false;
          }
        },
      },
      uiState.asking ? "思考中..." : "发送提问"
    );
    sendRow.appendChild(sendBtn);

    if (history.length > 0) {
      sendRow.appendChild(
        el(
          doc,
          "button",
          {
            type: "button",
            className: "ag-btn",
            onClick: async () => {
              await NS.MemoryManager.saveChatHistory(paperKey, []);
              await renderCurrentView();
            },
          },
          "清空记录"
        )
      );
    }
    composer.appendChild(sendRow);
    panel.appendChild(composer);
  }

  async function buildPaperContextForQA(parentItem, alignment) {
    if (alignment && Array.isArray(alignment.paragraphs) && alignment.paragraphs.length > 0) {
      // Compact text context from cached alignment (zero extra PDF re-parsing!)
      return alignment.paragraphs
        .map((p) => `[p.${p.page}] ${p.en}`)
        .join("\n")
        .slice(0, 26000);
    }
    // If not translated yet, try lightweight text extraction via Zotero fulltext cache or bridge
    try {
      const { pdfAttachment } = NS.Translator.resolveParentAndPdf(parentItem, uiState.selectedPdfKey);
      if (pdfAttachment) {
        const pdfPath = await pdfAttachment.getFilePathAsync();
        if (pdfPath && (await IOUtils.exists(pdfPath))) {
          const parsed = await NS.Bridge.invokeBridge({
            action: "parse-pdf",
            pdfPath,
            extractFigures: false,
            skipReferences: true,
            skipBackmatter: true,
          });
          if (parsed && parsed.ok && parsed.paragraphs) {
            return parsed.paragraphs
              .map((p) => `[p.${p.page}] ${p.text}`)
              .join("\n")
              .slice(0, 26000);
          }
        }
      }
    } catch (_e) {
      // fall back to item metadata abstract
    }
    const abs = (parentItem.getField && parentItem.getField("abstractNote")) || "";
    return abs ? `Abstract: ${abs}` : "";
  }

  // ===========================================================================
  // TAB 3: Image Notes Creator
  // ===========================================================================

  async function renderImageNoteTab(doc, panel, parentItem) {
    const paperKey = parentItem.key;
    const alignment = await NS.MemoryManager.loadAlignment(paperKey, uiState.selectedPdfKey);
    const childNotes = NS.NotesService.listChildNotes(parentItem);

    const status = el(doc, "div", { className: "ag-status", style: "display:none;" });
    panel.appendChild(status);

    // Drop / Paste zone
    const dropZone = el(
      doc,
      "div",
      { className: "ag-dropzone", tabindex: "0" },
      "点击选择图片、拖拽图片到此处，或聚焦此处按 Ctrl+V 粘贴截图"
    );

    const fileInput = el(doc, "input", { type: "file", accept: "image/*", style: "display:none;" });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_img");
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    panel.appendChild(fileInput);

    dropZone.addEventListener("click", () => fileInput.click());
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("dragover");
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragover");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
      reader.onload = async () => {
        uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_drop");
        renderCurrentView();
      };
      reader.readAsDataURL(f);
    });
    dropZone.addEventListener("paste", (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            const reader = new ((doc.defaultView && doc.defaultView.FileReader) || globalThis.FileReader)();
            reader.onload = async () => {
              uiState.pendingNoteImagePath = await NS.NotesService.writeDataUrlToTempImage(reader.result, "note_paste");
              renderCurrentView();
            };
            reader.readAsDataURL(blob);
          }
        }
      }
    });
    panel.appendChild(dropZone);

    // Quick pick from paper extracted figures
    if (alignment && alignment.figures && alignment.figures.length > 0) {
      const figSel = el(doc, "select", { className: "ag-select" });
      figSel.appendChild(el(doc, "option", { value: "" }, "或从已提取的论文插图中选择..."));
      for (const f of alignment.figures) {
        const lbl = `${f.label} (p.${f.page})`;
        figSel.appendChild(el(doc, "option", { value: f.imagePath }, lbl.length > 44 ? lbl.slice(0, 42) + "…" : lbl));
      }
      figSel.addEventListener("change", () => {
        if (figSel.value) {
          uiState.pendingNoteImagePath = figSel.value;
          renderCurrentView();
        }
      });
      panel.appendChild(figSel);
    }

    if (uiState.pendingNoteImagePath) {
      const preview = el(doc, "div", { className: "ag-fig-card" });
      preview.appendChild(
        el(doc, "img", {
          src: "file:///" + String(uiState.pendingNoteImagePath).replace(/\\/g, "/"),
          className: "ag-fig-thumb",
        })
      );
      panel.appendChild(preview);
    }

    const titleInput = el(doc, "input", {
      type: "text",
      className: "ag-input",
      placeholder: "图片笔记标题（如：Figure 2 机制示意图）",
    });
    panel.appendChild(titleInput);

    const captionInput = el(doc, "textarea", {
      className: "ag-textarea",
      rows: "4",
      placeholder: "输入图片说明/个人批注，或点击下方「AI 自动解读此图」...",
    });
    panel.appendChild(captionInput);

    const noteSel = el(doc, "select", { className: "ag-select" });
    noteSel.appendChild(el(doc, "option", { value: "new" }, "新建子笔记"));
    for (const n of childNotes) {
      noteSel.appendChild(el(doc, "option", { value: String(n.id) }, "追加到：" + n.title));
    }
    panel.appendChild(noteSel);

    const btnRow = el(doc, "div", { className: "ag-btn-row" });
    const aiDescribeBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn",
        onClick: async () => {
          if (!uiState.pendingNoteImagePath) {
            status.style.display = "block";
            status.textContent = "请先粘贴、拖拽或选择一张图片。";
            return;
          }
          aiDescribeBtn.disabled = true;
          status.style.display = "block";
          status.textContent = "正在调用多模态 AI 解读图片内容...";
          try {
            const res = await NS.AIClient.generate({
              task: "chat",
              systemPrompt: "你是学术图表解析专家，请用简洁准确的中文分点总结该学术图片的核心信息、坐标/分组含义及主要实验结论。",
              prompt: `请解读这张来自论文《${(parentItem.getField && parentItem.getField("title")) || ""}》的图片，用于保存为科研图片笔记。`,
              imagePaths: [uiState.pendingNoteImagePath],
            });
            captionInput.value = res.text || "";
            status.textContent = "AI 图表解读已填入，确认后点击保存即可！";
          } catch (err) {
            status.textContent = "AI 解读失败：" + (err && err.message ? err.message : String(err));
          } finally {
            aiDescribeBtn.disabled = false;
          }
        },
      },
      "AI 自动解读此图"
    );
    btnRow.appendChild(aiDescribeBtn);

    const saveBtn = el(
      doc,
      "button",
      {
        type: "button",
        className: "ag-btn ag-btn-primary",
        onClick: async () => {
          if (!uiState.pendingNoteImagePath) {
            status.style.display = "block";
            status.textContent = "请先选择或粘贴一张图片。";
            return;
          }
          saveBtn.disabled = true;
          status.style.display = "block";
          status.textContent = "正在压缩并保存图片笔记到 Zotero...";
          try {
            await NS.NotesService.addImageNote(parentItem, {
              imagePath: uiState.pendingNoteImagePath,
              title: titleInput.value.trim() || "科研图片笔记",
              caption: captionInput.value.trim(),
              targetNoteId: noteSel.value,
            });
            uiState.pendingNoteImagePath = "";
            titleInput.value = "";
            captionInput.value = "";
            status.textContent = "图片笔记已成功保存到当前文献的子笔记中！";
            setTimeout(() => renderCurrentView(), 800);
          } catch (err) {
            status.textContent = "保存失败：" + (err && err.message ? err.message : String(err));
          } finally {
            saveBtn.disabled = false;
          }
        },
      },
      "保存到图片笔记"
    );
    btnRow.appendChild(saveBtn);
    panel.appendChild(btnRow);
  }

  // ===========================================================================
  // Cross-Component Helpers (invoked from Reader Hooks / Context Menus)
  // ===========================================================================

  function attachSelectionToQA({ parentItem, selectedText, imagePath, page }) {
    const parent = resolveRegularParent(parentItem);
    if (parent) {
      uiState.currentParentItem = parent;
      uiState.currentPaperKey = parent.key;
    }
    if (selectedText) {
      uiState.pendingQuote = selectedText;
      uiState.pendingPage = page || null;
    }
    if (imagePath && !uiState.pendingImages.includes(imagePath)) {
      uiState.pendingImages.push(imagePath);
    }
    openAndFocusSidebar(parent || uiState.currentParentItem, "qa");
  }

  function highlightLookupResult(paperKey, hit) {
    uiState.lastLookupHit = { paperKey, hit };
    if (uiState.currentPaperKey === paperKey && uiState.activeTab === "translation") {
      renderCurrentView();
    }
  }

  function refreshActiveSidebar(paperKey) {
    if (!paperKey || uiState.currentPaperKey === paperKey) {
      renderCurrentView();
    }
  }

  function openTabForItem(item, tabId, opts = {}) {
    const parent = resolveRegularParent(item);
    if (parent) {
      uiState.currentParentItem = parent;
      uiState.currentPaperKey = parent.key;
      for (const paneInfo of mountedPanes.values()) {
        if (!paneInfo.item || resolveRegularParent(paneInfo.item)?.key === parent.key) {
          paneInfo.item = parent;
        }
      }
    }
    if (opts.pdfKey) {
      uiState.selectedPdfKey = opts.pdfKey;
    } else if (item && item.isAttachment && item.isAttachment() && item.attachmentContentType === "application/pdf") {
      uiState.selectedPdfKey = item.key;
    }
    uiState.activeTab = tabId || "translation";
    if (opts.scrollToPage !== undefined) {
      uiState.scrollToPage = opts.scrollToPage;
    }
    if (opts.autoPreviewExtract && parent) {
      NS.Translator.extractPaperForReview(parent, { pdfAttachmentKey: uiState.selectedPdfKey })
        .then((extracted) => {
          uiState.pendingExtraction = { paperKey: parent.key, pdfKey: uiState.selectedPdfKey, extracted };
          renderCurrentView();
        })
        .catch(() => renderCurrentView());
      return;
    }
    renderCurrentView();
  }

  function clickVisibleSidenavButton() {
    try {
      const win = Zotero.getMainWindow();
      const doc = win && win.document;
      if (!doc) return false;
      // Zotero 10 sidenav renders custom buttons as `<html:div class="btn" data-pane="zotero-antigravity-sidebar">`
      const candidates = Array.from(
        doc.querySelectorAll(`item-pane-sidenav .btn[data-pane="${PANE_ID}"], [data-pane="${PANE_ID}"]`)
      );
      // Prefer the currently visible button (active Reader context pane or Library item pane)
      const visible = candidates.filter((node) => {
        try {
          const rect = node.getBoundingClientRect();
          return rect && rect.width > 0 && rect.height > 0;
        } catch (_e) {
          return false;
        }
      });
      const target = visible[visible.length - 1] || candidates[0];
      if (target && typeof target.click === "function") {
        target.click();
      }
      // Also guarantee the accordion section itself is expanded if user previously collapsed it
      const sections = Array.from(doc.querySelectorAll(`collapsible-section[data-pane="${PANE_ID}"]`));
      for (const sec of sections) {
        try {
          if (sec.isCollapsed || sec.getAttribute("open") === "false") {
            if (typeof sec.expand === "function") sec.expand();
            else sec.setAttribute("open", "true");
          }
        } catch (_e2) {
          // ignore
        }
      }
      return Boolean(target);
    } catch (_e) {
      // non-fatal
    }
    return false;
  }

  function openAndFocusSidebar(item, tabId, opts = {}) {
    openTabForItem(item, tabId, opts);
    clickVisibleSidenavButton();
    // If Zotero's Reader Context Pane just expanded asynchronously, click & render again after mount
    if (typeof setTimeout === "function") {
      setTimeout(() => {
        clickVisibleSidenavButton();
        renderCurrentView();
      }, 150);
    }
  }

  function registerSection(pluginID) {
    if (typeof Zotero === "undefined" || !Zotero.ItemPaneManager || !Zotero.ItemPaneManager.registerSection) {
      return;
    }
    unregisterSection();

    const chromeBase = NS.chromeURI || (NS.rootURI || "") + "chrome/content/";
    const cssHref = getSidebarCssHref();
    const iconUri = chromeBase + "icons/antigravity.svg";
    _registeredPaneId = Zotero.ItemPaneManager.registerSection({
      paneID: PANE_ID,
      pluginID,
      bodyXHTML: `<linkset><html:link rel="stylesheet" href="${cssHref}"></html:link><html:link rel="localization" href="zotero-antigravity-v2.ftl"></html:link></linkset>`,
      header: {
        l10nID: "zotero-antigravity-section-header",
        icon: iconUri,
      },
      sidenav: {
        l10nID: "zotero-antigravity-section-sidenav",
        icon: iconUri,
      },
      onItemChange: ({ item, setEnabled }) => {
        const parent = resolveRegularParent(item);
        const show = Boolean(parent && parent.isRegularItem && parent.isRegularItem());
        setEnabled(show);
        return true;
      },
      onRender: ({ body, item, tabType }) => {
        const parent = resolveRegularParent(item);
        const newKey = parent ? parent.key : null;
        if (uiState.currentPaperKey && newKey && uiState.currentPaperKey !== newKey) {
          uiState.pendingQuote = "";
          uiState.pendingPage = null;
          uiState.pendingImages = [];
          uiState.pendingNoteImagePath = "";
          uiState.lastLookupHit = null;
          uiState.pendingExtraction = null;
          uiState.selectedPdfKey = null;
          uiState.qaSearchQuery = "";
        }
        if (item && item.isAttachment && item.isAttachment()) {
          if (item.attachmentContentType === "application/pdf") {
            uiState.selectedPdfKey = item.key;
          } else {
            const srcKey = NS.Translator.getSourcePdfKeyFromTranslation(item);
            if (srcKey) uiState.selectedPdfKey = srcKey;
          }
        }
        if (parent) {
          uiState.currentParentItem = parent;
          uiState.currentPaperKey = newKey;
        }
        const paneInfo = {
          body,
          doc: body.ownerDocument,
          tabType: tabType || "library",
          item: parent,
        };
        mountedPanes.set(body, paneInfo);
        renderIntoPane(paneInfo);
      },
      onDestroy: ({ body }) => {
        if (body) {
          disconnectWidthClamp(body);
          mountedPanes.delete(body);
          try {
            body.replaceChildren();
          } catch (_e) {
            // ignore
          }
        }
      },
    });
  }

  function unregisterSection() {
    if (_registeredPaneId && Zotero.ItemPaneManager && Zotero.ItemPaneManager.unregisterSection) {
      try {
        Zotero.ItemPaneManager.unregisterSection(_registeredPaneId);
      } catch (_e) {
        // ignore
      }
    }
    _registeredPaneId = null;
    for (const [bodyEl] of mountedPanes.entries()) {
      try {
        disconnectWidthClamp(bodyEl);
        if (bodyEl && bodyEl.replaceChildren) bodyEl.replaceChildren();
      } catch (_e) {
        // ignore
      }
    }
    mountedPanes.clear();
    uiState.currentParentItem = null;
    uiState.currentPaperKey = null;
  }

  NS.SidebarUI = {
    registerSection,
    unregisterSection,
    attachSelectionToQA,
    highlightLookupResult,
    refreshActiveSidebar,
    openTabForItem,
    openAndFocusSidebar,
    tokenizeSidebarProse,
    parseMarkdownTableBlock,
    renderRichMarkdownInto,
    isReferenceParagraph,
    buildQAConversationContext,
    filterQAHistory,
    computeClampedSidebarWidth,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
