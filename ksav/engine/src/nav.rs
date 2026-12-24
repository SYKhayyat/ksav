//! Smart navigation: type what you mean, get the place it names (#66).
//!
//! One parser for every sefer on the shelf. It reads a free-form reference in
//! Hebrew or in a transliteration anyone might type — `ברכות ב א`,
//! `berachos 2a`, `brachos 2a`, `mishnayos peah 1:2`,
//! `rambam hilchos teshuva 3:4`, `shulchan aruch orech chaim 1:1`,
//! `yeshayahu 40:1` — and answers with the sefer's canonical Hebrew name and
//! the address in that sefer's own scheme.
//!
//! The names come from [`crate::sefarim`], the same catalogue the source index
//! uses, so a citation typed here and a citation printed there agree. The
//! transliteration match is a consonant skeleton rather than an alias list:
//! Ashkenazi and Sephardi spellings differ mostly in vowels and in which
//! letter carries the same consonant (`berachos`/`brachos`/`ברכות` all fold to
//! the same skeleton), and a list of spellings only contains the ones somebody
//! remembered to add.

use crate::sefarim::{self, Kind};

/// A daf and its amud: `2a`, `2b`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Daf(pub u32, pub char);

/// A place a smart-navigation query names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Nav {
    /// A Bavli daf in a named masechet.
    Daf(&'static str, Daf),
    /// A daf with no masechet named: the writer still has to say which.
    AmbiguousDaf(Daf),
    /// Mishnah: masechet, perek, mishnah.
    PerekMishnah(&'static str, u32, u32),
    /// Rambam: sefer, halachot section, perek, halacha.
    Halacha(&'static str, &'static str, u32, u32),
    /// Shulchan Aruch: section, siman, se'if.
    Siman(&'static str, u32, u32),
    /// Tanach: sefer, perek, passuk.
    PerekPassuk(&'static str, u32, u32),
    /// A whole masechet or sefer, with no address inside it.
    Masechet(&'static str),
    /// Text the parser could not read as a place.
    Unknown(String),
}

/// A parsed query, including the two list forms the writer can type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavQuery {
    One(Nav),
    /// `berachos 2a, shabbos 3b` — each becomes its own block.
    Blocks(Vec<Nav>),
    /// `(berachos 2a, shabbos 3b)` — one combined source-sheet block.
    Combined(Vec<Nav>),
}

/// The canonical name a Rambam citation prints.
pub const RAMBAM: &str = "רמב\"ם";

/// A named section of a larger work: the name a citation prints, the slug the
/// library files the section under, and the spellings people type.
type Named = (&'static str, &'static str, &'static [&'static str]);

/// Rambam's halachot sections, by the name the citation prints and the
/// spellings people type. The skeleton matcher handles most Ashkenazi and
/// Sephardi variation; these are the names whose abbreviation or history is
/// not recoverable from consonants alone.
#[rustfmt::skip]
const HALACHOT: &[Named] = &[
    ("הלכות יסודי התורה", "mishneh-torah/foundations-of-the-torah", &["yesodei hatorah", "יסודי התורה"]),
    ("הלכות דעות", "mishneh-torah/human-dispositions", &["deot", "deios", "דעות"]),
    ("הלכות תלמוד תורה", "mishneh-torah/torah-study", &["talmud torah", "תלמוד תורה"]),
    ("הלכות עבודת כוכבים", "mishneh-torah/foreign-worship-and-customs-of-the-nations", &["avodah zarah", "avodas kochavim", "עבודה זרה"]),
    ("הלכות תשובה", "mishneh-torah/repentance", &["teshuva", "teshuvah", "תשובה"]),
    ("הלכות קריאת שמע", "mishneh-torah/reading-the-shema", &["krias shema", "kriat shema", "shema", "קריאת שמע"]),
    ("הלכות תפילה", "mishneh-torah/prayer-and-the-priestly-blessing", &["tefillah", "tefila", "תפילה"]),
    ("הלכות תפילין ומזוזה וספר תורה", "mishneh-torah/tefillin/mezuzah-and-the-torah-scroll", &["tefillin", "tefilin", "מזוזה", "תפילין"]),
    ("הלכות ציצית", "mishneh-torah/fringes", &["tzitzis", "tzitzit", "ציצית"]),
    ("הלכות ברכות", "mishneh-torah/blessings", &["berachos", "brachos", "berachot", "ברכות"]),
    ("הלכות מילה", "mishneh-torah/circumcision", &["milah", "mila", "מילה"]),
    ("הלכות שבת", "mishneh-torah/sabbath", &["shabbos", "shabbat", "שבת"]),
    ("הלכות עירובין", "mishneh-torah/eruvin", &["eruvin", "eiruvin", "עירובין"]),
    ("הלכות פסחים", "", &["pesachim", "פסחים"]),
    ("הלכות יומא", "mishneh-torah/service-on-the-day-of-atonement", &["yoma", "יומא"]),
    ("הלכות סוכה", "mishneh-torah/shofar/sukkah-and-lulav", &["sukkah", "sukah", "סוכה"]),
    ("הלכות ביצה", "mishneh-torah/rest-on-a-holiday", &["beitzah", "beitsah", "ביצה"]),
    ("הלכות ראש השנה", "mishneh-torah/shofar/sukkah-and-lulav", &["rosh hashana", "rosh hashonah", "ראש השנה"]),
    ("הלכות תענית", "mishneh-torah/fasts", &["taanis", "taanit", "תענית"]),
    ("הלכות מגילה וחנוכה", "mishneh-torah/scroll-of-esther-and-hanukkah", &["megillah", "chanukah", "megillah vechanukah", "מגילה"]),
    ("הלכות מועד קטן", "mishneh-torah/rest-on-a-holiday", &["moed katan", "moed koton", "מועד קטן"]),
    ("הלכות חגיגה", "mishneh-torah/festival-offering", &["chagigah", "chagiga", "חגיגה"]),
    ("הלכות יבמות", "mishneh-torah/levirate-marriage-and-release", &["yevamos", "yevamot", "יבמות"]),
    ("הלכות נערות", "mishneh-torah/virgin-maiden", &["nearos", "נערות"]),
    ("הלכות אישות", "mishneh-torah/marriage", &["ishus", "אישות"]),
    ("הלכות גירושין", "mishneh-torah/divorce", &["gerushin", "גירושין"]),
    ("הלכות יבום וחליצה", "mishneh-torah/levirate-marriage-and-release", &["yibum", "chalitzah", "יבום"]),
    ("הלכות סוטה", "mishneh-torah/woman-suspected-of-infidelity", &["sotah", "sota", "סוטה"]),
    ("הלכות איסורי ביאה", "mishneh-torah/forbidden-intercourse", &["issurei biah", "איסורי ביאה"]),
    ("הלכות מאכלות אסורות", "mishneh-torah/forbidden-foods", &["maachalos asuros", "מאכלות אסורות"]),
    ("הלכות שחיטה", "mishneh-torah/ritual-slaughter", &["shechitah", "shechita", "שחיטה"]),
    ("הלכות סנהדרין", "mishneh-torah/the-sanhedrin-and-the-penalties-within-their-jurisdiction", &["sanhedrin", "סנהדרין"]),
    ("הלכות עדות", "mishneh-torah/testimony", &["edus", "eidus", "עדות"]),
    ("הלכות ממרים", "mishneh-torah/rebels", &["mamrim", "ממרים"]),
    ("הלכות אבל", "mishneh-torah/mourning", &["aveilus", "avelus", "אבל"]),
    ("הלכות מלכים", "mishneh-torah/kings-and-wars", &["melachim", "מלכים"]),
    ("הלכות עבדים", "mishneh-torah/slaves", &["avadim", "עבדים"]),
    ("הלכות כלים", "mishneh-torah/vessels", &["keilim", "כלים"]),
    ("הלכות בית הבחירה", "mishneh-torah/the-chosen-temple", &["beis habechirah", "בית הבחירה"]),
    ("הלכות כלי המקדש", "mishneh-torah/vessels-of-the-sanctuary-and-those-who-serve-therein", &["klei hamikdash", "כלי המקדש"]),
    ("הלכות מעשה הקרבנות", "mishneh-torah/sacrificial-procedure", &["maaseh hakorbanos", "מעשה הקרבנות"]),
    ("הלכות תמידין ומוספין", "mishneh-torah/daily-offerings-and-additional-offerings", &["tamidin umusafin", "תמידין ומוספין"]),
    ("הלכות קרבנות", "", &["korbanos", "קרבנות"]),
    ("הלכות טומאת מת", "mishneh-torah/defilement-by-a-corpse", &["tumas mes", "טומאת מת"]),
    ("הלכות פרה אדומה", "mishneh-torah/red-heifer", &["parah adumah", "פרה אדומה"]),
    ("הלכות מקוואות", "mishneh-torah/immersion-pools", &["mikvaos", "מקוואות"]),
    ("הלכות מטמאי משכב ומושב", "mishneh-torah/those-who-defile-bed-or-seat", &["מטמאי משכב"]),
    ("הלכות שאר אבות הטומאות", "mishneh-torah/other-sources-of-defilement", &["שאר אבות הטומאות"]),
    ("הלכות טומאת אוכלים", "mishneh-torah/defilement-of-foods", &["טומאת אוכלים"]),
];

/// The sections of Shulchan Aruch, with the names people actually type.
#[rustfmt::skip]
const SHULCHAN_SECTIONS: &[Named] = &[
    ("אורח חיים", "shulchan-arukh/orach-chayim", &["orech chaim", "orach chaim", "אורח חיים", "או\"ח"]),
    ("יורה דעה", "shulchan-arukh/yoreh-deah", &["yoreh deah", "yoreh dea", "יורה דעה", "יו\"ד"]),
    ("אבן העזר", "shulchan-arukh/even-haezer", &["even haezer", "even hoezer", "אבן העזר", "אה\"ע"]),
    ("חושן משפט", "shulchan-arukh/choshen-mishpat", &["chosen mishpat", "choshen mishpat", "חושן משפט", "חו\"מ"]),
];

/// Read one reference. A query with several places is [`parse_query`]; this
/// reads the one a writer typed, and `Nav::AmbiguousDaf` when only a daf was
/// given.
#[must_use]
pub fn parse(input: &str) -> Nav {
    let words = words_of(input);
    if words.is_empty() {
        return Nav::Unknown(input.trim().to_string());
    }
    parse_words(&words).unwrap_or_else(|| Nav::Unknown(input.trim().to_string()))
}

/// Read a query that may be a list or a parenthesised combined list.
#[must_use]
pub fn parse_query(input: &str) -> NavQuery {
    let text = input.trim();
    let (combined, inner) = if text.starts_with('(') && text.ends_with(')') && text.len() >= 2 {
        (true, &text[1..text.len() - 1])
    } else {
        (false, text)
    };
    let pieces = split_commas(inner);
    if pieces.len() <= 1 {
        return NavQuery::One(parse(inner));
    }
    let refs: Vec<Nav> = pieces.iter().map(|p| parse(p)).collect();
    if combined {
        NavQuery::Combined(refs)
    } else {
        NavQuery::Blocks(refs)
    }
}

/// Where a parsed place sits on the library's shelf: the work's slug and the
/// address inside it, in the form a ref is written.
///
/// The parser knows seforim by the names people say; the library files them by
/// slug. This is the one bridge between the two, and it is part of the same
/// module so a sefer added to the catalogue and a sefer added to the shelf
/// cannot drift apart without a test noticing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShelfPlace {
    /// The work's slug in the library's corpus — `bavli/berakhot`.
    pub work: &'static str,
    /// The address inside the work — `2a`, `1:2` — or empty for the whole work.
    pub address: String,
}

impl ShelfPlace {
    /// The ref the library knows this place by.
    ///
    /// `girsa:<work>/<address>`, and `girsa:<work>/` for a whole work — the
    /// trailing slash is how the ref grammar says *no address* (#66).
    #[must_use]
    pub fn reference(&self) -> String {
        if self.address.is_empty() {
            format!("girsa:{}/", self.work)
        } else {
            format!("girsa:{}/{}", self.work, self.address)
        }
    }
}

/// The shelf place a parsed reference names, or `None` when the library files
/// no work under a name Ksav can ask for.
///
/// `None` is not a parse failure: `2a` alone parsed and still needs the writer
/// to say which masechet, and a midrash that comes in several volumes has no
/// single work to quote.
#[must_use]
pub fn shelf(nav: &Nav) -> Option<ShelfPlace> {
    let place = |work: &'static str, address: String| {
        (!work.is_empty()).then_some(ShelfPlace { work, address })
    };
    match nav {
        Nav::Daf(name, daf) => {
            let sefer = sefarim::lookup(name)?;
            place(sefer.work, format!("{}{}", daf.0, daf.1))
        }
        Nav::PerekMishnah(name, perek, mishnah) => {
            let sefer = sefarim::lookup(name)?;
            place(sefer.mishnah, pair(*perek, *mishnah))
        }
        Nav::Halacha(_, halachot, perek, halacha) => {
            let (_, slug, _) = HALACHOT.iter().find(|(name, _, _)| *name == *halachot)?;
            place(slug, pair(*perek, *halacha))
        }
        Nav::Siman(section, siman, seif) => {
            let work = SHULCHAN_SECTIONS
                .iter()
                .find(|(name, _, _)| *name == *section)
                .map(|(_, slug, _)| *slug)
                .or_else(|| sefarim::lookup(section).map(|s| s.work))?;
            place(work, pair(*siman, *seif))
        }
        Nav::PerekPassuk(name, perek, passuk) => {
            let sefer = sefarim::lookup(name)?;
            place(sefer.work, pair(*perek, *passuk))
        }
        Nav::Masechet(name) => {
            let sefer = sefarim::lookup(name)?;
            // A masechet is the Bavli's; where there is no Bavli by that name
            // the Mishnah is the whole of what the shelf holds.
            let work = if sefer.work.is_empty() {
                sefer.mishnah
            } else {
                sefer.work
            };
            place(work, String::new())
        }
        Nav::AmbiguousDaf(_) | Nav::Unknown(_) => None,
    }
}

