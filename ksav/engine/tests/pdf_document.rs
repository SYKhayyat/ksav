//! What the PDF says about itself, as opposed to what is drawn on its pages.
//!
//! # The finding this file starts from, and it was wrong
//!
//! `NOTES-PLAN.md`'s document-level section says:
//!
//! > **The PDF right-to-left flag.** Ksav does not set it — nothing in `src/`
//! > sets viewer direction, so readers do not open two-page spreads the correct
//! > way. It is the difference between a PDF containing Hebrew and a sefer.
//! > **[U]** whether Typst's export exposes it or it needs post-processing.
//!
//! The premise is right — nothing in `src/` sets it — and the conclusion does
//! not follow. Typst 0.15 writes `/ViewerPreferences << /Direction /R2L >>`
//! itself, derived from **the document's language**, and Ksav's page setup has
//! set `lang: "he"` since it was written. So the flag has been correct the whole
//! time, for a reason nobody here chose, and the item was a hypothesis rather
//! than a finding.
//!
//! Which is exactly why this file exists rather than a line in a plan: the flag
//! is one byte in a PDF that nothing in this repository has ever looked at, so
//! the day Typst changes how it derives that, or a writer sets `שפה` to
//! something else, the sefer opens its spreads the wrong way round and every
//! test stays green. Now one does not.

use ksav_engine::{compile, DocConfig, Wants};

/// The exported PDF, for a document with nothing special in it.
fn pdf(cfg: &DocConfig) -> Vec<u8> {
    compile_pdf("שלום עולם\n", cfg)
}

fn compile_pdf(body: &str, cfg: &DocConfig) -> Vec<u8> {
    let out = compile(body, cfg);
    assert!(out.ok, "the document laid out: {:?}", out.diagnostics);
    out.pdf.expect("a PDF was asked for and produced")
}

/// Is this needle in the file? PDF is mostly binary, so the search is over
/// bytes rather than over a string that may not be valid UTF-8.
fn has(bytes: &[u8], needle: &str) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle.as_bytes())
}

/// A Hebrew sefer opens its two-page spreads the way a Hebrew reader turns
/// pages.
#[test]
fn a_hebrew_document_is_marked_right_to_left_for_the_reader() {
    let bytes = pdf(&DocConfig::default());
    assert!(
        has(&bytes, "/Direction /R2L") || has(&bytes, "/Direction/R2L"),
        "the exported PDF does not tell the reader it is right-to-left, so a \
         two-page spread opens back to front"
    );
}

/// …and an English one is not, which is the half that proves the first is not a
/// constant.
#[test]
fn an_english_document_is_marked_left_to_right() {
    let cfg = DocConfig {
        dir: "ltr".into(),
        lang: "en".into(),
        ..Default::default()
    };
    let bytes = compile_pdf("hello world\n", &cfg);
    assert!(
        has(&bytes, "/Direction /L2R") || has(&bytes, "/Direction/L2R"),
        "an English document was exported as right-to-left"
    );
    assert!(
        !has(&bytes, "/R2L"),
        "an English document carries the right-to-left flag as well"
    );
}

/// A guard on the guard: the flag is not simply always present.
#[test]
fn the_wants_flag_still_governs_whether_a_pdf_is_made_at_all() {
    let out = ksav_engine::compile_parts(
        "שלום\n",
        &DocConfig::default(),
        &Default::default(),
        Wants {
            pdf: false,
            ..Default::default()
        },
        &Default::default(),
    );
    assert!(out.pdf.is_none(), "a PDF was made when none was asked for");
}

/// The continuous mode: one page, as tall as the sefer is.
///
/// `NOTES-PLAN`'s document-level section calls it free, and it is. **Overflow is
/// impossible by definition** when the page grows — a note that will not fit is
/// a sentence about a page bottom, and this has none — so the whole of thing
/// four turns itself off rather than being switched off: `_pg_text_bottom`
/// answers `none`, and both spill walks already read that as *no bottom*.
///
/// The document that proves it is `dense.ksav`, which is the one that reached
/// y=827.27 on an 841.89pt sheet before any of this and needs two pages with
/// spill. Continuous, it needs one.
#[test]
fn a_continuous_document_is_one_page_and_cannot_overflow() {
    let body = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/notes-corpus/dense.ksav"),
    )
    .expect("the corpus document is there");

    let paged = ksav_engine::probe::layout(&body, &DocConfig::default()).expect("it lays out");
    let flowing = ksav_engine::probe::layout(
        &body,
        &DocConfig {
            continuous: true,
            ..Default::default()
        },
    )
    .expect("it lays out continuously");

    let pages = |d: &_| ksav_engine::probe::page_sizes(d).len();
    assert!(
        pages(&paged) > 1,
        "the paged document fitted on one page, so this proves nothing"
    );
    assert_eq!(
        pages(&flowing),
        1,
        "a continuous document broke into pages, which is the one thing it does not do"
    );
    // …and it is *taller* than a sheet, which is what "the page grows" means.
    let (w, h) = ksav_engine::probe::page_sizes(&flowing)[0];
    assert!(
        h > 841.9,
        "the continuous page is {h:.2}pt tall — no taller than A4, so the height \
         is not growing"
    );
    // The width still comes from the paper: a continuous sefer is a column of a
    // stated width, not an infinite plane.
    assert!(
        (w - 595.28).abs() < 0.1,
        "the continuous page is {w:.2}pt wide, and A4 is 595.28"
    );
}

