#!/usr/bin/env python3
"""
Zotero for Antigravity - Ephemeral On-Demand Python Bridge
==========================================================
Designed for ZERO idle memory footprint:
- Invoked on-demand by Zotero via Subprocess.sys.mjs
- Reads a single UTF-8 JSON request from stdin (or --input file)
- Writes a single UTF-8 JSON response to stdout and exits immediately

Subcommands:
  health              Check Python, PyMuPDF, Pillow, agy CLI, google-antigravity SDK
  parse-pdf           Holistic academic PDF text + 2-column reading order + verified figure extraction
  antigravity-models  Discover available models from local agy CLI and/or google-antigravity SDK
  antigravity-chat    Execute text/multimodal prompt via local agy CLI or google-antigravity SDK
  compress-image      Compress/resize a note image to save Zotero storage & RAM
"""

from __future__ import annotations

import asyncio
import gc
import importlib.util
import json
import os
import re
import time
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

# Force UTF-8 stdio on Windows
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


# =============================================================================
# Environment & Binary Discovery (Documented Paths Only)
# =============================================================================


def _is_valid_google_signed_pe(file_path: Path) -> bool:
    """Verify a staged agy update binary is a valid PE executable signed by Google LLC."""
    try:
        if not file_path.is_file() or file_path.stat().st_size < 10_000_000:
            return False
        with file_path.open("rb") as fh:
            if fh.read(2) != b"MZ":
                return False
        if os.name != "nt":
            return True
        ps_cmd = (
            f'$sig = Get-AuthenticodeSignature -LiteralPath "{str(file_path)}"; '
            'if ($sig.Status -eq "Valid" -and $sig.SignerCertificate.Subject -match "Google LLC") { "OK" } else { "NO" }'
        )
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            timeout=15,
        )
        return proc.returncode == 0 and proc.stdout.strip() == "OK"
    except Exception:
        return False


def _try_recover_interrupted_agy_update(local_app_data: Path) -> str | None:
    """Safely finish or roll back an interrupted Windows `agy.exe` self-update.

    Only runs when `agy.exe` is missing in `<LOCALAPPDATA>\\agy\\bin` and verifies
    PE header + valid Google LLC Authenticode signature before restoring.
    """
    agy_bin_dir = local_app_data / "agy" / "bin"
    target = agy_bin_dir / "agy.exe"
    if not agy_bin_dir.is_dir() or target.is_file():
        return str(target) if target.is_file() else None

    staged_new = agy_bin_dir / ".new"
    # If .new was touched in the last 3 seconds, wait briefly in case the updater is still mid-rename
    try:
        if staged_new.is_file() and (time.time() - staged_new.stat().st_mtime) < 3.0:
            time.sleep(2.0)
            if target.is_file():
                return str(target)
    except Exception:
        pass

    # Candidate 1: newly downloaded `.new` binary (preferred)
    if staged_new.is_file() and _is_valid_google_signed_pe(staged_new):
        try:
            os.replace(staged_new, target)
            if target.is_file():
                return str(target)
        except Exception:
            pass

    # Candidate 2: newest verified `agy*.old` backup if `.new` was incomplete/corrupt
    try:
        old_backups = sorted(
            agy_bin_dir.glob("agy*.old"),
            key=lambda p: p.stat().st_mtime if p.is_file() else 0.0,
            reverse=True,
        )
        for backup in old_backups:
            if _is_valid_google_signed_pe(backup):
                os.replace(backup, target)
                if target.is_file():
                    return str(target)
    except Exception:
        pass

    return None


def find_agy_binary(custom_path: str | None = None) -> str | None:
    """Locate the official Antigravity CLI (`agy`) binary (with safe auto-recovery if self-update interrupted)."""
    if custom_path and Path(custom_path).is_file():
        return str(Path(custom_path))

    found = shutil.which("agy")
    if found:
        return found

    home = Path.home()
    local_app_data = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
    candidates = [
        local_app_data / "agy" / "bin" / "agy.exe",
        local_app_data / "agy" / "bin" / "agy.cmd",
        home / ".local" / "bin" / "agy.exe",
        home / ".local" / "bin" / "agy.cmd",
        home / ".local" / "bin" / "agy",
        local_app_data / "antigravity-cli" / "agy.exe",
        local_app_data / "antigravity-cli" / "bin" / "agy.exe",
        local_app_data / "Programs" / "antigravity-cli" / "agy.exe",
        home / ".gemini" / "antigravity-cli" / "bin" / "agy.exe",
        Path(os.environ.get("APPDATA", home / "AppData" / "Roaming")) / "npm" / "agy.cmd",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)

    # Safe automatic self-heal when Windows agy.exe self-update left `.new` or `agy*.old` behind
    recovered = _try_recover_interrupted_agy_update(local_app_data)
    if recovered:
        return recovered
    return None


def check_health(payload: dict[str, Any]) -> dict[str, Any]:
    agy_path = find_agy_binary(payload.get("agyPath"))
    has_fitz = (importlib.util.find_spec("pymupdf") is not None) or (importlib.util.find_spec("fitz") is not None)
    has_pypdf = importlib.util.find_spec("pypdf") is not None
    has_pil = importlib.util.find_spec("PIL") is not None
    has_sdk = importlib.util.find_spec("google.antigravity") is not None

    sdk_default_model = None
    if has_sdk:
        try:
            import google.antigravity.models as ag_models

            sdk_default_model = getattr(ag_models, "DEFAULT_MODEL", None)
        except Exception:
            sdk_default_model = None

    return {
        "ok": True,
        "pythonVersion": sys.version.split()[0],
        "pymupdfInstalled": has_fitz,
        "pypdfInstalled": has_pypdf,
        "pillowInstalled": has_pil,
        "agyInstalled": bool(agy_path),
        "agyPath": agy_path or "",
        "sdkInstalled": has_sdk,
        "sdkDefaultModel": sdk_default_model,
        "hasGeminiApiKeyEnv": bool(os.environ.get("GEMINI_API_KEY")),
        "recommendedAntigravityMode": "cli" if agy_path else ("sdk" if has_sdk else "api"),
    }


# =============================================================================
# Holistic Academic PDF Parser & Verified Figure Extractor
# =============================================================================

SKIP_SECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("references", re.compile(r"^\s*(?:\d+\.?\s+)?(references(?:\s+and\s+notes)?|bibliography|literature\s+cited|works\s+cited|参考文献)\s*$", re.I)),
    ("acknowledgments", re.compile(r"^\s*(?:\d+\.?\s+)?(acknowledg?ments?|致谢|鸣谢)\s*$", re.I)),
    ("author_contributions", re.compile(r"^\s*(?:\d+\.?\s+)?(author\s+contributions?|contributions?|credit\s+authorship.*|作者贡献)\s*$", re.I)),
    ("funding", re.compile(r"^\s*(?:\d+\.?\s+)?(funding|financial\s+support|grant\s+support|sources?\s+of\s+funding|经费.*|基金.*)\s*$", re.I)),
    ("competing_interests", re.compile(r"^\s*(?:\d+\.?\s+)?(competing\s+interests?|conflicts?\s+of\s+interest|declaration\s+of\s+(?:competing\s+)?interests?|disclosure\s+statement|利益冲突)\s*$", re.I)),
    ("additional_info", re.compile(r"^\s*(?:additional\s+information|peer\s+review\s+information|reprints\s+and\s+permissions|publisher['’]?s\s+note|reporting\s+summary|nature\s+portfolio\s*\|\s*reporting\s+summary)\s*$", re.I)),
]

# Magazine / journal-issue article-type kickers that signal a new article boundary
MAGAZINE_KICKER_RE = re.compile(
    r"^\s*(?:"
    r"ARTICLES?|LETTERS?|REPORTS?|RESEARCH\s+ARTICLES?|RESEARCH\s+REPORTS?|"
    r"BRIEF\s+COMMUNICATIONS?|SHORT\s+COMMUNICATIONS?|PERSPECTIVES?|REVIEWS?|"
    r"NEWS\s*&\s*VIEWS|BREVIA|TECHNICAL\s+COMMENTS?|ORIGINAL\s+ARTICLES?|"
    r"CORRESPONDENCE|EDITORIAL|COMMENTARY|FEATURES?|ANALYSIS|RESOURCE"
    r")\s*$",
    re.I,
)

# Legitimate post-reference sections belonging to the SAME paper (e.g., Nature Methods & Extended Data)
SAME_PAPER_APPENDIX_RE = re.compile(
    r"^\s*(?:"
    r"(?:Online\s+)?Methods?|Materials?\s+and\s+Methods?|STAR\s+Methods?|Experimental\s+Procedures?|"
    r"Extended\s+Data(?:\s+(?:Fig(?:ure)?s?\.?|Tables?))?|"
    r"Supplementary\s+(?:Information|Materials?|Figures?|Tables?|Methods?|Notes?|Data)|"
    r"Supporting\s+Information|Data\s+Availability|Code\s+Availability|"
    r"Acknowledg?ments?|Author\s+Contributions?|Competing\s+Interests?|Funding|"
    r"Ethics\s+Declarations?|Additional\s+Information|Reporting\s+Summary"
    r")\b",
    re.I,
)

NUMBERED_REF_ENTRY_RE = re.compile(
    r"^\s*(?:\[\d{1,3}\]|\d{1,3}\.)\s+[A-Z\u4e00-\u9fff][A-Za-z\-\u4e00-\u9fff]+",
)

TITLE_STOPWORDS = {
    "the", "and", "for", "with", "from", "into", "that", "this", "are", "was",
    "were", "has", "have", "had", "via", "using", "based", "study", "analysis",
}


def _tokenize_title_for_match(text: str) -> list[str]:
    raw = (text or "").lower()
    words = re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]", raw)
    return [w for w in words if w not in TITLE_STOPWORDS]


def _title_overlap_ratio(candidate_text: str, expected_tokens: list[str], expected_raw_len: int) -> float:
    if not expected_tokens or not candidate_text:
        return 0.0
    if len(candidate_text) > max(280, int(expected_raw_len * 2.4)):
        return 0.0
    cand_tokens = set(_tokenize_title_for_match(candidate_text))
    if not cand_tokens:
        return 0.0
    hits = sum(1 for t in expected_tokens if t in cand_tokens)
    return hits / max(len(expected_tokens), 1)


def _detect_article_start_boundary(
    first_pages_ordered: list[dict[str, Any]],
    expected_title: str = "",
) -> dict[str, Any]:
    """Detect if a magazine/journal-issue PDF contains part of a PREVIOUS article before our paper's title.

    Priority A: Match Zotero's `expectedTitle` against candidate title blocks (and 2-block split titles)
                in the first 3 pages.
    Priority B: Structural fallback — detect a large-font title preceded by clear previous-article tail
                content (prose paragraphs, numbered references, or previous-article back-matter).
    """
    expected_clean = (expected_title or "").strip()
    expected_tokens = _tokenize_title_for_match(expected_clean) if len(expected_clean) >= 8 else []

    # Priority A: Fuzzy Zotero metadata title match
    if len(expected_tokens) >= 3:
        best: dict[str, Any] | None = None
        for pdata in first_pages_ordered[:3]:
            p_idx = pdata["pageIdx"]
            pw, ph = pdata["pw"], pdata["ph"]
            med = max(pdata["medianFont"], 1.0)
            blks = pdata["orderedBlocks"]
            for b_idx, blk in enumerate(blks):
                text = blk["text"]
                bbox = blk["bbox"]
                font_scale = blk["maxFont"] / med
                # Skip tiny top running headers
                if bbox[3] <= ph * 0.085 and font_scale < 1.15:
                    continue
                if HEADER_FOOTER_LINE_RE.match(text):
                    continue

                candidates = [(text, font_scale, blk["isBold"])]
                if b_idx + 1 < len(blks):
                    nxt = blks[b_idx + 1]
                    if abs(nxt["maxFont"] - blk["maxFont"]) <= 2.5 and len(text) + len(nxt["text"]) <= 260:
                        candidates.append(
                            (text + " " + nxt["text"], max(font_scale, nxt["maxFont"] / med), blk["isBold"] or nxt["isBold"])
                        )

                for cand_text, cand_scale, cand_bold in candidates:
                    ratio = _title_overlap_ratio(cand_text, expected_tokens, len(expected_clean))
                    if ratio < 0.50:
                        continue
                    if ratio < 0.65 and cand_scale < 1.25 and not cand_bold:
                        continue
                    score = ratio * 2.0 + (0.65 if cand_scale >= 1.25 else 0.0) + (0.2 if cand_bold else 0.0) - p_idx * 0.1
                    if best is None or score > best["score"]:
                        best = {
                            "pageIdx": p_idx,
                            "blockIdx": b_idx,
                            "title": cand_text[:180],
                            "score": score,
                            "method": "zotero-title-match",
                        }
        if best is not None:
            return best

    # Priority B: Structural magazine-boundary fallback (no Zotero title or no match)
    prev_tail_evidence = 0
    prev_prose_count = 0
    for pdata in first_pages_ordered[:2]:
        p_idx = pdata["pageIdx"]
        ph = pdata["ph"]
        med = max(pdata["medianFont"], 1.0)
        blks = pdata["orderedBlocks"]
        for b_idx, blk in enumerate(blks):
            text = blk["text"]
            bbox = blk["bbox"]
            font_scale = blk["maxFont"] / med
            if HEADER_FOOTER_LINE_RE.match(text) or MAGAZINE_KICKER_RE.match(text):
                continue
            if bbox[3] <= ph * 0.085 and font_scale < 1.15:
                continue

            is_cap, _ = _is_figure_caption_block(text, blk["isBold"])
            is_generic_sec = bool(SECTION_HEADING_RE.match(text)) and len(text) < 40
            is_big_title = (
                font_scale >= 1.40
                and 18 <= len(text) <= 240
                and not is_cap
                and not is_generic_sec
                and not NUMBERED_REF_ENTRY_RE.match(text)
            )
            if is_big_title:
                if prev_tail_evidence >= 1 or prev_prose_count >= 2:
                    return {
                        "pageIdx": p_idx,
                        "blockIdx": b_idx,
                        "title": text[:180],
                        "score": 1.0,
                        "method": "structural-magazine-boundary",
                    }
                # First big title is already at the very start of the PDF -> normal paper!
                return {"pageIdx": 0, "blockIdx": 0, "title": None, "score": 0.0, "method": "start-of-doc"}

            # Accumulate evidence of a previous article's tail BEFORE the first big title
            if _detect_skip_category(text) or NUMBERED_REF_ENTRY_RE.match(text) or re.search(
                r"\b(?:Received|Accepted|Published\s+online)\s*[:\s]\s*\d{1,2}\s+[A-Z]", text, re.I
            ):
                prev_tail_evidence += 1
            elif len(text) >= 55 and not is_cap:
                prev_prose_count += 1

    return {"pageIdx": 0, "blockIdx": 0, "title": None, "score": 0.0, "method": "start-of-doc"}


def _is_next_article_start(
    blk: dict[str, Any],
    median_font: float,
    expected_title_tokens: list[str],
    expected_title_len: int,
    is_caption: bool,
) -> tuple[bool, str | None]:
    """Detect whether a block appearing AFTER our paper's References / end-of-article markers
    actually begins a DIFFERENT adjacent magazine article."""
    text = blk["text"].strip()
    if not text or is_caption:
        return (False, None)
    # Never cut off legitimate same-paper post-reference sections (Nature Methods, Extended Data, etc.)
    if SAME_PAPER_APPENDIX_RE.match(text):
        return (False, None)
    if NUMBERED_REF_ENTRY_RE.match(text):
        return (False, None)
    if HEADER_FOOTER_LINE_RE.match(text) or FOOTNOTE_AFFILIATION_RE.match(text):
        return (False, None)

    # 1. Explicit magazine article-type kicker (REPORTS, LETTERS, ARTICLES, RESEARCH ARTICLE, NEWS & VIEWS...)
    if MAGAZINE_KICKER_RE.match(text):
        return (True, "magazine-kicker")

    # 2. A fresh Abstract / Introduction heading after our References -> unmistakably a new article
    if re.match(r"^\s*(?:Abstract|Introduction|Summary)\s*$", text, re.I):
        return (True, "new-article-front-section")

    # 3. Large title-sized font heading distinct from our own paper's title
    font_scale = blk["maxFont"] / max(median_font, 1.0)
    if font_scale >= 1.32 and 16 <= len(text) <= 240:
        # Make sure it's not a repetition of our own paper's title
        if expected_title_tokens and _title_overlap_ratio(text, expected_title_tokens, expected_title_len) >= 0.55:
            return (False, None)
        if not re.match(r"^[\d\W]+$", text):
            return (True, "large-font-new-title")

    return (False, None)

# Running journal headers/footers, repository/PMC/preprint watermarks, publisher metadata lines
HEADER_FOOTER_LINE_RE = re.compile(
    r"^(?:"
    r"(?:\d+\s*\|\s*)?(?:Nature|Science|Cell|Neuron|Nature\s+\w+|Cell\s+\w+|PNAS|eLife|PLOS\s+\w+)\s*\|.*"
    r"|(?:Europe\s+PMC\s+Funders\s+Author\s+Manuscripts(?:\s+|$))+"
    r"|(?:NIH-PA\s+Author\s+Manuscript(?:\s+|$))+"
    r"|(?:HHS\s+Public\s+Access(?:\s+|$))+"
    r"|(?:PMC\s+Author\s+Manuscript(?:\s+|$))+"
    r"|.*Author\s+manuscript;\s*available\s+in\s+PMC.*"
    r"|.*\bVOL\s+\d+\s+SCIENCE\b.*"
    r"|.*\bwww\.sciencemag\.org\b.*"
    r"|[A-Z][A-Za-z\-]+(?:\s+et\s+al\.?)?\s+Page\s+\d+\s*$"
    r"|Page\s+\d+(?:\s+of\s+\d+)?\s*$"
    r"|(?:bioRxiv|medRxiv)\s+preprint.*"
    r"|.*not\s+certified\s+by\s+peer\s+review.*"
    r"|.*copyright\s+holder\s+for\s+this\s+preprint.*"
    r"|Downloaded\s+from\s+https?://.*"
    r"|https?://doi\.org/\S+.*"
    r"|doi:\s*10\.\d+/\S+.*"
    r"|(?:Received|Accepted|Published(?:\s+online)?|Revised)\s*:\s*\d+.*"
    r"|Check\s+for\s+updates"
    r"|©\s*(?:The\s+Author|20\d\d|19\d\d).*"
    r"|Open\s+Access\s+This\s+article\s+is\s+licensed.*"
    r"|Online\s+content"
    r"|Article\s*$"
    r"|nature\s+portfolio\s*\|\s*reporting\s+summary.*"
    r")$",
    re.I,
)


