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
//! deletes. It is five built-in rules, each switched on on its own and each
//! with a replacement the writer may change, so the writer never has to type a
//! shem:
//!
//! * **Havayah** — the four-letter name (`יהוה`), printed `ה׳` by default.
//! * **Adnus** — `אדני`, printed `אד׳` by default.
//! * **Elokim** — the `אֱלֹהִים` family; its sacred He is printed `ק` by
//!   default, so `אֱלֹהִים` is printed `אֱלֹקִים`.
//! * **Shakai** — `שדי`, printed `ש׳` by default.
//! * **Tzevakos** — `צבאות` in a divine-name phrase (`יהוה צבאות`), printed
//!   `צב׳` by default. `צבאות` on its own is "armies" and is never touched.
//!
//! Ambiguous words are never touched by a built-in rule: `אל`, `אלה`, `אלי`,
//! `אדון`, `אדנות`, `יה`, `אהיה`. When a word carries its nikud, a pointed
//! `אֲדֹנִי` ("my lord") and a pointed `שֵׁדִי` ("my demon") are also left
//! alone — those are the secular readings, not the names. Unpointed, the two
//! readings have the same letters and the rule the writer switched on applies.
//!
//! On top of the rules sits the writer's own replacement table — literal "this
//! becomes that" pairs, applied after the rules in one left-to-right pass.
//! Everything is off by default and applies only to what is printed; the saved
//! document keeps every mark and every name.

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

/// The default printed form of the four-letter name.
pub const HAVAYAH: &str = "ה׳";
/// The default printed form of Adnus (`אדני`).
pub const ADNUS: &str = "אד׳";
/// What replaces the sacred He of the Elokim family.
pub const ELOKIM: &str = "ק";
/// The default printed form of Shakai (`שדי`).
pub const SHAKAI: &str = "ש׳";
/// The default printed form of Tzevakos (`צבאות`) in a divine-name phrase.
pub const TZEVAKOS: &str = "צב׳";

/// One built-in rule: switched on or off, and what it prints instead.
///
/// For `elokim`, `replacement` is what replaces the letter He in the name; for
/// the other four it replaces the whole name, and an attached prefix stays.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct NameRule {
    pub on: bool,
    pub replacement: String,
}

impl NameRule {
    /// This rule off, holding its default replacement for when it is switched on.
    #[must_use]
    pub fn off(replacement: &str) -> Self {
        Self {
            on: false,
            replacement: replacement.to_string(),
        }
    }

    /// This rule on, printing `replacement`.
    #[must_use]
    pub fn on(replacement: &str) -> Self {
        Self {
            on: true,
            replacement: replacement.to_string(),
        }
    }

    /// What this rule prints. A direct builder that left the replacement empty
    /// gets the rule's default rather than a name deleted from the page.
    fn printed<'a>(&'a self, default: &'a str) -> &'a str {
        if self.replacement.is_empty() {
            default
        } else {
            &self.replacement
        }
    }
}

/// One pair of the writer's own replacement table: `from` becomes `to`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Replacement {
    pub from: String,
    pub to: String,
}

/// The export's sacred-name choices: five built-in rules and the writer's own
/// "this becomes that" table. All off and empty by default.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Shemos {
    pub havayah: NameRule,
    pub adnus: NameRule,
    pub elokim: NameRule,
    pub shakai: NameRule,
    pub tzevakos: NameRule,
    pub replace: Vec<Replacement>,
}

impl Default for Shemos {
    fn default() -> Self {
        Self {
            havayah: NameRule::off(HAVAYAH),
            adnus: NameRule::off(ADNUS),
            elokim: NameRule::off(ELOKIM),
            shakai: NameRule::off(SHAKAI),
            tzevakos: NameRule::off(TZEVAKOS),
            replace: Vec::new(),
        }
    }
}

impl Shemos {
    /// Nothing asked for: no rule switched on and no replacement pair.
    #[must_use]
    pub fn is_off(&self) -> bool {
        !self.havayah.on
            && !self.adnus.on
            && !self.elokim.on
            && !self.shakai.on
            && !self.tzevakos.on
            && self.replace.is_empty()
    }

    /// The old one-word wire spelling, kept for a caller written before the
    /// rules became individual: empty is all off, `he` is Havayah `ה׳` with the
    /// Elokim family, `yod` is Havayah `י״י` with the Elokim family.
    #[must_use]
    pub fn read_shorthand(written: &str) -> Option<Shemos> {
        let w = written.trim().to_ascii_lowercase();
        let mut set = Shemos::default();
        match w.as_str() {
            "" => {}
            "he" => {
                set.havayah = NameRule::on(HAVAYAH);
                set.elokim = NameRule::on(ELOKIM);
            }
            "yod" => {
                set.havayah = NameRule::on("י״י");
                set.elokim = NameRule::on(ELOKIM);
            }
            _ => return None,
        }
        Some(set)
    }
}