/// #425: a pointed cluster split across two text objects copies twice, because
/// both glyphs get the whole cluster in `/ToUnicode`. The exported PDF's text
/// layer must map the cluster once, and the page content must not change.
#[test]
fn a_pointed_cluster_maps_once_in_the_pdf_text_layer() {
    let body = "אֱלֹהִים\n\n#הדגשה[בְּרֵאשִׁית]\n";
    let bytes = compile_pdf(body, &DocConfig::default());
    assert_eq!(
        ksav_engine::pdftext::duplicate_cluster_glyphs(&bytes),
        0,
        "a pointed cluster is mapped by more than one glyph, so copying or \
         searching it repeats the letters"
    );
    // The PDF is still a PDF with its pages: the pass only rewrote CMaps.
    let pages = ksav_engine::pdfsvg::pages_svg(&bytes).expect("the corrected PDF reads back");
    assert_eq!(pages.len(), 1, "the corrected document has one page");
}

/// The correction touches only the `/ToUnicode` stream: every other object,
/// including the page's content stream, comes through byte for byte.
#[test]
fn the_text_layer_pass_leaves_the_drawing_alone() {
    let mut pdf = Vec::from(&b"%PDF-1.7\n"[..]);
    let cmap = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n2 beginbfchar\n<0001> <05DC05B9>\n<0002> <05DC05B9>\nendbfchar\nendcmap\nend\nend\n%%EOF\n";
    let objects: Vec<String> = vec![
        "<</Type/Catalog/Pages 5 0 R>>".into(),
        "<</Type/Font/Subtype/CIDFontType0/DW 0/W[1 1 500]>>".into(),
        format!(
            "<</Length {}/Type/CMap>>\nstream\n{}endstream",
            cmap.len(),
            cmap
        ),
        "<</Type/Font/Subtype/Type0/ToUnicode 3 0 R/DescendantFonts[2 0 R]>>".into(),
        "<</Length 21>>\nstream\nCONTENT_PAGE_DO_BYTES\nendstream".into(),
    ];
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, body).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f\r\n");
    for off in &offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n\r\n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    assert_eq!(ksav_engine::pdftext::duplicate_cluster_glyphs(&pdf), 1);

    let fixed = ksav_engine::pdftext::dedupe_mark_glyphs(&pdf);
    assert!(
        has(&fixed, "CONTENT_PAGE_DO_BYTES"),
        "the content stream changed"
    );
    assert_eq!(ksav_engine::pdftext::duplicate_cluster_glyphs(&fixed), 0);
    // The mark glyph's mapping is gone; its base's mapping is still there.
    assert!(
        has(&fixed, "<0001> <05DC05B9>"),
        "the base glyph lost its cluster"
    );
    assert!(
        !has(&fixed, "<0002> <05DC05B9>"),
        "the mark glyph still repeats the cluster"
    );
}

/// #425, the bold half: a pointed cluster whose mark GPOS moves off the
/// baseline is split into several text objects, and Typst gives each object an
/// `/ActualText` with the whole cluster. Both the CMap and the ActualText must
/// carry the cluster once, or copying and searching read every bold pointed
/// word two or three times (the kesubah's `בן`, `בת`, `והכל`).
#[test]
fn a_split_pointed_cluster_is_carried_once_in_the_text_layer() {
    let body = include_str!("../templates/kesubah.ksav");
    let bytes = compile_pdf(body, &DocConfig::default());
    assert_eq!(
        ksav_engine::pdftext::duplicate_cluster_glyphs(&bytes),
        0,
        "a pointed cluster is mapped by more than one glyph in the CMap"
    );
    assert_eq!(
        ksav_engine::pdftext::duplicate_actual_text_spans(&bytes),
        0,
        "a mark-only text object repeats the whole cluster in /ActualText"
    );
}

