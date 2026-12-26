//! The English half of the command language, read off the laid-out page.
//!
//! "Every command has a collision-free English alias" was only half of what it
//! sounded like. The *parameters* were still Hebrew, so an English table read
//! `#mktable(עמודות: 3, פסים: true)` — which is not English and is not something
//! anyone would type. An English alias now renames its named arguments through
//! one table in the prelude, and still accepts the Hebrew ones, because the point
//! is to accept both rather than to swap one exclusion for another.
//!
//! These assertions render. A wrapper that silently dropped every named argument
//! would compile perfectly and lay out the default document.

use ksav_engine::probe::{self, TextRun};
use ksav_engine::DocConfig;

fn ltr() -> DocConfig {
    DocConfig {
        dir: "ltr".to_string(),
        ..Default::default()
    }
}

fn render(body: &str, cfg: &DocConfig) -> Vec<TextRun> {
    let doc = probe::layout(body, cfg).unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    probe::text_runs(&doc)
}

fn text(runs: &[TextRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}

/// How many distinct columns the runs occupy — a table's shape, read off the
/// page rather than taken on trust.
fn distinct_columns(runs: &[TextRun]) -> usize {
    let mut xs: Vec<i64> = runs.iter().map(|r| (r.x * 10.0) as i64).collect();
    xs.sort_unstable();
    xs.dedup();
    xs.len()
}

#[test]
fn an_english_table_takes_english_parameter_names() {
    let body = "#mktable(columns: 3, striped: true,\n  \
                headcell[Posek], headcell[Ruling], headcell[Source],\n  \
                cell[Rambam], cell[Chayav], cell[Hil. Teshuva],\n)";
    let runs = render(body, &ltr());
    let page = text(&runs);
    for word in ["Posek", "Ruling", "Source", "Rambam", "Chayav"] {
        assert!(page.contains(word), "{word:?} is not on the page: {page}");
    }
    // Three columns, not one: a wrapper that dropped `columns:` would have laid
    // this out as a two-column default and every assertion above would still
    // have passed.
    let cells: Vec<TextRun> = runs
        .iter()
        .filter(|r| {
            r.text.contains("Posek") || r.text.contains("Ruling") || r.text.contains("Source")
        })
        .cloned()
        .collect();
    assert_eq!(
        distinct_columns(&cells),
        3,
        "the table is not three columns wide"
    );
}

#[test]
fn the_hebrew_parameter_names_still_work_on_an_english_alias() {
    // Accepting both is the point. Someone converting a Hebrew document command
    // by command must not hit a cliff halfway through.
    let runs = render(
        "#mktable(עמודות: 3, פסים: true, cell[Aleph], cell[Beis], cell[Gimmel])",
        &ltr(),
    );
    let cells: Vec<TextRun> = runs
        .iter()
        .filter(|r| {
            ["Aleph", "Beis", "Gimmel"]
                .iter()
                .any(|w| r.text.contains(w))
        })
        .cloned()
        .collect();
    assert_eq!(cells.len(), 3, "a cell is missing: {:?}", text(&runs));
    assert_eq!(
        distinct_columns(&cells),
        3,
        "Hebrew parameters stopped working"
    );
}

#[test]
fn an_english_contents_takes_an_english_title() {
    let page = text(&render(
        "= A Chapter\n\n#toc(title: [Table of Contents])\n",
        &ltr(),
    ));
    assert!(
        page.contains("Table of Contents"),
        "the title was dropped: {page}"
    );
}

#[test]
fn english_vertical_space_takes_an_amount() {
    let near = render("First#vspace(amount: 0em)\n\nSecond", &ltr());
    let far = render("First#vspace(amount: 8em)\n\nSecond", &ltr());
    let y = |runs: &[TextRun]| {
        runs.iter()
            .find(|r| r.text.contains("Second"))
            .map(|r| r.y)
            .expect("the second line is missing")
    };
    assert!(
        y(&far) > y(&near) + 50.0,
        "`amount:` did not move anything: {} vs {}",
        y(&far),
        y(&near)
    );
}

#[test]
fn the_two_kinds_of_column_keep_their_own_word() {
    // טורים (text columns) and עמודות (table columns) are both "columns" in
    // English, and one global table cannot map one word onto two names. The two
    // functions that need the other reading say so at their own alias, so both
    // spellings of the idea work and neither is renamed to something invented.
    let runs = render(
        "#banded_config(columns: (2, 1))\n\
         Text#band1[a note]\n\n#banded_notes(title: [Notes])",
        &ltr(),
    );
    let page = text(&runs);
    assert!(page.contains("Notes"), "the band title was dropped: {page}");
    assert!(
        page.contains("a note"),
        "the note itself is missing: {page}"
    );
}

#[test]
fn an_english_callout_takes_a_tint_and_an_accent() {
    let page = text(&render(
        "#callout(tint: rgb(\"#fef9c3\"), accent: rgb(\"#ca8a04\"))[Watch this]",
        &ltr(),
    ));
    assert!(
        page.contains("Watch this"),
        "the callout body is missing: {page}"
    );
}

#[test]
fn the_document_wrapper_survives_being_partially_applied() {
    // `#show: document.with(...)` is the one place an alias is used as a value
    // rather than called, and the English aliases are closures now. If `.with`
    // did not carry the renaming through, a writer's own page setup would be
    // silently ignored and the document would lay out at the defaults — which
    // compiles cleanly and looks like nothing happened.
    let big = render("#show: document.with(size: 24pt)\nSized", &ltr());
    let run = big
        .iter()
        .find(|r| r.text.contains("Sized"))
        .expect("no text");
    assert!(
        (run.size - 24.0).abs() < 0.5,
        "`size:` did not reach the document wrapper: {}pt",
        run.size
    );
}

#[test]
fn an_english_review_mark_takes_a_name() {
    let page = text(&render("#inserted(by: \"Shimon\")[a new clause]", &ltr()));
    assert!(page.contains("a new clause"), "{page}");
}

// ── parameter *values* ──────────────────────────────────────

// An English name for every command and an English name for every parameter
// still left `#review_config(display: "סופי")` — an English command taking an
// English parameter and a Hebrew value, because two parameters in this prelude
// are compared against a fixed set of names rather than used as data.
//
// Two, and that is the point: they were invisible precisely because they are
// two lines in a file of two thousand. Everything else a writer passes is data.

#[test]
fn a_review_display_mode_can_be_named_in_english() {
    // "final" is the accepted view: an insertion prints as ordinary text and a
    // deletion is gone. If the English spelling were not understood, the mode
    // would fall back to the marked-up view and the deleted words would still
    // be on the page.
    let page = text(&render(
        "#review_config(display: \"final\")
#inserted[kept] #deleted[dropped]",
        &ltr(),
    ));
    assert!(page.contains("kept"), "{page}");
    assert!(!page.contains("dropped"), "{page}");
}

#[test]
fn the_hebrew_spelling_of_a_value_still_means_what_it_meant() {
    // Every document written before this existed says סופי, and every one of
    // them has to keep meaning exactly what it meant.
    let page = text(&render(
        "#הגדרות_סקירה(תצוגה: \"סופי\")
#הוספה[kept] #מחיקה[dropped]",
        &ltr(),
    ));
    assert!(page.contains("kept"), "{page}");
    assert!(!page.contains("dropped"), "{page}");
}

#[test]
fn a_value_that_is_not_an_enum_is_left_alone() {
    // A stream is named by the writer. "side" is an English *enum* value for
    // `פריסה`, and it must not be translated when it is somebody's stream
    // name — which is what a blanket substitution over every string would do.
    let page = text(&render(
        "#streams_config(streams: (\"side\",))
#stream_note(\"side\")[a remark]
Body.",
        &ltr(),
    ));
    assert!(page.contains("a remark"), "{page}");
}

// ── the templates ───────────────────────────────────────────────────────────

#[test]
fn every_template_renders_in_its_own_language() {
    // A template is the first thing a writer sees. One that fails to compile is
    // not a bug they can work around; it is the product not starting.
    for t in ksav_engine::templates::TEMPLATES {
        let cfg = DocConfig {
            dir: if t.lang == "en" { "ltr" } else { "rtl" }.to_string(),
            ..Default::default()
        };
        let doc = probe::layout(t.body, &cfg)
            .unwrap_or_else(|d| panic!("template {:?} failed to compile: {d:?}", t.id));
        let runs = probe::text_runs(&doc);
        assert!(
            !runs.is_empty(),
            "template {:?} laid out an empty page",
            t.id
        );
    }
}

#[test]
fn the_english_templates_are_written_in_english() {
    // Not a translation check — a direction check. The whole reason `lang` is on
    // the template is that the editor has to switch the document over with it:
    // an English letter dropped into a right-to-left document sets flush right,
    // which is nobody's letter.
    for t in ksav_engine::templates::TEMPLATES
        .iter()
        .filter(|t| t.lang == "en")
    {
        let hebrew: String = t
            .body
            .chars()
            .filter(|c| ('\u{05D0}'..='\u{05EA}').contains(c))
            .collect();
        assert!(
            hebrew.is_empty(),
            "the English template {:?} still contains Hebrew: {hebrew:?}",
            t.id
        );
    }
    // …and the Hebrew ones are still Hebrew, which is the default and must not
    // have moved.
    let hebrew_templates = ksav_engine::templates::TEMPLATES
        .iter()
        .filter(|t| t.lang == "he")
        .count();
    assert!(hebrew_templates >= 8, "Hebrew templates went missing");
}

#[test]
fn an_english_template_lays_out_from_the_left() {
    let cfg = DocConfig {
        dir: "ltr".to_string(),
        ..Default::default()
    };
    let body = ksav_engine::templates::template_body("letter-en").expect("letter-en");
    let doc = probe::layout(body, &cfg).expect("compile");
    let runs = probe::text_runs(&doc);
    let (width, _) = probe::page_sizes(&doc)[0];
    // Body text, not the date line: that one is deliberately flush right, which
    // is where an English letter puts its date.
    let body_run = runs
        .iter()
        .find(|r| r.text.contains("honoured"))
        .expect("the letter's opening line is missing");
    assert!(
        body_run.x < width / 4.0,
        "body text starts at {} on a {}pt page — this is not left to right",
        body_run.x,
        width
    );
}

#[test]
fn every_english_alias_in_the_registry_exists_in_the_prelude() {
    // The command registry is what the palette, the toolbar and the completions
    // are built from, so a name in it that the prelude does not define is a
    // command the interface offers and the compiler refuses. Cheap to check, and
    // it is the kind of drift nothing else would catch until a user hit it.
    let prelude = include_str!("../typst/ksav.typ");
    let missing: Vec<&str> = ksav_engine::commands::COMMANDS
        .iter()
        .map(|c| c.en)
        .filter(|en| {
            !prelude.contains(&format!("#let {en} ")) && !prelude.contains(&format!("#let {en}("))
        })
        .collect();
    assert!(
        missing.is_empty(),
        "registry names with no definition: {missing:?}"
    );
}

/// Every parameter `#מסמך` takes can be given in English.
///
/// Fifteen of them could not, and they were not a random fifteen: the per-edge
/// margins, the binding gutter, `דו_צדדי`, the verso/recto running heads and
/// their alignment, and the PDF metadata — the whole set of knobs somebody
/// reaches for when actually binding a book, in a program whose README opens by
/// saying it works equally for English documents. `#document(title: …)` was not
/// merely absent but *wrong*: `title` meant `כותרת` from the shared table, and
/// `מסמך`'s PDF title is `כותרת_מסמך`, so it named a parameter that does not
/// exist.
///
/// The check is against the *signature*, read out of the prelude, so adding a
/// parameter to `מסמך` and forgetting its English name is a failing test rather
/// than a feature an English writer cannot reach.
#[test]
fn every_document_parameter_has_an_english_name() {
    let prelude = include_str!("../typst/ksav.typ");
    let hebrew: Vec<String> = document_parameters(prelude);
    assert!(
        hebrew.len() > 25,
        "only {} parameters parsed out of `#let מסמך(` — the parser is wrong, \
         not the prelude",
        hebrew.len()
    );

    // Every Hebrew name reachable through the shared table plus `document`'s own.
    // `en_param_pairs` returns the pairs themselves now, from Typst's own parse
    // of the prelude. It used to hand back the *text* of each table and this
    // split it on commas and colons a second time — the same fragile read the
    // engine was doing internally, repeated in the test that was meant to be
    // holding it.
    let pairs = ksav_engine::diagnostics::en_param_pairs(prelude);
    let english: std::collections::HashSet<&str> =
        pairs.iter().map(|(_, hebrew)| hebrew.as_str()).collect();

    let unreachable: Vec<&String> = hebrew
        .iter()
        .filter(|h| !english.contains(h.as_str()))
        .collect();
    assert!(
        unreachable.is_empty(),
        "מסמך parameters with no English spelling: {unreachable:?}"
    );
}

/// The named parameters of `#let מסמך(`, in order, minus the positional `body`.
fn document_parameters(prelude: &str) -> Vec<String> {
    let start = prelude
        .find("#let מסמך(")
        .expect("the prelude defines מסמך")
        + "#let מסמך(".len();
    let mut depth = 1usize;
    let mut end = start;
    for (i, c) in prelude[start..].char_indices() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    end = start + i;
                    break;
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut name = String::new();
    let mut seen_colon = false;
    for line in prelude[start..end].lines() {
        let line = line.trim();
        if line.starts_with("//") {
            continue;
        }
        for c in line.chars() {
            match c {
                '(' | '[' => depth += 1,
                ')' | ']' => depth = depth.saturating_sub(1),
                ':' if depth == 0 && !seen_colon => {
                    seen_colon = true;
                    let n = name.trim().to_string();
                    if !n.is_empty() {
                        out.push(n);
                    }
                }
                ',' if depth == 0 => {
                    name.clear();
                    seen_colon = false;
                }
                _ if !seen_colon => name.push(c),
                _ => {}
            }
        }
        if !seen_colon {
            name.push(' ');
        }
    }
    out
}

// ── a face that is not there ────────────────────────────────────────────────

// `#נטוי` is Typst's `emph`, and `emph` is a *request*: it asks for an italic
// face in the family in force. Every font this engine bundles ships Regular and
// Bold and nothing else — as does very nearly every Hebrew family there is — so
// Typst finds none, hands back the upright face, and says nothing. The words
// used to come out exactly as they went in: *"Italic does not apply."*
//
// The fix is a synthetic oblique: `_ks_style`/`#נטוי` shear the laid-out frame
// (see `_ks_skew` in `ksav.typ`), so a slant is visible with any font — and
// **every** command and knob that asks for one goes through it, the marks and
// the note tiers included.
//
// # What that did to the warning (#176)
//
// When only `#נטוי` was served, the warning was moved onto the remaining
// `style: "italic"` paths — `#מקור`, `#גמרא`, `#פסוק`, `#ציון_מקור`, the note
// tiers — and it was correct for as long as they were unserved. Then they were
// served too, and the warning stayed: **ten of the twelve bundled templates
// opened with it in red**, saying `#מקור` "leaves the text upright" about text
// that was sheared on the page. Nobody had re-read the sentence against the
// prelude, because the test that would have (*"every command that asks says it
// did not get one"*) asserted the same stale belief as the code.
//
// So the warning is about the one thing left that really does come back
// upright: a request to **Typst itself**, which no prelude function intercepts.
// `#emph[…]`, or `#text(style: "italic")[…]` written out by hand. The marks are
// asserted here to say nothing, which is where #176's fence lives at the
// command level — `templates.rs` holds the same rule for a first open.

#[test]
fn asking_for_italics_now_renders_a_synthetic_slant_without_warning() {
    let out = ksav_engine::compile("רגיל #נטוי[נטוי כאן] סוף", &DocConfig::default());
    assert!(out.ok, "the document still compiles");
    let italic_warnings = out
        .diagnostics
        .iter()
        .filter(|d| d.severity == "warning" && d.message.contains("italic"))
        .count();
    assert_eq!(
        italic_warnings, 0,
        "#נטוי renders a synthetic slant now, so it must not warn: {:?}",
        out.diagnostics
    );
}

#[test]
fn the_english_spelling_is_the_same_request() {
    let out = ksav_engine::compile("plain #italic[slanted] end", &ltr());
    let italic_warnings = out
        .diagnostics
        .iter()
        .filter(|d| d.severity == "warning" && d.message.contains("italic"))
        .count();
    assert_eq!(italic_warnings, 0, "{:?}", out.diagnostics);
}

/// The claim `first_italic`'s docstring makes about the prelude, checked.
///
/// *"No path in the prelude passes `style:` to `text()` any more."* That is what
/// makes the warning about a *direct* request rather than about the product's
/// own commands, so it is the one sentence the whole arrangement rests on. A
/// `#let` that grows a `text(style: "italic")` tomorrow would put the false
/// warning back for every command that calls it, and nothing on the page would
/// say so — the shear would still happen, and the sentence would still be
/// printed. Comment lines are skipped: five of them talk about `text(style:)`
/// at length, and this is a test about code.
#[test]
fn the_prelude_never_asks_text_for_a_face() {
    let prelude = include_str!("../typst/ksav.typ");
    let asking: Vec<(usize, &str)> = prelude
        .lines()
        .enumerate()
        .filter(|(_, l)| !l.trim_start().starts_with("//"))
        .filter(|(_, l)| l.contains("text(style:") || l.contains("style: \"italic\""))
        .map(|(i, l)| (i + 1, l.trim()))
        .collect();
    assert!(
        asking.is_empty(),
        "the prelude hands a slant to `text(style:)` again, so every command that \n\
         reaches this line warns about a font it never asked: {asking:?}"
    );
}

#[test]
fn a_document_that_does_not_ask_is_not_told() {
    let out = ksav_engine::compile("רגיל #הדגשה[מודגש] סוף", &DocConfig::default());
    assert_eq!(out.diagnostics.len(), 0, "{:?}", out.diagnostics);
}

#[test]
fn the_word_italic_inside_a_string_is_not_a_request() {
    // Through Typst's own parse rather than a search for the name: a warning
    // about a command the writer never wrote is worse than the silence it
    // replaces. Here `"italic"` is a font name, not a call.
    let out = ksav_engine::compile(r#"#גופן_שונה("italic")[x]"#, &DocConfig::default());
    let mine = out
        .diagnostics
        .iter()
        .filter(|d| d.message.contains("no italic face"))
        .count();
    assert_eq!(mine, 0, "{:?}", out.diagnostics);
}

#[test]
fn an_attached_font_with_an_italic_face_is_believed() {
    // The other half, and the reason this is a font-book question rather than a
    // fixed answer about the bundled six: a writer who attaches a family that
    // *has* an italic gets a real italic and no warning.
    let bytes = std::fs::read("assets/fonts/DavidLibre-Regular.ttf").expect("a bundled font");
    let assets = ksav_engine::assets::Assets {
        fonts: vec![ksav_engine::assets::Asset {
            name: "DavidLibre-Regular.ttf".into(),
            bytes: bytes.into(),
        }],
        ..Default::default()
    };
    let cfg = DocConfig {
        font: "David Libre".to_string(),
        ..Default::default()
    };
    // `#emph` — Typst's own emphasis, not the prelude's `#נטוי` — asks the font
    // for a face, so it is still the request that can go missing. David Libre
    // has no italic either, so this warns, and warns about *David Libre*, which
    // is the point: the answer follows the document's font rather than a note
    // about the default one.
    let out = ksav_engine::compile_with("רגיל #emph[נטוי] סוף", &cfg, &assets);
    let said: Vec<&str> = out
        .diagnostics
        .iter()
        .filter(|d| d.message.contains("no italic face"))
        .map(|d| d.message.as_str())
        .collect();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].contains("David Libre"), "{said:?}");
}

