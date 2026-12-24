//! Smart navigation: free-form references read into a place in a sefer (#66).

use ksav_engine::nav::{self, Daf, Nav, NavQuery};

#[test]
fn smart_navigation_parses_all_schemes() {
    let parse = nav::parse;
    assert_eq!(parse("berachos 2a"), Nav::Daf("ברכות", Daf(2, 'a')));
    assert_eq!(parse("ברכות ב א"), Nav::Daf("ברכות", Daf(2, 'a')));
    assert_eq!(parse("brachos 2a"), Nav::Daf("ברכות", Daf(2, 'a')));
    assert_eq!(parse("2a"), Nav::AmbiguousDaf(Daf(2, 'a')));
    assert_eq!(parse("mishnayos peah 1:2"), Nav::PerekMishnah("פאה", 1, 2));
    assert_eq!(
        parse("rambam hilchos teshuva 3:4"),
        Nav::Halacha("רמב\"ם", "הלכות תשובה", 3, 4)
    );
    assert_eq!(
        parse("shulchan aruch orech chaim 1:1"),
        Nav::Siman("אורח חיים", 1, 1)
    );
    assert_eq!(parse("yeshayahu 40:1"), Nav::PerekPassuk("ישעיהו", 40, 1));
    assert_eq!(parse("berachos"), Nav::Masechet("ברכות"));
}

#[test]
fn a_whole_masechet_and_a_whole_section_read_too() {
    // The parser reads the catalogue's whole-sefer form for a Tanach book as
    // well as for a masechet, and a section of Shulchan Aruch with no siman.
    assert_eq!(
        nav::parse("shulchan aruch orech chaim"),
        Nav::Siman("אורח חיים", 0, 0)
    );
    assert_eq!(nav::parse("yeshayahu"), Nav::Masechet("ישעיהו"));
    assert_eq!(
        nav::parse("rambam hilchos teshuva"),
        Nav::Halacha("רמב\"ם", "הלכות תשובה", 0, 0)
    );
}

#[test]
fn a_list_is_either_blocks_or_one_combined_sheet() {
    assert_eq!(
        nav::parse_query("berachos 2a, shabbos 3b"),
        NavQuery::Blocks(vec![
            Nav::Daf("ברכות", Daf(2, 'a')),
            Nav::Daf("שבת", Daf(3, 'b')),
        ])
    );
    assert_eq!(
        nav::parse_query("(berachos 2a, shabbos 3b)"),
        NavQuery::Combined(vec![
            Nav::Daf("ברכות", Daf(2, 'a')),
            Nav::Daf("שבת", Daf(3, 'b')),
        ])
    );
}

#[test]
fn and_the_re_exports_find_the_same_parser() {
    assert_eq!(
        ksav_engine::sefarim::parse("ברכות ב א"),
        Nav::Daf("ברכות", Daf(2, 'a'))
    );
}

// ------------------------------------------------------- the place on the shelf

/// Every scheme the parser reads has a place on the library's shelf, written
/// in the ref grammar the two applications share.
///
/// The parser's names are what people say; the shelf files works by slug. If
/// this bridge is wrong the box asks Girsa for a sefer it does not have — or
/// worse, for a different one — so each scheme is held to its exact ref.
#[test]
fn every_scheme_names_the_ref_the_library_files_it_under() {
    use girsa_ref::Ref;

    let cases: [(&str, &str); 14] = [
        ("berachos 2a", "girsa:bavli/berakhot/2a"),
        ("ברכות ב א", "girsa:bavli/berakhot/2a"),
        ("mishnayos peah 1:2", "girsa:mishnah-peah/1:2"),
        ("mishnayos berachos", "girsa:mishnah-berakhot/"),
        (
            "rambam hilchos teshuva 3:4",
            "girsa:mishneh-torah/repentance/3:4",
        ),
        ("rambam hilchos teshuva", "girsa:mishneh-torah/repentance/"),
        (
            "shulchan aruch orech chaim 1:1",
            "girsa:shulchan-arukh/orach-chayim/1:1",
        ),
        (
            "shulchan aruch orech chaim",
            "girsa:shulchan-arukh/orach-chayim/",
        ),
        ("yeshayahu 40:1", "girsa:isaiah/40:1"),
        ("yeshayahu", "girsa:isaiah/"),
        ("תהלים 1:1", "girsa:psalms/1:1"),
        ("berachos", "girsa:bavli/berakhot/"),
        ("shabbos 3b", "girsa:bavli/shabbat/3b"),
        (
            "rambam hilchos shabbos 2:1",
            "girsa:mishneh-torah/sabbath/2:1",
        ),
    ];
    for (typed, want) in cases {
        let parsed = nav::parse(typed);
        let place = nav::shelf(&parsed)
            .unwrap_or_else(|| panic!("{typed:?} parsed to {parsed:?} and named no shelf place"));
        assert_eq!(place.reference(), want, "{typed}");
        // And the ref the pen writes is one the library's own grammar reads
        // back unchanged — the seam is the crate both applications compile.
        let reread: Ref = want.parse().expect("the shared ref grammar reads it");
        assert_eq!(reread.to_string(), want, "{typed}");
    }
}