/// The consonant skeletons of the אֱלֹהִים family that a printed page writes
/// with a ק, and which letter of each is the sacred He: the third in `אלה…`,
/// the fourth in `אלוה…`. Anything not on this list — `אל`, `אלה`, `אדני`,
/// `שדי`, `יה` — is doubtful and stays as written by this rule.
///
/// `אלהים אחרים` ("other gods") has the same letters as the name and is not
/// special-cased here: the rule is about the form, not about what the phrase
/// means. That is a judgement call for the owner, reported rather than guessed.
const ELOKIM_FORMS: &[(&str, usize)] = &[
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
    ("אלהימו", 2),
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
    ("אלוהימו", 3),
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

/// The vowel under the nun of the divine name (`אֲדֹנָי`).
const QAMATZ: char = '\u{05B8}';
/// The vowel under the shin and dalet of the name (`שַׁדַּי`).
const PATAH: char = '\u{05B7}';

/// The marks hanging off the letter at `letter` (which is a char index).
fn marks_after(chars: &[char], letter: usize) -> &[char] {
    let mut q = letter + 1;
    while q < chars.len() && is_mark(chars[q]) {
        q += 1;
    }
    &chars[letter + 1..q]
}

/// Which letter of this consonant skeleton is the sacred He, if it is one of
/// the אֱלֹהִים forms at all.
fn elokim_he(stem: &str) -> Option<usize> {
    ELOKIM_FORMS
        .iter()
        .find(|(s, _)| *s == stem)
        .map(|(_, n)| *n)
}

/// Whether a consonant skeleton is one of the names a divine-name phrase can
/// be built on. `צבאות` itself is not one: only what comes before it is asked.
fn is_divine_stem(stem: &str) -> bool {
    stem == "יהוה" || stem == "אדני" || stem == "שדי" || elokim_he(stem).is_some()
}

/// `אֲדֹנִי` ("my lord") and `אֲדֹנֵי` ("my lords") are people, not the name:
/// their nun is pointed with a vowel other than the divine name's qamatz. A
/// word with no nikud has no such answer and the rule applies.
fn secular_adnus(chars: &[char], at: &[usize], split: usize) -> bool {
    let nun = marks_after(chars, at[split + 2]);
    !nun.is_empty() && !nun.contains(&QAMATZ)
}

/// `שֵׁדִי` ("my demon") and `שֵׁדֵי` ("demons of") are not `שַׁדַּי`: pointed,
/// the name carries a patah under both stem letters, and any other pointing is
/// a secular reading. Unpointed, the rule the writer switched on applies.
fn secular_shakai(chars: &[char], at: &[usize], split: usize) -> bool {
    let shin = marks_after(chars, at[split]);
    let dalet = marks_after(chars, at[split + 1]);
    if shin.is_empty() && dalet.is_empty() {
        return false;
    }
    !(shin.contains(&PATAH) && (dalet.contains(&PATAH) || dalet.contains(&QAMATZ)))
}

/// The divine-name skeleton a word carries after its attached prefixes, if it
/// carries one. This is what makes `יהוה צבאות` a phrase and `צבאות` alone an
/// ordinary word. A pointed secular reading (`אֲדֹנִי`, `שֵׁדִי`) is not one,
/// so it does not make the next word a divine-name phrase either.
fn divine_stem_of(chars: &[char], at: &[usize], max_prefix: usize) -> Option<&'static str> {
    for split in 0..=max_prefix {
        if split >= at.len() {
            break;
        }
        let stem: String = at[split..].iter().map(|&k| chars[k]).collect();
        for candidate in ["יהוה", "אדני", "שדי"] {
            if candidate == stem {
                if candidate == "אדני" && secular_adnus(chars, at, split) {
                    continue;
                }
                if candidate == "שדי" && secular_shakai(chars, at, split) {
                    continue;
                }
                return Some(candidate);
            }
        }
        if let Some((found, _)) = ELOKIM_FORMS.iter().find(|(s, _)| *s == stem) {
            return Some(*found);
        }
    }
    None
}

/// What one word asks the printer to do to it.
enum Hit {
    /// Print `to` in place of the whole name; the attached prefix stays.
    Whole { split: usize, to: String },
    /// Replace just the letter at char index `he` with `to`, keeping every
    /// other letter and every mark.
    Letter { he: usize, to: String },
}

