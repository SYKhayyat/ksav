//! The catalogue of sefarim a Torah document cites, and the order they go in.
//!
//! This exists for one feature and it is worth stating what that feature is,
//! because the shape of everything here follows from it: **every sefer has a
//! מפתח מקורות at the back, everybody builds it by hand, and everybody's is
//! wrong.** Building it automatically needs three things a plain string cannot
//! give you — that ב״ב and בבא בתרא are the same masechta, that בבא בתרא comes
//! after בבא מציעא and not after אבות, and that ג. comes before ג: which comes
//! before ד. Alphabetical order is the *wrong* order for a source index; a
//! reader looks for a masechta where it sits in Shas.
//!
//! So the catalogue carries a canonical name, a sort rank, and the abbreviations
//! people actually write. It lives in Rust rather than in the Typst prelude for
//! two reasons: the prelude cannot be queried by the editor, and the editor wants
//! the same table for autocomplete. `typst_table()` generates the prelude's copy,
//! so there is exactly one list and it is this one.

/// Where a sefer sits in the traditional order.
///
/// The numbers are spaced so a sefer can be inserted between two others without
/// renumbering, and grouped so that a whole class sorts together: all of Tanach
/// before all of Shas, all of Shas before the poskim.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Tanach,
    Mishnah,
    Midrash,
    Rambam,
    Poskim,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Tanach => "tanach",
            Kind::Mishnah => "mishnah",
            Kind::Midrash => "midrash",
            Kind::Rambam => "rambam",
            Kind::Poskim => "poskim",
        }
    }

    /// The Hebrew group heading a source index prints above this class.
    pub fn heading(self) -> &'static str {
        match self {
            Kind::Tanach => "תנ״ך",
            Kind::Mishnah => "משנה וגמרא",
            Kind::Midrash => "מדרש",
            Kind::Rambam => "רמב״ם",
            Kind::Poskim => "הלכה",
        }
    }
}

pub struct Sefer {
    /// The name the index prints, however the writer spelled it.
    pub canonical: &'static str,
    pub kind: Kind,
    /// Sort rank within the whole catalogue.
    pub order: u32,
    /// The slug the library files this sefer under: the Bavli masechet for a
    /// masechet (`bavli/berakhot`), the book for a Tanach sefer (`genesis`),
    /// the section for a section of Shulchan Aruch. Empty when the shelf holds
    /// no single work by that name — the Rambam's books, which are addressed
    /// by halachot, and the midrashim that come in more than one volume.
    pub work: &'static str,
    /// The same masechet as Mishnayos (`mishnah-berakhot`), empty where there
    /// is no Mishnah by that name.
    pub mishnah: &'static str,
    /// The abbreviations and spellings that mean this sefer. The canonical name
    /// is always matched too and is not repeated here.
    pub aliases: &'static [&'static str],
}

macro_rules! s {
    ($name:literal, $kind:ident, $order:literal, $work:literal, $mishnah:literal $(, $alias:literal)* $(,)?) => {
        Sefer {
            canonical: $name,
            kind: Kind::$kind,
            order: $order,
            work: $work,
            mishnah: $mishnah,
            aliases: &[$($alias),*],
        }
    };
}

