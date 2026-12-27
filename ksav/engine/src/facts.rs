//! Everything the client generates from the engine, as **values**.
//!
//! # The finding this module answers
//!
//! Four tables in this crate were read by the app's generators by *parsing Rust
//! source text*:
//!
//!   - `impl Default for DocConfig` — `src.indexOf("impl Default for DocConfig")`
//!     then `.slice`, then a regex per field.
//!   - `pub static NOTICES` — slice to `\n];`, split on `Notice {`, regex per field.
//!   - `pub static COMMANDS` — a character-level reader of the `cmd!` macro.
//!   - `pub const SERVICES` — one regex, anchored to one `svc(…)` per line.
//!
//! Two of those had noticed the danger and answered it with a warning:
//! `services.rs` carries a `#[rustfmt::skip]` and a paragraph saying its
//! formatting is a build input. `impl Default for DocConfig` carried nothing —
//! so **reflowing that block changed what the client shipped as its defaults,
//! silently**, because the Rust value always wins on the wire and the app's
//! sliders would simply have read a different number from the page.
//!
//! A `#[rustfmt::skip]` is a symptom fence: it stops one tool from reformatting
//! one table, and says nothing about a human doing it, about a field gaining a
//! comment on its own line, or about the three tables that had no skip. The
//! cause is that **a value crossed a language boundary as source text**. So it
//! stops crossing as text. This module serialises the four tables; the artefact
//! is `engine/facts.gen.json`; `app/tools/facts.mjs` reads that and nothing else.
//! Reflow any of the four files however you like and the client ships exactly
//! the same bytes.
//!
//! # The artefact, and why it is committed
//!
//! `npm test` is a 3-second inner loop with no Rust toolchain in it, on purpose,
//! and `app/tools/*.mjs` run on a clone that has never built the engine. So the
//! JSON is generated, committed and read — the same arrangement `engine.gen.ts`
//! and `services.gen.ts` already are, moved one step back up the chain so that
//! the *first* generated thing is produced by the compiler that owns the values.
//!
//! Regenerate and fence it from here:
//!
//! ```text
//! cargo test --test main -- facts::              # fails if facts.gen.json is stale
//! KSAV_BLESS=1 cargo test --test main -- facts:: # rewrite it
//! ```
//!
//! # What still reads text, and why that is not the same thing
//!
//! `app/tools/facts.mjs` counts declarations — `cmd!(`, `svc(`, `Notice {`, and
//! `pub ` inside `struct DocConfig` — and refuses when a count disagrees with
//! the JSON. That is a text scan of Rust and it is deliberately kept, because it
//! is the *opposite* failure mode: a count that is wrong can only ever produce a
//! loud refusal, never a wrong value, and it is invariant under every reflow
//! rustfmt can perform (a `svc(…)` broken across seven lines is still one
//! `svc(`). It exists so that a Rust edit that was never blessed is caught by
//! `npm test` too, and not only by CI's `cargo test`.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::Serialize;

use crate::commands::{Command, COMMANDS};
use crate::diagnostics::PreludeData;
use crate::notices::{Notice, NOTICES};
use crate::services::{Service, SERVICES};
use crate::DocConfig;

/// One service, without the function pointer.
///
/// `Service::call` is a `fn(&str) -> String` and there is nothing to say about
/// it on the other side of the seam; everything else on the row is a fact about
/// the service rather than about the build, which is why all four targets carry
/// the whole table.
#[derive(Serialize)]
pub struct ServiceFact {
    pub name: &'static str,
    /// `"get"` or `"post"`. The client maps these to the uppercase spelling
    /// `fetch` wants; the engine's own vocabulary is what travels.
    pub method: &'static str,
    pub path: &'static str,
    /// `"layout"`, `"work"` or `"quick"`.
    pub cost: &'static str,
    /// `"all"` or `"native"`.
    pub reach: &'static str,
}

impl ServiceFact {
    fn of(s: &'static Service) -> Self {
        use crate::services::{Cost, Method, Reach};
        ServiceFact {
            name: s.name,
            method: match s.method {
                Method::Get => "get",
                Method::Post => "post",
            },
            path: s.path,
            cost: match s.cost {
                Cost::Layout => "layout",
                Cost::Work => "work",
                Cost::Quick => "quick",
            },
            reach: match s.reach {
                Reach::All => "all",
                Reach::Native => "native",
            },
        }
    }
}