#[test]
fn the_warning_names_the_line_the_command_is_on() {
    // A diagnostic that names no place is one the writer has to go looking for.
    let out = ksav_engine::compile(
        "שורה ראשונה.\n\nשורה שלישית עם #emph[זה] בתוכה.\n",
        &DocConfig::default(),
    );
    let said = out
        .diagnostics
        .iter()
        .find(|d| d.message.contains("no italic face"))
        .expect("the warning");
    assert_eq!(said.line, Some(3), "{said:?}");
    assert_eq!(said.about.as_deref(), Some("#emph"));
}

#[test]
fn the_written_out_request_is_the_same_one() {
    // `#text(style: "italic")[…]` is the other spelling of *ask the font*, and
    // it is what a writer copying a Typst snippet writes.
    let out = ksav_engine::compile(
        "רגיל #text(style: \"italic\")[נטוי] סוף",
        &DocConfig::default(),
    );
    let said = out
        .diagnostics
        .iter()
        .find(|d| d.message.contains("no italic face"))
        .unwrap_or_else(|| panic!("no warning: {:?}", out.diagnostics));
    assert!(
        said.message.contains("text(style:"),
        "the warning names what the writer wrote: {}",
        said.message
    );
    assert!(
        said.message.contains("#נטוי"),
        "and offers the command that does work in any font: {}",
        said.message
    );
}