/// Every sefer the index knows, in the order it prints them.
///
/// Not exhaustive and not meant to be — a document may cite anything, and one
/// that does gets its citation in a final "others" group sorted alphabetically
/// (see `rank`). What this list buys is that the sefarim a Torah document cites
/// *most* land in the right place without anyone configuring anything.
#[rustfmt::skip]
pub const SEFARIM: &[Sefer] = &[
    // ── תנ״ך ──────────────────────────────────────────────────────────────
    s!("בראשית", Tanach, 1001, "genesis", "", "בר'", "בר"),
    s!("שמות", Tanach, 1002, "exodus", "", "שמ'"),
    s!("ויקרא", Tanach, 1003, "leviticus", "", "ויק'"),
    s!("במדבר", Tanach, 1004, "numbers", "", "במד'"),
    s!("דברים", Tanach, 1005, "deuteronomy", "", "דב'"),
    s!("יהושע", Tanach, 1011, "joshua", "", "יהו'"),
    s!("שופטים", Tanach, 1012, "judges", "", "שופ'"),
    s!("שמואל א", Tanach, 1013, "i-samuel", "", "ש\"א", "שמואל א'"),
    s!("שמואל ב", Tanach, 1014, "ii-samuel", "", "ש\"ב", "שמואל ב'"),
    // Deliberately *not* מ"א and מ"ב. Those are read as מגן אברהם and משנה
    // ברורה far more often than as Melachim, and an index that silently files a
    // Magen Avraham citation under Melachim is worse than one that asks for the
    // longer form. `every_alias_is_unambiguous` is what found this.
    s!("מלכים א", Tanach, 1015, "i-kings", "", "מל\"א", "מלכים א'"),
    s!("מלכים ב", Tanach, 1016, "ii-kings", "", "מל\"ב", "מלכים ב'"),
    s!("ישעיהו", Tanach, 1017, "isaiah", "", "ישעיה", "יש'"),
    s!("ירמיהו", Tanach, 1018, "jeremiah", "", "ירמיה", "יר'"),
    s!("יחזקאל", Tanach, 1019, "ezekiel", "", "יחז'"),
    s!("הושע", Tanach, 1020, "hosea", ""),
    s!("יואל", Tanach, 1021, "joel", ""),
    s!("עמוס", Tanach, 1022, "amos", ""),
    s!("עובדיה", Tanach, 1023, "obadiah", ""),
    s!("יונה", Tanach, 1024, "jonah", ""),
    s!("מיכה", Tanach, 1025, "micah", ""),
    s!("נחום", Tanach, 1026, "nahum", ""),
    s!("חבקוק", Tanach, 1027, "habakkuk", ""),
    s!("צפניה", Tanach, 1028, "zephaniah", ""),
    s!("חגי", Tanach, 1029, "haggai", ""),
    s!("זכריה", Tanach, 1030, "zechariah", ""),
    s!("מלאכי", Tanach, 1031, "malachi", ""),
    s!("תהלים", Tanach, 1041, "psalms", "", "תה'", "תהילים"),
    s!("משלי", Tanach, 1042, "proverbs", "", "מש'"),
    s!("איוב", Tanach, 1043, "job", ""),
    s!("שיר השירים", Tanach, 1044, "song-of-songs", "", "שה\"ש"),
    s!("רות", Tanach, 1045, "ruth", ""),
    s!("איכה", Tanach, 1046, "lamentations", ""),
    s!("קהלת", Tanach, 1047, "ecclesiastes", "", "קה'"),
    s!("אסתר", Tanach, 1048, "esther", ""),
    s!("דניאל", Tanach, 1049, "daniel", "", "דנ'"),
    s!("עזרא", Tanach, 1050, "ezra", ""),
    s!("נחמיה", Tanach, 1051, "nehemiah", ""),
    s!("דברי הימים א", Tanach, 1052, "i-chronicles", "", "דה\"י א", "דבה\"י א"),
    s!("דברי הימים ב", Tanach, 1053, "ii-chronicles", "", "דה\"י ב", "דבה\"י ב"),
    // ── סדר זרעים ─────────────────────────────────────────────────────────
    s!("ברכות", Mishnah, 2001, "bavli/berakhot", "mishnah-berakhot", "ברכ'"),
    s!("פאה", Mishnah, 2002, "", "mishnah-peah"),
    s!("דמאי", Mishnah, 2003, "", "mishnah-demai"),
    s!("כלאים", Mishnah, 2004, "", "mishnah-kilayim"),
    s!("שביעית", Mishnah, 2005, "", "mishnah-sheviit"),
    s!("תרומות", Mishnah, 2006, "", "mishnah-terumot"),
    s!("מעשרות", Mishnah, 2007, "", "mishnah-maasrot"),
    s!("מעשר שני", Mishnah, 2008, "", "mishnah-maaser-sheni", "מע\"ש"),
    s!("חלה", Mishnah, 2009, "", "mishnah-challah"),
    s!("ערלה", Mishnah, 2010, "", "mishnah-orlah"),
    s!("ביכורים", Mishnah, 2011, "", "mishnah-bikkurim", "בכורים"),
    // ── סדר מועד ──────────────────────────────────────────────────────────
    s!("שבת", Mishnah, 2101, "bavli/shabbat", "mishnah-shabbat"),
    s!("עירובין", Mishnah, 2102, "bavli/eruvin", "mishnah-eruvin", "עיר'", "ערובין"),
    s!("פסחים", Mishnah, 2103, "bavli/pesachim", "mishnah-pesachim", "פס'"),
    s!("שקלים", Mishnah, 2104, "", "mishnah-shekalim"),
    s!("יומא", Mishnah, 2105, "bavli/yoma", "mishnah-yoma"),
    s!("סוכה", Mishnah, 2106, "bavli/sukkah", "mishnah-sukkah", "סוכ'"),
    s!("ביצה", Mishnah, 2107, "bavli/beitzah", "mishnah-beitzah"),
    s!("ראש השנה", Mishnah, 2108, "bavli/rosh-hashanah", "mishnah-rosh-hashanah", "ר\"ה", "ראה\"ש"),
    s!("תענית", Mishnah, 2109, "bavli/taanit", "mishnah-taanit", "תע'"),
    s!("מגילה", Mishnah, 2110, "bavli/megillah", "mishnah-megillah", "מג'"),
    s!("מועד קטן", Mishnah, 2111, "bavli/moed-katan", "mishnah-moed-katan", "מו\"ק"),
    s!("חגיגה", Mishnah, 2112, "bavli/chagigah", "mishnah-chagigah", "חג'"),
    // ── סדר נשים ──────────────────────────────────────────────────────────
    s!("יבמות", Mishnah, 2201, "bavli/yevamot", "mishnah-yevamot", "יבמ'"),
    s!("כתובות", Mishnah, 2202, "bavli/ketubot", "mishnah-ketubot", "כתו'", "כת'"),
    s!("נדרים", Mishnah, 2203, "bavli/nedarim", "mishnah-nedarim", "נד'"),
    s!("נזיר", Mishnah, 2204, "bavli/nazir", "mishnah-nazir"),
    s!("סוטה", Mishnah, 2205, "bavli/sotah", "mishnah-sotah"),
    s!("גיטין", Mishnah, 2206, "bavli/gittin", "mishnah-gittin", "גיט'"),
    s!("קידושין", Mishnah, 2207, "bavli/kiddushin", "mishnah-kiddushin", "קיד'", "קדושין"),
    // ── סדר נזיקין ────────────────────────────────────────────────────────
    s!("בבא קמא", Mishnah, 2301, "bavli/bava-kamma", "mishnah-bava-kamma", "ב\"ק"),
    s!("בבא מציעא", Mishnah, 2302, "bavli/bava-metzia", "mishnah-bava-metzia", "ב\"מ"),
    s!("בבא בתרא", Mishnah, 2303, "bavli/bava-batra", "mishnah-bava-batra", "ב\"ב"),
    s!("סנהדרין", Mishnah, 2304, "bavli/sanhedrin", "mishnah-sanhedrin", "סנה'"),
    s!("מכות", Mishnah, 2305, "bavli/makkot", "mishnah-makkot"),
    s!("שבועות", Mishnah, 2306, "bavli/shevuot", "mishnah-shevuot", "שבו'"),
    s!("עדיות", Mishnah, 2307, "", "mishnah-eduyot", "עדויות"),
    s!("עבודה זרה", Mishnah, 2308, "bavli/avodah-zarah", "mishnah-avodah-zarah", "ע\"ז"),
    s!("אבות", Mishnah, 2309, "", "pirkei-avot", "פרקי אבות"),
    s!("הוריות", Mishnah, 2310, "bavli/horayot", "mishnah-horayot"),
    // ── סדר קדשים ─────────────────────────────────────────────────────────
    s!("זבחים", Mishnah, 2401, "bavli/zevachim", "mishnah-zevachim", "זב'"),
    s!("מנחות", Mishnah, 2402, "bavli/menachot", "mishnah-menachot", "מנ'"),
    s!("חולין", Mishnah, 2403, "bavli/chullin", "mishnah-chullin", "חול'"),
    s!("בכורות", Mishnah, 2404, "bavli/bekhorot", "mishnah-bekhorot", "בכו'"),
    s!("ערכין", Mishnah, 2405, "bavli/arakhin", "mishnah-arakhin"),
    s!("תמורה", Mishnah, 2406, "bavli/temurah", "mishnah-temurah"),
    s!("כריתות", Mishnah, 2407, "bavli/keritot", "mishnah-keritot"),
    s!("מעילה", Mishnah, 2408, "bavli/meilah", "mishnah-meilah"),
    s!("תמיד", Mishnah, 2409, "bavli/tamid", "mishnah-tamid"),
    s!("מידות", Mishnah, 2410, "", "mishnah-middot", "מדות"),
    s!("קינים", Mishnah, 2411, "", "mishnah-kinnim", "קנים"),
    // ── סדר טהרות ─────────────────────────────────────────────────────────
    s!("כלים", Mishnah, 2501, "", "mishnah-kelim"),
    s!("אהלות", Mishnah, 2502, "", "mishnah-oholot", "אוהלות"),
    s!("נגעים", Mishnah, 2503, "", "mishnah-negaim"),
    s!("פרה", Mishnah, 2504, "", "mishnah-parah"),
    s!("טהרות", Mishnah, 2505, "", "mishnah-tahorot"),
    s!("מקוואות", Mishnah, 2506, "", "mishnah-mikvaot", "מקואות"),
    s!("נדה", Mishnah, 2507, "bavli/niddah", "mishnah-niddah", "נידה"),
    s!("מכשירין", Mishnah, 2508, "", "mishnah-makhshirin"),
    s!("זבים", Mishnah, 2509, "", "mishnah-zavim"),
    s!("טבול יום", Mishnah, 2510, "", "mishnah-tevul-yom"),
    s!("ידים", Mishnah, 2511, "", "mishnah-yadayim", "ידיים"),
    s!("עוקצין", Mishnah, 2512, "", "mishnah-oktzin"),
    // ── מדרש ──────────────────────────────────────────────────────────────
    s!("מדרש רבה", Midrash, 3001, "", "", "מד\"ר"),
    // One of the five megillos' midrash, and not the megillah: it was filed as
    // an alias of שיר השירים, which printed a Shir HaShirim Rabbah citation
    // under Tanach at 1044 — in the catalogue that exists because "everybody's
    // index is wrong", this entry was.
    s!("שיר השירים רבה", Midrash, 3008, "shir-hashirim-rabbah", "", "שה\"ש רבה"),
    s!("תנחומא", Midrash, 3002, "midrash-tanchuma", ""),
    s!("ספרא", Midrash, 3003, "sifra", "", "תורת כהנים", "תו\"כ"),
    s!("ספרי", Midrash, 3004, "", ""),
    s!("מכילתא", Midrash, 3005, "mekhilta-derabbi-yishmael", ""),
    s!("פסיקתא", Midrash, 3006, "", ""),
    s!("ילקוט שמעוני", Midrash, 3007, "", "", "ילק\"ש", "ילקוט"),
    s!("תלמוד ירושלמי", Midrash, 3010, "", "", "ירושלמי", "י-מי"),
    s!("זוהר", Midrash, 3020, "zohar", "", "זהר"),
    // ── רמב״ם ─────────────────────────────────────────────────────────────
    s!("הלכות מדע", Rambam, 4001, "", "", "ספר המדע", "מדע"),
    s!("הלכות אהבה", Rambam, 4002, "", "", "ספר אהבה", "אהבה"),
    s!("הלכות זמנים", Rambam, 4003, "", "", "ספר זמנים", "זמנים"),
    s!("הלכות נשים", Rambam, 4004, "", "", "ספר נשים"),
    s!("הלכות קדושה", Rambam, 4005, "", "", "ספר קדושה"),
    s!("הלכות הפלאה", Rambam, 4006, "", "", "ספר הפלאה"),
    s!("הלכות זרעים", Rambam, 4007, "", "", "ספר זרעים"),
    s!("הלכות עבודה", Rambam, 4008, "", "", "ספר עבודה"),
    s!("הלכות קרבנות", Rambam, 4009, "", "", "ספר קרבנות"),
    s!("הלכות טהרה", Rambam, 4010, "", "", "ספר טהרה"),
    s!("הלכות נזקים", Rambam, 4011, "", "", "ספר נזיקין", "ספר נזקים"),
    s!("הלכות קנין", Rambam, 4012, "", "", "ספר קנין"),
    s!("הלכות משפטים", Rambam, 4013, "", "", "ספר משפטים"),
    s!("הלכות שופטים", Rambam, 4014, "", "", "ספר שופטים"),
    // ── טור ושולחן ערוך ──────────────────────────────────────────────────
    s!("אורח חיים", Poskim, 5001, "shulchan-arukh/orach-chayim", "", "או\"ח"),
    s!("יורה דעה", Poskim, 5002, "shulchan-arukh/yoreh-deah", "", "יו\"ד"),
    s!("אבן העזר", Poskim, 5003, "shulchan-arukh/even-haezer", "", "אה\"ע", "אבהע\"ז"),
    s!("חושן משפט", Poskim, 5004, "shulchan-arukh/choshen-mishpat", "", "חו\"מ"),
    s!("משנה ברורה", Poskim, 5010, "mishnah-berurah", "", "מ\"ב", "משנ\"ב"),
    s!("ביאור הלכה", Poskim, 5011, "biur-halacha", "", "ביה\"ל"),
    s!("שער הציון", Poskim, 5012, "", "", "שעה\"צ"),
    s!("ערוך השולחן", Poskim, 5013, "arukh-hashulchan", "", "ערוה\"ש"),
];