/// The Hebrew character rules, for the generators that are not Rust.
///
/// `girsa-hebrew` is the authority and every Rust caller simply calls it. Two
/// things in this repository cannot: `engine/typst/ksav.typ`, which is a Typst
/// prelude, and `tools/build_lexicon.py`, which is Python. Both had written the
/// tables out by hand, and the Python one was **wrong in the way that
/// mattered** — it deleted maqaf, paseq and sof pasuq instead of breaking on
/// them, so the corpus it built absorbed `אֶת־הַשָּׁמַיִם` as the single word
/// `אתהשמים` and the shipped dictionary carried eighty-odd non-words.
///
/// It agreed with the checker, which had made the identical omission. Two wrong
/// copies agreeing is the failure mode this whole file exists against, and the
/// answer is the same one: the value crosses the seam **as a value**.
#[derive(Serialize)]
pub struct HebrewFacts {
    /// Hebrew punctuation that lives inside the combining-mark block and
    /// separates words rather than decorating one: ־ maqaf, ׀ paseq, ׃ sof
    /// pasuq, ׆ nun hafukha. A reader that strips these glues two words into
    /// one; a reader that keeps them inside a token never splits at all.
    pub word_breaking: Vec<char>,
    /// The first and last code point of the combining-mark block, inclusive.
    /// Everything in it except `word_breaking` is stripped.
    pub mark_range: (char, char),
    /// The letters Hebrew attaches to the front of a word, `ד` included.
    pub prefix_letters: Vec<char>,
    /// Every spelling of a geresh, and the one character they fold to.
    pub geresh: (Vec<char>, char),
    /// Every spelling of gershayim, and the one character they fold to.
    pub gershayim: (Vec<char>, char),
}

/// Measured off `girsa-hebrew`'s own predicates rather than re-listed here.
///
/// Sweeping the range and asking is what makes this a *reading* of the crate
/// instead of a sixth copy of the table with an extra step. A predicate that
/// changes shows up here on the next `KSAV_BLESS=1`.
fn hebrew_facts() -> HebrewFacts {
    let block: Vec<char> = ('\u{0591}'..='\u{05C7}').collect();
    let letters: Vec<char> = ('\u{05D0}'..='\u{05EA}').collect();
    let quotes: Vec<char> = [
        '\u{05F3}', '\'', '\u{2018}', '\u{2019}', '\u{05F4}', '"', '\u{201C}', '\u{201D}',
    ]
    .into_iter()
    .collect();
    HebrewFacts {
        word_breaking: block
            .iter()
            .copied()
            .filter(|c| girsa_hebrew::is_word_breaking_punctuation(*c))
            .collect(),
        mark_range: ('\u{0591}', '\u{05C7}'),
        prefix_letters: letters
            .into_iter()
            .filter(|c| girsa_hebrew::PREFIX_LETTERS.contains(c))
            .collect(),
        geresh: (
            quotes
                .iter()
                .copied()
                .filter(|c| girsa_hebrew::is_geresh(*c))
                .collect(),
            girsa_hebrew::CANONICAL_GERESH,
        ),
        gershayim: (
            quotes
                .iter()
                .copied()
                .filter(|c| girsa_hebrew::is_gershayim(*c))
                .collect(),
            girsa_hebrew::CANONICAL_GERSHAYIM,
        ),
    }
}

/// One paper the product offers, as the engine states it.
///
/// The fourth copy of the paper-size table (#106) hid in `exports.ts` as
/// `PAPER_CSS`, four papers wide, so a B5 sefer exported to Word carried
/// `@page { size: 21cm 29.7cm }` — A4 — and printed wrong. The front end cannot
/// import `src/lib.rs`, so the table crosses here, generated like the rest, and
/// `exports.ts` reads it instead of holding its own.
#[derive(Serialize)]
pub struct PaperFact {
    /// The canonical name — what `_pg_paper_width`, the drawer and this agree on.
    pub name: &'static str,
    /// The label a chooser shows.
    pub label: &'static str,
    /// The CSS `size` value for an export, in centimetres.
    pub css: String,
    /// Width and height in centimetres, for a fence to compare against.
    pub w_cm: f64,
    pub h_cm: f64,
}

