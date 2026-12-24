//! Parallel texts in sync (#277): the model, the capability table, and the
//! two TeX writers.

mod common;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use ksav_engine::assets::Assets;
use ksav_engine::model::capability::{support, Feature, Support};
use ksav_engine::model::{
    self, context, latex, BlockKind, Document, Engine, ParallelAnchoring, ParallelLayout,
};
use ksav_engine::{tex, DocConfig};

fn read(source: &str) -> Document {
    Document::read(source, &DocConfig::default(), &Assets::default())
}

fn read_parts(source: &str, parts: &[(&str, &str)]) -> Document {
    let map: HashMap<String, String> = parts
        .iter()
        .map(|(name, body)| ((*name).to_string(), (*body).to_string()))
        .collect();
    Document::read_with_parts(source, &DocConfig::default(), &Assets::default(), &map)
}

#[test]
fn a_parallel_block_and_a_chunk_anchor_are_typed() {
    let doc = read("#עוגן(\"א\")\n\n#מקביל(פריסה: \"טורים\", עיגון: \"עוגנים\")[מקור][תרגום]\n");
    let kinds: Vec<&BlockKind> = doc.body.blocks.iter().map(|b| &b.kind).collect();
    assert!(
        matches!(kinds[0], BlockKind::Anchor(a) if a.name == "א"),
        "{kinds:?}"
    );
    let BlockKind::Parallel(p) = kinds[1] else {
        panic!("parallel block missing: {kinds:?}");
    };
    assert_eq!(p.other, None);
    assert_eq!(p.layout, ParallelLayout::Columns);
    assert_eq!(p.anchoring, ParallelAnchoring::Anchors);
    assert!(p.left.is_some() && p.right.is_some());
}

#[test]
fn a_leading_document_names_the_other_side() {
    let source =
        "#מקביל(\"translation.ksav\", פריסה: \"עמודים\", עיגון: \"בלוקים\")\n\nמקור א\n\nמקור ב\n";
    let doc = read_parts(source, &[("translation.ksav", "One\n\nTwo\n")]);
    let p = doc
        .body
        .blocks
        .iter()
        .find_map(|b| match &b.kind {
            BlockKind::Parallel(p) => Some(p),
            _ => None,
        })
        .expect("the declaration is a parallel node");
    assert_eq!(p.other.as_deref(), Some("translation.ksav"));
    assert_eq!(p.layout, ParallelLayout::Pages);
    assert_eq!(p.anchoring, ParallelAnchoring::Blocks);
    let right = p.right.as_ref().expect("the named document is attached");
    assert_eq!(right.blocks.len(), 2);
}

#[test]
fn reledpar_prints_paired_chunks_on_pages_or_columns() {
    for (layout, open, close) in [
        ("עמודים", "pages", "\\Pages"),
        ("טורים", "pairs", "\\Columns"),
    ] {
        let doc = read(&format!(
            "#מקביל(פריסה: \"{layout}\", עיגון: \"בלוקים\")[מקור א\n\nמקור ב][תרגום א\n\nתרגום ב]\n"
        ));
        let tex = latex::emit(&doc);
        let mut wants = vec![
            format!("\\begin{{{open}}}"),
            format!("\\end{{{open}}}\n{close}"),
            "\\begin{Leftside}".to_string(),
            "\\begin{Rightside}".to_string(),
            "\\beginnumbering".to_string(),
            "\\endnumbering".to_string(),
        ];
        if open == "pages" {
            wants.push("\\begin{pages}".to_string());
        }
        assert!(wants.len() >= 6, "the expectations list is empty");
        for want in &wants {
            assert!(tex.contains(want.as_str()), "missing {want:?} in\n{tex}");
        }
        assert_eq!(tex.matches("\\pstart").count(), 4, "{tex}");
        assert_eq!(tex.matches("\\pend").count(), 4, "{tex}");
        assert!(tex.contains("מקור א") && tex.contains("תרגום א"), "{tex}");
        assert!(!tex.contains("#מקביל"), "{tex}");
    }
}