def _normalize_repeat_signature(text: str) -> str:
    """Normalize digits & whitespace to detect cross-page running headers/footers/watermarks."""
    s = re.sub(r"\d+", "#", (text or "").strip().lower())
    s = re.sub(r"\s+", " ", s)
    return s


def _is_edge_or_margin_block(bbox: tuple[float, float, float, float], pw: float, ph: float) -> bool:
    x0, y0, x1, y1 = bbox
    return (
        y1 <= ph * 0.115
        or y0 >= ph * 0.875
        or x1 <= pw * 0.11
        or x0 >= pw * 0.89
    )


MARGIN_WATERMARK_RE = re.compile(
    r"(?:manuscript|downloaded|preprint|copyright|pmc|nih[-\s]?pa|author\s+manuscript|"
    r"doi\.org|https?://|creative\s*commons|license|published\s+by|all\s+rights\s+reserved|"
    r"springer|elsevier|wiley|nature\s+portfolio|cell\s+press|oxford\s+university)",
    re.I,
)


def _is_vertical_margin_watermark(
    bbox: tuple[float, float, float, float],
    pw: float,
    ph: float,
    text: str = "",
) -> bool:
    x0, y0, x1, y1 = bbox
    w = max(x1 - x0, 1.0)
    h = max(y1 - y0, 1.0)
    if not (w < 46.0 and h > w * 2.4):
        return False
    # Never mistake short figure Y-axis titles (e.g. "Normalized frequency", "Input (%)") at x=35..55pt for watermarks.
    # True vertical margin watermarks either sit at the extreme outer page edge AND span a large height,
    # or explicitly contain publisher/manuscript/URL watermark keywords.
    if text and MARGIN_WATERMARK_RE.search(text):
        return (x1 <= pw * 0.11) or (x0 >= pw * 0.89)
    extreme_edge = (x1 <= pw * 0.052) or (x0 >= pw * 0.948)
    return extreme_edge and h >= ph * 0.18


def _detect_repeated_running_chrome(doc: Any, fitz_mod: Any) -> tuple[set[str], set[str]]:
    """Pass 1: publisher-agnostic cross-page scan for repeated headers, footers, and margin watermarks.

    Returns (exact_repeated_anywhere, margin_digit_normalized_repeated).
    """
    page_count = len(doc)
    if page_count < 2:
        return (set(), set())

    exact_page_hits: dict[str, set[int]] = {}
    margin_norm_page_hits: dict[str, set[int]] = {}

    for page_idx in range(page_count):
        page = doc[page_idx]
        pw, ph = page.rect.width, page.rect.height
        raw_dict = page.get_text("dict", flags=fitz_mod.TEXT_DEHYPHENATE | fitz_mod.TEXT_PRESERVE_WHITESPACE)
        for blk in raw_dict.get("blocks", []):
            if blk.get("type") != 0:
                continue
            lines_text = ["".join(s.get("text", "") for s in line.get("spans", [])) for line in blk.get("lines", [])]
            cleaned = _normalize_text("\n".join(lines_text))
            if not cleaned or len(cleaned) > 200:
                continue
            is_cap, _ = _is_figure_caption_block(cleaned, False)
            if is_cap:
                continue

            exact_key = re.sub(r"\s+", " ", cleaned.strip().lower())
            if exact_key and len(exact_key) <= 160:
                exact_page_hits.setdefault(exact_key, set()).add(page_idx)

            if _is_edge_or_margin_block(tuple(blk["bbox"]), pw, ph):
                sig = _normalize_repeat_signature(cleaned)
                if sig:
                    margin_norm_page_hits.setdefault(sig, set()).add(page_idx)

    # Verbatim identical short text repeated across >= 3 pages anywhere (e.g., Europe PMC watermark)
    exact_repeated = {k for k, pages in exact_page_hits.items() if len(pages) >= 3}
    # Digit-normalized text repeated across >= 2 pages inside top/bottom/left/right margins (e.g., running header + page num)
    margin_repeated = {k for k, pages in margin_norm_page_hits.items() if len(pages) >= 2}
    return (exact_repeated, margin_repeated)

FOOTNOTE_AFFILIATION_RE = re.compile(
    r"^(?:"
    r"\d+\s*(?:Department|Institute|Center|Centre|School|Faculty|Division|Laboratory|Lab\b|University|College|Hospital|Howard\s+Hughes|Max\s+Planck|MRC\b).*"
    r"|[✉*†‡§]\s*(?:e-?mail|correspond|present\s+address|these\s+authors\s+contributed|to\s+whom\s+correspondence).*"
    r"|\d+\s*These\s+authors\s+contributed\s+equally.*"
    r")$",
    re.I,
)


def _is_affiliation_footnote_block(text: str, max_font: float, median_font: float, y0: float, ph: float) -> bool:
    """Detect small-font author affiliation / correspondence footnotes cleanly without touching normal prose."""
    if FOOTNOTE_AFFILIATION_RE.match(text):
        return True
    # Small-font numbered affiliation footnote (e.g., "1Cell Biology Program, Memorial Sloan-Kettering Cancer Center, New York, NY 10065, USA.")
    if (
        max_font > 0
        and max_font <= median_font * 0.92
        and y0 >= ph * 0.55
        and len(text) <= 420
        and re.match(r"^\s*(?:\d+|[*†‡§✉])\s*[A-Z]", text)
        and re.search(
            r"\b(?:University|Institute|Cancer\s+Center|Medical\s+Center|Medical\s+College|Center|Centre|College|Hospital|Department|Laboratory|School\s+of|Program|Clinic|Foundation|USA|UK|Germany|China|Japan|France|Canada|Switzerland)\b",
            text,
        )
    ):
        return True
    return False

# Pure numeric / statistical star / axis-tick / single-letter panel-label noise
PURE_NOISE_RE = re.compile(
    r"^(?:"
    r"[\d\s.,+\-\u2010-\u2015\u2212*/=%<>()\[\]±×·°:;|~^]+"
    r"|[a-zA-Z](?:\s+[a-zA-Z]){0,5}"
    r"|(?:[a-zA-Z]\s+)?\*+(?:\s+\*+)*"
    r"|(?:[\d.\-\u2013\u2212]+\s+){1,8}\*+"
    r"|(?:n\.?s\.?|P\s*[<=>]\s*[\d.eE\-]+|r\s*=\s*[\d.\-]+)"
    r")$",
    re.I,
)

# Complete figure caption regex: captures Extended Data Fig./Figure N, Supplementary Fig./Figure N, Figure/Fig. N
# Deliberately excludes "Table N" and subpanel references like "Fig. 8g);" wrapped across columns
FIGURE_CAPTION_RE = re.compile(
    r"^\s*((?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Figure|Fig\.?)\s+[S]?\d+)\b\s*([\.:\|\-\u2013\u2014]?)\s*(.*)",
    re.I | re.S,
)

SECTION_HEADING_RE = re.compile(
    r"^(?:(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+)?("
    r"Abstract|Introduction|Background|Results?|Discussion|Conclusion[s]?|"
    r"Methods?|Materials?\s+and\s+Methods?|Experimental\s+Procedures?|"
    r"STAR\s+Methods?|Key\s+Resources\s+Table|Data\s+Availability|"
    r"Code\s+Availability|Supplementary\s+Information|Extended\s+Data|"
    r"References?|Bibliography|Acknowledg?ments?|Author\s+Contributions?|"
    r"Funding|Competing\s+Interests?|Conflicts?\s+of\s+Interest|"
    r"Declaration\s+of\s+(?:Competing\s+)?Interests?"
    r")\b",
    re.I,
)


