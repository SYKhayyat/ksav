//! Parallel texts in sync (#277): the model, the capability table, and the
//! two TeX writers.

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
    assert!(matches!(
        support(Engine::Context, feature),
        Support::Approximate(_)
    ));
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