#[test]
fn named_chunks_pair_by_name_and_not_by_position() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[\
        #עוגן(\"א\")\n\nמקור א\n\n#עוגן(\"ב\")\n\nמקור ב][\
        #עוגן(\"ב\")\n\nתרגום ב\n\n#עוגן(\"א\")\n\nתרגום א]\n";
    let doc = read(source);
    let tex = latex::emit(&doc);
    let left = &tex[tex.find("\\begin{Leftside}").unwrap()..tex.find("\\end{Leftside}").unwrap()];
    let right =
        &tex[tex.find("\\begin{Rightside}").unwrap()..tex.find("\\end{Rightside}").unwrap()];
    let a = left.find("מקור א").unwrap();
    let b = left.find("מקור ב").unwrap();
    let ra = right.find("תרגום א").unwrap();
    let rb = right.find("תרגום ב").unwrap();
    assert!(a < b && ra < rb, "{tex}");
    assert!(
        right.contains("ksav-א") && right.contains("ksav-ב"),
        "{tex}"
    );
}

#[test]
fn the_capability_table_holds_the_three_engines_to_their_answers() {
    let feature = Feature::Parallel {
        layout: ParallelLayout::Pages,
        anchoring: ParallelAnchoring::Anchors,
    };
    assert_eq!(support(Engine::Latex, feature), Support::Native);
    assert!(matches!(
        support(Engine::Typst, feature),
        Support::Approximate(_)
    ));
    match support(Engine::Context, feature) {
        Support::Approximate(why) => {
            assert!(why.contains("breaks across pages"), "{why}");
            assert!(why.contains("where that chunk ends"), "{why}");
            assert!(why.contains("no chunk synchronisation"), "{why}");
        }
        other => panic!("ConTeXt parallel is not Approximate: {other:?}"),
    }
}