/// The two things that are not a place: a daf with no masechet, and words that
/// are not a reference at all.
#[test]
fn what_is_not_a_place_names_no_work() {
    assert_eq!(nav::shelf(&nav::parse("2a")), None);
    assert_eq!(nav::shelf(&nav::parse("???")), None);
    // A midrash that comes in more than one volume is a name the catalogue
    // sorts and not one work the shelf holds, so it is refused rather than
    // silently sent as one of its volumes.
    assert_eq!(nav::shelf(&nav::parse("ילקוט שמעוני")), None);
}

/// A masechet with no Bavli on the shelf is still a whole Mishnah when that is
/// the only work by the name.
#[test]
fn a_mishnah_only_masechet_is_asked_for_as_the_mishnah() {
    let place = nav::shelf(&nav::parse("mishnayos peah")).expect("peah is on the shelf");
    assert_eq!(place.reference(), "girsa:mishnah-peah/");
}

// ------------------------------------------------------------- the markup forms

fn packet(ref_text: &str, display: &str, text: &str) -> girsa_source::SourcePacket {
    use girsa_ref::Ref;
    let reference: Ref = ref_text.parse().expect("a real ref");
    girsa_source::SourcePacket::new(&reference, display, text)
}

/// The three amounts the writer chooses between are each real Ksav markup and
/// each hold exactly the part it says it does.
#[test]
fn the_three_amounts_are_whole_parts_of_the_source() {
    use ksav_engine::post::{markup_at, Amount};

    let p = packet("girsa:bavli/berakhot/2a", "ברכות ב.", "תנא קמא אמר");
    let both = markup_at(&p, Amount::Both);
    let words = markup_at(&p, Amount::Words);
    let citation = markup_at(&p, Amount::Citation);

    assert!(both.contains("#ציטוט[תנא קמא אמר]"), "{both}");
    assert!(
        both.contains("#מראה_מקום(מקור: \"girsa:bavli/berakhot/2a\")[ברכות ב.]"),
        "{both}"
    );
    assert!(words.contains("#ציטוט[תנא קמא אמר]"), "{words}");
    assert!(
        !words.contains("#מראה_מקום"),
        "words alone carry no citation: {words}"
    );
    assert!(citation.contains("#מראה_מקום"), "{citation}");
    assert!(
        !citation.contains("#ציטוט"),
        "the citation alone carries no words: {citation}"
    );
}

