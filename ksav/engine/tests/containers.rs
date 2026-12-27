//! The container list is a measurement, and this is the re-measurement.
//!
//! `engine/facts.gen.json`'s `containers` says which commands Typst treats as
//! containers, and `mode.ts`'s `legalAt` greys `#מעבר_עמוד` and `#מקטע_עמוד`
//! inside them. A stale entry is a greyed button with no reason behind it or —
//! worse — an offered one that blanks the page, which is the failure the whole
//! insertion grid exists against.
//!
//! So nothing here trusts the artefact. It asks Typst the same question the
//! measurement asked (`ksav_engine::containers::measure`) and compares, which
//! makes the fact a cache rather than a claim. Regenerate with
//! `KSAV_BLESS=1 cargo test --test main -- facts::`.
//!
//! The three-way split matters and is asserted as such: a command is a
//! container, or it is transparent, or it has no content body to put a page
//! break inside. Folding the third into either of the first two is how a
//! greyed control gets a reason nobody can explain.

use std::collections::BTreeSet;

use ksav_engine::containers::{measure, probe_one};

const PRELUDE: &str = include_str!("../typst/ksav.typ");

/// Every command no probe shape can answer for, by name.
///
/// A bucket nobody reads is where the next mistake hides, so these are pinned
/// rather than counted: if a command gains a content body, `SHAPES` in
/// `src/containers.rs` needs to know how it is called.
const UNDECIDABLE: &[&str] = &[
    "הערות_מדורגות",
    "תוכן",
    "הערות_בסוף",
    "הערות_בסוף_צד",
    "קו_מפריד",
    "מרווח",
    "רווח_אופקי",
    "מעבר_עמוד",
    "מעבר_שורה",
    "מעבר_פסקה",
    "מעבר_טור",
    "תמונה",
    "חסר",
    "מראה_מקומות",
    "מפתח_ענינים",
    "מפתח_מקורות",
];

fn declared() -> Vec<String> {
    let facts: serde_json::Value =
        serde_json::from_str(include_str!("../facts.gen.json")).expect("the facts artefact parses");
    facts["containers"]
        .as_array()
        .expect("facts.gen.json carries a containers list")
        .iter()
        .map(|c| c.as_str().expect("a container name").to_string())
        .collect()
}

/// Every command the fact calls a container really is one, and no other is.
#[test]
fn the_container_list_is_what_typst_says_it_is() {
    let want = declared();
    let (got, no, undecidable) = measure(PRELUDE);
    let transparent = no.len();

    // A prelude that stopped parsing, or an artefact that lost its rows, both
    // land here as an empty list that agrees with itself.
    assert!(
        got.len() > 30 && transparent > 30,
        "the probe found {} containers and {} transparent commands — the prelude \
         is not being read",
        got.len(),
        transparent
    );

    let want_set: BTreeSet<&str> = want.iter().map(String::as_str).collect();
    let got_set: BTreeSet<&str> = got.iter().map(String::as_str).collect();
    let added: Vec<&&str> = got_set.difference(&want_set).collect();
    let gone: Vec<&&str> = want_set.difference(&got_set).collect();
    assert!(
        added.is_empty() && gone.is_empty(),
        "facts.gen.json's containers is stale — run \
         `KSAV_BLESS=1 cargo test --test main -- facts::`.\n  now a container: {added:?}\n  \
         no longer one: {gone:?}",
    );

    // By name, not by count. This is the bucket that hid `#סימן` — a container
    // whose prose is its *second* argument, so a one-shape probe failed on arity
    // and filed it under "no content body". The editor then offered a page break
    // inside every siman in the corpus, and the fixture said 36 where 36 was
    // the only thing anybody could have checked.
    let have: BTreeSet<&str> = undecidable.iter().map(String::as_str).collect();
    let pinned: BTreeSet<&str> = UNDECIDABLE.iter().copied().collect();
    let new: Vec<&&str> = have.difference(&pinned).collect();
    let fixed: Vec<&&str> = pinned.difference(&have).collect();
    assert!(
        new.is_empty() && fixed.is_empty(),
        "the set of commands no probe shape can answer for has changed — if a \
         command gained a content body, `SHAPES` in src/containers.rs needs to \
         know how it is called.\n  newly undecidable: {new:?}\n  answered now: {fixed:?}",
    );
}

/// The claim the editor actually makes, on both sides, in both languages.
///
/// The list above is the mechanism; this is the promise. A page break inside a
/// heading blanks the document and inside a title does not, and the editor is
/// only allowed to grey the first.
#[test]
fn a_page_break_fails_in_a_container_and_works_outside_one() {
    for name in ["כותרת1", "h1", "הערה", "fnote", "רשימה", "bullets"] {
        assert_eq!(probe_one(name), Some(true), "#{name} should be a container");
    }
    for name in [
        "שער",
        "title",
        "הדגשה",
        "bold",
        "כותרת_בהערה",
        "note_heading",
    ] {
        assert_eq!(
            probe_one(name),
            Some(false),
            "#{name} should pass a page break through — the editor offers it there"
        );
    }
}