/// The ConTeXt pair is a two-column tabulate row with split-paragraph columns:
/// the construct that breaks across a page where the old paragraph box did not.
#[test]
fn context_pairs_are_a_two_column_tabulate_that_breaks_across_pages() {
    let doc = read("#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[מקור][תרגום]\n");
    let tex = context::emit(&doc);
    assert!(tex.contains("\\startksavpair"), "{tex}");
    assert!(tex.contains("\\stopksavpair\n\\stoptabulate\n"), "{tex}");
    assert_eq!(tex.matches("\\stoptabulate").count(), 1, "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    let env = context::KSAV_ENV;
    assert!(
        env.contains("\\starttabulate[|P(\\ksavpairwidth)|P(\\ksavpairwidth)|]"),
        "the environment no longer opens the pair as a two-column split tabulate"
    );
    assert!(
        !env.contains("\\defineparagraphs[ksavpair]"),
        "the unbreakable paragraph box is still defined"
    );
}

/// A table in a parallel cell is a Natural TABLE: a tabulate inside a tabulate
/// is refused by ConTeXt and would print its refusal in place of the table.
#[test]
fn a_table_inside_a_context_pair_is_a_natural_table() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[\
        #טבלה(עמודות: 2)[#כותרת_תא[ראש] #כותרת_תא[שני] #תא[א] #תא[ב]]][Translation]\n";
    let doc = read(source);
    let tex = context::emit(&doc);
    assert!(tex.contains("\\startksavpair"), "{tex}");
    assert!(tex.contains("\\bTABLE[frame=off]"), "{tex}");
    assert!(tex.contains("\\bTD "), "{tex}");
    assert!(!tex.contains("Nested tabulate"), "{tex}");
    for word in ["ראש", "שני", "א", "ב", "Translation"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
    // The pair's own tabulate lives inside \startksavpair, so the source names
    // it once; the table inside the cell must not open a tabulate at all.
    assert_eq!(tex.matches("\\startksavpair").count(), 1, "{tex}");
    assert_eq!(tex.matches("\\starttabulate").count(), 0, "{tex}");
    assert_eq!(tex.matches("\\stoptabulate").count(), 1, "{tex}");
}

/// A heading inside a parallel cell keeps its text: ConTeXt's heading setup
/// fails inside the tabulate cell, so the writer sets the heading's words in
/// bold and writes a warning to the log instead of losing the run.
#[test]
fn a_heading_inside_a_context_pair_keeps_its_text() {
    let source =
        "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[#כותרת1[פרק ראשון]\n\nמקור א][Translation]\n";
    let doc = read(source);
    let tex = context::emit(&doc);
    assert!(tex.contains("\\ksavwarn{"), "{tex}");
    assert!(tex.contains("{\\bf פרק ראשון}"), "{tex}");
    assert!(!tex.contains("\\section{פרק ראשון}"), "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    for word in ["פרק ראשון", "מקור א", "Translation"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
    // The look of the heading is lost; the capability table says so.
    match support(
        Engine::Context,
        Feature::Parallel {
            layout: ParallelLayout::Pages,
            anchoring: ParallelAnchoring::Blocks,
        },
    ) {
        Support::Approximate(why) => {
            assert!(why.contains("heading inside a chunk"), "{why}")
        }
        other => panic!("ConTeXt parallel is not Approximate: {other:?}"),
    }
}

#[test]
fn context_sets_the_two_sides_beside_each_other() {
    let doc = read("#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[שמאל][ימין]\n");
    let tex = context::emit(&doc);
    assert!(tex.contains("\\startksavpair"), "{tex}");
    assert!(tex.contains("\\ksavpair"), "{tex}");
    assert!(tex.contains("\\stopksavpair"), "{tex}");
    assert!(tex.contains("שמאל") && tex.contains("ימין"), "{tex}");
}

/// One pair of columns per paired chunk, with the chunk's anchor on both
/// sides where it has one, and a chunk with no counterpart still written.
#[test]
fn context_pairs_chunks_and_keeps_a_lone_chunk() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[\
        #עוגן(\"א\")\n\nמקור א\n\n#עוגן(\"ב\")\n\nמקור ב][\
        #עוגן(\"א\")\n\nתרגום א]\n";
    let doc = read(source);
    let tex = context::emit(&doc);
    assert_eq!(tex.matches("\\startksavpair").count(), 2, "{tex}");
    assert_eq!(tex.matches("\\ksavpair").count(), 2, "{tex}");
    for word in ["מקור א", "מקור ב", "תרגום א"] {
        assert!(tex.contains(word), "{word} missing from {tex}");
    }
    assert!(tex.contains("ksav-א"), "{tex}");
}

#[test]
fn typst_writes_the_pair_back_and_approximates_it_side_by_side() {
    let source = "#מקביל(פריסה: \"טורים\", עיגון: \"עוגנים\")[מקור][תרגום]\n";
    let flow = model::lower(source);
    let written = model::typst::emit(&flow);
    assert!(written.contains("#מקביל("), "{written}");
    assert!(model::lower(&written) == flow, "{written}");
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let compiled = model::typst::compile(&doc, &Assets::default(), ksav_engine::Wants::default());
    assert!(compiled.ok(), "{:?}", compiled.diagnostics);
}

/// The TeX to build with, or why this machine has none.
fn install() -> Option<tex::Install> {
    let found = tex::detect().filter(|i| i.missing.is_empty());
    if found.is_none() {
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no complete TeX Live"
        );
        eprintln!("skipped: no lualatex with every package in tex::PACKAGES");
    }
    found
}

/// The ConTeXt approximation builds: one pair of columns per chunk, with a
/// chunk only one side has still set.
#[test]
fn a_parallel_document_builds_with_context() {
    let Some(install) = tex::detect().filter(|i| tex::context_binary(i).is_some()) else {
        assert!(
            std::env::var_os("CI").is_none(),
            "KSAV_REQUIRE_TEX is honoured only where somebody chose it, not in CI"
        );
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no ConTeXt beside lualatex"
        );
        eprintln!("skipped: no ConTeXt beside lualatex");
        return;
    };
    let doc = read(
        "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[#עוגן(\"א\")\n\nמקור א\n\nמקור ב][#עוגן(\"א\")\n\nTranslation one]\n",
    );
    let cache = std::env::temp_dir().join(format!("ksav-parallel-ctx-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    match tex::build_context(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!(
                "ConTeXt stopped:\n{}\n{}",
                errors.join("\n"),
                context::emit(&doc)
            )
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// Every chunk of a parallel pair appears on both sides of reledpar's
/// numbering, including a chunk only one side has.
#[test]
fn reledpar_keeps_a_chunk_only_one_side_has() {
    let doc = read("#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[מקור א\n\nמקור ב][תרגום א]\n");
    let tex = latex::emit(&doc);
    assert_eq!(tex.matches("\\pstart").count(), 4, "{tex}");
    assert_eq!(tex.matches("\\pend").count(), 4, "{tex}");
    assert!(tex.contains("מקור ב"), "{tex}");
    assert!(tex.contains("תרגום א"), "{tex}");
}

#[test]
fn a_parallel_document_builds_with_reledpar() {
    let Some(install) = install() else {
        return;
    };
    let doc = read(
        "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[פסקה אחת\n\nפסקה שתיים][Translation one\n\nTranslation two]\n",
    );
    let cache = std::env::temp_dir().join(format!("ksav-parallel-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!(
                "LuaLaTeX stopped:\n{}\n{}",
                errors.join("\n"),
                latex::emit(&doc)
            )
        }
        Err(e) => panic!("{e}"),
    }
}

/// A named chunk with no counterpart must not take the slot of the chunk whose
/// name does stand on the other side: both texts would then be paired with the
/// wrong paragraph, even though nothing is dropped.
#[test]
fn named_chunks_pair_by_name_before_a_lone_chunk_takes_a_slot() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[\
        #עוגן(\"א\")\n\nמקור א\n\n#עוגן(\"ב\")\n\nמקור ב][\
        #עוגן(\"ב\")\n\nTranslation B]\n";
    let doc = read(source);
    let tex = latex::emit(&doc);
    let left = &tex[tex.find("\\begin{Leftside}").unwrap()..tex.find("\\end{Leftside}").unwrap()];
    let right =
        &tex[tex.find("\\begin{Rightside}").unwrap()..tex.find("\\end{Rightside}").unwrap()];
    assert!(
        left.find("מקור א") < left.find("מקור ב"),
        "the left order changed:\n{left}"
    );
    assert_eq!(right.matches("\\pstart").count(), 2, "{right}");
    let empty = right
        .find("\\pstart \\pend")
        .unwrap_or_else(|| panic!("no empty right chunk:\n{right}"));
    let b = right
        .find("Translation B")
        .unwrap_or_else(|| panic!("Translation B missing:\n{right}"));
    assert!(
        empty < b,
        "left א took right ב as its pair, and left ב got the empty chunk:\n{right}"
    );

    let ctx = context::emit(&doc);
    let pairs: Vec<&str> = ctx.split("\\startksavpair").skip(1).collect();
    assert_eq!(pairs.len(), 2, "{ctx}");
    assert!(
        pairs[0].contains("מקור א") && !pairs[0].contains("Translation B"),
        "pair 1 paired left א with right ב:\n{ctx}"
    );
    assert!(
        pairs[1].contains("מקור ב") && pairs[1].contains("Translation B"),
        "pair 2 did not pair left ב with right ב:\n{ctx}"
    );
}

/// Empty sides: a pair with nothing on one side still sets the text of the
/// other, and two empty sides print nothing at all rather than a phantom
/// environment the engine might refuse.
#[test]
fn empty_sides_print_only_what_they_carry() {
    for (source, want) in [
        (
            "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[מקור][]\n",
            "מקור",
        ),
        (
            "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[][Translation]\n",
            "Translation",
        ),
    ] {
        let text = common::page_text(source);
        assert!(text.contains(want), "{want} did not print on Typst: {text}");
        let doc = read(source);
        let tex = latex::emit(&doc);
        assert!(tex.contains("\\begin{pages}"), "{tex}");
        assert_eq!(tex.matches("\\pstart").count(), 2, "{tex}");
        assert_eq!(tex.matches("\\pend").count(), 2, "{tex}");
        assert!(tex.contains(want), "{tex}");
        assert!(!tex.contains("\\ksavrefused"), "{tex}");
        let ctx = context::emit(&doc);
        assert_eq!(ctx.matches("\\startksavpair").count(), 1, "{ctx}");
        assert!(ctx.contains(want), "{ctx}");
        assert!(ctx.contains("\\ksavempty"), "{ctx}");
        assert!(!ctx.contains("\\ksavrefused"), "{ctx}");
    }

    let empty = "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[][]\n";
    let text = common::page_text(empty);
    assert!(
        !text.contains("מקור") && !text.contains("Translation"),
        "{text}"
    );
    let doc = read(empty);
    let tex = latex::emit(&doc);
    assert!(!tex.contains("\\begin{pages}"), "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    let ctx = context::emit(&doc);
    assert!(!ctx.contains("\\startksavpair"), "{ctx}");
    assert!(!ctx.contains("\\ksavrefused"), "{ctx}");
}

/// `n` short paragraphs, each with a unique word, separated by a blank line.
fn paragraphs(prefix: &str, n: usize) -> String {
    (1..=n)
        .map(|i| format!("{prefix} {i}\n\n"))
        .collect::<String>()
        .trim_end()
        .to_string()
}

/// A long parallel document, with more paragraphs on the left than the right
/// so its chunks cross a page boundary and some left chunks have no right
/// counterpart.
fn long_parallel_source(left: usize, right: usize) -> String {
    format!(
        "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[{}][{}]\n",
        paragraphs("פסקה של הצד הראשון", left),
        paragraphs("Translation paragraph of the right side", right)
    )
}

/// A note on a note three deep, in its own series, inside a parallel pair with
/// a stream note on the other side, with niqqud and mixed direction: every
/// writer keeps every text and every series.
#[test]
fn parallel_notes_niqqud_and_mixed_direction_on_all_three_engines() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[\
        #עוגן(\"א\")\n\n\u{200f}בְּרֵאשִׁית#הערה[פֵּרוּשׁ#הערה_ב[שֵׁנִית#הערה_ג[שְׁלִישִׁית]]] (Rashi 12a) -- מקור\n\n\
        #עוגן(\"ב\")\n\nמקור ב][\
        #עוגן(\"א\")\n\n\u{200e}Translation A#הערה_זרם(\"מקורות\")[note stream] (12a)\n\n\
        #עוגן(\"ב\")\n\nTranslation B]\n";
    let flow = model::lower(source);
    let written = model::typst::emit(&flow);
    assert_eq!(
        model::lower(&written),
        flow,
        "written from the model it is a different document:\n{written}"
    );
    let printed = common::page_text(source);
    for want in [
        "בְּרֵאשִׁית",
        "פֵּרוּשׁ",
        "שֵׁנִית",
        "שְׁלִישִׁית",
        "Translation A",
        "Translation B",
        "note stream",
        "מקור ב",
        "(Rashi 12a)",
    ] {
        assert!(
            printed.contains(want),
            "{want:?} did not print on Typst: {printed}"
        );
    }

    let doc = read(source);
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\usepackage[series={A,B,C,D}]{ksav}"),
        "{tex}"
    );
    assert!(!tex.contains('\u{200f}'), "{tex}");
    let left = &tex[tex.find("\\begin{Leftside}").unwrap()..tex.find("\\end{Leftside}").unwrap()];
    let right =
        &tex[tex.find("\\begin{Rightside}").unwrap()..tex.find("\\end{Rightside}").unwrap()];
    for want in [
        "בְּרֵאשִׁית",
        "\\footnoteA{פֵּרוּשׁ\\footnoteBmark{}}",
        "\\footnoteBtext{שֵׁנִית\\footnoteCmark{}}",
        "\\footnoteCtext{שְׁלִישִׁית}",
        "(Rashi 12a)",
        "–",
        "מקור ב",
    ] {
        assert!(
            left.contains(want),
            "{want:?} missing from Leftside:\n{left}"
        );
    }
    assert!(
        right.contains("Translation A\\footnoteD{note stream}"),
        "{right}"
    );
    assert!(right.contains("Translation B"), "{right}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");

    let ctx = context::emit(&doc);
    for line in [
        "\\definenote[ksavnoteA]",
        "\\definenote[ksavnoteB]",
        "\\definenote[ksavnoteC]",
        "\\definenote[ksavnoteD]",
    ] {
        assert!(ctx.contains(line), "{line} missing:\n{ctx}");
    }
    for want in [
        "בְּרֵאשִׁית",
        "\\ksavnoteA{פֵּרוּשׁ\\note[ksavnoteB][ksavinner1]}",
        "\\setnotetext[ksavnoteB][ksavinner1]{שֵׁנִית\\note[ksavnoteC][ksavinner2]}",
        "\\setnotetext[ksavnoteC][ksavinner2]{שְׁלִישִׁית}",
        "\\ksavnoteD{note stream}",
        "Translation A",
        "Translation B",
        "–",
    ] {
        assert!(ctx.contains(want), "{want:?} missing:\n{ctx}");
    }
    assert!(!ctx.contains("\\ksavrefused"), "{ctx}");
    assert!(!ctx.contains('\u{200e}'), "{ctx}");
    build_latex("parallel-notes-niqqud", source);
}

/// Long chunks: every paragraph of both sides is emitted, a side with fewer
/// chunks pairs the rest with empty chunks, and the LaTeX document builds
/// across the page break.
#[test]
fn a_long_parallel_document_keeps_every_paragraph_and_builds() {
    let source = long_parallel_source(40, 30);
    let doc = read(&source);
    let tex = latex::emit(&doc);
    assert_eq!(tex.matches("\\pstart").count(), 80, "{tex}");
    assert_eq!(tex.matches("\\pend").count(), 80, "{tex}");
    assert_eq!(tex.matches("פסקה של הצד הראשון ").count(), 40, "{tex}");
    assert_eq!(
        tex.matches("Translation paragraph of the right side ")
            .count(),
        30,
        "{tex}"
    );
    assert!(tex.contains("פסקה של הצד הראשון 40"), "{tex}");
    assert!(
        tex.contains("Translation paragraph of the right side 30"),
        "{tex}"
    );
    let right =
        &tex[tex.find("\\begin{Rightside}").unwrap()..tex.find("\\end{Rightside}").unwrap()];
    assert_eq!(
        right.matches("\\pstart \\pend\n").count(),
        10,
        "the ten lone left chunks did not get empty right chunks:\n{right}"
    );

    let ctx = context::emit(&doc);
    let pairs: Vec<&str> = ctx.split("\\startksavpair").skip(1).collect();
    assert_eq!(pairs.len(), 40, "{ctx}");
    for (i, pair) in pairs.iter().enumerate() {
        let n = i + 1;
        assert!(
            pair.contains(&format!("פסקה של הצד הראשון {n}")),
            "pair {n} lost its left paragraph:\n{pair}"
        );
        if n <= 30 {
            assert!(
                pair.contains(&format!("Translation paragraph of the right side {n}")),
                "pair {n} lost its right paragraph:\n{pair}"
            );
        } else {
            assert!(
                !pair.contains("Translation paragraph of the right side"),
                "pair {n} took a right paragraph that belongs later:\n{pair}"
            );
        }
    }

    let flow = model::lower(&source);
    let written = model::typst::emit(&flow);
    assert_eq!(
        model::lower(&written),
        flow,
        "the long parallel does not read back from the model"
    );
    assert!(written.contains("פסקה של הצד הראשון 40"), "{written}");
    assert!(
        written.contains("Translation paragraph of the right side 30"),
        "{written}"
    );

    build_latex("long-parallel", &source);
}

/// A two-document parallel: the leading document declares its channel, both
/// sides carry notes in it, and the kept bin prints both notes at the end.
#[test]
fn a_two_document_parallel_keeps_its_declarations_and_notes() {
    let source = "#ערוץ(\"ביאור\", מיקום: \"סוף\")\n\
        #מקביל(\"translation.ksav\", פריסה: \"עמודים\", עיגון: \"עוגנים\")\n\n\
        מקור#הערה(ערוץ: \"ביאור\")[הערת מקור]\n";
    let doc = read_parts(
        source,
        &[(
            "translation.ksav",
            "Translation#הערה(ערוץ: \"ביאור\")[הערת תרגום]\n",
        )],
    );
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\ksavchannel{B}{ביאור}{end}{normal}{familiar}"),
        "{tex}"
    );
    assert!(tex.contains("\\ksavendnote{B}{B0}{הערת מקור}"), "{tex}");
    assert!(tex.contains("\\ksavendnote{B}{B0}{הערת תרגום}"), "{tex}");
    assert!(tex.contains("\\ksavendnotes{B0}"), "{tex}");
    assert!(!tex.contains("\\footnoteB"), "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");

    let ctx = context::emit(&doc);
    assert!(ctx.contains("\\definenote[ksavnoteB]"), "{ctx}");
    assert!(ctx.contains("\\ksavendnote{B}{B0}{הערת מקור}"), "{ctx}");
    assert!(ctx.contains("\\ksavendnote{B}{B0}{הערת תרגום}"), "{ctx}");
    assert!(ctx.contains("\\ksavendnotes{B0}"), "{ctx}");

    let compiled = model::typst::compile(&doc, &Assets::default(), ksav_engine::Wants::default());
    assert!(compiled.ok(), "{:?}", compiled.diagnostics);
}

/// Built with LuaLaTeX when TeX is here; the source on failure.
fn build_latex(test: &str, source: &str) {
    let Some(install) = install() else {
        return;
    };
    let cache =
        std::env::temp_dir().join(format!("ksav-parallel-hard-{test}-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    let doc = read(source);
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => panic!(
            "LuaLaTeX stopped:\n{}\n{}",
            errors.join("\n"),
            latex::emit(&doc)
        ),
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// Built with ConTeXt when it is here, for a pair whose text (niqqud, mixed
/// direction, chunk anchors) is more than an ASCII probe.
#[test]
fn a_parallel_document_with_niqqud_builds_with_context() {
    let Some(install) = tex::detect().filter(|i| tex::context_binary(i).is_some()) else {
        assert!(
            std::env::var_os("CI").is_none(),
            "KSAV_REQUIRE_TEX is honoured only where somebody chose it, not in CI"
        );
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no ConTeXt beside lualatex"
        );
        eprintln!("skipped: no ConTeXt beside lualatex");
        return;
    };
    let doc = read(
        "#מקביל(פריסה: \"עמודים\", עיגון: \"עוגנים\")[\
         #עוגן(\"א\")\n\nבְּרֵאשִׁית (Rashi 12a) -- מקור\n\n\
         #עוגן(\"ב\")\n\nמקור ב][\
         #עוגן(\"א\")\n\nTranslation A (12a)\n\n\
         #עוגן(\"ב\")\n\nTranslation B]\n",
    );
    let cache = std::env::temp_dir().join(format!("ksav-parallel-ctx-hard-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    match tex::build_context(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => panic!(
            "ConTeXt stopped:\n{}\n{}",
            errors.join("\n"),
            context::emit(&doc)
        ),
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// A pair whose chunks cross a page keeps every word, both notes and builds:
/// the pair is a split tabulate row, not one box that cuts off what overflows.
#[test]
fn a_long_parallel_chunk_with_notes_builds_with_context() {
    let left = format!("{} סוף_שמאל#הערה[הערת שמאל]", "מילה ".repeat(300));
    let right = format!("{} סוף_ימין#הערה[הערת ימין]", "word ".repeat(450));
    let source = format!("#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[{left}][{right}]\n");
    let doc = read(&source);
    let tex = context::emit(&doc);
    assert_eq!(tex.matches("\\startksavpair").count(), 1, "{tex}");
    assert_eq!(tex.matches("\\stoptabulate").count(), 1, "{tex}");
    // ConTeXt prints an underscore as `\letterunderscore{}`, so read the
    // source with that put back before asking for the words.
    let printed = tex.replace("\\letterunderscore{}", "_");
    for want in ["סוף_שמאל", "הערת שמאל", "סוף_ימין", "הערת ימין"] {
        assert!(
            printed.contains(want),
            "{want} missing from the ConTeXt source"
        );
    }
    let Some(install) = tex::detect().filter(|i| tex::context_binary(i).is_some()) else {
        assert!(
            std::env::var_os("CI").is_none(),
            "KSAV_REQUIRE_TEX is honoured only where somebody chose it, not in CI"
        );
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no ConTeXt beside lualatex"
        );
        eprintln!("skipped: no ConTeXt beside lualatex");
        return;
    };
    let cache = std::env::temp_dir().join(format!("ksav-parallel-ctx-long-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    match tex::build_context(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => panic!(
            "ConTeXt stopped:\n{}\n{}",
            errors.join("\n"),
            context::emit(&doc)
        ),
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// A parallel declaration takes its layout and its anchoring and nothing
/// else: an unknown setting is refused rather than accepted and dropped.
#[test]
fn a_parallel_setting_it_does_not_take_is_refused() {
    let flow = model::lower("#מקביל(פריסה: \"עמודים\", מרווח: 2em)[א][ב]\n");
    assert!(
        ksav_engine::model::capability::uses(&flow)
            .iter()
            .any(|(f, _, _)| *f == Feature::TypstSource),
        "the unknown option was not refused: {flow:?}"
    );
}

/// One side written alone is printed, not dropped; a value for an option the
/// prelude cannot read stops the compile and says which.
#[test]
fn typst_prints_a_lone_parallel_side_and_refuses_an_unknown_layout() {
    let text = common::page_text("#מקביל[רק צד אחד]\n");
    assert!(text.contains("רק צד אחד"), "{text}");
    assert!(
        ksav_engine::probe::layout("#מקביל(פריסה: \"משהו\")[א][ב]\n", &DocConfig::default())
            .is_err(),
        "an unknown layout compiled"
    );
    assert!(
        ksav_engine::probe::layout("#מקביל(מרווח: 2em)[א][ב]\n", &DocConfig::default()).is_err(),
        "an unknown option compiled"
    );
}

/// Six notes deep in two series inside a parallel pair: every level's text
/// and every series survives in each writer, and nothing is refused.
#[test]
fn six_deep_notes_and_two_series_in_a_parallel_pair_keep_every_text() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[\
        אב#הערה[בן#הערה_ב[גד#הערה_ג[דה#הערה_ד[הו#הערה_ה[זן]]]]] \
        מקור#הערה_זרם(\"מקורות\")[מראה]][Translation]\n";
    let doc = read(source);
    let tex = latex::emit(&doc);
    assert!(tex.contains("series={A,B,C,D,E,F}"), "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    for word in ["אב", "בן", "גד", "דה", "הו", "זן", "מראה", "Translation"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
    let ctx = context::emit(&doc);
    assert!(!ctx.contains("\\ksavrefused"), "{ctx}");
    for word in ["אב", "בן", "גד", "דה", "הו", "זן", "מראה", "Translation"] {
        assert!(ctx.contains(word), "{word} missing from:\n{ctx}");
    }
    let printed = common::page_text(source);
    for word in ["אב", "בן", "גד", "דה", "הו", "זן", "מראה", "Translation"] {
        assert!(
            printed.contains(word),
            "{word} missing from Typst:\n{printed}"
        );
    }
}