/// A parsed place as a writer would read it back, for a sentence that has to
/// name what it is talking about.
#[must_use]
pub fn written(nav: &Nav) -> String {
    let at = |one: u32, two: u32| {
        if one == 0 && two == 0 {
            String::new()
        } else {
            format!(" {one}:{two}")
        }
    };
    match nav {
        Nav::Daf(name, daf) => format!("{name} {}{}", daf.0, daf.1),
        Nav::AmbiguousDaf(daf) => format!("{}{}", daf.0, daf.1),
        Nav::PerekMishnah(name, one, two) => format!("{name}{}", at(*one, *two)),
        Nav::Halacha(_, halachot, one, two) => format!("{halachot}{}", at(*one, *two)),
        Nav::Siman(section, one, two) => format!("{section}{}", at(*one, *two)),
        Nav::PerekPassuk(name, one, two) => format!("{name}{}", at(*one, *two)),
        Nav::Masechet(name) => (*name).to_string(),
        Nav::Unknown(text) => text.clone(),
    }
}

fn pair(one: u32, two: u32) -> String {
    if one == 0 && two == 0 {
        String::new()
    } else {
        format!("{one}:{two}")
    }
}

fn parse_words(words: &[String]) -> Option<Nav> {
    if words.len() == 1 {
        if let Some(d) = parse_daf_word(&words[0]) {
            return Some(Nav::AmbiguousDaf(d));
        }
    }
    let lower: Vec<String> = words.iter().map(|w| fold_word(w)).collect();
    let first = lower.first()?.as_str();

    if let Some(skip) = rambam_prefix(&lower) {
        let mut i = skip;
        if i < words.len() && is_hilchos(&lower[i]) {
            i += 1;
        }
        let rest = &words[i..];
        let (n, halacha, _) = lookup_in(HALACHOT, rest)?;
        let rest = &rest[n..];
        if rest.is_empty() {
            return Some(Nav::Halacha(RAMBAM, halacha, 0, 0));
        }
        let (perek, halacha_no) = colon_pair(rest).or_else(|| pair_without_colon(rest))?;
        return Some(Nav::Halacha(RAMBAM, halacha, perek, halacha_no));
    }

    if is_mishnah_prefix(first) {
        let rest = &words[1..];
        let (n, sefer) = lookup_sefer_words(rest)?;
        let rest = &rest[n..];
        if rest.is_empty() {
            return Some(Nav::PerekMishnah(sefer.canonical, 0, 0));
        }
        let (perek, mishnah) = colon_pair(rest).or_else(|| pair_without_colon(rest))?;
        return Some(Nav::PerekMishnah(sefer.canonical, perek, mishnah));
    }

    if let Some(skip) = shulchan_prefix(&lower) {
        let rest = &words[skip..];
        let (n, section, _) = lookup_in(SHULCHAN_SECTIONS, rest)?;
        let rest = &rest[n..];
        if rest.is_empty() {
            return Some(Nav::Siman(section, 0, 0));
        }
        let (siman, seif) = colon_pair(rest).or_else(|| pair_without_colon(rest))?;
        return Some(Nav::Siman(section, siman, seif));
    }

    if let Some(skip) = gemara_prefix(first) {
        let rest = &words[skip..];
        if rest.is_empty() {
            return None;
        }
        if rest.len() == 1 {
            if let Some(d) = parse_daf_word(&rest[0]) {
                return Some(Nav::AmbiguousDaf(d));
            }
        }
        // `בבלי ברכות ב.` is the same question as `ברכות ב.`; the prefix names
        // the corpus, not the place. It used to fall through to the generic
        // lookup with `בבלי` still in the words, and found no sefer at all.
        return parse_words(rest);
    }

    let (n, sefer) = lookup_sefer_words(words)?;
    let rest = &words[n..];
    if rest.is_empty() {
        return Some(Nav::Masechet(sefer.canonical));
    }
    let rest = if is_daf_word(&fold_word(&rest[0])) {
        &rest[1..]
    } else {
        rest
    };
    if rest.is_empty() {
        return None;
    }
    // A daf and an amud is the Bavli's scheme only. Every other kind of
    // sefer numbers its address in pairs under names of its own — a perek and
    // a passuk in Tanach, a siman and a se'if in the poskim, a perek and a
    // mishnah in the Mishnah — and `ישעיהו מ א` was being read as daf 40a and
    // asked for as `girsa:isaiah/40a`. The address is the sefer's, not the
    // parser's.
    if sefer.work.starts_with("bavli/") {
        if let Some(d) = parse_daf(rest) {
            return Some(Nav::Daf(sefer.canonical, d));
        }
    }
    let pair = colon_pair(rest).or_else(|| pair_without_colon(rest));
    if let Some((one, two)) = pair {
        return Some(match sefer.kind {
            Kind::Tanach => Nav::PerekPassuk(sefer.canonical, one, two),
            Kind::Poskim => Nav::Siman(sefer.canonical, one, two),
            Kind::Mishnah => Nav::PerekMishnah(sefer.canonical, one, two),
            _ => return None,
        });
    }
    None
}

