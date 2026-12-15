//! A height in lines, in every spelling either side accepts (#338).
//!
//! The Rust side (`geometry.rs`'s `length_cm`) reads `שורות(n)` **and**
//! `lines(n)` as n lines and takes that room off the bottom margin; the
//! prelude binds `שורות` and its alias `lines_of`, and nothing called `lines`.
//! So a region written `גובה: lines(4)` has its reserve taken by Rust and then
//! reaches Typst as a name that does not exist. The two halves of one number
//! disagree, and the margin is the half that loses.
//!
//! A second half was found by this test on 2026-12-14: `lines_of(4)`, the
//! *documented* English spelling, is unknown to the Rust side. `length_cm`
//! strips the prefix `lines` from it, then fails on `_of(`, so the reserve
//! falls back to the default (3.250cm against `שורות(4)`'s 3.213cm) and the
//! note is drawn a point lower.
//!
//! The fence is the pair of facts that may only both hold when every spelling
//! means the same thing to both sides: **each spelling compiles**, and **each
//! reserves the room `שורות(4)` does and draws its note where `שורות(4)` draws
//! it**. Which way the fix goes is #338's decision; either turns this green.
//!
//! While #338 is open its two spellings are listed in [`KNOWN`], with the
//! same three-way verdict `app/test/rules/expected.mjs` gives: a listed
//! spelling that disagrees is expected, an unlisted one that disagrees is a
//! new break, and a listed one that agrees is red too, until it is taken off
//! the list.
//!
//! # mutants: the check goes red when —
//!
//! Verified 2026-12-14:
//!
//!   1. the product as it is: `lines(4)` does not compile, and `lines_of(4)`
//!      reserves 3.250cm against 3.213cm. Both are listed, and the test is green.
//!   2. `length_cm` taught `lines_of` (a name tried before `lines`): `lines_of(4)`
//!      then agrees, and the test is red with "passes, but #338 says it
//!      fails".
//!   3. `lines_of(4)` taken off `KNOWN`: red, as a new break.
//!
//! The second test asks the same of one 5cm height written as a length, eight
//! ways (#389). Its mutant is its own first draft: measured against 3cm, which
//! is the fallback for a height Rust cannot read, the sum `2cm + 10mm` agreed
//! by accident. Against 5cm, the `em` and sum spellings are red until listed.
//!
//! The third test asks it of the inline reserve (#390). Its two mutants:
//! `KNOWN_RESERVES` emptied is red with three new breaks, and its own first
//! draft, which counted any error as a refusal and had no large control, is
//! red with "passes, but #390 says it fails" for all three: it took each
//! crash for a refusal.
//!
//! The fourth test asks it of a band or stream heights list (#423), each
//! spelling first and then second beside 5cm. `geometry.rs` cuts the list at
//! its first `)`, so a spelling in lines written first loses the 5cm after it;
//! a sum and `lines_of` fall to the default, as above. Its mutants, verified
//! 2026-12-15: `KNOWN_LISTS` emptied is red with ten new breaks, and
//! `heights-list-cut-at-last-paren` in `app/test/mutants.mjs` (the list cut
//! at its last `)`, `rfind`) is red with "passes, but #423 says it fails".

use ksav_engine::{auto_notes_region_cm, compile, probe, DocConfig};

/// A one-note document whose foot region is `height` tall.
fn document(height: &str) -> String {
    format!(
        "#שער[מסמך]\n\n#אזור(\"רגל\", מיקום: \"רגל\", גובה: {height})\n\nשורה#הערה(אזור: \"רגל\")[הביאור שבאזור]\n"
    )
}

/// The first error a compile reports, if any.
fn first_error(body: &str) -> Option<String> {
    compile(body, &DocConfig::default())
        .diagnostics
        .into_iter()
        .find(|d| d.severity == "error")
        .map(|d| d.message)
}

