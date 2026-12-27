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
use ksav_engine::{compile_parts, docfile, Compiled, DocConfig, Wants};

// ------------------------------------------------------------------ the pages

/// What a compile produces, as far as anybody holding the output can tell.
struct Pages {
    svg: Vec<String>,
    pdf: Vec<u8>,
}

fn wants() -> Wants {
    Wants {
        pdf: true,
        ..Wants::default()
    }
}

fn pages_of(out: Compiled) -> Option<Pages> {
    out.ok().then(|| Pages {
        svg: out.pages_svg,
        pdf: out.pdf.expect("a PDF was asked for"),
    })
}

/// Lay a body out, or `None` when it does not compile.
fn try_pages(body: &str, cfg: &DocConfig, assets: &Assets) -> Option<Pages> {
    pages_of(compile_parts(body, cfg, assets, wants(), &HashSet::new()))
}

/// Lay a document out from its model, or `None` when that does not compile.
fn try_pages_from_the_model(doc: &Document, assets: &Assets) -> Option<Pages> {
    pages_of(model::typst::compile(doc, assets, wants()))
}

/// Read `body` into the model, write it back, and require the same pages.
/// Returns how many pages were compared.
fn same_pages(what: &str, body: &str, cfg: &DocConfig, assets: &Assets) -> usize {
    let doc = Document::read(body, cfg, assets);
    let written = emit(&doc.body);
    let before = try_pages(body, cfg, assets)
        .unwrap_or_else(|| panic!("{what}: the document itself does not compile"));
    let after = try_pages_from_the_model(&doc, assets).unwrap_or_else(|| {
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

/// [`same_pages`] for a body that may be one the engine refuses: then it has
/// to be refused written from the model as well. Returns whether there were
/// pages to compare.
fn same_pages_or_refused_alike(what: &str, body: &str, cfg: &DocConfig, assets: &Assets) -> bool {
    if try_pages(body, cfg, assets).is_some() {
        same_pages(what, body, cfg, assets);
        return true;
    }
    let doc = Document::read(body, cfg, assets);
    assert!(
        try_pages_from_the_model(&doc, assets).is_none(),
        "{what}: refused as written, accepted from the model\n{}",
        emit(&doc.body)
    );
    false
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

/// Every `.ksav` under `dir`, at any depth, as `(path from dir, text)`.
fn documents_under(dir: &Path, prefix: &str, out: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())) {
        let path: PathBuf = entry.expect("a directory entry").path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if path.is_dir() {
            documents_under(&path, &format!("{prefix}{name}/"), out);
        } else if path.extension().is_some_and(|e| e == "ksav") {
            let text = std::fs::read_to_string(&path).expect("a corpus document");
            out.push((format!("{prefix}{name}"), text));
        }
    }
}

/// The notes corpus, its `spill/` documents included.
fn corpus() -> Vec<(String, String)> {
    let mut out = Vec::new();
    documents_under(&engine_dir().join("tests/notes-corpus"), "", &mut out);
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
        ("command", 1),
        ("comment", 5),
        ("heading", 6),
        ("image", 1),
        ("list", 3),
        ("list item", 8),
        ("mark", 16),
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
        (RawWhy::Code("let"), 1),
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

/// The acceptance workbook is the workbook and nothing else (#483).
///
/// `UAT.ksav` is compiled to the PDF a reader proofs, so text pasted into the
/// file is printed on the page. It once ended with the tail of the shell
/// session that compiled it — a bare `EOF` and the absolute command line —
/// after the `]` that closes `#document(…)[…]`. Typst treats text outside a
/// call as content, so both lines printed on the last page as though they were
/// part of the workbook, and the test above was green because it compared the
/// footer against itself.
///
/// So the workbook is read twice here: the source must end at its closing `]`
/// and stand as its numbered sections at the top level, and the pages it lays
/// out must print those sections and the conclusion without a line of shell
/// output.
#[test]
fn the_acceptance_document_is_only_its_numbered_sections() {
    const SECTIONS: usize = 15;
    let text = std::fs::read_to_string(engine_dir().join("../../UAT.ksav")).expect("UAT.ksav");

    // 1. The source ends at the closing bracket of its document call.
    let last = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty());
    assert_eq!(
        last,
        Some("]"),
        "UAT.ksav must end at the `]` that closes #document(…)[…]; anything after it prints as prose"
    );

    // 2. A shell session is not workbook prose. Each shape is one the footer
    //    had: a heredoc terminator on its own line, an absolute path, a
    //    redirection or a pipeline.
    let leftover: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| {
            *line == "EOF"
                || line.contains("2>&1")
                || line.contains("| head")
                || line.starts_with("~/")
                || line.starts_with("/home/")
        })
        .collect();
    assert!(
        leftover.is_empty(),
        "UAT.ksav carries shell lines: {leftover:?}"
    );

    // 3. The top-level headings are the numbered sections, 1..=15 in order,
    //    and the conclusion — nothing else stands at that level.
    let headings: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter_map(|line| {
            let rest = line.strip_prefix("#hlevel(level: 1)[")?;
            Some(
                rest.strip_suffix(']')
                    .unwrap_or_else(|| {
                        panic!("a level-1 heading is not closed on its line: {line}")
                    })
                    .to_string(),
            )
        })
        .collect();
    let (conclusion, numbered) = headings.split_last().expect("UAT.ksav has headings");
    assert_eq!(
        numbered.len(),
        SECTIONS,
        "the workbook has {} numbered sections, expected {SECTIONS}: {headings:?}",
        numbered.len()
    );
    for (n, heading) in numbered.iter().enumerate() {
        let prefix = format!("{}. ", n + 1);
        assert!(
            heading.starts_with(&prefix),
            "section {} of the workbook is {heading:?}, which does not begin with {prefix:?}",
            n + 1
        );
    }
    assert_eq!(
        conclusion, "Conclusion",
        "the last level-1 heading is not the conclusion"
    );

    // 4. It still compiles to its workbook pages, and they print the sections
    //    and the conclusion — and no footer.
    let doc = docfile::read(&text);
    let out = compile_parts(
        &doc.source(),
        &doc.cfg,
        &doc.assets,
        Wants {
            pdf: true,
            text: true,
            ..Wants::default()
        },
        &HashSet::new(),
    );
    assert!(out.ok(), "UAT.ksav does not compile: {:?}", out.diagnostics);
    assert!(!out.pages_text.is_empty(), "UAT.ksav laid out no pages");
    let page_text = |page: &[ksav_engine::pagetext::PageLine]| {
        page.iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let printed = out
        .pages_text
        .iter()
        .map(|page| page_text(page))
        .collect::<Vec<_>>()
        .join("\n");
    for heading in &headings {
        assert!(
            printed.contains(heading.as_str()),
            "the workbook pages do not print {heading:?}"
        );
    }
    for shell in ["EOF", "2>&1", "target/release/ksav"] {
        assert!(
            !printed.contains(shell),
            "the printed workbook carries {shell:?}, which is not its text"
        );
    }
    let last_page = out
        .pages_text
        .last()
        .map(|p| page_text(p))
        .unwrap_or_default();
    assert!(
        last_page.contains("Conclusion"),
        "the workbook's conclusion is not on its last page"
    );
}

/// The notes corpus is where the raw Typst is: `#let`, `#show`, `#context`.
#[test]
fn the_notes_corpus_is_the_same_pages_written_from_the_model() {
    let cfg = DocConfig::default();
    let corpus = corpus();
    let workers = test_workers();
    let compared: usize = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|first| {
                let cfg = &cfg;
                let corpus = &corpus;
                scope.spawn(move || {
                    let mut compared = 0;
                    for (name, body) in corpus.iter().skip(first).step_by(workers) {
                        reads_back(name, body);
                        // A corpus document that is there to show a refusal has no pages to
                        // compare; written from the model it must be refused as well.
                        if same_pages_or_refused_alike(name, body, cfg, &Assets::default()) {
                            compared += 1;
                        }
                    }
                    compared
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| match h.join() {
                Ok(n) => n,
                Err(payload) => std::panic::resume_unwind(payload),
            })
            .sum()
    });
    assert!(
        compared >= 75,
        "only {compared} corpus documents were compared"
    );
}

/// The two documents the examples ship, read as the files they are.
#[test]
fn the_example_documents_are_the_same_pages_written_from_the_model() {
    let mut files = Vec::new();
    documents_under(&engine_dir().join("examples"), "examples/", &mut files);
    assert!(!files.is_empty(), "the examples hold no document");
    for (name, text) in files {
        let doc = docfile::read(&text);
        let source = doc.source();
        reads_back(&name, &source);
        same_pages(&name, &source, &doc.cfg, &doc.assets);
    }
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
        tier: None,
        region: None,
        name: Some("פלוני".to_string()),
        options: Vec::new(),
        body: prose("ג"),
    };
    let outer = Note {
        channel: Some("ביאור".to_string()),
        tier: None,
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

/// The tier and stream spellings of a note lower to the same `Note` node as
/// `#הערה`, carrying the channel or tier the spelling fixes, and write back to
/// a body that lowers to the same node again.
#[test]
fn the_tier_and_stream_spellings_are_notes() {
    let note_of = |source: &str| -> Note {
        paragraph(&model::lower(source))
            .iter()
            .find_map(|i| match i {
                Inline::Note(n) => Some(n.clone()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("no note in {source}"))
    };
    let channel = |source: &str| {
        let n = note_of(source);
        (n.channel, n.tier)
    };
    assert_eq!(channel("א#הערה_ב[ב] ד"), (Some("הערה_ב".to_string()), None));
    assert_eq!(channel("א#הערה_ג[ב] ד"), (Some("הערה_ג".to_string()), None));
    assert_eq!(channel("א#הערה_על_הערה[ב] ד"), (None, Some(2)));
    assert_eq!(channel("א#הערה_בדרגה(3)[ב] ד"), (None, Some(3)));
    assert_eq!(
        channel("א#הערה_זרם(\"מקורות\")[ב] ד"),
        (Some("מקורות".to_string()), None)
    );
    assert_eq!(
        channel("א#הערת_תוכן[ב] ד"),
        (Some("תוכן".to_string()), None)
    );
    assert_eq!(
        channel("א#הערת_מקור[ב] ד"),
        (Some("מקורות".to_string()), None)
    );
    for source in [
        "א#הערה_ב[ב] ד",
        "א#הערה_על_הערה[ב] ד",
        "א#הערה_בדרגה(3)[ב] ד",
        "א#הערה_זרם(\"מקורות\")[ב] ד",
    ] {
        let flow = model::lower(source);
        let written = emit(&flow);
        assert_eq!(model::lower(&written), flow, "{source} wrote {written}");
    }
}

/// A stream note whose name has a channel declaration is no longer outside
/// what the reserve reader measures alike: the stream spelling and the
/// channel spelling lower to the same note and measure the same page foot, so
/// the body is taken apart rather than kept whole as `Raw`.
#[test]
fn a_stream_note_under_its_channel_declaration_is_not_kept_whole() {
    for source in [
        "#ערוץ(\"מקורות\", מיקום: \"רגל\", גובה: 2cm)\n\nמקור#הערת_מקור[הערת מקור]\n",
        "#ערוץ(\"מקורות\", מיקום: \"רגל\", גובה: 2cm)\n\nמקור#הערה_זרם(\"מקורות\")[הערת מקור]\n",
        "#ערוץ(\"מקורות\", מיקום: \"סוף\")\n\nמקור#הערת_מקור[הערת מקור]\n",
    ] {
        assert_eq!(kept_whole(source), None, "kept whole: {source}");
        let flow = model::lower(source);
        let has_note = flow.blocks.iter().any(|block| {
            matches!(&block.kind, BlockKind::Paragraph(inlines)
                if inlines.iter().any(|i| matches!(i, Inline::Note(_))))
        });
        assert!(has_note, "the stream note was not typed: {source}");
        let written = emit(&flow);
        assert!(written.contains("#ערוץ("), "{written}");
        assert!(
            model::lower(&written) == flow,
            "the body does not read back from the model: {written}"
        );
    }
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
        ("#latex(\"\\\\x\")", "#לטך(`\\x`)"),
        ("#ConTeXt[```\\x```]", "#קונטקסט(\"\\\\x\")"),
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
            RawShape::Statement,
            RawWhy::Code("let"),
        ),
        (
            "#set text(red)",
            "#set text(red)",
            RawShape::Statement,
            RawWhy::Code("set"),
        ),
        (
            "#context text.lang",
            "#context text.lang",
            RawShape::Code,
            RawWhy::Code("context"),
        ),
        (
            "#לא_פקודה",
            "#לא_פקודה",
            RawShape::Code,
            command("לא_פקודה"),
        ),
        (
            "#לא_פקודה[א]",
            "#לא_פקודה[א]",
            RawShape::Code,
            command("לא_פקודה"),
        ),
        (
            "#טבלה(1 + 2);",
            "#טבלה(1 + 2)",
            RawShape::Code,
            argument("טבלה", "a cell that is not a תא body"),
        ),
        (
            "#הערה(ערוץ: שם_הערוץ)[א]",
            "#הערה(ערוץ: שם_הערוץ)[א]",
            RawShape::Code,
            argument("הערה", "ערוץ is not a quoted name"),
        ),
        (
            "#mark(colour: yellow.lighten(20%))[א]",
            "#mark(colour: yellow.lighten(20%))[א]",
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
/// be written back under a name that now means something else. (A definition
/// with parameters is a `Define`, and its calls are typed as the writer's:
/// that is `a_documents_own_command_is_a_definition_and_its_calls_are_typed`.)
#[test]
fn a_command_the_document_redefines_is_not_typed() {
    let body = "#let הדגשה = emph\n#הדגשה[א] #bold[ב] #נטוי[ג]";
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
                shape: RawShape::Whole,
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
        "#אזור(\"א\", כותרת: [ב #הדגשה[ג]], גלישה: (\"דחיסה\",), גובה: 3.0cm, פריסה: none)",
        "#כותרת(רמה: 8, בתוכן: false)[א]",
        "#ממוספרת(פריט[א], מספור: \"1.א.\", הזחה: 1.5em, הידוק: auto)",
        "#תמונה(\"א.png\", רוחב: 2.0, מפה: (א: 1, \"ב ג\": (:), ד: ()))",
    ] {
        let flow = reads_back(body, body);
        assert_eq!(Census::of(&flow).raw_nodes(), 0, "{body} was not typed");
        same_pages_or_refused_alike(body, body, &DocConfig::default(), &Assets::default());
    }
    // A whole number written as a decimal stays a decimal: `2.0` and `2` are
    // different types to Typst.
    let written = emit(&model::lower("#תמונה(\"א.png\", רוחב: 2.0)"));
    assert!(written.contains("2.0"), "{written}");
}

// ------------------------------------------------- where a line end is not a space

fn svg_of(body: &str) -> Vec<String> {
    try_pages(body, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|| panic!("{body:?} does not compile"))
        .svg
}

/// `#let`, `#set`, `#show`: the line end that closes one is not a space, and a
/// `;` closes one without being one either. Written back with a `;` and the
/// line end kept, `א#let ב = 1⏎ג` printed `א ג`.
#[test]
fn a_statement_ends_at_its_line_and_that_line_end_is_not_a_space() {
    // What the claim is about, seen on the page and not in the model.
    assert_eq!(svg_of("א#let ב = []\nג"), svg_of("אג"));
    assert_ne!(svg_of("א#let ב = []\nג"), svg_of("א ג"));
    assert_eq!(svg_of("א#let ב = [];\nג"), svg_of("א ג"));

    for body in [
        "א#let ב = []\nג",
        "א#let ב = [];\nג",
        "א#let ב = []; ג",
        "א#let ב = [];ג",
        "א #let ב = []\nג",
        "א#set text(size: 14pt)\nג",
        "א#show \"ג\": [ד]\nג",
        // The end of a body counts: a note that ends in a statement's line end
        // does not end in a space.
        "א#הערה[ב#set text(size: 8pt)\n]ג",
        "א#הערה[ב#set text(size: 8pt);\n]ג",
        // What follows may have to start a line, and a `;` would not let it.
        "#let ב = []\n= ג",
        "#let ב = []\n- ג\n- ד",
        "א#let ב = []\n#let ג = []\nד",
        // White space, and a comment, may stand before the `;`.
        "א#let ב = [] ;ג",
        "א#set text(size: 14pt) ; ג",
        "א#let ב = [] /* למה */;ג",
        "א#let ב = [] /* למה */ ;ג",
        "א#let ב = [] /* למה */ /* כך */; ג",
        "א#let ב = [] /* למה */\nג",
        "א#let ב = [] // למה\nג",
        // A line end is not a `;`: this one is a character.
        "א#let ב = [] \n;ג",
    ] {
        reads_back(body, body);
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }

    // In the model the line end belongs to the statement, as its `;` does.
    let flow = model::lower("א#let ב = []\nג");
    let gaps: Vec<Gap> = flow.blocks.iter().map(|b| b.gap).collect();
    assert_eq!(gaps, [Gap::None, Gap::None, Gap::None]);
    assert_eq!(flow.blocks[1].span, model::Span { from: 2, to: 15 });
    let BlockKind::Raw(statement) = &flow.blocks[1].kind else {
        panic!("not a statement: {flow:#?}");
    };
    assert_eq!(statement.source, "#let ב = []");
    assert_eq!(statement.shape, RawShape::Statement);
    // So does white space before the `;`, with the `;`.
    let spaced = "#let ב = [] ;";
    assert_eq!(model::lower(spaced).blocks[0].span.to, spaced.len());
    // After a `;` it is a space again.
    assert_eq!(model::lower("א#let ב = [];\nג").blocks[2].gap, Gap::Space);
    // A comment before the `;` is kept, and the `;` it no longer needs is not.
    assert_eq!(
        emit(&model::lower("#let ב = [] /* למה */;ג")),
        "#let ב = []\n/* למה */ג"
    );
}

/// A comment is not text: it does not end the start of a line, and it does
/// not start one. Typst's line markup — `=`, `-`, `+`, `/` — is read by where
/// the line starts, so each of these moved a character into or out of markup.
#[test]
fn a_comment_does_not_start_a_line_and_does_not_end_one() {
    for body in [
        // After a comment a line is still at its start.
        r"/**/\= א",
        r"/**/\- א",
        r"/**/\+ א",
        r"/* א */ \= ב",
        r"#הערה[/**/\= א]",
        "/**/= א",
        "ב\n/**/= א",
        "ב\n/**/ /**/- א",
        "5\n/**// מונח: הגדרה",
        // An item takes in the lines after it that start past its marker, and
        // what starts a line is what comes after a comment, where it stands.
        "- א\n/**/\nב",
        "- א\n\n/**/\nב",
        "-\n/**/\nב",
        "= א\n/**/\nב",
        // Comments after an item on its line are that line's.
        "- /**/\nב",
        "+ /**/\rב",
        "-/**/\nב",
        "- א /**/\nב",
        "= א /**/\nב",
        "- א // למה\nב",
        "#הערה[- /**/]",
        "#הערה[+ // למה\n]",
        "#רשימה(פריט[- /**/], פריט[ב])",
    ] {
        reads_back(body, body);
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }
    // The item did not take the next line in, written back.
    let written = emit(&model::lower("- א\n/**/\nב"));
    assert_eq!(svg_of(&written), svg_of("- א\n\nב"));
    assert_ne!(svg_of(&written), svg_of("- א\n  ב"));
}

fn kept_whole(body: &str) -> Option<RawWhy> {
    match model::lower(body).blocks.as_slice() {
        [Block {
            kind: BlockKind::Raw(raw),
            ..
        }] if raw.shape == RawShape::Whole => {
            assert_eq!(raw.source, body);
            Some(raw.why.clone())
        }
        _ => None,
    }
}

/// An item's marker is measured from the start of its line. In the middle of
/// one — `#fnote[- א` — it stands after text the model writes in its own
/// spelling, and `#הערה[- א` is one column shorter: a line indented between
/// the two changes sides.
#[test]
fn an_item_measured_from_the_middle_of_a_line_is_kept_whole() {
    let why = RawWhy::Markup("an item measured from the middle of a line");
    for body in [
        // Seven columns in, and a line indented by exactly seven.
        "#fnote[- א\n       ב]",
        "#fnote[- א\n  ב]",
        "ג #הערה_ב[+ א\n     ב]",
        "#רשימה(פריט[/ מונח: א\n      ב])",
        "#הדגשה[ג] #sthrough[ד] #x[- א\n  ב]",
        "/**/ - א\n      ב",
        "#הערה[- א\n\n  ב]",
        "#הערה[- א\n/**/ ב]",
        // Against a comment there is no white space to make a line end of.
        "     -\n/**/א",
        "  - ב\n/*\n*/א",
    ] {
        assert_eq!(kept_whole(body), Some(why.clone()), "{body}");
        assert_eq!(emit(&model::lower(body)), body);
    }
    // The pages that would have differed: one column decides whose line it is.
    assert_ne!(
        svg_of("#fnote[- א\n       ב]"),
        svg_of("#הערה[- א\n       ב]")
    );

    // Where the next line starts in column 0 nothing can change sides, and
    // where the marker starts its own line it is written starting its line.
    for body in [
        "#fnote[- א]\nב",
        "#fnote[- א\nב]",
        "#fnote[- א\n\nב]",
        "#fnote[\n  - א\n    ב\n  ג\n]",
        "  - א\n    ב\n   ג\nד",
        "#רשימה(\n  פריט[- א],\n  פריט[ב],\n)",
    ] {
        assert_eq!(kept_whole(body), None, "{body}");
        reads_back(body, body);
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }

    // A `]` that closes nothing ends the line markup before it, and is a
    // character beside it; escaped, it would be inside.
    let stray = "[\n- א]\n\nב";
    assert_eq!(
        kept_whole(stray),
        Some(RawWhy::Markup("a line ended by a ] that closes nothing"))
    );
}

/// Typst is not the only reader of a body: before layout the engine reads the
/// page-foot reserve and the body bands off the text, and it matches text. A
/// value Typst reads the same and that reader does not is a different page.
#[test]
fn what_the_engine_reads_off_the_text_is_written_back_as_it_was() {
    let argument = |what: &str| RawWhy::Argument {
        command: "ערוץ".to_string(),
        what: what.to_string(),
    };
    let note = "\nא#הערה(ערוץ: \"ע\")[ב] ג";
    for (declaration, why) in [
        // `("רגל")` is `"רגל"` to Typst. The reserve reads the parentheses.
        (
            "#ערוץ(\"ע\", מיקום: (\"רגל\"))",
            argument("מיקום is not a plain value"),
        ),
        (
            "#ערוץ(\"ע\", גובה: (5cm))",
            argument("גובה is not a plain value"),
        ),
        // `\u{5d2}` is `ג` to Typst. The reserve reads the escape.
        (
            "#ערוץ(\"ע\", מיקום: \"ר\\u{5d2}ל\")",
            argument("מיקום is not a plain value"),
        ),
        (
            "#ערוץ(\"\\u{5e2}\")",
            argument("its name is not a quoted name"),
        ),
        // The reserve takes the name from before the first comma.
        (
            "#ערוץ(מיקום: \"רגל\", \"ע\")",
            argument("its name is not written first"),
        ),
    ] {
        let body = format!("{declaration}{note}");
        let census = Census::of(&reads_back(&body, &body));
        assert_eq!(census.raw.get(&why), Some(&1), "{body}: {:?}", census.raw);
        assert_eq!(census.typed.get("channel declaration"), None, "{body}");
        assert_eq!(census.typed.get("note"), Some(&1), "{body}");
        same_pages(&body, &body, &DocConfig::default(), &Assets::default());
    }
    // The page that would have differed.
    assert_ne!(
        svg_of(&format!("#ערוץ(\"ע\", מיקום: (\"רגל\")){note}")),
        svg_of(&format!("#ערוץ(\"ע\", מיקום: \"רגל\"){note}"))
    );

    // A quoted name written the way the model writes one is a name.
    for body in ["#ערוץ(\"א \\\"ב\\\" \\\\\")", "#סמן(\"א\\\\ב\")"] {
        assert_eq!(Census::of(&reads_back(body, body)).raw_nodes(), 0, "{body}");
    }
    // A number that is not one is not a literal: `1e400pt` is infinite.
    for body in [
        "#ערוץ(\"ע\", גובה: 1e400pt)",
        "#ערוץ(\"ע\", הקטנה_מזערית: 1e400)",
    ] {
        let census = Census::of(&reads_back(body, body));
        assert_eq!(census.typed.get("channel declaration"), None, "{body}");
        assert_eq!(census.raw_nodes(), 1, "{body}");
    }

    // And whatever else that reader matches: here prose it takes for a setting
    // once the escape in it is gone. Nothing of such a body is rewritten.
    let prose = "kind: \\pageband ב";
    assert_eq!(kept_whole(prose), Some(RawWhy::Measured));
    same_pages(prose, prose, &DocConfig::default(), &Assets::default());
    assert_eq!(kept_whole("kind: pageband ב"), None);
    assert_eq!(kept_whole("סוג: \\pageband ב"), Some(RawWhy::Measured));
}

// -------------------------------------------------------- generated documents

fn generated_assets() -> Assets {
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><circle cx="30" cy="30" r="24" fill="#335"/></svg>"##;
    Assets {
        files: vec![Asset {
            name: "d.svg".to_string(),
            bytes: svg.as_bytes().to_vec().into(),
        }],
        fonts: Vec::new(),
    }
}

/// xorshift: small, seeded, and the same on every machine.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.below(items.len())]
    }
    fn chance(&mut self, pct: usize) -> bool {
        self.below(100) < pct
    }
}

/// Prose, with everything in it that Typst reads as something else somewhere.
#[rustfmt::skip]
const WORDS: &[&str] = &[
    "בראשית",
    "ברא",
    "אלקים",
    "את",
    "השמים",
    "word",
    "Text",
    "a",
    "x",
    "12",
    "5",
    "3.5",
    "רש\"י",
    "ע'",
    "it's",
    "\"quoted\"",
    "'q'",
    "--",
    "---",
    "-",
    "...",
    "..",
    ".",
    ",",
    ":",
    ";",
    "!",
    "?",
    "-?",
    "5-3",
    "-5",
    "א-ב",
    "א--ב",
    "1.",
    "12.",
    "1)",
    "=",
    "==",
    "+",
    "/",
    "(",
    ")",
    "(א)",
    "[ב]",
    "~",
    "א~ב",
    "\\*",
    "\\_",
    "\\#",
    "\\$",
    "\\@",
    "\\<",
    "\\>",
    "\\[",
    "\\]",
    "\\\\",
    "\\~",
    "\\`",
    "\\/",
    "\\-",
    "\\=",
    "\\+",
    "\\.",
    "\\;",
    "\\(",
    "\\u{20}",
    "\\u{5d0}",
    "\\u{a0}",
    "\\ ",
    "\\\"",
    "\\'",
    "a.b",
    "e.g.",
    "http:",
    "www",
    "=>",
    "->",
    "!=",
    ">=",
    ">>",
    "|",
    "&",
    "%",
    "^",
    "{",
    "}",
    "a_b",
    "2*3",
    "בְּרֵא",
    "\u{200f}",
    "\u{5be}",
    "א\u{5be}ב",
    "-\u{2d}",
    "\u{2014}",
    "\u{a0}",
    "\t",
    "0x2",
    "1e5",
    "/**/",
    "/* c */",
    "/*\n*/",
    "١٢",
    "-١",
];
/// What stands between two things.
const SEPS: &[&str] = &[
    " ", " ", " ", " ", "", "", "\n", "\n\n", "  ", " \n", "\n  ", "\n\n\n", "\t", " \n \n ",
    "\r\n",
];
#[rustfmt::skip]
const MARKS: &[&str] = &[
    "הדגשה",
    "נטוי",
    "קו_תחתון",
    "קו_חוצה",
    "סימון",
    "עילי",
    "תחתי",
    "רברבתי",
    "bold",
    "italic",
    "uline",
    "sthrough",
    "mark",
    "sup",
    "sub_",
    "scaps",
];
/// What the model keeps verbatim, in a line.
#[rustfmt::skip]
const RAW_INLINE: &[&str] = &[
    "$x^2$",
    "`קוד`",
    "\\\n",
    "\\ ",
    "#מעבר_שורה",
    "#v(2pt)",
    "#h(1em)",
    "#[גוש]",
    "#{1+1}",
    "#text(red)[אדום]",
    "#שלי",
    "#שלי;",
    "#(1+2)",
    "#\"מחרוזת\"",
    "#if true [כן] else [לא]",
    "#context text.lang",
    "https://example.com/a",
    "#emph[]",
    "#strong[x]",
    "#box[ב]",
    "#3",
    "#none",
    "#lorem(4)",
    "/* c */",
    "// c\n",
    "#הערה[- א\n  ב]",
    "#fnote[- א\n        ב]",
    "#fnote[- א]",
    "#הדגשה[= א]",
    "#x[- א\n     ב]",
    "#הערה[+ א\n\nב]",
    "#let ו = 4;",
    "#set text(11pt);",
    "#linebreak()",
    "#הערה_ב[ב]",
    "#smallcaps[x]",
];
/// What the model keeps verbatim, on a line of its own.
#[rustfmt::skip]
const RAW_LINE: &[&str] = &[
    "= כותרת",
    "== כותרת שניה",
    "- א /**/",
    "+ /**/",
    "-",
    "#let ג = 1 ;",
    "#let ד = 2 /* c */;",
    "#set text(size: 10pt) // c",
    "#let ה = 3;",
    "- א\n     ב\n  ג",
    "  - א\n    ב\n   ג",
    "/ מ: ה\n  עוד",
    "= א /**/",
    "1. א",
    "/**/ - א\n   ב",
    "- פריט",
    "+ פריט",
    "/ מונח: הגדרה",
    "- א\n- ב",
    "- א\n  - ב",
    "+ א\n  המשך",
    "#set text(size: 11pt)",
    "#let ב = [ג]",
    "#show \"qq\": [QQ]",
    "#set par(leading: 0.7em)",
    "#מעבר_עמוד",
    "#קו_מפריד",
    "#align(center)[מרכז]",
    "#block[גוש]",
    "#v(1em)",
];
#[rustfmt::skip]
const OPTS: &[&str] = &[
    "",
    "",
    "",
    "(ערוץ: \"ביאור\")",
    "(ערוץ: \"שער\")",
    "(אזור: \"מקורות\")",
    "(שם: \"נ1\")",
    "(ערוץ: \"ביאור\", שם: \"נ2\")",
];

fn inline(r: &mut Rng, depth: usize, out: &mut String) {
    let roll = r.below(100);
    if roll < 55 || depth > 3 {
        out.push_str(r.pick(WORDS));
    } else if roll < 68 {
        out.push('#');
        out.push_str(r.pick(MARKS));
        if r.chance(8) {
            out.push_str("()");
        }
        out.push('[');
        let n = 1 + r.below(3);
        run(r, depth + 1, n, false, out);
        out.push(']');
    } else if roll < 80 {
        out.push('#');
        let en = r.chance(30);
        out.push_str(if en { "fnote" } else { "הערה" });
        if en {
            out.push_str(r.pick(&[
                "",
                "",
                "(channel: \"ביאור\")",
                "(region: \"מקורות\")",
                "(name: \"נ3\", channel: \"שער\")",
            ]));
        } else {
            out.push_str(r.pick(OPTS));
        }
        out.push('[');
        let n = 1 + r.below(4);
        run(r, depth + 1, n, true, out);
        out.push(']');
    } else if roll < 84 {
        out.push_str(r.pick(&[
            "#סמן(\"ע\")",
            "#anchor(\"ע\")",
            "#הפניה(\"ע0\")",
            "#xref(\"ע0\")",
            "#הפניה((\"ע0\"))",
        ]));
    } else if roll < 87 {
        out.push_str(r.pick(&[
            "#תמונה(\"d.svg\", רוחב: 20%)",
            "#img(\"d.svg\", width: 2cm)",
            "#תמונה(\"d.svg\")",
            "#תמונה(\"d.svg\", רוחב: 1.50cm)",
        ]));
    } else {
        out.push_str(r.pick(RAW_INLINE));
    }
}

fn block(r: &mut Rng, depth: usize, out: &mut String) {
    match r.below(16) {
        0 | 1 => {
            out.push('#');
            out.push_str(r.pick(&[
                "כותרת1",
                "כותרת2",
                "כותרת3",
                "h1",
                "h2",
                "h4",
                "כותרת(רמה: 2)",
                "hlevel(level: 3)",
                "כותרת",
                "כותרת2(בתוכן: false)",
                "כותרת(רמה: 7)",
            ]));
            out.push('[');
            let n = 1 + r.below(3);
            run(r, depth + 1, n, false, out);
            out.push(']');
        }
        2 | 3 => {
            let en = r.chance(30);
            out.push('#');
            out.push_str(if en {
                r.pick(&["bullets", "numbered", "henum"])
            } else {
                r.pick(&["רשימה", "ממוספרת", "ממוספרת_עברית"])
            });
            out.push('(');
            if r.chance(15) {
                out.push_str(if en { "start: 3, " } else { "התחלה: 2, " });
            }
            for i in 0..1 + r.below(3) {
                if i > 0 {
                    out.push_str(r.pick(&[", ", ",", ",\n  "]));
                }
                out.push_str(if en { "item[" } else { "פריט[" });
                let n = 1 + r.below(3);
                run(r, depth + 1, n, depth < 2, out);
                out.push(']');
            }
            out.push_str(r.pick(&[")", ",)", ",\n)"]));
        }
        4 => out.push_str(r.pick(&[
            "#ערוץ(\"נוסף\", מיקום: \"רגל\")",
            "#channel(\"נוסף\", placement: \"foot\", height: 2cm)",
            "#אזור(\"עוד\", מיקום: \"סוף\")",
            "#region(\"עוד\", placement: \"document\", כותרת: [עוד *מקורות*])",
        ])),
        5 => out.push_str(r.pick(&["#הצג_אזור(\"מקורות\")", "#show_region(\"מקורות\")"])),
        6 => {
            // A channel with settings in assorted spellings, then a note on it.
            let n = r.below(1000);
            out.push_str(&format!("#{}(\"ע{n}\"", r.pick(&["ערוץ", "channel"])));
            for _ in 0..r.below(5) {
                out.push_str(r.pick(&[", ", ",", " , "]));
                out.push_str(r.pick(&[
                    "גובה: 2.50cm",
                    "גובה: (3cm)",
                    "גובה: 1e1mm",
                    "גובה: 10%",
                    "גובה: 0x2 * 1cm",
                    "גובה: 1.5cm + 1pt",
                    "טורים: 0x2",
                    "טורים: 2",
                    "טורים: (2)",
                    "מספור: \"א\"",
                    "מספור: \"1\"",
                    "מספור: \"(1)\"",
                    "שומר_מקום: true",
                    "שומר_מקום: false",
                    "גלישה: (\"דחיסה\", \"הקטנה\")",
                    "גלישה: (\"דחיסה\",)",
                    "הקטנה_מזערית: 0.8",
                    "הקטנה_מזערית: 0.80",
                    "הקטנה_מזערית: 8e-1",
                    "הקטנה_מזערית: .8",
                    "מיקום: \"רגל\"",
                    "מיקום: \"foot\"",
                    "מיקום: \"סוף\"",
                    "מיקום: \"document\"",
                    "מיקום: \"צד\"",
                    "מיקום: \"side\"",
                    "מיקום: \"למעלה\"",
                    "מיקום: \"סוף_מדור\"",
                    "מיקום: \"section\"",
                    "מיקום: \"גוף\"",
                    "מיקום: (\"רגל\")",
                    "placement: \"foot\"",
                    "height: 2cm",
                    "columns: 2",
                    "מקור: \"ביאור\"",
                    "source: \"ביאור\"",
                    "מיקום: \"ר\\u{5d2}ל\"",
                    "מיקום: \"nowhere\"",
                    "גובה: auto",
                    "גובה: none",
                    "/* c */ טורים: 2",
                ]));
            }
            out.push_str(r.pick(&[")", ",)", " )", ");"]));
            out.push_str(&format!("\nמלה#הערה(ערוץ: \"ע{n}\")[הערה על ע{n}.] ועוד"));
        }
        7 => {
            let en = r.chance(40);
            out.push_str(&format!(
                "#{}(\"א{}\"",
                if en { "region" } else { "אזור" },
                r.below(1000)
            ));
            for _ in 0..r.below(4) {
                out.push_str(", ");
                out.push_str(r.pick(&[
                    "מיקום: \"סוף\"",
                    "מיקום: \"document\"",
                    "מיקום: \"סוף_מדור\"",
                    "כותרת: [ב #הדגשה[ג]]",
                    "כותרת: [= ד]",
                    "כותרת: [ה\n\nו]",
                    "כותרת: none",
                    "גובה: (3cm)",
                    "גובה: 4.0cm",
                    "פריסה: none",
                    "גלישה: (\"דחיסה\",)",
                    "כותרת: \"מחרוזת \\\"מצוטטת\\\" \\\\ \\n \\t \\u{5d0}\"",
                    "כותרת: [#let ז = 1\nח]",
                    "כותרת: [ט // c\n]",
                ]));
            }
            out.push(')');
        }
        8 => {
            out.push('#');
            out.push_str(r.pick(&["ממוספרת", "numbered", "רשימה", "ממוספרת_עברית"]));
            out.push('(');
            for _ in 0..r.below(3) {
                out.push_str(r.pick(&[
                    "מספור: \"1.א.\"",
                    "הזחה: 1.5em",
                    "הידוק: auto",
                    "הידוק: true",
                    "התחלה: 3",
                    "start: 0x3",
                    "indent: 2.0em",
                    "הזחה: 15e-1em",
                ]));
                out.push_str(", ");
            }
            let items = 1 + r.below(3);
            for _ in 0..items {
                let (open, close) = [
                    ("פריט[", "]"),
                    ("item[", "]"),
                    ("פריט([", "])"),
                    ("פריט [", "]"),
                ][r.below(4)];
                out.push_str(open);
                let n = 1 + r.below(3);
                run(r, depth + 2, n, false, out);
                out.push_str(close);
                out.push_str(", ");
            }
            out.push(')');
        }
        9 => {
            // Text soup: characters straight from the keyboard.
            const SOUP: &[&str] = &[
                "א", "ב", "a", "b", "1", "2", " ", " ", " ", "\n", ".", ",", ":", ";", "!", "?",
                "-", "-", "–", "—", "=", "+", "/", "(", ")", "'", "\"", "~", "^", "%", "&", "|",
                "{", "}", ">", "\\", "\u{200f}", "״", "׳", "־", "\\*", "\\_", "\\#", "\\$", "\\@",
                "\\<", "\\[", "\\]", "\\`", "*x*", "$x$", "#שלי", "/**/", ".", ".", "-", "1.",
                "\t",
            ];
            for _ in 0..3 + r.below(14) {
                out.push_str(r.pick(SOUP));
            }
        }
        _ => out.push_str(r.pick(RAW_LINE)),
    }
}

/// `n` things with separators. `blocks` allows block-level things.
fn run(r: &mut Rng, depth: usize, n: usize, blocks: bool, out: &mut String) {
    if r.chance(12) {
        out.push_str(r.pick(SEPS));
    }
    for i in 0..n {
        if i > 0 {
            let sep = r.pick(SEPS);
            if !blocks && sep.matches('\n').count() >= 2 {
                out.push(' ');
            } else {
                out.push_str(sep);
            }
        }
        if blocks && r.chance(18) {
            if !out.ends_with('\n') && !out.ends_with('[') && r.chance(85) {
                out.push('\n');
            }
            block(r, depth, out);
            if r.chance(85) {
                out.push('\n');
            }
        } else {
            inline(r, depth, out);
        }
    }
    if r.chance(12) {
        out.push_str(r.pick(SEPS));
    }
}

const HEAD: &str = "#ערוץ(\"ביאור\", מיקום: \"רגל\")\n#ערוץ(\"שער\", מקור: \"ביאור\", מיקום: \"סוף\")\n#אזור(\"מקורות\", מיקום: \"סוף\")\n#let שלי = [שלי]\n#סמן(\"ע0\")\n\n";

/// One generated body. The same seed is the same body, always.
fn generate(seed: u64) -> String {
    let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    for _ in 0..8 {
        r.next();
    }
    let mut body = HEAD.to_string();
    for _ in 0..2 + r.below(5) {
        let n = 1 + r.below(6);
        run(&mut r, 0, n, true, &mut body);
        body.push_str(r.pick(&["\n\n", "\n\n", "\n", " ", ""]));
    }
    body
}

/// How many generated bodies the sweep reads.
const GENERATED: u64 = 400;

/// Bodies nobody wrote: the typed commands in both spellings, prose made of
/// the characters Typst reads as something else, and raw Typst between them,
/// put together by a seeded generator. Every defect the tests above name was
/// found by this and not by the documents that ship, which do not put a
/// comment before a list marker.
/// How many threads one of the large sweeps uses.
///
/// The sweeps are hundreds of independent layouts; running them one after the
/// next left a single test on one core for most of a minute. A small pool
/// keeps the rest of the test binary's own parallel tests a share of the box.
fn test_workers() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
}

#[test]
fn generated_documents_are_the_same_pages_written_from_the_model() {
    let (cfg, assets) = (DocConfig::default(), generated_assets());
    let workers = test_workers();
    let (compared, taken_apart): (usize, usize) = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|first| {
                let cfg = &cfg;
                let assets = &assets;
                scope.spawn(move || {
                    let (mut compared, mut taken_apart) = (0, 0);
                    for seed in (first as u64..GENERATED).step_by(workers) {
                        let body = generate(seed);
                        let what = format!("generated document {seed}:
{body}
");
                        let flow = reads_back(&what, &body);
                        // A panic in the PDF writer is a refusal, and has to be one both ways.
                        let pages = std::panic::catch_unwind(|| {
                            same_pages_or_refused_alike(&what, &body, cfg, assets)
                        });
                        match pages {
                            Ok(true) => {
                                compared += 1;
                                let whole = matches!(
                                    flow.blocks.as_slice(),
                                    [Block { kind: BlockKind::Raw(raw), .. }] if raw.shape == RawShape::Whole
                                );
                                if !whole {
                                    taken_apart += 1;
                                }
                            }
                            Ok(false) => {}
                            Err(panic) => {
                                let said = panic
                                    .downcast_ref::<String>()
                                    .map(String::as_str)
                                    .or_else(|| panic.downcast_ref::<&str>().copied())
                                    .unwrap_or("");
                                assert!(!said.contains("generated document"), "{said}");
                            }
                        }
                    }
                    (compared, taken_apart)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| match h.join() {
                Ok(v) => v,
                Err(payload) => std::panic::resume_unwind(payload),
            })
            .fold((0, 0), |(c, t), (dc, dt)| (c + dc, t + dt))
    });
    // The sweep is worth what it compared: bodies that compile, and that the
    // model took apart rather than kept whole.
    assert!(
        taken_apart >= 120,
        "{compared} of {GENERATED} compiled and only {taken_apart} were taken apart"
    );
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

// ------------------------------------------------------------- escape blocks

/// An escape block is another engine's source, read as that engine is to read
/// it — and on Typst it prints nothing, so the page is the page without it.
#[test]
fn an_escape_block_is_the_other_engines_source() {
    use ksav_engine::model::{Engine, Foreign};
    let foreign = |body: &str| -> Vec<Foreign> {
        paragraph(&reads_back(body, body))
            .iter()
            .filter_map(|i| match i {
                Inline::Foreign(f) => Some(f.clone()),
                _ => None,
            })
            .collect()
    };
    for (body, engine, source) in [
        (
            "x #לטך(\"\\\\footnoteB{a}\") y",
            Engine::Latex,
            "\\footnoteB{a}",
        ),
        ("x #latex(`\\hfill`) y", Engine::Latex, "\\hfill"),
        (
            "#לטך(```latex\n  \\begin{pairs}\n  \\end{pairs}\n  ```)",
            Engine::Latex,
            "\\begin{pairs}\n\\end{pairs}",
        ),
        (
            "#קונטקסט[ ```\\note[b1]``` ]",
            Engine::Context,
            "\\note[b1]",
        ),
    ] {
        assert_eq!(
            foreign(body),
            vec![Foreign {
                engine,
                source: source.to_string()
            }],
            "{body}"
        );
        let cfg = DocConfig::default();
        same_pages(body, &format!("טקסט {body} טקסט"), &cfg, &Assets::default());
        let census = Census::of(&model::lower(body));
        assert_eq!(census.raw_nodes(), 0, "{body}: {:?}", census.raw);
    }
}

/// Markup is not source: `[\x]` would reach the other engine as `x`. The model
/// keeps it unread, and Typst stops on it rather than printing nothing.
#[test]
fn an_escape_block_of_markup_is_refused() {
    for body in [
        "#לטך[\\textbf{x}]",
        "#latex(\"a\", \"b\")",
        "#לטך(מקור: \"x\")",
    ] {
        let flow = model::lower(body);
        assert_eq!(Census::of(&flow).raw_nodes(), 1, "{body} was typed");
    }
    assert!(try_pages(
        "#לטך[\\textbf{x}]",
        &DocConfig::default(),
        &Assets::default()
    )
    .is_none());
    assert!(try_pages("#לטך[*x*]", &DocConfig::default(), &Assets::default()).is_none());
}

// ------------------------------------------------------------- other commands

/// Every prelude command the model has no node of its own for is a call: its
/// name and its plain arguments, written back as they came.
#[test]
fn a_prelude_command_is_a_call() {
    use ksav_engine::model::{Args, Call, Value};
    let call = |body: &str| -> Vec<Call> {
        paragraph(&reads_back(body, body))
            .iter()
            .filter_map(|i| match i {
                Inline::Call(c) => Some(c.clone()),
                _ => None,
            })
            .collect()
    };
    assert_eq!(
        call("א #קו_מפריד ב"),
        vec![Call {
            command: ksav_engine::model::Command::Vocab("קו_מפריד"),
            args: None
        }]
    );
    // The English spelling is the same command.
    assert_eq!(call("א #hrule ב"), call("א #קו_מפריד ב"));
    let centred = call("#מרכז[א *ב*]");
    assert_eq!(centred.len(), 1);
    assert!(matches!(
        centred[0].args.as_ref().map(|a| a.positional.as_slice()),
        Some([Value::Content(_)])
    ));
    assert!(matches!(
        call("א #מרווח(מידה: 1em) ב")[0].args.as_ref(),
        Some(Args { positional, named }) if positional.is_empty()
            && matches!(named.as_slice(), [o] if matches!(o.value, Value::Measure(_)))
    ));
    let cfg = DocConfig::default();
    let assets = Assets::default();
    for body in [
        "א #קו_מפריד ב",
        "א #קו_מפריד, ב",
        "#משמאל_לימין[054-123-4567] -1 א-1",
        "#מרכז[א]",
        "#שער[ספר]\n#תת_שער[חלק]",
        "א #מרווח(מידה: 2em) ב",
        "#מקור[בראשית ברא]",
    ] {
        let flow = reads_back(body, body);
        let census = Census::of(&flow);
        assert_eq!(census.raw_nodes(), 0, "{body}: {:?}", census.raw);
        assert!(census.typed.contains_key("command"), "{body}");
        same_pages(body, &format!("טקסט\n\n{body}\n\nטקסט"), &cfg, &assets);
    }
}

/// A call written from the model reads back as the same call, whatever comes
/// after its name.
#[test]
fn a_bare_command_keeps_its_end() {
    for body in [
        "א #קו_מפריד-ב",
        "א #קו_מפריד.ב",
        "א #קו_מפריד(ב",
        "א #קו_מפריד[ב",
        "א #קו_מפריד;ב",
        "א #קו_מפריד ב",
    ] {
        let flow = model::lower(body);
        let written = emit(&flow);
        assert_eq!(model::lower(&written), flow, "{body} → {written}");
    }
}

/// An argument the model cannot hold as a value keeps the whole call Typst.
#[test]
fn a_command_with_an_evaluated_argument_is_not_typed() {
    for body in ["#מרווח(מידה: 1em + 2pt)", "#מרכז(x)[א]", "#טבלה(1 + 2)"] {
        let census = Census::of(&model::lower(body));
        assert_eq!(census.raw_nodes(), 1, "{body} was typed");
        assert_eq!(census.typed.get("command"), None, "{body}");
    }
}

/// A table's argument list is cells, not an ordinary call (#380), and a
/// command written as an argument to a plain prelude call is still a value.
#[test]
fn a_command_as_an_argument_is_typed() {
    use ksav_engine::model::Value;
    let body = "#טבלה(עמודות: 2, תא[א], כותרת_תא[ב], מיזוג(2)[ג])";
    let flow = model::lower(body);
    let census = Census::of(&flow);
    assert_eq!(census.raw_nodes(), 0, "{body}");
    assert_eq!(census.typed.get("table"), Some(&1), "{body}");
    let BlockKind::Table(table) = &flow.blocks[0].kind else {
        panic!("{flow:?}")
    };
    assert_eq!(table.columns, 2, "{body}");
    assert_eq!(table.rows.len(), 2, "{body}");
    assert_eq!(
        table.rows[0][0].body.blocks.len(),
        1,
        "{:?}",
        table.rows[0][0]
    );
    assert!(table.rows[0][1].header, "{:?}", table.rows[0][1]);
    assert_eq!(table.rows[1][0].span, 2, "{:?}", table.rows[1][0]);

    // The shape the palette inserts: a column track list, not a count.
    let body =
        "#טבלה(עמודות: (1fr, 1fr),\n  כותרת_תא[א], כותרת_תא[],\n  תא[], תא[],\n  תא[], תא[],\n)";
    let flow = model::lower(body);
    let census = Census::of(&flow);
    assert_eq!(census.raw_nodes(), 0, "{body}");
    assert_eq!(census.typed.get("table"), Some(&1), "{body}");
    let BlockKind::Table(table) = &flow.blocks[0].kind else {
        panic!("{flow:?}")
    };
    assert_eq!(table.columns, 2, "{body}");
    assert_eq!(table.rows.len(), 3, "{body}");
    assert!(table.rows[0][0].header, "{:?}", table.rows[0][0]);

    let body = "#צבע(קו_מפריד)[א]";
    let flow = model::lower(body);
    let census = Census::of(&flow);
    assert_eq!(census.raw_nodes(), 0, "{body}");
    assert_eq!(census.typed.get("command"), Some(&2), "{body}");
    let BlockKind::Paragraph(inlines) = &flow.blocks[0].kind else {
        panic!("{flow:?}")
    };
    let Inline::Call(call) = &inlines[0] else {
        panic!("{inlines:?}")
    };
    let positional = &call.args.as_ref().unwrap().positional;
    assert!(
        matches!(&positional[..], [Value::Inline(_), Value::Content(_)]),
        "{positional:?}"
    );
    reads_back(body, body);
}

/// An escape block or a command among list items is a list entry of its own,
/// and the list is still a list (#265).
#[test]
fn a_list_holds_what_is_not_an_item() {
    use ksav_engine::model::ListEntry;
    let body = "#רשימה(\n  פריט[א],\n  לטך(\"\\\\hfill\"),\n  קו_מפריד,\n  פריט[ב],\n)";
    let flow = reads_back(body, body);
    let census = Census::of(&flow);
    assert_eq!(census.raw_nodes(), 0, "{:?}", census.raw);
    let BlockKind::List(list) = &flow.blocks[0].kind else {
        panic!("not a list: {flow:?}");
    };
    assert!(matches!(
        list.items.as_slice(),
        [
            ListEntry::Item(_),
            ListEntry::Other(Inline::Foreign(_)),
            ListEntry::Other(Inline::Call(_)),
            ListEntry::Item(_),
        ]
    ));
    same_pages(
        "a list with an escape block",
        body,
        &DocConfig::default(),
        &Assets::default(),
    );
}

/// Typst's own `*strong*` and `_emph_` markup is a mark, written back as
/// markup where markup reads back as it, and as the function where a
/// delimiter would be a character of a word or would close an outer one.
#[test]
fn strong_and_emphasis_markup_are_marks() {
    use ksav_engine::model::{Mark, Marked};
    let marks = |body: &str| -> Vec<Mark> {
        paragraph(&reads_back(body, body))
            .iter()
            .filter_map(|i| match i {
                Inline::Marked(Marked { mark, .. }) => Some(*mark),
                _ => None,
            })
            .collect()
    };
    assert_eq!(marks("א *ב* ג"), vec![Mark::Strong]);
    assert_eq!(marks("a _b_ c"), vec![Mark::Emphasis]);
    let cfg = DocConfig::default();
    let assets = Assets::default();
    for body in [
        "א *ב* ג",
        "a _b_ c",
        "*א _ב_ ג*",
        "*א #strong[ב] ג*",
        "#strong[א]ב",
        "א#strong[ב]",
        "*א #הערה[*ב*] ג*",
        "*א // הערה\n ב*",
    ] {
        let flow = reads_back(body, body);
        let census = Census::of(&flow);
        assert_eq!(census.raw_nodes(), 0, "{body}: {:?}", census.raw);
        same_pages(body, &format!("טקסט\n\n{body}\n\nטקסט"), &cfg, &assets);
    }
    // Model edits can put a mark where its delimiter would not read back.
    let doc = |inlines: Vec<Inline>| {
        let mut flow = model::lower("א");
        flow.blocks[0].kind = BlockKind::Paragraph(inlines);
        flow
    };
    let strong = |text: &str| {
        Inline::Marked(Marked {
            mark: Mark::Strong,
            options: Vec::new(),
            body: vec![Inline::Text(text.to_string())],
        })
    };
    for inlines in [
        vec![
            Inline::Text("א".into()),
            strong("ב"),
            Inline::Text("ג".into()),
        ],
        vec![strong("ב"), strong("ג")],
    ] {
        let flow = doc(inlines);
        let written = emit(&flow);
        assert_eq!(
            paragraph(&model::lower(&written)),
            paragraph(&flow),
            "{written}"
        );
    }
}

/// Every public function of the prelude is a call, not only the palette's.
#[test]
fn every_prelude_function_is_a_call() {
    for body in [
        "#רשימת_הגדרות(הגדרה[מונח][פירוש], הגדרה[עוד][ועוד])",
        "#מראה_מקומות(כותרת: [מראי המקומות])",
    ] {
        let flow = reads_back(body, body);
        let census = Census::of(&flow);
        assert_eq!(census.raw_nodes(), 0, "{body}: {:?}", census.raw);
        same_pages(body, body, &DocConfig::default(), &Assets::default());
    }
}

/// A top-level `#let` of a function with plain parameters is a definition
/// the model holds, and calls after it are typed; Typst gets it back as
/// written.
#[test]
fn a_documents_own_command_is_a_definition_and_its_calls_are_typed() {
    use ksav_engine::model::{lower, BlockKind, Param};
    let source = "#let שלי(גוף, צבע: \"אדום\") = text(fill: red)[#גוף]\n\nפסקה #שלי[שלום].\n";
    let flow = lower(source);
    let BlockKind::Define(d) = &flow.blocks[0].kind else {
        panic!("{:?}", flow.blocks[0].kind)
    };
    assert_eq!(d.name, "שלי");
    assert_eq!(d.params.len(), 2);
    assert_eq!(d.params[0], Param::Positional("גוף".into()));
    assert!(matches!(&d.params[1], Param::Named { name, default: Some(_) } if name == "צבע"));
    let calls = format!("{:?}", flow.blocks[1]);
    assert!(calls.contains("Own(\"שלי\")"), "{calls}");
    assert!(!calls.contains("Raw"), "{calls}");
    reads_back("a document's own command", source);

    // A call before the definition, or to a name bound twice, stays Typst.
    for source in [
        "פסקה #שלי[שלום].\n\n#let שלי(גוף) = [#גוף]\n",
        "#let שלי(גוף) = [#גוף]\n\n#let שלי(גוף) = [#גוף]\n\nפסקה #שלי[שלום].\n",
    ] {
        let flow = lower(source);
        let all = format!("{flow:?}");
        assert!(!all.contains("Own(\"שלי\")"), "{all}");
    }
}

/// Notes on notes several levels deep, through a tier, an undeclared channel
/// and a stream, with niqqud and mixed direction in the prose: the model keeps
/// every level in order, writes the same body back, and Typst lays out the same
/// pages from what was written.
#[test]
fn deep_notes_on_notes_with_tiers_and_streams_round_trip_on_typst() {
    let body = "פְּתִיחָה#הערה[ראשונה#הערה_ב[שנייה#הערה_ג[שלישית\
        #הערה_על_הערה[רביעית#הערה(ערוץ: \"ערוץ_עמוק\")[חמישית]]]]] \
        English (Rashi 12a) -- סוף. #הערת_מקור[מקור ראשי#הערה_ב[פנימי במקורות]]\n";
    let flow = reads_back("deep notes on notes", body);
    assert_eq!(
        Census::of(&flow).raw_nodes(),
        0,
        "a note that should be typed came back as raw Typst"
    );
    let pages = same_pages(
        "deep notes on notes",
        body,
        &DocConfig::default(),
        &Assets::default(),
    );
    assert!(pages >= 1, "no page was laid out");
    let doc = ksav_engine::probe::layout(body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("compile failed: {d:?}"));
    let runs = ksav_engine::probe::text_runs(&doc);
    let printed: String = runs.iter().map(|r| r.text.as_str()).collect();
    for want in [
        "פְּתִיחָה",
        "ראשונה",
        "שנייה",
        "שלישית",
        "רביעית",
        "חמישית",
        "מקור ראשי",
        "פנימי במקורות",
        "English",
        "12a",
        "סוף",
    ] {
        assert!(printed.contains(want), "{want:?} did not print: {printed}");
    }
}

#[test]
fn contents_is_a_typed_block_and_keeps_its_call() {
    let flow = model::lower("#תוכן()\n\n#כותרת1[א]\n");
    assert!(matches!(
        flow.blocks.first().map(|b| &b.kind),
        Some(BlockKind::Contents(_))
    ));
    let written = emit(&flow);
    assert!(written.contains("#תוכן()"), "{written}");
    assert_eq!(model::lower(&written), flow);

    let bare = model::lower("#תוכן\n");
    assert!(matches!(
        bare.blocks.first().map(|b| &b.kind),
        Some(BlockKind::Contents(c)) if c.bare
    ));
    assert_eq!(model::lower(&emit(&bare)), bare);
}

#[test]
fn each_collected_list_is_a_typed_block_and_round_trips() {
    let cases = [
        ("#מפתח_ענינים(טורים: 1)\n", "מפתח_ענינים"),
        ("#מפתח_מקורות(קבוצות: false)\n", "מפתח_מקורות"),
        ("#מראה_מקומות()\n", "מראה_מקומות"),
        ("#רשימת_סימונים(\"גמרא\", מיון: true)\n", "רשימת_סימונים"),
    ];
    for (source, command) in cases {
        let flow = model::lower(source);
        assert!(
            matches!(
                flow.blocks.first().map(|b| &b.kind),
                Some(BlockKind::Index(_))
            ),
            "{command} did not lower to an index block: {source}"
        );
        let written = emit(&flow);
        assert!(written.contains(&format!("#{command}(")), "{written}");
        assert_eq!(model::lower(&written), flow, "{command} did not round-trip");
    }

    let bare = model::lower("#מראה_מקומות\n");
    assert!(matches!(
        bare.blocks.first().map(|b| &b.kind),
        Some(BlockKind::Index(_))
    ));
    assert_eq!(model::lower(&emit(&bare)), bare);

    // A class that is not a literal string cannot be a typed block: the call
    // stays as written inside its paragraph, and nothing is collected.
    let refused = model::lower("#רשימת_סימונים(סוג)\n");
    assert!(
        !matches!(
            refused.blocks.first().map(|b| &b.kind),
            Some(BlockKind::Index(_))
        ),
        "a class that is not a quoted name became a typed list: {}",
        emit(&refused)
    );
    let raw = matches!(
        refused.blocks.first().map(|b| &b.kind),
        Some(BlockKind::Paragraph(inlines)) if matches!(inlines.first(), Some(Inline::Raw(_)))
    );
    assert!(
        raw,
        "the refused call was not kept as raw: {}",
        emit(&refused)
    );
}
