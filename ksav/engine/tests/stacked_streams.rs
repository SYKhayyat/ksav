//! #43 — top/bottom independent streams: two half-page documents, merged
//! page-aligned.
//!
//! The issue's own sentence is the design: *"top/bottom independent streams as
//! two half-page documents merged page-aligned"*. A stream declared in the page
//! body with a **height** (`גובה`, where #79's band gives a `רוחב`) is set
//! under the text: the engine lays the body out on a page the bands are already
//! taken out of by height, lays each band out as a document of its own, and
//! composites page `i` of the body above page `i` of every band on one sheet.
//! Nothing threads anything — each flow continues in the same place because
//! each flow **is** a position — so page `i` of the stream is sheet `i` of the
//! document, which is what page-aligned means.
//!
//! # What these hold
//!
//! 1. The band's entries are on the same sheet as the text, **under** it. A
//!    band printed over the body would still print every word, so presence
//!    alone proves nothing.
//! 2. The band keeps the top of its own half on every page it reaches and its
//!    entries continue from one sheet to the next — a band that restarted each
//!    page would pass an assertion on words alone.
//! 3. The sheet is the sheet: the composed page is the paper's own height, not
//!    the shortened page the body was laid out on.
//! 4. A band that outlasts the body keeps its pages, as beside the text.
//! 5. The three refusals: no size, a band taller than the text area, a width
//!    and a height together, and bands on two edges at once.

mod common;

use common::{render, render_with, text};
use ksav_engine::probe::{self, TextRun};

/// A stream under the text: the arrangement #43 is about.
const BAND: &str = "#ערוץ(\"מקורות\", מיקום: \"גוף\", גובה: 50%)";

/// A paragraph of body text long enough to push the anchors onto fresh pages.
fn filler() -> &'static str {
    "משפט בגוף המאמר עם מילים רבות כדי שימלא שורות ויעבור עמודים.\n\n"
}

/// One entry's prose. Four paragraphs is the smallest that puts six of them
/// over more than one band page at half the sheet's height.
fn entry(i: usize) -> String {
    let para = "פסקה ארוכה בהערה, עם מילים רבות מאוד כדי שהטור הצר יתמלא בעין יפה ונראה האם הוא זורם לדף הבא בצד שבו הוא צריך להיות, ואם הוא ממשיך מאותה הנקודה ולא מתחיל מחדש בעמוד הבא.";
    format!("#הערה_זרם(\"מקורות\")[מקורות־{i} · {para}\n\n{para}\n\n{para}\n\n{para}]\n\n")
}

/// A document with one band under the text and entries spread over pages.
fn fixture() -> String {
    let mut doc = format!("{BAND}\n#כותרת1[מדידה]\n\n");
    doc.push_str(&filler().repeat(20));
    for i in 1..=6 {
        doc.push_str(&entry(i));
        doc.push_str(&filler().repeat(14));
    }
    doc
}

/// Everything the band's entries said.
fn band_runs<'a>(runs: &'a [TextRun], needle: &str) -> Vec<&'a TextRun> {
    runs.iter().filter(|r| r.text.contains(needle)).collect()
}

fn bounds<'a>(runs: impl Iterator<Item = &'a TextRun>) -> (f64, f64) {
    let runs: Vec<&TextRun> = runs.collect();
    assert!(
        !runs.is_empty(),
        "no runs to measure — the fixture is empty"
    );
    runs.iter().fold((f64::MAX, f64::MIN), |(lo, hi), r| {
        (lo.min(r.y), hi.max(r.y + r.size))
    })
}

/// The band's entries are on the sheet **under** the text, not over it.
#[test]
fn the_band_prints_under_the_text_not_over_it() {
    let runs = render(&fixture());
    let pages: Vec<usize> = {
        let mut p: Vec<usize> = runs.iter().map(|r| r.page).collect();
        p.sort_unstable();
        p.dedup();
        p
    };
    let mut compared = 0;
    for page in pages {
        let band: Vec<&TextRun> = band_runs(&runs, "מקורות־")
            .into_iter()
            .filter(|r| r.page == page)
            .collect();
        let body: Vec<&TextRun> = band_runs(&runs, "משפט בגוף")
            .into_iter()
            .filter(|r| r.page == page)
            .collect();
        if band.is_empty() || body.is_empty() {
            continue;
        }
        compared += 1;
        let (b_lo, b_hi) = bounds(band.into_iter());
        let (t_lo, t_hi) = bounds(body.into_iter());
        assert!(
            b_lo > t_hi,
            "on page {page} the band [{b_lo:.1}, {b_hi:.1}] is not clear of the text \
             [{t_lo:.1}, {t_hi:.1}] — a band over the body still prints every word"
        );
    }
    assert!(compared >= 3, "only {compared} page(s) carried both flows");
}

