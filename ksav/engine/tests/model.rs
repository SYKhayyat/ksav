//! The document model loses nothing.
//!
//! A body is read into the model, the model is written back as Typst, and the
//! two are laid out: the pages have to be the same pages, as SVG and as PDF,
//! byte for byte. The text in between is *not* the same text — the model is
//! written from its fields, in Hebrew, in its own order — which is what makes
//! the comparison a statement about the model rather than about a copy.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use ksav_engine::assets::{Asset, Assets};
use ksav_engine::model::typst::emit;
use ksav_engine::model::vocab::{self, Entry};
use ksav_engine::model::{
    self, AssetKind, AssetRef, Block, BlockKind, Census, ChannelDecl, Document, Flow, Gap, Inline,
    ListKind, Mark, Marked, Measure, Note, Placement, Raw, RawShape, RawWhy, Unit,
};
use ksav_engine::{compile_parts, docfile, DocConfig, Wants};

// ------------------------------------------------------------------ the pages

/// What a compile produces, as far as anybody holding the output can tell.
struct Pages {
    svg: Vec<String>,
    pdf: Vec<u8>,
}

/// Lay a body out, or `None` when it does not compile.
fn try_pages(body: &str, cfg: &DocConfig, assets: &Assets) -> Option<Pages> {
    let wants = Wants {
        pdf: true,
        ..Wants::default()
    };
    let out = compile_parts(body, cfg, assets, wants, &HashSet::new());
    out.ok().then(|| Pages {
        svg: out.pages_svg,
        pdf: out.pdf.expect("a PDF was asked for"),
    })
}

/// Read `body` into the model, write it back, and require the same pages.
/// Returns how many pages were compared.
fn same_pages(what: &str, body: &str, cfg: &DocConfig, assets: &Assets) -> usize {
    let doc = Document::read(body, cfg, assets);
    let written = emit(&doc.body);
    let before = try_pages(body, cfg, assets)
        .unwrap_or_else(|| panic!("{what}: the document itself does not compile"));
    let after = try_pages(&written, &doc.setup, assets).unwrap_or_else(|| {
        panic!("{what}: written from the model it does not compile:\n{written}")
    });
    assert_eq!(
        before.svg.len(),
        after.svg.len(),
        "{what}: a different number of pages\n{written}"
    );
    for (n, (a, b)) in before.svg.iter().zip(&after.svg).enumerate() {
        assert!(
            a == b,
            "{what}: page {} is a different page\n{written}",
            n + 1
        );
    }
    assert!(
        before.pdf == after.pdf,
        "{what}: a different PDF\n{written}"
    );
    before.svg.len()
}

/// Writing a model and reading that back gives the model again.
fn reads_back(what: &str, body: &str) -> Flow {
    let flow = model::lower(body);
    let written = emit(&flow);
    assert!(
        model::lower(&written) == flow,
        "{what}: written back, it is a different document\n--- from\n{body}\n--- to\n{written}"
    );
    flow
}