/// Every paper the product offers, measured from the one table.
///
/// `PAPERS` is the list of names; the dimensions come from `paper_cm_of`, so
/// adding a name in one place adds it everywhere, and a name with no entry
/// panics here rather than exporting A4 silently.
fn paper_facts() -> Vec<PaperFact> {
    crate::PAPERS
        .iter()
        .map(|name| {
            let (w_cm, h_cm) = crate::paper_cm_of(name)
                .unwrap_or_else(|| panic!("{name} is in PAPERS and not in paper_cm_of"));
            PaperFact {
                name,
                label: paper_label(name),
                css: crate::paper_css(name),
                w_cm,
                h_cm,
            }
        })
        .collect()
}

/// The label a paper chooser shows: the name in the spelling a writer reads.
fn paper_label(name: &str) -> &'static str {
    match name {
        "a2" => "A2",
        "a3" => "A3",
        "a4" => "A4",
        "a5" => "A5",
        "a6" => "A6",
        "iso-b4" => "B4",
        "iso-b5" => "B5",
        "iso-b6" => "B6",
        "us-letter" => "Letter",
        "us-legal" => "Legal",
        _ => "A4",
    }
}

/// The field names of one `Template`, as serde writes them.
///
/// A real one and not a synthesised value: `TEMPLATES` is never empty (the
/// engine ships twelve), and serialising the first is the only reading that
/// honours every serde attribute the struct carries or may grow.
fn template_fields() -> Vec<String> {
    let Some(first) = crate::templates::TEMPLATES.first() else {
        return Vec::new();
    };
    match serde_json::to_value(first) {
        Ok(serde_json::Value::Object(map)) => map.keys().cloned().collect(),
        _ => Vec::new(),
    }
}

/// The prelude's fixed vocabularies, as Typst's parse of it states them.
///
/// Each is a `#let _x = ("a", "b", …)` in `ksav.typ` and each is a set the
/// engine compares a writer's value against. `app/tools/emit-engine.mjs` read
/// them by scanning the prelude's text with `indexOf`, a paren counter and a
/// string regex; the tree knows what a comment is and what a string is, so it
/// does the reading now.
#[derive(Serialize)]
pub struct Vocabularies {
    /// `_rg_own` — the keys `#אזור` accepts.
    pub region_keys: Vec<String>,
    /// `_ap_spill_moves` — the overflow moves a writer may choose.
    pub spill_moves: Vec<String>,
    /// `_ap_spill_always` — the moves that always apply.
    pub spill_always: Vec<String>,
    /// `_rg_over` — the overflow policies.
    pub overflow_policies: Vec<String>,
    /// `_eh_parts` then `_xa_kinds` — the ingredients of an entry head and the
    /// addresses a cross-reference points at, as one choice. The prelude keeps
    /// them in two tuples because only the second is also an address; a writer
    /// deciding what an entry says before it says anything of its own is making
    /// one choice.
    pub head_parts: Vec<String>,
    /// `_rg_grid_units` — the units a grid region is synchronised on.
    pub grid_units: Vec<String>,
    /// `_rg_empty_kinds` — what an empty cell does.
    pub empty_cells: Vec<String>,
    /// `_rg_over_plan` — what a channel with no column in its row does.
    pub leftovers: Vec<String>,
}

/// One tuple the prelude must bind, failing loudly if it does not.
///
/// An empty vocabulary is a control with no options and looks like a design
/// decision, which is what the generator's own floor check said before this
/// moved here.
fn vocabulary_tuple(prelude: &PreludeData, name: &str) -> Vec<String> {
    let items = prelude
        .tuple(name)
        .unwrap_or_else(|| panic!("the prelude binds no #let {name} = (…)"));
    assert!(
        !items.is_empty(),
        "#let {name} parsed as empty — the walk is wrong, not the prelude"
    );
    items.to_vec()
}

fn vocabularies(prelude: &PreludeData) -> Vocabularies {
    let mut head_parts = vocabulary_tuple(prelude, "_eh_parts");
    head_parts.extend(vocabulary_tuple(prelude, "_xa_kinds"));
    Vocabularies {
        region_keys: vocabulary_tuple(prelude, "_rg_own"),
        spill_moves: vocabulary_tuple(prelude, "_ap_spill_moves"),
        spill_always: vocabulary_tuple(prelude, "_ap_spill_always"),
        overflow_policies: vocabulary_tuple(prelude, "_rg_over"),
        head_parts,
        grid_units: vocabulary_tuple(prelude, "_rg_grid_units"),
        empty_cells: vocabulary_tuple(prelude, "_rg_empty_kinds"),
        leftovers: vocabulary_tuple(prelude, "_rg_over_plan"),
    }
}

