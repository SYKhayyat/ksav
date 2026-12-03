//! What the page-foot walk pays, counted and not timed.
//!
//! The walk that decides which notes a page's foot holds (`_ap_assign`) fills
//! one page at a time (`_ap_fill`), and a page's footer runs it over every page
//! before its own. So whatever one fill costs is paid once per page per
//! earlier page, and a fill that measures a note three times is three times
//! that. It did: once to say what the group wanted, once to ask whether its
//! first entry alone was too tall, and once to place it.
//!
//! This holds the count, by Typst's own span recorder, which is what
//! `examples/timing.rs` reads: **a fill measures each of its notes at most
//! once.** A wall-clock assertion would pass on a quiet machine and fail on a
//! loaded one; a count does neither.
//!
//! One test in this file, and it has to stay that way: the recorder is
//! switched on for the whole process.
use ksav_engine::{compile_doc, DocConfig};

/// The one-based line of `ksav.typ` on which `needle` begins a line.
fn line_of(needle: &str) -> u64 {
    let prelude = include_str!("../typst/ksav.typ");
    let at = prelude
        .lines()
        .position(|l| l.starts_with(needle))
        .unwrap_or_else(|| panic!("the prelude no longer has a line beginning {needle}"));
    at as u64 + 1
}

/// Pages of three short notes each into a foot region with room for them, so
/// nothing carries and every fill has exactly the notes of one page.
fn paged_notes(pages: usize, per_page: usize) -> String {
    let mut s = String::from("#region(\"b\", placement: \"foot\", height: 2cm)\n");
    for p in 1..=pages {
        for i in 1..=per_page {
            s.push_str(&format!(
                "Text {p}-{i} before its note#fnote(region: \"b\")[Note {p}/{i} of four words.] "
            ));
        }
        s.push_str("\n#pbreak\n");
    }
    s
}

#[test]
fn a_fill_measures_each_note_once() {
    let pages = 12;
    let per_page = 3;
    let body = paged_notes(pages, per_page);

    typst_timing::enable();
    let doc = compile_doc(&body, &DocConfig::default()).expect("the fixture compiles");
    assert_eq!(doc.pages().len(), pages, "nothing carries in this fixture");
    let mut buf = Vec::new();
    typst_timing::export_json(&mut buf, ksav_engine::span_line).expect("the trace is written");
    typst_timing::disable();

    let fill = line_of("#let _ap_fill(");
    let height = line_of("#let _ap_entry_height(");
    let events: serde_json::Value = serde_json::from_slice(&buf).expect("the trace is JSON");
    let calls_at = |line: u64| {
        events
            .as_array()
            .expect("the trace is an array")
            .iter()
            .filter(|e| {
                e["ph"] == "B"
                    && e["name"] == "func call"
                    && e["args"]["file"] == ksav_engine::PRELUDE_PATH
                    && e["args"]["line"].as_u64() == Some(line)
            })
            .count()
    };
    // A call of a function written in the prelude is recorded on the line the
    // function's body begins on. `_ap_entry_height` is one line that calls
    // `measure` and `box`, so each call of it is three records there.
    let fills = calls_at(fill);
    let measured = calls_at(height) / 3;

    // Each footer walks the pages up to its own: 1 + 2 + … + pages fills, and
    // the tail of the document walks them all once more.
    assert!(
        fills >= pages * (pages + 1) / 2,
        "the walk was not seen: {fills} fills recorded"
    );
    assert!(
        measured <= fills * per_page,
        "{measured} measurements in {fills} fills of {per_page} notes each: \
         a fill measures a note more than once"
    );
}