fn words_of(input: &str) -> Vec<String> {
    input
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| matches!(c, ',' | '(' | ')' | '[' | ']')))
        .filter(|w| !w.is_empty() && !is_filler(w))
        .map(str::to_string)
        .collect()
}

/// A word a writer puts between a name and its address: `שו"ע או"ח **סימן**
/// א **סעיף** א`, `ברכות דף ב **עמוד** א`. It names the level rather than the
/// place, so the reader has to step past it; left in, it became the last word
/// of the sefer's name and the whole query was unreadable.
fn is_filler(word: &str) -> bool {
    matches!(
        word,
        "סימן"
            | "סעיף"
            | "עמוד"
            | "עמודים"
            | "פרק"
            | "הלכה"
            | "siman"
            | "seif"
            | "se'if"
            | "amud"
            | "amudim"
            | "perek"
            | "halacha"
    )
}

fn split_commas(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for (i, c) in input.char_indices() {
        if c == ',' {
            let piece = input[start..i].trim();
            if !piece.is_empty() {
                out.push(piece.to_string());
            }
            start = i + c.len_utf8();
        }
    }
    let last = input[start..].trim();
    if !last.is_empty() {
        out.push(last.to_string());
    }
    out
}

fn fold_word(word: &str) -> String {
    sefarim::fold(word).to_lowercase()
}