def _normalize_text(raw: str) -> str:
    """Clean PUA PDF math glyph garbage, hyphenated line breaks, and excess whitespace."""
    if not raw:
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    # Strip Private-Use-Area PDF font glyphs (e.g., \uf8f8 \uf8f7) and replacement chars
    text = re.sub(r"[\ue000-\uf8ff\ufffd]", "", text)
    # Normalize unicode thin/en/em/non-breaking spaces to normal ASCII space
    text = re.sub(r"[\u00a0\u2000-\u200b\u202f\u205f\u3000]", " ", text)
    # Rejoin soft hyphenation across line breaks (e.g., "neuro-\nplasticity" -> "neuroplasticity")
    text = re.sub(r"([A-Za-z])-\n([a-z])", r"\1\2", text)
    # Collapse single line wraps inside a block into spaces
    text = re.sub(r"[ \t]*\n[ \t]*", " ", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def _is_figure_caption_block(text: str, is_bold: bool = False) -> tuple[bool, str | None]:
    if not text or re.match(r"^\s*(?:Extended\s+Data\s+|Supplementary\s+)?Table\s+\d+", text, re.I):
        return (False, None)
    fig_match = FIGURE_CAPTION_RE.match(text)
    if not fig_match:
        return (False, None)
    candidate_label = re.sub(r"\s+", " ", fig_match.group(1)).strip()
    sep_char = (fig_match.group(2) or "").strip()
    rest = (fig_match.group(3) or "").strip()
    # Reject body-text inline/column-wrap references like "Fig. 8g); ...", "Fig. 2a, b ...", "Fig. 3–5 ..."
    if re.match(r"^[)\]};,]", rest):
        return (False, None)
    if sep_char in ("-", "\u2013", "\u2014") and re.match(r"^(?:[S]?\d+|[a-z]\b)", rest):
        return (False, None)
    has_punct_sep = bool(sep_char)
    if (
        has_punct_sep
        or (is_bold and len(rest) > 15)
        or (
            len(rest) > 25
            and not re.match(
                r"^(?:shows|illustrates|demonstrates|depicts|presents|summarizes|compares|displays|reveals|"
                r"is|are|was|were|has|have|can|may|and|or|in|of|to|for|with|also|further)\b",
                rest,
                re.I,
            )
            and bool(re.match(r"^[A-Z]", rest))
        )
    ):
        return (True, candidate_label)
    return (False, None)


def _is_valid_heading(text: str, max_font: float, median_font: float, is_bold: bool) -> bool:
    if not text or len(text) < 4 or len(text) > 130:
        return False
    if text.endswith("."):
        return False
    if PURE_NOISE_RE.match(text):
        return False
    if HEADER_FOOTER_LINE_RE.match(text) or FOOTNOTE_AFFILIATION_RE.match(text):
        return False
    # Must contain at least 3 letters or 2 CJK characters and not be p-value stars / formula fragments
    alpha_count = len(re.findall(r"[A-Za-z\u4e00-\u9fff]", text))
    if alpha_count < 3:
        return False
    if "*" in text or "=" in text or "∑" in text or "∏" in text:
        return False
    if SECTION_HEADING_RE.match(text):
        return True
    if (max_font >= median_font * 1.12 or is_bold) and not re.match(r"^[\d\W]+", text):
        return True
    return False


def _block_overlaps_figure(bbox: tuple[float, float, float, float], fig_zones: list[Any], fitz_mod: Any) -> bool:
    if not fig_zones:
        return False
    r = fitz_mod.Rect(bbox)
    area = max(r.width * r.height, 1.0)
    cx = (r.x0 + r.x1) * 0.5
    cy = (r.y0 + r.y1) * 0.5
    for z in fig_zones:
        if z.x0 <= cx <= z.x1 and z.y0 <= cy <= z.y1:
            return True
        inter = r & z
        if not inter.is_empty and (inter.width * inter.height) / area >= 0.42:
            return True
    return False


def _is_orphan_figure_label_noise(text: str, is_heading: bool, is_caption: bool) -> bool:
    """Catch stray figure axis labels / short fragments sitting just outside a graphic bbox."""
    if is_heading or is_caption:
        return False
    clean = text.strip()
    if not clean:
        return True
    if PURE_NOISE_RE.match(clean):
        return True
    # Drop short non-sentence axis labels (e.g. "Ripple amplitude", "Pupil size", "Ablated model", "GLM")
    if len(clean) < 38 and not re.search(r"[.!?。！？:;]$", clean):
        words = clean.split()
        # Allow genuine short title/author lines only if > 4 words with sentence verbs; drop short 1-4 word labels
        if len(words) <= 5 and not re.search(r"\b(?:is|are|was|were|has|have|had|can|will|show|shows|showed|found|observed|suggest|indicate|demonstrate)\b", clean, re.I):
            return True
    return False


def _is_sentence_incomplete(text: str) -> bool:
    """Detect whether an English body paragraph ended mid-sentence (broken across column/page/figure)."""
    s = (text or "").rstrip()
    if not s:
        return False
    # Unclosed parentheses or square brackets -> definitely broken mid-sentence
    if s.count("(") > s.count(")") or s.count("[") > s.count("]"):
        return True
    # Soft hyphen at end
    if s.endswith("-") and len(s) >= 2 and s[-2].isalpha():
        return True
    # Strip trailing citation superscripts/brackets/closing quotes to check real sentence terminator
    core = re.sub(r"(?:[\s\"”’\)\]]+|(?<=[.!?])\d+(?:[–—,\-]\d+)*)+$", "", s).rstrip()
    if not core:
        return False
    # Ends with comma, semicolon, or conjunction/preposition/article/determiner -> definitely incomplete
    if re.search(r"[,;]$", core):
        return True
    if re.search(
        r"\b(?:the|a|an|of|in|on|at|to|for|with|by|from|as|and|or|nor|but|that|which|who|whose|where|when|while|whereas|although|though|because|since|into|onto|upon|over|under|between|among|through|during|without|within|via|than|its|their|our|his|her|these|those|this|such|both|either|neither|canonical|classic|classical|well-known|following|including)\s*$",
        core,
        re.I,
    ):
        return True
    # Does NOT end with terminal sentence punctuation (. ! ? : or footnote number after punctuation)
    if not re.search(r"[.!?:。！？]$", core):
        # Allow trailing citation digits right after a period like "response2,8." or "genes10." -> handled above;
        # if it ends with a plain word + digits without period (e.g. "pathologies1–3" without "."), still check if last char is not terminal
        if not re.search(r"[.!?][0-9,\-–—\s]*$", s):
            return True
    return False


def _starts_like_continuation(text: str, prev_text: str = "") -> bool:
    """Check whether a paragraph begins mid-sentence (continuing the previous paragraph)."""
    s = (text or "").lstrip()
    if not s:
        return False
    # Starts with lowercase letter (e.g. "hydrazone) did not...", "reactivation comes...")
    if s[0].islower():
        return True
    # Starts with stray closing punctuation/bracket (e.g. ") and...", ", which...")
    if s[0] in "),;:]":
        return True
    # Closes an unclosed parenthesis/bracket from previous paragraph
    if prev_text:
        if prev_text.count("(") > prev_text.count(")") and ")" in s[:120]:
            first_close = s.find(")")
            first_open = s.find("(")
            if first_close != -1 and (first_open == -1 or first_close < first_open):
                return True
        if prev_text.count("[") > prev_text.count("]") and "]" in s[:120]:
            first_close = s.find("]")
            first_open = s.find("[")
            if first_close != -1 and (first_open == -1 or first_close < first_open):
                return True
    return False


def _join_texts(prev_text: str, cur_text: str) -> str:
    p = prev_text.rstrip()
    c = cur_text.lstrip()
    if p.endswith("-") and len(p) >= 2 and p[-2].isalpha():
        return p[:-1] + c
    # Rejoin magazine drop-cap letter attached to end of preceding abstract block (e.g. "...response. M" + "itochondria")
    if len(p) >= 3 and p[-1].isupper() and p[-2] == " " and c and c[0].islower():
        return p + c
    return p + " " + c


def _merge_broken_paragraphs(paragraphs: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """Rejoin body paragraphs split across column breaks, page breaks, or intervening floating figure captions."""
    if not paragraphs:
        return ([], 0)
    merged: list[dict[str, Any]] = []
    merge_count = 0

    for p in paragraphs:
        is_body = (not p["isHeading"]) and (not p["isCaption"])
        if is_body and merged:
            # Look backward for the most recent body paragraph (allowing at most 2 floating captions in between!)
            target_idx = -1
            captions_between = 0
            for back_idx in range(len(merged) - 1, -1, -1):
                cand = merged[back_idx]
                if cand["isCaption"]:
                    captions_between += 1
                    if captions_between > 3:
                        break
                    continue
                if cand["isHeading"]:
                    # Never merge across a real section heading
                    break
                target_idx = back_idx
                break

            if target_idx >= 0:
                prev_para = merged[target_idx]
                if p["page"] - prev_para["page"] <= 2:
                    prev_incomplete = _is_sentence_incomplete(prev_para["text"])
                    cur_cont = _starts_like_continuation(p["text"], prev_para["text"])
                    # Merge if:
                    # 1. Previous paragraph clearly ended mid-sentence (even if continuation starts with uppercase acronym like UPR/CHOP/Fig.!)
                    # 2. Or current paragraph clearly starts mid-sentence (lowercase / stray closing paren), even across an intervening figure plate page!
                    if prev_incomplete or cur_cont:
                        prev_para["text"] = _join_texts(prev_para["text"], p["text"])
                        merge_count += 1
                        continue

        merged.append(p)

    # Re-index sequentially so IDs remain clean P0001..Pnnnn
    for idx, p in enumerate(merged, 1):
        p["id"] = f"P{idx:04d}"
    return (merged, merge_count)


INLINE_SKIP_SECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("references", re.compile(r"^\s*(?:\d+\.?\s+)?(?:references(?:\s+and\s+notes)?|bibliography|literature\s+cited|works\s+cited)\s+(?:1\.|\[1\])\s+", re.I)),
    ("acknowledgments", re.compile(r"^\s*(?:acknowledg?ments?)\s*[:.]\s+\S+", re.I)),
    ("author_contributions", re.compile(r"^\s*(?:author\s+contributions?)\s*[:.]\s+\S+", re.I)),
    ("funding", re.compile(r"^\s*(?:funding|financial\s+support|grant\s+support)\s*[:.]\s+\S+", re.I)),
    ("competing_interests", re.compile(r"^\s*(?:competing\s+interests?|conflicts?\s+of\s+interest|declaration\s+of\s+(?:competing\s+)?interests?)\s*[:.]\s+\S+", re.I)),
    ("additional_info", re.compile(r"^\s*supplementary\s+materials?\s+(?:www\.|https?://)", re.I)),
]


def _detect_skip_category(heading_text: str) -> str | None:
    clean = heading_text.strip()
    if not clean:
        return None
    if len(clean) <= 120:
        for cat, pat in SKIP_SECTION_PATTERNS:
            if pat.match(clean):
                return cat
    for cat, pat in INLINE_SKIP_SECTION_PATTERNS:
        if pat.match(clean):
            return cat
    return None


def _find_three_column_gutters(
    blocks: list[dict[str, Any]],
    page_width: float,
    page_height: float,
) -> tuple[bool, tuple[float, float]]:
    """Detect a 3-column academic magazine layout (e.g., Science, PNAS, Cell Reviews).

    Sweeps two vertical whitespace gutters g1 in [28%, 40%] and g2 in [60%, 72%] of page width,
    verifying genuine body text in all three columns with side-by-side vertical overlap.
    """
    if not blocks or page_width <= 0:
        return (False, (page_width / 3.0, page_width * 2.0 / 3.0))

    # Estimate body prose font size from substantial text blocks (>=60 chars) so tiny figure labels
    # on figure-heavy 2-column Nature pages cannot falsely trigger 3-column detection.
    prose_fonts = sorted(
        b.get("maxFont", 0.0)
        for b in blocks
        if len(b["text"]) >= 60 and b.get("maxFont", 0.0) > 0
    )
    body_font_ref = prose_fonts[len(prose_fonts) // 2] if prose_fonts else 0.0
    min_3col_font = body_font_ref * 0.78 if body_font_ref >= 7.0 else 0.0

    narrow3 = [
        b
        for b in blocks
        if (b["bbox"][2] - b["bbox"][0]) < page_width * 0.38
        and b["bbox"][3] > page_height * 0.06
        and b["bbox"][1] < page_height * 0.94
        and len(b["text"]) >= 12
        and (min_3col_font <= 0.0 or b.get("maxFont", body_font_ref) >= min_3col_font)
    ]
    if len(narrow3) < 3:
        return (False, (page_width / 3.0, page_width * 2.0 / 3.0))

    # Guard against 2-column pages (e.g., Nature) whose bottom body prose sits cleanly in 2 wide
    # columns (~40%-52% width) while top figure panels contain scattered narrow labels.
    mid_x = page_width * 0.5
    two_col_tol = page_width * 0.03
    two_col_left = [
        b for b in blocks
        if 0.37 * page_width <= (b["bbox"][2] - b["bbox"][0]) <= 0.54 * page_width
        and b["bbox"][2] <= mid_x + two_col_tol
        and len(b["text"]) >= 60
    ]
    two_col_right = [
        b for b in blocks
        if 0.37 * page_width <= (b["bbox"][2] - b["bbox"][0]) <= 0.54 * page_width
        and b["bbox"][0] >= mid_x - two_col_tol
        and len(b["text"]) >= 60
    ]
    two_col_prose_chars = sum(len(b["text"]) for b in two_col_left + two_col_right)
    narrow3_chars = sum(len(b["text"]) for b in narrow3)
    if two_col_left and two_col_right and two_col_prose_chars > narrow3_chars:
        return (False, (page_width / 3.0, page_width * 2.0 / 3.0))

    tol = page_width * 0.02
    best_gutters = (page_width / 3.0, page_width * 2.0 / 3.0)
    best_score = -1.0
    best_valid = False

    def _span_overlap(bs_a: list[dict[str, Any]], bs_b: list[dict[str, Any]]) -> float:
        a0, a1 = min(b["bbox"][1] for b in bs_a), max(b["bbox"][3] for b in bs_a)
        b0, b1 = min(b["bbox"][1] for b in bs_b), max(b["bbox"][3] for b in bs_b)
        return max(0.0, min(a1, b1) - max(a0, b0))

    for p1 in range(29, 41, 2):
        g1 = page_width * (p1 / 100.0)
        for p2 in range(60, 72, 2):
            if p2 - p1 < 24:
                continue
            g2 = page_width * (p2 / 100.0)
            c1 = [b for b in narrow3 if b["bbox"][2] <= g1 + tol]
            c2 = [b for b in narrow3 if b["bbox"][0] >= g1 - tol and b["bbox"][2] <= g2 + tol]
            c3 = [b for b in narrow3 if b["bbox"][0] >= g2 - tol]
            if not c1 or not c2 or not c3:
                continue

            ov12 = _span_overlap(c1, c2)
            ov23 = _span_overlap(c2, c3)
            ov13 = _span_overlap(c1, c3)
            # Require real vertical overlap across at least 2 column pairs
            pairs_overlapping = sum(1 for ov in (ov12, ov23, ov13) if ov >= 15.0)
            if pairs_overlapping < 2:
                continue

            crossings = sum(
                1
                for b in narrow3
                if (b["bbox"][0] < g1 - tol and b["bbox"][2] > g1 + tol)
                or (b["bbox"][0] < g2 - tol and b["bbox"][2] > g2 + tol)
            )
            if crossings > max(1, len(narrow3) // 4):
                continue

            sym_bonus = 1.0 - (abs(p1 - 35) + abs(p2 - 65)) / 40.0
            score = (
                (ov12 + ov23 + ov13) * 0.5
                + (len(c1) + len(c2) + len(c3)) * 28.0
                - crossings * 90.0
                + sym_bonus * 30.0
            )
            if score > best_score:
                best_score = score
                best_gutters = (g1, g2)
                best_valid = True

    return (best_valid, best_gutters)


def _find_two_column_gutter(
    blocks: list[dict[str, Any]],
    page_width: float,
    page_height: float,
) -> tuple[bool, float]:
    """Histogram-projection vertical whitespace gutter detector.

    Finds the true column gutter anywhere within [38%, 62%] of page width (handling asymmetric margins
    such as Europe PMC watermarks), and verifies real side-by-side text on both sides even if one
    column contains only 1 tall paragraph (e.g., Nature Page 1) or short staggered paragraphs.
    """
    if not blocks or page_width <= 0:
        return (False, page_width * 0.5)

    # Consider body-zone narrow blocks (<56% page width, outside top/bottom chrome edges)
    narrow = [
        b
        for b in blocks
        if (b["bbox"][2] - b["bbox"][0]) < page_width * 0.56
        and b["bbox"][3] > page_height * 0.08
        and b["bbox"][1] < page_height * 0.92
        and len(b["text"]) >= 12
    ]
    if len(narrow) < 2:
        return (False, page_width * 0.5)

    # Sweep candidate gutter X positions from 38% to 62% of page width in 2% steps
    best_gutter = page_width * 0.5
    best_score = -1.0
    best_valid = False

    for pct in range(38, 63, 2):
        gx = page_width * (pct / 100.0)
        tol = page_width * 0.025
        left_b = [b for b in narrow if b["bbox"][2] <= gx + tol]
        right_b = [b for b in narrow if b["bbox"][0] >= gx - tol]
        if not left_b or not right_b:
            continue

        # 1. Direct block-to-block vertical overlap
        overlap_total = 0.0
        for lb in left_b:
            ly0, ly1 = lb["bbox"][1], lb["bbox"][3]
            for rb in right_b:
                ry0, ry1 = rb["bbox"][1], rb["bbox"][3]
                ov = min(ly1, ry1) - max(ly0, ry0)
                if ov >= 8.0:
                    overlap_total += ov

        # 2. Column-span vertical overlap (catches staggered short paragraphs in true 2-column grids)
        left_y0 = min(b["bbox"][1] for b in left_b)
        left_y1 = max(b["bbox"][3] for b in left_b)
        right_y0 = min(b["bbox"][1] for b in right_b)
        right_y1 = max(b["bbox"][3] for b in right_b)
        span_overlap = min(left_y1, right_y1) - max(left_y0, right_y0)

        has_real_side_by_side = (overlap_total >= 10.0) or (
            span_overlap >= 45.0 and (len(left_b) + len(right_b)) >= 3
        )
        if not has_real_side_by_side:
            continue

        # Count how many narrow prose blocks cross the candidate gutter (fewer crossings = cleaner gutter)
        crossings = sum(1 for b in narrow if b["bbox"][0] < gx - tol and b["bbox"][2] > gx + tol)
        center_bonus = 1.0 - abs(pct - 50) / 30.0
        score = (
            overlap_total
            + max(span_overlap, 0.0) * 0.4
            + (len(left_b) + len(right_b)) * 20.0
            - crossings * 65.0
            + center_bonus * 25.0
        )
        if score > best_score:
            best_score = score
            best_gutter = gx
            best_valid = True

    return (best_valid, best_gutter)


def _order_three_column_band(
    band_blocks: list[dict[str, Any]],
    band_idx_start: int,
) -> tuple[list[dict[str, Any]], int]:
    """Order blocks inside a 3-column horizontal band (handling col-1-2 / col-2-3 2-column spans cleanly)."""
    has_12 = any(b["column"] == "col-1-2" for b in band_blocks)
    has_23 = any(b["column"] == "col-2-3" for b in band_blocks)

    def _y_key(b: dict[str, Any]) -> tuple[float, float]:
        return (round(b["bbox"][1], 1), round(b["bbox"][0], 1))

    out: list[dict[str, Any]] = []
    if has_12 and not has_23:
        # Left 2 columns (col-1, col-2, col-1-2) flow top->bottom across col-1-2 dividers, THEN col-3 top->bottom
        left_area = [b for b in band_blocks if b["column"] in ("col-1", "col-2", "col-1-2")]
        col3 = sorted([b for b in band_blocks if b["column"] == "col-3"], key=_y_key)
        spans12 = sorted([b for b in left_area if b["column"] == "col-1-2"], key=_y_key)
        narrow12 = [b for b in left_area if b["column"] in ("col-1", "col-2")]
        placed: set[int] = set()
        sub_idx = 0
        for sp in spans12:
            sy0 = sp["bbox"][1]
            above = [b for b in narrow12 if id(b) not in placed and (b["bbox"][1] + b["bbox"][3]) * 0.5 < sy0]
            if above:
                c1 = sorted([b for b in above if b["column"] == "col-1"], key=_y_key)
                c2 = sorted([b for b in above if b["column"] == "col-2"], key=_y_key)
                for b in c1 + c2:
                    b["bandIndex"] = band_idx_start
                    b["subBandIndex"] = sub_idx
                    placed.add(id(b))
                out.extend(c1)
                out.extend(c2)
                sub_idx += 1
            sp["bandIndex"] = band_idx_start
            sp["subBandIndex"] = sub_idx
            placed.add(id(sp))
            out.append(sp)
            sub_idx += 1
        rem = [b for b in narrow12 if id(b) not in placed]
        if rem:
            c1 = sorted([b for b in rem if b["column"] == "col-1"], key=_y_key)
            c2 = sorted([b for b in rem if b["column"] == "col-2"], key=_y_key)
            for b in c1 + c2:
                b["bandIndex"] = band_idx_start
                b["subBandIndex"] = sub_idx
            out.extend(c1)
            out.extend(c2)
        for b in col3:
            b["bandIndex"] = band_idx_start
            b["subBandIndex"] = 0
        out.extend(col3)
        return (out, band_idx_start + 1)

    if has_23 and not has_12:
        col1 = sorted([b for b in band_blocks if b["column"] == "col-1"], key=_y_key)
        for b in col1:
            b["bandIndex"] = band_idx_start
            b["subBandIndex"] = 0
        out.extend(col1)
        right_area = [b for b in band_blocks if b["column"] in ("col-2", "col-3", "col-2-3")]
        spans23 = sorted([b for b in right_area if b["column"] == "col-2-3"], key=_y_key)
        narrow23 = [b for b in right_area if b["column"] in ("col-2", "col-3")]
        placed2: set[int] = set()
        sub_idx = 0
        for sp in spans23:
            sy0 = sp["bbox"][1]
            above = [b for b in narrow23 if id(b) not in placed2 and (b["bbox"][1] + b["bbox"][3]) * 0.5 < sy0]
            if above:
                c2 = sorted([b for b in above if b["column"] == "col-2"], key=_y_key)
                c3 = sorted([b for b in above if b["column"] == "col-3"], key=_y_key)
                for b in c2 + c3:
                    b["bandIndex"] = band_idx_start
                    b["subBandIndex"] = sub_idx
                    placed2.add(id(b))
                out.extend(c2)
                out.extend(c3)
                sub_idx += 1
            sp["bandIndex"] = band_idx_start
            sp["subBandIndex"] = sub_idx
            placed2.add(id(sp))
            out.append(sp)
            sub_idx += 1
        rem2 = [b for b in narrow23 if id(b) not in placed2]
        if rem2:
            c2 = sorted([b for b in rem2 if b["column"] == "col-2"], key=_y_key)
            c3 = sorted([b for b in rem2 if b["column"] == "col-3"], key=_y_key)
            for b in c2 + c3:
                b["bandIndex"] = band_idx_start
                b["subBandIndex"] = sub_idx
            out.extend(c2)
            out.extend(c3)
        return (out, band_idx_start + 1)

    # Pure 3-column band: col-1 -> col-2 -> col-3
    c1 = sorted([b for b in band_blocks if b["column"] == "col-1"], key=_y_key)
    c2 = sorted([b for b in band_blocks if b["column"] == "col-2"], key=_y_key)
    c3 = sorted([b for b in band_blocks if b["column"] == "col-3"], key=_y_key)
    others = sorted([b for b in band_blocks if b["column"] not in ("col-1", "col-2", "col-3")], key=_y_key)
    for b in c1 + c2 + c3 + others:
        b["bandIndex"] = band_idx_start
        b["subBandIndex"] = 0
    return (c1 + c2 + c3 + others, band_idx_start + 1)


def _split_blocks_by_horizontal_title_gap(
    blocks: list[dict[str, Any]],
    page_height: float,
) -> list[list[dict[str, Any]]]:
    """Split a multi-column page into separate horizontal bands wherever a clean full-width
    whitespace/rule gap separates vertically stacked articles (e.g., Science magazine Page 1
    where the previous article fills all 3 columns of the top half and our article starts in
    the bottom half below a horizontal rule)."""
    if len(blocks) < 4:
        return [blocks]
    # Compute merged vertical intervals across all columns
    intervals = sorted((b["bbox"][1], b["bbox"][3]) for b in blocks)
    merged_iv: list[list[float]] = []
    for y0, y1 in intervals:
        if not merged_iv or y0 > merged_iv[-1][1] + 16.0:
            merged_iv.append([y0, y1])
        else:
            if y1 > merged_iv[-1][1]:
                merged_iv[-1][1] = y1

    if len(merged_iv) <= 1:
        return [blocks]

    # Only cut at clean horizontal gaps that immediately precede a large-font article title
    # (never split merely because a tall figure plate leaves vertical text whitespace above its caption!)
    median_f = sorted(b.get("maxFont", 10.0) for b in blocks)[len(blocks) // 2]
    cut_ys: list[float] = []
    for i in range(len(merged_iv) - 1):
        gap_top = merged_iv[i][1]
        gap_bot = merged_iv[i + 1][0]
        gap = gap_bot - gap_top
        below_blocks = [b for b in blocks if b["bbox"][1] >= gap_bot - 1.0 and b["bbox"][1] <= gap_bot + 120.0]
        has_big_title_below = any(b.get("maxFont", 0.0) >= median_f * 1.35 and len(b["text"]) >= 16 for b in below_blocks)
        if gap >= 20.0 and has_big_title_below:
            cut_ys.append((gap_top + gap_bot) * 0.5)

    if not cut_ys:
        return [blocks]

    groups: list[list[dict[str, Any]]] = []
    prev_y = -1e9
    for cy in cut_ys:
        grp = [b for b in blocks if prev_y <= (b["bbox"][1] + b["bbox"][3]) * 0.5 < cy]
        if grp:
            groups.append(grp)
        prev_y = cy
    tail = [b for b in blocks if (b["bbox"][1] + b["bbox"][3]) * 0.5 >= prev_y]
    if tail:
        groups.append(tail)
    return groups if len(groups) > 1 else [blocks]


def _sort_blocks_reading_order(
    blocks: list[dict[str, Any]],
    page_width: float,
    page_height: float,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Detect per-page layout (1-column, 2-column, or 3-column multi-band) and sort blocks in true reading order.

    Annotates each block with `column` ("full" | "left" | "right" | "col-1" | "col-2" | "col-3" | "col-1-2" | "col-2-3")
    and `bandIndex` so the translated HTML can faithfully mirror the original paper's exact layout!
    """
    header_limit = page_height * 0.055
    footer_limit = page_height * 0.945

    filtered: list[dict[str, Any]] = []
    for b in blocks:
        x0, y0, x1, y1 = b["bbox"]
        text = b["text"].strip()
        if not text:
            continue
        if (y1 <= header_limit or y0 >= footer_limit) and len(text) <= 85:
            if re.match(r"^[\d\s\-–—|/]+$", text) or len(text) < 40:
                continue
        filtered.append(b)

    if not filtered:
        return ([], {"columnCount": 1, "gutterX": round(page_width * 0.5, 1), "layoutMode": "single-column"})

    # Check 3-column layout FIRST (e.g., Science magazine / PNAS / 3-column journals)
    is_three_column, (g1, g2) = _find_three_column_gutters(filtered, page_width, page_height)
    if is_three_column:
        tol3 = page_width * 0.02
        wide3: list[dict[str, Any]] = []
        col3_blocks: list[dict[str, Any]] = []
        for b in filtered:
            x0, y0, x1, y1 = b["bbox"]
            width = x1 - x0
            crosses_g1 = x0 < g1 - tol3 and x1 > g1 + tol3
            crosses_g2 = x0 < g2 - tol3 and x1 > g2 + tol3
            if (crosses_g1 and crosses_g2) or width >= page_width * 0.72:
                b["column"] = "full"
                wide3.append(b)
            elif crosses_g1:
                b["column"] = "col-1-2"
                col3_blocks.append(b)
            elif crosses_g2:
                b["column"] = "col-2-3"
                col3_blocks.append(b)
            else:
                cx = (x0 + x1) * 0.5
                if cx <= g1:
                    b["column"] = "col-1"
                elif cx <= g2:
                    b["column"] = "col-2"
                else:
                    b["column"] = "col-3"
                col3_blocks.append(b)

        wide3.sort(key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
        ordered3: list[dict[str, Any]] = []
        band_idx3 = 0
        placed3: set[int] = set()

        for wb in wide3:
            wy0 = wb["bbox"][1]
            band_cols = [cb for cb in col3_blocks if id(cb) not in placed3 and (cb["bbox"][1] + cb["bbox"][3]) * 0.5 < wy0]
            if band_cols:
                for sub_grp in _split_blocks_by_horizontal_title_gap(band_cols, page_height):
                    chunk, band_idx3 = _order_three_column_band(sub_grp, band_idx3)
                    for c in chunk:
                        placed3.add(id(c))
                    ordered3.extend(chunk)
            wb["bandIndex"] = band_idx3
            wb["subBandIndex"] = 0
            placed3.add(id(wb))
            ordered3.append(wb)
            band_idx3 += 1

        tail3 = [cb for cb in col3_blocks if id(cb) not in placed3]
        if tail3:
            for sub_grp in _split_blocks_by_horizontal_title_gap(tail3, page_height):
                chunk, band_idx3 = _order_three_column_band(sub_grp, band_idx3)
                ordered3.extend(chunk)

        return (
            ordered3,
            {
                "columnCount": 3,
                "gutters": [round(g1, 1), round(g2, 1)],
                "layoutMode": "three-column-mixed" if (wide3 or any(b["column"] in ("col-1-2", "col-2-3") for b in col3_blocks)) else "three-column",
            },
        )

    is_two_column, gutter_x = _find_two_column_gutter(filtered, page_width, page_height)

    if not is_two_column:
        ordered = sorted(filtered, key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
        for b in ordered:
            b["column"] = "full"
            b["bandIndex"] = 0
        return (
            ordered,
            {"columnCount": 1, "gutterX": round(gutter_x, 1), "layoutMode": "single-column"},
        )

    # Multi-band two-column partitioning:
    # Full-width / gutter-spanning elements (title, abstract, spanning figures/captions) act as horizontal band
    # separators, preserving exact layout when a page mixes full-width top/middle/bottom sections with 2-column bands!
    tol = page_width * 0.025
    wide_blocks: list[dict[str, Any]] = []
    col_blocks: list[dict[str, Any]] = []

    for b in filtered:
        x0, y0, x1, y1 = b["bbox"]
        width = x1 - x0
        crosses_gutter = x0 < gutter_x - tol and x1 > gutter_x + tol
        is_wide = crosses_gutter or width >= page_width * 0.56
        if is_wide:
            b["column"] = "full"
            wide_blocks.append(b)
        else:
            cx = (x0 + x1) * 0.5
            b["column"] = "left" if cx <= gutter_x else "right"
            col_blocks.append(b)

    wide_blocks.sort(key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))

    # Partition column blocks into vertical bands separated by wide_blocks' vertical intervals
    ordered_out: list[dict[str, Any]] = []
    band_idx = 0
    prev_y = -1e9

    for wb in wide_blocks:
        wy0, wy1 = wb["bbox"][1], wb["bbox"][3]
        band_cols = [cb for cb in col_blocks if prev_y <= (cb["bbox"][1] + cb["bbox"][3]) * 0.5 < wy0]
        if band_cols:
            lefts = sorted([c for c in band_cols if c["column"] == "left"], key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
            rights = sorted([c for c in band_cols if c["column"] == "right"], key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
            for c in lefts + rights:
                c["bandIndex"] = band_idx
            ordered_out.extend(lefts)
            ordered_out.extend(rights)
            band_idx += 1

        wb["bandIndex"] = band_idx
        ordered_out.append(wb)
        band_idx += 1
        prev_y = wy0 + 1e-3  # ensure each col_block is assigned to at most one band

    # Remaining column blocks below the last wide block
    tail_cols = [cb for cb in col_blocks if (cb["bbox"][1] + cb["bbox"][3]) * 0.5 >= prev_y]
    # Guard against any col_block whose midpoint fell right inside a wide block's [wy0, wy1]
    placed_ids = {id(x) for x in ordered_out}
    tail_cols = [cb for cb in col_blocks if id(cb) not in placed_ids]
    if tail_cols:
        lefts = sorted([c for c in tail_cols if c["column"] == "left"], key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
        rights = sorted([c for c in tail_cols if c["column"] == "right"], key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))
        for c in lefts + rights:
            c["bandIndex"] = band_idx
        ordered_out.extend(lefts)
        ordered_out.extend(rights)

    return (
        ordered_out,
        {
            "columnCount": 2,
            "gutterX": round(gutter_x, 1),
            "layoutMode": "two-column-mixed" if wide_blocks else "two-column",
        },
    )


def _collect_graphic_rects(page: Any, fitz_mod: Any) -> list[Any]:
    """Collect real graphic bounding boxes (raster images + substantial vector drawings) on a page."""
    rects: list[Any] = []
    page_rect = page.rect
    min_dim = 32.0

    # 1. Raster images (include narrow Western blot / gel bands like 48x12pt while skipping tiny dots & page backgrounds)
    try:
        for img_info in page.get_image_info(xrefs=True):
            bbox = img_info.get("bbox")
            if not bbox:
                continue
            r = fitz_mod.Rect(bbox) & page_rect
            if (r.width >= min_dim and r.height >= 8.0) or (r.width >= 16.0 and r.height >= 16.0):
                # Ignore full-page decorative backgrounds (>96% area)
                if (r.width * r.height) < (page_rect.width * page_rect.height * 0.96):
                    rects.append(r)
    except Exception:
        pass

    # 2. Vector drawings clustered into regions (charts, plots, pathways)
    try:
        drawings = page.get_drawings()
        total_items = sum(len(d.get("items") or []) for d in drawings) if drawings else 0
        if drawings and (len(drawings) >= 3 or total_items >= 4):
            # Group drawings by proximity, ignoring tiny 1px borders or full-page frames
            d_rects: list[Any] = []
            for d in drawings:
                r = d.get("rect")
                if not r:
                    continue
                r = fitz_mod.Rect(r) & page_rect
                if r.is_empty:
                    continue
                if r.width > page_rect.width * 0.95 and r.height > page_rect.height * 0.92:
                    continue
                if r.width < 2 and r.height < 2:
                    continue
                d_rects.append(r)

            # Merge overlapping / nearby vector rects (within 24pt)
            merged: list[Any] = []
            for r in d_rects:
                expanded = fitz_mod.Rect(r.x0 - 20, r.y0 - 20, r.x1 + 20, r.y1 + 20)
                hit_idx = -1
                for idx, m in enumerate(merged):
                    if m.intersects(expanded):
                        merged[idx] = m | r
                        hit_idx = idx
                        break
                if hit_idx == -1:
                    merged.append(fitz_mod.Rect(r))

            # Second pass merge
            changed = True
            while changed:
                changed = False
                out: list[Any] = []
                for m in merged:
                    exp = fitz_mod.Rect(m.x0 - 16, m.y0 - 16, m.x1 + 16, m.y1 + 16)
                    placed = False
                    for idx, o in enumerate(out):
                        if o.intersects(exp):
                            out[idx] = o | m
                            placed = True
                            changed = True
                            break
                    if not placed:
                        out.append(m)
                merged = out

            for m in merged:
                if m.width >= 70 and m.height >= 55:
                    rects.append(m)
    except Exception:
        pass

    # Merge overlapping raster+vector boxes using tight horizontal margin (6pt) so side-by-side column figures
    # (e.g., Nature 2-col Fig. 1 & Fig. 2 separated by a 10-12pt gutter) NEVER fuse across columns!
    final_rects: list[Any] = []
    for r in rects:
        exp = fitz_mod.Rect(r.x0 - 6.0, r.y0 - 14.0, r.x1 + 6.0, r.y1 + 14.0)
        merged_flag = False
        for idx, f in enumerate(final_rects):
            if f.intersects(exp):
                final_rects[idx] = f | r
                merged_flag = True
                break
        if not merged_flag:
            final_rects.append(fitz_mod.Rect(r))
    return final_rects


def _assign_graphics_to_captions(
    page_graphics: list[Any],
    caption_entries: list[tuple[int, Any, str]],
    page_height: float,
) -> dict[int, list[Any]]:
    """Assign each graphic rect exclusively to its best-matching caption on the page.

    Key guarantees:
    1) A graphic sitting directly ABOVE a caption in the same horizontal span (v_gap <= 80pt) ALWAYS beats
       a side-by-side caption in an adjacent column (fixes Nature p.2 Fig. 1 stealing Fig. 2's graphic!).
    2) Vertically stacked figures (e.g., Science p.2 Fig. 1 top + Fig. 2 bottom) NEVER cross an intervening
       caption to steal graphics from the upper figure.
    3) Tall top-of-page figures (up to 85% of page height above caption, e.g., Nature p.4 Fig. 4) keep
       their top panels instead of being chopped at 260pt.
    """
    graphics_by_cap_idx: dict[int, list[Any]] = {}
    max_above_dist = max(320.0, page_height * 0.85)
    for g in page_graphics:
        # Check if any caption sits closely directly below g with real horizontal overlap
        has_close_below_cap = any(
            g.y1 <= cr2.y0 + 20.0
            and (cr2.y0 - g.y1) <= 85.0
            and (min(g.x1, cr2.x1) - max(g.x0, cr2.x0)) > 0.0
            for _bi2, cr2, _lab2 in caption_entries
        )

        best_cap_i = -1
        best_dist = 1e9
        for b_i, cr, _f_lab in caption_entries:
            v_overlap = min(g.y1, cr.y1) - max(g.y0, cr.y0)
            h_overlap = min(g.x1, cr.x1) - max(g.x0, cr.x0)
            min_w = max(1.0, min(g.width, cr.width))

            # Vertical barrier: do not jump over another caption that lies strictly between g and cr
            blocked_by_other_cap = False
            if g.y1 <= cr.y0:
                for other_bi, other_cr, _olab in caption_entries:
                    if other_bi == b_i:
                        continue
                    other_h_ov = min(g.x1, other_cr.x1) - max(g.x0, other_cr.x0)
                    if other_cr.y0 >= g.y0 - 10.0 and other_cr.y1 <= cr.y0 + 10.0 and (
                        other_h_ov > 0.0 or (min(g.y1, other_cr.y1) - max(g.y0, other_cr.y0)) >= 8.0
                    ):
                        blocked_by_other_cap = True
                        break
            if blocked_by_other_cap:
                continue

            if g.y1 <= cr.y0 + 45.0 and h_overlap > 0.0:
                v_gap = max(0.0, cr.y0 - g.y1)
                if v_gap > max_above_dist:
                    continue
                overlap_bonus = min(1.0, h_overlap / min_w) * 15.0
                dist = max(0.0, v_gap - overlap_bonus)
            elif v_overlap >= 8.0 and h_overlap > 0.0:
                # Cutout / overlapping caption directly inside graphic bbox (e.g., Science Fig. 3)
                dist = 0.0
            elif v_overlap >= 8.0:
                # Side-by-side / L-wrapped caption (e.g., Science Fig. 1/2): strong unless a close below-caption exists
                h_gap = max(0.0, max(g.x0 - cr.x1, cr.x0 - g.x1))
                if h_gap > 180.0:
                    continue
                dist = (h_gap * 1.5 + 120.0) if has_close_below_cap else (h_gap * 0.6)
            elif g.y1 <= cr.y0 + 45.0 and h_overlap > -25.0:
                v_gap = max(0.0, cr.y0 - g.y1)
                if v_gap > max_above_dist:
                    continue
                dist = v_gap + abs(min(0.0, h_overlap)) * 2.5 + 60.0
            elif cr.y1 <= g.y0 + 45.0 and h_overlap > 0.0:
                v_gap = max(0.0, g.y0 - cr.y1)
                if v_gap > 260.0:
                    continue
                dist = v_gap + 90.0
            else:
                continue

            if dist < best_dist:
                best_dist = dist
                best_cap_i = b_i

        if best_cap_i >= 0:
            graphics_by_cap_idx.setdefault(best_cap_i, []).append(g)
    return graphics_by_cap_idx


def _compute_caption_x_bounds(
    target_cr: Any,
    all_caption_entries: list[tuple[int, Any, str]],
    page_width: float,
) -> tuple[float, float] | None:
    """When multiple figures sit side-by-side on the same page (e.g., Nature p.2 Fig. 1 & Fig. 2),
    compute horizontal [min_x, max_x] guard bounds so outer-label expansion never bleeds across columns."""
    min_x = 0.0
    max_x = page_width
    constrained = False
    for _bi, other_cr, _lab in all_caption_entries:
        if other_cr == target_cr:
            continue
        # Only constrain against captions that sit in a genuinely separate horizontal column
        if other_cr.x0 >= target_cr.x1 - 4.0:
            mid = (target_cr.x1 + other_cr.x0) * 0.5
            if mid < max_x:
                max_x = mid
                constrained = True
        elif other_cr.x1 <= target_cr.x0 + 4.0:
            mid = (other_cr.x1 + target_cr.x0) * 0.5
            if mid > min_x:
                min_x = mid
                constrained = True
    return (min_x, max_x) if constrained else None


def _refine_figure_crop_and_masks(
    page: Any,
    raw_clip_rect: Any,
    caption_cont_bboxes: list[tuple[float, float, float, float]],
    fitz_mod: Any,
    x_bounds: tuple[float, float] | None = None,
) -> tuple[Any, list[Any]]:
    """3-stage publication-grade figure crop refinement:
    1) Expand crop box to capture adjacent figure-annotation text (panel letters a/b/c, axis titles, blot lanes)
       so vector figures in Nature/Cell/Science never lose outer labels.
    2) Apply edge-safe padding clamped strictly before surrounding body text, captions, and margin watermarks.
    3) Return exact per-line white-out masks for L-shaped/cutout caption lines sitting inside a rectangular figure box.
    """
    pw, ph = page.rect.width, page.rect.height
    work_rect = fitz_mod.Rect(raw_clip_rect)
    non_fig_lines: list[Any] = []
    fig_label_rects: list[Any] = []

    raw_dict = page.get_text("dict", flags=fitz_mod.TEXT_DEHYPHENATE | fitz_mod.TEXT_PRESERVE_WHITESPACE)

    # Estimate page body prose font size from substantial prose blocks so 5-6pt figure panel labels
    # (e.g., "TASOR2 (7.3 kb)  CIT (2.4 kb)  RPRD2 (4.3 kb)") are NEVER misclassified as body prose or whited out!
    prose_font_samples: list[float] = []
    for blk in raw_dict.get("blocks", []):
        if blk.get("type") != 0:
            continue
        lines = blk.get("lines", [])
        bt = _normalize_text("\n".join("".join(s.get("text", "") for s in ln.get("spans", [])) for ln in lines))
        if len(bt) >= 120:
            sizes = [float(s.get("size", 0.0)) for ln in lines for s in ln.get("spans", []) if s.get("text", "").strip()]
            if sizes:
                sizes.sort()
                prose_font_samples.append(sizes[len(sizes) // 2])
    body_font_ref = sorted(prose_font_samples)[len(prose_font_samples) // 2] if prose_font_samples else 8.0

    for blk in raw_dict.get("blocks", []):
        if blk.get("type") != 0:
            continue
        bbox = tuple(blk["bbox"])
        lines = blk.get("lines", [])
        lines_text = ["".join(s.get("text", "") for s in ln.get("spans", [])) for ln in lines]
        full_text = _normalize_text("\n".join(lines_text))
        if not full_text:
            continue

        span_sizes = [float(s.get("size", 0.0)) for ln in lines for s in ln.get("spans", []) if s.get("text", "").strip()]
        blk_med_font = sorted(span_sizes)[len(span_sizes) // 2] if span_sizes else body_font_ref

        is_bold = any(int(s.get("flags", 0)) & 16 for ln in lines for s in ln.get("spans", []))
        is_cap, _ = _is_figure_caption_block(full_text, is_bold)
        is_cap_cont = any(
            abs(bbox[0] - cb[0]) <= 3.0 and abs(bbox[1] - cb[1]) <= 3.0 and abs(bbox[2] - cb[2]) <= 3.0
            for cb in caption_cont_bboxes
        )
        is_chrome = (
            bool(HEADER_FOOTER_LINE_RE.match(full_text))
            or bool(FOOTNOTE_AFFILIATION_RE.match(full_text))
            or _is_vertical_margin_watermark(bbox, pw, ph, full_text)
            or ((bbox[3] <= ph * 0.055 or bbox[1] >= ph * 0.945) and len(full_text) < 180)
        )
        words = full_text.split()
        has_body_font = blk_med_font >= body_font_ref * 0.86
        is_prose = (
            (has_body_font and len(full_text) >= 65 and len(words) >= 10)
            or (len(full_text) >= 110 and len(words) >= 18 and "." in full_text)
            or bool(SECTION_HEADING_RE.match(full_text))
        )

        if is_cap or is_cap_cont or is_chrome or is_prose:
            for ln in lines:
                lb = fitz_mod.Rect(ln["bbox"])
                if not lb.is_empty:
                    non_fig_lines.append(lb)
        else:
            # Candidate figure annotation text (panel letters, axis titles, blot lane headers, legends)
            br = fitz_mod.Rect(bbox)
            if br.width < pw * 0.72 and br.height < ph * 0.38:
                fig_label_rects.append(br)

    # Stage 1: Expand work_rect to absorb nearby outer figure labels (panel letters, axis labels, blot headers)
    min_xb = x_bounds[0] if x_bounds else 0.0
    max_xb = x_bounds[1] if x_bounds else pw
    for _pass in range(3):
        expanded_any = False
        probe = fitz_mod.Rect(
            max(min_xb, work_rect.x0 - 44.0),
            max(0.0, work_rect.y0 - 34.0),
            min(max_xb, work_rect.x1 + 44.0),
            min(ph, work_rect.y1 + 30.0),
        )
        for lr in fig_label_rects:
            if work_rect.contains(lr) or not probe.intersects(lr):
                continue
            if x_bounds and (lr.x0 < min_xb - 2.0 or lr.x1 > max_xb + 2.0):
                continue
            cand = work_rect | lr
            # Reject expansion if it would pull in a NEW non-figure text line
            new_intrusion = any(cand.intersects(nf) and not work_rect.intersects(nf) for nf in non_fig_lines)
            if not new_intrusion:
                work_rect = cand
                expanded_any = True
        if not expanded_any:
            break

    # Stage 2: Edge-safe padding clamped strictly before adjacent non-figure text lines & margin watermarks
    pad = 3.5
    padded = fitz_mod.Rect(
        max(0.0, work_rect.x0 - pad),
        max(0.0, work_rect.y0 - pad),
        min(pw, work_rect.x1 + pad),
        min(ph, work_rect.y1 + pad),
    )

    for nf in non_fig_lines:
        if not padded.intersects(nf):
            continue
        # Only clamp if this non-figure line sits strictly outside work_rect on one edge
        v_ov = min(work_rect.y1, nf.y1) - max(work_rect.y0, nf.y0)
        h_ov = min(work_rect.x1, nf.x1) - max(work_rect.x0, nf.x0)
        if v_ov > 0 and nf.x0 >= work_rect.x1 - 1.5:
            padded.x1 = min(padded.x1, max(work_rect.x1, nf.x0 - 1.5))
        elif v_ov > 0 and nf.x1 <= work_rect.x0 + 1.5:
            padded.x0 = max(padded.x0, min(work_rect.x0, nf.x1 + 1.5))
        elif h_ov > 0 and nf.y0 >= work_rect.y1 - 1.5:
            padded.y1 = min(padded.y1, max(work_rect.y1, nf.y0 - 1.5))
        elif h_ov > 0 and nf.y1 <= work_rect.y0 + 1.5:
            padded.y0 = max(padded.y0, min(work_rect.y0, nf.y1 + 1.5))

    # Stage 3: Collect exact non-figure lines still intersecting interior (e.g., L-shaped cutout caption lines)
    mask_rects: list[Any] = []
    for nf in non_fig_lines:
        inter = padded & nf
        if not inter.is_empty and inter.width >= 2.0 and inter.height >= 2.0:
            mask_rects.append(
                fitz_mod.Rect(
                    max(padded.x0, nf.x0 - 1.5),
                    max(padded.y0, nf.y0 - 1.5),
                    min(padded.x1, nf.x1 + 1.5),
                    min(padded.y1, nf.y1 + 1.5),
                )
            )

    return (padded, mask_rects)


def _crop_and_save_figure(
    page: Any,
    clip_rect: Any,
    out_path: Path,
    dpi: int = 150,
    max_width: int = 1280,
    fitz_mod: Any = None,
    mask_rects: list[Any] | None = None,
) -> tuple[int, int] | None:
    """Render a verified figure region cleanly with memory-safe bounds and optional cutout text masking."""
    scale = dpi / 72.0
    if clip_rect.width * scale > max_width:
        scale = max_width / max(clip_rect.width, 1.0)
    mat = fitz_mod.Matrix(scale, scale)
    pix = None
    try:
        pix = page.get_pixmap(matrix=mat, clip=clip_rect, alpha=False)
        if pix.width < 40 or pix.height < 40:
            return None
        out_path.parent.mkdir(parents=True, exist_ok=True)
        has_pil = importlib.util.find_spec("PIL") is not None
        if has_pil and (out_path.suffix.lower() == ".webp" or mask_rects):
            from PIL import Image, ImageDraw

            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            if mask_rects:
                draw = ImageDraw.Draw(img)
                for mr in mask_rects:
                    mx0 = max(0, int((mr.x0 - clip_rect.x0) * scale))
                    my0 = max(0, int((mr.y0 - clip_rect.y0) * scale))
                    mx1 = min(img.width, int((mr.x1 - clip_rect.x0) * scale) + 1)
                    my1 = min(img.height, int((mr.y1 - clip_rect.y0) * scale) + 1)
                    if mx1 > mx0 and my1 > my0:
                        draw.rectangle([mx0, my0, mx1, my1], fill=(255, 255, 255))
            if out_path.suffix.lower() == ".webp":
                img.save(str(out_path), format="WEBP", quality=85, method=4)
            else:
                img.save(str(out_path), format="PNG")
            w, h = img.size
            img.close()
            return (w, h)
        else:
            pix.save(str(out_path))
            return (pix.width, pix.height)
    finally:
        pix = None


def parse_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    pdf_path = payload.get("pdfPath")
    if not pdf_path or not Path(pdf_path).is_file():
        return {"ok": False, "error": f"PDF file not found: {pdf_path}"}

    output_dir = Path(payload.get("outputDir") or tempfile.mkdtemp(prefix="zotero_ag_"))
    output_dir.mkdir(parents=True, exist_ok=True)
    figures_dir = output_dir / "figures"

    extract_figures = bool(payload.get("extractFigures", True))
    figure_dpi = int(payload.get("figureDpi", 150))
    render_pages = bool(payload.get("renderPages", False))
    page_render_dpi = int(payload.get("pageRenderDpi", 110))
    max_rendered_pages = int(payload.get("maxRenderedPages", 16))
    skip_refs = bool(payload.get("skipReferences", True))
    skip_backmatter = bool(payload.get("skipBackmatter", True))
    expected_title = str(payload.get("expectedTitle") or "").strip()
    expected_title_tokens = _tokenize_title_for_match(expected_title) if len(expected_title) >= 8 else []
    pages_dir = output_dir / "pages"

    if importlib.util.find_spec("pymupdf") is None and importlib.util.find_spec("fitz") is None:
        return _parse_pdf_fallback_pypdf(pdf_path, skip_refs=skip_refs, skip_backmatter=skip_backmatter)

    import pymupdf as fitz

    doc = fitz.open(pdf_path)
    try:
        page_count = len(doc)
        # Pass 1: detect repeated cross-page running headers/footers/margin watermarks automatically
        exact_repeated_chrome, margin_repeated_chrome = _detect_repeated_running_chrome(doc, fitz)

        # Helper to extract and reading-order-sort a single page
        def _extract_sorted_page(p_idx: int) -> dict[str, Any]:
            pg = doc[p_idx]
            pw_i, ph_i = pg.rect.width, pg.rect.height
            raw_d = pg.get_text("dict", flags=fitz.TEXT_DEHYPHENATE | fitz.TEXT_PRESERVE_WHITESPACE)
            p_blocks: list[dict[str, Any]] = []
            f_sizes: list[float] = []
            for b in raw_d.get("blocks", []):
                if b.get("type") != 0:
                    continue
                l_texts: list[str] = []
                m_font = 0.0
                bold_flag = False
                for ln in b.get("lines", []):
                    sp_list = ln.get("spans", [])
                    l_texts.append("".join(s.get("text", "") for s in sp_list))
                    for s in sp_list:
                        sz = float(s.get("size", 0.0))
                        if sz > 0:
                            f_sizes.append(sz)
                            if sz > m_font:
                                m_font = sz
                        if int(s.get("flags", 0)) & 16:
                            bold_flag = True
                cl = _normalize_text("\n".join(l_texts))
                if not cl:
                    continue
                p_blocks.append({"bbox": tuple(b["bbox"]), "text": cl, "maxFont": m_font, "isBold": bold_flag})
            prose_f_sizes = sorted(
                pb["maxFont"] for pb in p_blocks if len(pb["text"]) >= 45 and pb["maxFont"] > 0
            )
            if prose_f_sizes:
                med_f = prose_f_sizes[len(prose_f_sizes) // 2]
            else:
                med_f = sorted(f_sizes)[len(f_sizes) // 2] if f_sizes else 10.0
            ord_b, lay_info = _sort_blocks_reading_order(p_blocks, pw_i, ph_i)
            return {
                "pageIdx": p_idx,
                "pw": pw_i,
                "ph": ph_i,
                "pageBlocks": p_blocks,
                "medianFont": med_f,
                "orderedBlocks": ord_b,
                "layoutInfo": lay_info,
            }

        # Pass 1.5: Detect magazine-layout article start boundary (trim previous article's tail before our title!)
        pre_scanned_pages: dict[int, dict[str, Any]] = {}
        first_pages_list: list[dict[str, Any]] = []
        for pi in range(min(3, page_count)):
            pdata = _extract_sorted_page(pi)
            pre_scanned_pages[pi] = pdata
            first_pages_list.append(pdata)

        start_boundary = _detect_article_start_boundary(first_pages_list, expected_title=expected_title)
        start_page_idx = int(start_boundary.get("pageIdx", 0))
        start_block_idx = int(start_boundary.get("blockIdx", 0))

        paragraphs: list[dict[str, Any]] = []
        figures: list[dict[str, Any]] = []
        page_images: list[dict[str, Any]] = []
        raw_page_texts: dict[str, str] = {}
        skipped_sections: list[dict[str, Any]] = []
        page_layouts: list[dict[str, Any]] = []
        seen_fig_labels: set[str] = set()

        stats = {
            "rawBlocks": 0,
            "removedFigureText": 0,
            "removedHeaderFooter": 0,
            "removedNoiseFragments": 0,
            "removedAdjacentArticleBlocks": 0,
            "mergedContinuations": 0,
        }
        article_boundary_info: dict[str, Any] = {
            "trimmedBeforeTitleCount": 0,
            "trimmedAfterArticle": False,
            "startMethod": start_boundary.get("method", "start-of-doc"),
            "matchedTitlePage": start_page_idx + 1,
            "detectedStartTitle": start_boundary.get("title"),
            "stoppedAtNextArticleTitle": None,
            "stoppedAtPage": None,
        }

        current_section = "Front Matter"
        skip_mode_category: str | None = None
        seen_end_of_article = False
        consecutive_ref_entries = 0
        stop_entire_doc = False
        para_counter = 0

        # Track previous page graphics for cross-page figure plates (plate on page N, caption on page N+1)
        prev_page_graphics: list[Any] = []
        prev_page_index: int = -1
        prev_page_text_len: int = 0

        for page_idx in range(page_count):
            if stop_entire_doc:
                break
            page = doc[page_idx]
            page_num = page_idx + 1
            pdata = pre_scanned_pages.pop(page_idx, None) or _extract_sorted_page(page_idx)
            pw, ph = pdata["pw"], pdata["ph"]
            page_blocks = pdata["pageBlocks"]
            stats["rawBlocks"] += len(page_blocks)

            # Skip entire pages preceding the target article's start page in a magazine-issue PDF
            if page_idx < start_page_idx:
                stats["removedAdjacentArticleBlocks"] += len(pdata["orderedBlocks"])
                article_boundary_info["trimmedBeforeTitleCount"] += len(pdata["orderedBlocks"])
                skipped_sections.append(
                    {"category": "adjacent_article_before", "heading": "标题前的相邻杂志文章整页内容", "page": page_num}
                )
                continue

            # Stop immediately if Nature Portfolio Reporting Summary or Science/AAAS publisher reprint cover page starts
            page_joined_preview = " ".join(b["text"] for b in page_blocks[:8])
            if re.search(r"nature\s+portfolio\s*\|\s*reporting\s+summary", page_joined_preview, re.I):
                skipped_sections.append({"category": "reporting_summary", "heading": "Reporting Summary", "page": page_num})
                stop_entire_doc = True
                break
            if page_idx > start_page_idx and re.search(
                r"(?:Science\s*\(ISSN\s+[\d\-]+\)\s+is\s+published\s+by\s+the\s+American\s+Association|View\s+the\s+article\s+online\s+https?://www\.science\.org)",
                page_joined_preview,
                re.I,
            ):
                skipped_sections.append({"category": "publisher_reprint_page", "heading": "Science 版权/在线导览尾页", "page": page_num})
                stop_entire_doc = True
                break

            median_font = pdata["medianFont"]
            ordered_blocks = pdata["orderedBlocks"]
            page_layout_info = pdata["layoutInfo"]

            # On the target article's start page, trim any preceding blocks from the previous article
            # (both blocks before start_block_idx in reading order AND any column block sitting strictly above a wide/multi-col title)
            if page_idx == start_page_idx and start_block_idx > 0:
                title_blk = ordered_blocks[start_block_idx]
                title_y0 = title_blk["bbox"][1]
                title_is_multi = title_blk.get("column") in ("full", "col-1-2", "col-2-3")
                trimmed_prefix = list(ordered_blocks[:start_block_idx])
                kept_after: list[dict[str, Any]] = []
                for b in ordered_blocks[start_block_idx:]:
                    if title_is_multi and b["bbox"][3] < title_y0 - 8.0:
                        trimmed_prefix.append(b)
                    else:
                        kept_after.append(b)
                ordered_blocks = kept_after
                non_chrome_trimmed = [
                    b
                    for b in trimmed_prefix
                    if not HEADER_FOOTER_LINE_RE.match(b["text"]) and not MAGAZINE_KICKER_RE.match(b["text"])
                ]
                if non_chrome_trimmed:
                    stats["removedAdjacentArticleBlocks"] += len(non_chrome_trimmed)
                    article_boundary_info["trimmedBeforeTitleCount"] += len(non_chrome_trimmed)
                    skipped_sections.append(
                        {
                            "category": "adjacent_article_before",
                            "heading": f"标题前的相邻杂志文章片段（共 {len(non_chrome_trimmed)} 段）",
                            "page": page_num,
                        }
                    )

            page_layout_info["page"] = page_num
            page_layout_info["pageWidth"] = round(pw, 1)
            page_layout_info["pageHeight"] = round(ph, 1)
            page_layout_info["medianFont"] = round(median_font, 2)
            page_layouts.append(page_layout_info)
            page_graphics = _collect_graphic_rects(page, fitz)

            # Save 100% unfiltered raw page text (for lossless self-healing / AI reference)
            raw_page_texts[str(page_num)] = "\n".join(b["text"] for b in ordered_blocks)

            # Optionally render compact high-legibility WebP page image for AI-Native Visual Translation Mode
            if render_pages and len(page_images) < max_rendered_pages:
                ext_pg = ".webp" if importlib.util.find_spec("PIL") is not None else ".png"
                pg_img_path = pages_dir / f"page_{page_num:02d}{ext_pg}"
                pg_dims = _crop_and_save_figure(
                    page,
                    page.rect,
                    pg_img_path,
                    dpi=page_render_dpi,
                    max_width=1024,
                    fitz_mod=fitz,
                )
                if pg_dims:
                    page_images.append(
                        {
                            "page": page_num,
                            "path": str(pg_img_path),
                            "width": pg_dims[0],
                            "height": pg_dims[1],
                        }
                    )

            # Build figure-interior text exclusion zones & exclusive nearest-graphic assignment per caption
            caption_entries: list[tuple[int, Any, str]] = []
            caption_rects: list[Any] = []
            for b_i, blk in enumerate(ordered_blocks):
                is_cap, f_lab = _is_figure_caption_block(blk["text"], blk["isBold"])
                if is_cap and f_lab:
                    cr = fitz.Rect(blk["bbox"])
                    caption_entries.append((b_i, cr, f_lab))
                    caption_rects.append(cr)

            # Assign each graphic rect on this page exclusively to its best-matching caption
            graphics_by_cap_idx = _assign_graphics_to_captions(page_graphics, caption_entries, ph)

            # Identify blocks immediately below a caption that are split continuations of that caption
            # (e.g., Science Fig. 3 where line 1 sits in a col-1 cutout and lines 2..N sit right below across col-1-2)
            caption_cont_indices: dict[int, int] = {}
            for b_i, cr, _f_lab in caption_entries:
                for cand_i, nxt_blk in enumerate(ordered_blocks):
                    if cand_i == b_i or cand_i in caption_cont_indices:
                        continue
                    nx0, ny0, nx1, ny1 = nxt_blk["bbox"]
                    nxt_is_cap, _ = _is_figure_caption_block(nxt_blk["text"], nxt_blk["isBold"])
                    if (
                        not nxt_is_cap
                        and -4.0 <= (ny0 - cr.y1) <= 24.0
                        and abs(nx0 - cr.x0) <= 32.0
                        and len(nxt_blk["text"]) >= 25
                        and (
                            nxt_blk["text"][0].islower()
                            or re.match(r"^\([A-Z]\)", nxt_blk["text"])
                            or _is_sentence_incomplete(ordered_blocks[b_i]["text"])
                        )
                    ):
                        caption_cont_indices[cand_i] = b_i
                        caption_rects.append(fitz.Rect(nxt_blk["bbox"]))
                        # Adopt the wider caption body's column/subBand (e.g., col-1-2) for mirrored rendering
                        if nxt_blk.get("column") in ("col-1-2", "col-2-3", "full"):
                            ordered_blocks[b_i]["column"] = nxt_blk["column"]
                            ordered_blocks[b_i]["subBandIndex"] = nxt_blk.get("subBandIndex", ordered_blocks[b_i].get("subBandIndex", 0))
                        break

            fig_exclusion_zones: list[Any] = []
            for g in page_graphics:
                padded = fitz.Rect(
                    max(0, g.x0 - 28),
                    max(0, g.y0 - 22),
                    min(pw, g.x1 + 28),
                    min(ph, g.y1 + 22),
                )
                # Ensure exclusion zone never swallows a figure caption below it
                for cr in caption_rects:
                    if padded.intersects(cr) and cr.y0 > g.y0:
                        padded = fitz.Rect(padded.x0, padded.y0, padded.x1, min(padded.y1, cr.y0 - 2))
                if padded.width > 20 and padded.height > 20:
                    fig_exclusion_zones.append(padded)

            # Also if a page has a figure caption in the middle/bottom and graphics above it,
            # merge the graphic band above that caption so axis labels between subplots are excluded too
            for b_i, cr, _f_lab in caption_entries:
                above_graphics = [g for g in graphics_by_cap_idx.get(b_i, []) if g.y1 <= cr.y0 + 30]
                if above_graphics:
                    band = fitz.Rect(above_graphics[0])
                    for g in above_graphics[1:]:
                        band |= g
                    band = fitz.Rect(
                        max(0, band.x0 - 36),
                        max(0, band.y0 - 24),
                        min(pw, band.x1 + 36),
                        min(ph, cr.y0 - 2),
                    )
                    if band.height > 40:
                        fig_exclusion_zones.append(band)

            page_total_chars = sum(len(b["text"]) for b in ordered_blocks)
            para_by_blk_pos: dict[int, dict[str, Any]] = {}

            for blk_pos, blk in enumerate(ordered_blocks):
                text = blk["text"]
                bbox = blk["bbox"]
                y0, y1 = bbox[1], bbox[3]

                # 1. Strip ONLY provably safe running headers/footers, cross-page watermarks, rotated margin banners, and footnotes.
                # NEVER blindly drop top/bottom body prose simply for containing a digit (e.g. Science tight top margin with ATFS-1 / Fig. 3)!
                exact_key = re.sub(r"\s+", " ", text.strip().lower())
                sig = _normalize_repeat_signature(text)
                if (
                    HEADER_FOOTER_LINE_RE.match(text)
                    or exact_key in exact_repeated_chrome
                    or (_is_edge_or_margin_block(bbox, pw, ph) and sig in margin_repeated_chrome)
                    or _is_vertical_margin_watermark(bbox, pw, ph)
                ):
                    stats["removedHeaderFooter"] += 1
                    continue
                if (y1 <= ph * 0.055 or y0 >= ph * 0.945) and len(text) < 140:
                    if re.match(r"^\s*\d{1,5}\s*$", text) or re.search(
                        r"(?:\||doi\.org|Vol\.?\s+\d+|©|www\.\S+|Page\s+\d+|ISSN\s+\d)",
                        text,
                        re.I,
                    ):
                        stats["removedHeaderFooter"] += 1
                        continue
                if _is_affiliation_footnote_block(text, blk["maxFont"], median_font, y0, ph):
                    stats["removedHeaderFooter"] += 1
                    continue

                # 2. Identify figure captions & split caption continuations FIRST (never discard captions!)
                if blk_pos in caption_cont_indices:
                    parent_cap_para = para_by_blk_pos.get(caption_cont_indices[blk_pos])
                    if parent_cap_para is not None:
                        parent_cap_para["text"] = _join_texts(parent_cap_para["text"], text)
                        for fig in figures:
                            if fig.get("captionParagraphId") == parent_cap_para["id"]:
                                fig["caption"] = parent_cap_para["text"]
                        continue

                is_caption, fig_label = _is_figure_caption_block(text, blk["isBold"])

                # 2.5 Magazine boundary check AFTER References / end-of-article markers:
                # If a DIFFERENT adjacent article begins after our References/back-matter (even if skip_refs=False
                # or before any Extended Data mention in the next article), stop extraction immediately!
                if seen_end_of_article:
                    is_next_art, next_reason = _is_next_article_start(
                        blk,
                        median_font=median_font,
                        expected_title_tokens=expected_title_tokens,
                        expected_title_len=len(expected_title),
                        is_caption=is_caption,
                    )
                    if is_next_art:
                        rem_blocks = len(ordered_blocks) - blk_pos
                        stats["removedAdjacentArticleBlocks"] += rem_blocks
                        article_boundary_info["trimmedAfterArticle"] = True
                        article_boundary_info["stoppedAtNextArticleTitle"] = text[:120]
                        article_boundary_info["stoppedAtPage"] = page_num
                        skipped_sections.append(
                            {
                                "category": "adjacent_article_after",
                                "heading": f"引用后的相邻杂志文章（{next_reason}: {text[:80]}）",
                                "page": page_num,
                            }
                        )
                        stop_entire_doc = True
                        break

                # 3. Exclude text sitting inside figure graphic regions (axis ticks, panel letters, legends)
                if not is_caption and _block_overlaps_figure(bbox, fig_exclusion_zones, fitz):
                    stats["removedFigureText"] += 1
                    continue

                # Track implicit numbered reference list cluster after main body (for journals without "References" heading)
                if para_counter >= 2 and NUMBERED_REF_ENTRY_RE.match(text):
                    consecutive_ref_entries += 1
                    if consecutive_ref_entries >= 2:
                        seen_end_of_article = True
                elif not skip_mode_category:
                    consecutive_ref_entries = 0

                # 4. Check if this block starts a skippable back-matter section
                skip_cat = _detect_skip_category(text)
                if skip_cat:
                    if para_counter >= 2:
                        seen_end_of_article = True
                    should_skip = (skip_cat == "references" and skip_refs) or (
                        skip_cat != "references" and skip_backmatter
                    )
                    if should_skip:
                        skip_mode_category = skip_cat
                        skipped_sections.append({"category": skip_cat, "heading": text, "page": page_num})
                        continue
                    else:
                        skip_mode_category = None

                # Resume after References ONLY if same-paper Methods / Extended Data / Supplementary Figures appear
                if skip_mode_category is not None:
                    if re.match(
                        r"^\s*(?:(?:Online\s+)?Methods?|STAR\s+Methods?|Extended\s+Data|Supplementary\s+(?:Information|Figures?|Methods?))",
                        text,
                        re.I,
                    ) and len(text) < 100:
                        skip_mode_category = None
                    elif is_caption and fig_label and re.search(r"(?:Extended\s+Data|Supplementary)", fig_label, re.I):
                        skip_mode_category = None
                    else:
                        continue

                # 5. Validate heading vs body vs stray micro-fragment noise
                is_heading = (not is_caption) and _is_valid_heading(text, blk["maxFont"], median_font, blk["isBold"])
                if is_heading:
                    current_section = text

                if _is_orphan_figure_label_noise(text, is_heading, is_caption) or (
                    not is_heading
                    and not is_caption
                    and median_font >= 7.0
                    and blk["maxFont"] > 0
                    and blk["maxFont"] <= median_font * 0.65
                    and (blk["bbox"][2] - blk["bbox"][0]) < pw * 0.25
                    and len(text) <= 45
                ):
                    stats["removedNoiseFragments"] += 1
                    continue

                para_counter += 1
                pid = f"P{para_counter:04d}"
                font_scale = round(blk["maxFont"] / max(median_font, 1.0), 2)
                if page_idx == start_page_idx and para_counter == 1 and font_scale >= 1.25:
                    block_role = "title"
                elif is_heading:
                    block_role = "heading-1" if font_scale >= 1.15 else "heading-2"
                elif is_caption:
                    block_role = "caption"
                elif page_idx == start_page_idx and para_counter <= 3 and blk["isBold"] and len(text) >= 120:
                    block_role = "abstract"
                else:
                    block_role = "body"

                para_obj = {
                    "id": pid,
                    "page": page_num,
                    "section": current_section,
                    "column": blk.get("column", "full"),
                    "bandIndex": int(blk.get("bandIndex", 0)),
                    "subBandIndex": int(blk.get("subBandIndex", 0)),
                    "blockRole": block_role,
                    "fontScale": font_scale,
                    "isBold": bool(blk["isBold"]),
                    "isHeading": is_heading,
                    "isCaption": is_caption,
                    "figureLabel": fig_label,
                    "text": text,
                }
                paragraphs.append(para_obj)
                para_by_blk_pos[blk_pos] = para_obj

                # 6. Extract verified figure image when encountering a figure caption
                if extract_figures and is_caption and fig_label:
                    norm_label = re.sub(r"\s+", " ", fig_label.lower()).replace("fig.", "figure").replace("fig ", "figure ")
                    if norm_label not in seen_fig_labels:
                        seen_fig_labels.add(norm_label)
                        cap_rect = fitz.Rect(bbox)

                        candidate_rects = graphics_by_cap_idx.get(blk_pos, [])
                        target_page = page
                        target_page_num = page_num
                        clip_rect = None
                        mask_rects: list[Any] = []

                        if candidate_rects:
                            raw_union = fitz.Rect(candidate_rects[0])
                            for r in candidate_rects[1:]:
                                raw_union |= r
                            cap_cont_bboxes = [ordered_blocks[ci]["bbox"] for ci in caption_cont_indices.keys()]
                            clip_rect, mask_rects = _refine_figure_crop_and_masks(
                                target_page,
                                raw_union,
                                cap_cont_bboxes,
                                fitz,
                            )
                        elif prev_page_index == page_idx - 1 and prev_page_graphics and prev_page_text_len < 650:
                            target_page = doc[prev_page_index]
                            target_page_num = prev_page_index + 1
                            raw_union = fitz.Rect(prev_page_graphics[0])
                            for r in prev_page_graphics[1:]:
                                raw_union |= r
                            clip_rect, mask_rects = _refine_figure_crop_and_masks(
                                target_page,
                                raw_union,
                                [],
                                fitz,
                            )

                        if clip_rect is not None and clip_rect.width >= 60 and clip_rect.height >= 50:
                            safe_name = re.sub(r"[^A-Za-z0-9_-]+", "_", fig_label).strip("_")
                            ext = ".webp" if importlib.util.find_spec("PIL") is not None else ".png"
                            img_path = figures_dir / f"{safe_name}_p{target_page_num}{ext}"
                            dims = _crop_and_save_figure(
                                target_page,
                                clip_rect,
                                img_path,
                                dpi=figure_dpi,
                                max_width=1280,
                                fitz_mod=fitz,
                                mask_rects=mask_rects,
                            )
                            if dims:
                                is_extended = bool(re.search(r"(?:Extended\s+Data|Supplementary|Supplemental)", fig_label, re.I))
                                fig_width_ratio = clip_rect.width / max(target_page.rect.width, 1.0)
                                fig_cx = (clip_rect.x0 + clip_rect.x1) * 0.5
                                if page_layout_info.get("columnCount") == 3:
                                    g1_f, g2_f = page_layout_info.get("gutters", [target_page.rect.width / 3.0, target_page.rect.width * 2.0 / 3.0])
                                    if fig_width_ratio >= 0.72:
                                        fig_col = "full"
                                    elif clip_rect.x0 < g1_f and clip_rect.x1 > g1_f and clip_rect.x1 <= g2_f + 16:
                                        fig_col = "col-1-2"
                                    elif clip_rect.x0 >= g1_f - 16 and clip_rect.x0 < g2_f and clip_rect.x1 > g2_f:
                                        fig_col = "col-2-3"
                                    elif fig_cx <= g1_f:
                                        fig_col = "col-1"
                                    elif fig_cx <= g2_f:
                                        fig_col = "col-2"
                                    else:
                                        fig_col = "col-3"
                                else:
                                    fig_col = (
                                        "full"
                                        if fig_width_ratio >= 0.55
                                        else ("left" if fig_cx <= target_page.rect.width * 0.5 else "right")
                                    )
                                figures.append(
                                    {
                                        "id": f"FIG_{len(figures) + 1:02d}",
                                        "label": fig_label,
                                        "isMainFigure": not is_extended,
                                        "column": fig_col,
                                        "bandIndex": int(blk.get("bandIndex", 0)),
                                        "subBandIndex": int(blk.get("subBandIndex", 0)),
                                        "caption": text,
                                        "page": target_page_num,
                                        "captionPage": page_num,
                                        "captionParagraphId": pid,
                                        "afterParagraphId": pid,
                                        "imagePath": str(img_path),
                                        "width": dims[0],
                                        "height": dims[1],
                                    }
                                )

            prev_page_graphics = page_graphics
            prev_page_index = page_idx
            prev_page_text_len = page_total_chars

            if page_idx % 8 == 7:
                gc.collect()

        # Rejoin paragraphs broken across column/page boundaries & re-map figure captionParagraphId
        old_id_to_fig = {f["captionParagraphId"]: f for f in figures if f.get("captionParagraphId")}
        paragraphs, merge_count = _merge_broken_paragraphs(paragraphs)
        stats["mergedContinuations"] = merge_count

        # Update captionParagraphId/afterParagraphId after re-indexing
        for p in paragraphs:
            if p.get("isCaption") and p.get("figureLabel"):
                for fig in figures:
                    if fig.get("label") == p["figureLabel"] and fig.get("captionPage") == p["page"]:
                        fig["captionParagraphId"] = p["id"]
                        fig["afterParagraphId"] = p["id"]
                        break

        title = (doc.metadata or {}).get("title") or ""
        if not title and paragraphs:
            title = paragraphs[0]["text"][:160]

        total_chars = sum(len(p["text"]) for p in paragraphs)
        main_fig_count = sum(1 for f in figures if f.get("isMainFigure", True))

        # Summarize overall document layout profile from per-page detections (1/2/3-column aware!)
        three_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 3)
        two_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 2)
        one_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 1)

        def _fmt_breakdown() -> str:
            parts = []
            if three_col_pages:
                parts.append(f"三栏 {three_col_pages} 页")
            if two_col_pages:
                parts.append(f"双栏 {two_col_pages} 页")
            if one_col_pages:
                parts.append(f"单栏 {one_col_pages} 页")
            return " / ".join(parts)

        if three_col_pages > 0 and two_col_pages == 0 and one_col_pages == 0:
            doc_layout_type = "three-column"
            doc_layout_label = "三栏排版"
        elif three_col_pages > 0 and three_col_pages >= two_col_pages and three_col_pages >= one_col_pages:
            doc_layout_type = "three-column-mixed"
            doc_layout_label = f"三栏为主混合排版（{_fmt_breakdown()}）"
        elif two_col_pages == 0 and three_col_pages == 0:
            doc_layout_type = "single-column"
            doc_layout_label = "单栏排版"
        elif one_col_pages == 0 and three_col_pages == 0:
            doc_layout_type = "two-column"
            doc_layout_label = "双栏排版"
        elif two_col_pages >= one_col_pages and two_col_pages >= three_col_pages:
            doc_layout_type = "two-column-mixed"
            doc_layout_label = f"双栏为主混合排版（{_fmt_breakdown()}）"
        else:
            doc_layout_type = "single-column-mixed"
            doc_layout_label = f"单栏为主混合排版（{_fmt_breakdown()}）"

        layout_profile = {
            "layoutType": doc_layout_type,
            "layoutLabel": doc_layout_label,
            "pageCount": page_count,
            "threeColumnPages": three_col_pages,
            "twoColumnPages": two_col_pages,
            "singleColumnPages": one_col_pages,
            "pageLayouts": page_layouts,
        }

        return {
            "ok": True,
            "parser": "pymupdf",
            "title": title,
            "pageCount": page_count,
            "paragraphCount": len(paragraphs),
            "totalChars": total_chars,
            "layoutProfile": layout_profile,
            "articleBoundary": article_boundary_info,
            "paragraphs": paragraphs,
            "figures": figures,
            "pageImages": page_images,
            "rawPageTexts": raw_page_texts,
            "skippedSections": skipped_sections,
            "extractionReport": {
                **stats,
                "layoutType": doc_layout_type,
                "layoutLabel": doc_layout_label,
                "trimmedBeforeTitleCount": article_boundary_info["trimmedBeforeTitleCount"],
                "trimmedAfterArticle": article_boundary_info["trimmedAfterArticle"],
                "cleanParagraphs": len(paragraphs),
                "cleanChars": total_chars,
                "mainFigures": main_fig_count,
                "extendedFigures": len(figures) - main_fig_count,
            },
        }
    finally:
        doc.close()


def prepare_ai_first_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    """Pure mechanical PDF preparation for v3.0 AI-First Native Full-Page Translation.

    ZERO Python semantic filtering of body vs caption vs header vs footer vs figure text vs backmatter!
    Only performs 3 mechanical I/O tasks:
      1. Render crisp per-page WebP images for multimodal AI to read directly (Word-style translation).
      2. Record pure geometric page layout (1/2/3-column skeleton) + unfiltered raw text blocks for
         POST-translation layout mapping and offline EN<->ZH selection alignment.
      3. Crop high-resolution figure plates so they can be inserted above AI's translated captions.
    """
    pdf_path = payload.get("pdfPath")
    cache_dir = payload.get("cacheDir")
    extract_figures = bool(payload.get("extractFigures", True))
    render_pages = bool(payload.get("renderPages", True))
    figure_dpi = int(payload.get("figureDpi", 150))
    page_render_dpi = int(payload.get("pageRenderDpi", 128))
    max_pages = int(payload.get("maxPages", 60))

    if not pdf_path or not Path(pdf_path).is_file():
        return {"ok": False, "error": f"PDF file not found: {pdf_path}"}

    if importlib.util.find_spec("pymupdf") is None and importlib.util.find_spec("fitz") is None:
        return {"ok": False, "error": "PyMuPDF (pymupdf) is required for AI-First full-page rendering."}

    try:
        import pymupdf as fitz  # type: ignore
    except ImportError:
        import fitz  # type: ignore

    doc = fitz.open(pdf_path)
    try:
        page_count = len(doc)
        effective_pages = min(page_count, max(1, max_pages))

        base_out = Path(cache_dir) if cache_dir else Path(tempfile.mkdtemp(prefix="ag_aifirst_"))
        pages_dir = base_out / "pages"
        pages_dir.mkdir(parents=True, exist_ok=True)
        fig_dir = base_out / "figures"
        if extract_figures:
            fig_dir.mkdir(parents=True, exist_ok=True)

        ext_img = ".webp" if importlib.util.find_spec("PIL") is not None else ".png"

        page_images: list[dict[str, Any]] = []
        page_layouts: list[dict[str, Any]] = []
        raw_page_texts: dict[str, str] = {}
        raw_page_blocks: dict[str, list[dict[str, Any]]] = {}
        figures: list[dict[str, Any]] = []
        seen_fig_labels: set[str] = set()

        prev_page_graphics: list[Any] = []
        prev_page_index = -1
        prev_page_text_len = 0

        for page_idx in range(effective_pages):
            page = doc[page_idx]
            page_num = page_idx + 1
            pw = float(page.rect.width)
            ph = float(page.rect.height)

            # 1. Render crisp full-page image for multimodal AI native reading (skipped when renderPages=False, e.g., figure-only recrop)
            if render_pages:
                pg_img_path = pages_dir / f"page_{page_num:02d}{ext_img}"
                pg_dims = _crop_and_save_figure(
                    page,
                    page.rect,
                    pg_img_path,
                    dpi=page_render_dpi,
                    max_width=1280,
                    fitz_mod=fitz,
                )
                if pg_dims:
                    page_images.append(
                        {
                            "page": page_num,
                            "path": str(pg_img_path),
                            "width": pg_dims[0],
                            "height": pg_dims[1],
                        }
                    )

            # 2. Extract UNFILTERED raw PyMuPDF text blocks + pure geometric layout skeleton
            p_dict = page.get_text("dict")
            p_blocks: list[dict[str, Any]] = []
            f_sizes: list[float] = []
            for b in p_dict.get("blocks", []):
                if b.get("type") != 0:
                    continue
                l_texts: list[str] = []
                m_font = 0.0
                bold_flag = False
                for line in b.get("lines", []):
                    lt = "".join(sp.get("text", "") for sp in line.get("spans", [])).strip()
                    if lt:
                        l_texts.append(lt)
                    for sp in line.get("spans", []):
                        sz = float(sp.get("size", 0.0))
                        if sz > 0:
                            f_sizes.append(sz)
                            if sz > m_font:
                                m_font = sz
                        if (int(sp.get("flags", 0)) & 16) or ("bold" in (sp.get("font", "") or "").lower()):
                            bold_flag = True
                cl = _normalize_text("\n".join(l_texts))
                if not cl:
                    continue
                p_blocks.append({"bbox": tuple(b["bbox"]), "text": cl, "maxFont": m_font, "isBold": bold_flag})

            prose_f_sizes = sorted(
                pb["maxFont"] for pb in p_blocks if len(pb["text"]) >= 45 and pb["maxFont"] > 0
            )
            med_f = (
                prose_f_sizes[len(prose_f_sizes) // 2]
                if prose_f_sizes
                else (sorted(f_sizes)[len(f_sizes) // 2] if f_sizes else 10.0)
            )
            ordered_blocks, lay_info = _sort_blocks_reading_order(p_blocks, pw, ph)
            lay_info["page"] = page_num
            lay_info["pageWidth"] = round(pw, 1)
            lay_info["pageHeight"] = round(ph, 1)
            lay_info["medianFont"] = round(med_f, 2)
            page_layouts.append(lay_info)

            raw_page_texts[str(page_num)] = "\n\n".join(b["text"] for b in p_blocks)
            raw_page_blocks[str(page_num)] = [
                {
                    "text": b["text"],
                    "column": b.get("column", "full"),
                    "bandIndex": int(b.get("bandIndex", 0)),
                    "y0": round(float(b["bbox"][1]), 1),
                    "x0": round(float(b["bbox"][0]), 1),
                }
                for b in (ordered_blocks or p_blocks)
                if len(b["text"]) >= 12
            ]

            # 3. Mechanical lossless high-resolution figure plate extraction (for post-translation insertion)
            page_graphics = _collect_graphic_rects(page, fitz) if extract_figures else []
            page_total_chars = sum(len(b["text"]) for b in ordered_blocks)
            if extract_figures:
                caption_entries: list[tuple[int, Any, str]] = []
                caption_rects: list[Any] = []
                for b_i, blk in enumerate(ordered_blocks):
                    is_cap, f_lab = _is_figure_caption_block(blk["text"], blk["isBold"])
                    if is_cap and f_lab:
                        cr = fitz.Rect(blk["bbox"])
                        caption_entries.append((b_i, cr, f_lab))
                        caption_rects.append(cr)

                graphics_by_cap_idx = _assign_graphics_to_captions(page_graphics, caption_entries, ph)

                for b_i, cr, fig_label in caption_entries:
                    norm_label = re.sub(r"\s+", " ", fig_label.lower()).replace("fig.", "figure")
                    if norm_label in seen_fig_labels:
                        continue
                    seen_fig_labels.add(norm_label)
                    blk = ordered_blocks[b_i]
                    target_page = page
                    target_page_num = page_num
                    clip_rect = None
                    whiteout_rects: list[Any] = []

                    def _union_box(rects_list: list[Any]) -> Any:
                        u = fitz.Rect(rects_list[0])
                        for r in rects_list[1:]:
                            u.include_rect(r)
                        return u

                    assigned_gs = graphics_by_cap_idx.get(b_i, [])
                    if assigned_gs:
                        clip_rect = _union_box(assigned_gs)
                    elif (
                        prev_page_graphics
                        and prev_page_index == page_idx - 1
                        and prev_page_text_len < 900
                    ):
                        target_page = doc[prev_page_index]
                        target_page_num = prev_page_index + 1
                        clip_rect = _union_box(prev_page_graphics)

                    if clip_rect is not None:
                        if target_page_num == page_num:
                            xb = _compute_caption_x_bounds(cr, caption_entries, pw)
                            clip_rect, whiteout_rects = _refine_figure_crop_and_masks(
                                target_page,
                                clip_rect,
                                [tuple(cr)],
                                fitz,
                                x_bounds=xb,
                            )
                        else:
                            clip_rect = fitz.Rect(
                                max(0.0, clip_rect.x0 - 8.0),
                                max(0.0, clip_rect.y0 - 8.0),
                                min(target_page.rect.width, clip_rect.x1 + 8.0),
                                min(target_page.rect.height, clip_rect.y1 + 8.0),
                            )

                    if clip_rect is not None and clip_rect.width >= 60 and clip_rect.height >= 45:
                        safe_fig = re.sub(r"[^A-Za-z0-9]+", "_", fig_label).strip("_")
                        img_path = fig_dir / f"p{target_page_num}_{safe_fig}{ext_img}"
                        dims = _crop_and_save_figure(
                            target_page,
                            clip_rect,
                            img_path,
                            dpi=figure_dpi,
                            max_width=1400,
                            fitz_mod=fitz,
                            mask_rects=whiteout_rects,
                        )
                        if dims:
                            is_extended = bool(
                                re.search(r"(?:extended\s+data|supplementary|supplemental)", fig_label, re.I)
                            )
                            tpw = max(1.0, float(target_page.rect.width))
                            fig_width_ratio = clip_rect.width / tpw
                            fig_cx = (clip_rect.x0 + clip_rect.x1) * 0.5
                            if lay_info.get("columnCount", 1) == 1 or fig_width_ratio >= 0.58:
                                fig_col = "full"
                            elif lay_info.get("columnCount", 1) == 3:
                                g1_f, g2_f = lay_info.get("gutters", [tpw / 3.0, tpw * 2.0 / 3.0])
                                if clip_rect.x0 < g1_f and clip_rect.x1 > g1_f and clip_rect.x1 <= g2_f + 16:
                                    fig_col = "col-1-2"
                                elif clip_rect.x0 >= g1_f - 16 and clip_rect.x0 < g2_f and clip_rect.x1 > g2_f:
                                    fig_col = "col-2-3"
                                elif fig_cx <= g1_f:
                                    fig_col = "col-1"
                                elif fig_cx <= g2_f:
                                    fig_col = "col-2"
                                else:
                                    fig_col = "col-3"
                            else:
                                fig_col = "left" if fig_cx <= tpw * 0.5 else "right"
                            figures.append(
                                {
                                    "id": f"FIG_{len(figures) + 1:02d}",
                                    "label": fig_label,
                                    "isMainFigure": not is_extended,
                                    "column": fig_col,
                                    "bandIndex": 0,
                                    "subBandIndex": 0,
                                    "caption": blk["text"],
                                    "page": target_page_num,
                                    "captionPage": page_num,
                                    "captionParagraphId": None,
                                    "afterParagraphId": None,
                                    "imagePath": str(img_path),
                                    "width": dims[0],
                                    "height": dims[1],
                                }
                            )

            prev_page_graphics = page_graphics
            prev_page_index = page_idx
            prev_page_text_len = page_total_chars

            if page_idx % 8 == 7:
                gc.collect()

        three_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 3)
        two_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 2)
        one_col_pages = sum(1 for pl in page_layouts if pl.get("columnCount", 1) == 1)

        def _fmt_breakdown() -> str:
            parts = []
            if three_col_pages:
                parts.append(f"三栏 {three_col_pages} 页")
            if two_col_pages:
                parts.append(f"双栏 {two_col_pages} 页")
            if one_col_pages:
                parts.append(f"单栏 {one_col_pages} 页")
            return " / ".join(parts)

        if three_col_pages > 0 and two_col_pages == 0 and one_col_pages == 0:
            doc_layout_type = "three-column"
            doc_layout_label = "三栏排版"
        elif three_col_pages > 0 and three_col_pages >= two_col_pages and three_col_pages >= one_col_pages:
            doc_layout_type = "three-column-mixed"
            doc_layout_label = f"三栏为主混合排版（{_fmt_breakdown()}）"
        elif two_col_pages == 0 and three_col_pages == 0:
            doc_layout_type = "single-column"
            doc_layout_label = "单栏排版"
        elif one_col_pages == 0 and three_col_pages == 0:
            doc_layout_type = "two-column"
            doc_layout_label = "双栏排版"
        elif two_col_pages >= one_col_pages and two_col_pages >= three_col_pages:
            doc_layout_type = "two-column-mixed"
            doc_layout_label = f"双栏为主混合排版（{_fmt_breakdown()}）"
        else:
            doc_layout_type = "single-column-mixed"
            doc_layout_label = f"单栏为主混合排版（{_fmt_breakdown()}）"

        layout_profile = {
            "layoutType": doc_layout_type,
            "layoutLabel": doc_layout_label,
            "pageCount": page_count,
            "threeColumnPages": three_col_pages,
            "twoColumnPages": two_col_pages,
            "singleColumnPages": one_col_pages,
            "pageLayouts": page_layouts,
        }

        title = (doc.metadata or {}).get("title") or ""
        return {
            "ok": True,
            "mode": "ai-first-pure-vision",
            "title": title,
            "pageCount": page_count,
            "renderedPageCount": len(page_images),
            "layoutProfile": layout_profile,
            "pageImages": page_images,
            "rawPageTexts": raw_page_texts,
            "rawPageBlocks": raw_page_blocks,
            "figures": figures,
        }
    finally:
        doc.close()
        gc.collect()


def _parse_pdf_fallback_pypdf(pdf_path: str, skip_refs: bool = True, skip_backmatter: bool = True) -> dict[str, Any]:
    """Text-only fallback when PyMuPDF is unavailable."""
    if importlib.util.find_spec("pypdf") is None:
        return {
            "ok": False,
            "error": "Neither PyMuPDF (fitz) nor pypdf is installed. Run: pip install pymupdf pillow",
        }
    from pypdf import PdfReader

    reader = PdfReader(pdf_path)
    paragraphs: list[dict[str, Any]] = []
    skipped_sections: list[dict[str, Any]] = []
    skip_mode: str | None = None
    para_counter = 0

    for idx, page in enumerate(reader.pages):
        raw = page.extract_text() or ""
        chunks = [c.strip() for c in re.split(r"\n{2,}", raw) if c.strip()]
        for c in chunks:
            cleaned = _normalize_text(c)
            if not cleaned:
                continue
            cat = _detect_skip_category(cleaned)
            if cat and ((cat == "references" and skip_refs) or (cat != "references" and skip_backmatter)):
                skip_mode = cat
                skipped_sections.append({"category": cat, "heading": cleaned, "page": idx + 1})
                continue
            if skip_mode:
                continue
            para_counter += 1
            is_h = len(cleaned) < 100 and not cleaned.endswith(".")
            is_c = bool(FIGURE_CAPTION_RE.match(cleaned))
            paragraphs.append(
                {
                    "id": f"P{para_counter:04d}",
                    "page": idx + 1,
                    "section": "Body",
                    "column": "full",
                    "bandIndex": 0,
                    "blockRole": "heading-1" if is_h else ("caption" if is_c else "body"),
                    "fontScale": 1.0,
                    "isBold": is_h,
                    "isHeading": is_h,
                    "isCaption": is_c,
                    "figureLabel": FIGURE_CAPTION_RE.match(cleaned).group(1) if is_c else None,
                    "text": cleaned,
                }
            )
    page_layouts = [
        {"page": i + 1, "columnCount": 1, "layoutType": "single-column", "gutterX": None, "bandCount": 1}
        for i in range(len(reader.pages))
    ]
    layout_profile = {
        "layoutType": "single-column",
        "layoutLabel": "单栏排版",
        "pageCount": len(reader.pages),
        "twoColumnPages": 0,
        "singleColumnPages": len(reader.pages),
        "pageLayouts": page_layouts,
    }
    return {
        "ok": True,
        "parser": "pypdf",
        "title": (reader.metadata.title if reader.metadata and reader.metadata.title else ""),
        "pageCount": len(reader.pages),
        "paragraphCount": len(paragraphs),
        "totalChars": sum(len(p["text"]) for p in paragraphs),
        "layoutProfile": layout_profile,
        "paragraphs": paragraphs,
        "figures": [],
        "skippedSections": skipped_sections,
        "extractionReport": {
            "layoutType": "single-column",
            "layoutLabel": "单栏排版",
            "cleanParagraphs": len(paragraphs),
            "cleanChars": sum(len(p["text"]) for p in paragraphs),
            "mainFigures": 0,
            "extendedFigures": 0,
        },
    }


# =============================================================================
# Local Antigravity Models & Chat Execution (Official CLI + Official SDK)
# =============================================================================


def _parse_agy_models_output(raw: str) -> list[dict[str, Any]]:
    """Parse output from `agy models` (JSON or plain-text table/list)."""
    models: list[dict[str, Any]] = []
    text = raw.strip()
    if not text:
        return models

    # Try JSON first
    try:
        parsed = json.loads(text)
        items = parsed if isinstance(parsed, list) else parsed.get("models", [])
        for item in items:
            if isinstance(item, str):
                models.append({"id": item, "name": item, "source": "agy-cli", "vision": True})
            elif isinstance(item, dict):
                mid = item.get("id") or item.get("name") or item.get("model")
                if mid:
                    models.append(
                        {
                            "id": str(mid),
                            "name": str(item.get("displayName") or item.get("label") or mid),
                            "source": "agy-cli",
                            "vision": True,
                        }
                    )
        if models:
            return models
    except Exception:
        pass

    # Fallback: parse text lines (e.g., "  gemini-4-hydrogen   Gemini 4 Hydrogen")
    seen: set[str] = set()
    for line in text.splitlines():
        clean = line.strip()
        if not clean or clean.startswith(("-", "=", "#", "MODEL", "Available", "Usage")):
            continue
        clean = re.sub(r"^[\*\•\-\u2022\✓✔→>]+\s*", "", clean)
        tokens = re.split(r"\s{2,}|\t|\s+\|\s+", clean)
        mid = tokens[0].split()[0].strip()
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{1,80}$", mid):
            continue
        if mid.lower() in {"name", "id", "provider", "default", "status", "model"}:
            continue
        if mid not in seen:
            seen.add(mid)
            label = tokens[1].strip() if len(tokens) > 1 and tokens[1].strip() else mid
            models.append({"id": mid, "name": label, "source": "agy-cli", "vision": True})
    return models


def discover_antigravity_models(payload: dict[str, Any]) -> dict[str, Any]:
    """Discover available local Antigravity models via `agy models` and/or `google-antigravity` SDK."""
    discovered: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    notes: list[str] = []

    def add_model(mid: str, name: str, source: str, vision: bool = True) -> None:
        if mid and mid not in seen_ids:
            seen_ids.add(mid)
            discovered.append({"id": mid, "name": name, "source": source, "vision": vision})

    # 1. Try official `agy models` CLI (outputs tab-separated `<id>\t<displayName>` lines)
    agy_path = find_agy_binary(payload.get("agyPath"))
    if agy_path:
        try:
            proc = subprocess.run(
                [agy_path, "models"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=20,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parsed = _parse_agy_models_output(proc.stdout)
                for m in parsed:
                    add_model(m["id"], m["name"], "agy-cli", m.get("vision", True))
                if parsed:
                    notes.append(f"Loaded {len(parsed)} models from agy CLI")
        except Exception as exc:
            notes.append(f"agy models error: {exc}")

    # 2. Check installed `google.antigravity` Python SDK defaults
    if importlib.util.find_spec("google.antigravity") is not None:
        try:
            import google.antigravity.models as ag_models

            default_m = getattr(ag_models, "DEFAULT_MODEL", None)
            if default_m:
                add_model(default_m, f"{default_m} (Antigravity SDK Default)", "antigravity-sdk", True)
        except Exception as exc:
            notes.append(f"SDK inspect note: {exc}")

    # 3. If user configured a Gemini API key (or env GEMINI_API_KEY) for Antigravity SDK, fetch live Gemini models
    api_key = payload.get("apiKey") or os.environ.get("GEMINI_API_KEY")
    if api_key:
        try:
            import urllib.request

            url = f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}"
            req = urllib.request.Request(url, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                for m in data.get("models", []):
                    methods = m.get("supportedGenerationMethods") or []
                    if "generateContent" not in methods:
                        continue
                    raw_name = m.get("name", "")
                    mid = raw_name.replace("models/", "", 1)
                    display = m.get("displayName") or mid
                    add_model(mid, display, "gemini-sdk-api", True)
                notes.append("Fetched live Gemini models for Antigravity SDK")
        except Exception as exc:
            notes.append(f"Gemini model list note: {exc}")

    # 4. If user configured LocalOpenAI endpoint for Antigravity SDK (e.g., Ollama / LM Studio)
    local_openai_url = (payload.get("localOpenaiUrl") or "").strip().rstrip("/")
    if local_openai_url:
        try:
            import urllib.request

            url = f"{local_openai_url}/models"
            req = urllib.request.Request(url, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                for m in data.get("data", []):
                    mid = m.get("id")
                    if mid:
                        add_model(mid, f"{mid} (Local OpenAI)", "antigravity-local-openai", True)
        except Exception as exc:
            notes.append(f"Local OpenAI model list note: {exc}")

    # 5. Built-in official Antigravity tier aliases / known baseline if offline or before agy install
    if not discovered:
        for mid, label in [
            ("gemini-4-hydrogen", "Gemini 4 Hydrogen (Antigravity Default)"),
            ("pro", "Antigravity Pro (Tier Alias)"),
            ("flash", "Antigravity Flash (Tier Alias)"),
            ("flash_lite", "Antigravity Flash Lite (Tier Alias)"),
        ]:
            add_model(mid, label, "antigravity-builtin", True)

    return {
        "ok": True,
        "agyInstalled": bool(agy_path),
        "agyPath": agy_path or "",
        "sdkInstalled": importlib.util.find_spec("google.antigravity") is not None,
        "models": discovered,
        "notes": notes,
    }


def _run_agy_cli_chat(payload: dict[str, Any], agy_path: str) -> dict[str, Any]:
    """Invoke local Antigravity CLI (`agy`) via official `stream-json` stdin protocol (no CLI length limit!)."""
    system_prompt = (payload.get("systemPrompt") or "").strip()
    user_prompt = (payload.get("prompt") or "").strip()
    raw_model = (payload.get("model") or "").strip()
    # Map legacy bare aliases (e.g. from v1.0.0 settings) to valid agy CLI model IDs
    legacy_alias_map = {
        "gemini-4-hydrogen": "gemini-4-hydrogen-medium",
        "gemini-4-neon": "gemini-4-neon-high",
        "gemini-4-carbon": "gemini-4-carbon-medium",
        "pro": "gemini-4-neon-high",
        "flash": "gemini-4-hydrogen-medium",
        "flash_lite": "gemini-4-hydrogen-low",
    }
    model = legacy_alias_map.get(raw_model, raw_model)
    image_paths: list[str] = [p for p in (payload.get("imagePaths") or []) if p and Path(p).is_file()]

    headless_guard = (
        "【无头纯图文直答模式（最高优先级）】当前运行在 Zotero 插件无头模式（headless），"
        "严禁调用任何 MCP 工具（如 zotero_*、mcp_*、structural-biology_*）、终端/Shell 命令、网页搜索或子代理。"
        "除了读取下方通过 `@` 路径附带的本地图片文件外，绝不要发起任何工具调用，请直接依据上下文与附带图像用中文作答。"
        if image_paths
        else "【无头纯文本直答模式（最高优先级）】当前运行在 Zotero 插件无头模式（headless），"
        "严禁调用任何 MCP 工具（如 zotero_*、mcp_*、structural-biology_*）、终端/Shell 命令、文件读写工具、网页搜索或子代理。"
        "请直接仅依据下方提供的论文上下文、历史对话与你的学术知识用中文作答，绝不要发起任何工具调用。"
    )

    parts: list[str] = [f"[System Instructions]\n{headless_guard}"]
    if system_prompt:
        parts.append(f"{system_prompt}\n")
    if image_paths:
        refs = "\n".join(f"@{p}" for p in image_paths)
        parts.append(f"[Attached Images - inspect these files directly]\n{refs}\n")
    parts.append(user_prompt)
    combined_prompt = "\n".join(parts)

    cmd = [
        agy_path,
        "--disable-slash-commands",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
    ]
    if model and model not in ("auto", "default"):
        cmd.extend(["--model", model])

    # Grant read access to directories containing attached figures/images
    seen_dirs: set[str] = set()
    for img_path in image_paths:
        parent_dir = str(Path(img_path).resolve().parent)
        if parent_dir not in seen_dirs:
            seen_dirs.add(parent_dir)
            cmd.extend(["--add-dir", parent_dir])

    ndjson_input = json.dumps(
        {"event": "user", "message": {"content": combined_prompt}},
        ensure_ascii=False,
    ) + "\n"

    max_attempts = 2
    last_error = ""
    for attempt in range(max_attempts):
        try:
            proc = subprocess.run(
                cmd,
                input=ndjson_input,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=int(payload.get("timeoutSec", 360)),
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "本机 Antigravity CLI (agy) 响应超时。"}
        except Exception as exc:
            return {"ok": False, "error": f"启动本机 Antigravity CLI 失败：{exc}"}

        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()

        # Parse NDJSON stream events to extract final result or streamed text deltas
        final_response = ""
        streamed_deltas: list[str] = []
        stream_error = ""
        actual_model = model or "agy-default"

        for raw_line in stdout.splitlines():
            line = raw_line.strip()
            if not line.startswith("{"):
                continue
            try:
                evt = json.loads(line)
            except Exception:
                continue
            etype = evt.get("event")
            if etype == "init" and isinstance(evt.get("init"), dict):
                actual_model = evt["init"].get("model") or actual_model
            elif etype == "step_update" and isinstance(evt.get("step_update"), dict):
                delta = evt["step_update"].get("text_delta")
                if delta:
                    streamed_deltas.append(str(delta))
            elif etype == "result" and isinstance(evt.get("result"), dict):
                res_obj = evt["result"]
                if res_obj.get("status") == "ERROR" or res_obj.get("error"):
                    stream_error = str(res_obj.get("error") or "Antigravity CLI returned ERROR status")
                if res_obj.get("response"):
                    final_response = str(res_obj["response"]).strip()

        if final_response:
            return {
                "ok": True,
                "text": final_response,
                "model": actual_model,
                "backend": "agy-cli",
            }
        if streamed_deltas and not stream_error:
            return {
                "ok": True,
                "text": "".join(streamed_deltas).strip(),
                "model": actual_model,
                "backend": "agy-cli",
            }

        last_error = stream_error or f"Antigravity CLI 退出码 {proc.returncode}：{stderr or stdout[:400]}"
        # Automatically retry once on transient network/capacity/empty or headless-tool-denied errors
        is_non_retryable = bool(
            re.search(r"(?:unauthenticated|not logged in|invalid model|unknown model)", last_error, re.I)
        )
        if attempt + 1 < max_attempts and not is_non_retryable:
            if re.search(r"(?:headless mode cannot prompt|required the .* permission|auto-denied)", last_error, re.I):
                retry_prompt = (
                    "【强制纠正：严禁调用任何外部工具/MCP】你上一次尝试调用工具已被无头环境拒绝。"
                    "请不要调用任何工具，直接仅用纯文字基于上下文与自身知识回答下方问题：\n\n"
                    + combined_prompt
                )
                ndjson_input = json.dumps(
                    {"event": "user", "message": {"content": retry_prompt}},
                    ensure_ascii=False,
                ) + "\n"
            else:
                time.sleep(1.5)
            continue
        break

    return {
        "ok": False,
        "error": last_error or "Antigravity CLI 未返回有效内容",
    }


async def _run_sdk_chat_async(payload: dict[str, Any]) -> dict[str, Any]:
    """Invoke the official `google-antigravity` Python SDK."""
    from google.antigravity import Agent, CapabilitiesConfig, Image, LocalAgentConfig, LocalOpenAIAgentConfig

    system_prompt = (payload.get("systemPrompt") or "").strip() or None
    user_prompt = (payload.get("prompt") or "").strip()
    model = (payload.get("model") or "").strip() or None
    api_key = (payload.get("apiKey") or "").strip() or os.environ.get("GEMINI_API_KEY") or None
    local_openai_url = (payload.get("localOpenaiUrl") or "").strip() or None
    vertex = bool(payload.get("vertex", False))
    project = (payload.get("vertexProject") or "").strip() or None
    location = (payload.get("vertexLocation") or "").strip() or None
    image_paths: list[str] = [p for p in (payload.get("imagePaths") or []) if p and Path(p).is_file()]

    # Build multimodal prompt items
    prompt_items: Any
    if image_paths:
        items: list[Any] = [user_prompt]
        for img_path in image_paths:
            items.append(Image.from_file(img_path))
        prompt_items = items
    else:
        prompt_items = user_prompt

    # Disable filesystem/shell tools for pure academic translation & Q&A safety + speed
    caps = CapabilitiesConfig()

    if local_openai_url:
        config = LocalOpenAIAgentConfig(
            base_url=local_openai_url,
            model=model,
            system_instructions=system_prompt,
            capabilities=caps,
        )
    else:
        kwargs: dict[str, Any] = {
            "system_instructions": system_prompt,
            "capabilities": caps,
        }
        if model and model not in ("auto", "default"):
            kwargs["model"] = model
        if vertex:
            kwargs["vertex"] = True
            if project:
                kwargs["project"] = project
            if location:
                kwargs["location"] = location
        if api_key:
            kwargs["api_key"] = api_key
        config = LocalAgentConfig(**kwargs)

    chunks: list[str] = []
    async with Agent(config) as agent:
        response = await agent.chat(prompt_items)
        async for token in response:
            chunks.append(str(token))

    return {
        "ok": True,
        "text": "".join(chunks).strip(),
        "model": model or "antigravity-sdk-default",
        "backend": "antigravity-sdk",
    }


def run_antigravity_chat(payload: dict[str, Any]) -> dict[str, Any]:
    mode = (payload.get("antigravityMode") or "auto").lower()
    agy_path = find_agy_binary(payload.get("agyPath"))
    has_sdk = importlib.util.find_spec("google.antigravity") is not None

    if mode == "cli":
        if not agy_path:
            return {
                "ok": False,
                "error": (
                    "未检测到本机 Antigravity CLI (`agy`)。\n"
                    "请在 PowerShell 运行官方安装命令：\n"
                    "  irm https://antigravity.google/cli/install.ps1 | iex\n"
                    "然后运行 `agy` 登录您的 Google 账号，或在插件设置中切换为 Antigravity SDK / 其他 AI API。"
                ),
            }
        return _run_agy_cli_chat(payload, agy_path)

    if mode == "sdk":
        if not has_sdk:
            return {
                "ok": False,
                "error": "Python 环境未安装 google-antigravity SDK。请运行：pip install google-antigravity",
            }
        try:
            return asyncio.run(_run_sdk_chat_async(payload))
        except Exception as exc:
            return {"ok": False, "error": f"Antigravity SDK 调用失败：{exc}"}

    # Auto mode: prefer agy CLI (supports local OAuth without API key), only fall back to SDK if SDK is actually configured!
    sdk_configured = bool(
        (payload.get("apiKey") or "").strip()
        or os.environ.get("GEMINI_API_KEY")
        or (payload.get("localOpenaiUrl") or "").strip()
        or payload.get("vertex")
    )
    agy_error = ""
    if agy_path:
        res = _run_agy_cli_chat(payload, agy_path)
        if res.get("ok"):
            return res
        agy_error = res.get("error") or "未知错误"
        if not has_sdk or not sdk_configured:
            return {
                "ok": False,
                "error": f"本机 Antigravity CLI (agy) 调用失败：{agy_error}\n提示：若是偶发网络/限流波动请直接重试，或在设置中切换其他模型。",
            }
    elif not sdk_configured:
        # Detect Windows agy self-update interruption (e.g., .new / agy.EXE.*.old left without agy.exe)
        agy_bin_dir = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "agy" / "bin"
        has_staged_new = (agy_bin_dir / ".new").is_file()
        has_old_backup = agy_bin_dir.is_dir() and any(agy_bin_dir.glob("agy*.old"))
        if has_staged_new or has_old_backup:
            return {
                "ok": False,
                "error": (
                    f"检测到本机 Antigravity CLI (agy.exe) 自动更新中途中断（目录 {agy_bin_dir} 中残留 .new/.old 文件而缺少 agy.exe）。\n"
                    "请在 PowerShell 执行以下命令修复（或重装）：\n"
                    f'  Rename-Item "{agy_bin_dir / ".new"}" "agy.exe"\n'
                    "或重新运行官方安装命令：`irm https://antigravity.google/cli/install.ps1 | iex`"
                ),
            }
        return {
            "ok": False,
            "error": (
                "未找到本机 Antigravity CLI (`agy.exe`)，且未配置 GEMINI_API_KEY / 本地 OpenAI 地址。\n"
                "请在 PowerShell 安装官方 CLI：`irm https://antigravity.google/cli/install.ps1 | iex` 并执行 `agy` 登录；"
                "或在插件设置中填写 GEMINI_API_KEY / 其他 AI API。"
            ),
        }

    if has_sdk:
        try:
            return asyncio.run(_run_sdk_chat_async(payload))
        except Exception as exc:
            prefix = f"本机 Antigravity CLI 失败（{agy_error}），且 " if agy_error else ""
            return {
                "ok": False,
                "error": (
                    f"{prefix}本机 Antigravity SDK 调用失败：{exc}\n"
                    "提示：如果您想直接使用本机 Antigravity 登录态免 API Key 调用，请在 PowerShell 安装官方 CLI："
                    "`irm https://antigravity.google/cli/install.ps1 | iex` 并执行 `agy` 登录；"
                    "或者在设置中填写 GEMINI_API_KEY / 本地 OpenAI 地址 / 其他 AI API。"
                ),
            }

    return {
        "ok": False,
        "error": (
            "未检测到可用的本机 Antigravity CLI (`agy`) 或 `google-antigravity` Python SDK。"
            "请安装其一，或在插件设置中切换到其他 AI API。"
        ),
    }


# =============================================================================
# Memory-Friendly Image Compression Helper (for Image Notes)
# =============================================================================


def compress_image(payload: dict[str, Any]) -> dict[str, Any]:
    src_path = payload.get("inputPath")
    out_path = payload.get("outputPath")
    max_dim = int(payload.get("maxDim", 1600))
    if not src_path or not Path(src_path).is_file():
        return {"ok": False, "error": f"Image not found: {src_path}"}
    if not out_path:
        return {"ok": False, "error": "outputPath is required"}

    if importlib.util.find_spec("PIL") is None:
        shutil.copy2(src_path, out_path)
        return {"ok": True, "outputPath": out_path, "compressed": False}

    from PIL import Image

    with Image.open(src_path) as img:
        if img.mode in ("RGBA", "P") and str(out_path).lower().endswith((".jpg", ".jpeg")):
            img = img.convert("RGB")
        w, h = img.size
        if max(w, h) > max_dim:
            ratio = max_dim / float(max(w, h))
            img = img.resize((max(1, int(w * ratio)), max(1, int(h * ratio))), Image.Resampling.LANCZOS)
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        suffix = Path(out_path).suffix.lower()
        if suffix == ".webp":
            img.save(out_path, format="WEBP", quality=84, method=4)
        elif suffix in (".jpg", ".jpeg"):
            img.save(out_path, format="JPEG", quality=85, optimize=True)
        else:
            img.save(out_path, format="PNG", optimize=True)
        fw, fh = img.size
    return {"ok": True, "outputPath": str(out_path), "width": fw, "height": fh, "compressed": True}


# =============================================================================
# CLI Entrypoint
# =============================================================================


def main() -> int:
    try:
        if len(sys.argv) >= 3 and sys.argv[1] == "--input":
            raw = Path(sys.argv[2]).read_text(encoding="utf-8")
        elif len(sys.argv) >= 2 and sys.argv[1] in ("health", "antigravity-models"):
            raw = json.dumps({"action": sys.argv[1]})
        else:
            raw = sys.stdin.read()

        payload = json.loads(raw) if raw.strip() else {}
        action = payload.get("action") or (sys.argv[1] if len(sys.argv) >= 2 else "health")

        if action == "health":
            result = check_health(payload)
        elif action == "parse-pdf":
            result = parse_pdf(payload)
        elif action == "prepare-ai-first-pdf":
            result = prepare_ai_first_pdf(payload)
        elif action == "antigravity-models":
            result = discover_antigravity_models(payload)
        elif action == "antigravity-chat":
            result = run_antigravity_chat(payload)
        elif action == "compress-image":
            result = compress_image(payload)
        else:
            result = {"ok": False, "error": f"Unknown action: {action}"}

        sys.stdout.write(json.dumps(result, ensure_ascii=False))
        sys.stdout.flush()
        return 0 if result.get("ok") else 1
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": f"Bridge exception: {exc}"}, ensure_ascii=False))
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