/// Where the note's text is drawn, as (page, y) in points.
fn note_at(body: &str) -> Option<(usize, f64)> {
    let doc = probe::layout(body, &DocConfig::default()).ok()?;
    probe::text_runs(&doc)
        .into_iter()
        .find(|r| r.text.contains("הביאור"))
        .map(|r| (r.page, r.y))
}

/// The spellings #338 says disagree today. Take one off when it agrees.
const KNOWN: &[&str] = &["lines_of(4)", "lines(4)"];

#[test]
fn every_spelling_of_a_height_in_lines_means_the_same_room() {
    let reference = document("שורות(4)");
    assert_eq!(
        first_error(&reference),
        None,
        "the Hebrew spelling itself does not compile"
    );
    let room = auto_notes_region_cm(&reference);
    let drawn = note_at(&reference).expect("the note under שורות(4) is drawn");

    let mut red = Vec::new();
    for spelling in ["lines_of(4)", "lines(4)"] {
        let wrong = disagreements(spelling, room, drawn);
        let known = KNOWN.contains(&spelling);
        match (wrong.is_empty(), known) {
            (true, false) | (false, true) => {}
            (false, false) => red.push(format!("{spelling}, a new break: {}", wrong.join("; "))),
            (true, true) => red.push(format!(
                "{spelling} passes, but #338 says it fails: take it off KNOWN"
            )),
        }
    }
    assert!(
        red.is_empty(),
        "a height in lines means different things by spelling:\n  {}",
        red.join("\n  ")
    );
}

/// How `spelling` differs from `שורות(4)`, which reserves `room` and draws at `drawn`.
fn disagreements(spelling: &str, room: f64, drawn: (usize, f64)) -> Vec<String> {
    disagreements_from(spelling, "שורות(4)", room, drawn)
}

fn disagreements_from(
    spelling: &str,
    reference: &str,
    room: f64,
    drawn: (usize, f64),
) -> Vec<String> {
    let body = document(spelling);
    if let Some(e) = first_error(&body) {
        return vec![format!("does not compile — {e}")];
    }
    let mut wrong = Vec::new();
    let r = auto_notes_region_cm(&body);
    if (r - room).abs() > 0.01 {
        wrong.push(format!(
            "reserves {r:.3}cm, {reference} reserves {room:.3}cm"
        ));
    }
    match note_at(&body) {
        Some(at) if at.0 == drawn.0 && (at.1 - drawn.1).abs() < 0.5 => {}
        other => wrong.push(format!(
            "note drawn at {other:?}, under {reference} at {drawn:?}"
        )),
    }
    wrong
}

/// The same 5cm, spelled every way a writer can spell a length (TEST-STAGES.md,
/// stage 2 B). Typst reads all of them; the question is whether Rust's
/// `length_cm`, which decides the reserve, reads the same number. `%` is of the
/// A4 sheet `auto_notes_region_cm` assumes; `em` is of the default 12pt.
///
/// Not 3cm: an undeclared height falls back to a 3cm reserve, so against 3cm a
/// spelling Rust cannot read at all agreed by accident (the first draft of this
/// test passed `2cm + 10mm` that way).
const LENGTHS: &[&str] = &[
    "50mm",
    "141.7323pt",
    "1.968504in",
    "16.83502%",
    "11.81102em",
    "4cm + 10mm",
];

/// Spellings that disagree today, each with the issue that carries it.
const KNOWN_LENGTHS: &[(&str, u32)] = &[("11.81102em", 389), ("4cm + 10mm", 389)];

#[test]
fn every_spelling_of_a_height_as_a_length_means_the_same_room() {
    let reference = document("5cm");
    assert_eq!(
        first_error(&reference),
        None,
        "the 5cm spelling itself does not compile"
    );
    let room = auto_notes_region_cm(&reference);
    let drawn = note_at(&reference).expect("the note under 5cm is drawn");

    let mut red = Vec::new();
    for &spelling in LENGTHS {
        let wrong = disagreements_from(spelling, "5cm", room, drawn);
        match (
            wrong.is_empty(),
            KNOWN_LENGTHS.iter().find(|(s, _)| *s == spelling),
        ) {
            (true, None) | (false, Some(_)) => {}
            (false, None) => red.push(format!("{spelling}, a new break: {}", wrong.join("; "))),
            (true, Some((_, n))) => red.push(format!(
                "{spelling} passes, but #{n} says it fails: take it off KNOWN_LENGTHS"
            )),
        }
    }
    assert!(
        red.is_empty(),
        "a height means different things by spelling:\n  {}",
        red.join("\n  ")
    );
}