/// The other half of #176: **no command the product ships asks the font any
/// more**, so none of them may be told its font has no italic.
///
/// This is the test that used to hold the opposite, and it is the reason the
/// false warning survived: it read every row of the marks table set to
/// `סגנון: "italic"` out of `ksav.typ` — `#מקור`, `#גמרא`, `#פסוק`,
/// `#ציון_מקור` — compiled one of each, and demanded a warning for every one.
/// When `_ks_style` was connected the code stopped being right and the test kept
/// agreeing with it, so the suite was green and ten templates opened red.
///
/// The rule now, and it is the same rule from both ends: every one of those
/// commands must **slant and be silent**. The slant itself is measured in
/// `notes_acceptance::a_marks_shipped_slant_reaches_the_page` — a run's position
/// is not something this file can see — so what is held here is the other half:
/// the writer gets no sentence about a defect that is not there.
///
/// The set is still read off the prelude rather than typed out, for the reason
/// the old version gave and did not do: a command added to the table tomorrow is
/// covered without this test changing.
#[test]
fn every_mark_that_ships_a_slant_slants_without_saying_it_cannot() {
    let prelude = include_str!("../typst/ksav.typ");
    let asked = prelude
        .lines()
        .filter(|l| l.contains("סגנון: \"italic\""))
        .filter_map(|l| l.trim_start().strip_prefix('"'))
        .filter_map(|l| l.split_once("\": (").map(|(name, _)| name))
        .collect::<Vec<_>>();
    for &name in &asked {
        let body = format!("רגיל #{name}[טקסט] סוף");
        let out = ksav_engine::compile(&body, &DocConfig::default());
        // Not `out.ok`: `#גמרא` wants two arguments and one is not a document.
        // What must not happen is that the row stopped being *found* — a sweep
        // over a misspelt name would assert nothing and pass.
        assert!(
            !out.diagnostics.iter().any(|d| d.raw.contains("unknown")),
            "#{name} is not a command any more, so this sweep proves nothing: {:?}",
            out.diagnostics
        );
        let said: Vec<&str> = out
            .diagnostics
            .iter()
            .filter(|d| d.message.contains("no italic face"))
            .map(|d| d.message.as_str())
            .collect();
        assert!(
            said.is_empty(),
            "#{name} ships an italic default that `_ks_style` shears, and the 
\
             compile still told the writer the text would be upright: {said:?}. 
\
             A command the prelude serves is not a command the writer has to fix.",
        );
    }

    // The command the check was originally written for — `#נטוי` — shears too,
    // and must not warn either.
    let out = ksav_engine::compile("רגיל #נטוי[נטוי] סוף", &DocConfig::default());
    assert!(
        !out.diagnostics
            .iter()
            .any(|d| d.message.contains("no italic face")),
        "#נטוי renders a synthetic slant now and must not warn: {:?}",
        out.diagnostics
    );

    // The floor: a loop over a list that a bad derivation could empty would
    // assert nothing, which is the failure this repository has a file about.
    assert!(
        asked.len() >= 4,
        "the list of commands under test has emptied out"
    );
}