fn structural_children(prelude: &PreludeData) -> BTreeMap<String, Vec<String>> {
    assert!(
        !prelude.parents.is_empty(),
        "the prelude's _kd_parents read empty — the walk is wrong, not the prelude"
    );
    prelude.parents.iter().cloned().collect()
}

/// The four tables the app generates from, as one document.
#[derive(Serialize)]
pub struct Facts {
    /// `DocConfig::default()`, field for field. A `None` per-edge margin
    /// serialises as `null`, which is what the app reads as *absent* — and
    /// absent means "follow the uniform margin", an instruction no number can
    /// stand in for.
    pub doc_defaults: DocConfig,
    pub commands: &'static [Command],
    /// Each palette command an engine does not print as asked, and why: the
    /// capability table read over the palette, so the editor can dim what the
    /// document's engine refuses without a request per keystroke.
    pub command_support: Vec<crate::model::capability::CommandSupport>,
    pub notices: &'static [Notice],
    pub services: Vec<ServiceFact>,
    /// The operations the `git` service answers.
    ///
    /// The registry's own lesson, one level down. `git` is a single service
    /// with a `op` field, so the *name of the operation* is the wire — and a
    /// client keeping its own list of what git can be asked for is exactly the
    /// arrangement `services.rs` exists to have got rid of. Generated into the
    /// client's typed union, so a button wired to an operation the engine does
    /// not answer is a `tsc` error rather than a refusal at the writer.
    pub git_ops: &'static [&'static str],
    /// Read by `tools/build_lexicon.py`, which has no other way to reach
    /// `girsa-hebrew`.
    pub hebrew: HebrewFacts,
    /// The field names of `templates::Template`, in declaration order.
    ///
    /// **Not the templates.** Their bodies are twelve whole documents and the
    /// app fetches them from `/templates` at runtime; what crosses here is the
    /// *shape*, because that is the part the client was re-typing.
    ///
    /// `TemplateDef` in `api.ts` was a hand-written mirror of this struct — the
    /// one Rust→TypeScript table with none of this module's protection. A field
    /// added in Rust simply never reached the client, and a field renamed
    /// silently became `undefined` at every use, which is the failure mode this
    /// whole file exists against.
    ///
    /// Measured by serialising a real `Template` rather than listed here, so a
    /// field that gains `#[serde(rename)]` crosses under the name it goes on the
    /// wire with.
    pub template_fields: Vec<String>,
    /// Every character Typst reads as markup inside a `[…]` body.
    ///
    /// The client had five of these and the shared crate had ten, and both
    /// wrote `#מראה_מקום(מקור: …)[…]` from the same Girsa `display` string. The
    /// five it was missing — `* _ < > @` — are strong, emph, a label and a ref,
    /// and Sefaria titles contain them. See `src/escape.rs`.
    pub markup_escapes: String,
    /// Every paper the product offers, with its label and its CSS `size`.
    /// The paper-size table written twice, in two languages, disagreeing (#106).
    /// `exports.ts`'s `PAPER_CSS` was the copy the audit missed: four papers,
    /// no B5, no Legal, and an A4 fallback. It is generated from
    /// `lib.rs::paper_cm_of` now, so the Word envelope and the laid-out page
    /// cannot name two different sheets.
    pub papers: Vec<PaperFact>,
    /// The old spellings and the canonical one each means, `(alias, canonical)`.
    ///
    /// The client's chooser has to mark the right row selected for a document
    /// that still says `b5`, and getting that wrong is a chooser that shows A4
    /// for a B5 sefer — the same silent substitution this issue is about, moved
    /// into the UI. Generated so both sides share one list.
    pub paper_aliases: &'static [(&'static str, &'static str)],
    /// The English parameter vocabulary: the flat `_en_params` table and every
    /// `_en` wrapper's `extra:`, as Typst's parse of the prelude states them.
    ///
    /// **Not read by regex.** `emit-engine.mjs` used to find
    /// `"#let _en_params = ("` and `"extra: ("` by substring, count parentheses
    /// to the close, and split on commas — the same failure mode this module
    /// exists to end, one layer over, at the English seam. A param *rename* is
    /// the normal edit there and it passed the floor checks while shipping a
    /// wrong English snippet. Declaration order is preserved because the first
    /// English spelling of a Hebrew word wins when the client builds `PARAM_EN`.
    /// The compile budget when `KSAV_COMPILE_TIMEOUT_MS` is unset, in ms.
    ///
    /// It crosses as a value because the client needs it as one: `transports.ts`
    /// carried its own `20_000` under a comment claiming it mirrored the
    /// server's, and only the server could be moved (#109). A test compares this
    /// fact with `app/src/compiletime.ts`'s default, so the two cannot drift
    /// without one of them saying so.
    ///
    /// The value behind it is [`DEFAULT_COMPILE_TIMEOUT_MS`], which is the
    /// number stated once — see there for why it is written down in this module
    /// rather than beside the deadline it is the default of.
    pub compile_timeout_ms: u64,
    pub param_en: crate::diagnostics::ParamTables,
    /// The Hebrew→English command pairing, as the prelude declares it.
    ///
    /// **Not read by regex.** `emit-engine.mjs` walked the prelude's text one
    /// line at a time with `/^#let ([A-Za-z][A-Za-z0-9_]*) = …/`, which is the
    /// same failure this module exists to end, one layer over, at the command
    /// seam: it cannot see a binding that is not on a line of its own, it
    /// decides what a *command* is with three alternatives in a regex rather
    /// than with the tree's own distinction between a markup `#let` and a
    /// function-local `let`, and it is a fourth read of a pairing that
    /// `commands.rs` and the prelude both already state.
    ///
    /// Pairs are `(english, hebrew)` in declaration order, for the same reason
    /// `param_en` is: the first English spelling of a Hebrew command wins when
    /// the client builds `COMMAND_EN`. `diagnostics::command_aliases` reads it
    /// out of Typst's parse of the prelude, and the old line scan is left in
    /// the generator as a cross-check that exits 1 on disagreement.
    pub command_en: Vec<(String, String)>,
    /// The prelude's fixed vocabularies, from Typst's parse of its `#let` tuples.
    ///
    /// `emit-engine.mjs` read these with `indexOf` + a paren counter + a string
    /// regex; see [`Vocabularies`].
    pub vocabularies: Vocabularies,
    /// Which parents each structural child is legal inside, from the prelude's
    /// `_kd_parents`, by Typst's parse of it.
    pub structural_children: BTreeMap<String, Vec<String>>,
    /// Which prelude commands Typst treats as containers, measured by probing
    /// the compiler; see `src/containers.rs`. Not visible in a `#let` line — a
    /// fact about what each command expands to.
    pub containers: Vec<String>,
    /// Every name the prelude binds at all, alias or definition.
    ///
    /// The registry check (`commands.rs` against the prelude) asks whether a
    /// command's Hebrew and English names are bound; `preludeNames` in the
    /// generator walked the prelude's lines for it.
    pub prelude_bindings: Vec<String>,
    /// Every fixed reason the Org reader records against its `dropped` list.
    ///
    /// The client maps each reason to a translated label (`fileui.ts`'s
    /// `DROPPED_KEYS`); one it has never seen reaches the writer in English.
    /// The list was stated once in `docformat.rs` and used at each `drop_`
    /// call, and it crosses here so the app's labels can be held to it without
    /// reading Rust source — `i18nkeys.test.mjs` did exactly that, which the
    /// runner's own sweep refuses.
    pub format_dropped: &'static [&'static str],
    /// Every fixed reason the Word reader records against its `dropped` list.
    ///
    /// Same crossing as `format_dropped`: the list is stated once in `docx.rs`
    /// and used at each `note_dropped` call, so `i18nkeys.test.mjs` holds the
    /// app's labels to it as a value rather than by reading Rust source.
    pub docx_dropped: &'static [&'static str],
}