/// The inline reserve, `#מסמך(אזור_הערות: X)`, is a height too. Each spelling
/// is written twice, as 1cm (too small for a six-line foot region) and as 10cm
/// (room to spare). `%` is of A4, `em` of the default 12pt. Under the refuse
/// policy the small one must be refused **by the policy**, naming both numbers,
/// and the large one must compile. Counting any error as a refusal is how the
/// first draft of this test passed while `%`, `em` and a sum each stopped the
/// compile (#390): a crash is not a refusal.
const RESERVES: &[(&str, &str)] = &[
    ("10mm", "100mm"),
    ("28.34646pt", "283.4646pt"),
    ("0.3937008in", "3.937008in"),
    ("3.367003%", "33.67003%"),
    ("2.362205em", "23.62205em"),
    ("0.5cm + 5mm", "5cm + 5cm"),
];

/// Spellings the reserve does not take today, each with its issue.
const KNOWN_RESERVES: &[(&str, u32)] = &[
    ("3.367003%", 390),
    ("2.362205em", 390),
    ("0.5cm + 5mm", 390),
];

fn over_asked(reserve: &str) -> String {
    format!(
        "#מסמך(אזור_הערות: {reserve})[\n#אזור(\"ב\", מיקום: \"רגל\", גובה: שורות(6))\nפתיחה#הערה(אזור: \"ב\")[גוף.] וסוף.\n]"
    )
}

/// What the refuse policy makes of a reserve: `Ok(true)` refused by the policy
/// itself, `Ok(false)` compiled, `Err` any other error, with its message.
fn under_refuse(reserve: &str) -> Result<bool, String> {
    let cfg = DocConfig {
        reserve_overflow: "refuse".to_string(),
        ..DocConfig::default()
    };
    match probe::layout(&over_asked(reserve), &cfg) {
        Ok(_) => Ok(false),
        Err(ds)
            if ds.iter().any(|d| {
                d.about.as_deref() == Some("אזור_הערות") && d.raw.starts_with("reserve ")
            }) =>
        {
            Ok(true)
        }
        Err(ds) => Err(ds
            .iter()
            .map(|d| d.message.clone())
            .collect::<Vec<_>>()
            .join(" / ")),
    }
}

#[test]
fn every_spelling_of_an_inline_reserve_is_seen_by_the_refuse_policy() {
    // The controls: the policy refuses a plain 1cm and lets a plain 10cm through.
    assert_eq!(
        under_refuse("1cm"),
        Ok(true),
        "a plain 1cm is not refused: placements.rs says it is"
    );
    assert_eq!(
        under_refuse("10cm"),
        Ok(false),
        "a plain 10cm does not compile"
    );
    let mut red = Vec::new();
    for &(small, large) in RESERVES {
        let (s, l) = (under_refuse(small), under_refuse(large));
        let seen = s == Ok(true) && l == Ok(false);
        match (seen, KNOWN_RESERVES.iter().find(|(k, _)| *k == small)) {
            (true, None) | (false, Some(_)) => {}
            (false, None) => red.push(format!(
                "{small} / {large}, a new break: small {s:?}, large {l:?}"
            )),
            (true, Some((_, n))) => red.push(format!(
                "{small} passes, but #{n} says it fails: take it off KNOWN_RESERVES"
            )),
        }
    }
    assert!(
        red.is_empty(),
        "the reserve means different things by spelling:\n  {}",
        red.join("\n  ")
    );
}

