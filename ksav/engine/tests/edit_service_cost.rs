//! Scaling of the document-editing services that answer one row per item.
//!
//! `byte_to_utf16` walks the whole prefix of the text for every offset it is
//! asked about, so a service that converts the offsets of every item in a list
//! is quadratic in the document. `split_args` likewise rebuilds its ignored
//! range and closer maps on every call, so a service that splits arguments for
//! every table or mark is quadratic in the number of calls in the document.
//!
//! These tests used to compare wall-clock times, which is noisy at millisecond
//! scale on a shared runner. They now count the work instead (`work.rs`): the
//! bytes walked converting an offset, the bytes mapped building an argument
//! splitter, the bytes the export read deciding a line start. Four times the
//! input costs four times the work when it is linear and about sixteen times
//! when it is quadratic; the ceiling is eight times. A count is the same on a
//! busy machine as on an idle one.

use ksav_engine::services;
use ksav_engine::work::{self, Work};
use serde_json::{json, Value};

fn call(name: &str, request: Value) -> Value {
    let text = services::call(name, &request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{name} answered non-JSON: {e}\n{text}"))
}

/// The work one call pays, counted.
fn work_of(f: impl FnOnce()) -> Work {
    work::reset();
    f();
    work::taken()
}

/// Total bytes walked or mapped: offsets converted, splitters built, lines
/// read back.
fn bytes(w: Work) -> u64 {
    w.offset_bytes + w.splitter_bytes + w.line_bytes
}

fn assert_linear(label: &str, small: usize, large: usize, small_work: Work, large_work: Work) {
    let before = bytes(small_work).max(1);
    let after = bytes(large_work);
    let ratio = after as f64 / before as f64;
    println!(
        "{label}: {small} rows paid {before} bytes of work {small_work:?}, {large} rows paid {after} {large_work:?} — {ratio:.2}x for four times the input"
    );
    assert!(
        ratio < 8.0,
        "{label} grew {ratio:.1}x in counted work for four times the input: {small} rows {small_work:?}, {large} rows {large_work:?}"
    );
}

fn long_list(items: usize) -> String {
    let mut s = String::from("#רשימה(");
    for i in 0..items {
        if i > 0 {
            s.push_str(", ");
        }
        s.push_str(&format!("פריט[פריט מספר {i} עם קצת טקסט]"));
    }
    s.push(')');
    s
}

#[test]
fn listedit_at_scales_with_the_list_not_its_square() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = long_list(400);
    let large = long_list(1_600);
    let small_work = work_of(|| {
        let answer = call("listedit", json!({ "text": small, "op": "at", "pos": 10 }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["list"]["items"].as_array().map(Vec::len), Some(400));
    });
    let large_work = work_of(|| {
        let answer = call("listedit", json!({ "text": large, "op": "at", "pos": 10 }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(
            answer["list"]["items"].as_array().map(Vec::len),
            Some(1_600)
        );
    });
    assert_linear("listedit at", 400, 1_600, small_work, large_work);
}

fn wide_table(cells: usize) -> String {
    let mut s = String::from("#טבלה(עמודות: 4");
    for i in 0..cells {
        s.push_str(&format!(", תא[תא {i}]"));
    }
    s.push(')');
    s
}

#[test]
fn tableedit_at_scales_with_the_table_not_its_square() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = wide_table(300);
    let large = wide_table(1_200);
    let inside_small = small.find("תא 150").unwrap();
    let inside_large = large.find("תא 600").unwrap();
    let small_work = work_of(|| {
        let answer = call(
            "tableedit",
            json!({ "text": small, "op": "at", "pos": inside_small }),
        );
        assert_eq!(answer["ok"], true, "{answer}");
        assert!(
            answer["table"]["cells"]
                .as_array()
                .is_some_and(|c| !c.is_empty()),
            "no table at the caret: {answer}"
        );
    });
    let large_work = work_of(|| {
        let answer = call(
            "tableedit",
            json!({ "text": large, "op": "at", "pos": inside_large }),
        );
        assert_eq!(answer["ok"], true, "{answer}");
        assert!(
            answer["table"]["cells"]
                .as_array()
                .is_some_and(|c| !c.is_empty()),
            "no table at the caret: {answer}"
        );
    });
    assert_linear("tableedit at", 300, 1_200, small_work, large_work);
}

fn many_tables(tables: usize) -> String {
    let mut s = String::new();
    for i in 0..tables {
        s.push_str(&format!(
            "#טבלה(עמודות: 2, תא[א {i}], תא[ב {i}])

"
        ));
    }
    s
}

#[test]
fn many_tables_do_not_cost_tables_times_the_document() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = many_tables(250);
    let large = many_tables(1_000);
    let small_work = work_of(|| {
        let answer = call("tableedit", json!({ "text": small, "op": "at", "pos": 0 }));
        assert_eq!(answer["ok"], true, "{answer}");
    });
    let large_work = work_of(|| {
        let answer = call("tableedit", json!({ "text": large, "op": "at", "pos": 0 }));
        assert_eq!(answer["ok"], true, "{answer}");
    });
    assert_linear("many tables", 250, 1_000, small_work, large_work);
}

fn many_marks(marks: usize) -> String {
    let mut s = String::new();
    for i in 0..marks {
        s.push_str(&format!("#ציון(\"מקור {i}\") "));
    }
    s
}

#[test]
fn marks_scales_with_the_marks_not_their_square() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = many_marks(600);
    let large = many_marks(2_400);
    let small_work = work_of(|| {
        let answer = call("marks", json!({ "text": small }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["marks"].as_array().map(Vec::len), Some(600));
    });
    let large_work = work_of(|| {
        let answer = call("marks", json!({ "text": large }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["marks"].as_array().map(Vec::len), Some(2_400));
    });
    assert_linear("marks", 600, 2_400, small_work, large_work);
}

fn deferred_notes(notes: usize) -> String {
    let mut text = String::new();
    for i in 0..notes {
        text.push_str(&format!("טקסט {i} #הערה_בשם(\"{i}\") "));
    }
    for i in 0..notes {
        text.push_str(&format!(
            "
#גוף_הערה(\"{i}\")[הערה {i} ועוד]"
        ));
    }
    text
}

#[test]
fn deferred_export_scales_with_the_notes_not_their_square() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = deferred_notes(2_000);
    let large = deferred_notes(8_000);
    let small_work = work_of(|| {
        let answer = call(
            "format",
            json!({ "from": "ksav", "to": "markdown", "text": small }),
        );
        assert_eq!(answer["ok"], true, "{answer}");
    });
    let large_work = work_of(|| {
        let answer = call(
            "format",
            json!({ "from": "ksav", "to": "markdown", "text": large }),
        );
        assert_eq!(answer["ok"], true, "{answer}");
    });
    assert_linear("deferred export", 2_000, 8_000, small_work, large_work);
}

fn heading_sefer(headings: usize) -> String {
    let mut s = String::new();
    for i in 0..headings {
        s.push_str(&format!(
            "#סימן(\"א\", [פרק {i}])

טקסט של הפרק.

"
        ));
    }
    s
}

#[test]
fn linked_base_order_scales_with_the_headings_not_their_square() {
    let _quiet = crate::timing_lock();
    work::count();
    let small = heading_sefer(500);
    let large = heading_sefer(2_000);
    let small_work = work_of(|| {
        let answer = call("linked", json!({ "op": "base-order", "base": small }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["references"].as_array().map(Vec::len), Some(500));
    });
    let large_work = work_of(|| {
        let answer = call("linked", json!({ "op": "base-order", "base": large }));
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["references"].as_array().map(Vec::len), Some(2_000));
    });
    assert_linear("linked base-order", 500, 2_000, small_work, large_work);
}