fn is_mishnah_prefix(first: &str) -> bool {
    let plain = first.replace([' ', '"', '\''], "");
    plain.starts_with("mishn")
        || plain.starts_with("משנה")
        || plain.starts_with("משניות")
        || plain.starts_with("מסכת")
        || plain == "masechet"
        || plain == "maseches"
}

fn gemara_prefix(first: &str) -> Option<usize> {
    match first {
        "gemara" | "גמרא" | "גמ׳" | "bavli" | "בבלי" | "talmud" | "תלמוד" => {
            Some(1)
        }
        _ => None,
    }
}

fn is_daf_word(first: &str) -> bool {
    matches!(first, "daf" | "page" | "עמוד" | "דף")
}

fn rambam_prefix(lower: &[String]) -> Option<usize> {
    let first = &lower[0];
    let folded = first.replace(['"', '\''], "");
    if matches!(
        folded.as_str(),
        "רמבם" | "רמבא" | "רמב" | "rambam" | "rambom"
    ) {
        return Some(1);
    }
    if matches!(folded.as_str(), "mishnehtorah" | "mishnetorah" | "משנהתורה") {
        return Some(1);
    }
    if matches!(folded.as_str(), "mishneh" | "mishne" | "משנה")
        && lower.len() > 1
        && matches!(lower[1].as_str(), "torah" | "toyre" | "תורה")
    {
        return Some(2);
    }
    None
}