/// The first enabled rule that claims this word, trying the longest stem first
/// so that a name whose own first letter can be a prefix (`שדי`) is still the
/// name and not a prefix followed by nonsense.
fn hit_for_word(
    chars: &[char],
    at: &[usize],
    max_prefix: usize,
    rules: &Shemos,
    prev: Option<&str>,
) -> Option<Hit> {
    for split in 0..=max_prefix {
        if split >= at.len() {
            break;
        }
        let stem: String = at[split..].iter().map(|&k| chars[k]).collect();
        if rules.havayah.on && stem == "יהוה" {
            return Some(Hit::Whole {
                split,
                to: rules.havayah.printed(HAVAYAH).to_string(),
            });
        }
        if rules.adnus.on && stem == "אדני" && !secular_adnus(chars, at, split) {
            return Some(Hit::Whole {
                split,
                to: rules.adnus.printed(ADNUS).to_string(),
            });
        }
        if rules.elokim.on {
            if let Some(idx) = elokim_he(&stem) {
                return Some(Hit::Letter {
                    he: at[split + idx],
                    to: rules.elokim.printed(ELOKIM).to_string(),
                });
            }
        }
        if rules.shakai.on && stem == "שדי" && !secular_shakai(chars, at, split) {
            return Some(Hit::Whole {
                split,
                to: rules.shakai.printed(SHAKAI).to_string(),
            });
        }
        if rules.tzevakos.on && stem == "צבאות" && prev.is_some_and(is_divine_stem) {
            return Some(Hit::Whole {
                split,
                to: rules.tzevakos.printed(TZEVAKOS).to_string(),
            });
        }
    }
    None
}

/// Byte ranges of the source that are markup rather than prose: command names,
/// argument lists, code blocks, comments and raw blocks. A print-time rewrite
/// of words (the built-in name rules and the writer's replace table) must not
/// touch these: replacing `תיבה` inside `#תיבה[שלום]` renames the command and
/// the document stops compiling.
///
/// Content blocks `[…]` and string literals are carved out of those ranges
/// again, because what is written in them is printed prose even when the call
/// around it is code. Command heads inside a content block stay markup.
struct Quiet {
    ranges: Vec<(usize, usize)>,
}

impl Quiet {
    fn of(body: &str) -> Self {
        let facts = ksav_lex::scan_bytes(body, false);
        let len = body.len();
        let clamp = |a: usize, b: usize| (a.min(len), b.min(len));
        let mut blocked: Vec<(usize, usize)> = Vec::new();
        for frame in &facts.frames {
            if frame.ctx == ksav_lex::Context::Code {
                let (a, b) = clamp(frame.open, frame.close);
                if b > a {
                    blocked.push((a, b));
                }
            }
        }
        for range in facts.comments.iter().chain(facts.raws.iter()) {
            let (a, b) = clamp(range.from, range.to);
            if b > a {
                blocked.push((a, b));
            }
        }
        let mut allowed: Vec<(usize, usize)> = Vec::new();
        for range in facts.content_groups.iter().chain(facts.strings.iter()) {
            let (a, b) = clamp(range.from, range.to);
            if b > a {
                allowed.push((a, b));
            }
        }
        let mut ranges = subtract(merge(blocked), merge(allowed));
        for head in &facts.heads {
            let (a, b) = clamp(head.name_from, head.name_to);
            if b > a {
                ranges.push((a, b));
            }
        }
        Self {
            ranges: merge(ranges),
        }
    }

    fn at(&self, pos: usize) -> bool {
        let i = self.ranges.partition_point(|r| r.1 <= pos);
        self.ranges.get(i).is_some_and(|r| r.0 <= pos && pos < r.1)
    }

    fn touches(&self, from: usize, to: usize) -> bool {
        let i = self.ranges.partition_point(|r| r.1 <= from);
        self.ranges.get(i).is_some_and(|r| r.0 < to && from < r.1)
    }
}

fn merge(mut ranges: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    ranges.retain(|&(a, b)| b > a);
    ranges.sort_unstable();
    let mut out: Vec<(usize, usize)> = Vec::with_capacity(ranges.len());
    for (a, b) in ranges {
        if let Some(last) = out.last_mut() {
            if a <= last.1 {
                last.1 = last.1.max(b);
                continue;
            }
        }
        out.push((a, b));
    }
    out
}

fn subtract(base: Vec<(usize, usize)>, cut: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut c = 0;
    for (mut a, b) in base {
        while c < cut.len() && cut[c].1 <= a {
            c += 1;
        }
        let mut j = c;
        while a < b {
            match cut.get(j) {
                Some(&(lo, hi)) if lo < b => {
                    if lo > a {
                        out.push((a, lo.min(b)));
                    }
                    a = a.max(hi);
                    j += 1;
                }
                _ => {
                    out.push((a, b));
                    break;
                }
            }
        }
    }
    out
}

