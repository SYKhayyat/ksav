//! The engine's note index, held to the oracle and to itself (#238, #443).
//!
//! `noteindex.rs` reads notes off Typst's syntax tree and keeps them edit by
//! edit, and it is the only note index there is: the TypeScript walk in
//! `app/src/notes.ts` is deleted (#443). What is left of the comparison is
//! `fixtures/note-oracle.json` — the answers that walk was recorded giving for
//! the repository's own documents, an oracle rather than a second
//! implementation (`app/tools/emit-note-oracle.mjs` freezes the `docs` and
//! still generates the rules), and the properties below that need no second
//! implementation at all: the edit-independence property, the corpus
//! invariants, the hostile nesting shapes, and the app's rules read back as
//! notes.

use ksav_engine::noteindex::{Doc, Rules};
use serde_json::Value;

const FIXTURE: &str = include_str!("fixtures/note-oracle.json");

fn fixture() -> (Rules, Vec<Value>) {
    let v: Value = serde_json::from_str(FIXTURE).expect("note-oracle.json parses");
    let rules = serde_json::from_value(v["rules"].clone()).expect("the rules deserialize");
    let docs = v["docs"].as_array().expect("docs").clone();
    (rules, docs)
}

/// Every command the app's rules call a note body is one note with a body,
/// in the stream its own name says — or in the default stream (#443).
///
/// This is `noteindex.test.mjs`'s rule check, which asked the TypeScript walk
/// and cannot any more: the rules are data the engine reads, so the engine is
/// what proves the data is the note commands it was written for.
#[test]
fn every_body_command_is_one_note_in_its_own_stream() {
    let rules = Rules::app();
    let mut bad = Vec::new();
    let mut checked = 0usize;
    for c in &rules.body {
        checked += 1;
        let text = format!("#{c}[ב]");
        let got = Doc::new(&text, rules.clone()).notes();
        let want = rules
            .fixed
            .get(c)
            .cloned()
            .unwrap_or_else(|| rules.default_series.clone());
        let ok = got.len() == 1
            && got[0].has_body
            && got[0].command.as_str() == c.as_str()
            && got[0].series == want;
        if !ok {
            bad.push(format!(
                "{c}: {:?}, expected one note in {want:?}",
                got.iter()
                    .map(|n| (&n.command, &n.series, n.has_body))
                    .collect::<Vec<_>>()
            ));
        }
    }
    assert!(checked > 10, "the rules carry the body commands");
    assert!(
        bad.is_empty(),
        "{} of {checked} body commands do not read as one note:\n{}",
        bad.len(),
        bad.join("\n")
    );
    // A stream command names its channel in its first positional string.
    for c in &rules.stream {
        let text = format!("#{c}(\"מקורות\")[ב]");
        let got = Doc::new(&text, rules.clone()).notes();
        assert_eq!(got.len(), 1, "{c}: one note");
        assert_eq!(got[0].series, "מקורות", "{c}: the channel it names");
    }
    assert_eq!(
        Doc::new("#הערה[ב]", rules.clone()).notes()[0].series,
        rules.default_series,
        "a plain note is in the default stream"
    );
}

/// An inline note and its deferred spelling are one note: the same command,
/// the same depth, the same prose and the same stream, wherever the bytes are.
///
/// This is the equivalence oracle `deferrednotes.test.mjs` ran over the note
/// index before the walk was deleted (#443); the engine is the index now.
#[test]
fn an_inline_note_and_its_deferred_spelling_index_the_same() {
    let rules = Rules::app();
    let pairs: &[(&str, &str)] = &[
        (
            "פתיחה#הערה[עיין שם] וסוף.",
            "פתיחה#הערה_בשם(\"1\") וסוף.\n\n#גוף_הערה(\"1\")[עיין שם]\n",
        ),
        (
            "א#הערה[חיצונה #הערה_ב[פנימית] סוף] ב.",
            "א#הערה_בשם(\"2\") ב.\n\n#גוף_הערה(\"2\")[חיצונה #הערה_ב[פנימית] סוף]\n",
        ),
        (
            "א#הערה(ערוץ: \"צד\")[בצד] ב.",
            "א#הערה_בשם(\"3\", ערוץ: \"צד\") ב.\n\n#גוף_הערה(\"3\")[בצד]\n",
        ),
        (
            "א#הערתסיום[בסוף] ב.",
            "א#הערה_בשם(\"4\", סוג: \"הערתסיום\") ב.\n\n#גוף_הערה(\"4\")[בסוף]\n",
        ),
    ];
    for (inline, deferred) in pairs {
        let shape = |text: &str| -> Vec<(String, usize, String, String)> {
            Doc::new(text, rules.clone())
                .notes()
                .into_iter()
                .map(|n| {
                    (
                        n.command,
                        n.depth,
                        text[n.body_from..n.body_to].to_owned(),
                        n.series,
                    )
                })
                .collect()
        };
        assert_eq!(
            shape(inline),
            shape(deferred),
            "the two spellings of one note index the same: {inline:?} / {deferred:?}"
        );
    }
}

