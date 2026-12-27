//! Bugs found while hunting through the LaTeX and ConTeXt writers: escaping
//! that lost its meaning and structure that broke the numbered text.

use ksav_engine::assets::Assets;
use ksav_engine::model::{context, latex, Document};
use ksav_engine::DocConfig;

fn read(source: &str, config: &DocConfig) -> Document {
    Document::read(source, config, &Assets::default())
}

fn body_of(tex: &str) -> &str {
    let start = tex.find("\\begin{document}").unwrap() + "\\begin{document}".len();
    let end = tex.rfind("\\end{document}").unwrap();
    &tex[start..end]
}

/// A makeindex key's `"` is syntax, not printed text: the LaTeX escaper used
/// to turn it into `\textquotedbl{}`, which left `!`, `@` and `|` active in
/// the index entry.
#[test]
fn an_index_key_keeps_makeindex_quoting_through_the_latex_escaper() {
    let source = "#ערך(\"a!b@c|d\")[x]\n\n#מפתח_ענינים()\n";
    let doc = read(source, &DocConfig::default());
    let latex = latex::emit(&doc);
    assert!(
        latex.contains("\\index{a\"!b\"@c\"|d}"),
        "the makeindex quotes were escaped:\n{latex}"
    );
    assert!(
        !latex.contains("\\index{a\\textquotedbl{}"),
        "the index key carries printed quotes:\n{latex}"
    );
    // ConTeXt's own register syntax: no makeindex quote is syntax to it, so
    // none is written and the terms keep their characters as printed text.
    let context = context::emit(&doc);
    assert!(
        context.contains("\\index{a!b@c\\letterbar{}d}"),
        "the ConTeXt index key carries makeindex quoting:\n{context}"
    );
}

/// A control character in prose is not TeX: it used to be copied into the
/// generated source, where the TeX input can choke on it or misread it.
#[test]
fn control_characters_in_prose_never_reach_either_tex_source() {
    let source = "א\u{1}ב\u{7}ג\n";
    let doc = read(source, &DocConfig::default());
    for (name, tex) in [
        ("LaTeX", latex::emit(&doc)),
        ("ConTeXt", context::emit(&doc)),
    ] {
        assert!(
            tex.chars().all(|c| c == '\n' || !c.is_control()),
            "{name}: a control character reached the source:\n{tex:?}"
        );
        assert!(
            tex.contains("א ב ג"),
            "{name}: the prose's control characters were not turned into spaces:\n{tex}"
        );
    }
}

/// After `\endnumbering` there is no numbered text to open. A kept region's
/// title used to be written as a `\pstart … \pend` paragraph there.
#[test]
fn a_kept_region_title_is_not_numbered_after_the_numbering_ends() {
    let source = "#אזור(\"מקורות\", מיקום: \"סוף\", כותרת: [מראי מקומות])\n\n\
                  מלים#הערה(אזור: \"מקורות\")[מקור].\n";
    let config = DocConfig {
        line_numbers: 5,
        ..DocConfig::default()
    };
    let doc = read(source, &config);
    let tex = latex::emit(&doc);
    let body = body_of(&tex);
    let end = body.find("\\endnumbering").expect(body);
    let after = &body[end..];
    assert!(
        after.contains("\\ksavregiontitle{מראי מקומות}"),
        "the title is not printed whole:\n{body}"
    );
    assert!(
        !after.contains("\\pstart"),
        "a \\pstart was opened after the numbering ended:\n{body}"
    );
}

/// A reference key is one identifier in both engines; the TeX specials that
/// the label escaper missed (`&`, `~`, `^`, `$`) used to reach `\label` and
/// `\reference` as active syntax.
#[test]
fn an_anchor_keeps_no_tex_specials_either_writer_missed() {
    let name = "a&b~c^d$e";
    let source = format!("#סמן(\"{name}\") #הפניה(\"{name}\")\n");
    let doc = read(&source, &DocConfig::default());
    for (engine, tex) in [
        ("LaTeX", latex::emit(&doc)),
        ("ConTeXt", context::emit(&doc)),
    ] {
        let start = tex.find("\\ksavanchor{").expect(&tex) + "\\ksavanchor{".len();
        let end = tex[start..].find('}').unwrap() + start;
        assert_eq!(&tex[start..end], "ksav-a_b_c_d_e", "{engine}: {tex}");
        let start = tex.find("\\ksavref{").expect(&tex) + "\\ksavref{".len();
        let end = tex[start..].find('}').unwrap() + start;
        assert_eq!(&tex[start..end], "ksav-a_b_c_d_e", "{engine}: {tex}");
    }
}

/// A sub-entry stays a sub-entry. Both engines nest an entry under another,
/// and the separator between the two terms is the index's syntax, not text:
/// quoting the joined key turned it into a literal, and the whole thing
/// printed as one flat entry with a `!` in the middle of it.
#[test]
fn an_index_subentry_is_written_under_its_entry() {
    let source = "#ערך(\"שבת\", תת: \"מלאכת בורר\")[בורר]\n\n#מפתח_ענינים()\n";
    let doc = read(source, &DocConfig::default());
    let latex = latex::emit(&doc);
    assert!(
        latex.contains("\\index{שבת!מלאכת בורר}"),
        "the sub-entry is not under its entry:\n{latex}"
    );
    assert!(
        !latex.contains("\"!"),
        "the separator was quoted as text:\n{latex}"
    );
    // A term of its own that holds a `!` is still quoted, so the character
    // is printed and not taken for a separator.
    let doc = read(
        "#ערך(\"א!ב\")[ג]\n\n#מפתח_ענינים()\n",
        &DocConfig::default(),
    );
    let latex = latex::emit(&doc);
    assert!(
        latex.contains("\\index{א\"!ב}"),
        "a literal `!` in a term is makeindex syntax:\n{latex}"
    );
    // ConTeXt nests a sub-entry with a `+` — made between the two terms by
    // the writer — and its terms are escaped, not quoted.
    let doc = read(source, &DocConfig::default());
    let context = context::emit(&doc);
    assert!(
        context.contains("\\index{שבת+מלאכת בורר}"),
        "the sub-entry is not under its entry:\n{context}"
    );
}
