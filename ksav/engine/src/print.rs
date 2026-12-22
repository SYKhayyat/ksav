//! Removing what should not be on paper — at export time, never in the source.
//!
//! A sefer is a printed object, and some of what a writer types is there for
//! the editor and not for the page: vowel points and cantillation, and the
//! honorific changes a printed sefer makes to sacred names. The choices belong
//! to one export, not to the document: the source keeps every mark, and a later
//! proof or a second reader still sees the pointed text.
//!
//! The marks are the Hebrew combining block's two families, which are not the
//! same request and therefore are not one switch:
//!
//! * **טעמים** — the cantillation accents, `U+0591..=U+05AF`.
//! * **ניקוד** — the points, `U+05B0..=U+05BD`, rafe (`U+05BF`), the shin/sin dot
//!   (`U+05C1..=U+05C2`), the upper and lower dots (`U+05C4..=U+05C5`) and
//!   qamats qatan (`U+05C7`).
//!
//! Four characters inside that same block are not marks at all: maqaf, paseq,
//! sof pasuq and nun hafukha separate words or verses. They are left alone
//! because removing one joins the words on either side, which is what
//! `girsa-hebrew`'s own `is_mark` exists to prevent.
//!
//! **Shemos kedoshim** (#44) is the third choice, and it replaces rather than
//! deletes: the four-letter name is printed as the style the writer picked for
//! this export (`ה׳` or `י״י`), and the אֱלֹהִים family is printed with a ק
//! (`אלקים`). Only names that are never an ordinary word are touched; doubtful
//! ones are left alone — `אל` is also "to", `אלה` is "these", and `אדני` is
//! "my lord" as often as it is the name.

use crate::DocConfig;

/// The cantillation accents, which sit below and above the letters.
///
/// Which characters are marks at all is `girsa-hebrew`'s answer, not this
/// file's: the crate owns the block and the four word separators inside it
/// (`prohibitions.test.mjs` forbids writing the block out by hand). Unicode
/// sets the block's accents below its points — `U+05B0`, HEBREW POINT SHEVA,
/// is the first point — so the split is that one boundary over the crate's
/// answer.
#[must_use]
pub fn is_taamim(c: char) -> bool {
    girsa_hebrew::is_mark(c) && c < '\u{05B0}'
}

/// The vowel points and the other marks that hang off a Hebrew letter: the
/// crate's marks from HEBREW POINT SHEVA up. The four word separators inside
/// the block are nobody's mark in `girsa-hebrew`, so they are in neither
/// predicate and both strips leave them alone.
#[must_use]
pub fn is_nikud(c: char) -> bool {
    girsa_hebrew::is_mark(c) && c >= '\u{05B0}'
}

/// How the printed page writes the four-letter name (שם ה׳).
///
/// A per-export choice, like `strip_nikud`: the source keeps the name the way
/// the writer typed it, and two exports of one sefer may follow two conventions.
/// The common printed forms are the He with a geresh (`ה׳`) and the two yods
/// with gershayim (`י״י`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Shemos {
    /// Left as written.
    #[default]
    Off,
    /// `ה׳` — the He with a geresh.
    He,
    /// `י״י` — two yods with gershayim.
    Yod,
}

impl Shemos {
    pub const ALL: &'static [Shemos] = &[Shemos::Off, Shemos::He, Shemos::Yod];

    /// The wire spelling: empty for `Off`.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Shemos::Off => "",
            Shemos::He => "he",
            Shemos::Yod => "yod",
        }
    }

    /// What the four-letter name is printed as, unpointed.
    #[must_use]
    pub fn replacement(self) -> &'static str {
        match self {
            Shemos::Off => "",
            Shemos::He => "ה׳",
            Shemos::Yod => "י״י",
        }
    }

    /// Read the style named on the wire, in any case. An empty string is `Off`.
    #[must_use]
    pub fn read(written: &str) -> Option<Shemos> {
        let w = written.trim().to_ascii_lowercase();
        if w.is_empty() {
            return Some(Shemos::Off);
        }
        Shemos::ALL.iter().copied().find(|s| s.name() == w)
    }
}

/// The consonant skeletons of the אֱלֹהִים family that a printed page writes
/// with a ק, and which letter of each is the sacred He: the third in `אלה…`,
/// the fourth in `אלוה…`. Anything not on this list — `אל`, `אלה`, `אדני`,
/// `שדי`, `יה` — is doubtful and stays as written.
const ELOKIM: &[(&str, usize)] = &[
    ("אלהים", 2),
    ("אלהי", 2),
    ("אלהיך", 2),
    ("אלהיכם", 2),
    ("אלהיכן", 2),
    ("אלהינו", 2),
    ("אלהיו", 2),
    ("אלהיה", 2),
    ("אלהיהם", 2),
    ("אלהיהן", 2),
    ("אלוה", 3),
    ("אלוהים", 3),
    ("אלוהי", 3),
    ("אלוהיך", 3),
    ("אלוהיכם", 3),
    ("אלוהיכן", 3),
    ("אלוהינו", 3),
    ("אלוהיו", 3),
    ("אלוהיה", 3),
    ("אלוהיהם", 3),
    ("אלוהיהן", 3),
];