/// A band or stream heights list holds heights too (#423). Each spelling of
/// 2cm, and each spelling of four lines, is written first and then second in
/// a two-entry list beside 5cm. Asked of each: it compiles, its place in the
/// list does not change the reserve, and the reserve is the plain spelling's
/// (`2cm`, or `שורות(4)` written second).
const LIST_SPELLINGS: &[&str] = &[
    "2cm",
    "20mm",
    "56.69291pt",
    "0.7874016in",
    "6.734007%",
    "1cm + 10mm",
    "שורות(4)",
    "lines(4)",
    "lines_of(4)",
];

/// The two calls that take a heights list, as (name, the document around `{a}` and `{b}`).
const LISTS: &[(&str, &str)] = &[
    (
        "bands",
        "#הגדרות_מדפים(גבהים: ({a}, {b}))\nפתיחה#מדף_א[ביאור#מדף_ב[הערה על הביאור]].\n",
    ),
    (
        "streams",
        "#הגדרות_זרמים(גבהים: (\"מקורות\": {a}, \"תוכן\": {b}))\nפתיחה#הערת_תוכן[ביאור] ומקור#הערת_מקור[ב\"ב ט'].\n",
    ),
];

/// Failures expected today, as (list, spelling, check, issue).
const KNOWN_LISTS: &[(&str, &str, &str, u32)] = &[
    (
        "bands",
        "1cm + 10mm",
        "reserves the plain spelling's room",
        389,
    ),
    ("bands", "שורות(4)", "its place does not matter", 423),
    ("bands", "lines(4)", "compiles", 338),
    ("bands", "lines(4)", "its place does not matter", 423),
    (
        "bands",
        "lines_of(4)",
        "reserves the plain spelling's room",
        338,
    ),
    (
        "streams",
        "1cm + 10mm",
        "reserves the plain spelling's room",
        389,
    ),
    ("streams", "שורות(4)", "its place does not matter", 423),
    ("streams", "lines(4)", "compiles", 338),
    ("streams", "lines(4)", "its place does not matter", 423),
    (
        "streams",
        "lines_of(4)",
        "reserves the plain spelling's room",
        338,
    ),
];

fn listed(form: &str, a: &str, b: &str) -> String {
    form.replace("{a}", a).replace("{b}", b)
}

#[test]
fn every_spelling_in_a_heights_list_means_the_same_room() {
    let mut red = Vec::new();
    for &(list, form) in LISTS {
        let plain = auto_notes_region_cm(&listed(form, "2cm", "5cm"));
        let lines = auto_notes_region_cm(&listed(form, "5cm", "שורות(4)"));
        for &spelling in LIST_SPELLINGS {
            let first = listed(form, spelling, "5cm");
            let second = listed(form, "5cm", spelling);
            let want = if spelling.contains('(') { lines } else { plain };
            let (r1, r2) = (auto_notes_region_cm(&first), auto_notes_region_cm(&second));
            let checks = [
                (
                    "compiles",
                    first_error(&first).or_else(|| first_error(&second)),
                ),
                (
                    "its place does not matter",
                    ((r1 - r2).abs() > 0.01).then(|| format!("first {r1:.3}cm, second {r2:.3}cm")),
                ),
                (
                    "reserves the plain spelling's room",
                    ((r2 - want).abs() > 0.01)
                        .then(|| format!("{r2:.3}cm, the plain spelling {want:.3}cm")),
                ),
            ];
            for (check, wrong) in checks {
                let known = KNOWN_LISTS
                    .iter()
                    .find(|k| k.0 == list && k.1 == spelling && k.2 == check);
                match (wrong, known) {
                    (None, None) | (Some(_), Some(_)) => {}
                    (Some(w), None) => red.push(format!("{list} · {spelling} · {check}, a new break: {w}")),
                    (None, Some(k)) => red.push(format!(
                        "{list} · {spelling} · {check} passes, but #{} says it fails: take it off KNOWN_LISTS",
                        k.3
                    )),
                }
            }
        }
    }
    assert!(
        red.is_empty(),
        "a height in a heights list means different things by spelling:\n  {}",
        red.join("\n  ")
    );
}
