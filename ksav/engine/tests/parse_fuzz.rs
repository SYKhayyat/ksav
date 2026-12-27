//! Near-miss mutations of the corpus, for the **panic half** of #372.
//!
//! `app/test/rules/generated.mjs` walks the same family through the server and
//! the TypeScript scanner. That check needs a built binary and a loopback port,
//! so it lives in the latex job. This file is the half the parser itself can
//! answer in seconds, beside `tests/scan_oracle.rs` — no world, no fonts, no
//! layout — and it runs per push because it is cheap.
//!
//! # Why the corpus and not a generated vocabulary
//!
//! `tests/fuzz.rs` already generates documents from the command registry and
//! asks for a verdict. What it cannot generate is a *real* document: 95 notes on
//! a perek, a table of forty rows, a footnote cited inside another footnote's
//! definition. The near-miss family (#365, `TEST-PLAN.md` L5) starts from those
//! and changes one thing — the change a writer's first four seconds produce:
//!
//!   drop a bracket · close the wrong one · nest a note two deep · a note in a
//!   list item · a call inside an argument list · an empty argument · an
//!   unbalanced quote · a `#` with no name · a name from the wrong language ·
//!   a knob with the wrong value type · a 400-character argument · a tab · a
//!   lone RLM · a CRLF
//!
//! Each is a mutation of a real document, so the parsed text is still the shape
//! the engine meets on every keystroke, and each is one edit rather than a
//! random fragment soup.
//!
//! # What is asserted
//!
//! 1. **The parser never panics** on a mutated document, and every offset it
//!    reports (`leaves`, content blocks, raws, call arguments) lies inside the
//!    text and runs forwards. `parse::partition` parses detached — the parser
//!    alone — which is the entire reason this test is seconds.
//! 2. **A compile is a verdict**: `Ok` or a non-empty `Vec<Diagnostic>`, never a
//!    panic and never past `BUDGET`. Compiling is bounded to the mutations of
//!    the *small* corpus documents (`KSAV_FUZZ_COMPILE`, default 32): a
//!    mutated 587 KB sefer is a Typst layout of a mutated 587 KB sefer and does
//!    not belong in a per-push test.
//! 3. **Every refusal names a line in the text it was given** — `line` is
//!    inside the document (one past its last line is allowed, for a document
//!    ending in a newline) and the column is on that line or one past it.
//!    A diagnostic that blames the prelude for a document nobody can fix there
//!    is a refusal that names no line, and it is red here.
//! 4. **No engine prints source syntax**: a document that compiles prints the
//!    text it was given, not `#הערה[` on the page.
//!
//! # Reproducing a failure
//!
//! The seed is the index in the grid and the detail line carries the document,
//! the mutation and the offset — `synth-tiny#0 drop-a-bracket at 12` — so a
//! finding rebuilds its own text instead of being a rumour. Run with
//! `KSAV_FUZZ` large enough to include the index:
//!
//! ```text
//! KSAV_FUZZ=10000 cargo test --release --test main -- parse_fuzz:: -- --nocapture
//! ```
//!
//! That is the exit test's ten thousand mutations of the corpus (#372).
//!
//! # mutants: the check goes red when —
//!
//! Not yet verified by hand (the check was written where a build was not
//! allowed); the intended demonstrations are:
//!
//!   1. `parse::partition` returns offsets past the text (a broken `while` bound
//!      in `parse.rs`'s walk) — rule 1 goes red naming the mutation;
//!   2. `Diagnostic::line` is left `None` for a syntax error — rule 3 goes red;
//!   3. the compile sample is empty (a `KSAV_FUZZ_COMPILE=0` typo) — the
//!      anti-vacuity assertion at the end goes red.

use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ksav_engine::parse::partition;
use ksav_engine::{probe, DocConfig};

/// How long one mutated document may take to compile. The same budget
/// `tests/fuzz.rs` holds the generated corpus to: a compile that never finishes
/// is a stalled window rather than a crash.
const BUDGET: Duration = Duration::from_secs(20);

/// Documents at or under this many bytes are the ones whose mutations are
/// compiled, as well as parsed. A mutated 587 KB sefer is a layout of a mutated
/// 587 KB sefer.
const SMALL: usize = 8_000;