/// The git operations, from the module that answers them.
///
/// `git` is native-only — a browser tab has no folder on disk — so the module
/// is not linked into the wasm build and there is nothing there to ask. Empty
/// is the honest answer for that build rather than a second copy of the list
/// kept here to keep both targets compiling; `emit-services.mjs` refuses an
/// empty list outright, so a `facts.gen.json` blessed from a wasm build cannot
/// silently generate a client with no operations in it.
#[cfg(not(target_arch = "wasm32"))]
fn git_ops() -> &'static [&'static str] {
    crate::git::OPERATIONS
}

#[cfg(target_arch = "wasm32")]
fn git_ops() -> &'static [&'static str] {
    &[]
}

/// The default compile budget, in ms.
///
/// One number, stated once and served to the client (#109): the app used to
/// carry its own copy of this ceiling under a comment saying it mirrored the
/// server's, which was true only at the default. `app/src/compiletime.ts` holds
/// the same constant, and a test on each side reads the other's file.
///
/// **It is here, and not beside the deadline it is the default of.** The value
/// belongs with `facts()` because the browser needs the same budget as the
/// desk — a runaway `#for` loop is not a desktop problem — and this module is
/// compiled for every target while `server` is not. Written down in `server.rs`
/// it worked on the desk and broke `cargo check --target wasm32-unknown-unknown`
/// on this one reference, from `dc15177` until #172: the number was a fact
/// filed as a server detail.
pub const DEFAULT_COMPILE_TIMEOUT_MS: u64 = 20_000;