/// The note shapes the view's tests used to pin by asking the TypeScript walk
/// (#443): a bracket inside a string opens nothing, a half-typed note is
/// listed as far as it got, a note in a note is depth 1 under its parent, and
/// an English deferred marker reads as its own kind.
#[test]
fn the_rule_shapes_the_view_tests_used_to_pin() {
    let rules = Rules::app();
    let rows = |text: &str| Doc::new(text, rules.clone()).notes();
    let got = rows("א#הערה[ב #תמונה(\"צד[ימין\") ג]");
    assert_eq!(got.len(), 1, "a bracket in a string does not end the note");
    assert!(got[0].has_body);
    let unclosed = "א#הערה[חצי";
    let got = rows(unclosed);
    assert_eq!(got.len(), 1, "a half-typed note is still listed");
    assert_eq!(got[0].body_to, unclosed.len(), "as far as it got");
    let nested = "א#הערה[ב#הערה_ב[ג]]";
    let got = rows(nested);
    assert_eq!(got.len(), 2, "a note inside a note is listed too");
    assert_eq!((got[0].depth, got[1].depth), (0, 1));
    assert_eq!(got[1].command, "הערה_ב");
    assert_eq!(
        &nested[got[0].body_from..got[0].body_to],
        "ב#הערה_ב[ג]",
        "the outer body covers the inner note"
    );
    let prose = "פתיחה#הערה[ראשונה #הדגשה[מודגש] סוף] אמצע#הערתסיום[שניה] סיום.";
    let got = rows(prose);
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].command, "הערה");
    assert_eq!(got[1].command, "הערתסיום");
    assert_eq!(
        &prose[got[0].body_from..got[0].body_to],
        "ראשונה #הדגשה[מודגש] סוף"
    );
    assert_eq!((got[0].depth, got[1].depth), (0, 0));
    let plain = rows("#note_named(\"a\")\n\n#note_body(\"a\")[טקסט]");
    assert_eq!(plain.len(), 1);
    assert_eq!(
        plain[0].command, "fnote",
        "a kindless English marker is an fnote"
    );
    let kinded = rows("#note_named(\"b\", kind: endnote)\n\n#note_body(\"b\")[טקסט]");
    assert_eq!(kinded.len(), 1);
    assert_eq!(kinded[0].command, "endnote", "and its own kind stays");
}