/// Replace the sacred names a printed page changes, word by word.
///
/// A word is a run of letters and the marks hanging on them, so a name inside a
/// larger word is never half-matched, and every mark stays on the letter it was
/// on: pointed `אֱלֹהִים` becomes `אֱלֹקִים`, unpointed `אלהים` becomes `אלקים`.
fn replace_names(body: &str, rules: &Shemos, quiet: &Quiet) -> String {
    let chars: Vec<char> = body.chars().collect();
    let offsets: Vec<usize> = body.char_indices().map(|(at, _)| at).collect();
    let mut out = String::with_capacity(body.len());
    let mut prev: Option<&'static str> = None;
    let mut i = 0;
    while i < chars.len() {
        if !is_letter(chars[i]) {
            let c = chars[i];
            out.push(c);
            // A phrase's two words are separated by whitespace. Punctuation,
            // markup or a Latin letter in between ends the phrase.
            if !c.is_whitespace() {
                prev = None;
            }
            i += 1;
            continue;
        }
        let mut end = i;
        while end < chars.len() && (is_letter(chars[end]) || is_mark(chars[end])) {
            end += 1;
        }
        if quiet.at(offsets[i]) {
            out.extend(&chars[i..end]);
            prev = None;
            i = end;
            continue;
        }
        let at: Vec<usize> = (i..end).filter(|&k| is_letter(chars[k])).collect();
        let max_prefix = at.iter().take_while(|&&k| is_prefix(chars[k])).count();
        match hit_for_word(&chars, &at, max_prefix, rules, prev) {
            Some(Hit::Whole { split, to }) => {
                out.extend(&chars[i..at[split]]);
                out.push_str(&to);
            }
            Some(Hit::Letter { he, to }) => {
                out.extend(&chars[i..he]);
                out.push_str(&to);
                out.extend(&chars[he + 1..end]);
            }
            None => out.extend(&chars[i..end]),
        }
        prev = divine_stem_of(&chars, &at, max_prefix);
        i = end;
    }
    out
}

