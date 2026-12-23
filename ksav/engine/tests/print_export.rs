//! What comes off the printer, without changing what the writer wrote (#44).
//!
//! Nikud, taamim and the sacred names are choices about one printed page, not
//! about the sefer's source. The export request carries them, the layout applies
//! them to a copy, and the next preview compile of the same document is pointed
//! and carries the names the writer typed.

use ksav_engine::print::{
    is_nikud, is_taamim, NameRule, Replacement, Shemos, ADNUS, ELOKIM, HAVAYAH, SHAKAI, TZEVAKOS,
};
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

fn with(set: Shemos) -> DocConfig {
    DocConfig {
        shemos: set,
        ..Default::default()
    }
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
    // four-letter name has a vav, the Elokim family one more he.
    let plain = page_text(pointed, &DocConfig::default());
    assert_eq!(count(&plain, 'ו'), 1, "{plain}");
    assert_eq!(count(&plain, 'ה'), 3, "{plain}");
    assert_eq!(count(&plain, 'ק'), 0, "{plain}");

    // Havayah + Elokim, the old `he` style: the four-letter name is a he and a
    // geresh, the Elokim family a kuf.
    let he = with(Shemos {
        havayah: NameRule::on(HAVAYAH),
        elokim: NameRule::on(ELOKIM),
        ..Default::default()
    });
    for src in [pointed, unpointed] {
        let page = page_text(src, &he);
        assert_eq!(count(&page, 'ו'), 0, "the name survived: {page}");
        assert_eq!(count(&page, '׳'), 1, "the geresh: {page}");
        assert_eq!(count(&page, 'ק'), 1, "the elokim family: {page}");
        assert!(!page.contains("יהוה") && !page.contains("אלהים"), "{page}");
    }

    // The other printed convention for the four-letter name: two yods and
    // gershayim, and no he is left anywhere on the page.
    let yod = with(Shemos {
        havayah: NameRule::on("י״י"),
        elokim: NameRule::on(ELOKIM),
        ..Default::default()
    });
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
fn each_rule_reaches_the_laid_out_page_on_its_own() {
    // Havayah alone: only the four-letter name changes; Elokim stays written.
    let h = page_text(
        "יהוה אלהים",
        &with(Shemos {
            havayah: NameRule::on(HAVAYAH),
            ..Default::default()
        }),
    );
    assert_eq!(count(&h, '׳'), 1, "{h}");
    assert_eq!(count(&h, 'ק'), 0, "{h}");
    assert_eq!(count(&h, 'ו'), 0, "{h}");

    // Elokim alone: the name's vav survives, the sacred he becomes a kuf.
    let e = page_text(
        "יהוה אלהים",
        &with(Shemos {
            elokim: NameRule::on(ELOKIM),
            ..Default::default()
        }),
    );
    assert_eq!(count(&e, 'ק'), 1, "{e}");
    assert_eq!(count(&e, '׳'), 0, "{e}");
    assert_eq!(count(&e, 'ו'), 1, "{e}");

    // Adnus and Shakai alone.
    let a = page_text(
        "אדני",
        &with(Shemos {
            adnus: NameRule::on(ADNUS),
            ..Default::default()
        }),
    );
    assert_eq!(count(&a, '׳'), 1, "{a}");
    let s = page_text(
        "שדי",
        &with(Shemos {
            shakai: NameRule::on(SHAKAI),
            ..Default::default()
        }),
    );
    assert_eq!(count(&s, '׳'), 1, "{s}");

    // Tzevakos after a divine name, and not standing alone.
    let t = with(Shemos {
        tzevakos: NameRule::on(TZEVAKOS),
        ..Default::default()
    });
    let phrase = page_text("יהוה צבאות", &t);
    assert_eq!(count(&phrase, '׳'), 1, "{phrase}");
    assert_eq!(count(&phrase, 'ו'), 1, "{phrase}");
    let alone = page_text("צבאות", &t);
    assert_eq!(count(&alone, '׳'), 0, "{alone}");
    assert_eq!(count(&alone, 'ו'), 1, "{alone}");
}

#[test]
fn the_writers_replace_table_reaches_the_page_and_never_the_source() {
    let src = "משה";
    let plain = page_text(src, &DocConfig::default());
    assert_eq!(count(&plain, '״'), 0, "{plain}");
    let cfg = with(Shemos {
        replace: vec![Replacement {
            from: "משה".into(),
            to: "מש״ה".into(),
        }],
        ..Default::default()
    });
    let page = page_text(src, &cfg);
    assert_eq!(count(&page, '״'), 1, "{page}");
    assert_eq!(src, "משה");
}

#[test]
fn the_request_carries_the_name_rules_and_refuses_what_it_cannot_read() {
    // The old one-word style is still read as the same page it used to print.
    let he = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה אלהים",
        "shemos": "he",
    }));
    assert_eq!(he.shemos.havayah, NameRule::on(HAVAYAH));
    assert_eq!(he.shemos.elokim, NameRule::on(ELOKIM));
    assert!(!he.shemos.adnus.on && !he.shemos.shakai.on && !he.shemos.tzevakos.on);

    let yod = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה אלהים",
        "shemos": "yod",
    }));
    assert_eq!(yod.shemos.havayah, NameRule::on("י״י"));
    assert_eq!(yod.shemos.elokim, NameRule::on(ELOKIM));

    // The granular object: rules by bool or by object, and the writer's table.
    let cfg = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה אלהים",
        "shemos": {
            "havayah": { "on": true, "replacement": "י״י" },
            "adnus": true,
            "elokim": { "on": true, "replacement": "כ" },
            "shakai": false,
            "replace": [
                { "from": "משה", "to": "מש״ה" },
                { "from": "X", "to": "" }
            ]
        }
    }));
    assert_eq!(cfg.shemos.havayah, NameRule::on("י״י"));
    assert_eq!(cfg.shemos.adnus, NameRule::on(ADNUS));
    assert_eq!(cfg.shemos.elokim, NameRule::on("כ"));
    assert!(!cfg.shemos.shakai.on);
    assert_eq!(cfg.shemos.tzevakos, NameRule::off(TZEVAKOS));
    assert_eq!(
        cfg.shemos.replace,
        vec![
            Replacement {
                from: "משה".into(),
                to: "מש״ה".into(),
            },
            Replacement {
                from: "X".into(),
                to: String::new(),
            },
        ]
    );
    assert!(cfg.spec_refusals.is_empty(), "{:?}", cfg.spec_refusals);

    // An object with a replacement and no `on` switches the rule on; a bare
    // `on: false` keeps its default replacement.
    let by_replacement = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה",
        "shemos": { "havayah": { "replacement": "א׳" }, "elokim": { "on": false } }
    }));
    assert_eq!(by_replacement.shemos.havayah, NameRule::on("א׳"));
    assert_eq!(by_replacement.shemos.elokim, NameRule::off(ELOKIM));

    // Absent, empty and null all mean off with the documented defaults.
    let none = DocConfig::from_json(&serde_json::json!({ "body": "יהוה" }));
    assert!(none.shemos.is_off());
    assert_eq!(none.shemos, Shemos::default());
    for value in [serde_json::json!(""), serde_json::json!(null)] {
        let off = DocConfig::from_json(&serde_json::json!({ "body": "יהוה", "shemos": value }));
        assert!(off.shemos.is_off(), "{value}");
        assert_eq!(off.shemos, Shemos::default());
    }

    // An unknown style is named rather than silently dropped.
    let bad = DocConfig::from_json(&serde_json::json!({ "body": "יהוה", "shemos": "yud" }));
    assert!(bad.shemos.is_off());
    assert!(
        bad.spec_refusals
            .iter()
            .any(|r| r.key == "shemos" && r.asked == "yud"),
        "{:?}",
        bad.spec_refusals
    );

    // A bad rule name, an empty replacement and a malformed pair are each named
    // and skipped; what can be read is still used.
    let bad_rules = DocConfig::from_json(&serde_json::json!({
        "body": "יהוה",
        "shemos": {
            "havayah": { "on": true, "replacement": "  " },
            "nope": true,
            "elokim": "yes",
            "replace": [
                { "from": "", "to": "x" },
                { "from": "א" },
                3
            ]
        }
    }));
    assert!(bad_rules.shemos.havayah.on, "the readable half survived");
    assert_eq!(bad_rules.shemos.havayah.replacement, HAVAYAH);
    assert!(!bad_rules.shemos.elokim.on);
    assert!(bad_rules.shemos.replace.is_empty());
    for key in [
        "shemos.havayah.replacement",
        "shemos.elokim",
        "shemos.replace",
    ] {
        assert!(
            bad_rules.spec_refusals.iter().any(|r| r.key == key),
            "no refusal for {key}: {:?}",
            bad_rules.spec_refusals
        );
    }
    assert!(
        bad_rules
            .spec_refusals
            .iter()
            .any(|r| r.key == "shemos" && r.asked == "nope"),
        "{:?}",
        bad_rules.spec_refusals
    );
}
