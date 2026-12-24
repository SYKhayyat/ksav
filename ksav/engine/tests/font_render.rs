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
