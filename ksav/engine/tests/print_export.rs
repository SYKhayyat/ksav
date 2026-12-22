//! What comes off the printer, without changing what the writer wrote (#44).
//!
//! Nikud and taamim are choices about one printed page, not about the sefer's
//! source. The export request carries them, the layout applies them to a copy,
//! and the next preview compile of the same document is pointed again.

use ksav_engine::probe::{self, Line};
use ksav_engine::DocConfig;

const POINTED: &str = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֶת־הַשָּׁמַיִם׃";

fn page_text(src: &str, cfg: &DocConfig) -> String {
    let doc = probe::layout(src, cfg).unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    probe::lines(&probe::text_runs(&doc), 1.0)
        .iter()
        .map(Line::text)
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_nikud(c: char) -> bool {
    matches!(
        c,
        '\u{05B0}'..='\u{05BD}'
            | '\u{05BF}'
            | '\u{05C1}'..='\u{05C2}'
            | '\u{05C4}'..='\u{05C5}'
            | '\u{05C7}'
    )
}

fn is_taamim(c: char) -> bool {
    ('\u{0591}'..='\u{05AF}').contains(&c)
}

#[test]
fn the_preview_is_pointed_and_the_export_is_clean() {
    let plain = page_text(POINTED, &DocConfig::default());
    assert!(plain.chars().any(is_nikud), "{plain}");
    assert!(plain.chars().any(is_taamim), "{plain}");

    let clean = page_text(
        POINTED,
        &DocConfig {
            strip_nikud: true,
            strip_taamim: true,
            ..Default::default()
        },
    );
    assert!(!clean.chars().any(is_nikud), "a point survived: {clean}");
    assert!(!clean.chars().any(is_taamim), "an accent survived: {clean}");
    // The letters are still the sefer's, and the word separators still separate.
    assert!(clean.contains('ב'), "{clean}");
    assert!(clean.contains('־'), "maqaf was treated as a mark: {clean}");
    assert!(
        clean.contains('׃'),
        "sof pasuq was treated as a mark: {clean}"
    );
}

#[test]
fn the_two_strips_are_two_requests() {
    let vowels = page_text(
        POINTED,
        &DocConfig {
            strip_nikud: true,
            ..Default::default()
        },
    );
    assert!(!vowels.chars().any(is_nikud), "{vowels}");
    assert!(
        vowels.chars().any(is_taamim),
        "taamim went with nikud: {vowels}"
    );

    let accents = page_text(
        POINTED,
        &DocConfig {
            strip_taamim: true,
            ..Default::default()
        },
    );
    assert!(!accents.chars().any(is_taamim), "{accents}");
    assert!(
        accents.chars().any(is_nikud),
        "nikud went with taamim: {accents}"
    );
}

#[test]
fn the_request_carries_the_two_choices() {
    let cfg = DocConfig::from_json(&serde_json::json!({
        "body": POINTED,
        "strip_nikud": true,
        "strip_taamim": true,
    }));
    assert!(cfg.strip_nikud);
    assert!(cfg.strip_taamim);
    // And absent means off, which is what every document written before this
    // request existed asks for.
    let none = DocConfig::from_json(&serde_json::json!({ "body": POINTED }));
    assert!(!none.strip_nikud && !none.strip_taamim);
}
