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

/// Ksav #386 follow-up: a sticky heading carrying a note long enough to fill
/// the page used to loop forever on an empty region. Rolling the note entry
/// back with the sticky group made the group taller, so the attached frame no
/// longer fitted; the next region began on the same heading with the same
/// height, and so on until the wasm engine ran out of memory and trapped.
/// The heading has to stay on the page it already starts, and the body moves.
#[test]
fn a_sticky_heading_with_a_page_long_note_does_not_repeat_empty_pages() {
    use std::sync::mpsc;
    use std::time::Duration;

    let line = "שורה של טקסט גוף כדי למלא את העמוד עד סופו.";
    let mut body = String::new();
    for _ in 0..20 {
        body.push_str(line);
        body.push_str("\n\n");
    }
    body.push_str("#כותרת2[כותרת#הערה[");
    body.push_str(&"מילה ".repeat(3000));
    body.push_str("]]\nטקסט גוף אחרי הכותרת.");

    // The layout itself takes about two seconds here; the deadline only exists
    // to catch the old non-terminating loop, so leave it generous enough for a
    // loaded CI machine (#546).
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let laid = probe::layout(&body, &DocConfig::default());
        let _ = tx.send(laid.is_ok());
    });
    match rx.recv_timeout(Duration::from_secs(60)) {
        Ok(true) => {}
        Ok(false) => panic!("the document did not compile"),
        Err(_) => panic!("a heading with a page-long note never finished laying out"),
    }
}

/// The plain-Typst minimal repro from #386, with no Ksav prelude involved: a
/// run of headings that carries notes crosses a page break, and a note must
/// never print on the page before its heading. Before the typst-layout fix
/// this failed with `Note A` alone on page 1 and both headings on page 2.
#[test]
fn plain_typst_sticky_heading_run_leaves_note_behind() {
    let source = "#set page(height: 300pt)\n\
                  #v(150pt)\n\
                  Body before.\n\n\
                  === Head A#footnote[Note A.]\n\
                  === Head B#footnote[Note B.]\n\
                  Body after.\n";
    let doc = probe::layout_plain(source).expect("plain Typst document compiles");
    let runs = probe::text_runs(&doc);
    for (anchor, note) in [("Head A", "Note A"), ("Head B", "Note B")] {
        let a = page_of(&runs, anchor);
        let s = page_of(&runs, note);
        assert!(
            s >= a,
            "note {note:?} printed on page {s}, its heading {anchor:?} on page {a} (issue #386)"
        );
    }
}