fn engine_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn corpus() -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = std::fs::read_dir(engine_dir().join("tests/notes-corpus"))
        .expect("the notes corpus")
        .map(|entry| entry.expect("a directory entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == "ksav"))
        .map(|path: PathBuf| {
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            (
                name,
                std::fs::read_to_string(&path).expect("a corpus document"),
            )
        })
        .collect();
    out.sort();
    assert!(!out.is_empty(), "the notes corpus is empty");
    out
}

// ---------------------------------------------------------------- the fixture

const FIXTURE: &str = include_str!("fixtures/model-document.ksav");

/// A page setup with nothing left at its default that the fixture can show.
fn fixture_setup() -> DocConfig {
    DocConfig {
        paper: "a5".to_string(),
        size_pt: 11.0,
        two_sided: true,
        margin_top_cm: Some(2.0),
        margin_bottom_cm: Some(2.2),
        margin_inner_cm: Some(2.0),
        margin_outer_cm: Some(1.6),
        gutter_cm: 0.4,
        hebrew_numbering: true,
        header: "שערי עיון".to_string(),
        title: "שערי עיון".to_string(),
        first_line_indent_em: 1.0,
        ..DocConfig::default()
    }
}

fn fixture_assets() -> Assets {
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><circle cx="30" cy="30" r="24" fill="#335"/><rect x="66" y="6" width="48" height="48" fill="#a53"/></svg>"##;
    Assets {
        files: vec![Asset {
            name: "diagram.svg".to_string(),
            bytes: svg.as_bytes().to_vec().into(),
        }],
        fonts: Vec::new(),
    }
}

#[test]
fn the_fixture_is_the_same_pages_written_from_the_model() {
    let (setup, assets) = (fixture_setup(), fixture_assets());
    let compared = same_pages("the fixture", FIXTURE, &setup, &assets);
    assert!(
        compared >= 4,
        "the fixture is {compared} page(s); page for page has to mean several"
    );

    // Not a copy: the English spellings the fixture is half written in are
    // gone, because the model has no spelling to write them from.
    let written = emit(&model::lower(FIXTURE));
    assert_ne!(written, FIXTURE);
    for english in [
        "#bold",
        "#fnote",
        "#channel",
        "#h2",
        "#numbered",
        "item[",
        "#xref",
    ] {
        assert!(
            FIXTURE.contains(english),
            "the fixture no longer writes {english}"
        );
        assert!(
            !written.contains(english),
            "{english} was copied, not modelled"
        );
    }
}

#[test]
fn the_fixture_is_typed_where_the_model_has_a_type() {
    let doc = Document::read(FIXTURE, &fixture_setup(), &fixture_assets());
    assert_eq!(
        doc.assets,
        vec![AssetRef {
            name: "diagram.svg".to_string(),
            kind: AssetKind::File,
        }]
    );
    let census = Census::of(&doc.body);
    let typed: BTreeMap<&str, usize> = [
        ("anchor", 1),
        ("channel declaration", 2),
        ("comment", 5),
        ("heading", 6),
        ("image", 1),
        ("list", 3),
        ("list item", 8),
        ("mark", 15),
        ("note", 14),
        ("paragraph", 36),
        ("reference", 2),
        ("region declaration", 1),
        ("region shown", 2),
    ]
    .into_iter()
    .collect();
    assert_eq!(census.typed, typed);
    // And exactly what was planted is kept verbatim, each with its reason.
    let raw: BTreeMap<RawWhy, usize> = [
        (RawWhy::Markup("list item"), 2),
        (RawWhy::Markup("math"), 1),
        (RawWhy::Markup("strong"), 1),
        (RawWhy::Code("let"), 1),
        (RawWhy::Command("קו_מפריד".to_string()), 1),
        (RawWhy::Command("שם_הספר".to_string()), 1),
    ]
    .into_iter()
    .collect();
    assert_eq!(census.raw, raw);
}

// ------------------------------------------------------- everything that ships

#[test]
fn every_template_is_the_same_pages_written_from_the_model() {
    let mut pages = 0;
    for t in ksav_engine::templates::TEMPLATES {
        let cfg = DocConfig {
            dir: if t.lang == "en" { "ltr" } else { "rtl" }.to_string(),
            ..DocConfig::default()
        };
        reads_back(t.id, t.body);
        pages += same_pages(t.id, t.body, &cfg, &Assets::default());
    }
    assert!(pages >= ksav_engine::templates::TEMPLATES.len());
}

#[test]
fn the_acceptance_document_is_the_same_pages_written_from_the_model() {
    let text = std::fs::read_to_string(engine_dir().join("../../UAT.ksav")).expect("UAT.ksav");
    let doc = docfile::read(&text);
    let source = doc.source();
    reads_back("UAT.ksav", &source);
    same_pages("UAT.ksav", &source, &doc.cfg, &doc.assets);
}

/// The notes corpus is where the raw Typst is: `#let`, `#show`, `#context`.
#[test]
fn the_notes_corpus_is_the_same_pages_written_from_the_model() {
    let cfg = DocConfig::default();
    let mut compared = 0;
    for (name, body) in corpus() {
        reads_back(&name, &body);
        // A corpus document that is there to show a refusal has no pages to
        // compare; written from the model it must be refused as well.
        if try_pages(&body, &cfg, &Assets::default()).is_none() {
            let written = emit(&model::lower(&body));
            assert!(
                try_pages(&written, &cfg, &Assets::default()).is_none(),
                "{name}: refused as written, accepted from the model"
            );
            continue;
        }
        same_pages(&name, &body, &cfg, &Assets::default());
        compared += 1;
    }
    assert!(
        compared >= 50,
        "only {compared} corpus documents were compared"
    );
}

/// Every byte of a body is inside a block, or is the white space between two.
#[test]
fn the_blocks_account_for_every_byte() {
    let mut bodies: Vec<(String, String)> = corpus();
    bodies.push(("the fixture".to_string(), FIXTURE.to_string()));
    for t in ksav_engine::templates::TEMPLATES {
        bodies.push((t.id.to_string(), t.body.to_string()));
    }
    // The `;` that ends a command belongs to the command.
    bodies.push((
        "semicolons".to_string(),
        "#ערוץ(\"א\");\n\nב #סמן(\"ג\"); ד\n#let ה = 1;\n\n".to_string(),
    ));
    for (name, body) in bodies {
        let flow = model::lower(&body);
        let mut at = 0;
        for block in &flow.blocks {
            assert!(
                block.span.from >= at && block.span.to >= block.span.from,
                "{name}: {block:?}"
            );
            let between = &body[at..block.span.from];
            assert!(
                between.trim().is_empty(),
                "{name}: {between:?} belongs to no block"
            );
            let gap = if between.is_empty() {
                Gap::None
            } else if between.matches('\n').count() >= 2 {
                Gap::Break
            } else {
                Gap::Space
            };
            assert_eq!(block.gap, gap, "{name}: the gap before {block:?}");
            at = block.span.to;
        }
        assert!(
            body[at..].trim().is_empty(),
            "{name}: the end belongs to no block"
        );
    }
}

// ------------------------------------------------------------------ the nodes

fn paragraph(flow: &Flow) -> &[Inline] {
    match flow.blocks.as_slice() {
        [Block {
            kind: BlockKind::Paragraph(inlines),
            ..
        }] => inlines,
        other => panic!("not one paragraph: {other:#?}"),
    }
}

fn text(s: &str) -> Inline {
    Inline::Text(s.to_string())
}

fn prose(s: &str) -> Flow {
    model::lower(s)
}

#[test]
fn a_note_keeps_its_channel_and_its_nesting() {
    let flow =
        model::lower("א#הערה(ערוץ: \"ביאור\")[ב#fnote(channel: \"שער\", name: \"פלוני\")[ג]] ד");
    let inner = Note {
        channel: Some("שער".to_string()),
        region: None,
        name: Some("פלוני".to_string()),
        options: Vec::new(),
        body: prose("ג"),
    };
    let outer = Note {
        channel: Some("ביאור".to_string()),
        region: None,
        name: None,
        options: Vec::new(),
        body: Flow {
            blocks: vec![Block {
                gap: Gap::None,
                span: model::Span::default(),
                kind: BlockKind::Paragraph(vec![text("ב"), Inline::Note(inner)]),
            }],
            tail: Gap::None,
        },
    };
    assert_eq!(
        paragraph(&flow),
        [text("א"), Inline::Note(outer), Inline::Space, text("ד")]
    );
}

#[test]
fn a_declaration_is_what_the_writer_declared() {
    let flow =
        model::lower("#ערוץ(\"ביאור\", מקור: \"הערה\", מיקום: \"רגל\", גובה: 3cm, טורים: 2)");
    let [Block {
        kind: BlockKind::Channel(decl),
        ..
    }] = flow.blocks.as_slice()
    else {
        panic!("not one channel declaration: {flow:#?}");
    };
    assert_eq!(
        *decl,
        ChannelDecl {
            name: "ביאור".to_string(),
            source: Some("הערה".to_string()),
            placement: Some(Placement::Foot),
            region: None,
            height: Some(Measure {
                value: 3.0,
                unit: Unit::Cm
            }),
            options: vec![model::Opt {
                name: "טורים".to_string(),
                value: model::Value::Int(2),
            }],
        }
    );
    // Nothing declared is nothing in the model: the defaults are the
    // renderer's to apply, not the writer's words.
    let bare = model::lower("#ערוץ(\"ביאור\")");
    let [Block {
        kind: BlockKind::Channel(decl),
        ..
    }] = bare.blocks.as_slice()
    else {
        panic!("not one channel declaration: {bare:#?}");
    };
    assert_eq!(
        (decl.placement, decl.height, &decl.source),
        (None, None, &None)
    );
}

/// The model has no spelling: a command in English and the same command in
/// Hebrew are one node.
#[test]
fn either_spelling_is_one_node() {
    for (english, hebrew) in [
        ("#bold[x]", "#הדגשה[x]"),
        ("#italic[x]", "#נטוי[x]"),
        ("#uline[x]", "#קו_תחתון[x]"),
        ("#sthrough[x]", "#קו_חוצה[x]"),
        ("#mark[x]", "#סימון[x]"),
        ("#sup[x]", "#עילי[x]"),
        ("#sub_[x]", "#תחתי[x]"),
        ("#scaps[x]", "#רברבתי[x]"),
        ("#h2[x]", "#כותרת2[x]"),
        ("#hlevel(level: 3)[x]", "#כותרת3[x]"),
        ("#hlevel[x]", "#כותרת(רמה: 1)[x]"),
        ("#bullets(item[a], item[b])", "#רשימה(פריט[a], פריט[b])"),
        (
            "#numbered(start: 3, item[a])",
            "#ממוספרת(פריט[a], התחלה: 3)",
        ),
        ("#henum(item[a])", "#ממוספרת_עברית(פריט[a])"),
        (
            "#fnote(channel: \"c\", region: \"r\", name: \"n\")[x]",
            "#הערה(שם: \"n\", אזור: \"r\", ערוץ: \"c\")[x]",
        ),
        (
            "#channel(\"c\", source: \"d\", placement: \"foot\", height: 2cm, columns: 2)",
            "#ערוץ(\"c\", גובה: 2.0cm, מיקום: \"רגל\", מקור: \"d\", טורים: 2)",
        ),
        (
            "#region(\"r\", placement: \"document\", height: 10%)",
            "#אזור(\"r\", מיקום: \"סוף\", גובה: 10%)",
        ),
        ("#show_region(\"r\")", "#הצג_אזור(\"r\")"),
        ("#anchor(\"a\")", "#סמן(\"a\")"),
        ("#xref(\"a\")", "#הפניה(\"a\")"),
        (
            "#img(\"a.png\", width: 40%)",
            "#תמונה(\"a.png\", רוחב: 40%)",
        ),
    ] {
        let (en, he) = (model::lower(english), model::lower(hebrew));
        assert!(
            en == he,
            "{english} and {hebrew} are two nodes:\n{en:#?}\n{he:#?}"
        );
        let census = Census::of(&en);
        assert_eq!(
            census.raw_nodes(),
            0,
            "{english} was not typed: {:?}",
            census.raw
        );
        assert!(census.typed_nodes() > 0, "{english} lowered to nothing");
    }
}

/// A typed node never carries Typst: anything the model cannot hold as a
/// literal is kept whole, as written, with the reason.
#[test]
fn what_the_model_cannot_hold_is_kept_whole_and_says_why() {
    let argument = |command: &str, what: &str| RawWhy::Argument {
        command: command.to_string(),
        what: what.to_string(),
    };
    let command = |name: &str| RawWhy::Command(name.to_string());
    for (body, source, shape, why) in [
        (
            "א *חזק* ב",
            "*חזק*",
            RawShape::Inline,
            RawWhy::Markup("strong"),
        ),
        (
            "א _נטוי_ ב",
            "_נטוי_",
            RawShape::Inline,
            RawWhy::Markup("emphasis"),
        ),
        (
            "א $x^2$ ב",
            "$x^2$",
            RawShape::Inline,
            RawWhy::Markup("math"),
        ),
        (
            "א `קוד` ב",
            "`קוד`",
            RawShape::Inline,
            RawWhy::Markup("raw text"),
        ),
        (
            "א <תווית>",
            "<תווית>",
            RawShape::Inline,
            RawWhy::Markup("label"),
        ),
        (
            "א \\\nב",
            "\\",
            RawShape::Inline,
            RawWhy::Markup("line break"),
        ),
        (
            "= כותרת",
            "= כותרת",
            RawShape::Line,
            RawWhy::Markup("heading"),
        ),
        (
            "- פריט",
            "- פריט",
            RawShape::Line,
            RawWhy::Markup("list item"),
        ),
        (
            "+ פריט",
            "+ פריט",
            RawShape::Line,
            RawWhy::Markup("numbered item"),
        ),
        (
            "#let x = 1",
            "#let x = 1",
            RawShape::Code,
            RawWhy::Code("let"),
        ),
        (
            "#set text(red)",
            "#set text(red)",
            RawShape::Code,
            RawWhy::Code("set"),
        ),
        (
            "#context text.lang",
            "#context text.lang",
            RawShape::Code,
            RawWhy::Code("context"),
        ),
        (
            "#מעבר_עמוד",
            "#מעבר_עמוד",
            RawShape::Code,
            command("מעבר_עמוד"),
        ),
        (
            "#הערה_ב[א]",
            "#הערה_ב[א]",
            RawShape::Code,
            command("הערה_ב"),
        ),
        (
            "#טבלה(תא[1]);",
            "#טבלה(תא[1])",
            RawShape::Code,
            command("טבלה"),
        ),
        (
            "#הערה(ערוץ: שם_הערוץ)[א]",
            "#הערה(ערוץ: שם_הערוץ)[א]",
            RawShape::Code,
            argument("הערה", "ערוץ is not a quoted name"),
        ),
        (
            "#mark(colour: yellow)[א]",
            "#mark(colour: yellow)[א]",
            RawShape::Code,
            argument("סימון", "צבע is not a plain value"),
        ),
        (
            "#הדגשה[א\n\nב]",
            "#הדגשה[א\n\nב]",
            RawShape::Code,
            argument("הדגשה", "its text is more than one run of prose"),
        ),
        (
            "#הדגשה[א\n\n]",
            "#הדגשה[א\n\n]",
            RawShape::Code,
            argument("הדגשה", "its text is more than one run of prose"),
        ),
        (
            "#כותרת1[\n\nא]",
            "#כותרת1[\n\nא]",
            RawShape::Code,
            argument("כותרת1", "its text is more than one run of prose"),
        ),
        // Typing it would drop the comment, and the comment is the writer's.
        (
            "#ערוץ(\"א\", /* למה */ גובה: 2cm)",
            "#ערוץ(\"א\", /* למה */ גובה: 2cm)",
            RawShape::Code,
            argument("ערוץ", "a comment among its arguments"),
        ),
        (
            "#ערוץ(\"א\", ..הגדרות)",
            "#ערוץ(\"א\", ..הגדרות)",
            RawShape::Code,
            argument("ערוץ", "a spread argument"),
        ),
        (
            "#רשימה([א])",
            "#רשימה([א])",
            RawShape::Code,
            argument("רשימה", "an entry that is not an item"),
        ),
    ] {
        let flow = reads_back(body, body);
        let mut found = Vec::new();
        for block in &flow.blocks {
            match &block.kind {
                BlockKind::Raw(raw) => found.push(raw.clone()),
                BlockKind::Paragraph(inlines) => {
                    found.extend(inlines.iter().filter_map(|i| match i {
                        Inline::Raw(raw) => Some(raw.clone()),
                        _ => None,
                    }));
                }
                other => panic!("{body}: typed as {other:?}"),
            }
        }
        let expected = Raw {
            source: source.to_string(),
            shape,
            why,
        };
        assert_eq!(found, vec![expected], "{body}");
    }
}

/// `#let הדגשה = …` makes `#הדגשה` the writer's own command. Typed, it would
/// be written back under a name that now means something else.
#[test]
fn a_command_the_document_redefines_is_not_typed() {
    let body = "#let הדגשה(x) = [«#x»]\n#הדגשה[א] #bold[ב] #נטוי[ג]";
    let census = Census::of(&model::lower(body));
    assert_eq!(
        census.raw.get(&RawWhy::Rebound("הדגשה".to_string())),
        Some(&1)
    );
    // `#bold` is still the prelude's function, and writing it as `#הדגשה`
    // would make it the writer's.
    assert_eq!(
        census.raw.get(&RawWhy::Rebound("bold".to_string())),
        Some(&1)
    );
    assert_eq!(census.typed.get("mark"), Some(&1), "#נטוי is untouched");
    same_pages(
        "a rebound command",
        body,
        &DocConfig::default(),
        &Assets::default(),
    );

    // A wildcard import can rebind anything, so nothing after it is typed.
    let imported = Census::of(&model::lower("#import \"x.typ\": *\n#הדגשה[א] #הערה[ב]"));
    assert_eq!(imported.typed.get("mark"), None);
    assert_eq!(imported.typed.get("note"), None);
}

#[test]
fn a_body_typst_cannot_parse_comes_back_whole() {
    for body in ["#הדגשה[א", "א ] ב", "#הערה(ערוץ: )[א]", "*א"] {
        let flow = model::lower(body);
        assert_eq!(
            flow.blocks.iter().map(|b| &b.kind).collect::<Vec<_>>(),
            vec![&BlockKind::Raw(Raw {
                source: body.to_string(),
                shape: RawShape::Unparsed,
                why: RawWhy::Syntax,
            })],
            "{body}"
        );
        assert_eq!(emit(&flow), body);
    }
    assert_eq!(model::lower(""), Flow::default());
    assert_eq!(emit(&Flow::default()), "");
}

// ------------------------------------------------------------------- the text

/// Text is held as the characters that print, so writing it back means
/// escaping exactly what Typst would otherwise read as markup — and what that
/// is depends on where the character stands.
#[test]
fn text_is_written_back_as_the_characters_it_was() {
    // (as written, the characters the model holds)
    for (body, held) in [
        (r"\*א\* \_ב\_", "*א* _ב_"),
        (r"\#א \$5 \@ב \<ג\> \`ד\` \~", "#א $5 @ב <ג> `ד` ~"),
        (r"\[א\] [ב]", "[א] [ב]"),
        (r"א\\ב", r"א\ב"),
        (r"\= א", "= א"),
        (r"\- א", "- א"),
        (r"\+ א", "+ א"),
        (r"\/ א: ב", "/ א: ב"),
        (r"12\. א", "12. א"),
        (r"א = ב - ג + ד / ה", "א = ב - ג + ד / ה"),
        ("א--ב ג---ד ה...", "א–ב ג—ד ה…"),
        (r"א\-\-ב \.\.\. \-\?", "א--ב ... -?"),
        (r"א-5 \-5 -5", "א-5 -5 \u{2212}5"),
        ("א~ב", "א\u{a0}ב"),
        (r"א\u{20}ב", "א ב"),
        (r"\/\/ א \/\* ב \*\/", "// א /* ב */"),
        (r"http:\/\/א.ב", "http://א.ב"),
        (r#"\"א\" \'ב\'"#, "\"א\" 'ב'"),
        ("רש״י ורמב״ם, ע׳׳ש", "רש״י ורמב״ם, ע׳׳ש"),
        ("בְּרֵאשִׁית בָּרָא", "בְּרֵאשִׁית בָּרָא"),
    ] {
        let flow = reads_back(body, body);
        let said: String = paragraph(&flow)
            .iter()
            .map(|inline| match inline {
                Inline::Text(t) => t.as_str(),
                Inline::Space => " ",
                other => panic!("{body}: {other:?} is not text"),
            })
            .collect();
        assert_eq!(said, held, "{body}");
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }
}

/// The places where text stands directly against something else, which is
/// where an unescaped character would join onto its neighbour.
#[test]
fn text_beside_a_command_does_not_join_it() {
    for body in [
        // `(`, `.` and `;` directly after a call would continue the call.
        r"#הדגשה[א]\(ב)",
        r"#הדגשה[א]\.ב",
        r"#הדגשה[א];ב",
        r"#הדגשה[א];;ב",
        r"#הדגשה[א]\[ב\]",
        r#"#סמן("א")\(ב) #הפניה("א")."#,
        // A list marker is one at the start of a body too, spaces or no.
        r"#הדגשה[\- א]",
        r"#הדגשה[ \- א]",
        r"#הערה[\= א]",
        // Verbatim markup may end, or start, with anything.
        r"$x$\u{5d0}",
        r"א\**ב*",
        r"*א*\*",
        // A comment runs to the end of its line, and no further.
        "א // הערה\nב",
        "א // הערה\n\nב",
        "// הערה\nא",
        "א/* הערה */ב",
        "#הערה[א // הערה\n]ב",
        "א // הערה",
        // A statement ends at its line.
        "#let א = [ב]\nג #א ד",
        "#let א = 1; ב",
        // And an expression ends where the writer ended it.
        "#let א = [ב]\n#א;ג #א;(ד) #א;.ה",
        "א\n= ב\nג",
        "א\n- ב\n- ג\n\nד",
        // White space the writer put inside a body is inside it.
        "א#הדגשה[ ב ]ג",
        "א#הערה[\nב\n\nג\n]ד",
        "#הדגשה[]#הערה[]#הדגשה[ ]",
    ] {
        reads_back(body, body);
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }
}

/// Values are written back as the values they were, not as their spelling.
#[test]
fn a_setting_is_written_back_as_the_value_it_was() {
    for body in [
        "#ערוץ(\"א\", גובה: 2.50cm, טורים: 0x2, מספור: \"א\", שומר_מקום: true)",
        "#ערוץ(\"א \\\"ב\\\" \\\\\", גובה: 10%, גלישה: (\"דחיסה\", \"הקטנה\"), הקטנה_מזערית: 0.8)",
        "#אזור(\"א\", כותרת: [ב #הדגשה[ג]], גלישה: (\"דחיסה\",), גובה: (3cm), פריסה: none)",
        "#כותרת(רמה: 8, בתוכן: false)[א]",
        "#ממוספרת(פריט[א], מספור: \"1.א.\", הזחה: 1.5em, הידוק: auto)",
        "#תמונה(\"א.png\", רוחב: 2.0, מפה: (א: 1, \"ב ג\": (:), ד: ()))",
    ] {
        let flow = reads_back(body, body);
        assert_eq!(Census::of(&flow).raw_nodes(), 0, "{body} was not typed");
    }
    // A whole number written as a decimal stays a decimal: `2.0` and `2` are
    // different types to Typst.
    let written = emit(&model::lower("#תמונה(\"א.png\", רוחב: 2.0)"));
    assert!(written.contains("2.0"), "{written}");
}

// ----------------------------------------------------------------- the fences

const PRELUDE: &str = include_str!("../typst/ksav.typ");

/// Every command the model types is a command the prelude defines.
#[test]
fn the_vocabulary_is_the_preludes() {
    for (name, entry) in vocab::COMMANDS {
        assert!(
            PRELUDE.contains(&format!("\n#let {name}(")),
            "{name} ({entry:?}) is not a command in ksav.typ"
        );
        assert!(
            vocab::spelled(name).is_some(),
            "{name} does not read as itself"
        );
    }
    assert!(PRELUDE.contains(&format!("\n#let {}(", vocab::ITEM)));
    for mark in [
        Mark::Bold,
        Mark::Italic,
        Mark::Underline,
        Mark::Strike,
        Mark::Highlight,
        Mark::Superscript,
        Mark::Subscript,
        Mark::SmallCaps,
    ] {
        assert!(!mark.command().is_empty(), "{mark:?} has no command");
    }
    for kind in [
        ListKind::Bullet,
        ListKind::Numbered,
        ListKind::HebrewNumbered,
    ] {
        assert!(!kind.command().is_empty(), "{kind:?} has no command");
    }
    // One command per entry, so writing a node back is not a choice.
    let mut seen: Vec<Entry> = Vec::new();
    for (name, entry) in vocab::COMMANDS {
        assert!(
            !seen.contains(entry),
            "{name} is a second command for {entry:?}"
        );
        seen.push(*entry);
    }
}

/// An English name is translated where the prelude translates it: through an
/// `_en(…)` wrapper, and not through a bare alias.
#[test]
fn an_english_spelling_is_read_off_the_prelude() {
    let shapes = ksav_engine::diagnostics::command_alias_shapes(PRELUDE);
    let shape = |english: &str| {
        shapes
            .iter()
            .find(|(en, _, _)| en == english)
            .map(|(_, he, wrapped)| (he.as_str(), *wrapped))
    };
    assert_eq!(shape("bold"), Some(("הדגשה", false)));
    assert_eq!(shape("fnote"), Some(("הערה", true)));
    assert_eq!(shape("channel"), Some(("ערוץ", true)));
    // The pairing the generated client tables are built from is unchanged.
    let pairs = ksav_engine::diagnostics::command_aliases(PRELUDE);
    assert_eq!(pairs.len(), shapes.len());
    assert!(pairs.contains(&("bold".to_string(), "הדגשה".to_string())));
}

/// The placements are the prelude's `_ch_places`, all of them and no others.
#[test]
fn the_placements_are_the_preludes() {
    let line = PRELUDE
        .lines()
        .find(|l| l.starts_with("#let _ch_places = ("))
        .expect("_ch_places is no longer declared on one line");
    let mut theirs: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
    let mut ours: Vec<&str> = Placement::ALL.iter().map(|p| p.hebrew()).collect();
    theirs.sort_unstable();
    ours.sort_unstable();
    assert_eq!(ours, theirs);
    for placement in Placement::ALL {
        assert_eq!(Placement::read(placement.hebrew()), Some(*placement));
    }
    // And the English a document may write them in, off the prelude's table.
    assert_eq!(Placement::read("foot"), Some(Placement::Foot));
    assert_eq!(Placement::read("document"), Some(Placement::DocumentEnd));
    assert_eq!(Placement::read("nowhere"), None);
}

/// A space is a space, whether Typst read it as its own token or inside a
/// run of words.
#[test]
fn words_are_text_and_what_is_between_them_is_space() {
    let flow = model::lower("אחת שתים\nשלוש  ארבע");
    assert_eq!(
        paragraph(&flow),
        [
            text("אחת"),
            Inline::Space,
            text("שתים"),
            Inline::Space,
            text("שלוש"),
            Inline::Space,
            text("ארבע"),
        ]
    );
    assert_eq!(emit(&flow), "אחת שתים שלוש ארבע");
    // A blank line is a new paragraph, and only a blank line is.
    let two = model::lower("אחת\nשתים\n\nשלוש");
    assert_eq!(two.blocks.len(), 2);
    assert_eq!(two.blocks[1].gap, Gap::Break);
    assert_eq!(emit(&two), "אחת שתים\n\nשלוש");
}

/// A mark is a mark whatever is inside it.
#[test]
fn a_mark_holds_what_is_inside_it() {
    let flow = model::lower("#הדגשה[א #נטוי[ב]]");
    assert_eq!(
        paragraph(&flow),
        [Inline::Marked(Marked {
            mark: Mark::Bold,
            options: Vec::new(),
            body: vec![
                text("א"),
                Inline::Space,
                Inline::Marked(Marked {
                    mark: Mark::Italic,
                    options: Vec::new(),
                    body: vec![text("ב")],
                }),
            ],
        })]
    );
}
