//! The engine's note index, held to the editor's (#238).
//!
//! `noteindex.rs` reads notes off Typst's syntax tree and keeps them edit by
//! edit; `app/src/notes.ts` is the index the editor has used until now. While
//! both exist they must agree, note for note and offset for offset, on every
//! document in the repository. `app/tools/emit-note-oracle.mjs` writes what the
//! TypeScript believes, with the rules the app sends; this reads it back and
//! asks the engine the same question — once from scratch, and once after the
//! document has been cut and pasted back together, so the incremental path is
//! held to the same answers as the whole one.

use ksav_engine::noteindex::{Doc, Rules};
use serde_json::Value;

const FIXTURE: &str = include_str!("fixtures/note-oracle.json");

fn fixture() -> (Rules, Vec<Value>) {
    let v: Value = serde_json::from_str(FIXTURE).expect("note-oracle.json parses");
    let rules = serde_json::from_value(v["rules"].clone()).expect("the rules deserialize");
    let docs = v["docs"].as_array().expect("docs").clone();
    (rules, docs)
}

/// The engine's own copy of the rules, for a client that sends none, is the
/// app's: both are written by the same run of `emit-note-oracle.mjs`, and this
/// is what notices one of them edited by hand.
#[test]
fn the_engines_rules_are_the_apps() {
    let v: Value = serde_json::from_str(FIXTURE).expect("note-oracle.json parses");
    let own: Value = serde_json::from_str(include_str!("../assets/note-rules.json"))
        .expect("note-rules.json parses");
    assert_eq!(
        own, v["rules"],
        "rerun `node tools/emit-note-oracle.mjs` in app/"
    );
}

/// The engine's rows.
fn rows(doc: &mut Doc) -> Vec<Value> {
    doc.answer_whole(None)["notes"]
        .as_array()
        .expect("notes")
        .clone()
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Report every disagreement, not the first: a rule that is wrong is wrong on
/// a hundred documents, and the pattern is the diagnosis.
fn check(what: &str, build: impl Fn(&str, &Rules) -> Doc) {
    let (rules, docs) = fixture();
    let mut bad = Vec::new();
    for d in &docs {
        let id = d["id"].as_str().expect("id");
        let text = d["text"].as_str().expect("text");
        let want = d["notes"].as_array().expect("notes");
        let got = rows(&mut build(text, &rules));
        if &got != want {
            bad.push(format!(
                "{id}\n  notes.ts:  {}\n  engine:    {}",
                serde_json::to_string(want).unwrap(),
                serde_json::to_string(&got).unwrap()
            ));
        }
    }
    assert!(
        bad.is_empty(),
        "{what}: {} of {} documents disagree with notes.ts:\n\n{}",
        bad.len(),
        docs.len(),
        bad.iter()
            .take(25)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n\n")
    );
}

#[test]
fn the_engine_finds_the_notes_the_editor_finds() {
    check("from scratch", |text, rules| Doc::new(text, rules.clone()));
}

/// The middle third deleted and typed back: every note that straddles the cut
/// is torn open and closed again, which is the edit an incremental index gets
/// wrong if it gets any wrong.
#[test]
fn an_edited_document_is_indexed_as_if_it_were_new() {
    check("after an edit", |text, rules| {
        let chars: Vec<char> = text.chars().collect();
        let (a, b) = (chars.len() / 3, chars.len() * 2 / 3);
        let head: String = chars[..a].iter().collect();
        let middle: String = chars[a..b].iter().collect();
        let tail: String = chars[b..].iter().collect();
        let mut doc = Doc::new(&format!("{head}{tail}"), rules.clone());
        let at = utf16_len(&head);
        doc.edit(at, at, &middle).expect("the edit applies");
        doc
    });
}

/// The index an edit leaves behind is the index a new document gives, after
/// many edits in a row — the property the incremental answer is spliced for
/// (#320). Every document in the corpus is edited at random, each edit
/// answered from the cache the one before it left, and the result compared
/// with a document built from the edited text.
#[test]
fn the_index_after_edits_is_the_index_of_a_new_document() {
    let (rules, docs) = fixture();
    const PIECES: &[&str] = &[
        "א",
        " ",
        "\n",
        "\n\n",
        "[",
        "]",
        "(",
        ")",
        "#",
        "#הערה[",
        "#הערה[ב]",
        "]",
        "#הערה_בשם[\"ג\"]",
        "#גוף_הערה(\"ג\")[",
        "טקסט",
        "#הדגשה[",
        "//",
        "`",
    ];
    let mut seed: u64 = 0x5eed_2345;
    let mut next = || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize
    };
    // UTF-16 offset to a byte offset in `text`.
    let byte_of = |text: &str, at: usize| -> usize {
        let mut seen = 0;
        for (i, ch) in text.char_indices() {
            if seen == at {
                return i;
            }
            seen += ch.len_utf16();
            if seen > at {
                return i;
            }
        }
        text.len()
    };
    let mut bad = Vec::new();
    for d in &docs {
        let id = d["id"].as_str().expect("id");
        let mut text = d["text"].as_str().expect("text").to_owned();
        let mut doc = Doc::new(&text, rules.clone());
        doc.answer_whole(None);
        for step in 0..4 {
            let at = next() % (text.encode_utf16().count() + 1);
            let cut = (next() % 6).min(text.encode_utf16().count() - at);
            let insert = if next() % 4 == 0 {
                ""
            } else {
                PIECES[next() % PIECES.len()]
            };
            let (from, to) = (byte_of(&text, at), byte_of(&text, at + cut));
            text.replace_range(from..to, insert);
            doc.edit(at, at + cut, insert).expect("the edit applies");
            let got = rows(&mut doc);
            let want = rows(&mut Doc::new(&text, rules.clone()));
            if got != want {
                bad.push(format!(
                    "{id} step {step} at {at} (cut {cut}, insert {insert:?})\n  text: {text:?}\n  got:  {}\n  want: {}",
                    serde_json::to_string(&got).unwrap(),
                    serde_json::to_string(&want).unwrap()
                ));
                break;
            }
        }
    }
    assert!(
        bad.is_empty(),
        "{} of {} documents disagree after a run of edits:\n{}",
        bad.len(),
        docs.len(),
        bad.iter().take(25).cloned().collect::<Vec<_>>().join("\n")
    );
}

