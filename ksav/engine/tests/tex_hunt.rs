//! Bugs found while hunting through the LaTeX and ConTeXt writers: escaping
//! that lost its meaning and structure that broke the numbered text.

use ksav_engine::assets::Assets;
use ksav_engine::model::{context, latex, Document};
use ksav_engine::DocConfig;

fn read(source: &str, config: &DocConfig) -> Document {
    Document::read(source, config, &Assets::default())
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
    let context = context::emit(&doc);
    assert!(
        context.contains("\\index{a\"!b\"@c\"\\letterbar{}d}"),
        "the ConTeXt index key does not keep its quoting:\n{context}"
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