fn is_hilchos(word: &str) -> bool {
    let plain = word.replace(['"', '\''], "");
    plain == "הלכות"
        || plain == "הלכה"
        || word.starts_with("hilch")
        || word.starts_with("halach")
        || skeleton(word) == skeleton("הלכות")
}

fn shulchan_prefix(lower: &[String]) -> Option<usize> {
    let first = lower[0].replace(['"', '\''], "");
    if matches!(
        first.as_str(),
        "shulchan" | "shulchon" | "שולחן" | "sulchan" | "sulchon"
    ) {
        if lower.len() > 1
            && matches!(
                lower[1].as_str(),
                "aruch" | "oruch" | "ערוך" | "arukh" | "orech"
            )
        {
            return Some(2);
        }
        return Some(1);
    }
    if matches!(
        first.as_str(),
        "shulchanaruch" | "shulchanoruch" | "שולחןערוך" | "sa" | "s.a"
    ) {
        return Some(1);
    }
    // The abbreviation everybody writes: `שו"ע או"ח א:א`. Without the quotes
    // it folds to `שוע`, which was not a prefix at all — so the whole string
    // went to the fuzzy sefer matcher, and came back as *Masechet Sukkah,
    // daf 1a*.
    if matches!(first.as_str(), "שוע" | "שועאח") {
        return Some(1);
    }
    None
}

