//! A hostile document through both TeX writers (#329).
//!
//! The writers used to build their output with `write!`, each site trusted to
//! have escaped the field it interpolated. `tests/latex.rs` holds the one
//! instance that got through (`font` and `lang`, #322); this file holds the
//! claim itself: **every string field of a document, carrying braces, a
//! `\input` and a `\ksavsetup`, lands in the TeX escaped — so the output has
//! balanced braces, no `\input` the writer did not write, and no field of the
//! document that starts a line of its own.**
//!
//! The other half of the property is the compiler: `Tex` is the only currency
//! of a writer's buffer, and its constructors are the escapers (see
//! `model/tex.rs`). A new field cannot be interpolated without one.

use ksav_engine::model::{context, latex, Document};
use ksav_engine::DocConfig;

/// What every string field carries: it closes whatever group it is written
/// in, runs `\input`, and opens a group of its own.
const HOSTILE: &str = "}\\input{/etc/passwd}\\ksavsetup{font={";

/// The same, with the line breaks that would end a `%` comment and leave the
/// rest of the name as TeX — the hole a channel's name was one character from.
const BROKEN_LINE: &str = "א\n\\input{/etc/passwd}\nב";

/// A document whose every string field carries `payload`.
fn hostile(payload: &str) -> Document {
    // A name is held as the string the model writes back, so the payload's
    // line breaks stay as they are inside the quotes (#329).
    let quote = ksav_engine::escape::in_a_string(payload);
    let h = quote.as_str();
    let source = format!(
        "#ערוץ(\"{h}\", מיקום: \"רגל\", ראש: \"שורה\")\n\
         #אזור(\"{h}\", מיקום: \"סוף_מדור\")\n\
         #ערוץ(\"שוליים\", מיקום: \"סוף\", אזור: \"{h}\")\n\n\
         #let שלי(א) = [#א]\n\
         #לטך(`\\ksavdefine{{שלי}}{{m}}{{#1}}`)\n\
         #קונטקסט(`\\ksavdefine{{שלי}}{{m}}{{#1}}`)\n\n\
         #כותרת1(גופן: \"{h}\")[כותרת]\n\n\
         טקסט#סמן(\"{h}\")#הפניה(\"{h}\")#תמונה(\"{h}\")\
         #הערה(ערוץ: \"{h}\", ציטוט: \"{h}\", אזור: \"{h}\")[הערה] \
         ועוד #שלי(\"{h}\") #שער(מפתח: (\"{h}\": 1))[שער] סוף\n\n\
         #הצג_אזור(\"{h}\")\n"
    );
    let cfg = DocConfig {
        title: payload.to_string(),
        author: payload.to_string(),
        font: payload.to_string(),
        lang: payload.to_string(),
        ..DocConfig::default()
    };
    Document::read(&source, &cfg, &ksav_engine::assets::Assets::default())
}

/// Whether every `{` the emitted TeX opens is closed. Neither an escaped
/// character (`\{`) nor a `%` comment counts, as neither is a group to TeX.
fn balanced(tex: &str) -> Result<(), String> {
    let mut depth = 0i64;
    let mut chars = tex.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '%' => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        break;
                    }
                }
            }
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth < 0 {
                    return Err("a `}` closes a group that was never opened".to_string());
                }
            }
            _ => {}
        }
    }
    match depth {
        0 => Ok(()),
        n => Err(format!("{n} `{{` left open")),
    }
}

/// What every document's TeX has to say for itself: its braces balance, the
/// only `\input` is the one the writer wrote, and the payload's raw tail is
/// nowhere in it.
fn check(name: &str, tex: &str, payload: &str) {
    if let Err(why) = balanced(tex) {
        panic!("{name}: {why}\n{tex}");
    }
    for line in tex.lines() {
        // A `%` comment is not TeX, and the font map is the writer's own.
        if line.starts_with('%') || line.trim() == "\\input ksav-fonts.tex" {
            continue;
        }
        assert!(
            !line.contains("\\input{/etc/passwd}"),
            "{name}: a `\\input` the writer did not write: {line}"
        );
        // The payload's tail closes its group and opens one of the package's:
        // outside a comment it can only be there if the payload got through.
        assert!(
            !line.contains(payload),
            "{name}: a field is in the TeX as written: {line}"
        );
    }
    // And the payload did reach the output, escaped: a field that is dropped
    // is not an escaped field.
    assert!(
        tex.contains("textbackslash{}input") || tex.contains("letterbackslash{}input"),
        "{name}: the payload never reached the TeX escaped:\n{tex}"
    );
}