/// The near-miss family: one edit, from the list `TEST-PLAN.md` L5 states.
const MUTATIONS: &[&str] = &[
    "drop-a-bracket",
    "close-the-wrong-bracket",
    "nest-a-note-two-deep",
    "note-in-a-list-item",
    "call-in-an-argument-list",
    "empty-argument",
    "unbalanced-quote",
    "hash-with-no-name",
    "name-from-the-wrong-language",
    "knob-with-the-wrong-value-type",
    "a-400-character-argument",
    "tab",
    "lone-RLM",
    "CRLF",
];

// ---------------------------------------------------------------- the corpus

fn engine_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

/// The ksav body of one Org document, through the engine's own importer —
/// the same conversion the app's `/format` service answers (`fromOrg`), not a
/// second reader written here.
fn import(org: &str, name: &str) -> String {
    let request = serde_json::json!({ "from": "org", "to": "ksav", "text": org }).to_string();
    let reply = ksav_engine::docformat::format_request(&request).json();
    let value: serde_json::Value = serde_json::from_str(&reply)
        .unwrap_or_else(|e| panic!("{name}: the format service answered non-JSON: {e}\n{reply}"));
    assert_eq!(value["ok"], true, "{name}: the Org import refused: {reply}");
    value["body"]
        .as_str()
        .unwrap_or_else(|| panic!("{name}: the import answered no body: {reply}"))
        .to_string()
}

/// One corpus document: its name and its ksav body.
struct Doc {
    name: String,
    body: String,
}

/// The #365 corpus, read the way `app/test/rules/corpus.mjs` reads it: the Org
/// documents in `app/test/rules/corpus/` plus `UAT.org` at the root, or every
/// Org file in `KSAV_CORPUS_DIR` when that is set (the whole bale, without
/// committing it).
fn corpus() -> Vec<Doc> {
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(dir) = std::env::var("KSAV_CORPUS_DIR") {
        let dir = PathBuf::from(dir);
        let mut here: Vec<PathBuf> = std::fs::read_dir(&dir)
            .unwrap_or_else(|e| panic!("KSAV_CORPUS_DIR {}: {e}", dir.display()))
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "org"))
            .collect();
        here.sort();
        for path in here {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "?".to_string());
            files.push((name, path));
        }
    } else {
        let folder = engine_dir().join("../app/test/rules/corpus");
        let mut here: Vec<PathBuf> = std::fs::read_dir(&folder)
            .unwrap_or_else(|e| panic!("{}: {e}", folder.display()))
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "org"))
            .collect();
        here.sort();
        for path in here {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "?".to_string());
            files.push((name, path));
        }
        // `UAT.org` lives at the repository root, not in the folder.
        files.push(("uat".to_string(), engine_dir().join("../../UAT.org")));
    }
    let mut docs: Vec<Doc> = Vec::new();
    for (name, path) in files {
        let org =
            std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let body = import(&org, &name);
        docs.push(Doc { name, body });
    }
    assert!(
        docs.len() >= 10,
        "the corpus has shrunk to {} documents — this test is only as good as the shapes it is read over",
        docs.len()
    );
    docs
}

// ---------------------------------------------------------------- the mutations

/// A tiny LCG, the same shape as `tests/fuzz.rs`'s: deterministic and printed.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }

    fn upto(&mut self, n: usize) -> usize {
        (self.next() as usize) % n.max(1)
    }
}

/// The byte offset of every character boundary in `text`.
fn char_starts(text: &str) -> Vec<usize> {
    text.char_indices().map(|(i, _)| i).collect()
}

/// `(start, end)` in bytes for every line; `end` is the index of the newline
/// that ends the line, or `text.len()` for a last line that has none.
fn line_spans(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = 0;
    for (i, b) in text.bytes().enumerate() {
        if b == b'\n' {
            out.push((start, i));
            start = i + 1;
        }
    }
    out.push((start, text.len()));
    out
}

fn insert_at(text: &str, at: usize, what: &str) -> String {
    let mut out = String::with_capacity(text.len() + what.len());
    out.push_str(&text[..at]);
    out.push_str(what);
    out.push_str(&text[at..]);
    out
}