/// The rank an unrecognised sefer gets: after everything in the catalogue.
///
/// Not dropped and not refused. A writer citing a sefer this list has never
/// heard of still wants it in the index; it simply goes in a final group, in
/// alphabetical order, where the reader will think to look for it.
pub const UNKNOWN_ORDER: u32 = 9000;

/// Strip a Hebrew string down to what two spellings of the same name share.
///
/// Three things vary freely in how people type a sefer name and none of them
/// change which sefer it is: the nikud (rare but real in a title), which of the
/// four gershayim characters got typed (״ ” " and a doubled ׳ all mean the same
/// mark), and how much whitespace ended up between the words. Folding all three
/// away is the whole of why `ב״ב`, `ב"ב` and `ראש־השנה` find the masechta.
///
/// What it does **not** do — this comment used to claim otherwise — is close a
/// gap *around* the mark. `ב ״ ב` folds to `ב " ב` and finds nothing, because
/// runs of whitespace collapse to one space rather than disappearing. That is
/// deliberate now rather than merely true: a geresh ending a word is legitimately
/// followed by a space (`תוס׳ ד״ה` is two words), so deleting the space next to
/// the mark would fuse them into one. Two spellings of one mark are the same
/// name; two spellings with different spacing are not necessarily.
///
/// This rule exists three times — here, in `ksav.typ`'s `_ix_fold` and in
/// `app/src/sefarim.ts` — because a Typst prelude cannot call Rust and a browser
/// tab cannot call either. All three are executed against one corpus by
/// `tests/one_want.rs`; edit `tests/fixtures/fold-cases.json`, not one of the
/// three, when the rule changes.
///
/// The *character* tables underneath it are no longer written out here. They
/// were, and being written out is what let this copy fall behind the other four
/// in two places at once: it separated on maqaf and on nothing else (paseq, sof
/// pasuq and nun hafukha sit in the same block, separate words the same way, and
/// were being deleted), and its geresh arm was missing `U+2018`, so a name
/// pasted from a word processor with a left curly quote folded differently from
/// the same name with a right one. Both are `girsa-hebrew`'s answer now.
// The smart-navigation parser reads this catalogue; it is re-exported here so
// both spellings of the module path find it (#66).
pub use crate::nav::{parse, parse_query, Daf, Nav, NavQuery, RAMBAM};