/// A pointed cluster with cantillation can split a single base letter or mark
/// into a zero-width text object of its own, whose `/ActualText` is just that
/// one character while the full cluster is carried beside it. That one
/// character is a duplicate too, and extracting the page showed the letter
/// twice (`בְּרֵאשִׁ֖ית` has a repeated shin). Empty it as well.
#[test]
fn a_single_character_mark_object_in_a_taamim_cluster_does_not_repeat() {
    let body = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים\n";
    let bytes = compile_pdf(body, &DocConfig::default());
    assert_eq!(
        ksav_engine::pdftext::duplicate_actual_text_spans(&bytes),
        0,
        "a cantillated cluster repeats a letter or mark in /ActualText"
    );
}

/// The ActualText half of the pass, on a PDF built by hand: the mark-only
/// span's ActualText is emptied, the base glyph's span keeps it, and both
/// glyphs are still drawn.
#[test]
fn a_mark_only_actual_text_span_is_emptied_and_the_drawing_is_kept() {
    let cmap = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfchar\n<0004> <05D105B605BC>\nendbfchar\nendcmap\nend\nend\n%%EOF\n";
    let content = "/Span<</ActualText<FEFF05D105B605BC>>>BDC /f0 12 Tf (\\000\\003) Tj EMC /Span<</ActualText<FEFF05D105B605BC>>>BDC /f0 12 Tf (\\000\\004) Tj EMC\n";
    let objects: Vec<String> = vec![
        "<</Type/Catalog/Pages 2 0 R>>".into(),
        "<</Type/Pages/Count 1/Kids[6 0 R]>>".into(),
        // glyph 3 is a zero-width mark; glyph 4 is its base letter.
        "<</Type/Font/Subtype/CIDFontType0/DW 0/W[3 3 0 4 4 500]>>".into(),
        format!(
            "<</Length {}/Type/CMap>>\nstream\n{}endstream",
            cmap.len(),
            cmap
        ),
        "<</Type/Font/Subtype/Type0/ToUnicode 4 0 R/DescendantFonts[3 0 R]>>".into(),
        "<</Type/Page/Resources<</Font<</f0 5 0 R>>>>/Contents 7 0 R>>".into(),
        format!(
            "<</Length {}>>\nstream\n{}endstream",
            content.len(),
            content
        ),
    ];
    let mut pdf = Vec::from(&b"%PDF-1.7\n"[..]);
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, body).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 8\n0000000000 65535 f\r\n");
    for off in &offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n\r\n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<</Size 8/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    assert_eq!(ksav_engine::pdftext::duplicate_actual_text_spans(&pdf), 1);

    let fixed = ksav_engine::pdftext::dedupe_mark_glyphs(&pdf);
    assert_eq!(ksav_engine::pdftext::duplicate_actual_text_spans(&fixed), 0);
    // The mark's span is emptied; the base glyph's span still names the
    // cluster, and both glyphs are still drawn.
    assert!(
        has(&fixed, "<FEFF>>>BDC /f0 12 Tf (\\000\\003) Tj"),
        "the mark-only span was not emptied"
    );
    assert!(
        has(
            &fixed,
            "/ActualText<FEFF05D105B605BC>>>BDC /f0 12 Tf (\\000\\004) Tj"
        ),
        "the base glyph lost its ActualText"
    );
}

/// The warnings that name a note printed on the page before its marker's, as
/// (message, line).
///
/// `src/notepages.rs` raises these, and nothing else in the engine does: it is
/// the engine's own check that a note and its marker landed on sane pages. Two
/// documents used to trigger it — the repros for #386 and #387 — and with the
/// vendored typst-layout they no longer do, which is what the two tests below
/// now assert. The check itself is kept: it is the one thing that would speak
/// up if another layout path ever left a note behind.
fn note_page_warnings(body: &str) -> Vec<(String, Option<usize>)> {
    let out = ksav_engine::compile(body, &DocConfig::default());
    assert!(out.ok, "the document laid out: {:?}", out.diagnostics);
    out.diagnostics
        .into_iter()
        .filter(|d| d.severity == "warning" && d.message.contains("a note marked on page"))
        .map(|d| (d.message, d.line))
        .collect()
}

/// The page a phrase was drawn on, by the engine's own laid-out runs.
fn page_of(runs: &[ksav_engine::probe::TextRun], needle: &str) -> usize {
    runs.iter()
        .find(|r| r.text.contains(needle))
        .unwrap_or_else(|| panic!("{needle:?} was not drawn anywhere"))
        .page
}