/// One near-miss edit, and where it landed. `None` when the document has no
/// place for that edit (no bracket to drop, no list item to put a note in).
fn mutate(kind: &str, text: &str, rng: &mut Rng) -> Option<(String, String)> {
    let chars = char_starts(text);
    let lines = line_spans(text);
    let line = |rng: &mut Rng| lines[rng.upto(lines.len())];
    match kind {
        "drop-a-bracket" => {
            let spots: Vec<usize> = text.match_indices(['[', ']']).map(|(i, _)| i).collect();
            let at = *spots.get(rng.upto(spots.len()))?;
            let mut out = String::with_capacity(text.len());
            out.push_str(&text[..at]);
            out.push_str(&text[at + 1..]);
            Some((format!("bracket at byte {at}"), out))
        }
        "close-the-wrong-bracket" => {
            let spots: Vec<usize> = text.match_indices(']').map(|(i, _)| i).collect();
            let at = *spots.get(rng.upto(spots.len()))?;
            let mut out = String::with_capacity(text.len());
            out.push_str(&text[..at]);
            out.push(')');
            out.push_str(&text[at + 1..]);
            Some((format!("a ] at byte {at} closed with )"), out))
        }
        "nest-a-note-two-deep" => {
            let (_, end) = line(rng);
            Some((
                format!("after the line ending at byte {end}"),
                insert_at(text, end, "\n\n#הערה[הערה ראשונה #הערה[הערה שנייה]]\n"),
            ))
        }
        "note-in-a-list-item" => {
            let lists: Vec<usize> = lines
                .iter()
                .enumerate()
                .filter(|(_, (s, e))| {
                    let t = text[*s..*e].trim_start();
                    t.starts_with("- ")
                        || t.starts_with("+ ")
                        || t.starts_with("* ")
                        || t.split_once('.').is_some_and(|(n, rest)| {
                            !n.is_empty()
                                && n.chars().all(|c| c.is_ascii_digit())
                                && rest.starts_with(' ')
                        })
                })
                .map(|(i, _)| i)
                .collect();
            if let Some(&i) = lists.get(rng.upto(lists.len())) {
                let (_, end) = lines[i];
                Some((
                    format!("line {}", i + 1),
                    insert_at(text, end, " #הערה[הערה בתוך פריט]"),
                ))
            } else {
                Some((
                    "no list item: one was appended".to_string(),
                    format!("{text}\n- פריט #הערה[הערה בתוך פריט]\n"),
                ))
            }
        }
        "call-in-an-argument-list" => {
            let spots: Vec<usize> = text.match_indices('(').map(|(i, _)| i).collect();
            if let Some(&at) = spots.get(rng.upto(spots.len())) {
                Some((
                    format!("inside the ( at byte {at}"),
                    insert_at(text, at + 1, "#הדגשה[בתוך ארגומנט]"),
                ))
            } else {
                Some((
                    "no ( in the document: one was appended".to_string(),
                    format!("{text}\n\n#רשימה(#הדגשה[בתוך ארגומנט], פריט[שני])\n"),
                ))
            }
        }
        "empty-argument" => {
            let spots: Vec<usize> = text.match_indices('(').map(|(i, _)| i).collect();
            if let Some(&at) = spots.get(rng.upto(spots.len())) {
                Some((
                    format!("after the ( at byte {at}"),
                    insert_at(text, at + 1, ","),
                ))
            } else {
                Some((
                    "no ( in the document: an empty call was appended".to_string(),
                    format!("{text}\n\n#הדגשה()\n"),
                ))
            }
        }
        "unbalanced-quote" => {
            let at = rng.upto(lines.len());
            let (_, end) = lines[at];
            Some((format!("line {}", at + 1), insert_at(text, end, "\"")))
        }
        "hash-with-no-name" => {
            let at = rng.upto(lines.len());
            let (_, end) = lines[at];
            Some((format!("line {}", at + 1), insert_at(text, end, " #")))
        }
        "name-from-the-wrong-language" => {
            // Typst's own word for a heading where Ksav's `#כותרת1` belongs: a
            // name from the compiler's language, not this product's registry.
            let (_, end) = line(rng);
            Some((
                format!("Typst's #heading after byte {end}"),
                insert_at(text, end, "\n\n#heading[כותרת]\n"),
            ))
        }
        "knob-with-the-wrong-value-type" => {
            let (_, end) = line(rng);
            Some((
                format!("a heading level given as words after byte {end}"),
                insert_at(text, end, "\n\n#כותרת(רמה: \"ארבע\")[כותרת]\n"),
            ))
        }
        "a-400-character-argument" => {
            let (_, end) = line(rng);
            let arg = "א".repeat(400);
            Some((
                format!("a 400-character argument after byte {end}"),
                insert_at(text, end, &format!("\n\n#הדגשה[{arg}]\n")),
            ))
        }
        "tab" => {
            let at = chars[rng.upto(chars.len())];
            Some((format!("a tab at byte {at}"), insert_at(text, at, "\t")))
        }
        "lone-RLM" => {
            let (start, _) = line(rng);
            Some((
                format!("a lone RLM at byte {start}"),
                insert_at(text, start, "\u{200F}"),
            ))
        }
        "CRLF" => {
            let at = rng.upto(lines.len());
            let (_, end) = lines[at];
            if end >= text.len() {
                return Some((
                    "the last line has no newline: a CRLF line was appended".to_string(),
                    format!("{text}\r\n"),
                ));
            }
            let mut out = String::with_capacity(text.len() + 1);
            out.push_str(&text[..end]);
            out.push_str("\r\n");
            out.push_str(&text[end + 1..]);
            Some((format!("the newline after line {}", at + 1), out))
        }
        other => panic!("unknown mutation `{other}` in MUTATIONS"),
    }
}