/// A list is separate blocks; the parenthesised form is one source sheet, and
/// the sheet compiles as a real document.
#[test]
fn a_combined_source_sheet_is_one_block_and_it_compiles() {
    use ksav_engine::post::{query_markup, Amount};

    let one = packet("girsa:bavli/berakhot/2a", "ברכות ב.", "תנא קמא אמר");
    let two = packet("girsa:bavli/shabbat/3b", "שבת ג:", "אמר רבי יוחנן");
    let blocks = query_markup(&[one.clone(), two.clone()], false, Amount::Both);
    let sheet = query_markup(&[one, two], true, Amount::Both);

    assert!(
        !blocks.contains("#תיבה"),
        "separate blocks are not wrapped: {blocks}"
    );
    assert_eq!(blocks.matches("#ציטוט[").count(), 2, "{blocks}");
    assert!(sheet.starts_with("#תיבה[\n"), "{sheet}");
    assert!(sheet.ends_with("]\n"), "{sheet}");
    assert_eq!(sheet.matches("#ציטוט[").count(), 2, "{sheet}");

    let compiled = ksav_engine::compile(&sheet, &ksav_engine::DocConfig::default());
    assert!(
        compiled.ok(),
        "the combined source sheet is not valid Ksav: {:?}",
        compiled.diagnostics
    );

    // The quote is arbitrary text from a sefer and routinely holds the markup
    // characters. Inside the `#תיבה[…]` wrapper they must arrive escaped or the
    // box closes early and the sheet does not compile.
    let hostile = packet(
        "girsa:bavli/berakhot/2a",
        "ברכות ב.",
        "תנא קמא אמר ] [ # \\ עוד",
    );
    let wrapped = query_markup(&[hostile], true, Amount::Both);
    let compiled = ksav_engine::compile(&wrapped, &ksav_engine::DocConfig::default());
    assert!(
        compiled.ok(),
        "a quote with markup characters breaks the source sheet: {:?}\n{wrapped}",
        compiled.diagnostics
    );
}

// ------------------------------------------------------------------- the service

/// The service the editor and Emacs ask is in the one registry, reaches the
/// loopback, and refuses a request that carries no reference in words.
#[test]
fn the_quote_service_is_registered_and_refuses_an_empty_request() {
    let service = ksav_engine::services::find("quote").expect("quote is a service");
    assert_eq!(service.path, "/quote");
    assert_eq!(service.reach, ksav_engine::services::Reach::Native);

    let out = ksav_engine::services::call("quote", "{}");
    assert!(out.contains("\"ok\":false"), "{out}");
    assert!(out.contains("no reference"), "{out}");
    assert!(out.contains("הפניה"), "{out}");
}

// -------------------------------------------------- hard references a writer types
//
// Every case below was read wrongly before the fixes beside it. They are
// ordinary references — a perek and a passuk written apart, a sefer whose name
// has a one-letter word in it, the abbreviation everybody uses for Shulchan
// Aruch, and the filler words a writer puts between a name and its address.

#[test]
fn a_hebrew_address_that_is_not_an_amud_belongs_to_its_sefer() {
    // Tanach numbers a perek and a passuk, not a daf and an amud. `ישעיהו מ א`
    // came back as `Daf("ישעיהו", 40a)` and asked the library for
    // `girsa:isaiah/40a`; `בראשית א:א` came back as daf 1a; `בראשית א א` too.
    assert_eq!(nav::parse("ישעיהו מ א"), Nav::PerekPassuk("ישעיהו", 40, 1));
    assert_eq!(nav::parse("בראשית א:א"), Nav::PerekPassuk("בראשית", 1, 1));
    assert_eq!(nav::parse("בראשית א א"), Nav::PerekPassuk("בראשית", 1, 1));
    assert_eq!(
        nav::shelf(&nav::parse("בראשית א:א"))
            .expect("on the shelf")
            .reference(),
        "girsa:genesis/1:1"
    );
    // The poskim's two numbers are a siman and a se'if, even without the word
    // Shulchan Aruch in front.
    assert_eq!(nav::parse("אורח חיים א א"), Nav::Siman("אורח חיים", 1, 1));
    // And a mishnah-only masechet's are a perek and a mishnah.
    assert_eq!(nav::parse("פאה א ב"), Nav::PerekMishnah("פאה", 1, 2));
    // The Bavli keeps its daf, unchanged.
    assert_eq!(nav::parse("ברכות ב א"), Nav::Daf("ברכות", Daf(2, 'a')));
}

