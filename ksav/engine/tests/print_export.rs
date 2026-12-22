//! What comes off the printer, without changing what the writer wrote (#44).
//!
//! Nikud, taamim and the sacred names are choices about one printed page, not
//! about the sefer's source. The export request carries them, the layout applies
//! them to a copy, and the next preview compile of the same document is pointed
//! and carries the names the writer typed.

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

/// The marks that are vowel points: what `girsa-hebrew` calls a mark, less the
/// cantillation accents (the lower half of the block).
fn is_nikud(c: char) -> bool {
    girsa_hebrew::is_mark(c) && !is_taamim(c)
}

fn is_taamim(c: char) -> bool {
    girsa_hebrew::is_mark(c) && c <= '\u{05AF}'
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

/// How many of one character a laid-out page holds.
///
/// Counts and not substrings: a Hebrew page's runs do not always join in
/// logical order (a word can arrive in two), so what is asserted about the page
/// is which letters and marks it holds, and `print.rs`'s own tests assert the
/// exact strings.
fn count(page: &str, c: char) -> usize {
    page.chars().filter(|x| *x == c).count()
}

#[test]
fn the_page_prints_the_sacred_names_the_export_chose() {
    let pointed = "יְהוָה אֱלֹהִים";
    let unpointed = "יהוה אלהים";

    // Nothing asked for: the page carries the names as they were written — the
    // four-letter name has two he's and a vav, the Elokim family one more he.
    let plain = page_text(pointed, &DocConfig::default());
    assert_eq!(count(&plain, 'ו'), 1, "{plain}");
    assert_eq!(count(&plain, 'ה'), 3, "{plain}");
    assert_eq!(count(&plain, 'ק'), 0, "{plain}");

    // `ה׳`: the four-letter name is a he and a geresh, the Elokim family a kuf.
    let he = DocConfig {
        shemos: ksav_engine::print::Shemos::He,
        ..Default::default()
    };
    for src in [pointed, unpointed] {
        let page = page_text(src, &he);
        assert_eq!(count(&page, 'ו'), 0, "the name survived: {page}");
        assert_eq!(count(&page, '׳'), 1, "the geresh: {page}");
        assert_eq!(count(&page, 'ק'), 1, "the elokim family: {page}");
        assert!(!page.contains("יהוה") && !page.contains("אלהים"), "{page}");
    }

    // `י״י`: two yods and gershayim, and no he is left anywhere on the page.
    let yod = DocConfig {
        shemos: ksav_engine::print::Shemos::Yod,
        ..Default::default()
    };
    for src in [pointed, unpointed] {
        let page = page_text(src, &yod);
        assert_eq!(count(&page, 'ו'), 0, "the name survived: {page}");
        assert_eq!(count(&page, 'ה'), 0, "a he survived: {page}");
        assert_eq!(count(&page, '״'), 1, "the gershayim: {page}");
        assert_eq!(count(&page, 'ק'), 1, "the elokim family: {page}");
        assert!(!page.contains("יהוה") && !page.contains("אלהים"), "{page}");
    }
}

#[test]
fn the_request_carries_the_name_style_and_refuses_one_it_cannot_print() {
    let cfg = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה אלהים",
        "shemos": "he",
    }));
    assert_eq!(cfg.shemos, ksav_engine::print::Shemos::He);
    let cfg = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה אלהים",
        "shemos": "yod",
    }));
    assert_eq!(cfg.shemos, ksav_engine::print::Shemos::Yod);
    // Absent or empty means as written.
    let none = DocConfig::from_json(&serde_json::json!({ "body": "יהוה" }));
    assert_eq!(none.shemos, ksav_engine::print::Shemos::Off);
    let empty = DocConfig::from_json(&serde_json::json!({ "body": "יהוה", "shemos": "" }));
    assert_eq!(empty.shemos, ksav_engine::print::Shemos::Off);
    // A style the engine cannot print is named rather than silently dropped.
    let bad = DocConfig::from_json(&serde_json::json!({ "body": "יהוה", "shemos": "yud" }));
    assert_eq!(bad.shemos, ksav_engine::print::Shemos::Off);
    assert!(
        bad.spec_refusals
            .iter()
            .any(|r| r.key == "shemos" && r.asked == "yud"),
        "{:?}",
        bad.spec_refusals
    );
}