/// What `#אות` is for, and the name that says so.
///
/// Open question 6 of the UI inventory asked whether `#commentary`, `#gemara`
/// and `#osource` earn their place — *"to be answered by establishing what each
/// is for, not by removing them"*. Two of the three earn it outright:
/// `#גמרא`/`gemara` is a **collectable mark**, filed into the register so
/// `#רשימת_סימונים("גמרא")` can print מראי המקומות with the pages they landed
/// on, which is a mechanism and not a style; `#עם_פירוש`/`commentary` is a
/// **facing-commentary layout**, a continuous parallel column, which is a
/// different thing from a sidenote anchored to its own marker.
///
/// The third earned its place and not its name. `#אות` is the letter that opens
/// a clause — `#אות[ב]` prints **ב.** and the text runs on — the inline sibling
/// of `#סעיף`, which is a block. Its English alias was `osource`, which reads as
/// *other source* and has nothing to do with any of that.
#[test]
fn the_letter_that_opens_a_clause_is_named_for_what_it_is() {
    let by_name = ksav_engine::commands::COMMANDS
        .iter()
        .find(|c| c.he == "אות")
        .expect("#אות is in the registry");
    assert_eq!(
        by_name.en, "os",
        "the English alias should be the transliteration its family uses — \n\
         `siman`, `seif`, `dh` — and not a word about sources"
    );

    // All three spellings render the same thing, because the old name is kept.
    // A sefer written against `#osource` last month is not a mistake to correct.
    let want = "ב.";
    for spelling in ["#אות[ב]", "#os[ב]", "#osource[ב]"] {
        let out = ksav_engine::compile(spelling, &DocConfig::default());
        assert!(
            out.ok(),
            "{spelling} no longer compiles: {:?}",
            out.diagnostics
        );
        let page: String = ksav_engine::probe::text_runs(
            &ksav_engine::probe::layout(spelling, &DocConfig::default()).expect("it lays out"),
        )
        .iter()
        .map(|r| r.text.clone())
        .collect();
        assert!(
            page.contains(want),
            "{spelling} printed {page:?} rather than the letter and its stop"
        );
    }
}