#[test]
fn a_sefer_whose_name_has_a_one_letter_word_is_still_read() {
    // `שמואל א` and `מלכים א` contain a word of one letter, and the guard that
    // kept a daf from being swallowed into a name also swallowed the name.
    assert_eq!(nav::parse("שמואל א 1:1"), Nav::PerekPassuk("שמואל א", 1, 1));
    assert_eq!(nav::parse("שמואל א א א"), Nav::PerekPassuk("שמואל א", 1, 1));
    assert_eq!(nav::parse("מלכים א ב ג"), Nav::PerekPassuk("מלכים א", 2, 3));
    assert_eq!(
        nav::parse("דברי הימים א א א"),
        Nav::PerekPassuk("דברי הימים א", 1, 1)
    );
    assert_eq!(
        nav::shelf(&nav::parse("שמואל א 1:1"))
            .expect("on the shelf")
            .reference(),
        "girsa:i-samuel/1:1"
    );
}

#[test]
fn the_abbreviation_everybody_writes_is_shulchan_aruch() {
    // `שו"ע או"ח א:א` went to the fuzzy sefer matcher and came back as
    // *Masechet Sukkah, daf 1a* — a citation of a different sefer.
    for typed in ["שו\"ע או\"ח א:א", "שו״ע או״ח א:א"] {
        assert_eq!(nav::parse(typed), Nav::Siman("אורח חיים", 1, 1), "{typed}");
        assert_eq!(
            nav::shelf(&nav::parse(typed))
                .expect("on the shelf")
                .reference(),
            "girsa:shulchan-arukh/orach-chayim/1:1"
        );
    }
}

#[test]
fn an_address_is_not_swallowed_by_a_fuzzy_sefer_name() {
    // `ראש השנה ב.` fuzzy-matched the whole string to `ראש השנה` and returned
    // the masechet with the daf dropped; `ברכות ב׳` lost its amud the same way.
    assert_eq!(nav::parse("ראש השנה ב."), Nav::Daf("ראש השנה", Daf(2, 'a')));
    assert_eq!(nav::parse("ברכות ב׳"), Nav::Daf("ברכות", Daf(2, 'a')));
    assert_eq!(nav::parse("ברכות ב'"), Nav::Daf("ברכות", Daf(2, 'a')));
}

#[test]
fn the_filler_words_between_a_name_and_its_address_are_stepped_past() {
    // The words name the level, not the place. Left in, they became the last
    // word of the sefer's name and the query read as nothing at all.
    assert_eq!(
        nav::parse("שו\"ע או\"ח סימן א סעיף א"),
        Nav::Siman("אורח חיים", 1, 1)
    );
    assert_eq!(
        nav::parse("שולחן ערוך אורח חיים סימן א סעיף א"),
        Nav::Siman("אורח חיים", 1, 1)
    );
    assert_eq!(
        nav::parse("ברכות דף ב עמוד א"),
        Nav::Daf("ברכות", Daf(2, 'a'))
    );
}

#[test]
fn gemara_rambam_and_level_words_read_the_same_with_or_without_them() {
    // `בבלי ברכות ב.` is the same question as `ברכות ב.`. The prefix used to
    // stay in the words handed to the sefer lookup, which found nothing.
    assert_eq!(nav::parse("בבלי ברכות ב."), Nav::Daf("ברכות", Daf(2, 'a')));
    assert_eq!(
        nav::parse("תלמוד בבלי שבת ג ב"),
        Nav::Daf("שבת", Daf(3, 'b'))
    );
    // Rambam's perek and halacha written apart, and with the level words.
    assert_eq!(
        nav::parse("רמב\"ם הלכות תשובה ג ד"),
        Nav::Halacha("רמב\"ם", "הלכות תשובה", 3, 4)
    );
    assert_eq!(
        nav::parse("רמב\"ם הלכות תשובה פרק ג הלכה ד"),
        Nav::Halacha("רמב\"ם", "הלכות תשובה", 3, 4)
    );
    // And a sefer's level word does not turn a whole-work reference away.
    assert_eq!(
        nav::parse("רמב\"ם הלכות תשובה"),
        Nav::Halacha("רמב\"ם", "הלכות תשובה", 0, 0)
    );
}
