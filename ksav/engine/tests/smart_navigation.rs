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
    assert_eq!(
        parse("yeshayahu 40:1"),
        Nav::PerekPassuk("ישעיהו", 40, 1)
    );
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