pub fn fold(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut last_space = true; // leading space is already "collapsed"
    for ch in name.chars() {
        // A word separator, and it has to be tested *before* the mark block
        // because all four of them sit inside it: matched there they were
        // deleted rather than spaced, and ראש־השנה folded to ראשהשנה, which
        // matches nothing.
        if ch == '-' || ch.is_whitespace() || girsa_hebrew::is_word_breaking_punctuation(ch) {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
            continue;
        }
        // Hebrew points and cantillation: never part of the identity, and they
        // do not break a run of spaces either — `continue` rather than falling
        // through to the `last_space = false` below.
        if girsa_hebrew::is_mark(ch) {
            continue;
        }
        // Every gershayim and geresh spelling folds to the ASCII pair, so that a
        // doubled geresh (׳׳) and a real gershayim (״) compare equal.
        out.push(girsa_hebrew::fold_quote_mark(ch).unwrap_or(ch));
        last_space = false;
    }
    // A doubled geresh is how a keyboard without ״ types it.
    let out = out.replace("''", "\"");
    out.trim().to_string()
}

/// The sefer a written name refers to, if the catalogue knows it.
pub fn lookup(name: &str) -> Option<&'static Sefer> {
    let want = fold(name);
    if want.is_empty() {
        return None;
    }
    SEFARIM
        .iter()
        .find(|s| fold(s.canonical) == want || s.aliases.iter().any(|a| fold(a) == want))
}