/// Every key `#אזור` accepts can be spelled in English.
///
/// `#let region = _en(אזור)` renames named arguments through one table, so a key
/// that is not in that table **cannot be written in English at all** — the alias
/// passes the English word straight through and `#אזור` refuses a name it has
/// never heard of. Measured before this was fixed: of sixteen region keys, four
/// had an English spelling. An English writer could name a region's placement,
/// height, title and layout, and had to switch languages for how a note too tall
/// for it is continued, what it does when it asks for more room than the page
/// has, whether it holds its slot, and what an entry's head is made of — which is
/// most of what a region is for.
///
/// The list is read out of the prelude in both directions, so a key added
/// tomorrow is swept the moment it is added.
#[test]
fn every_region_key_has_an_english_name() {
    let prelude = include_str!("../typst/ksav.typ");
    let hebrew = region_keys(prelude);
    assert!(
        hebrew.len() > 10,
        "only {} region keys parsed out of `#let _rg_own` — the parser is wrong, \
         not the prelude",
        hebrew.len()
    );
    // `en_param_pairs` reads the shared table *and* every `extra:` on an `_en`
    // wrapper, which is where a word that means two things on two commands lives:
    // `columns` is `עמודות` for a page and `טורים` for a region's columns.
    let pairs = ksav_engine::diagnostics::en_param_pairs(prelude);
    let named: std::collections::HashSet<&str> =
        pairs.iter().map(|(_, hebrew)| hebrew.as_str()).collect();
    let unreachable: Vec<&String> = hebrew
        .iter()
        .filter(|h| !named.contains(h.as_str()))
        .collect();
    assert!(
        unreachable.is_empty(),
        "region keys with no English spelling: {unreachable:?}"
    );
}