fn lookup_in(
    table: &'static [Named],
    words: &[String],
) -> Option<(usize, &'static str, &'static str)> {
    for len in (1..=words.len().min(5)).rev() {
        let joined = words[..len].join(" ");
        if joined.chars().any(|c| c.is_ascii_digit() || c == ':') {
            continue;
        }
        let want = sefarim::fold(&joined).to_lowercase();
        // The skeleton ignores vowels and spaces, so two names of different
        // word counts can share one (`אוח` and `אוח א א` are both `X`). A
        // skeleton match is a spelling tolerance, not a licence to swallow the
        // address — so it is only allowed between names of the same length in
        // words.
        let words_in = joined.split_whitespace().count();
        let same_words = |a: &str| a.split_whitespace().count() == words_in;
        for (canonical, slug, aliases) in table {
            if sefarim::fold(canonical).to_lowercase() == want
                || aliases.iter().any(|a| {
                    sefarim::fold(a).to_lowercase() == want
                        || (same_words(a) && skeleton(a) == skeleton(&joined))
                })
            {
                return Some((len, canonical, slug));
            }
        }
        let sk = skeleton(&joined);
        if !sk.is_empty() {
            if let Some((canonical, slug, _)) = table
                .iter()
                .find(|(canonical, _, _)| same_words(canonical) && skeleton(canonical) == sk)
            {
                return Some((len, canonical, slug));
            }
        }
    }
    None
}

fn lookup_sefer_words(words: &[String]) -> Option<(usize, &'static sefarim::Sefer)> {
    for len in (1..=words.len().min(4)).rev() {
        let candidate = &words[..len];
        let joined = candidate.join(" ");
        // A name the catalogue knows exactly may contain a one-letter word
        // (`שמואל א`, `מלכים ב`), so the exact lookup is tried first. What the
        // old one-letter guard was for is the *fuzzy* pass below, where a
        // short word is a daf or an amud and not part of a sefer's name.
        if let Some(sefer) = sefarim::lookup(&joined) {
            return Some((len, sefer));
        }
        if joined.chars().any(|c| c.is_ascii_digit() || c == ':') {
            continue;
        }
        // A word that reads as an address is an address, never a misspelling
        // of the sefer's name. `ראש השנה ב.` was fuzzy-matched whole to
        // `ראש השנה` and came back as the masechet with its daf gone; and
        // `ברכות ב'` lost its address the same way.
        if len > 1
            && candidate.iter().any(|w| {
                w.chars().count() < 2
                    || is_daf_word(&fold_word(w))
                    || parse_daf_word(w).is_some()
                    || parse_number(w).is_some()
            })
        {
            continue;
        }
        if let Some(sefer) = fuzzy_sefer(&joined) {
            return Some((len, sefer));
        }
    }
    None
}