/// A Hebrew letter, as distinct from the marks that hang on one.
fn is_letter(c: char) -> bool {
    girsa_hebrew::is_hebrew_letter(c)
}

/// A combining mark: nikud or taamim, never a word separator.
fn is_mark(c: char) -> bool {
    girsa_hebrew::is_mark(c)
}

/// A letter that can stand before a name as a prefix and is kept as written:
/// `וַיהוָה` prints `וַה׳`, `הָאֱלֹהִים` prints `הָאֱלֹקִים`.
fn is_prefix(c: char) -> bool {
    matches!(c, 'ו' | 'ה' | 'ב' | 'כ' | 'ל' | 'מ' | 'ש')
}

/// Replace the sacred names a printed page changes, word by word.
///
/// A word is a run of letters and the marks hanging on them, so a name inside a
/// larger word is never half-matched, and every mark stays on the letter it was
/// on: pointed `אֱלֹהִים` becomes `אֱלֹקִים`, unpointed `אלהים` becomes `אלקים`.
fn replace_names(body: &str, style: Shemos) -> String {
    let chars: Vec<char> = body.chars().collect();
    let mut out = String::with_capacity(body.len());
    let mut i = 0;
    while i < chars.len() {
        if !is_letter(chars[i]) {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let mut end = i;
        while end < chars.len() && (is_letter(chars[end]) || is_mark(chars[end])) {
            end += 1;
        }
        let at: Vec<usize> = (i..end).filter(|&k| is_letter(chars[k])).collect();
        // A name never begins with a prefix letter, so every leading prefix
        // letter is one and stays in the printed word.
        let split = at.iter().take_while(|&&k| is_prefix(chars[k])).count();
        let stem: String = at[split..].iter().map(|&k| chars[k]).collect();
        if stem == "יהוה" {
            out.extend(&chars[i..at[split]]);
            out.push_str(style.replacement());
        } else if let Some(idx) = ELOKIM.iter().find(|(s, _)| *s == stem).map(|(_, n)| *n) {
            let he = at[split + idx];
            out.extend(&chars[i..he]);
            out.push('ק');
            out.extend(&chars[he + 1..end]);
        } else {
            out.extend(&chars[i..end]);
        }
        i = end;
    }
    out
}

/// The document as it should be printed, with the export's choices applied.
///
/// Returns the input unchanged when no choice is on, so a preview and a document
/// nobody asked to clean pay no allocation. Applying it twice is the same as
/// applying it once: it only deletes marks and replaces names, and nothing it
/// has already cleaned is still a mark or still a name.
#[must_use]
pub fn clean(body: &str, cfg: &DocConfig) -> String {
    if !cfg.strip_nikud && !cfg.strip_taamim && cfg.shemos == Shemos::Off {
        return body.to_string();
    }
    let stripped: String = if cfg.strip_nikud || cfg.strip_taamim {
        body.chars()
            .filter(|c| !((cfg.strip_taamim && is_taamim(*c)) || (cfg.strip_nikud && is_nikud(*c))))
            .collect()
    } else {
        body.to_string()
    };
    if cfg.shemos == Shemos::Off {
        return stripped;
    }
    replace_names(&stripped, cfg.shemos)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(nikud: bool, taamim: bool) -> DocConfig {
        DocConfig {
            strip_nikud: nikud,
            strip_taamim: taamim,
            ..Default::default()
        }
    }

    fn names(style: Shemos) -> DocConfig {
        DocConfig {
            shemos: style,
            ..Default::default()
        }
    }

    /// The pointed opening of Bereshis, with both kinds of mark in one word.
    const POINTED: &str = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים";

    #[test]
    fn stripping_nikud_leaves_the_taamim() {
        let out = clean(POINTED, &cfg(true, false));
        assert!(!out.chars().any(is_nikud), "a point survived: {out}");
        assert!(
            out.chars().any(is_taamim),
            "the accents went with the points"
        );
        let letters = |s: &str| s.chars().filter(|c| ('א'..='ת').contains(c)).count();
        assert_eq!(
            letters(&out),
            letters(POINTED),
            "the letters changed: {out}"
        );
    }

    #[test]
    fn stripping_taamim_leaves_the_nikud() {
        let out = clean(POINTED, &cfg(false, true));
        assert!(!out.chars().any(is_taamim));
        assert!(
            out.chars().any(is_nikud),
            "the points went with the accents"
        );
        // The dagesh in בְּ is a point, not an accent.
        assert!(out.contains('\u{05BC}'), "{out}");
    }

    #[test]
    fn both_together_leave_the_letters_and_the_word_separators() {
        let out = clean("אֶת־הַשָּׁמַיִם׃", &cfg(true, true));
        assert_eq!(out, "את־השמים׃");
    }

    #[test]
    fn nothing_asked_for_is_the_same_bytes() {
        assert_eq!(clean(POINTED, &cfg(false, false)), POINTED);
    }

    #[test]
    fn the_four_letter_name_takes_the_chosen_style_pointed_or_not() {
        assert_eq!(clean("יהוה", &names(Shemos::He)), "ה׳");
        assert_eq!(clean("יהוה", &names(Shemos::Yod)), "י״י");
        // The pointed form is the same word: the marks go with the name.
        assert_eq!(clean("יְהוָה", &names(Shemos::He)), "ה׳");
        assert_eq!(clean("יְהוָה", &names(Shemos::Yod)), "י״י");
        // A prefix letter stays, with the mark that hangs on it.
        assert_eq!(clean("וַיהוָה", &names(Shemos::He)), "וַה׳");
        assert_eq!(clean("בַּיהוָה", &names(Shemos::Yod)), "בַּי״י");
        assert_eq!(
            clean("אֶת־יְהוָה׃", &names(Shemos::He)),
            "אֶת־ה׳׃",
            "word separators stay"
        );
    }

    #[test]
    fn the_elokim_family_is_printed_with_a_kuf_keeping_every_mark() {
        assert_eq!(clean("אלהים", &names(Shemos::He)), "אלקים");
        assert_eq!(clean("אֱלֹהִים", &names(Shemos::He)), "אֱלֹקִים");
        assert_eq!(clean("אֱלֹהֵי", &names(Shemos::Yod)), "אֱלֹקֵי");
        assert_eq!(clean("אֱלֹהֵינוּ", &names(Shemos::He)), "אֱלֹקֵינוּ");
        assert_eq!(clean("אֱלוֹהַּ", &names(Shemos::He)), "אֱלוֹקַּ");
        // Prefixes are kept; the name inside the word is what changes.
        assert_eq!(clean("הָאֱלֹהִים", &names(Shemos::He)), "הָאֱלֹקִים");
        assert_eq!(clean("לֵאלֹהִים", &names(Shemos::He)), "לֵאלֹקִים");
        assert_eq!(clean("וֵאלֹהֵיכֶם", &names(Shemos::He)), "וֵאלֹקֵיכֶם");
    }

    #[test]
    fn doubtful_words_are_left_alone() {
        for word in [
            "אל",
            "אלה",
            "אלי",
            "אדני",
            "שדי",
            "יה",
            "אליהו",
            "כשדים",
            "הללויה",
        ] {
            assert_eq!(clean(word, &names(Shemos::He)), word, "{word} was changed");
            assert_eq!(clean(word, &names(Shemos::Yod)), word, "{word} was changed");
        }
    }

    #[test]
    fn a_name_is_not_matched_in_the_middle_of_a_plain_word() {
        // `אֱלֹהִים` is the name; `אלהים` inside a longer word is not one we know.
        assert_eq!(clean("באלוהימה", &names(Shemos::He)), "באלוהימה");
        assert_eq!(clean("כאלה", &names(Shemos::He)), "כאלה");
    }

    #[test]
    fn shemos_off_changes_nothing_and_the_change_is_idempotent() {
        assert_eq!(clean(POINTED, &names(Shemos::Off)), POINTED);
        let once = clean("יְהוָה אֱלֹהִים", &names(Shemos::He));
        assert_eq!(once, "ה׳ אֱלֹקִים");
        assert_eq!(clean(&once, &names(Shemos::He)), once);
    }

    #[test]
    fn stripping_and_replacement_are_one_export() {
        let out = clean(
            POINTED,
            &DocConfig {
                strip_nikud: true,
                strip_taamim: true,
                shemos: Shemos::He,
                ..Default::default()
            },
        );
        assert_eq!(out, "בראשית ברא אלקים");
    }

    #[test]
    fn the_style_is_read_in_any_case_and_an_unknown_one_is_refused() {
        assert_eq!(Shemos::read(""), Some(Shemos::Off));
        assert_eq!(Shemos::read("he"), Some(Shemos::He));
        assert_eq!(Shemos::read(" YOD "), Some(Shemos::Yod));
        assert_eq!(Shemos::read("yud"), None);
    }

    #[test]
    fn the_source_is_never_touched() {
        // `clean` takes `&str` and returns a new string; the caller's source is
        // the editor's and the preview's, and is not this function's to change.
        let source = POINTED.to_string();
        let _ = clean(&source, &cfg(true, true));
        assert_eq!(source, POINTED);
    }
}