/// `count` mutations, round robin over the corpus and the kinds — the same
/// ordering `app/test/rules/generated.mjs` uses, so a doc's index is the seed.
fn population(docs: &[Doc], count: usize) -> Vec<(usize, String, String, String)> {
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let doc = &docs[i % docs.len()];
        let kind = MUTATIONS[(i / docs.len()) % MUTATIONS.len()];
        let mut rng = Rng(1_000 + i as u64);
        if let Some((place, text)) = mutate(kind, &doc.body, &mut rng) {
            out.push((i, doc.name.clone(), format!("{kind} {place}"), text));
        }
    }
    out
}

// ---------------------------------------------------------------- the tests

/// The panic half: ten thousand mutations of the corpus, parsed with no world
/// (`KSAV_FUZZ=10000`), or the whole one-pass grid per push (224).
#[test]
fn a_near_miss_mutation_of_the_corpus_is_a_verdict_from_the_parser() {
    let docs = corpus();
    // `KSAV_FUZZ` widens the grid on a desk. In CI the per-push grid is the
    // default: an exported value that leaked into the runner would turn the
    // engine job into an hours-long run, and the nightly's big walk is the node
    // rules' (`generated.mjs`, where the workflow sets `KSAV_FUZZ=400` on
    // purpose), not this test's. So the knob is honoured only outside CI.
    let asked = if std::env::var_os("CI").is_some() {
        None
    } else {
        std::env::var("KSAV_FUZZ")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
    };
    let count = asked.unwrap_or(MUTATIONS.len() * docs.len()).max(1);
    let made = population(&docs, count);
    assert!(
        made.len() >= count / 2,
        "only {} of {count} mutations were made — the corpus no longer has the shapes this test mutates",
        made.len()
    );

    let mut leaves = 0usize;
    for (seed, name, what, text) in &made {
        let id = format!("{name}#{seed} {what}");
        let parsed = std::panic::catch_unwind(AssertUnwindSafe(|| partition(text)));
        let part = parsed
            .unwrap_or_else(|_| panic!("{id}: the parser panicked on this document:\n{text:?}"));
        let limit = text.len();
        for leaf in &part.leaves {
            assert!(
                leaf.from <= leaf.to && leaf.to <= limit,
                "{id}: a leaf runs {}..{} of a {limit}-byte document",
                leaf.from,
                leaf.to
            );
            leaves += 1;
        }
        for block in &part.content_blocks {
            assert!(
                block.from <= block.to && block.to <= limit,
                "{id}: a content block runs {}..{} of a {limit}-byte document",
                block.from,
                block.to
            );
        }
        for raw in &part.raws {
            assert!(
                raw.from <= raw.to && raw.to <= limit,
                "{id}: a raw region runs {}..{} of a {limit}-byte document",
                raw.from,
                raw.to
            );
        }
        for call in &part.calls {
            if let Some((from, to)) = call.args {
                assert!(
                    from <= to && to <= limit,
                    "{id}: the arguments of `#{}` run {from}..{to} of a {limit}-byte document",
                    call.name
                );
            }
        }
    }
    println!(
        "{} mutations of {} documents parsed, {leaves} leaves, no panic",
        made.len(),
        docs.len()
    );
}

