//! #386 — a run of headings that crosses a page break must take its notes with it.
//!
//! The notes of a run of sticky headings used to stay on the page before their
//! headings: the headings migrated together to the next page, and the entries
//! whose markers moved with them were left in the earlier page's footnote area.
//! Each note was still printed once, on a page its marker was not on.
//!
//! This drives the smallest repro from the issue across a range of body lengths
//! so that the heading block lands on every side of the page break.

use ksav_engine::{probe, DocConfig};

/// The 1-based page on which the first text run containing `word` was drawn.
fn page_of(runs: &[probe::TextRun], word: &str) -> usize {
    runs.iter()
        .find(|r| r.text.contains(word))
        .unwrap_or_else(|| panic!("{word:?} was not drawn anywhere"))
        .page
}

/// A run of headings with notes crosses a page break; no note may start on a
/// page before its marker's.
#[test]
fn notes_of_a_heading_run_stay_with_their_headings() {
    let line = "שורה של טקסט גוף כדי למלא את העמוד עד סופו.";
    for n in 18..40 {
        let mut body = String::new();
        for _ in 0..n {
            body.push_str(line);
            body.push_str("\n\n");
        }
        body.push_str("#כותרת3[כותרת אלף#הערה[הערה אלף.]]\n");
        body.push_str("#כותרת4[כותרת בית#הערה[הערה בית.]]\n\n");
        body.push_str("גוף אחרי הכותרת.");

        let doc = probe::layout(&body, &DocConfig::default())
            .unwrap_or_else(|d| panic!("n={n} did not compile: {d:?}"));
        let runs = probe::text_runs(&doc);

        for (anchor, note) in [("כותרת אלף", "הערה אלף"), ("כותרת בית", "הערה בית")]
        {
            let a = page_of(&runs, anchor);
            let s = page_of(&runs, note);
            assert!(
                s >= a,
                "n={n}: note {note:?} printed on page {s}, its heading {anchor:?} on page {a}"
            );
        }
    }
}