/// #386: a run of headings migrates to the next page and used to leave its
/// notes' entries on the page before. The entries follow their headings now, so
/// nothing is reported to the writer — and the note is on a page its heading
/// reached, or later.
#[test]
fn notes_of_a_migrating_heading_run_are_not_left_behind() {
    let body = format!(
        "{}#כותרת3[כותרת אלף#הערה[הערה אלף.]]\n#כותרת4[כותרת בית#הערה[הערה בית.]]\nגוף אחרי הכותרת.\n",
        "שורה של טקסט גוף כדי למלא את העמוד עד סופו.\n\n".repeat(28)
    );
    let warned = note_page_warnings(&body);
    assert!(
        warned.is_empty(),
        "a heading run's notes were still printed on the wrong page: {warned:?}"
    );

    let doc = ksav_engine::probe::layout(&body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("the document did not compile: {d:?}"));
    let runs = ksav_engine::probe::text_runs(&doc);
    for (heading, note) in [("כותרת אלף", "הערה אלף"), ("כותרת בית", "הערה בית")]
    {
        let a = page_of(&runs, heading);
        let n = page_of(&runs, note);
        assert!(
            n >= a,
            "note {note:?} printed on page {n}, its heading {heading:?} on page {a}"
        );
    }
}

/// #387: a line carrying several notes moves to the next page after a relayout
/// and used to leave the first note's entry behind. It moves with the line now,
/// so no warning names the two pages and the entry is not on an earlier page.
#[test]
fn a_line_moved_by_a_relayout_does_not_leave_its_first_note_behind() {
    let word = "word ";
    let body = format!(
        "#v(648pt)\n\nAnchorword#הערה[Firstnote {a}] then#הערה[Second {b}] more#הערה[Third {c}] and#הערה[Fourth {d}] text {e}\n",
        a = word.repeat(12),
        b = word.repeat(10),
        c = word.repeat(11),
        d = word.repeat(9),
        e = word.repeat(35),
    );
    let warned = note_page_warnings(&body);
    assert!(
        warned.is_empty(),
        "a relayout still prints a note on the page before its marker: {warned:?}"
    );

    let doc = ksav_engine::probe::layout(&body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("the document did not compile: {d:?}"));
    let runs = ksav_engine::probe::text_runs(&doc);
    let anchor = page_of(&runs, "Anchorword");
    let first = page_of(&runs, "Firstnote");
    assert!(
        first >= anchor,
        "Firstnote is on page {first}, its anchor on page {anchor}"
    );
}

/// The ordinary case: a footnote whose entry is on its marker's page is not
/// warned about.
#[test]
fn a_note_in_its_place_is_not_warned_about() {
    let warned = note_page_warnings("שלום#הערה[ראשונה] עולם#הערה[שניה] סוף\n");
    assert!(
        warned.is_empty(),
        "a normal note was warned about: {warned:?}"
    );
}

/// PDF/A requires the document date. Without one, every PDF/A export fails
/// with `missing document date` and the writer gets no file at all.
#[test]
fn a_pdf_a_export_has_a_date_and_produces_a_file() {
    let cfg = DocConfig {
        pdf_standard: "a-2b".into(),
        title: "ספר הבדיקה".into(),
        author: "המחבר".into(),
        ..Default::default()
    };
    let out = compile("שלום עולם\n", &cfg);
    let bytes = out.pdf.unwrap_or_else(|| {
        panic!(
            "a PDF/A export with a title and an author produced no file: {:?}",
            out.diagnostics
        )
    });
    assert!(
        has(&bytes, "/CreationDate") || has(&bytes, "CreateDate"),
        "a PDF/A file carries no creation date"
    );
}

/// Count occurrences of a byte needle in the PDF.
fn count(bytes: &[u8], needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    bytes
        .windows(needle.len())
        .filter(|w| *w == needle.as_bytes())
        .count()
}

/// The table of contents prints the headings once; each of its entries must
/// also be a link, or the contents page in the exported PDF is a dead list.
#[test]
fn the_table_of_contents_entries_are_clickable_links_in_the_pdf() {
    let body = "#תוכן()\n\n#כותרת1[פרק ראשון]\nטקסט.\n\n#כותרת2[סעיף משנה]\nעוד טקסט.\n";
    let bytes = compile_pdf(body, &DocConfig::default());
    let links = count(&bytes, "/Subtype/Link");
    assert!(
        links >= 2,
        "the contents entries are not clickable: {links} link annotation(s) in the PDF"
    );
}

/// A large pointed document puts a mark glyph at a non-zero advance in the
/// font, and Typst then maps that mark glyph and its base glyph to the same
/// cluster in `/ToUnicode`. The cluster copies twice unless the CMap keeps a
/// single carrier per cluster.
#[test]
fn a_large_pointed_document_carries_each_cluster_once_in_the_cmap() {
    let pasuk = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֶת־הַשָּׁמַיִם וְאֵת הָאָרֶץ׃";
    let body = format!("{}\n", pasuk.repeat(64));
    let bytes = compile_pdf(&body, &DocConfig::default());
    assert_eq!(
        ksav_engine::pdftext::duplicate_cluster_glyphs(&bytes),
        0,
        "a pointed cluster is mapped by more than one glyph in a large document"
    );
}
