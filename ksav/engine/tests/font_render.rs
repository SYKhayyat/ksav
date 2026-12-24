//! What the fonts can and cannot draw, as the writer is told about it.

use ksav_engine::assets::Assets;
use ksav_engine::{compile_with, DocConfig};

/// A character no bundled face has is drawn as `.notdef` by Typst, which emits
/// no warning of its own. The writer sees an empty box on the page and has
/// nothing to act on; the compile must name the character that did it.
#[test]
fn a_character_no_font_can_draw_is_named_as_a_warning() {
    let out = compile_with("שלום 中\n", &DocConfig::default(), &Assets::default());
    assert!(out.ok, "the document still lays out: {:?}", out.diagnostics);
    let said = out
        .diagnostics
        .iter()
        .find(|d| d.severity == "warning" && d.message.contains("U+4E2D"));
    assert!(
        said.is_some(),
        "no warning named the missing character: {:?}",
        out.diagnostics
    );
    let said = said.unwrap();
    assert!(
        said.message.contains("中"),
        "the warning does not show the character it names: {}",
        said.message
    );
    assert_eq!(
        said.line,
        Some(1),
        "the warning should point at the line: {said:?}"
    );
}

/// And the ordinary case stays quiet: a pointed Hebrew sefer must not earn a
/// missing-glyph warning for text that every bundled Hebrew face draws.
#[test]
fn a_fully_pointed_hebrew_line_earns_no_missing_glyph_warning() {
    let out = compile_with(
        "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    assert!(out.ok, "{:?}", out.diagnostics);
    assert!(
        !out.diagnostics
            .iter()
            .any(|d| d.message.contains("empty boxes")),
        "the pointed line was reported as missing glyphs: {:?}",
        out.diagnostics
    );
}

/// Every place a document can name a font takes the same chain: an override in
/// a custom style or on a run does not fall back through the implicit font
/// book, where a cluster with a missing accent was left with tofu boxes.
#[test]
fn a_font_override_still_gets_the_pointed_fallback_chain() {
    for body in [
        "#עיצוב(גופן: \"Frank Ruhl Hofshi\")[בְּרֵאשִׁ֖ית בָּרָ֣א]\n",
        "#גופן_שונה(\"Frank Ruhl Hofshi\")[בְּרֵאשִׁ֖ית בָּרָ֣א]\n",
        "#כתב_רשי[בְּרֵאשִׁ֖ית בָּרָ֣א]\n",
    ] {
        let out = compile_with(body, &DocConfig::default(), &Assets::default());
        assert!(out.ok, "{body:?}: {:?}", out.diagnostics);
        assert!(
            !out.diagnostics
                .iter()
                .any(|d| d.message.contains("empty boxes")),
            "{body:?} still draws tofu: {:?}",
            out.diagnostics
        );
    }
}

/// `גופן` on the shared note style is a real setting, not a dead knob: the
/// note entry prints in the family it names.
#[test]
fn a_note_font_setting_sets_the_note_entry_font() {
    let body = "#הגדרות_טקסט_הערות(גופן: \"David Libre\")\nטקסט#הערה[הערה פנימית]\n";
    let doc = ksav_engine::probe::layout(body, &DocConfig::default()).expect("lays out");
    let runs = ksav_engine::probe::text_runs(&doc);
    let entry = runs
        .iter()
        .find(|r| r.text.contains("הערה פנימית"))
        .unwrap_or_else(|| panic!("no note entry run: {runs:?}"));
    assert_eq!(
        entry.font, "David Libre",
        "the note font setting was ignored: {runs:?}"
    );
}

/// A family name pasted into the font box with a stray space around it still
/// names the face: the engine trims the request before building the document.
#[test]
fn a_font_name_with_stray_whitespace_still_names_its_face() {
    let cfg = DocConfig::from_json(&serde_json::json!({ "font": "  David Libre  " }));
    assert_eq!(cfg.font, "David Libre");
    let out = compile_with("שלום\n", &cfg, &Assets::default());
    assert!(
        !out.diagnostics
            .iter()
            .any(|d| d.raw.contains("unknown font")),
        "the spaced face name did not resolve: {:?}",
        out.diagnostics
    );
}

/// The shared font reaches the side column too, and the endnote section.
#[test]
fn the_shared_note_font_reaches_side_notes_and_endnotes() {
    let side =
        "#הגדרות_טקסט_הערות(גופן: \"David Libre\")\n#עם_הערות_צד[טקסט#הערת_גיליון[צד פנימי]]\n";
    let doc = ksav_engine::probe::layout(side, &DocConfig::default()).expect("side note lays out");
    let runs = ksav_engine::probe::text_runs(&doc);
    let entry = runs
        .iter()
        .find(|r| r.text.contains("צד פנימי"))
        .unwrap_or_else(|| panic!("no side note run: {runs:?}"));
    assert_eq!(
        entry.font, "David Libre",
        "the side note ignored the font: {runs:?}"
    );

    let end =
        "#הגדרות_טקסט_הערות(גופן: \"David Libre\")\nטקסט#הערתסיום[סיום פנימי]\n#הערות_בסוף()\n";
    let doc = ksav_engine::probe::layout(end, &DocConfig::default()).expect("endnote lays out");
    let runs = ksav_engine::probe::text_runs(&doc);
    let entry = runs
        .iter()
        .find(|r| r.text.contains("סיום פנימי"))
        .unwrap_or_else(|| panic!("no endnote run: {runs:?}"));
    assert_eq!(
        entry.font, "David Libre",
        "the endnote ignored the font: {runs:?}"
    );
}