/// The band holds the top of its own half on every page, and continues.
///
/// Page-aligned means sheet `i` carries page `i` of the stream, so the stream's
/// first line sits at one place on each sheet it reaches. A band that began
/// again at the top of every sheet would pass an assertion on words alone —
/// which is why this asks where the first entry of the page lands, and that
/// later entries are further through the stream.
#[test]
fn the_band_holds_its_place_and_continues_on_every_page() {
    let runs = render(&fixture());
    // The first line of the band's *text* on a page. An entry can break across
    // a page, so the first "מקורות־" marker on sheet 2 may be several lines
    // down; what has to hold its place is the top of the band's own flow.
    let is_band = |text: &str| text.contains("פסקה ארוכה") || text.contains("מקורות־");
    let mut first_of_page: Vec<(usize, f64)> = Vec::new();
    for run in runs.iter().filter(|r| is_band(&r.text)) {
        match first_of_page.iter_mut().find(|(p, _)| *p == run.page) {
            Some(slot) => slot.1 = slot.1.min(run.y),
            None => first_of_page.push((run.page, run.y)),
        }
    }
    assert!(
        first_of_page.len() >= 3,
        "the band reached only {} page(s) — this fixture cannot see a band that \
         restarts on every page: {first_of_page:?}",
        first_of_page.len()
    );
    let lo = first_of_page
        .iter()
        .map(|(_, y)| *y)
        .fold(f64::MAX, f64::min);
    let hi = first_of_page
        .iter()
        .map(|(_, y)| *y)
        .fold(f64::MIN, f64::max);
    // A page that starts a fresh block carries its own top spacing (less than a
    // line); a band that restarted or drifted would move by a whole entry.
    assert!(
        hi - lo <= 10.0,
        "the band's first line moved {:.1}pt across its pages — it did not take the top \
         of its own half on each sheet: {first_of_page:?}",
        hi - lo
    );
    // The pages are in order and each one carries later words than the last:
    // the stream on sheet 2 is what did not fit on sheet 1.
    let last = first_of_page.iter().map(|(p, _)| *p).max().unwrap();
    let word_on = |page: usize| -> String {
        band_runs(&runs, "מקורות־")
            .into_iter()
            .filter(|r| r.page == page)
            .map(|r| r.text.clone())
            .collect()
    };
    assert!(
        word_on(last) != word_on(first_of_page[0].0),
        "the last sheet carries the same words as the first — the band is not \
         continuing through its own pages"
    );
}

/// The composed sheet is the paper, not the shortened page the body was laid
/// out on.
#[test]
fn the_sheet_is_the_paper_it_was_set_on() {
    let doc = probe::layout(&fixture(), &ksav_engine::DocConfig::default())
        .unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    let plain = probe::layout("טקסט.\n", &ksav_engine::DocConfig::default()).expect("compiles");
    let sheet_h = probe::page_sizes(&plain)[0].1;
    for (i, (_, h)) in probe::page_sizes(&doc).into_iter().enumerate() {
        assert!(
            (h - sheet_h).abs() < 0.5,
            "page {} is {h:.1}pt tall and the sheet is {sheet_h:.1}pt — the body was \
             laid out on the shortened page and never put back on the paper",
            i + 1
        );
    }
}