/// The markup the notes chooser writes is notes the engine indexes (#443):
/// every case the insertion grid writes indexes at least one note whose
/// offsets lie in its text, and every layout's `bodies` are the prose of the
/// notes it wrote.
#[test]
fn the_markup_the_chooser_writes_is_indexed() {
    let rules = Rules::app();
    let mut bad = Vec::new();
    let insertions: Value = serde_json::from_str(include_str!("fixtures/note-insertions.json"))
        .expect("note-insertions.json parses");
    let mut checked = 0usize;
    for case in insertions["cases"].as_array().expect("cases") {
        let text = case["source"].as_str().expect("source");
        let got = Doc::new(text, rules.clone()).notes();
        checked += 1;
        if got.is_empty() {
            bad.push(format!("{}: no note in {:?}", case["id"], text));
        }
        for n in &got {
            if n.from > n.to
                || n.body_from > n.body_to
                || n.to > text.len()
                || n.body_to > text.len()
            {
                bad.push(format!("{}: out-of-range row in {:?}", case["id"], text));
            }
        }
    }
    assert!(checked > 1000, "the insertion cases are there");
    let layouts: Value = serde_json::from_str(include_str!("fixtures/note-layouts.json"))
        .expect("note-layouts.json parses");
    let mut layouts_checked = 0usize;
    for case in layouts["cases"].as_array().expect("cases") {
        let text = case["source"].as_str().expect("source");
        let got = Doc::new(text, rules.clone()).notes();
        layouts_checked += 1;
        let bodies = case["bodies"].as_array().expect("bodies");
        if got.len() < bodies.len() {
            bad.push(format!(
                "{}: {} notes for {} bodies",
                case["id"],
                got.len(),
                bodies.len()
            ));
        }
        for body in bodies {
            let body = body.as_str().expect("body");
            let found = got
                .iter()
                .any(|n| text[n.body_from..n.body_to].contains(body));
            if !found {
                bad.push(format!("{}: no note whose prose is {body:?}", case["id"]));
            }
        }
    }
    assert!(layouts_checked > 0, "the layout cases are there");
    assert!(
        bad.is_empty(),
        "{} cases the chooser writes are not indexed as notes:\n{}",
        bad.len(),
        bad.iter().take(25).cloned().collect::<Vec<_>>().join("\n")
    );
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
                "{id}\n  oracle:    {}\n  engine:    {}",
                serde_json::to_string(want).unwrap(),
                serde_json::to_string(&got).unwrap()
            ));
        }
    }
    assert!(
        bad.is_empty(),
        "{what}: {} of {} documents disagree with the oracle:\n\n{}",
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

/// Documents built to stress the shapes the corpus does not have (#238's audit
/// note): three notes nested at depth 2, a deferred body inside a nested note,
/// and a deferred pair in a document long enough to cross a block.
const HOSTILE: &[&str] = &[
    "#הערה[א #הערה[ב #הערה[ג]]]",
    "#הערה[חיצונה #הערה_בשם(\"פנימי\")]

סוף.

#גוף_הערה(\"פנימי\")[פנימית]",
    "#כותרת1[פרק]

פסקה ראשונה #הערה_בשם(\"א\") עם סימון.

פסקה שנייה #הערה[רגילה] וגוף.

#כותרת2[תת]

פסקה שלישית #הערה_בשם(\"ב\") ועוד.

#גוף_הערה(\"א\")[גוף ראשון]

#גוף_הערה(\"ב\")[גוף שני]",
];

/// Every row's offsets name its own text, in order, and its depth names a parent
/// that encloses it. This is the invariant the parity oracle cannot state: it
/// holds whether or not a TypeScript copy agrees.
#[test]
fn every_indexed_row_slices_its_own_text_and_names_its_parent() {
    let (rules, docs) = fixture();
    let mut broken = Vec::new();
    let mut checked = 0usize;
    for text in docs
        .iter()
        .map(|d| d["text"].as_str().expect("text"))
        .chain(HOSTILE.iter().copied())
    {
        let len = utf16_len(text);
        let mut doc = Doc::new(text, rules.clone());
        let got = rows(&mut doc);
        let mut spans: Vec<(u64, u64, u64, u64, u64)> = Vec::new();
        for row in &got {
            checked += 1;
            let from = row["from"].as_u64().expect("from");
            let to = row["to"].as_u64().expect("to");
            let body_from = row["bodyFrom"].as_u64().expect("bodyFrom");
            let body_to = row["bodyTo"].as_u64().expect("bodyTo");
            let depth = row["depth"].as_u64().expect("depth");
            if from > to || body_from > body_to || to > len as u64 || body_to > len as u64 {
                broken.push(format!("out of range in {text:?}: {row}"));
            }
            if row["deferred"].is_null() && !(from <= body_from && body_to <= to) {
                broken.push(format!("inline body outside its call in {text:?}: {row}"));
            }
            if let Some(def) = row["deferred"].as_object() {
                let df = def["defFrom"].as_i64().unwrap_or(-1);
                let dt = def["defTo"].as_i64().unwrap_or(-1);
                if (df >= 0 || dt >= 0) && (df < 0 || dt < df || dt as u64 > len as u64) {
                    broken.push(format!("deferred range out of bounds in {text:?}: {row}"));
                }
            }
            spans.push((from, to, body_from, body_to, depth));
        }
        for (i, &(from, _to, body_from, body_to, depth)) in spans.iter().enumerate() {
            if depth == 0 {
                continue;
            }
            let has_parent = spans
                .iter()
                .enumerate()
                .any(|(j, &(pf, pt, pbf, pbt, pd))| {
                    j != i
                        && pd + 1 == depth
                        && ((pf <= from && from <= pt) || (pbf <= body_from && body_to <= pbt))
                });
            if !has_parent {
                broken.push(format!(
                    "a depth-{depth} note in {text:?} has no enclosing parent"
                ));
            }
        }
    }
    assert!(
        checked >= 1,
        "the corpus produced no note rows, so this check measured nothing"
    );
    assert!(
        broken.is_empty(),
        "{} invariant failures:\n{}",
        broken.len(),
        broken
            .iter()
            .take(25)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// The hostile shapes index the same from scratch and after a cut-and-paste, and
/// the three-deep document really is three deep.
#[test]
fn hostile_nesting_is_indexed_and_survives_an_edit() {
    let (rules, _) = fixture();
    let deep = HOSTILE[0];
    let got = rows(&mut Doc::new(deep, rules.clone()));
    let depths: Vec<u64> = got
        .iter()
        .map(|r| r["depth"].as_u64().unwrap_or(0))
        .collect();
    assert_eq!(
        depths,
        vec![0, 1, 2],
        "three nested notes are depth 0, 1, 2"
    );
    // A deferred body inside a nested note is still that note's body.
    let nested = rows(&mut Doc::new(HOSTILE[1], rules.clone()));
    assert!(nested
        .iter()
        .any(|r| !r["deferred"].is_null() && r["depth"] == 1));
    for text in HOSTILE {
        let chars: Vec<char> = text.chars().collect();
        let (a, b) = (chars.len() / 3, chars.len() * 2 / 3);
        let head: String = chars[..a].iter().collect();
        let middle: String = chars[a..b].iter().collect();
        let tail: String = chars[b..].iter().collect();
        let mut doc = Doc::new(&format!("{head}{tail}"), rules.clone());
        let at = utf16_len(&head);
        doc.edit(at, at, &middle).expect("the edit applies");
        let after_edit = rows(&mut doc);
        let fresh = rows(&mut Doc::new(text, rules.clone()));
        assert_eq!(
            after_edit, fresh,
            "the edit independence property failed on {text:?}"
        );
    }
}

/// What the `notes` service costs at the size of a real sefer — #238's step 0,
/// for a quiet machine only:
///
///   cargo test --release --test main -- note_oracle:: -- --ignored --nocapture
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