/// The name a source index should print for whatever the writer typed.
pub fn canonical(name: &str) -> String {
    lookup(name)
        .map(|s| s.canonical.to_string())
        .unwrap_or_else(|| name.trim().to_string())
}

/// The sort rank of a written name.
pub fn rank(name: &str) -> u32 {
    lookup(name).map_or(UNKNOWN_ORDER, |s| s.order)
}

/// A Typst dictionary literal mapping every spelling to `(canonical, order, kind)`.
///
/// Generated rather than hand-written into the prelude, because a second copy of
/// this list is a second copy that drifts — and the drift is invisible: a
/// masechta simply sorts in the wrong place, which nobody notices until the
/// index is printed and bound.
pub fn typst_table() -> String {
    let mut out = String::from("#let _ix_sefarim = (\n");
    for s in SEFARIM {
        for spelling in std::iter::once(s.canonical).chain(s.aliases.iter().copied()) {
            // The key is the folded spelling, because the prelude folds its
            // input the same way before looking it up.
            out.push_str(&format!(
                "  {}: (שם: {}, סדר: {}, סוג: {}),\n",
                typst_key(&fold(spelling)),
                crate::escape::string_literal(s.canonical),
                s.order,
                crate::escape::string_literal(s.kind.as_str()),
            ));
        }
    }
    out.push_str(")\n#let _ix_kind_titles = (\n");
    for kind in [
        Kind::Tanach,
        Kind::Mishnah,
        Kind::Midrash,
        Kind::Rambam,
        Kind::Poskim,
    ] {
        out.push_str(&format!(
            "  {}: {},\n",
            typst_key(kind.as_str()),
            crate::escape::string_literal(kind.heading()),
        ));
    }
    out.push_str(")\n");
    out
}