/// The compile half on the small documents: every refusal names a line of the
/// text it was given, and a document that compiles prints no source syntax.
///
/// `KSAV_FUZZ_COMPILE` sets how many mutations are compiled (default 32).
#[test]
fn a_mutated_small_document_is_a_refusal_naming_a_line_or_a_page_without_syntax() {
    let docs = corpus();
    let small: Vec<Doc> = docs.into_iter().filter(|d| d.body.len() <= SMALL).collect();
    assert!(
        small.len() >= 5,
        "only {} small corpus documents — the compile sample would measure almost nothing",
        small.len()
    );
    // The knob widens the compiled sample on a desk; in CI the per-push 32 is
    // what runs, so a stray export cannot stretch the engine job (see
    // `KSAV_FUZZ` above).
    let count = if std::env::var_os("CI").is_some() {
        32
    } else {
        std::env::var("KSAV_FUZZ_COMPILE")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(32)
    };
    let made = population(&small, count);

    let cfg = DocConfig::default();
    let mut compiled = 0usize;
    let mut refused = 0usize;
    for (seed, name, what, text) in &made {
        let id = format!("{name}#{seed} {what}");
        let started = Instant::now();
        let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| probe::layout(text, &cfg)));
        let elapsed = started.elapsed();
        match outcome {
            Ok(Ok(doc)) => {
                compiled += 1;
                // No printed source syntax: a document prints its text, not the
                // command that asked for it. A `#` followed by a letter in the
                // page text is the signature.
                let printed: String = probe::text_runs(&doc)
                    .into_iter()
                    .map(|r| r.text)
                    .collect::<Vec<_>>()
                    .join("");
                // A `#` the writer escaped (`\#`) is their own text, not a
                // command that leaked: allow as many literal hashes as the
                // document wrote escapes for.
                let escaped = text.matches("\\#").count();
                let mut seen = 0usize;
                let mut chars = printed.chars().peekable();
                while let Some(c) = chars.next() {
                    if c == '#' && chars.peek().is_some_and(|n| (*n).is_alphabetic()) {
                        seen += 1;
                        if seen > escaped {
                            panic!(
                                "{id}: the engine printed source syntax on the page:\n{printed}\n\
                                 Document:\n{text:?}"
                            );
                        }
                    }
                }
            }
            Ok(Err(diags)) => {
                refused += 1;
                assert!(
                    !diags.is_empty(),
                    "{id}: a failed compile must say why. Document:\n{text:?}"
                );
                let lines = text.lines().count().max(1);
                for d in &diags {
                    if d.severity != "error" {
                        continue;
                    }
                    assert!(
                        d.line.is_some(),
                        "{id}: a refusal names no line. Message: {}. Document:\n{text:?}",
                        d.message
                    );
                    let line = d.line.unwrap_or(0);
                    assert!(
                        (1..=lines + 1).contains(&line),
                        "{id}: a refusal points at line {line} of a {lines}-line document. \
                         Message: {}",
                        d.message
                    );
                    if let Some(column) = d.column {
                        let width = text
                            .lines()
                            .nth(line.saturating_sub(1))
                            .map(|l| l.chars().count())
                            .unwrap_or(0);
                        assert!(
                            column >= 1 && column <= width + 1,
                            "{id}: a refusal points at column {column} of a {width}-character \
                             line ({line}). Message: {}",
                            d.message
                        );
                    }
                }
            }
            Err(_) => panic!(
                "{id}: this document panicked the engine. Document:\n{text:?}\n\
                 Run `population` with seed {seed} in tests/parse_fuzz.rs to get it back."
            ),
        }
        assert!(
            elapsed < BUDGET,
            "{id}: compiling took {elapsed:?}, past the {BUDGET:?} budget. Document:\n{text:?}"
        );
    }
    // Anti-vacuity in both directions: a sample that refused everything would
    // never reach the printed-text rule, and one that compiled everything would
    // never reach the diagnostic rule.
    assert!(
        compiled > 0,
        "none of the {} compiled mutations compiled — the sample is not reaching layout",
        made.len()
    );
    assert!(
        refused > 0,
        "every one of the {} mutations compiled — the near-miss family stopped being a near-miss \
         (or the mutations stopped mutating anything)",
        made.len()
    );
    println!(
        "{} small-document mutations: {compiled} compiled, {refused} refused, all answered",
        made.len()
    );
}