fn fuzzy_sefer(written: &str) -> Option<&'static sefarim::Sefer> {
    let want = skeleton(written);
    if want.is_empty() {
        return None;
    }
    let mut best: Option<(usize, &'static sefarim::Sefer)> = None;
    for sefer in sefarim::SEFARIM {
        let have = skeleton(sefer.canonical);
        let d = distance(&want, &have);
        let longest = have.chars().count().max(want.chars().count());
        let allowed = if longest <= 2 {
            0
        } else if longest <= 4 {
            1
        } else {
            2
        };
        if d <= allowed && best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, sefer));
            if d == 0 {
                break;
            }
        }
    }
    best.map(|(_, s)| s)
}

fn distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            cur[j + 1] = (prev[j] + cost).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// A consonant skeleton for a sefer name, Hebrew or Latin. Vowels and the
/// letters that only carry them fall out, and the consonants that Hebrew
/// spells two ways and English two other ways fold together, so that
/// `berachos`, `brachos` and `ברכות` are one name.
fn skeleton(text: &str) -> String {
    let lower: String = text.chars().flat_map(char::to_lowercase).collect();
    let mut out = String::new();
    let mut chars = lower.chars().peekable();
    while let Some(c) = chars.next() {
        if girsa_hebrew::is_mark(c) {
            continue;
        }
        let hebrew = match c {
            'א' | 'ו' | 'ע' => Some(""),
            'ה' => Some("H"),
            'י' => Some("Y"),
            'ב' => Some("B"),
            'ג' => Some("G"),
            'ד' => Some("D"),
            'ז' => Some("Z"),
            'ח' => Some("X"),
            'ט' | 'ת' => Some("S"),
            'כ' | 'ך' | 'ק' => Some("X"),
            'ל' => Some("L"),
            'מ' | 'ם' => Some("M"),
            'נ' | 'ן' => Some("N"),
            'ס' | 'ש' => Some("S"),
            'פ' | 'ף' => Some("P"),
            'צ' | 'ץ' => Some("C"),
            'ר' => Some("R"),
            _ => None,
        };
        if let Some(s) = hebrew {
            out.push_str(s);
            continue;
        }
        if !c.is_ascii_alphabetic() {
            continue;
        }
        let next = chars.peek().copied();
        let digraph = match (c, next) {
            ('c', Some('h')) | ('k', Some('h')) => Some(('X', true)),
            ('s', Some('h')) => Some(('S', true)),
            ('t', Some('s')) | ('t', Some('z')) => Some(('C', true)),
            ('t', Some('h')) => Some(('S', true)),
            ('p', Some('h')) => Some(('P', true)),
            ('c', Some('k')) | ('q', Some('u')) => Some(('X', true)),
            _ => None,
        };
        if let Some((folded, eat)) = digraph {
            if eat {
                chars.next();
            }
            out.push(folded);
            continue;
        }
        let folded = match c {
            'b' | 'v' | 'w' => Some('B'),
            'g' | 'j' => Some('G'),
            'd' => Some('D'),
            'z' => Some('Z'),
            'x' => Some('X'),
            't' | 's' => Some('S'),
            'l' => Some('L'),
            'm' => Some('M'),
            'n' => Some('N'),
            'p' | 'f' => Some('P'),
            'r' => Some('R'),
            'k' | 'q' | 'c' => Some('X'),
            'h' => Some('H'),
            'y' => Some('Y'),
            _ => None,
        };
        if let Some(c) = folded {
            out.push(c);
        }
    }
    out
}

