//! Heading depth, as it reaches the page.
//!
//! Ksav has always accepted any heading level — `#כותרת(רמה: 9)` compiles, enters
//! the outline, and numbers correctly. It simply could not be *seen*: measured,
//! Typst's own ramp stops differentiating after level 6, so levels 6, 7, 8 and 9
//! all printed at 11.4pt in the same weight at the same indent. Four levels of
//! real structure rendering as one.
//!
//! Which is the shape this project keeps producing: the mechanism was right, and
//! the only thing that could show it to the writer was not.

use ksav_engine::model::heading;
use ksav_engine::probe::{self, Line};
use ksav_engine::DocConfig;

fn lines_of(body: &str) -> Vec<Line> {
    let doc = probe::layout(body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    probe::lines(&probe::text_runs(&doc), 1.0)
}

/// One word, used at every level.
///
/// Two traps live in this one constant. A Latin digit inside Hebrew text is
/// bidi-reordered to the front of the laid-out line, so `כותרתמספר1` never
/// appears contiguously and every level reads as "not on the page". And a
/// *different* word per level makes the headings different widths, so their
/// leftmost x differs for reasons that have nothing to do with indentation —
/// which failed level 1 as "indented" purely for being a longer word at 27pt.
///
/// So: the same word every time, and one heading per document.
const MARK: &str = "מלתסימן";

/// `(x, size)` for a heading at each level, one document per level.
///
/// Nine compiles rather than one, on purpose. A single document with all nine
/// headings measures nine different strings at nine different sizes, and the
/// only honest comparison between them is one where the string is held constant.
fn heading_ladder(dir: &str) -> Vec<(f64, f64)> {
    (1..=9)
        .map(|lvl| {
            let src = format!("#כותרת(רמה: {lvl})[{MARK}]\n\nגוף.\n");
            let cfg = DocConfig {
                dir: dir.to_string(),
                ..Default::default()
            };
            let doc = probe::layout(&src, &cfg).unwrap_or_else(|d| panic!("compile failed: {d:?}"));
            let runs = probe::text_runs(&doc);
            let lines = probe::lines(&runs, 1.0);
            let l = lines
                .iter()
                .find(|l| l.contains(MARK))
                .unwrap_or_else(|| panic!("level {lvl} is not on the page at all"));
            // The *start* edge: the right of the line in Hebrew, the left in
            // English. Anchoring on `x` alone compares the far end of a run,
            // which moves whenever the text gets wider — so a bigger heading
            // reads as an indented one and every assertion here becomes a
            // measurement of font size wearing a margin's clothes.
            let start = if dir == "rtl" {
                l.runs.iter().map(|r| r.x + r.width).fold(0.0, f64::max)
            } else {
                l.runs.iter().map(|r| r.x).fold(f64::MAX, f64::min)
            };
            let size = l.runs.iter().map(|r| r.size).fold(0.0, f64::max);
            (start, size)
        })
        .collect()
}

/// Every level from 1 to 9 renders, and no two adjacent ones look identical.
#[test]
fn nine_heading_levels_are_all_distinguishable() {
    let ladder = heading_ladder("rtl");
    for lvl in 2..=9 {
        let (x, size) = ladder[lvl - 1];
        let (px, psize) = ladder[lvl - 2];
        assert!(
            (size - psize).abs() > 0.05 || (x - px).abs() > 0.5,
            "levels {} and {} render identically (x {px:.1}→{x:.1}, size {psize:.1}→{size:.1}) \
             — the outline knows they differ and the page does not",
            lvl - 1,
            lvl,
        );
    }
}

/// Levels 1 to 6 are exactly where they were.
///
/// The deep-level treatment is additive on purpose: touching the established
/// ramp would restyle every document already written in Ksav, which is a far
/// worse thing to do than leaving level 9 looking like level 6.
#[test]
fn the_first_six_levels_are_untouched() {
    let ladder = heading_ladder("rtl");
    let sizes: Vec<f64> = ladder[..6].iter().map(|(_, s)| *s).collect();
    // The measured Typst ramp, which this file is asserting stays put.
    let want = [26.9, 19.4, 14.2, 12.7, 12.0, 11.4];
    for (i, (got, expect)) in sizes.iter().zip(want).enumerate() {
        assert!(
            (got - expect).abs() < 0.2,
            "level {} changed size: {expect} → {got}",
            i + 1,
        );
    }
    // And all six start at the same edge — the indent begins at level 7.
    let x0 = ladder[0].0;
    for (i, (x, _)) in ladder[..6].iter().enumerate() {
        assert!(
            (x - x0).abs() < 0.5,
            "level {} does not start where level 1 does ({x:.1} vs {x0:.1})",
            i + 1,
        );
    }
}

/// The deep indent runs toward the margin the writer reads from.
///
/// `pad` takes physical sides, so an RTL document indented with `pad(left:)`
/// moves nothing visible — it eats space at the far edge. That shipped for
/// exactly one round of this test before being caught, which is the argument for
/// asserting on both directions rather than on the one being developed in.
#[test]
fn deep_headings_indent_from_the_reading_edge() {
    // Hebrew: the text starts at the right, so a deeper level starts further left.
    let rtl = heading_ladder("rtl");
    for lvl in 7..=9 {
        assert!(
            rtl[lvl - 1].0 < rtl[lvl - 2].0 - 0.5,
            "RTL level {lvl} did not step in from level {} ({:.1} vs {:.1})",
            lvl - 1,
            rtl[lvl - 1].0,
            rtl[lvl - 2].0,
        );
    }

    // English: the text starts at the left, so a deeper level starts further right.
    let ltr = heading_ladder("ltr");
    for lvl in 7..=9 {
        assert!(
            ltr[lvl - 1].0 > ltr[lvl - 2].0 + 0.5,
            "LTR level {lvl} did not step in from level {} ({:.1} vs {:.1})",
            lvl - 1,
            ltr[lvl - 1].0,
            ltr[lvl - 2].0,
        );
    }
}

/// A deep heading still reaches the table of contents.
///
/// The structure was never the broken part; this is here so that making the
/// page show depth cannot quietly cost the outline that already worked.
#[test]
fn deep_headings_still_reach_the_table_of_contents() {
    let src = "#תוכן()\n\n#כותרת(רמה: 8)[כותרתעמוקה]\n\nגוף.\n";
    let lines = lines_of(src);
    let hits = lines.iter().filter(|l| l.contains("כותרתעמוקה")).count();
    assert!(
        hits >= 2,
        "a level-8 heading should appear in the contents and in the body, found {hits}",
    );
}

/// The TeX writers set their headings from [`register::headings`], which works
/// the sizes out from the register and Typst's own heading scale. This is what
/// holds that arithmetic to the page Typst prints (#361).
#[test]
fn the_ramp_handed_to_the_tex_writers_is_the_one_typst_prints() {
    let body = DocConfig::default().size_pt;
    let printed = heading_ladder("rtl");
    let ramp = heading::ramp();
    assert!(ramp.len() >= 5, "the ramp was not read: {ramp:?}");
    for (i, (look, (_, size))) in ramp.iter().zip(&printed).enumerate() {
        assert!(
            (look.size * body - size).abs() < 0.05,
            "level {} is handed over at {} times the body and printed at {size}pt",
            i + 1,
            look.size
        );
    }
}

/// Every word the page prints for `body`, line by line.
fn page_text(body: &str) -> Vec<String> {
    lines_of(body).iter().map(Line::text).collect()
}

/// Numbering is a level's to set like everything else about it (#468): the
/// level's own door writes a value per level, which reached the page as an array.
#[test]
fn one_level_is_numbered_on_its_own() {
    let body =
        "#הגדרות_כותרת2(מספור: \"1.1\")\n\n#תוכן()\n\n#כותרת1[ראשונה]\n\n#כותרת2[שניה]\n\nגוף.\n";
    let text = page_text(body);
    let with = |word: &str| -> Vec<&String> { text.iter().filter(|l| l.contains(word)).collect() };
    assert_eq!(with("ראשונה").len(), 2, "{text:?}");
    assert_eq!(with("שניה").len(), 2, "{text:?}");
    assert!(
        with("ראשונה")
            .iter()
            .all(|l| !l.contains('1') || l.contains('.') && !l.contains("1.1")),
        "{text:?}"
    );
    assert!(with("שניה").iter().all(|l| l.contains("1.1")), "{text:?}");
}

/// The contents print a heading's number as the heading prints it, one
/// heading's own scheme included.
#[test]
fn the_contents_number_a_heading_as_it_numbers_itself() {
    let body = "#תוכן()\n\n#כותרת1(מספור: \"[I]\")[ראשונה]\n\n#כותרת1[שניה]\n\nגוף.\n";
    let text = page_text(body);
    let numbered = text.iter().filter(|l| l.contains("I")).count();
    assert_eq!(numbered, 2, "{text:?}");
}

/// Letter spacing, one level at a time.
#[test]
fn one_level_is_spaced_on_its_own() {
    let width = |set: &str| {
        lines_of(&format!("{set}\n\n#כותרת1[{MARK}]\n\n#כותרת3[{MARK}]\n"))
            .iter()
            .filter(|l| l.contains(MARK))
            .map(|l| l.runs.iter().map(|r| r.width).sum::<f64>())
            .collect::<Vec<_>>()
    };
    let (plain, spaced) = (width(""), width("#הגדרות_כותרת3(מרווח_אותיות: 3pt)"));
    assert!((plain[0] - spaced[0]).abs() < 0.1, "{plain:?} {spaced:?}");
    assert!(spaced[1] > plain[1] + 10.0, "{plain:?} {spaced:?}");
}

/// Past level 6 the sizes stop falling and the slant takes over, unless the
/// writer says otherwise.
///
/// A slant is a shear of the laid-out frame rather than an italic face, so it
/// is measured as the place the run lands, as `notes_acceptance` measures it.
#[test]
fn a_level_past_the_ramp_is_slanted() {
    let place = |set: &str, level: usize| -> Vec<(i64, i64, String)> {
        let doc = probe::layout(
            &format!("{set}\n\n#כותרת(רמה: {level})[Title]\n"),
            &DocConfig::default(),
        )
        .unwrap();
        probe::text_runs(&doc)
            .into_iter()
            .filter(|r| r.text.contains("Title"))
            .map(|r| {
                (
                    (r.x * 100.0).round() as i64,
                    (r.y * 100.0).round() as i64,
                    r.text,
                )
            })
            .collect()
    };
    let upright = |set: &str, level: usize| {
        place(&format!("{set}\n#הגדרות_כותרות(סגנון: \"normal\")"), level)
    };
    let plain = |set: &str, level: usize| place(set, level);
    assert_eq!(plain("", 6), upright("", 6), "level 6 is upright");
    assert_ne!(plain("", 7), upright("", 7), "level 7 slants");
    assert_ne!(plain("", 9), upright("", 9), "level 9 slants");
    assert_eq!(
        plain("#הגדרות_כותרות(סגנון: \"normal\")", 9),
        upright("", 9),
        "the setting and the default upright are the same page"
    );
}

/// An unknown heading knob is refused by both TeX writers, naming the knob
/// (#370, #5). Typst's `_cfg_validate` already refuses it; the TeX writers read
/// the settings off the call themselves, so a misspelling was stored only when
/// it happened to be a setting they knew and ignored otherwise — an unchanged
/// page with nothing said.
#[test]
fn both_tex_writers_refuse_an_unknown_heading_knob() {
    use ksav_engine::assets::Assets;
    use ksav_engine::model::{context, latex, Document};
    let refused = |source: &str| {
        let doc = Document::read(source, &DocConfig::default(), &Assets::default());
        [latex::emit(&doc), context::emit(&doc)]
    };
    let typo = "#הגדרות_כותרות(טיפא_שגיאה: true)\n\n#כותרת1[פרק א]\n\nטקסט.\n";
    for out in refused(typo) {
        assert!(
            out.contains("\\ksavrefused{")
                && out
                    .replace("\\_", "_")
                    .replace("\\letterunderscore{}", "_")
                    .replace("_{}", "_")
                    .contains("טיפא_שגיאה"),
            "the unknown knob was not refused by name:\n{out}"
        );
    }
    let known = "#הגדרות_כותרות(גודל: 2em)\n\n#כותרת1[פרק א]\n\nטקסט.\n";
    for out in refused(known) {
        assert!(
            !out.contains("\\ksavrefused{"),
            "a legal heading knob was refused:\n{out}"
        );
    }
}

/// Depth 10, 12 and 30 are real in the engine as well as the page (#484): the
/// outline reports them, promote/demote/set-level move them without a ceiling,
/// and level-under opens the next level rather than stopping at nine.
#[test]
fn headings_deeper_than_nine_keep_their_depth_in_the_heading_services() {
    use serde_json::{json, Value};
    fn ask(request: Value) -> Value {
        let text = ksav_engine::docmodel::heading_edit_request(&request.to_string()).json();
        serde_json::from_str(&text).expect("a json answer")
    }
    for level in [10u32, 12, 30] {
        let source = format!("#כותרת(רמה: {level})[כותרת]\n\nגוף.\n");
        let answer = ask(json!({"text": source, "op": "headings"}));
        let rows = answer["headings"].as_array().expect("headings rows");
        assert_eq!(rows.len(), 1, "{answer}");
        assert_eq!(rows[0]["level"], level, "{answer}");

        let outlined: Value = serde_json::from_str(
            &ksav_engine::docmodel::outline_request(&json!({"text": source}).to_string()).json(),
        )
        .expect("outline json");
        assert_eq!(outlined["rows"][0]["level"], level, "{outlined}");

        let demoted = ask(json!({"text": source, "op": "demote", "pos": 0}));
        assert_eq!(
            demoted["edit"]["text"].as_str().unwrap_or(""),
            format!("#כותרת(רמה: {})[כותרת]\n\nגוף.\n", level + 1),
            "{demoted}"
        );
        let promoted = ask(json!({"text": source, "op": "promote", "pos": 0}));
        assert_eq!(
            promoted["edit"]["text"].as_str().unwrap_or(""),
            format!("#כותרת(רמה: {})[כותרת]\n\nגוף.\n", level - 1),
            "{promoted}"
        );
        let under = ask(json!({"text": source, "op": "level-under", "pos": 0}));
        assert_eq!(under["level"], level + 1, "{under}");
        let can = ask(json!({"text": source, "op": "can", "action": "demote", "pos": 0}));
        assert_eq!(can["enabled"], true, "{can}");
    }
    let source = "#כותרת1[ראשית]\n\nגוף.\n";
    let levelled = ask(json!({"text": source, "op": "set-level", "pos": 0, "level": 30}));
    assert_eq!(
        levelled["edit"]["text"].as_str().unwrap_or(""),
        "#כותרת(רמה: 30)[ראשית]\n\nגוף.\n",
        "{levelled}"
    );
}

/// The smallest document with a heading compiles.
///
/// The level guard was written below `_hd_show`, which is its first reader,
/// and a `#let` in Typst is bound where it is written: every heading in every
/// document — the contents, the numbering, the page — was an unknown variable
/// until the two were put in order.
#[test]
fn the_smallest_document_with_a_heading_compiles() {
    for src in ["#כותרת1[א]\n", "#h2[two]\n", "#כותרת(רמה: 8)[deep]\n"] {
        probe::layout(src, &DocConfig::default())
            .unwrap_or_else(|d| panic!("{src:?} did not compile: {d:?}"));
    }
}

/// A heading level the writer typed by accident — a number past any real
/// depth — is refused at once with the limit in the sentence, not handed to
/// Typst where every level costs time and a hundred million never returns.
#[test]
fn a_gigantic_heading_level_is_refused_instead_of_hanging() {
    let source = "#כותרת(רמה: 4294967295)[א]\n";
    let started = std::time::Instant::now();
    let diags = probe::layout(source, &DocConfig::default())
        .expect_err("a heading four billion levels deep is not a heading");
    let said = diags
        .iter()
        .map(|d| d.message.clone())
        .collect::<Vec<_>>()
        .join(" | ");
    assert!(
        said.contains("1000") && (said.contains("רמה") || said.to_lowercase().contains("level")),
        "the refusal has to name the limit and the argument: {said}"
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "refusing an impossible level took {:?}",
        started.elapsed()
    );
}

/// The page itself lays out headings at 10, 12 and 30, and each enters the
/// table of contents as a heading rather than disappearing or flattening.
#[test]
fn headings_at_depth_ten_twelve_and_thirty_reach_the_page() {
    for level in [10u32, 12, 30] {
        let src = format!("#תוכן()\n\n#כותרת(רמה: {level})[{MARK}]\n\nגוף.\n");
        let lines = lines_of(&src);
        let hits = lines.iter().filter(|l| l.contains(MARK)).count();
        assert!(
            hits >= 2,
            "level {level} should appear in the contents and on the page, found {hits}: {lines:?}"
        );
    }
}