/// The keys of `#let _rg_own = (…)`, read out of the prelude.
fn region_keys(prelude: &str) -> Vec<String> {
    let at = prelude
        .find("#let _rg_own = (")
        .expect("`_rg_own` is not in ksav.typ — has the region's key list moved?");
    let rest = &prelude[at..];
    let end = rest.find("\n)").expect("`_rg_own` is not closed");
    rest[..end]
        .match_indices('"')
        .map(|(i, _)| i)
        .collect::<Vec<_>>()
        .chunks(2)
        .filter(|c| c.len() == 2)
        .map(|c| rest[c[0] + 1..c[1]].to_string())
        .collect()
}

/// A region declared in English lays out exactly as the Hebrew one does.
///
/// The names existing is not the claim; the names *arriving* is. A wrapper that
/// dropped every argument it did not recognise would pass the sweep above and
/// lay out the default document, which is the failure this whole file was
/// written against.
///
/// One rendering says `#אזור` and the other says `#region`, because the alias is
/// what renames the arguments — a document that spells the command in Hebrew and
/// its keys in English is refused, and should be.
///
/// Each row is one key. What makes the pair meaningful is that
/// `region_settings.rs` has already proved every one of these keys moves the
/// page: two renderings that agree here and are known to differ from the default
/// are two spellings of the same request.
#[test]
fn a_region_declared_in_english_lays_out_as_the_hebrew_one_does() {
    let doc = |command: &str, args: &str| {
        format!(
            "#מסמך(אזור_הערות: 3cm)[\n#{command}(\"צר\", {args})\n\
             פתיחה.\n\nא#הערה(אזור: \"צר\")[הערה ראשונה] ב#הערה(אזור: \"צר\")[הערה שניה] \
             ג#הערה(אזור: \"צר\")[הערה שלישית]\n]\n"
        )
    };
    // (what, the Hebrew arguments, the English ones)
    let rows: &[(&str, &str, &str)] = &[
        ("spill", "גלישה: (\"הקטנה\",)", "spill: (\"shrink\",)"),
        (
            "spill, several moves",
            "גלישה: (\"דחיסה\", \"רצף\", \"הקטנה\", \"כיווץ_אותיות\", \"עמוד_הבא\")",
            "spill: (\"compress\", \"run_in\", \"shrink\", \"tighten\", \"next_page\")",
        ),
        (
            "the shrink ladder",
            "גלישה: (\"הקטנה\",), הקטנה_מזערית: 0.6, הקטנה_צעד: 0.1",
            "spill: (\"shrink\",), shrink_floor: 0.6, shrink_step: 0.1",
        ),
        ("overflow", "חריגה: \"צמצום\"", "overflow: \"fit\""),
        ("keeps_place", "שומר_מקום: false", "keeps_place: false"),
    ];
    let shape = |runs: &[TextRun]| -> Vec<String> {
        runs.iter()
            .map(|r| format!("{} {:.2} {:.2} {:.2} {}", r.page, r.x, r.y, r.size, r.text))
            .collect()
    };
    let mut wrong = Vec::new();
    for (what, he, en) in rows {
        let a = render(
            &doc("אזור", &format!("מיקום: \"רגל\", גובה: 1.2cm, {he}")),
            &DocConfig::default(),
        );
        let b = render(
            &doc(
                "region",
                &format!("placement: \"foot\", height: 1.2cm, {en}"),
            ),
            &DocConfig::default(),
        );
        if shape(&a) != shape(&b) {
            wrong.push(format!("{what}: the two spellings laid out differently"));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

/// The entry head, in English, on a region at the back of the sefer.
///
/// Its own test because its ingredients are *values* rather than a number or a
/// switch — `ראש: ("עמוד", "מספר")` — so it needs the value table as well as the
/// parameter table, and either one missing leaves a name that exists and cannot
/// be used.
#[test]
fn an_entry_head_can_be_asked_for_in_english() {
    let doc = |command: &str, args: &str| {
        format!(
            "#מסמך[\n#{command}(\"ביאורים\", {args})\n\
             פתיחה#הערה(אזור: \"ביאורים\")[ביאור ראשון] וסוף.\n]\n"
        )
    };
    let he = render(
        &doc(
            "אזור",
            "מיקום: \"סוף\", ראש: (\"עמוד\", \"מספר\"), מספור_כתובת: \"א\"",
        ),
        &DocConfig::default(),
    );
    let en = render(
        &doc(
            "region",
            "placement: \"end\", head: (\"page\", \"number\"), address_numbering: \"א\"",
        ),
        &DocConfig::default(),
    );
    assert_eq!(
        text(&he),
        text(&en),
        "an entry head asked for in English is not the one asked for in Hebrew"
    );
    // And it is a head at all: the address is printed, so the two agreeing is not
    // two documents that both ignored the key.
    assert!(
        text(&he).contains('א'),
        "the entry head printed no address: {:?}",
        text(&he)
    );
}

/// Which margins the two-sided side-note wrapper reserves, named in English.
///
/// `#עם_הערות_דו_צד(צדדים: "שמאל")` is a layout choice, and it had no English
/// name for either the parameter or its values: `sides:` was refused as an
/// unknown parameter, and `צדדים: "right"` was accepted and then compared
/// against the Hebrew literals, so it fell through to the both-sides layout in
/// silence — two spellings that looked right and laid out the other thing.
#[test]
fn the_sides_of_a_two_sided_wrapper_are_named_in_english() {
    let body = "Main text#הערת_ימין[right note] and more";
    let he = render(
        &format!("#עם_הערות_דו_צד(צדדים: \"ימין\")[{body}]"),
        &ltr(),
    );
    let english = render(&format!("#twosided(sides: \"right\")[{body}]"), &ltr());
    let value = render(&format!("#twosided(צדדים: \"right\")[{body}]"), &ltr());
    assert_eq!(
        text(&he),
        text(&english),
        "the English spelling lost the note or the body"
    );
    assert_eq!(
        text(&he),
        text(&value),
        "an English value did not mean the Hebrew one"
    );
    let main_at = |runs: &[TextRun]| {
        runs.iter()
            .find(|r| r.text.contains("Main"))
            .map(|r| (r.x * 10.0).round() as i64)
    };
    assert_eq!(
        main_at(&he),
        main_at(&english),
        "the two spellings laid the body out in different places"
    );
    assert_eq!(
        main_at(&he),
        main_at(&value),
        "the English value did not lay the body out as the Hebrew one did"
    );
    // And the one-sided layout is not the both-sides one: a value that was
    // silently ignored would have cleared this too.
    let both = render(&format!("#twosided[{body}]"), &ltr());
    assert_ne!(
        main_at(&he),
        main_at(&both),
        "reserving one side laid the body out exactly like reserving both"
    );
}