/// What the `notes` service costs at the size of a real sefer — #238's step 0,
/// for a quiet machine only:
///
///   cargo test --release --test note_oracle -- --ignored --nocapture
///
/// The document is the corpus's note-bearing documents joined until it is as
/// long as the app bench's largest sefer (634 KB), so it is dense in notes the
/// way a sefer is. It prints the cost of opening it, and of one keystroke typed
/// into the middle of it: the second number is the one that has to fit inside a
/// frame for the editor to ask the engine on every keystroke.
#[test]
#[ignore = "a timing, not a check: run it on a quiet machine"]
fn what_a_keystroke_costs_at_the_size_of_a_sefer() {
    use std::time::Instant;
    const SIZE: usize = 634 * 1024;
    let (rules, docs) = fixture();
    let mut text = String::new();
    'fill: loop {
        for d in &docs {
            text.push_str(d["text"].as_str().expect("text"));
            text.push_str("\n\n");
            if text.len() >= SIZE {
                break 'fill;
            }
        }
    }
    let open = Instant::now();
    let mut doc = Doc::new(&text, rules.clone());
    let opened = open.elapsed();
    let notes = rows(&mut doc).len();
    // Type into the middle of a paragraph: after the first space past the half.
    //
    // The half of this text is a byte offset, and the corpus is Hebrew, so it
    // lands inside a character more often than not: slicing there panicked with
    // "start byte index 324944 is not a char boundary" the first time this ran.
    // Step forward to the next boundary, which is at most three bytes away, and
    // then look for the space from there.
    let half = (text.len() / 2..text.len())
        .find(|i| text.is_char_boundary(*i))
        .expect("a character boundary past the middle");
    let at = half + text[half..].find(' ').expect("a space");
    let at = utf16_len(&text[..at]);
    let rounds = 200;
    let typing = Instant::now();
    for i in 0..rounds {
        let at = at + i;
        doc.edit(at, at, "א").expect("the edit applies");
        doc.answer_whole(None);
    }
    let per_key = typing.elapsed() / rounds as u32;
    println!(
        "{} KB, {notes} notes: open {opened:?}, one keystroke with its answer {per_key:?}",
        text.len() / 1024
    );
}
