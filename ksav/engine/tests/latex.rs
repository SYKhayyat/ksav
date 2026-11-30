//! The LaTeX writer and the job runner that builds with it (`BACKENDS.md` §9
//! step 3).
//!
//! The writer is held to a committed golden file, the way `facts` holds the
//! facts: the `.tex` for `fixtures/model-document.ksav` is in
//! `fixtures/latex/model-document.tex`, and
//!
//! ```text
//! cargo test --test latex                  # is it current?
//! KSAV_BLESS=1 cargo test --test latex     # make it current
//! ```
//!
//! The builds need a TeX Live with every package `tex::PACKAGES` names. Where
//! there is none they say so and pass, unless `KSAV_REQUIRE_TEX` is set, which
//! the CI job with TeX in it sets, so that a runner without TeX cannot look
//! like one where the builds passed.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use ksav_engine::assets::{Asset, Assets};
use ksav_engine::model::{latex, Document};
use ksav_engine::{tex, DocConfig};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

/// The model document's one image, as `tests/model.rs` hands it over: an SVG,
/// which graphicx cannot include and the writer hands LaTeX as a PDF.
fn model_assets() -> Assets {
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
fn an_svg_is_handed_to_latex_as_a_pdf() {
    let assets = model_assets();
    let files = latex::source_files(&model_document(), &assets);
    let (_, pdf) = files
        .iter()
        .find(|(name, _)| name == "diagram.pdf")
        .expect("diagram.pdf is written");
    assert!(pdf.starts_with(b"%PDF"), "diagram.pdf is a PDF");
    assert!(
        !files.iter().any(|(name, _)| name.ends_with(".svg")),
        "no SVG is handed over"
    );
}

fn model_document() -> Document {
    let source = std::fs::read_to_string(fixture("model-document.ksav")).unwrap();
    Document::read(&source, &DocConfig::default(), &Assets::default())
}

/// The model document as a writer who leaves out what LaTeX cannot print has
/// it: it keeps Typst it cannot type on purpose, which LaTeX refuses.
fn printable_model_document() -> Document {
    let source = std::fs::read_to_string(fixture("model-document.ksav")).unwrap();
    let cfg = DocConfig {
        unprintable: ksav_engine::model::Unprintable::Omit,
        ..DocConfig::default()
    };
    Document::read(&source, &cfg, &Assets::default())
}

#[test]
fn the_written_latex_is_the_golden_file() {
    let wanted = latex::emit(&model_document());
    let path = fixture("latex/model-document.tex");
    if std::env::var_os("KSAV_BLESS").is_some() {
        assert!(
            std::env::var_os("CI").is_none(),
            "KSAV_BLESS is set in CI: regenerate on a desk and commit the result",
        );
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &wanted).unwrap();
        eprintln!("wrote {}", path.display());
    }
    let have = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        have == wanted,
        "{} is not what the LaTeX writer writes; \
         run `KSAV_BLESS=1 cargo test --test latex` and read the diff",
        path.display(),
    );
}

#[test]
fn the_written_latex_loads_ksav_sty_and_nothing_raw() {
    let tex = latex::emit(&model_document());
    assert!(tex.contains("\\usepackage"), "{tex}");
    assert!(tex.contains("{ksav}"), "{tex}");
    assert!(tex.contains("\\begin{document}") && tex.trim_end().ends_with("\\end{document}"));
    // The Typst the model keeps verbatim is refused, never pasted into TeX.
    assert!(!tex.contains("#let"), "{tex}");
}

#[test]
fn every_package_ksav_sty_loads_is_one_detection_asks_for() {
    let mut checked = 0;
    for line in latex::KSAV_STY.lines() {
        let line = line.split('%').next().unwrap();
        let Some(rest) = line.split("\\RequirePackage").nth(1) else {
            continue;
        };
        let name = rest
            .rsplit('{')
            .next()
            .unwrap()
            .trim()
            .trim_end_matches('}');
        assert!(
            tex::PACKAGES.contains(&format!("{name}.sty").as_str()),
            "ksav.sty loads {name}, which tex::PACKAGES does not check for",
        );
        checked += 1;
    }
    // A reader that stopped finding `\RequirePackage` would check nothing and pass.
    assert!(
        checked >= 8,
        "only {checked} packages were read out of ksav.sty"
    );
}

fn install() -> Option<tex::Install> {
    let found = tex::detect().filter(|i| i.missing.is_empty());
    if found.is_none() {
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no complete TeX Live: {:?}",
            tex::detect(),
        );
        eprintln!("skipped: no lualatex with every package in tex::PACKAGES");
    }
    found
}