fn parse_daf_word(word: &str) -> Option<Daf> {
    let word = word.trim_matches(|c: char| matches!(c, '.' | '\'' | '"' | '׳' | '״'));
    // `א:א` is an address of levels, not a daf whose number happens to end in
    // a colon: `parse_number` trims colons, so `בראשית א:א` read as daf 1a
    // and asked the library for `girsa:genesis/1a`. The colon is checked
    // before the last character is taken for an amud.
    if word.contains(':') {
        return None;
    }
    let mut chars: Vec<char> = word.chars().collect();
    if chars.len() < 2 {
        return None;
    }
    let last = chars.pop()?;
    let amud = match last {
        'a' | 'A' | 'א' => 'a',
        'b' | 'B' | 'ב' => 'b',
        _ => return None,
    };
    let number: String = chars.into_iter().collect();
    parse_number(&number).map(|n| Daf(n, amud))
}

fn parse_daf(rest: &[String]) -> Option<Daf> {
    if rest.is_empty() {
        return None;
    }
    if rest.len() == 1 {
        if let Some(d) = parse_daf_word(&rest[0]) {
            return Some(d);
        }
        return parse_number(&rest[0]).map(|n| Daf(n, 'a'));
    }
    let number = parse_number(&rest[0])?;
    let amud = parse_amud(&rest[1])?;
    Some(Daf(number, amud))
}

fn parse_amud(word: &str) -> Option<char> {
    let plain: String = word
        .chars()
        .filter(|c| !matches!(c, '\'' | '"' | '׳' | '״' | '.'))
        .collect();
    match plain.to_lowercase().as_str() {
        "a" | "א" | "עא" | "amuda" => Some('a'),
        "b" | "ב" | "עב" | "amudb" => Some('b'),
        _ => None,
    }
}

fn colon_pair(rest: &[String]) -> Option<(u32, u32)> {
    if rest.len() != 1 {
        return None;
    }
    let (a, b) = rest[0].split_once(':')?;
    Some((parse_number(a)?, parse_number(b)?))
}

/// Two numbers written apart: `ישעיהו מ א`, `בראשית א ב`.
///
/// Only for the sefarim who never use an amud — a perek and a passuk, a siman
/// and a se'if, a perek and a mishnah. A masechet's `ב א` is a daf and an
/// amud and is handled above, before this is reached.
fn pair_without_colon(rest: &[String]) -> Option<(u32, u32)> {
    if rest.len() != 2 {
        return None;
    }
    Some((parse_number(&rest[0])?, parse_number(&rest[1])?))
}

fn parse_number(word: &str) -> Option<u32> {
    let word = word.trim_matches(|c: char| matches!(c, '.' | ':' | '\'' | '"' | '׳' | '״'));
    if word.is_empty() {
        return None;
    }
    if word.chars().all(|c| c.is_ascii_digit()) {
        return word.parse().ok();
    }
    let mut sum = 0u32;
    let mut any = false;
    for c in word.chars() {
        let value = match c {
            'א' => 1,
            'ב' => 2,
            'ג' => 3,
            'ד' => 4,
            'ה' => 5,
            'ו' => 6,
            'ז' => 7,
            'ח' => 8,
            'ט' => 9,
            'י' => 10,
            'כ' | 'ך' => 20,
            'ל' => 30,
            'מ' | 'ם' => 40,
            'נ' | 'ן' => 50,
            'ס' => 60,
            'ע' => 70,
            'פ' | 'ף' => 80,
            'צ' | 'ץ' => 90,
            'ק' => 100,
            'ר' => 200,
            'ש' => 300,
            'ת' => 400,
            '\'' | '"' | '׳' | '״' => continue,
            _ => return None,
        };
        sum += value;
        any = true;
    }
    any.then_some(sum)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_daf_reads_in_every_spelling() {
        assert_eq!(parse("2a"), Nav::AmbiguousDaf(Daf(2, 'a')));
        assert_eq!(parse("ברכות ב א"), Nav::Daf("ברכות", Daf(2, 'a')));
        assert_eq!(parse("berachos 2a"), Nav::Daf("ברכות", Daf(2, 'a')));
        assert_eq!(parse("brachos 2a"), Nav::Daf("ברכות", Daf(2, 'a')));
    }

    #[test]
    fn skeletons_fold_the_spellings() {
        assert_eq!(skeleton("berachos"), skeleton("ברכות"));
        assert_eq!(skeleton("brachos"), skeleton("ברכות"));
        assert_eq!(skeleton("rambam"), skeleton("רמב\"ם"));
    }
}
