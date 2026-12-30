import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "chrome" / "content" / "helper" / "antigravity_bridge.py"


def run_bridge(payload: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, str(BRIDGE)],
        input=json.dumps(payload, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    if not proc.stdout.strip():
        raise AssertionError(f"Empty stdout (rc={proc.returncode}). stderr={proc.stderr}")
    return json.loads(proc.stdout)


class TestAntigravityBridge(unittest.TestCase):
    def test_health(self):
        res = run_bridge({"action": "health"})
        self.assertTrue(res["ok"])
        self.assertIn("pythonVersion", res)
        self.assertTrue(res["pymupdfInstalled"])

    def test_discover_models(self):
        res = run_bridge({"action": "antigravity-models"})
        self.assertTrue(res["ok"])
        self.assertGreaterEqual(len(res["models"]), 1)

    def test_parse_two_column_academic_pdf_and_skip_backmatter_and_extract_figure(self):
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            pdf_path = tmp / "sample_paper.pdf"

            doc = fitz.open()
            # Page 1: Running header + Title + 2-column body (with broken cross-col paragraph) + vector figure WITH axis labels + footnote
            p1 = doc.new_page(width=595, height=842)
            p1.insert_text((50, 28), "Nature | Vol 637 | 30 January 2025 | 1161", fontsize=8)
            p1.insert_text((60, 60), "Circadian Regulation in Mammalian Cortex", fontsize=16)
            p1.insert_text((60, 76), "https://doi.org/10.1038/s41586-024-08340-w", fontsize=8)
            p1.insert_text((60, 86), "Received: 25 March 2024", fontsize=8)

            # Left column (ends mid-sentence to test cross-column merge)
            p1.insert_textbox(fitz.Rect(50, 100, 280, 210), "Introduction\nThis is the left column introduction paragraph describing circadian timing.", fontsize=10)
            p1.insert_textbox(fitz.Rect(50, 220, 280, 320), "A candidate mechanism for memory consolidation is the reactivation of", fontsize=10)

            # Right column (continues sentence from left column)
            p1.insert_textbox(fitz.Rect(310, 100, 545, 160), "neural ensembles during sleep in cortical circuits.", fontsize=10)
            p1.insert_textbox(fitz.Rect(310, 175, 545, 250), "Results\nRight column results start after the left column finishes.", fontsize=10)
            p1.insert_textbox(fitz.Rect(310, 260, 545, 330), "Right column second paragraph referencing Figure 1 and Table 1.", fontsize=10)

            # Draw a real chart/graphic WITH interior axis labels (must be filtered out!)
            shape = p1.new_shape()
            shape.draw_rect(fitz.Rect(80, 380, 500, 560))
            for i in range(8):
                shape.draw_line((100 + i * 45, 540), (100 + i * 45, 420 + (i % 3) * 20))
            shape.finish(color=(0.1, 0.3, 0.7), width=2)
            shape.commit()

            # Interior figure text pollution that MUST NOT enter translated body
            p1.insert_text((95, 405), "Ripple amplitude", fontsize=9)
            p1.insert_text((220, 405), "Prediction ****", fontsize=9)
            p1.insert_text((360, 405), "Pupil size", fontsize=9)
            p1.insert_text((110, 460), "GLM", fontsize=9)
            p1.insert_text((160, 490), "X", fontsize=12)
            p1.insert_text((95, 545), "0.2", fontsize=8)
            p1.insert_text((140, 545), "-0.1", fontsize=8)

            p1.insert_textbox(
                fitz.Rect(80, 575, 515, 650),
                "Figure 1. Representative circadian firing traces across light-dark cycles in wild-type mice.",
                fontsize=10,
            )

            # Page 1 affiliation footnote (must be filtered out)
            p1.insert_textbox(
                fitz.Rect(50, 775, 540, 820),
                "1Department of Neurobiology and Behavior, Cornell University, Ithaca, NY, USA.",
                fontsize=7.5,
            )

            # Page 2: Discussion + Acknowledgments + Funding + Competing Interests + References
            p2 = doc.new_page(width=595, height=842)
            p2.insert_textbox(fitz.Rect(50, 70, 540, 140), "Discussion\nOur findings demonstrate a robust mechanism in vivo.", fontsize=11)
            p2.insert_textbox(fitz.Rect(50, 180, 540, 210), "Acknowledgments", fontsize=12)
            p2.insert_textbox(fitz.Rect(50, 220, 540, 260), "We thank the imaging core facility for technical help.", fontsize=10)
            p2.insert_textbox(fitz.Rect(50, 280, 540, 310), "Author Contributions", fontsize=12)
            p2.insert_textbox(fitz.Rect(50, 320, 540, 360), "A.B. designed the study and performed experiments.", fontsize=10)
            p2.insert_textbox(fitz.Rect(50, 380, 540, 410), "Competing Interests", fontsize=12)
            p2.insert_textbox(fitz.Rect(50, 420, 540, 450), "The authors declare no competing interests.", fontsize=10)
            p2.insert_textbox(fitz.Rect(50, 480, 540, 510), "References", fontsize=12)
            p2.insert_textbox(fitz.Rect(50, 520, 540, 620), "1. Takahashi JS. Transcriptional architecture of the mammalian circadian clock. Nat Rev Genet 2017.", fontsize=9)

            # Page 3: Nature Portfolio Reporting Summary appendix (must stop extraction)
            p3 = doc.new_page(width=595, height=842)
            p3.insert_text((50, 50), "nature portfolio | reporting summary", fontsize=10)
            p3.insert_textbox(fitz.Rect(50, 90, 540, 180), "Field-specific reporting checklist that should not be translated.", fontsize=10)

            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(tmp / "out"),
                    "extractFigures": True,
                    "skipReferences": True,
                    "skipBackmatter": True,
                }
            )
            self.assertTrue(res["ok"], res)
            joined = "\n".join(p["text"] for p in res["paragraphs"])

            # Verify 2-column reading order & cross-column broken paragraph merge
            self.assertLess(joined.index("left column introduction"), joined.index("Right column results"))
            self.assertIn("reactivation of neural ensembles during sleep", joined)

            # Verify figure-interior labels, running headers, DOI, footnotes, and Reporting Summary are EXCLUDED
            for forbidden in [
                "Ripple amplitude",
                "Prediction ****",
                "Pupil size",
                "GLM",
                "Vol 637",
                "doi.org/10.1038",
                "Received: 25 March",
                "Cornell University",
                "Field-specific reporting",
                "imaging core facility",
                "A.B. designed the study",
                "no competing interests",
                "Takahashi JS",
            ]:
                self.assertNotIn(forbidden, joined, f"Noise leaked into body: {forbidden}")

            # Verify no single-letter heading like "X"
            headings = [p["text"] for p in res["paragraphs"] if p.get("isHeading")]
            self.assertNotIn("X", headings)
            self.assertIn("robust mechanism in vivo", joined)

            # Verify Figure 1 was extracted and marked as main figure
            self.assertEqual(len(res["figures"]), 1)
            fig = res["figures"][0]
            self.assertEqual(fig["label"], "Figure 1")
            self.assertTrue(fig["isMainFigure"])
            self.assertTrue(Path(fig["imagePath"]).is_file())

    def test_cross_page_europe_pmc_and_unknown_journal_headers_are_removed(self):
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "europe_pmc_sample.pdf"
            doc = fitz.open()
            for idx in range(3):
                page = doc.new_page(width=595, height=842)
                # Unknown custom journal running header repeated on all 3 pages
                page.insert_text((60, 42), f"Journal of Custom Biology — Vol. 42, Page {idx + 1}", fontsize=9)
                # Europe PMC rotated left-margin watermark repeated across pages
                page.insert_text((24, 520), "Europe PMC Funders Author Manuscripts", fontsize=12, rotate=90)
                # Main unique prose on each page
                page.insert_textbox(
                    fitz.Rect(70, 120, 520, 260),
                    f"Section {idx + 1} unique scientific prose describing mitochondrial stress signaling on page {idx + 1}.",
                    fontsize=10.5,
                )
                # Europe PMC bottom manuscript availability footer
                page.insert_text((70, 790), "Nature. Author manuscript; available in PMC 2021 February 09.", fontsize=8.5)
            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(Path(tmpdir) / "out"),
                    "extractFigures": False,
                }
            )
            self.assertTrue(res["ok"], res)
            joined = "\n".join(p["text"] for p in res["paragraphs"])
            self.assertNotIn("Europe PMC", joined)
            self.assertNotIn("available in PMC", joined)
            self.assertNotIn("Journal of Custom Biology", joined)
            self.assertIn("mitochondrial stress signaling on page 1", joined)
            self.assertIn("mitochondrial stress signaling on page 3", joined)

    def test_nature_page1_single_right_column_block_and_cross_page_uppercase_continuation(self):
        """Reproduce exact DELE1 Nature p.1 layout: full-width abstract + left col bottom heading/start + 1 tall right col block + p.2 uppercase acronym continuation."""
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "dele1_page1_layout.pdf"
            doc = fitz.open()

            # Page 1: full-width title + abstract, left column (2 blocks), right column (ONLY 1 tall block!)
            p1 = doc.new_page(width=595, height=842)
            p1.insert_textbox(fitz.Rect(50, 40, 545, 90), "A pathway coordinated by DELE1 relays mitochondrial stress", fontsize=15)
            p1.insert_textbox(
                fitz.Rect(50, 100, 545, 220),
                "Mitochondrial fidelity is tightly linked to overall cellular homeostasis in ageing and various pathologies.",
                fontsize=10.5,
            )
            # Left column: bottom heading + start of sentence ending mid-paren "m-chlorophenyl"
            p1.insert_textbox(fitz.Rect(50, 250, 280, 450), "Despite their partial autonomy, mitochondria do not encode stress-response genes.", fontsize=10)
            p1.insert_textbox(fitz.Rect(50, 470, 280, 500), "Genome-wide perturbation screens", fontsize=12)
            p1.insert_textbox(
                fitz.Rect(50, 510, 280, 740),
                "Whereas treating HAP1 cells with tunicamycin, CDDO or CCCP (carbonyl cyanide m-chlorophenyl",
                fontsize=10,
            )
            # Right column: ONLY 1 single tall paragraph starting at y=250 (smaller y than left column's heading!)
            p1.insert_textbox(
                fitz.Rect(310, 250, 545, 740),
                "hydrazone) did not trigger profound changes in HSPD1, all of these stressors led to a strong induction of CHOP. Tunicamycin highlighted genes associated with ER quality control, as well as the canonical",
                fontsize=10,
            )

            # Page 2: floating Figure 1 caption at top + uppercase acronym continuation "UPR pathway components..."
            p2 = doc.new_page(width=595, height=842)
            p2.insert_textbox(
                fitz.Rect(50, 60, 545, 130),
                "Fig. 1 | Orthogonal genome-wide screens identify DELE1 and HRI as key regulators.",
                fontsize=9.5,
            )
            p2.insert_textbox(
                fitz.Rect(50, 160, 545, 260),
                "UPR (unfolded protein response) sensor PERK and transcription factor XBP1.",
                fontsize=10,
            )

            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(Path(tmpdir) / "out"),
                    "extractFigures": False,
                }
            )
            self.assertTrue(res["ok"], res)
            paras = res["paragraphs"]
            joined = "\n".join(p["text"] for p in paras)

            # Heading must come BEFORE the paragraph starting "Whereas treating..."
            self.assertLess(joined.index("Genome-wide perturbation screens"), joined.index("Whereas treating HAP1"))
            # Left-column end + right-column start + page-2 uppercase acronym continuation MUST all be stitched into ONE unbroken paragraph!
            merged_hits = [
                p["text"]
                for p in paras
                if "m-chlorophenyl hydrazone)" in p["text"]
                and "as well as the canonical UPR (unfolded protein response)" in p["text"]
            ]
            self.assertEqual(len(merged_hits), 1, f"Expected 1 fully stitched paragraph, got: {[p['text'] for p in paras]}")

            # Verify automatic layout recognition detected Page 1 as two-column with full-width header band + 2-column body band
            lp = res.get("layoutProfile") or {}
            self.assertEqual(lp.get("twoColumnPages"), 1)
            self.assertEqual(lp.get("singleColumnPages"), 1)
            self.assertIn(lp.get("layoutType"), ("two-column-mixed", "single-column-mixed"))

    def test_layout_recognition_single_vs_two_column_bands(self):
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            # 1) Pure single-column manuscript
            single_pdf = Path(tmpdir) / "single_col.pdf"
            doc1 = fitz.open()
            for i in range(2):
                pg = doc1.new_page(width=595, height=842)
                pg.insert_textbox(
                    fitz.Rect(65, 80, 530, 180),
                    f"Single column heading {i + 1}\nThis is a wide single-column manuscript paragraph spanning the entire page width cleanly.",
                    fontsize=11,
                )
                pg.insert_textbox(
                    fitz.Rect(65, 220, 530, 340),
                    f"Second single-column paragraph on page {i + 1} with complete sentences and experimental details.",
                    fontsize=11,
                )
            doc1.save(str(single_pdf))
            doc1.close()

            res1 = run_bridge({"action": "parse-pdf", "pdfPath": str(single_pdf), "outputDir": str(Path(tmpdir) / "o1"), "extractFigures": False})
            self.assertTrue(res1["ok"], res1)
            self.assertEqual(res1["layoutProfile"]["layoutType"], "single-column")
            self.assertEqual(res1["layoutProfile"]["twoColumnPages"], 0)
            self.assertTrue(all(p["column"] == "full" for p in res1["paragraphs"]))

            # 2) Pure two-column paper with full-width title band + two-column body band + full-width bottom band
            two_pdf = Path(tmpdir) / "two_col_bands.pdf"
            doc2 = fitz.open()
            pg = doc2.new_page(width=595, height=842)
            pg.insert_textbox(fitz.Rect(50, 50, 545, 110), "A Two-Column Banded Journal Paper Title", fontsize=16)
            pg.insert_textbox(fitz.Rect(50, 140, 280, 320), "Left column upper paragraph describing the experimental setup in full detail.", fontsize=10)
            pg.insert_textbox(fitz.Rect(315, 140, 545, 320), "Right column upper paragraph reporting quantitative measurements in detail.", fontsize=10)
            pg.insert_textbox(fitz.Rect(50, 380, 545, 460), "Full-width summary callout spanning across both columns in the middle of the page.", fontsize=10)
            pg.insert_textbox(fitz.Rect(50, 500, 280, 660), "Left column lower paragraph after the full-width middle band.", fontsize=10)
            pg.insert_textbox(fitz.Rect(315, 500, 545, 660), "Right column lower paragraph concluding the two-column page.", fontsize=10)
            doc2.save(str(two_pdf))
            doc2.close()

            res2 = run_bridge({"action": "parse-pdf", "pdfPath": str(two_pdf), "outputDir": str(Path(tmpdir) / "o2"), "extractFigures": False})
            self.assertTrue(res2["ok"], res2)
            self.assertEqual(res2["layoutProfile"]["layoutType"], "two-column")
            self.assertEqual(res2["layoutProfile"]["twoColumnPages"], 1)
            cols = {p["text"][:20]: (p["column"], p["bandIndex"]) for p in res2["paragraphs"]}
            title_band = next(p["bandIndex"] for p in res2["paragraphs"] if "Two-Column Banded" in p["text"])
            left_upper = next(p for p in res2["paragraphs"] if "Left column upper" in p["text"])
            right_upper = next(p for p in res2["paragraphs"] if "Right column upper" in p["text"])
            mid_full = next(p for p in res2["paragraphs"] if "Full-width summary" in p["text"])
            left_lower = next(p for p in res2["paragraphs"] if "Left column lower" in p["text"])
            right_lower = next(p for p in res2["paragraphs"] if "Right column lower" in p["text"])

            self.assertEqual(left_upper["column"], "left")
            self.assertEqual(right_upper["column"], "right")
            self.assertEqual(left_upper["bandIndex"], right_upper["bandIndex"])
            self.assertGreater(left_upper["bandIndex"], title_band)
            self.assertEqual(mid_full["column"], "full")
            self.assertGreater(mid_full["bandIndex"], left_upper["bandIndex"])
            self.assertEqual(left_lower["column"], "left")
            self.assertEqual(right_lower["column"], "right")
            self.assertEqual(left_lower["bandIndex"], right_lower["bandIndex"])
            self.assertGreater(left_lower["bandIndex"], mid_full["bandIndex"])

    def test_magazine_issue_trims_previous_and_next_adjacent_articles_but_keeps_same_paper_methods(self):
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            # Case A: Magazine PDF where Page 1 top/left has previous article's ending + refs,
            # our article sits in the middle, and Page 2 right column after our References has the NEXT article!
            mag_pdf = Path(tmpdir) / "magazine_issue.pdf"
            doc = fitz.open()

            p1 = doc.new_page(width=595, height=842)
            # Previous article tail in left column of Page 1 (must be trimmed!)
            p1.insert_textbox(
                fitz.Rect(50, 60, 280, 220),
                "Therefore, volcanic basalt eruptions during the Permian extinction altered ocean alkalinity substantially across shallow basins.",
                fontsize=10,
            )
            p1.insert_textbox(fitz.Rect(50, 235, 280, 260), "References", fontsize=11)
            p1.insert_textbox(
                fitz.Rect(50, 265, 280, 340),
                "29. Smith, J. A. et al. Permian volcanism and carbonate chemistry. Geology 48, 210 (2020).",
                fontsize=9,
            )
            # Our target article starts in the right column of Page 1!
            p1.insert_textbox(fitz.Rect(315, 60, 545, 82), "REPORTS", fontsize=10)
            p1.insert_textbox(
                fitz.Rect(315, 90, 545, 165),
                "Synaptic Plasticity Driven by Astrocytic Lactate Shuttling",
                fontsize=15.5,
            )
            p1.insert_textbox(
                fitz.Rect(315, 180, 545, 340),
                "Astrocytes supply metabolic substrates to active hippocampal synapses during long-term memory formation.",
                fontsize=10,
            )

            p2 = doc.new_page(width=595, height=842)
            # Left column of Page 2: end of our article + our References and Notes
            p2.insert_textbox(
                fitz.Rect(50, 60, 280, 210),
                "Blocking monocarboxylate transporter MCT2 abolished synaptic potentiation in vivo without altering basal firing.",
                fontsize=10,
            )
            p2.insert_textbox(fitz.Rect(50, 230, 280, 255), "References and Notes", fontsize=11)
            p2.insert_textbox(
                fitz.Rect(50, 260, 280, 340),
                "1. Suzuki, A. et al. Astrocyte-neuron lactate transport is required for long-term memory. Cell 144, 810 (2011).",
                fontsize=9,
            )
            # Right column of Page 2: NEXT magazine article starts (even mentions Extended Data — must NOT leak!)
            p2.insert_textbox(fitz.Rect(315, 60, 545, 82), "LETTERS", fontsize=10)
            p2.insert_textbox(
                fitz.Rect(315, 90, 545, 165),
                "Quantum Coherence in Marine Photosynthetic Antenna Complexes",
                fontsize=15.5,
            )
            p2.insert_textbox(
                fitz.Rect(315, 180, 545, 320),
                "Ultrafast two-dimensional spectroscopy reveals vibronic coupling in cryptophyte algae.",
                fontsize=10,
            )
            p2.insert_textbox(
                fitz.Rect(315, 330, 545, 410),
                "Extended Data Fig. 1. Next article spectroscopy spectra that must never leak.",
                fontsize=9.5,
            )
            doc.save(str(mag_pdf))
            doc.close()

            # Test WITH Zotero expectedTitle
            res_with_title = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(mag_pdf),
                    "outputDir": str(Path(tmpdir) / "out_a"),
                    "expectedTitle": "Synaptic Plasticity Driven by Astrocytic Lactate Shuttling",
                    "extractFigures": False,
                    "skipReferences": True,
                }
            )
            self.assertTrue(res_with_title["ok"], res_with_title)
            joined_a = "\n".join(p["text"] for p in res_with_title["paragraphs"])
            self.assertIn("Synaptic Plasticity Driven by Astrocytic Lactate Shuttling", joined_a)
            self.assertIn("Astrocytes supply metabolic substrates", joined_a)
            self.assertIn("Blocking monocarboxylate transporter MCT2", joined_a)
            self.assertNotIn("Permian extinction", joined_a)
            self.assertNotIn("Permian volcanism", joined_a)
            self.assertNotIn("Quantum Coherence", joined_a)
            self.assertNotIn("cryptophyte algae", joined_a)
            self.assertNotIn("Next article spectroscopy", joined_a)
            ab_a = res_with_title["articleBoundary"]
            self.assertGreater(ab_a["trimmedBeforeTitleCount"], 0)
            self.assertTrue(ab_a["trimmedAfterArticle"])

            # Test WITHOUT expectedTitle (structural fallback) AND skipReferences=False (still cuts off next article!)
            res_no_title = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(mag_pdf),
                    "outputDir": str(Path(tmpdir) / "out_b"),
                    "extractFigures": False,
                    "skipReferences": False,
                }
            )
            self.assertTrue(res_no_title["ok"], res_no_title)
            joined_b = "\n".join(p["text"] for p in res_no_title["paragraphs"])
            self.assertIn("Synaptic Plasticity Driven by Astrocytic Lactate Shuttling", joined_b)
            self.assertNotIn("Permian extinction", joined_b)
            self.assertNotIn("Quantum Coherence", joined_b)
            self.assertNotIn("cryptophyte algae", joined_b)

            # Case B: Normal Nature paper with Methods & Extended Data AFTER References (must NOT be falsely cut off!)
            nat_pdf = Path(tmpdir) / "nature_post_ref_methods.pdf"
            doc_n = fitz.open()
            np1 = doc_n.new_page(width=595, height=842)
            np1.insert_textbox(fitz.Rect(60, 50, 530, 100), "Mitochondrial Stress Signaling Pathway", fontsize=16)
            np1.insert_textbox(fitz.Rect(60, 120, 530, 210), "We discovered that OMA1 cleaves DELE1 to activate HRI kinase during stress.", fontsize=10.5)
            np1.insert_textbox(fitz.Rect(60, 230, 530, 320), "Genetic knockout of DELE1 completely rescued stress sensitivity in cells.", fontsize=10.5)
            np1.insert_textbox(fitz.Rect(60, 340, 530, 370), "References", fontsize=12)
            np1.insert_textbox(fitz.Rect(60, 380, 530, 440), "1. Harding, H. P. et al. Integrated stress response regulation. Mol Cell 2003.", fontsize=9)
            np1.insert_textbox(fitz.Rect(60, 470, 530, 500), "Methods", fontsize=14)
            np1.insert_textbox(fitz.Rect(60, 510, 530, 590), "Cell culture and CRISPR screens were performed in HAP1 haploid cells as described.", fontsize=10)
            np1.insert_textbox(fitz.Rect(60, 610, 530, 690), "Extended Data Fig. 1 | Validation of DELE1 knockout clones by immunoblotting.", fontsize=9.5)
            doc_n.save(str(nat_pdf))
            doc_n.close()

            res_nat = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(nat_pdf),
                    "outputDir": str(Path(tmpdir) / "out_n"),
                    "expectedTitle": "Mitochondrial Stress Signaling Pathway",
                    "extractFigures": False,
                    "skipReferences": True,
                }
            )
            self.assertTrue(res_nat["ok"], res_nat)
            joined_n = "\n".join(p["text"] for p in res_nat["paragraphs"])
            self.assertIn("OMA1 cleaves DELE1", joined_n)
            self.assertNotIn("Harding, H. P.", joined_n)
            self.assertIn("Cell culture and CRISPR screens", joined_n)
            self.assertIn("Validation of DELE1 knockout clones", joined_n)
            self.assertFalse(res_nat["articleBoundary"]["trimmedAfterArticle"])

    def test_three_column_science_layout_and_four_l_wrapped_cutout_figures(self):
        """Verify 3-column layout recognition, horizontal-gap top-half previous article trimming,
        and accurate extraction of all 4 figures including side-by-side / L-wrapped / cutout captions."""
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "science_3col_4figs.pdf"
            doc = fitz.open()

            # Page 1: Top half = previous article in 3 columns; horizontal gap; Bottom half = our 3-col paper
            p1 = doc.new_page(width=594, height=756)
            p1.insert_textbox(fitz.Rect(36, 40, 202, 360), "Previous article left column prose about volcanic rocks.", fontsize=9)
            p1.insert_textbox(fitz.Rect(214, 40, 380, 360), "References and Notes 1. Old Author, Geology 2010.", fontsize=8)
            p1.insert_textbox(fitz.Rect(392, 40, 558, 360), "Acknowledgments: Previous group funding statement.", fontsize=8)

            # Bottom half: our article (col-1-2 title + col-1/col-2/col-3 prose)
            p1.insert_textbox(fitz.Rect(36, 446, 380, 515), "Mitochondrial Import Efficiency Regulates UPRmt", fontsize=19)
            p1.insert_textbox(fitz.Rect(36, 540, 202, 700), "Column one prose introducing mitochondrial import.", fontsize=9)
            p1.insert_textbox(fitz.Rect(214, 540, 380, 700), "Column two prose explaining cytosolic accumulation.", fontsize=9)
            p1.insert_textbox(fitz.Rect(392, 446, 558, 700), "Column three prose describing nuclear trafficking.", fontsize=9)

            # Page 2: Two side-by-side / L-wrapped figures (Fig. 1 top, Fig. 2 bottom)
            p2 = doc.new_page(width=594, height=756)
            sh1 = p2.new_shape()
            sh1.draw_rect(fitz.Rect(160, 40, 555, 340))
            for k in range(5):
                sh1.draw_line((180 + k * 60, 300), (180 + k * 60, 100))
            sh1.finish(color=(0.1, 0.2, 0.7), width=2)
            sh1.commit()
            p2.insert_textbox(fitz.Rect(36, 40, 148, 360), "Fig. 1. In the absence of stress, ATFS-1 is imported into mitochondria.", fontsize=9)

            sh2 = p2.new_shape()
            sh2.draw_rect(fitz.Rect(230, 410, 555, 710))
            for k in range(5):
                sh2.draw_line((250 + k * 55, 680), (250 + k * 55, 450))
            sh2.finish(color=(0.2, 0.6, 0.2), width=2)
            sh2.commit()
            p2.insert_textbox(fitz.Rect(36, 410, 215, 640), "Fig. 2. During mitochondrial stress, unprocessed ATFS-1 accumulates in nuclei.", fontsize=9)

            # Page 3: 3-column prose + Fig. 3 (col-1-2 graphic with cutout 2-block caption!)
            p3 = doc.new_page(width=594, height=756)
            p3.insert_textbox(fitz.Rect(36, 75, 202, 310), "We hypothesized that ATFS-1 was degraded by the mitochondrial matrix Lon protease during normal growth.", fontsize=9)
            p3.insert_textbox(fitz.Rect(214, 75, 380, 310), "Mitochondrial toxins such as paraquat activated the UPRmt and impaired import efficiency across the membrane.", fontsize=9)
            p3.insert_textbox(fitz.Rect(392, 75, 558, 700), "We next considered how HAF-1 attenuated mitochondrial protein import during stress conditions in wild-type worms.", fontsize=9)
            sh3 = p3.new_shape()
            sh3.draw_rect(fitz.Rect(36, 340, 380, 650))
            for k in range(5):
                sh3.draw_line((60 + k * 60, 620), (60 + k * 60, 380))
            sh3.finish(color=(0.7, 0.2, 0.2), width=2)
            sh3.commit()
            p3.insert_textbox(fitz.Rect(36, 585, 195, 610), "Fig. 3. HAF-1 modulates UPRmt", fontsize=9)
            p3.insert_textbox(fitz.Rect(36, 612, 380, 710), "signaling by slowing mitochondrial import of ATFS-1 in vivo.", fontsize=9)

            # Page 4: 3-column prose + Fig. 4 + inline References and Notes in col 3
            p4 = doc.new_page(width=594, height=756)
            p4.insert_textbox(fitz.Rect(36, 75, 202, 280), "Preventing ATFS-1 import into mitochondria was sufficient to trigger nuclear accumulation and gene induction.", fontsize=9)
            p4.insert_textbox(fitz.Rect(214, 75, 380, 280), "Included in the ATFS-1 transcriptional program were many genes with roles in protecting mitochondrial function.", fontsize=9)
            p4.insert_textbox(fitz.Rect(392, 75, 558, 300), "The presence of a NLS and a MTS in a single transcriptional activator allows cells to monitor import efficiency.", fontsize=9)
            p4.insert_textbox(fitz.Rect(392, 325, 558, 520), "References and Notes 1. A. Chacinska et al., Cell 138, 628 (2009).", fontsize=8)
            p4.insert_textbox(fitz.Rect(392, 535, 558, 620), "Acknowledgments: Supported by research grants.", fontsize=8)
            sh4 = p4.new_shape()
            sh4.draw_rect(fitz.Rect(36, 315, 380, 635))
            for k in range(5):
                sh4.draw_line((60 + k * 60, 600), (60 + k * 60, 350))
            sh4.finish(color=(0.5, 0.2, 0.7), width=2)
            sh4.commit()
            p4.insert_textbox(fitz.Rect(36, 648, 380, 715), "Fig. 4. ATFS-1 mediates a broad and protective transcriptional program.", fontsize=9)

            # Page 5: Science reprint cover/back boilerplate (must be skipped!)
            p5 = doc.new_page(width=594, height=756)
            p5.insert_textbox(fitz.Rect(65, 120, 520, 200), "View the article online https://www.science.org/doi/10.1126/science.1223560", fontsize=9)
            p5.insert_textbox(fitz.Rect(65, 650, 520, 700), "Science (ISSN 1095-9203) is published by the American Association for the Advancement of Science.", fontsize=8)

            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(Path(tmpdir) / "out_s"),
                    "expectedTitle": "Mitochondrial Import Efficiency Regulates UPRmt",
                    "extractFigures": True,
                    "skipReferences": True,
                    "skipBackmatter": True,
                }
            )
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["layoutProfile"]["threeColumnPages"], 3)
            self.assertIn("三栏", res["layoutProfile"]["layoutLabel"])
            fig_labels = [f["label"] for f in res["figures"]]
            self.assertEqual(fig_labels, ["Fig. 1", "Fig. 2", "Fig. 3", "Fig. 4"])
            joined = "\n".join(p["text"] for p in res["paragraphs"])
            self.assertNotIn("volcanic rocks", joined)
            self.assertNotIn("Previous group funding", joined)
            self.assertNotIn("Chacinska", joined)
            self.assertNotIn("American Association", joined)
            # Verify Fig. 3's split 2-block caption was stitched intact
            self.assertIn("HAF-1 modulates UPRmt signaling by slowing mitochondrial import", joined)

    def test_figure_crop_captures_outer_panel_labels_and_masks_cutout_caption(self):
        """Verify 3-stage cropper expands for outer panel/axis labels, avoids margin watermark bleed,
        and cleanly white-masks cutout caption lines inside L-shaped figure boxes."""
        import pymupdf as fitz
        from PIL import Image

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "crop_integrity.pdf"
            doc = fitz.open()
            pg = doc.new_page(width=594, height=756)

            # Vector plot graphic at [110, 120, 550, 420]
            sh = pg.new_shape()
            sh.draw_rect(fitz.Rect(110, 120, 550, 420))
            for k in range(5):
                sh.draw_line((140 + k * 80, 390), (140 + k * 80, 160))
            sh.finish(color=(0.1, 0.2, 0.7), width=2)
            sh.commit()

            # Outer panel letter "A" (16pt left of graphic) and x-axis label (12pt below top-left) — MUST be included!
            pg.insert_text((92, 132), "A", fontsize=12)
            pg.insert_text((82, 260), "RFU", fontsize=9)

            # Right-margin vertical watermark 6pt right of graphic — MUST NOT bleed into crop!
            pg.insert_text((560, 380), "Downloaded from https://www.science.org on Dec 13", fontsize=9, rotate=90)

            # Cutout caption inside bottom-left of graphic bbox [110..240, 360..415] — MUST be masked to white!
            pg.insert_textbox(
                fitz.Rect(112, 360, 235, 415),
                "Fig. 1. Cutout caption inside bottom-left of graphic.",
                fontsize=9,
            )
            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(Path(tmpdir) / "out_crop"),
                    "extractFigures": True,
                }
            )
            self.assertTrue(res["ok"], res)
            self.assertEqual(len(res["figures"]), 1)
            fig = res["figures"][0]
            img_path = Path(fig["imagePath"])
            self.assertTrue(img_path.is_file())

            # Width must be wider than raw 440pt*150/72=916px because outer "A"/"RFU" at x=82 were captured!
            with Image.open(img_path) as im:
                w, h = im.size
                self.assertGreater(w, 930, f"Expected outer label expansion (w > 930), got {w}x{h}")
                # Check the cutout caption area inside bottom-left is clean white (mean RGB > 250)
                # Raw graphic x0 expanded to ~79; caption text starts around x=112..220, y=365..395
                scale = w / (553.5 - 78.5)
                cx = int((145 - 78.5) * scale)
                cy = int((372 - 116.5) * scale)
                patch = im.crop((max(0, cx - 10), max(0, cy - 6), min(w, cx + 10), min(h, cy + 6)))
                pixels = list(patch.getdata())
                avg_luma = sum((r + g + b) / 3.0 for r, g, b in pixels) / max(len(pixels), 1)
                self.assertGreater(avg_luma, 248.0, f"Cutout caption area was not cleanly masked white (avg_luma={avg_luma:.1f})")

    def test_tight_margin_top_column_prose_preserved_and_page_images_rendered(self):
        """Reproduce exact Science p.4 bug: col-2 top continuation at y=39..69 containing ATFS-1 & Fig. 3
        must NEVER be falsely deleted as a header, affiliation footnote must be removed, and renderPages must produce WebP page images."""
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "science_tight_margin.pdf"
            doc = fitz.open()
            pg = doc.new_page(width=594, height=756)
            # Col 1 ending mid-word "can-"
            pg.insert_textbox(
                fitz.Rect(36, 40, 202, 260),
                "Mutating the NLS in ATFS-1 lacking the MTS prevented hsp-60pr::gfp expression, indicating that when ATFS-1 can-",
                fontsize=9,
            )
            # Col 2 top 3 lines sitting at y=39..70 (inside top 9.5%!) containing digits "ATFS-1" and "Fig. 3"
            rc = pg.insert_textbox(
                fitz.Rect(214, 39, 380, 88),
                "not be imported into mitochondria, ATFS-1 requires the NLS for UPRmt activation (Fig. 3, C and D).",
                fontsize=8.5,
            )
            self.assertGreaterEqual(rc, 0)
            pg.insert_textbox(
                fitz.Rect(214, 92, 380, 220),
                "To examine the physiological role of ATFS-1 during mitochondrial dysfunction, we raised wild-type worms.",
                fontsize=9,
            )
            # Col 3 normal prose + small-font affiliation footnote near bottom (must be stripped!)
            pg.insert_textbox(
                fitz.Rect(392, 40, 558, 220),
                "The presence of a NLS and a MTS allows the cell to monitor global mitochondrial import efficiency.",
                fontsize=9,
            )
            pg.insert_textbox(
                fitz.Rect(392, 660, 558, 705),
                "1Cell Biology Program, Memorial Sloan-Kettering Cancer Center, New York, NY 10065, USA.",
                fontsize=7.5,
            )
            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "parse-pdf",
                    "pdfPath": str(pdf_path),
                    "outputDir": str(Path(tmpdir) / "out_tm"),
                    "extractFigures": False,
                    "renderPages": True,
                }
            )
            self.assertTrue(res["ok"], res)
            joined = "\n".join(p["text"] for p in res["paragraphs"])
            self.assertIn("when ATFS-1 cannot be imported into mitochondria", joined)
            self.assertIn("requires the NLS for UPRmt activation (Fig. 3, C and D).", joined)
            self.assertNotIn("canTo", joined)
            self.assertNotIn("Sloan-Kettering", joined)
            self.assertEqual(len(res.get("pageImages") or []), 1)
            self.assertTrue(Path(res["pageImages"][0]["path"]).is_file())
            self.assertIn("1", res.get("rawPageTexts") or {})

    def test_prepare_ai_first_pdf_renders_pages_raw_blocks_and_figures_without_filtering(self):
        """Verify v3.0 prepare-ai-first-pdf renders crisp page WebPs, keeps unfiltered rawPageBlocks,
        detects pure layout skeleton, and crops high-res figures with ZERO text filtering."""
        import pymupdf as fitz

        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "ai_first_sample.pdf"
            doc = fitz.open()
            pg = doc.new_page(width=595, height=791)
            rc_hdr = pg.insert_textbox(fitz.Rect(40, 18, 360, 50), "Nature | Vol 579 | 19 March 2020", fontsize=8)
            self.assertGreaterEqual(rc_hdr, 0)
            pg.draw_rect(fitz.Rect(40, 60, 550, 260), color=(0.1, 0.3, 0.7), fill=(0.9, 0.94, 1.0))
            pg.draw_rect(fitz.Rect(80, 120, 140, 240), color=(0.1, 0.2, 0.6), fill=(0.3, 0.5, 0.9))
            pg.draw_rect(fitz.Rect(180, 95, 240, 240), color=(0.7, 0.2, 0.2), fill=(0.9, 0.4, 0.4))
            pg.draw_rect(fitz.Rect(280, 150, 340, 240), color=(0.1, 0.6, 0.3), fill=(0.3, 0.8, 0.5))
            pg.draw_line(fitz.Point(60, 240), fitz.Point(520, 240), color=(0, 0, 0), width=1.5)
            pg.insert_textbox(
                fitz.Rect(40, 270, 550, 315),
                "Fig. 1 | OMA1 cleaves DELE1 under mitochondrial stress.",
                fontsize=8.5,
            )
            pg.insert_textbox(
                fitz.Rect(40, 340, 285, 620),
                "Mitochondrial stress activates OMA1 protease which cleaves DELE1 into a shorter cytosolic form that relays stress to HRI.",
                fontsize=9,
            )
            pg.insert_textbox(
                fitz.Rect(310, 340, 555, 620),
                "Downstream phosphorylation of eIF2a triggers selective translation of ATF4 and induces the integrated stress response.",
                fontsize=9,
            )
            doc.save(str(pdf_path))
            doc.close()

            res = run_bridge(
                {
                    "action": "prepare-ai-first-pdf",
                    "pdfPath": str(pdf_path),
                    "cacheDir": str(Path(tmpdir) / "cache_v3"),
                    "extractFigures": True,
                }
            )
            self.assertTrue(res["ok"], res)
            self.assertEqual(res.get("mode"), "ai-first-pure-vision")
            self.assertEqual(res.get("pageCount"), 1)
            self.assertEqual(len(res.get("pageImages") or []), 1)
            self.assertTrue(Path(res["pageImages"][0]["path"]).is_file())
            self.assertIn("1", res.get("rawPageTexts") or {})
            self.assertIn("1", res.get("rawPageBlocks") or {})
            self.assertEqual(res["layoutProfile"]["pageLayouts"][0]["columnCount"], 2)
            # Raw text is UNFILTERED (even running header stays in rawPageTexts; AI does the visual filtering!)
            self.assertIn("Nature | Vol 579", res["rawPageTexts"]["1"])
            self.assertEqual(len(res.get("figures") or []), 1)
            self.assertTrue(Path(res["figures"][0]["imagePath"]).is_file())

    def test_auto_mode_never_masks_agy_error_with_unconfigured_sdk_key_error(self):
        """When agy CLI is installed and fails transiently without GEMINI_API_KEY configured,
        auto mode must surface agy CLI's real error instead of falling back to unconfigured SDK."""
        from unittest import mock
        import os
        import sys
        import time

        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "chrome" / "content" / "helper"))
        import antigravity_bridge as ab

        with mock.patch.object(ab, "find_agy_binary", return_value="C:/mock/agy.exe"), mock.patch.object(
            ab, "_run_agy_cli_chat", return_value={"ok": False, "error": "RATE_LIMIT_EXCEEDED"}
        ), mock.patch.dict("os.environ", {"GEMINI_API_KEY": ""}, clear=False):
            res = ab.run_antigravity_chat({"antigravityMode": "auto", "prompt": "hi"})
            self.assertFalse(res["ok"])
            self.assertIn("RATE_LIMIT_EXCEEDED", res["error"])
            self.assertNotIn("A Gemini API key is required", res["error"])

    def test_agy_cli_chat_injects_headless_no_mcp_guard_and_retries_if_tool_denied(self):
        """Verify _run_agy_cli_chat injects no-MCP guard and retries with stronger no-tool prompt if MCP permission denied."""
        from unittest import mock
        import os
        import sys
        import time

        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "chrome" / "content" / "helper"))
        import antigravity_bridge as ab

        captured_inputs = []

        def fake_run(cmd, input=None, **kwargs):
            captured_inputs.append(input)
            m = mock.MagicMock()
            if len(captured_inputs) == 1:
                m.returncode = 0
                m.stdout = ""
                m.stderr = 'jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied.'
            else:
                m.returncode = 0
                m.stdout = json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "纯文本直接回答成功"}})
                m.stderr = ""
            return m

        with mock.patch.object(ab.subprocess, "run", side_effect=fake_run):
            res = ab._run_agy_cli_chat({"model": "gemini-4-neon-medium", "prompt": "解释这篇文章"}, "C:/mock/agy.exe")
            self.assertTrue(res["ok"])
            self.assertEqual(res["text"], "纯文本直接回答成功")
            self.assertEqual(len(captured_inputs), 2)
            self.assertIn("严禁调用任何 MCP 工具", captured_inputs[0])
            self.assertIn("强制纠正：严禁调用任何外部工具/MCP", captured_inputs[1])

    def test_auto_mode_reports_interrupted_agy_self_update_cleanly(self):
        """When agy.exe is missing mid-self-update (.new left behind) and no API key is configured,
        auto mode should report the exact self-update interruption instead of SDK API key error."""
        from unittest import mock
        import os
        import sys
        import time

        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "chrome" / "content" / "helper"))
        import antigravity_bridge as ab

        with tempfile.TemporaryDirectory() as tmpdir:
            bin_dir = Path(tmpdir) / "agy" / "bin"
            bin_dir.mkdir(parents=True)
            (bin_dir / ".new").write_bytes(b"MZ")
            with mock.patch.object(ab, "find_agy_binary", return_value=None), mock.patch.dict(
                "os.environ", {"LOCALAPPDATA": tmpdir, "GEMINI_API_KEY": ""}, clear=False
            ):
                res = ab.run_antigravity_chat({"antigravityMode": "auto", "prompt": "hi"})
                self.assertFalse(res["ok"])
                self.assertIn("自动更新中途中断", res["error"])
                self.assertNotIn("A Gemini API key is required", res["error"])

    def test_recover_interrupted_agy_update_restores_verified_new_and_rejects_unverified(self):
        """Verify _try_recover_interrupted_agy_update automatically restores verified .new -> agy.exe,
        refuses unverified files, and falls back to verified .old backup when .new is missing."""
        from unittest import mock
        import os
        import sys
        import time

        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "chrome" / "content" / "helper"))
        import antigravity_bridge as ab

        # Case 1: verified .new is automatically restored to agy.exe
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_dir = Path(tmpdir) / "agy" / "bin"
            bin_dir.mkdir(parents=True)
            staged = bin_dir / ".new"
            staged.write_bytes(b"MZ_VERIFIED_NEW")
            os.utime(staged, (time.time() - 30, time.time() - 30))
            with mock.patch.object(ab, "_is_valid_google_signed_pe", return_value=True):
                recovered = ab._try_recover_interrupted_agy_update(Path(tmpdir))
                self.assertEqual(Path(recovered), bin_dir / "agy.exe")
                self.assertTrue((bin_dir / "agy.exe").is_file())
                self.assertFalse(staged.exists())

        # Case 2: unverified/unsigned .new is NEVER restored
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_dir = Path(tmpdir) / "agy" / "bin"
            bin_dir.mkdir(parents=True)
            staged = bin_dir / ".new"
            staged.write_bytes(b"BAD")
            os.utime(staged, (time.time() - 30, time.time() - 30))
            with mock.patch.object(ab, "_is_valid_google_signed_pe", return_value=False):
                recovered = ab._try_recover_interrupted_agy_update(Path(tmpdir))
                self.assertIsNone(recovered)
                self.assertFalse((bin_dir / "agy.exe").exists())

        # Case 3: falls back to verified agy.EXE.*.old when .new is absent
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_dir = Path(tmpdir) / "agy" / "bin"
            bin_dir.mkdir(parents=True)
            old_bin = bin_dir / "agy.EXE.12345.old"
            old_bin.write_bytes(b"MZ_OLD_BACKUP")
            with mock.patch.object(ab, "_is_valid_google_signed_pe", return_value=True):
                recovered = ab._try_recover_interrupted_agy_update(Path(tmpdir))
                self.assertEqual(Path(recovered), bin_dir / "agy.exe")
                self.assertTrue((bin_dir / "agy.exe").is_file())

    def test_caption_detector_rejects_body_subpanel_column_wrap_like_fig_8g(self):
        import antigravity_bridge as ab

        # Exact RFdiffusion Page 9 right-column wrap false positive: "Extended Data\nFig. 8g); an increase..."
        is_cap, lab = ab._is_figure_caption_block(
            "Fig. 8g); an increase of roughly two orders of magnitude over our previous Rosetta-based method.",
            is_bold=False,
        )
        self.assertFalse(is_cap)
        self.assertIsNone(lab)

        # Also reject inline range / parenthetical continuations
        self.assertEqual(ab._is_figure_caption_block("Fig. 2–4 show comparable affinities across all targets.", False), (False, None))
        self.assertEqual(ab._is_figure_caption_block("Fig. 3), whereas the control remained flat across concentrations.", False), (False, None))

        # Real captions MUST still match cleanly
        self.assertEqual(ab._is_figure_caption_block("Fig. 5 | Symmetric motif scaffolding with RFdiffusion.", True), (True, "Fig. 5"))
        self.assertEqual(ab._is_figure_caption_block("Extended Data Fig. 8 | See next page for caption.", True), (True, "Extended Data Fig. 8"))
        self.assertEqual(ab._is_figure_caption_block("Fig. S2. Additional validation of binding affinity.", False), (True, "Fig. S2"))


if __name__ == "__main__":
    unittest.main()