/// A cache of the test's own: the tests run side by side, and each removes
/// its cache when it is done.
fn cache(test: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ksav-tex-{test}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_model_document_builds_with_lualatex() {
    let Some(install) = install() else { return };
    let cache = cache("the_model_document_builds_with_lualatex");
    // The model document keeps Typst it cannot type on purpose, which LaTeX
    // refuses; what is left must build.
    let doc = printable_model_document();
    let built = match tex::build(
        &doc,
        &model_assets(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => built,
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    };
    assert!(built.pdf.starts_with(b"%PDF"), "not a PDF");
    assert!(built.passes >= 1);

    // An unchanged document is the PDF already built.
    let again = tex::build(
        &doc,
        &model_assets(),
        &install,
        &cache,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(again.passes, 0);
    assert_eq!(again.pdf, built.pdf);
    let _ = std::fs::remove_dir_all(&cache);
}

#[test]
fn a_cancelled_build_stops_and_leaves_no_pdf() {
    let Some(install) = install() else { return };
    let cache = cache("a_cancelled_build_stops_and_leaves_no_pdf");
    let doc = Document::read("א", &DocConfig::default(), &Assets::default());
    let cancel = AtomicBool::new(true);
    match tex::build(&doc, &Assets::default(), &install, &cache, &cancel) {
        Err(tex::BuildError::Cancelled) => {}
        other => panic!("expected Cancelled, got {other:?}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

#[test]
fn a_failed_build_says_why() {
    let log = "\
This is LuaHBTeX
./document.tex:12: Undefined control sequence.
l.12 \\nosuchcommand
! Emergency stop.
";
    let errors = tex::errors(log);
    assert_eq!(
        errors[0],
        "./document.tex:12: Undefined control sequence. l.12 \\nosuchcommand"
    );
    assert_eq!(errors[1], "! Emergency stop.");
}

fn written(source: &str) -> String {
    latex::emit(&Document::read(
        source,
        &DocConfig::default(),
        &Assets::default(),
    ))
}

/// The body alone, between `\begin{document}` and `\end{document}`.
fn body_of(tex: &str) -> &str {
    let start = tex.find("\\begin{document}").unwrap() + "\\begin{document}".len();
    let end = tex.rfind("\\end{document}").unwrap();
    &tex[start..end]
}

#[test]
fn a_channel_at_the_end_is_kept_and_printed_there() {
    let tex = written(
        "#ערוץ(\"ביאור\", מיקום: \"סוף\")\n\nמלים#הערה(ערוץ: \"ביאור\")[בסוף]ועוד#הערה[למטה].\n",
    );
    let body = body_of(&tex);
    assert!(body.contains("\\ksavendnote{B}{B0}{בסוף}"), "{body}");
    assert!(body.contains("\\footnoteA{למטה}"), "{body}");
    assert!(body.trim_end().ends_with("\\ksavendnotes{B0}"), "{body}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
}

#[test]
fn a_region_shown_by_hand_is_printed_there_and_not_again() {
    let tex = written(
        "#ערוץ(\"ביאור\", מיקום: \"סוף_מדור\")\n\nמלים#הערה(ערוץ: \"ביאור\")[א].\n\n#הצג_אזור(\"ביאור\")\n\nעוד.\n",
    );
    let body = body_of(&tex);
    assert_eq!(body.matches("\\ksavendnotes{B0}").count(), 1, "{body}");
    assert!(
        body.find("\\ksavendnotes{B0}").unwrap() < body.find("עוד").unwrap(),
        "{body}"
    );
}

#[test]
fn a_declared_region_keeps_the_notes_filed_into_it() {
    let tex = written(
        "#אזור(\"מקורות\", מיקום: \"סוף\", כותרת: [מראי מקומות])\n\nמלים#הערה(אזור: \"מקורות\")[מקור].\n",
    );
    let body = body_of(&tex);
    assert!(body.contains("\\ksavendnote{A}{A0}{מקור}"), "{body}");
    assert!(
        body.contains("\\ksavregiontitle{מראי מקומות}\\ksavendnotes{A0}"),
        "{body}"
    );
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
}

#[test]
fn a_region_on_a_sheet_of_its_own_starts_one() {
    let tex = written("#ערוץ(\"נספח\", מיקום: \"קובץ\")\n\nמלים#הערה(ערוץ: \"נספח\")[א].\n");
    assert!(
        body_of(&tex).contains("\\ksavsheet\\ksavendnotes{B0}"),
        "{tex}"
    );
}

#[test]
fn a_note_inside_a_kept_note_is_not_hoisted() {
    let tex =
        written("#ערוץ(\"ביאור\", מיקום: \"סוף\")\n\nמלים#הערה(ערוץ: \"ביאור\")[א#הערה[ב]].\n");
    // Kept text is not an insert, so the note in it is an ordinary note.
    assert!(
        body_of(&tex).contains("\\ksavendnote{B}{B0}{א\\footnoteA{ב}}"),
        "{tex}"
    );
}

/// The writer refuses exactly what the capability table refuses (#267): a
/// feature the table prints in any way is never `\ksavrefused`.
#[test]
fn the_writer_refuses_only_what_the_table_refuses() {
    use ksav_engine::model::capability::{Report, Support};
    use ksav_engine::model::Engine;
    let doc = model_document();
    let refused = Report::of(&doc.body, Engine::Latex)
        .gaps
        .iter()
        .filter(|g| matches!(g.support, Support::Refused(_)))
        .count();
    assert_eq!(latex::emit(&doc).matches("\\ksavrefused{").count(), refused);
}

#[test]
fn kept_notes_build_with_lualatex() {
    let Some(install) = install() else { return };
    let cache = cache("kept_notes_build_with_lualatex");
    let doc = Document::read(
        "#ערוץ(\"ביאור\", מיקום: \"סוף\")\n#ערוץ(\"נספח\", מיקום: \"קובץ\")\n#אזור(\"מקורות\", מיקום: \"סוף_מדור\", כותרת: [מקורות])\n\n\
         מלים#הערה(ערוץ: \"ביאור\")[בסוף#הערה[למטה]] ועוד#הערה(אזור: \"מקורות\")[מקור]#הערה(ערוץ: \"נספח\")[נספח].\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF")),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// Every shipped template builds with LuaLaTeX when refused features are left
/// out (`refused=omit`): what the writer prints, it prints without an error.
/// Prelude commands are refused until step 5 gives them LaTeX bodies.
#[test]
fn every_template_builds_with_lualatex_when_refusals_are_omitted() {
    let Some(install) = install() else { return };
    let cache = cache("every_template_builds_with_lualatex_when_refusals_are_omitted");
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("templates");
    let mut paths: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "ksav"))
        .collect();
    paths.sort();
    assert!(!paths.is_empty());
    let mut failed = Vec::new();
    for path in &paths {
        let mut file = ksav_engine::docfile::read(&std::fs::read_to_string(path).unwrap());
        file.cfg.unprintable = ksav_engine::model::Unprintable::Omit;
        let doc = Document::read(&file.body, &file.cfg, &file.assets);
        match tex::build(
            &doc,
            &file.assets,
            &install,
            &cache,
            &AtomicBool::new(false),
        ) {
            Ok(built) if built.pdf.starts_with(b"%PDF") => {}
            Ok(built) => failed.push(format!(
                "{}: not a PDF ({} bytes)",
                path.display(),
                built.pdf.len()
            )),
            Err(tex::BuildError::Failed { errors, .. }) => {
                failed.push(format!("{}:\n{}", path.display(), errors.join("\n")));
            }
            Err(e) => failed.push(format!("{}: {e}", path.display())),
        }
    }
    let _ = std::fs::remove_dir_all(&cache);
    assert!(
        failed.is_empty(),
        "LuaLaTeX stopped on:\n{}",
        failed.join("\n\n")
    );
}

/// LuaLaTeX loads a font by file, from the map Ksav writes: each family's
/// upright face with its bold beside it, read from the fonts themselves.
#[test]
fn the_font_map_names_each_familys_faces_by_file() {
    let map = latex::font_map(&latex::font_files(&Assets::default()));
    assert!(
        map.contains("\\ksavfontfile{Frank Ruhl Hofshi}{FrankRuhlHofshi-Regular.otf}{Path=./,BoldFont=FrankRuhlHofshi-Bold.otf}"),
        "{map}",
    );
    assert!(
        map.contains("{DavidLibre-Regular.ttf}{Path=./,BoldFont=DavidLibre-Bold.ttf}"),
        "{map}"
    );
}

/// A document's font keeps its bytes but gets a name TeX reads as a file
/// name when its own is not plain ASCII.
#[test]
fn a_font_with_a_hebrew_name_is_handed_over_under_a_plain_one() {
    let bundled = ksav_engine::BUNDLED_FONTS[0].1;
    let assets = Assets {
        files: vec![],
        fonts: vec![ksav_engine::assets::Asset {
            name: "גופן שלי.otf".into(),
            bytes: std::sync::Arc::new(bundled.to_vec()),
        }],
    };
    let files = latex::font_files(&assets);
    let (name, bytes) = files.last().unwrap();
    assert!(
        name.starts_with("font-") && name.ends_with(".otf"),
        "{name}"
    );
    assert_eq!(*bytes, bundled);
}