/// Everything, gathered.
pub fn facts() -> Facts {
    let prelude = crate::diagnostics::prelude_data(crate::PRELUDE);
    Facts {
        doc_defaults: DocConfig::default(),
        commands: COMMANDS,
        command_support: crate::model::capability::command_support(),
        notices: NOTICES,
        services: SERVICES.iter().map(ServiceFact::of).collect(),
        git_ops: git_ops(),
        hebrew: hebrew_facts(),
        template_fields: template_fields(),
        markup_escapes: crate::escape::MARKUP.iter().collect(),
        papers: paper_facts(),
        paper_aliases: crate::PAPER_ALIASES,
        compile_timeout_ms: DEFAULT_COMPILE_TIMEOUT_MS,
        param_en: crate::diagnostics::param_tables(crate::PRELUDE),
        command_en: crate::diagnostics::command_aliases(crate::PRELUDE),
        vocabularies: vocabularies(&prelude),
        structural_children: structural_children(&prelude),
        containers: crate::containers::measured(),
        prelude_bindings: prelude.bindings,
        format_dropped: crate::docformat::DROPPED_REASONS,
        docx_dropped: crate::docx::DROPPED_REASONS,
    }
}

/// The same facts, built once and shared.
///
/// `facts()` builds the whole table — including parsing the prelude for the
/// parameter and command tables — on every call. The editing services asked
/// for it inside a single request, so one `insertedit plan` paid for it twice
/// before it did any work of its own. A `OnceLock` keeps the value for the
/// process: the facts are static data about this build, not about a document.
pub fn facts_ref() -> &'static Facts {
    static FACTS: OnceLock<Facts> = OnceLock::new();
    FACTS.get_or_init(facts)
}

/// `engine/facts.gen.json`, exactly as it is committed.
///
/// Pretty-printed with a trailing newline: it is a file in a repository that
/// people read diffs of, and a one-line 40 KB JSON blob makes "which default
/// changed" unanswerable in review — which is the failure this whole module is
/// about, one layer up.
pub fn facts_json() -> String {
    let mut out = serde_json::to_string_pretty(&facts()).expect("the facts serialise");
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_table_is_present_and_non_empty() {
        let f = facts();
        assert!(f.commands.len() > 100, "commands: {}", f.commands.len());
        assert!(f.notices.len() >= 4, "notices: {}", f.notices.len());
        assert!(f.services.len() >= 10, "services: {}", f.services.len());
    }

    #[test]
    fn the_defaults_serialise_as_the_app_reads_them() {
        let v: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&DocConfig::default()).unwrap()).unwrap();
        // The four per-edge margins and the note region are the whole reason
        // this is serialised rather than described: `null` is not `0`.
        for key in [
            "margin_top_cm",
            "margin_bottom_cm",
            "margin_inner_cm",
            "margin_outer_cm",
            "notes_region_cm",
        ] {
            assert_eq!(v[key], serde_json::Value::Null, "{key} should be absent");
        }
        assert_eq!(v["font"], "Frank Ruhl Hofshi");
        assert_eq!(v["size_pt"], 12.0);
        assert_eq!(v["keywords"], serde_json::json!([]));
    }

    /// The reflow this whole module exists to make harmless.
    ///
    /// Serialisation reads the *value*, so a `DocConfig::default()` written on
    /// one line and one written on forty produce the same JSON. There is no way
    /// to assert that against a formatter from in here, so assert the property
    /// that makes it true: nothing in `facts_json` is derived from the source
    /// text of this crate.
    #[test]
    fn the_json_is_values_and_not_source_text() {
        let json = facts_json();
        assert!(!json.contains("cmd!"), "the macro leaked into the artefact");
        assert!(!json.contains("svc("), "the macro leaked into the artefact");
        assert!(
            !json.contains("String::new()") && !json.contains("to_string()"),
            "a Rust expression leaked into the artefact",
        );
    }
}