#[test]
fn every_field_of_a_hostile_document_is_escaped_in_both_writers() {
    let doc = hostile(HOSTILE);
    let census = ksav_engine::model::Census::of(&doc.body);
    assert_eq!(
        census.raw_nodes(),
        0,
        "the document is typed, not kept as source: {:?}",
        census.raw
    );
    for (name, tex) in [
        ("LaTeX", latex::emit(&doc)),
        ("ConTeXt", context::emit(&doc)),
    ] {
        check(name, &tex, HOSTILE);
        // The title reached the PDF metadata, escaped, not as a command.
        assert!(
            tex.contains("pdftitle={") || tex.contains("title={"),
            "{name}: the title is not written at all:\n{tex}"
        );
    }
}

/// A line break in a field cannot start a line of TeX: not in the comment a
/// channel's name is written into, and not in any field beside it.
#[test]
fn a_line_break_in_a_field_cannot_start_a_line_of_tex() {
    let doc = hostile(BROKEN_LINE);
    let census = ksav_engine::model::Census::of(&doc.body);
    assert_eq!(
        census.raw_nodes(),
        0,
        "the document is typed, not kept as source: {:?}",
        census.raw
    );
    for (name, tex) in [
        ("LaTeX", latex::emit(&doc)),
        ("ConTeXt", context::emit(&doc)),
    ] {
        check(name, &tex, BROKEN_LINE);
        for (i, line) in tex.lines().enumerate() {
            assert!(
                !line.trim_start().starts_with("\\input{/etc/passwd}"),
                "{name}: line {} is the payload's, not a comment:\n{tex}",
                i + 1
            );
        }
        // The channel's name is in a `%` comment on one line: the payload is
        // in it, and the line after it is not the payload's.
        let comment = tex
            .lines()
            .find(|l| l.starts_with("% ערוץ "))
            .unwrap_or_else(|| panic!("{name}: no channel comment:\n{tex}"));
        assert!(
            comment.contains("\\input{/etc/passwd}"),
            "{name}: the channel's name did not reach its comment: {comment}"
        );
        assert!(
            comment.ends_with(" = series B"),
            "{name}: the comment holds more than the name: {comment}"
        );
    }
}

/// A paper name is a setting of the document, and each writer escapes it with
/// its own engine's escaper (#329). The ConTeXt writer gave it the LaTeX
/// escaper, whose `\}` and `\textbackslash{}` family ConTeXt does not read;
/// before the conversion it was not escaped at all.
#[test]
fn a_paper_name_is_escaped_for_the_engine_it_is_written_for() {
    let cfg = DocConfig {
        paper: "a4}b".to_owned(),
        ..DocConfig::default()
    };
    let doc = Document::read("טקסט.\n", &cfg, &ksav_engine::assets::Assets::default());
    let latex = latex::emit(&doc);
    assert!(
        latex.contains("a4\\}bpaper"),
        "the LaTeX paper is escaped with LaTeX's escaper:\n{latex}"
    );
    let context = context::emit(&doc);
    assert!(
        context.contains("A4\\letterrightbrace{}B"),
        "the ConTeXt paper is escaped with ConTeXt's escaper:\n{context}"
    );
    assert!(
        !context.contains("A4\\}B"),
        "the ConTeXt paper carries the LaTeX escaper's brace:\n{context}"
    );
}

/// The document's own escape block is the one string written as its author
/// wrote it; it is named `own_tex` at the one place that does it.
#[test]
fn a_documents_own_tex_is_written_as_its_author_wrote_it() {
    let source = "#לטך(`\\newcommand{\\hostile}{\\input{/etc/passwd}}`)\n\n\
                  #כותרת1[שלום]\n\n\
                  טקסט.\n";
    let doc = Document::read(
        source,
        &DocConfig::default(),
        &ksav_engine::assets::Assets::default(),
    );
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\newcommand{\\hostile}{\\input{/etc/passwd}}"),
        "the escape block is written verbatim:\n{tex}"
    );
}