/// The writer's own "this becomes that" table: one left-to-right pass over the
/// already-cleaned text, first matching pair wins, and what a replacement
/// writes is never scanned again (so `א → ב` and `ב → ג` turn `א` into `ב`, not
/// `ג`). An empty `from` would match everywhere and is skipped.
fn apply_replacements(body: &str, table: &[Replacement], quiet: &Quiet) -> String {
    let active: Vec<(&str, &str)> = table
        .iter()
        .filter(|r| !r.from.is_empty())
        .map(|r| (r.from.as_str(), r.to.as_str()))
        .collect();
    if active.is_empty() {
        return body.to_string();
    }
    let mut out = String::with_capacity(body.len());
    let mut i = 0;
    'scan: while i < body.len() {
        if !quiet.at(i) {
            for &(from, to) in &active {
                if body[i..].starts_with(from) && !quiet.touches(i, i + from.len()) {
                    out.push_str(to);
                    i += from.len();
                    continue 'scan;
                }
            }
        }
        let c = body[i..].chars().next().expect("a char boundary");
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// The document as it should be printed, with the export's choices applied.
///
/// Returns the input unchanged when no choice is on, so a preview and a document
/// nobody asked to clean pay no allocation. The source is borrowed and never
/// modified. The caller applies this once per printed output; the built-in
/// rules are idempotent, the writer's replace table is applied once because a
/// pair like `א → אא` would otherwise grow on a second pass.
#[must_use]
pub fn clean(body: &str, cfg: &DocConfig) -> String {
    if !cfg.strip_nikud && !cfg.strip_taamim && cfg.shemos.is_off() {
        return body.to_string();
    }
    // The name rules read the pointing before anything strips it: a pointed
    // `אֲדֹנִי` ("my lord") is a different word from the name, and after
    // `strip_nikud` the two have the same letters. The rule decides on the
    // pointed word, then the marks it kept are stripped from the printed page.
    // Only a word rewrite needs to know where markup is; stripping marks on
    // its own does not, and a siddur exporting unpointed pages pays neither
    // for a lex nor for the ranges.
    let quiet = (!cfg.shemos.is_off()).then(|| Quiet::of(body));
    let named = if cfg.shemos.is_off() {
        body.to_string()
    } else {
        replace_names(body, &cfg.shemos, quiet.as_ref().expect("a rule is on"))
    };
    let stripped: String = if cfg.strip_nikud || cfg.strip_taamim {
        named
            .chars()
            .filter(|c| !((cfg.strip_taamim && is_taamim(*c)) || (cfg.strip_nikud && is_nikud(*c))))
            .collect()
    } else {
        named
    };
    if cfg.shemos.replace.is_empty() {
        stripped
    } else {
        // Stripping marks moves byte offsets, so the cleaned text gets its own
        // map when either strip ran; otherwise the map is the same document.
        let after = (cfg.strip_nikud || cfg.strip_taamim).then(|| Quiet::of(&stripped));
        apply_replacements(
            &stripped,
            &cfg.shemos.replace,
            after
                .as_ref()
                .or(quiet.as_ref())
                .expect("a pair is present"),
        )
    }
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

    fn with(set: Shemos) -> DocConfig {
        DocConfig {
            shemos: set,
            ..Default::default()
        }
    }

    fn only(set: impl FnOnce(&mut Shemos)) -> DocConfig {
        let mut rules = Shemos::default();
        set(&mut rules);
        with(rules)
    }

    fn all_on() -> Shemos {
        Shemos {
            havayah: NameRule::on(HAVAYAH),
            adnus: NameRule::on(ADNUS),
            elokim: NameRule::on(ELOKIM),
            shakai: NameRule::on(SHAKAI),
            tzevakos: NameRule::on(TZEVAKOS),
            replace: Vec::new(),
        }
    }

    /// The pointed opening of Bereshis, with both kinds of mark in one word.
    const POINTED: &str = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים";

    /// `אֲדֹנָי` — the divine name, with a qamatz under the nun.
    const ADNUS_DIVINE: &str = "א\u{05B2}ד\u{05B9}נ\u{05B8}י";
    /// `אֲדֹנִי` — "my lord", with a hiriq under the nun.
    const ADNUS_SECULAR: &str = "א\u{05B2}ד\u{05B9}נ\u{05B4}י";
    /// `שַׁדַּי` — the name.
    const SHAKAI_DIVINE: &str = "ש\u{05B7}ד\u{05BC}\u{05B7}י";
    /// `שֵׁדִי` — "my demon".
    const SHAKAI_SECULAR: &str = "ש\u{05B5}ד\u{05B4}י";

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
        assert!(Shemos::default().is_off());
        let named = "יְהוָה אֱלֹהִים אֲדֹנָי שַׁדַּי צְבָאוֹת";
        assert_eq!(clean(named, &DocConfig::default()), named);
    }

    #[test]
    fn havayah_prints_its_replacement_pointed_or_not_with_prefixes() {
        let h = only(|s| s.havayah = NameRule::on(HAVAYAH));
        assert_eq!(clean("יהוה", &h), "ה׳");
        assert_eq!(clean("יְהוָה", &h), "ה׳");
        assert_eq!(clean("וַיהוָה", &h), "וַה׳");
        assert_eq!(clean("בַּיהוָה", &h), "בַּה׳");
        assert_eq!(clean("אֶת־יְהוָה׃", &h), "אֶת־ה׳׃", "separators stay");
        for (src, want) in [
            ("ויהוה", "וה׳"),
            ("ליהוה", "לה׳"),
            ("ביהוה", "בה׳"),
            ("מיהוה", "מה׳"),
            ("שיהוה", "שה׳"),
            ("כיהוה", "כה׳"),
            ("היהוה", "הה׳"),
        ] {
            assert_eq!(clean(src, &h), want, "{src}");
        }
    }

    #[test]
    fn havayah_replacement_is_changeable() {
        let h = only(|s| s.havayah = NameRule::on("י״י"));
        assert_eq!(clean("יְהוָה", &h), "י״י");
        assert_eq!(clean("וַיהוָה", &h), "וַי״י");
    }

    #[test]
    fn adnus_prints_its_replacement_and_leaves_my_lord_alone() {
        let a = only(|s| s.adnus = NameRule::on(ADNUS));
        assert_eq!(clean("אדני", &a), "אד׳");
        assert_eq!(clean(ADNUS_DIVINE, &a), "אד׳");
        assert_eq!(clean("ואדני", &a), "ואד׳");
        assert_eq!(
            clean(ADNUS_SECULAR, &a),
            ADNUS_SECULAR,
            "my lord is not the name"
        );
        for word in ["אדון", "אדנות", "אדונים", "אד"] {
            assert_eq!(clean(word, &a), word, "{word} was changed");
        }
        let custom = only(|s| s.adnus = NameRule::on("אדנ׳"));
        assert_eq!(clean("אדני", &custom), "אדנ׳");
    }

    #[test]
    fn the_elokim_family_is_printed_with_a_kuf_keeping_every_mark() {
        let e = only(|s| s.elokim = NameRule::on(ELOKIM));
        assert_eq!(clean("אלהים", &e), "אלקים");
        assert_eq!(clean("אֱלֹהִים", &e), "אֱלֹקִים");
        assert_eq!(clean("אֱלֹהֵי", &e), "אֱלֹקֵי");
        assert_eq!(clean("אֱלֹהֵינוּ", &e), "אֱלֹקֵינוּ");
        assert_eq!(clean("אֱלוֹהַּ", &e), "אֱלוֹקַּ");
        // Prefixes are kept; the name inside the word is what changes.
        assert_eq!(clean("הָאֱלֹהִים", &e), "הָאֱלֹקִים");
        assert_eq!(clean("לֵאלֹהִים", &e), "לֵאלֹקִים");
        assert_eq!(clean("וֵאלֹהֵיכֶם", &e), "וֵאלֹקֵיכֶם");
        // Every form on the list is a form the rule claims, and a form not on
        // it is not.
        for (form, _) in ELOKIM_FORMS {
            let out = clean(form, &e);
            assert_ne!(out, *form, "{form} was not changed");
            assert!(out.contains('ק'), "{form} -> {out}");
        }
    }

    #[test]
    fn elokim_replacement_is_changeable_and_names_only_the_he() {
        let e = only(|s| s.elokim = NameRule::on("כ"));
        assert_eq!(clean("אלהים", &e), "אלכים");
        assert_eq!(clean("אֱלֹהִים", &e), "אֱלֹכִים");
        // A direct builder that leaves the replacement empty gets the default.
        let mut empty = all_on();
        empty.elokim.replacement.clear();
        assert_eq!(clean("אלהים", &with(empty)), "אלקים");
    }

    #[test]
    fn shakai_prints_its_replacement_and_leaves_demons_alone() {
        let s = only(|s| s.shakai = NameRule::on(SHAKAI));
        assert_eq!(clean("שדי", &s), "ש׳");
        assert_eq!(clean(SHAKAI_DIVINE, &s), "ש׳");
        assert_eq!(clean("אל שדי", &s), "אל ש׳");
        for (src, want) in [
            ("ושדי", "וש׳"),
            ("לשדי", "לש׳"),
            ("בשדי", "בש׳"),
            ("משדי", "מש׳"),
            ("ששדי", "שש׳"),
            ("כשדי", "כש׳"),
            ("השדי", "הש׳"),
        ] {
            assert_eq!(clean(src, &s), want, "{src}");
        }
        assert_eq!(
            clean(SHAKAI_SECULAR, &s),
            SHAKAI_SECULAR,
            "my demon is not the name"
        );
        for word in ["שדים", "כשדים", "שד", "שיד"] {
            assert_eq!(clean(word, &s), word, "{word} was changed");
        }
        let custom = only(|s| s.shakai = NameRule::on("שד׳"));
        assert_eq!(clean("שדי", &custom), "שד׳");
    }

    #[test]
    fn tzevakos_replaces_only_after_a_divine_name() {
        let t = only(|s| s.tzevakos = NameRule::on(TZEVAKOS));
        assert_eq!(clean("יהוה צבאות", &t), "יהוה צב׳");
        assert_eq!(clean("יְהוָה צְבָאוֹת", &t), "יְהוָה צב׳");
        assert_eq!(clean("אלהים צבאות", &t), "אלהים צב׳");
        assert_eq!(clean("אדני צבאות", &t), "אדני צב׳");
        assert_eq!(clean("שדי צבאות", &t), "שדי צב׳");
        assert_eq!(clean("יהוה ובצבאות", &t), "יהוה ובצב׳");
        // Alone it is "armies", and no built-in rule touches it.
        for phrase in [
            "צבאות",
            "צבאות פרעה",
            "צבאות האויב",
            "ויצאו הצבאות",
            "צבאות ישראל",
        ] {
            assert_eq!(clean(phrase, &t), phrase, "{phrase} was changed");
        }
        let custom = only(|s| s.tzevakos = NameRule::on("צבק"));
        assert_eq!(clean("יהוה צבאות", &custom), "יהוה צבק");
    }

    #[test]
    fn every_built_in_rule_keeps_an_attached_prefix() {
        let e = only(|s| s.elokim = NameRule::on(ELOKIM));
        for (src, want) in [
            ("ואלהים", "ואלקים"),
            ("לאלהים", "לאלקים"),
            ("באלהים", "באלקים"),
            ("מאלהים", "מאלקים"),
            ("שאלהים", "שאלקים"),
            ("כאלהים", "כאלקים"),
            ("האלהים", "האלקים"),
        ] {
            assert_eq!(clean(src, &e), want, "{src}");
        }
        let a = only(|s| s.adnus = NameRule::on(ADNUS));
        for (src, want) in [
            ("ואדני", "ואד׳"),
            ("לאדני", "לאד׳"),
            ("באדני", "באד׳"),
            ("מאדני", "מאד׳"),
            ("שאדני", "שאד׳"),
            ("כאדני", "כאד׳"),
            ("האדני", "האד׳"),
        ] {
            assert_eq!(clean(src, &a), want, "{src}");
        }
    }

    #[test]
    fn all_rules_together_handle_a_whole_phrase() {
        let cfg = with(all_on());
        assert_eq!(clean("יְהוָה אֱלֹהִים צְבָאוֹת", &cfg), "ה׳ אֱלֹקִים צב׳");
        assert_eq!(clean("יְהוָה אֱלֹהִים אֲדֹנָי שַׁדַּי", &cfg), "ה׳ אֱלֹקִים אד׳ ש׳");
    }

    #[test]
    fn ambiguous_words_are_never_changed_by_a_built_in_rule() {
        let all = with(all_on());
        for word in [
            "אל",
            "אלה",
            "אלי",
            "אהיה",
            "יה",
            "אדון",
            "אדנות",
            "אליהו",
            "הללויה",
            "כשדים",
            "שדים",
            "צבאות",
            "צבאות פרעה",
            "כאלה",
            "באלוהימה",
        ] {
            assert_eq!(clean(word, &all), word, "{word} was changed");
        }
        // `אֱלֹהִים` inside a longer word is not one of the forms.
        assert_eq!(clean("באלוהימה", &all), "באלוהימה");
    }

    #[test]
    fn elokim_other_gods_is_a_judgement_call_reported_not_guessed() {
        // `אלהים אחרים` ("other gods") has the same letters as the name. The
        // built-in rule is about the form, so it changes it; whether it should
        // is for the owner, and is reported rather than guessed either way.
        let e = only(|s| s.elokim = NameRule::on(ELOKIM));
        assert_eq!(clean("אלהים אחרים", &e), "אלקים אחרים");
        assert_eq!(clean("אֱלֹהִים אֲחֵרִים", &e), "אֱלֹקִים אֲחֵרִים");
    }

    #[test]
    fn the_change_is_idempotent_for_the_built_in_rules() {
        let cfg = with(all_on());
        let once = clean("יְהוָה אֱלֹהִים", &cfg);
        assert_eq!(once, "ה׳ אֱלֹקִים");
        assert_eq!(clean(&once, &cfg), once);
    }

    #[test]
    fn stripping_and_replacement_are_one_export() {
        let out = clean(
            POINTED,
            &DocConfig {
                strip_nikud: true,
                strip_taamim: true,
                shemos: all_on(),
                ..Default::default()
            },
        );
        assert_eq!(out, "בראשית ברא אלקים");
    }

    #[test]
    fn a_pointed_secular_reading_does_not_make_the_next_word_a_divine_phrase() {
        let t = only(|s| s.tzevakos = NameRule::on(TZEVAKOS));
        let secular = format!("{ADNUS_SECULAR} צבאות");
        assert_eq!(clean(&secular, &t), secular);
        let secular_sh = format!("{SHAKAI_SECULAR} צבאות");
        assert_eq!(clean(&secular_sh, &t), secular_sh);
        assert_eq!(clean("אדני צבאות", &t), "אדני צב׳");
    }

    #[test]
    fn every_pointed_secular_reading_of_the_names_is_left_alone() {
        // The whole family, not one example: `אֲדֹנֵי` / `שֵׁדֵי` carry a tsere
        // under the last stem letter where the name has its qamatz or patah.
        let a = only(|s| s.adnus = NameRule::on(ADNUS));
        let adnus_plural = "א\u{05B2}ד\u{05B9}נ\u{05B5}י";
        assert_eq!(clean(adnus_plural, &a), adnus_plural);
        assert_eq!(clean(ADNUS_SECULAR, &a), ADNUS_SECULAR);
        let s = only(|s| s.shakai = NameRule::on(SHAKAI));
        let shakai_plural = "ש\u{05B5}ד\u{05B5}י";
        assert_eq!(clean(shakai_plural, &s), shakai_plural);
        assert_eq!(clean(SHAKAI_SECULAR, &s), SHAKAI_SECULAR);
    }

    #[test]
    fn stripping_marks_does_not_turn_a_pointed_ordinary_word_into_a_name() {
        // The pointed words are what tell `my lord` and `my demon` from the
        // names. Stripping first would erase that evidence and print a name in
        // place of an ordinary word, so the rules read the pointing first.
        let a = DocConfig {
            strip_nikud: true,
            ..with(Shemos {
                adnus: NameRule::on(ADNUS),
                ..Default::default()
            })
        };
        assert_eq!(clean(ADNUS_SECULAR, &a), "אדני");
        let s = DocConfig {
            strip_nikud: true,
            ..with(Shemos {
                shakai: NameRule::on(SHAKAI),
                ..Default::default()
            })
        };
        assert_eq!(clean(SHAKAI_SECULAR, &s), "שדי");
        // The name still becomes its printed form, marks and all.
        assert_eq!(clean(ADNUS_DIVINE, &a), "אד׳");
        assert_eq!(clean(SHAKAI_DIVINE, &s), "ש׳");
    }

    #[test]
    fn the_writers_replace_table_runs_after_the_rules_and_never_rescans() {
        let literal = with(Shemos {
            replace: vec![Replacement {
                from: "משה".into(),
                to: "משֶׁה".into(),
            }],
            ..Default::default()
        });
        assert_eq!(clean("משה", &literal), "משֶׁה");
        // The table is after the rules: a pair naming the source name does not
        // pre-empt a rule, and a pair naming the printed form does.
        let after = with(Shemos {
            havayah: NameRule::on(HAVAYAH),
            replace: vec![
                Replacement {
                    from: "יהוה".into(),
                    to: "X".into(),
                },
                Replacement {
                    from: "ה׳".into(),
                    to: "Y".into(),
                },
            ],
            ..Default::default()
        });
        assert_eq!(clean("יהוה", &after), "Y");
        // First matching pair wins, in one left-to-right pass.
        let first = with(Shemos {
            replace: vec![
                Replacement {
                    from: "אב".into(),
                    to: "X".into(),
                },
                Replacement {
                    from: "אברהם".into(),
                    to: "Y".into(),
                },
            ],
            ..Default::default()
        });
        assert_eq!(clean("אברהם", &first), "Xרהם");
        let longer = with(Shemos {
            replace: vec![
                Replacement {
                    from: "אברהם".into(),
                    to: "Y".into(),
                },
                Replacement {
                    from: "אב".into(),
                    to: "X".into(),
                },
            ],
            ..Default::default()
        });
        assert_eq!(clean("אברהם", &longer), "Y");
        // What a pair writes is not scanned again.
        let no_cascade = with(Shemos {
            replace: vec![
                Replacement {
                    from: "א".into(),
                    to: "ב".into(),
                },
                Replacement {
                    from: "ב".into(),
                    to: "ג".into(),
                },
            ],
            ..Default::default()
        });
        assert_eq!(clean("א", &no_cascade), "ב");
        assert_eq!(clean("אב", &no_cascade), "בג");
    }

    #[test]
    fn the_replace_table_can_delete_and_an_empty_from_is_ignored() {
        let delete = with(Shemos {
            replace: vec![Replacement {
                from: "טקסט".into(),
                to: String::new(),
            }],
            ..Default::default()
        });
        assert_eq!(clean("טקסט", &delete), "");
        let empty_from = with(Shemos {
            replace: vec![Replacement {
                from: String::new(),
                to: "X".into(),
            }],
            ..Default::default()
        });
        assert_eq!(clean("אב", &empty_from), "אב");
    }

    #[test]
    fn the_replace_table_works_without_any_other_choice() {
        // The pair is literal, so `from` is the word as it stands in `POINTED`
        // — with the tipeha under the yod. Written without it the pair matched
        // nothing, and the text came back pointed: the fixture named a word the
        // corpus string does not contain.
        let cfg = with(Shemos {
            replace: vec![Replacement {
                from: "בְּרֵאשִׁ֖ית".into(),
                to: "בראשית".into(),
            }],
            ..Default::default()
        });
        assert_eq!(clean(POINTED, &cfg), "בראשית בָּרָ֣א אֱלֹהִ֑ים");
    }

    #[test]
    fn the_shorthand_is_read_in_any_case_and_an_unknown_one_is_refused() {
        assert_eq!(Shemos::read_shorthand(""), Some(Shemos::default()));
        let he = Shemos::read_shorthand("he").expect("he");
        assert_eq!(he.havayah, NameRule::on(HAVAYAH));
        assert_eq!(he.elokim, NameRule::on(ELOKIM));
        assert!(!he.adnus.on && !he.shakai.on && !he.tzevakos.on);
        let yod = Shemos::read_shorthand(" YOD ").expect("yod");
        assert_eq!(yod.havayah, NameRule::on("י״י"));
        assert_eq!(yod.elokim, NameRule::on(ELOKIM));
        assert_eq!(Shemos::read_shorthand("yud"), None);
    }

    #[test]
    fn the_source_is_never_touched() {
        // `clean` takes `&str` and returns a new string; the caller's source is
        // the editor's and the preview's, and is not this function's to change.
        let source = POINTED.to_string();
        let _ = clean(&source, &with(all_on()));
        assert_eq!(source, POINTED);
    }

    #[test]
    fn the_replace_table_leaves_command_names_and_code_alone() {
        let cfg = with(Shemos {
            replace: vec![Replacement {
                from: "תיבה".into(),
                to: "קופסא".into(),
            }],
            ..Default::default()
        });
        // The word in prose changes; the command that shares its name does not.
        assert_eq!(clean("#תיבה[שלום] תיבה", &cfg), "#תיבה[שלום] קופסא");
        // A named argument is code, not prose.
        let named = with(Shemos {
            replace: vec![Replacement {
                from: "רוחב".into(),
                to: "גובה".into(),
            }],
            ..Default::default()
        });
        assert_eq!(
            clean("#תיבה(רוחב: 2cm)[רוחב]", &named),
            "#תיבה(רוחב: 2cm)[גובה]"
        );
        // A content block nested inside an argument list is prose again.
        assert_eq!(
            clean("#תיבה(רוחב: [תיבה])[תיבה]", &cfg),
            "#תיבה(רוחב: [קופסא])[קופסא]"
        );
        // A command the document defines keeps the name its calls use.
        assert_eq!(
            clean("#let תיבה(x) = [#x]\n\n#תיבה[שלום] תיבה", &cfg),
            "#let תיבה(x) = [#x]\n\n#תיבה[שלום] קופסא"
        );
    }

    #[test]
    fn a_sacred_name_rule_leaves_command_names_and_code_alone() {
        let cfg = with(Shemos {
            havayah: NameRule::on(HAVAYAH),
            ..Default::default()
        });
        assert_eq!(
            clean("#let יהוה = [X]\n\n#יהוה יהוה", &cfg),
            "#let יהוה = [X]\n\n#יהוה ה׳"
        );
        // Inside a content argument it is prose and still changes.
        assert_eq!(clean("#הדגשה[יהוה]", &cfg), "#הדגשה[ה׳]");
    }
}
