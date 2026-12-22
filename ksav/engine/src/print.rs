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
//! Shemos-kedoshim replacement is deliberately not here yet: which names are
//! replaced and with what (ה׳ or י״י, ק or a hyphen, and whether ordinary words
//! like אל are touched) is the owner's halachic decision, and guessing it
//! silently is the one failure this feature must not have (#44).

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

/// The document as it should be printed, with the export's choices applied.
///
/// Returns the input unchanged when neither choice is on, so a preview and a
/// document nobody asked to clean pay no allocation. Applying it twice is the
/// same as applying it once: it only deletes marks, and there is nothing left
/// to delete on the second pass.
#[must_use]
pub fn clean(body: &str, cfg: &DocConfig) -> String {
    if !cfg.strip_nikud && !cfg.strip_taamim {
        return body.to_string();
    }
    body.chars()
        .filter(|c| !((cfg.strip_taamim && is_taamim(*c)) || (cfg.strip_nikud && is_nikud(*c))))
        .collect()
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
    fn the_source_is_never_touched() {
        // `clean` takes `&str` and returns a new string; the caller's source is
        // the editor's and the preview's, and is not this function's to change.
        let source = POINTED.to_string();
        let _ = clean(&source, &cfg(true, true));
        assert_eq!(source, POINTED);
    }
}