/// The catalogue as JSON, for the editor's autocomplete.
pub fn catalog_json() -> String {
    let entries: Vec<serde_json::Value> = SEFARIM
        .iter()
        .map(|s| {
            serde_json::json!({
                "canonical": s.canonical,
                "kind": s.kind.as_str(),
                "order": s.order,
                "aliases": s.aliases,
            })
        })
        .collect();
    serde_json::json!({ "sefarim": entries }).to_string()
}

/// A dictionary key. Typst allows a quoted string as a key, which is what makes
/// a name with a space or a gershayim in it usable as one at all.
///
/// # The two names this used to have
///
/// There was a `typst_string` above it whose whole body was
/// `crate::escape::string_literal(s)`, and this called that. Before the escaper
/// existed it was `format!("\"{}\"", s.replace(…).replace(…))` —
/// byte-identical to `lib.rs`'s `typst_str`, in the same crate, forty lines from
/// a `use super::*`, under a comment there saying *"nothing else is allowed to
/// build a string literal by hand"*. The rule was right and it was enforced at
/// the site that prompted it and nowhere else.
///
/// The body is one call now, so a second name for it is one more thing to keep
/// in step and nothing to gain by it. This one stays because *dictionary key* is
/// a different claim from *string literal* — they are the same bytes and not the
/// same sentence — and the plain literals say `string_literal`.
fn typst_key(s: &str) -> String {
    crate::escape::string_literal(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_abbreviation_finds_its_masechta() {
        assert_eq!(canonical("ב\"ב"), "בבא בתרא");
        assert_eq!(canonical("ב״ב"), "בבא בתרא");
        assert_eq!(canonical("בבא בתרא"), "בבא בתרא");
        assert_eq!(canonical("ר\"ה"), "ראש השנה");
        assert_eq!(canonical("מו\"ק"), "מועד קטן");
        assert_eq!(canonical("או\"ח"), "אורח חיים");
    }

    #[test]
    fn the_three_things_that_vary_are_folded_away() {
        // The four ways a keyboard produces the mark — the real gershayim, the
        // ASCII double quote, a smart quote, and two gereshim typed in a row on a
        // layout that has no gershayim key.
        for spelling in ["ב\"ב", "ב״ב", "ב׳׳ב", "ב”ב"] {
            assert_eq!(canonical(spelling), "בבא בתרא", "failed on {spelling:?}");
        }
        assert_eq!(canonical("בְּרָכוֹת"), "ברכות");
        // Spacing around the words, and a maqaf where a space would do.
        assert_eq!(canonical("  ראש   השנה "), "ראש השנה");
        assert_eq!(canonical("ראש־השנה"), "ראש השנה");
        // …but a space that separates two words is not noise. Losing it would
        // merge שמואל א into a different string entirely.
        assert_eq!(canonical("שמואל א"), "שמואל א");
        assert_ne!(canonical("שמואלא"), "שמואל א");
    }

    #[test]
    fn shas_order_is_shas_order_and_not_the_alphabet() {
        // The entire point of the catalogue. Alphabetically בבא בתרא precedes
        // בבא מציעא (ב < מ), and in Shas it follows it.
        assert!(rank("בבא מציעא") < rank("בבא בתרא"));
        assert!(rank("ברכות") < rank("שבת"));
        assert!(rank("שבת") < rank("בבא קמא"));
        // And all of Tanach precedes all of Shas.
        assert!(rank("מלאכי") < rank("ברכות"));
    }

    #[test]
    fn a_sefer_nobody_listed_sorts_last_rather_than_vanishing() {
        assert_eq!(rank("שו״ת נודע ביהודה"), UNKNOWN_ORDER);
        // …and keeps the writer's own spelling, since there is nothing better.
        assert_eq!(canonical("שו״ת נודע ביהודה"), "שו״ת נודע ביהודה");
    }

    #[test]
    fn every_alias_is_unambiguous() {
        // Two sefarim claiming the same abbreviation would make `lookup` depend
        // on list order, which is exactly the kind of thing that is discovered
        // once a document is already printed.
        let mut seen: Vec<String> = Vec::new();
        for s in SEFARIM {
            for spelling in std::iter::once(s.canonical).chain(s.aliases.iter().copied()) {
                let key = fold(spelling);
                assert!(
                    !seen.contains(&key),
                    "{spelling:?} is claimed twice (second time by {})",
                    s.canonical
                );
                seen.push(key);
            }
        }
    }

    #[test]
    fn the_generated_table_covers_every_spelling() {
        let table = typst_table();
        for s in SEFARIM {
            assert!(
                table.contains(&format!("\"{}\"", fold(s.canonical))),
                "{} missing from the generated table",
                s.canonical
            );
        }
        assert!(
            table.contains("\"ב\\\"ב\""),
            "the folded alias should be a key"
        );
    }
}
