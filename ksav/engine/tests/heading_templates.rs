//! Per-level prefixes and independent counters on headings and lists (#69).
//!
//! The template and the number are two choices, not one: a level may get the
//! literal `דף ` with no numbering, or a number with no prefix, or both, and its
//! counter moves only for headings at its own level.

use ksav_engine::probe::{self, Line};
use ksav_engine::DocConfig;

fn page_lines(body: &str) -> Vec<Line> {
    let doc = probe::layout(body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    probe::lines(&probe::text_runs(&doc), 1.0)
}

fn page_text(body: &str) -> String {
    page_lines(body)
        .iter()
        .map(Line::text)
        .collect::<Vec<_>>()
        .join("\n")
}

fn line_with<'a>(lines: &'a [Line], word: &str) -> &'a Line {
    lines
        .iter()
        .find(|l| l.contains(word))
        .unwrap_or_else(|| panic!("{word:?} is not on the page: {lines:?}"))
}

#[test]
fn a_level_has_its_own_counter_and_prefix() {
    let src = "#הגדרות_כותרת2(קידומת: \"דף \", מספור: \"א\", התחלה: 2)\n\n\
               #כותרת1[פרק א]\n\n#כותרת2[ברכות]\n\n#כותרת2[שבת]\n\n\
               #כותרת1[פרק ב]\n\n#כותרת2[עירובין]\n\n#כותרת2[פסחים]\n\nגוף.\n";
    let lines = page_lines(src);
    for (word, want) in [
        ("ברכות", "דף ב"),
        ("שבת", "דף ג"),
        ("עירובין", "דף ד"),
        ("פסחים", "דף ה"),
    ] {
        let line = line_with(&lines, word);
        assert!(
            line.text().contains(want),
            "{word} should read {want:?}, got {:?}",
            line.text()
        );
    }
    // A level that asked for nothing is untouched by its neighbour's setting.
    assert!(!line_with(&lines, "פרק א").text().contains("דף"));
}

#[test]
fn prefix_and_number_travel_apart() {
    // Template alone: every level-2 heading gets `דף ` and no number.
    let prefixed = page_text("#הגדרות_כותרת2(קידומת: \"דף \")\n\n#כותרת2[ברכות]\n\n#כותרת2[שבת]\n");
    assert!(prefixed.contains("דף ברכות"), "{prefixed}");
    assert!(prefixed.contains("דף שבת"), "{prefixed}");
    assert!(!prefixed.contains("דף א"), "{prefixed}");
    assert!(!prefixed.contains("דף ג "), "{prefixed}");

    // Number alone: every level-2 heading counts on its own, no template.
    let numbered = page_text("#הגדרות_כותרת2(מספור: \"א\")\n\n#כותרת2[ברכות]\n\n#כותרת2[שבת]\n");
    assert!(numbered.contains("א"), "{numbered}");
    assert!(numbered.contains("ב"), "{numbered}");
    assert!(!numbered.contains("דף"), "{numbered}");

    // The baseline without any setting is unchanged.
    let plain = page_text("#כותרת2[ברכות]\n");
    assert!(!plain.contains("דף") && !plain.contains("א "), "{plain}");
}

#[test]
fn a_counter_can_count_down() {
    let src = "#הגדרות_כותרת2(קידומת: \"דף \", מספור: \"א\", התחלה: 10, כיוון: \"יורד\")\n\n\
               #כותרת2[ברכות]\n\n#כותרת2[שבת]\n\n#כותרת2[עירובין]\n";
    let lines = page_lines(src);
    for (word, want) in [("ברכות", "דף י"), ("שבת", "דף ט"), ("עירובין", "דף ח")]
    {
        let line = line_with(&lines, word);
        assert!(
            line.text().contains(want),
            "{word} should read {want:?}, got {:?}",
            line.text()
        );
    }
}

#[test]
fn the_generated_text_can_stay_out_of_the_contents() {
    let src = "#תוכן()\n\n#הגדרות_כותרת2(קידומת: \"דף \", מספור: \"א\", התחלה: 2)\n\n\
               #כותרת1[פרק]\n\n#כותרת2[ברכות]\n\n#כותרת2[שבת]\n\nגוף.\n";
    let with = page_text(src);
    let count_with = with.matches("דף ").count();

    let without = page_text(&format!("#הגדרות_כותרת2(בתוכן_תבנית: false)\n{src}"));
    let count_without = without.matches("דף ").count();
    assert!(
        count_with > count_without,
        "the contents should repeat the prefix by default and drop it on request \
         ({count_with} against {count_without}):\n{with}\n---\n{without}"
    );
    // The body still carries it either way.
    assert!(without.contains("דף ב"), "{without}");
    assert!(without.contains("דף ג"), "{without}");
}

#[test]
fn a_list_depth_has_its_own_template_and_counter() {
    let src = "#הגדרות_רשימות(קידומת: \"סעיף \", מספור: \"א\", התחלה: 2, כיוון: \"יורד\")\n\n\
               #ממוספרת[ראשון][שני]\n";
    let text = page_text(src);
    assert!(text.contains("סעיף ב"), "{text}");
    assert!(text.contains("סעיף א"), "{text}");
}

#[test]
fn list_templates_are_per_depth_and_work_on_bullets_too() {
    let numbered = page_text(
        "#הגדרות_רשימות(קידומת: (\"א: \", \"ב: \"))\n\n#ממוספרת[חיצוני #ממוספרת[פנימי]]\n",
    );
    assert!(numbered.contains("א:"), "{numbered}");
    assert!(numbered.contains("ב:"), "{numbered}");

    let bullets = page_text("#הגדרות_רשימות(קידומת: \"פריט \")\n\n#רשימה[אחד][שתים]\n");
    assert_eq!(bullets.matches("פריט").count(), 2, "{bullets}");
}

#[test]
fn a_list_template_has_no_depth_cap() {
    let letters = ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י", "כ", "ל"];
    let prefix: Vec<String> = letters.iter().map(|l| format!("\"{l}| \"")).collect();
    let mut body = String::new();
    for d in (1..=12).rev() {
        body = format!("#רשימה[עומק{d} {body}]");
    }
    let src = format!(
        "#הגדרות_רשימות(קידומת: ({}))\n\n{body}\n",
        prefix.join(", ")
    );
    let text = page_text(&src);
    for letter in letters {
        let needle = format!("{letter}| ");
        assert!(
            text.contains(&needle),
            "the level starting {needle:?} is missing:\n{text}"
        );
    }
    assert!(text.contains("ל| "), "{text}");
}

/// A suffix with no numbering sits after the title in the contents too (#500).
///
/// The heading prints `ברכות־סוף`; the contents entry printed the suffix before
/// the entry body (`־סוף ברכות`) because the prefix builder emitted it.
#[test]
fn a_suffix_with_no_number_follows_the_title_in_the_contents() {
    let src = "#הגדרות_כותרת1(סיומת: \"־סוף\")\n#תוכן()\n#כותרת1[ברכות]\n";
    let lines = page_lines(src);
    let entries: Vec<String> = lines
        .iter()
        .filter(|l| l.contains("ברכות") && l.contains("סוף"))
        .map(|l| l.text())
        .collect();
    assert_eq!(
        entries.len(),
        2,
        "expected the contents entry and the heading:\n{lines:?}"
    );
    for entry in &entries {
        assert!(
            entry.contains("ברכות־סוף"),
            "the suffix must follow the title in both the contents and the heading, got {entry:?}"
        );
        assert!(
            !entry.contains("־סוף ברכות"),
            "the suffix must not precede the title, got {entry:?}"
        );
    }
}