/// A band that outlasts the body keeps its pages, on sheets of its own.
#[test]
fn a_band_that_outlasts_the_body_keeps_its_pages() {
    let mut doc = format!("{BAND}\n#כותרת1[מדידה]\n\n");
    doc.push_str(&filler().repeat(4));
    for i in 1..=24 {
        doc.push_str(&entry(i));
    }
    let runs = render(&doc);
    let band_last = band_runs(&runs, "מקורות־")
        .iter()
        .map(|r| r.page)
        .max()
        .expect("the band printed something");
    let body_last = band_runs(&runs, "משפט בגוף")
        .iter()
        .map(|r| r.page)
        .max()
        .expect("the body printed something");
    assert!(
        band_last > body_last,
        "the band ended at page {band_last} and the body at {body_last} — this fixture \
         cannot see a band that outlasts its text"
    );
    for page in (body_last + 1)..=band_last {
        assert!(
            !band_runs(&runs, "משפט בגוף").iter().any(|r| r.page == page),
            "page {page} is past the body's end and carries body text"
        );
    }
    assert!(
        text(&runs).contains("מקורות־24"),
        "the last entry of the band printed nowhere"
    );
}

/// Direction divides a sheet horizontally and nothing vertically: an English
/// sefer stacks the same way up.
#[test]
fn the_band_sits_under_the_text_in_a_left_to_right_document_too() {
    let cfg = ksav_engine::DocConfig {
        dir: "ltr".to_string(),
        ..Default::default()
    };
    let runs = render_with(&fixture(), &cfg);
    let band = bounds(band_runs(&runs, "מקורות־").into_iter());
    let body = bounds(band_runs(&runs, "משפט בגוף").into_iter());
    assert!(
        band.0 > body.1,
        "in a left-to-right document the band is still under the text: band {band:?}, \
         text {body:?}"
    );
}

/// A body stream with no size names both ways to give one.
#[test]
fn a_stacked_stream_with_no_size_is_refused() {
    let doc = "#ערוץ(\"מקורות\", מיקום: \"גוף\")\n\nטקסט.\n\n#הערה_זרם(\"מקורות\")[הערה]";
    let err = probe::layout(doc, &ksav_engine::DocConfig::default()).expect_err("refused");
    let said = format!("{err:?}");
    assert!(said.contains("רוחב"), "{said}");
    assert!(said.contains("גובה"), "{said}");
}

/// Bands taller than the text area are refused.
#[test]
fn bands_taller_than_the_text_are_refused() {
    let doc = "#ערוץ(\"א\", מיקום: \"גוף\", גובה: 60%)\n#ערוץ(\"ב\", מיקום: \"גוף\", גובה: 60%)\n\nטקסט.\n\n#הערה_זרם(\"א\")[הערה א]\n\n#הערה_זרם(\"ב\")[הערה ב]";
    let err = probe::layout(doc, &ksav_engine::DocConfig::default()).expect_err("refused");
    assert!(
        err.iter().any(|d| d.message.contains("text area")),
        "the refusal must say the text had nowhere to be: {err:?}"
    );
}

/// A size nobody can read is refused, and quoted back.
#[test]
fn a_height_that_is_neither_a_length_nor_a_share_is_refused() {
    let doc =
        "#ערוץ(\"מקורות\", מיקום: \"גוף\", גובה: אופקה)\n\nטקסט.\n\n#הערה_זרם(\"מקורות\")[הערה]";
    let err = probe::layout(doc, &ksav_engine::DocConfig::default()).expect_err("refused");
    assert!(
        err.iter().any(|d| d.message.contains("אופקה")),
        "the refusal must quote the value it could not read: {err:?}"
    );
}

/// One sheet is divided one way: a width and a height on one band is refused,
/// and so is one band beside the text with another under it.
#[test]
fn a_sheet_cut_two_ways_is_refused() {
    let both = "#ערוץ(\"מקורות\", מיקום: \"גוף\", רוחב: 30%, גובה: 40%)\n\nטקסט.\n\n#הערה_זרם(\"מקורות\")[הערה]";
    let err = probe::layout(both, &ksav_engine::DocConfig::default()).expect_err("refused");
    assert!(
        err.iter().any(|d| d.message.contains("one sheet")),
        "a band given both a width and a height must be refused: {err:?}"
    );
    let mixed = "#ערוץ(\"א\", מיקום: \"גוף\", רוחב: 30%)\n#ערוץ(\"ב\", מיקום: \"גוף\", גובה: 30%)\n\nטקסט.\n\n#הערה_זרם(\"א\")[הערה א]\n\n#הערה_זרם(\"ב\")[הערה ב]";
    let err = probe::layout(mixed, &ksav_engine::DocConfig::default()).expect_err("refused");
    assert!(
        err.iter().any(|d| d.message.contains("one way")),
        "bands on two edges at once must be refused: {err:?}"
    );
}
