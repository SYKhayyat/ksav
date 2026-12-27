//! The LaTeX writer and the job runner that builds with it (`BACKENDS.md` §9
//! step 3).
//!
//! The writer is held to a committed golden file, the way `facts` holds the
//! facts: the `.tex` for `fixtures/model-document.ksav` is in
//! `fixtures/latex/model-document.tex`, and
//!
//! ```text
//! cargo test --test main -- latex::                  # is it current?
//! KSAV_BLESS=1 cargo test --test main -- latex::     # make it current
//! ```
//!
//! The builds need a TeX Live with every package `tex::PACKAGES` names. Where
//! there is none they say so and pass, unless `KSAV_REQUIRE_TEX` is set, which
//! the CI job with TeX in it sets, so that a runner without TeX cannot look
//! like one where the builds passed.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
#[cfg(unix)]
use std::time::{Duration, Instant};

use ksav_engine::assets::{Asset, Assets};
use ksav_engine::model::heading;
use ksav_engine::model::{context, latex, Document};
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

/// A channel's name is written into a comment, and a line break in it would
/// end the comment and leave the rest of the name as TeX (#329).
#[test]
fn a_channel_name_cannot_leave_its_comment() {
    let source = "#ערוץ(\"א\n\\\\input{x}\", מיקום: \"רגל\")\n\nשלום.\n";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    for out in [latex::emit(&doc), context::emit(&doc)] {
        assert!(out.contains("% ערוץ א \\input{x} = series"), "{out}");
    }
}

#[test]
fn bidi_marks_are_dropped_before_the_tex_writers() {
    let raw = "\u{200f}א\u{200e}\u{202b}ב\u{2067}ג";
    assert_eq!(latex::text(raw), "אבג");
    assert_eq!(latex::text("תוס\u{201b}"), "תוס\\textquotesingle{}");
    assert_eq!(
        latex::text("∞≈"),
        "\\ensuremath{\\infty}\\ensuremath{\\approx}"
    );
    assert_eq!(ksav_engine::model::context::text(raw), "אבג");
}

/// The class's own heading sizes are another ramp than the preview's (#361).
#[test]
fn latex_headings_are_set_on_the_preludes_ramp() {
    let out = latex::emit(&model_document());
    for (i, h) in heading::ramp().iter().take(6).enumerate() {
        let line = format!(
            "\\ksavheading{{{}}}{{גודל={{{}}},ריווח_לפני={{{}}},ריווח_אחרי={{{}}},משקל={{bold}}}}\n",
            i + 1,
            h.size,
            h.above,
            h.below
        );
        assert!(out.contains(&line), "{line} is not in\n{out}");
    }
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
         run `KSAV_BLESS=1 cargo test --test main -- latex::` and read the diff",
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
            tex::PACKAGES
                .iter()
                .any(|(file, _)| *file == format!("{name}.sty")),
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

/// #407: an outline of headings may break between two headings. LaTeX's
/// `\@afterheading` forbids a break after a heading (so it keeps with the body
/// that follows); between two headings that made the whole outline one
/// unbreakable block and the overflow shipped an empty page.
#[test]
fn an_outline_of_headings_breaks_between_them_with_no_overfull_page() {
    let Some(install) = install() else { return };
    let cache = cache("an_outline_of_headings_breaks_between_them_with_no_overfull_page");
    let mut body = String::new();
    for n in 1..=120 {
        body.push_str(&format!("#כותרת2[כותרת {n}]\n\n"));
    }
    let doc = Document::read(&body, &DocConfig::default(), &Assets::default());
    let built = tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    )
    .unwrap_or_else(|e| panic!("LuaLaTeX stopped: {e}"));
    assert!(
        !built.log.contains("Overfull \\vbox"),
        "the heading run overflowed the page again: {}",
        built
            .log
            .lines()
            .filter(|l| l.contains("Overfull"))
            .collect::<Vec<_>>()
            .join(" / ")
    );
    assert!(built.pdf.starts_with(b"%PDF"), "not a PDF");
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
    // An error in a file TeX reads beside the document, like reledmac's.
    let aux = tex::errors("./document.1:4: Extra }, or forgotten \\endgroup.\nl.4 }\n");
    assert_eq!(
        aux,
        ["./document.1:4: Extra }, or forgotten \\endgroup. l.4 }"]
    );
    assert!(tex::errors("Overfull \\hbox (badness 10000) in paragraph at lines 3--4\n").is_empty());
}

/// #271: an error TeX reports against an emitted line is reported against
/// the document's own line through the line map.
#[test]
fn a_tex_error_is_reported_against_the_documents_line() {
    let body = "פסקה ראשונה\n\nפסקה שניה\n\nפסקה שלישית\n";
    let doc = Document::read(body, &DocConfig::default(), &Assets::default());
    let (tex, map) = latex::emit_mapped(&doc);
    let line = tex
        .lines()
        .position(|l| l.contains("פסקה שלישית"))
        .map(|l| l + 1)
        .expect("the third paragraph in the emitted source");
    let mapped = tex::map_document_lines(
        vec![format!(
            "./document.tex:{line}: Undefined control sequence."
        )],
        &doc,
        &map,
    );
    assert_eq!(mapped.len(), 1);
    assert!(mapped[0].contains("document.ksav:5"), "{mapped:?}");
    assert!(!mapped[0].contains("document.tex"), "{mapped:?}");
    // An error in a file TeX reads beside the document is not touched.
    let aux = tex::map_document_lines(
        vec!["./document.1:4: Extra }, or forgotten \\endgroup.".to_owned()],
        &doc,
        &map,
    );
    assert_eq!(aux, ["./document.1:4: Extra }, or forgotten \\endgroup."]);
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

/// Every placement a channel can name: the ones with a real LaTeX form print
/// there, and the two approximated say so in the report.
#[test]
fn every_channel_placement_is_printed_where_it_asks_or_reported_approximate() {
    use ksav_engine::model::capability::{support, Feature, Support};
    use ksav_engine::model::Engine;
    use ksav_engine::model::Placement;
    let source =
        |place: &str| format!("#ערוץ(\"ב\", מיקום: \"{place}\")\n\nמלים#הערה(ערוץ: \"ב\")[גוף].\n");
    for (place, edge) in [
        (Placement::Side, "outside"),
        (Placement::Outside, "outside"),
        (Placement::Inside, "inside"),
        (Placement::Right, "right"),
        (Placement::Left, "left"),
    ] {
        let tex = written(&source(place.hebrew()));
        let body = body_of(&tex);
        assert!(
            body.contains(&format!("\\ksavside{{B}}{{{edge}}}{{גוף}}")),
            "{place:?} is not set in the margin on {edge}:\n{body}"
        );
        assert!(!tex.contains("\\ksavrefused"), "{place:?}: {tex}");
        assert_eq!(
            support(Engine::Latex, Feature::Channel(Some(place))),
            Support::Native,
            "{place:?} has a body the table does not call native"
        );
    }

    // At the foot, the default series.
    let foot = written(&source(Placement::Foot.hebrew()));
    assert!(body_of(&foot).contains("\\footnoteB{גוף}"), "{foot}");

    // A band above the text prints at the foot, and the table says so.
    let top = written(&source(Placement::Top.hebrew()));
    assert!(body_of(&top).contains("\\footnoteB{גוף}"), "{top}");
    assert!(matches!(
        support(Engine::Latex, Feature::Channel(Some(Placement::Top))),
        Support::Approximate(_)
    ));
    // A band in the body likewise, for now.
    let body_place = written(&source(Placement::Body.hebrew()));
    assert!(
        body_of(&body_place).contains("\\footnoteB{גוף}"),
        "{body_place}"
    );
    assert!(matches!(
        support(Engine::Latex, Feature::Channel(Some(Placement::Body))),
        Support::Approximate(_)
    ));

    // Kept and printed at the end, on a sheet of its own, or at each section.
    for place in [
        Placement::SectionEnd,
        Placement::DocumentEnd,
        Placement::File,
    ] {
        let tex = written(&source(place.hebrew()));
        let body = body_of(&tex);
        assert!(
            body.contains("\\ksavendnote{B}{B0}{גוף}"),
            "{place:?} is not kept:\n{body}"
        );
        assert!(
            body.contains("\\ksavendnotes{B0}"),
            "{place:?} is not printed:\n{body}"
        );
        assert_eq!(
            support(Engine::Latex, Feature::Channel(Some(place))),
            Support::Native,
            "{place:?} has a kept body the table does not call native"
        );
        if place == Placement::File {
            assert!(body.contains("\\ksavsheet"), "{body}");
        }
    }
}

#[test]
fn side_notes_build_with_lualatex() {
    let Some(install) = install() else { return };
    let cache = cache("side_notes_build_with_lualatex");
    let doc = Document::read(
        "#ערוץ(\"ב\", מיקום: \"outside\")\n#ערוץ(\"ג\", מיקום: \"right\")\n         #ערוץ(\"ד\", מיקום: \"inside\")\n#ערוץ(\"ה\", מיקום: \"left\")\n         #ערוץ(\"ו\", מיקום: \"side\")\n\n         מלים#הערה(ערוץ: \"ב\")[בחוץ]#הערה(ערוץ: \"ג\")[מימין]#הערה(ערוץ: \"ד\")[בפנים]          #הערה(ערוץ: \"ה\")[משמאל]#הערה(ערוץ: \"ו\")[בצד].\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = latex::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF")),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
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
        map.contains(
            "\\ksavfontfile{Frank Ruhl Hofshi}{FrankRuhlHofshi-Regular.otf}{Path=./,BoldFont=FrankRuhlHofshi-Bold.otf,ItalicFont=FrankRuhlHofshi-Regular.otf,ItalicFeatures={FakeSlant=0.2},BoldItalicFont=FrankRuhlHofshi-Bold.otf,BoldItalicFeatures={FakeSlant=0.2}}"
        ),
        "{map}",
    );
    assert!(
        map.contains(
            "{DavidLibre-Regular.ttf}{Path=./,BoldFont=DavidLibre-Bold.ttf,ItalicFont=DavidLibre-Regular.ttf,ItalicFeatures={FakeSlant=0.2},BoldItalicFont=DavidLibre-Bold.ttf,BoldItalicFeatures={FakeSlant=0.2}}"
        ),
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

#[test]
fn every_body_in_ksav_sty_is_a_ksav_command() {
    // The built-in commands, and the prelude's own (like ברך).
    let aliases = ksav_engine::diagnostics::command_aliases(include_str!("../typst/ksav.typ"));
    let names: Vec<&str> = ksav_engine::commands::COMMANDS
        .iter()
        .map(|c| c.he)
        .chain(aliases.iter().map(|(_, he)| he.as_str()))
        .collect();
    let bodies = latex::bodies();
    // A reader that stopped finding `\ksavdefine` would check nothing and pass.
    assert!(
        bodies.len() >= 20,
        "only {} bodies were read out of ksav.sty",
        bodies.len()
    );
    for name in bodies.keys() {
        assert!(
            names.contains(name),
            "ksav.sty defines {name}, which is no Ksav command"
        );
    }
}

#[test]
fn a_body_reads_its_shape_off_its_spec() {
    let shape = |name| latex::body(name).map(|b| (b.positional, b.named));
    assert_eq!(shape("שער"), Some((1, true)));
    assert_eq!(shape("סעיף"), Some((2, true)));
    assert_eq!(shape("מרכז"), Some((1, false)));
    assert_eq!(shape("מעבר_פסקה"), Some((0, false)));
    assert_eq!(shape("לא_קיים"), None);
}

#[test]
fn a_command_with_a_body_is_called_with_its_arguments() {
    let body = |source: &str| body_of(&written(source)).trim().to_string();
    assert_eq!(body("#מרכז[שלום]"), "\\ksavcall{מרכז}{שלום}");
    // A body that takes named arguments always gets its `[…]`, so a `[`
    // written after it is never read as one.
    assert_eq!(body("#שער[כותרת]"), "\\ksavcall{שער}[]{כותרת}");
    assert_eq!(body("#מרווח(מידה: 2cm)"), "\\ksavcall{מרווח}[מידה={2cm}]");
    // Typst's point is TeX's big point; a share of the line, of \linewidth.
    assert_eq!(body("#חסר(רוחב: 12pt)"), "\\ksavcall{חסר}[רוחב={12bp}]");
    assert_eq!(
        body("#חסר(רוחב: 50%)"),
        "\\ksavcall{חסר}[רוחב={0.5\\linewidth}]"
    );
    assert_eq!(body("#סעיף(\"א\")[גוף]"), "\\ksavcall{סעיף}[]{א}{גוף}");
}

#[test]
fn a_call_its_body_cannot_take_is_refused_and_says_why() {
    use ksav_engine::model::capability::{support, Feature, Support};
    use ksav_engine::model::Engine;
    let shape = |positional, named| {
        support(
            Engine::Latex,
            Feature::Signature {
                command: "מרכז",
                positional,
                named,
                lists: 0,
                maps: 0,
            },
        )
    };
    assert_eq!(shape(1, false), Support::Native);
    assert!(matches!(shape(2, false), Support::Refused(_)));
    assert!(matches!(shape(1, true), Support::Refused(_)));
    let tex = written("#מרווח(מידה: 1fr)");
    assert!(body_of(&tex).contains("\\ksavrefused{"), "{tex}");
    assert!(!body_of(&tex).contains("\\ksavcall"), "{tex}");
}

#[test]
fn the_look_register_is_handed_to_ksav_sty() {
    let tex = written("שלום");
    let looks: Vec<&str> = tex
        .lines()
        .filter(|l| l.starts_with("\\ksavlook{"))
        .collect();
    assert!(looks.contains(
        &"\\ksavlook{הערת_צד}{גוון={{HTML}{EFF6FF}},קו={{HTML}{2563EB}},מרווח={12bp},רדיוס={6bp},רוחב={1\\linewidth}}"
    ), "{looks:#?}");
    assert!(looks.contains(
        &"\\ksavlook{תיבה}{מסגרת={0.75bp},מסגרת_צבע={{HTML}{969696}},מרווח={12bp},רדיוס={6bp},רוחב={1\\linewidth}}"
    ), "{looks:#?}");
    assert!(
        looks.contains(&"\\ksavlook{ציון}{גודל={0.85em},צבע={{HTML}{5F5F5F}},סוגריים={true}}"),
        "{looks:#?}"
    );
    // A class the register leaves empty gets no line.
    assert!(
        !looks.iter().any(|l| l.starts_with("\\ksavlook{ערך}")),
        "{looks:#?}"
    );
}

#[test]
fn every_command_body_builds_with_lualatex() {
    let Some(install) = install() else { return };
    let cache = cache("every_command_body_builds_with_lualatex");
    let source = "#שער[שער] #תת_שער[תת שער] #מקור[מקור]\n\n\
        #הערת_צד[הערה] #אזהרה[אזהרה] #הצלחה[הצלחה] #תיבה(מרווח: 4pt, רדיוס: 0pt)[תיבה]\n\n\
        #ציטוט[ציטוט] #סעיף(\"א\")[סעיף] #פסוק(\"בראשית א, א\")[בראשית ברא]\n\n\
        #מרכז[מרכז] #שמאל[שמאל] #משמאל_לימין[left to right] #גדול[גדול] #הזחה[הזחה]\n\n\
        א#רווח_אופקי(מידה: 2em)ב #מרווח(מידה: 1cm) #חסר() #קו_מפריד #מעבר_פסקה ג #מעבר_טור ד";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

#[test]
fn completion_does_not_dim_a_command_with_a_body() {
    use ksav_engine::model::capability::command_support;
    use ksav_engine::model::Engine;
    // An approximation is dimmed on purpose (a formula's source is set as
    // text, and `a_formula_in_a_tex_engine_is_reported_as_text` holds that
    // report). What a body rules out is a *refusal*: a command the engine
    // prints must never be offered as unsupported.
    let refused: Vec<&str> = command_support()
        .into_iter()
        .filter(|s| s.engine == Engine::Latex && s.kind == "refused")
        .map(|s| s.command)
        .collect();
    for name in latex::bodies().keys() {
        assert!(
            !refused.contains(name),
            "{name} has a LaTeX body but completion refuses it"
        );
    }
}

#[test]
fn a_document_replaces_a_body_in_an_escape_block() {
    let Some(install) = install() else { return };
    let cache = cache("a_document_replaces_a_body_in_an_escape_block");
    let source = "#לטך(`\\ksavdefine{מרכז}{+m}{[[#1]]}`)\n\n#מרכז[שלום]";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(tex.contains("\\ksavdefine{מרכז}"), "{tex}");
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// A channel's columns, or its run-in move, are reledmac's arrangement of
/// its series, and LuaLaTeX sets them.
#[test]
fn a_channel_is_arranged_as_its_columns_say() {
    let source = "#ערוץ(\"ב\", טורים: 2)\n\n#ערוץ(\"ג\", טורים: 3)\n\n\
        #ערוץ(\"ד\", גלישה: (\"רצף\",))\n\n#ערוץ(\"ה\")\n\n\
        מלים#הערה(ערוץ: \"ב\")[א]#הערה(ערוץ: \"ג\")[ב]#הערה(ערוץ: \"ד\")[ג]#הערה(ערוץ: \"ה\")[ד].\n";
    let tex = written(source);
    for line in [
        "\\ksavchannel{B}{ב}{foot}{twocol}{familiar}",
        "\\ksavchannel{C}{ג}{foot}{threecol}{familiar}",
        "\\ksavchannel{D}{ד}{foot}{paragraph}{familiar}",
        "\\ksavchannel{E}{ה}{foot}{normal}{familiar}",
    ] {
        assert!(tex.contains(line), "{line} in {tex}");
    }
    let Some(install) = install() else { return };
    let cache = cache("a_channel_is_arranged_as_its_columns_say");
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// Built with LuaLaTeX when TeX is here; the source on failure.
fn builds(test: &str, source: &str, config: &DocConfig) {
    let Some(install) = install() else { return };
    let cache = cache(test);
    let doc = Document::read(source, config, &Assets::default());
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

/// LaTeX has five built-in heading commands and the prelude's ramp six sizes,
/// so a sixth level has a command of its own (#472) and every deeper level is
/// written with its own number rather than flattened to the sixth (#484).
#[test]
fn a_sixth_heading_level_has_its_own_command() {
    let source = "#כותרת5[חמישית]\n\n#כותרת6[שישית]\n\nטקסט.\n\n#כותרת(רמה: 7)[שביעית]\n\nסוף.\n";
    let tex = written(source);
    for line in [
        "\\subparagraph{חמישית}",
        "\\subsubparagraph{שישית}",
        "\\ksavdeepheading{7}{שביעית}",
    ] {
        assert!(tex.contains(line), "{line} is not in\n{tex}");
    }
    builds(
        "a_sixth_heading_level_has_its_own_command",
        source,
        &DocConfig::default(),
    );
}

/// Depths 10, 12 and 30 each keep their number in the LaTeX emission and get
/// a look of their own, with nothing clamped to the sixth (#484).
#[test]
fn headings_deeper_than_nine_keep_their_depth_in_latex() {
    let mut source = String::new();
    for lvl in [10, 12, 30] {
        source.push_str(&format!("#כותרת(רמה: {lvl})[רמה{lvl}]\n\nגוף.\n\n"));
    }
    let tex = written(&source);
    for lvl in [10, 12, 30] {
        let want = format!("\\ksavdeepheading{{{lvl}}}{{רמה{lvl}}}");
        assert!(tex.contains(&want), "{want} is not in\n{tex}");
        assert!(tex.contains("\\ksavheadingwith{"), "{tex}");
    }
    assert!(!tex.contains("\\subsubparagraph{רמה10}"), "{tex}");
}

/// A heading level's settings reach the class, and one heading's own arguments
/// reach that heading (#468). Both are the prelude's model, not a second one.
#[test]
fn a_heading_level_and_one_heading_are_set_from_the_document() {
    let source = "#הגדרות_כותרת2(גודל: 2em)\n\n#כותרת1[ראשונה]\n\n#כותרת2[שניה]\n\n#כותרת1(גודל: 1.5em, יישור: left)[שלישית]\n\nגוף.\n";
    let tex = written(source);
    // Level 2 alone: 2em of its own 1.2 scale, 2.4 of the body.
    assert!(
        tex.contains("\\ksavheading{2}{גודל={2.4},"),
        "the level's own size did not reach the class:\n{tex}"
    );
    // One heading's own look goes beside it, never into the level's line.
    assert!(
        tex.contains("\\ksavheadingwith{גודל={2.1},") && tex.contains("יישור={left}"),
        "one heading's own arguments did not reach the class:\n{tex}"
    );
    assert!(tex.contains("\\section{ראשונה}"), "{tex}");
    assert!(tex.contains("\\subsection{שניה}"), "{tex}");
}

/// A numbering scheme set for a level or for all is printed as the heading's
/// number, inside its title, and reaches the contents with it (#468).
#[test]
fn a_heading_number_is_part_of_its_title() {
    let source = "#הגדרות_כותרות(מספור: \"1.\")\n\n#כותרת1[ראשונה]\n\nגוף.\n";
    let tex = written(source);
    assert!(
        tex.contains("\\section{\\ksavheadnumber{1.}ראשונה}"),
        "the heading's number is not part of its title:\n{tex}"
    );
}

/// A captioned picture builds: the caption's `\thefigure:` was read as one
/// control sequence while expl3 syntax made the colon a letter (#468).
#[test]
fn a_captioned_picture_builds_with_lualatex() {
    let Some(install) = install() else { return };
    let cache = cache("a_captioned_picture_builds_with_lualatex");
    let assets = model_assets();
    let doc = Document::read(
        "#תמונה(\"diagram.svg\", כיתוב: [תיאור הציור])\n",
        &DocConfig::default(),
        &assets,
    );
    match tex::build(&doc, &assets, &install, &cache, &AtomicBool::new(false)) {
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
    let _ = std::fs::remove_dir_all(&cache);
}

#[test]
fn numbered_lines_are_reledmacs_numbered_text() {
    let source = "#כותרת1[כותרת]\n\nפסקה ראשונה#הערה[הערה].\n\n#רשימה(פריט[פריט], פריט[עוד])\n\nפסקה שנייה.\n";
    let config = DocConfig {
        line_numbers: 5,
        ..DocConfig::default()
    };
    let doc = Document::read(source, &config, &Assets::default());
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\firstlinenum{5}\\linenumincrement{5}"),
        "{tex}"
    );
    let body = body_of(&tex);
    assert!(body.trim_start().starts_with("\\beginnumbering"), "{body}");
    assert!(body.contains("\\eledsection{כותרת}"), "{body}");
    assert!(
        body.contains("\\pstart פסקה ראשונה\\footnoteA{הערה}.\\pend"),
        "{body}"
    );
    assert!(body.contains("\\pstart \\begin{itemize}"), "{body}");
    assert!(body.trim_end().ends_with("\\endnumbering"), "{body}");
    assert!(
        !written(source).contains("\\beginnumbering"),
        "unnumbered by default"
    );
    builds(
        "numbered_lines_are_reledmacs_numbered_text",
        source,
        &config,
    );
}

/// A parallel pair carries its own `\beginnumbering` on each side. The text
/// outside the pair is still reledmac's numbered text, so a line number or a
/// critical note outside a pair is not left in a numbered-less body.
#[test]
fn the_text_around_a_parallel_pair_is_still_numbered() {
    let source = "#ערוץ(\"נוסחאות\", ראש: (\"שורה\", \"ציטוט\"))\n\n\
        פתיחה#הערה(ערוץ: \"נוסחאות\", ציטוט: \"פתיחה\")[נוסח] וסוף.\n\n\
        #מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[מקור א][תרגום א]\n\n\
        אחרית#הערה(ערוץ: \"נוסחאות\", ציטוט: \"אחרית\")[נוסח שני].\n";
    let tex = written(source);
    let body = body_of(&tex);
    let first_begin = body.find("\\beginnumbering").expect(body);
    let opening = body.find("פתיחה").expect(body);
    let first_note = body.find("\\Bfootnote{נוסח}").expect(body);
    let end_before_pair = body.find("\\endnumbering\n\\begin{pages}").expect(body);
    let pair_end = body.find("\\end{pages}\n\\Pages").expect(body);
    let second_begin = body[pair_end..]
        .find("\\beginnumbering")
        .map(|i| i + pair_end)
        .expect(body);
    let last_note = body.find("\\Bfootnote{נוסח שני}").expect(body);
    let last_end = body.rfind("\\endnumbering").expect(body);
    assert!(
        first_begin < opening
            && opening < first_note
            && first_note < end_before_pair
            && end_before_pair < pair_end
            && pair_end < second_begin
            && second_begin < last_note
            && last_note < last_end,
        "{body}"
    );
    assert!(
        !body.contains("\\begin{pages}\n\\pstart"),
        "the pair is not wrapped in a \\pstart: {body}"
    );
    builds(
        "the_text_around_a_parallel_pair_is_still_numbered",
        source,
        &DocConfig::default(),
    );
}

#[test]
fn a_channel_headed_by_line_and_quotation_is_a_critical_series() {
    let source = "#ערוץ(\"נוסחאות\", ראש: (\"שורה\", \"ציטוט\"))\n\n\
        #ערוץ(\"ציונים\", ראש: ())\n\n\
        שמע#הערה(ערוץ: \"נוסחאות\", ציטוט: \"שמע\")[גרסה אחרת] ישראל#הערה(ערוץ: \"ציונים\")[מקור] \
        ואהבת#הערה[רגילה].\n";
    let tex = written(source);
    assert!(
        tex.contains("\\ksavchannel{B}{נוסחאות}{foot}{normal}{critical}"),
        "{tex}"
    );
    assert!(
        tex.contains("\\ksavchannel{C}{ציונים}{foot}{normal}{critical}"),
        "{tex}"
    );
    assert!(
        tex.contains("\\ksavhidelinenumbers"),
        "lines numbered but not shown: {tex}"
    );
    let body = body_of(&tex);
    assert!(
        body.contains("שמע\\edtext{}{\\lemma{שמע}\\Bfootnote{גרסה אחרת}}"),
        "{body}"
    );
    assert!(
        body.contains("\\edtext{}{\\lemma{}\\Cfootnote[nonum,nosep]{מקור}}"),
        "{body}"
    );
    assert!(body.contains("\\footnoteA{רגילה}"), "{body}");
    let config = DocConfig {
        line_numbers: 1,
        ..DocConfig::default()
    };
    let numbered = latex::emit(&Document::read(source, &config, &Assets::default()));
    assert!(!numbered.contains("\\ksavhidelinenumbers"), "{numbered}");
    builds(
        "a_channel_headed_by_line_and_quotation_is_a_critical_series",
        source,
        &config,
    );
}

#[test]
fn a_critical_note_inside_a_note_follows_it() {
    let source =
        "#ערוץ(\"ב\", ראש: (\"שורה\",))\n\nמלה#הערה[חיצונית#הערה(ערוץ: \"ב\")[פנימית]] אחריה.\n";
    let body = body_of(&written(source)).to_string();
    let outer = body.find("\\footnoteA{").expect(&body);
    let inner = body
        .find("\\edtext{}{\\lemma{}\\Bfootnote[nosep]{פנימית}}")
        .expect(&body);
    assert!(outer < inner, "{body}");
    builds(
        "a_critical_note_inside_a_note_follows_it",
        source,
        &DocConfig::default(),
    );
}

/// A note on a note, more than one level, in the series each names: the
/// declared channel is series B and the built-in tiers take the next series
/// after the declarations, each with its own counter. The inner marks stay
/// where the writer put them and the inner texts follow the outermost note.
#[test]
fn a_note_on_a_note_of_its_own_series_is_kept_in_order() {
    let declared =
        "#ערוץ(\"ביאור\", מקור: \"הערה\")\n\nמלים#הערה[אב#הערה(ערוץ: \"ביאור\")[בן#הערה(ערוץ: \"ביאור\")[גד]]] עוד.\n";
    let tex = written(declared);
    assert!(tex.contains("\\usepackage[series={A,B}]{ksav}"), "{tex}");
    let body = body_of(&tex);
    assert!(body.contains("\\footnoteA{אב\\footnoteBmark{}}"), "{body}");
    assert!(
        body.contains("\\footnoteBtext{בן\\footnoteBmark{}}"),
        "{body}"
    );
    assert!(body.contains("\\footnoteBtext{גד}"), "{body}");
    builds("nested-channel-note", declared, &DocConfig::default());

    let tiered = "מלים#הערה[אב#הערה_ב[בן#הערה_ג[גד]]] עוד.\n";
    let tex = written(tiered);
    assert!(tex.contains("\\usepackage[series={A,B,C}]{ksav}"), "{tex}");
    let body = body_of(&tex);
    assert!(body.contains("\\footnoteA{אב\\footnoteBmark{}}"), "{body}");
    assert!(
        body.contains("\\footnoteBtext{בן\\footnoteCmark{}}"),
        "{body}"
    );
    assert!(body.contains("\\footnoteCtext{גד}"), "{body}");
    builds("nested-tier-note", tiered, &DocConfig::default());
}

/// A channel named by a note and never declared is a series of its own, not
/// folded into the default series.
#[test]
fn an_undeclared_channel_is_a_series_of_its_own() {
    let tex = written("אב#הערה(ערוץ: \"מקורות\")[מקור] גד#הערה[רגילה].\n");
    assert!(tex.contains("\\usepackage[series={A,B}]{ksav}"), "{tex}");
    let body = body_of(&tex);
    assert!(body.contains("\\footnoteB{מקור}"), "{body}");
    assert!(body.contains("\\footnoteA{רגילה}"), "{body}");
}

/// A command the document defines (`#let`) prints in LaTeX through the body
/// the document gives it in a `#לטך` block, which the writer moves into the
/// preamble so it is declared before any call.
#[test]
fn a_documents_own_command_prints_through_its_latex_body() {
    let source = "#let שלי(גוף, צבע: \"אדום\") = text(fill: red)[#גוף]\n\n\
        #לטך(`\\ksavdefine{שלי}{O{}+m}{\\textbf{#2}}`)\n\n\
        פסקה #שלי[שלום] ועוד #שלי(צבע: \"כחול\")[עולם].\n";
    let tex = written(source);
    let (preamble, _) = tex.split_once("\\begin{document}").unwrap();
    let after_ksav = preamble.split_once("]{ksav}").unwrap().1;
    assert!(after_ksav.contains("\\ksavdefine{שלי}{O{}+m}"), "{tex}");
    let body = body_of(&tex);
    assert!(!body.contains("\\ksavdefine"), "{body}");
    assert!(!body.contains("\\ksavrefused"), "{body}");
    assert!(body.contains("\\ksavcall{שלי}[]{שלום}"), "{body}");
    assert!(body.contains("\\ksavcall{שלי}[צבע={כחול}]{עולם}"), "{body}");

    let Some(install) = install() else { return };
    let cache = cache("a_documents_own_command_prints_through_its_latex_body");
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// A list is a group sequence inside the argument's braces, and a dictionary
/// is a nested `key={value}` list; a body's spec says which argument is which.
#[test]
fn a_list_and_a_map_argument_reach_a_body() {
    use ksav_engine::model::capability::{support, ArgShape, Feature, Support};
    use ksav_engine::model::Engine;
    let source = "#let שלי(פריטים, הגדרות) = [#פריטים]\n\n        #לטך(`\\ksavdefine{שלי}{lk}{\\textbf{#1} (#2)}`)\n\n        פסקה #שלי((\"א\", \"ב\"), (שם: \"ערך\", שני: 2)).\n";
    let tex = written(source);
    let body = body_of(&tex);
    assert!(
        body.contains("\\ksavcall{שלי}{{א}{ב}}{שם={ערך},שני={2}}"),
        "the list and the map did not reach the body:\n{body}"
    );
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    assert_eq!(
        support(Engine::Latex, Feature::Argument(ArgShape::List)),
        Support::Native
    );
    assert_eq!(
        support(Engine::Latex, Feature::Argument(ArgShape::Map)),
        Support::Native
    );

    // The same call where the body asks for plain arguments is refused.
    let wrong = written("#לטך(`\\ksavdefine{שלי}{mm}{#1#2}`)\n\n#שלי((\"א\", \"ב\"))\n");
    assert!(
        body_of(&wrong).contains("\\ksavrefused"),
        "a list given to a plain argument was not refused:\n{wrong}"
    );

    let Some(install) = install() else { return };
    let cache = cache("a_list_and_a_map_argument_reach_a_body");
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF")),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// Without a LaTeX body, a call to the document's own command is refused,
/// and the refusal says how to give it one.
#[test]
fn a_documents_own_command_without_a_body_is_refused() {
    let tex = written("#let שלי(גוף) = [#גוף]\n\nפסקה #שלי[שלום].\n");
    let body = body_of(&tex);
    assert!(body.contains("\\ksavrefused"), "{body}");
    assert!(body.contains("ksavdefine"), "{body}");
    assert!(!body.contains("\\ksavcall"), "{body}");
}

/// A document's body for a vocabulary command replaces ksav.sty's, and the
/// call is judged by the document's spec.
#[test]
fn a_documents_body_for_a_vocabulary_command_is_the_one_called() {
    // ksav.sty's מרכז takes one argument; the document's takes a named one
    // too, so the writer gives it its `[…]`.
    let tex = written("#לטך(`\\ksavdefine{מרכז}{O{}+m}{[[#2]]}`)\n\n#מרכז[שלום]\n");
    let (preamble, _) = tex.split_once("\\begin{document}").unwrap();
    assert!(preamble.contains("\\ksavdefine{מרכז}{O{}+m}"), "{tex}");
    assert_eq!(body_of(&tex).trim(), "\\ksavcall{מרכז}[]{שלום}");
}

/// A knee (ברך): the text runs beside its neighbour and on under it, and a
/// short text still clears a tall neighbour. LuaLaTeX sets it with wrapfig.
#[test]
fn a_knee_is_wrapped_around_its_neighbour() {
    let source = "לפני.\n\n#ברך([בראשית ברא אלהים את השמים ואת הארץ והארץ היתה תהו ובהו], \
        תיבה[משנה])\n\nאחרי.\n\n#ברך(רוחב: 50%, גובה: 3cm)[קצר][#תיבה[שכן]]\n";
    let tex = written(source);
    let body = body_of(&tex);
    assert!(!body.contains("\\ksavrefused"), "{body}");
    assert!(body.contains("\\ksavcall{ברך}[]{"), "{body}");
    assert!(
        body.contains("\\ksavcall{ברך}[רוחב={0.5\\linewidth},גובה={3cm}]{קצר}"),
        "{body}"
    );
    let Some(install) = install() else { return };
    let cache = cache("a_knee_is_wrapped_around_its_neighbour");
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    match tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    ) {
        Ok(built) => assert!(built.pdf.starts_with(b"%PDF"), "not a PDF"),
        Err(tex::BuildError::Failed { errors, .. }) => {
            panic!("LuaLaTeX stopped:\n{}\n{tex}", errors.join("\n"))
        }
        Err(e) => panic!("{e}"),
    }
    let _ = std::fs::remove_dir_all(&cache);
}

/// `numbering` is page numbers, not section numbers (#354), and the knee's
/// vertical skip is evaluated before it reaches `\skip_vertical:n` (#333).
#[test]
fn headings_are_never_numbered_and_the_knee_skip_is_a_dimension() {
    let sty = include_str!("../src/model/ksav.sty");
    assert!(
        sty.contains("\\setcounter{secnumdepth}{-\\maxdimen}")
            && sty.contains("\\bool_if:NF \\l__ksav_pagenumbers_bool { \\pagestyle{empty} }"),
        "ksav.sty must always suppress heading numbers and use the numbering flag for pages"
    );
    assert!(
        !sty.contains("\\skip_vertical:n { \\baselineskip *"),
        "a dimension expression left inside skip_vertical prints `* (...)`"
    );
    assert!(
        sty.contains("\\dim_set:Nn \\l_tmpa_dim\n          { \\baselineskip * (\\value{WF@wrappedlines} - 1) }"),
        "the knee skip is evaluated into a dimension first"
    );
}

/// #332: a note two deep keeps all three texts, in order, in the LaTeX the
/// writer emits. The inner note is hoisted after the outer note and its own
/// inner note follows it, not the other way round.
#[test]
fn a_note_two_deep_prints_all_three_texts_in_latex() {
    let tex = written("מלים#הערה[אחת#הערה[שתיים#הערה[שלוש]]] ועוד.\n");
    let body = body_of(&tex).to_string();
    for text in ["אחת", "שתיים", "שלוש"] {
        assert!(body.contains(text), "{text} missing from {body}");
    }
    let two = body
        .find("\\footnoteAtext{שתיים\\footnoteAmark{}}")
        .expect(&body);
    let three = body.find("\\footnoteAtext{שלוש}").expect(&body);
    assert!(two < three, "{body}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
}

#[test]
fn a_paragraph_in_a_heading_note_does_not_end_the_heading_argument() {
    let source = "#כותרת1[כותרת#הערה[פסקה ראשונה.\n\nפסקה שנייה.]]\n\nגוף.\n";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\footnoteAtext{"),
        "the heading's note is set after the heading, where a paragraph cannot end it:\n{tex}"
    );
    let heading = tex.split("\\footnoteAtext{").next().unwrap_or("");
    assert!(
        !heading.contains("פסקה ראשונה"),
        "and the note's body is not inside the heading's argument:\n{tex}"
    );
    builds("heading-paragraph-note", source, &DocConfig::default());
}

#[test]
fn a_table_is_a_longtable_and_a_tabulate_in_the_tex_writers() {
    let source = "#טבלה(עמודות: 2, כותרת_תא[שם], תא[ערך], תא[שורה], תא[שנייה])";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let out = latex::emit(&doc);
    assert!(
        out.contains("\\begin{longtable}{ll}"),
        "a long table, so a long one breaks:\n{out}"
    );
    assert!(
        out.contains("\\textbf{שם}"),
        "a header cell is bold:\n{out}"
    );
    assert!(out.contains("\\end{longtable}"), "the table closes:\n{out}");
    let out = context::emit(&doc);
    assert!(
        out.contains("\\starttabulate[|l|l|]"),
        "two ConTeXt columns:\n{out}"
    );
    assert!(out.contains("{\\bf שם}"), "the header cell is bold:\n{out}");
    assert!(
        out.contains("\\stoptabulate"),
        "the tabulate closes:\n{out}"
    );
}

/// A table cell holding a second paragraph or a list cannot sit in an `l`
/// column: LaTeX is in LR mode there and stops on the blank line or on the
/// block environment (#502).
#[test]
fn a_table_cell_that_holds_blocks_gets_a_paragraph_column() {
    let plain = "#טבלה(עמודות: 2, כותרת_תא[שם], תא[ערך], תא[שורה], תא[שנייה])";
    let doc = Document::read(plain, &DocConfig::default(), &Assets::default());
    let out = latex::emit(&doc);
    assert!(
        out.contains("\\begin{longtable}{ll}"),
        "a table of plain cells keeps its `l` columns:\n{out}"
    );

    let two_paragraphs = "#טבלה(עמודות: 2, תא[פסקה א\n\nפסקה ב], תא[ערך])";
    let doc = Document::read(two_paragraphs, &DocConfig::default(), &Assets::default());
    let out = latex::emit(&doc);
    assert!(
        out.contains("\\begin{longtable}{p{"),
        "a cell with two paragraphs needs paragraph columns:\n{out}"
    );
    assert!(
        !out.contains("\\begin{longtable}{l"),
        "no bare `l` column next to a block cell:\n{out}"
    );

    let list = "#טבלה(עמודות: 2, תא[#רשימה(פריט[א], פריט[ב])], תא[ערך])";
    let doc = Document::read(list, &DocConfig::default(), &Assets::default());
    let out = latex::emit(&doc);
    assert!(
        out.contains("\\begin{longtable}{p{"),
        "a list in a cell needs paragraph columns:\n{out}"
    );
    assert!(
        out.contains("itemize"),
        "the list itself is still written:\n{out}"
    );
}

/// #331: an anchor is one identifier under both TeX writers, including every
/// character each dialect reads specially.
#[test]
fn both_tex_writers_name_an_anchor_the_same() {
    let name = "a:b,c[d]|e#f%g\\h{i}j";
    let typed = ksav_engine::escape::string_literal(name);
    let body = format!("#סמן({typed}) #הפניה({typed})\n");
    let doc = Document::read(&body, &DocConfig::default(), &Assets::default());
    let grab = |tex: &str, open: &str| {
        let at = tex.find(open).unwrap_or_else(|| panic!("{open} in {tex}")) + open.len();
        let end = tex[at..].find('}').unwrap() + at;
        tex[at..end].to_owned()
    };
    let l = latex::emit(&doc);
    let c = context::emit(&doc);
    let (la, lr) = (grab(&l, "\\ksavanchor{"), grab(&l, "\\ksavref{"));
    let (ca, cr) = (grab(&c, "\\ksavanchor{"), grab(&c, "\\ksavref{"));
    assert_eq!(la, lr);
    assert_eq!(ca, cr);
    assert_eq!(la, ca, "LaTeX and ConTeXt name one anchor differently");
    assert_eq!(la, "ksav-a_b_c_d__e_f_g_h_i_j");
}

/// #294: an image's name cannot inject TeX, replace a generated file, or
/// collide with another folder's image; the writer and `source_files` agree.
#[test]
fn image_names_are_plain_unique_and_never_a_generated_file() {
    let names = ["a b%#.png", "x/a.png", "y/a.png", "document.tex"];
    let assets = Assets {
        files: names
            .iter()
            .enumerate()
            .map(|(i, name)| ksav_engine::assets::Asset {
                name: (*name).to_owned(),
                bytes: std::sync::Arc::new(vec![b'a' + i as u8; 8]),
            })
            .collect(),
        fonts: Vec::new(),
    };
    let files = latex::source_files(
        &Document::read("שלום\n", &DocConfig::default(), &assets),
        &assets,
    );
    let mut image_names: Vec<String> = names.iter().map(|n| latex::image_file(n)).collect();
    image_names.sort();
    image_names.dedup();
    assert_eq!(image_names.len(), names.len(), "four distinct names");
    for name in &image_names {
        assert!(
            name.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.'),
            "plain name: {name}"
        );
        assert!(
            files.iter().any(|(n, _)| n == name),
            "{name} is handed to TeX"
        );
    }
    let generated: Vec<_> = files.iter().filter(|(n, _)| n == "document.tex").collect();
    assert_eq!(generated.len(), 1, "only the generated document.tex");
    assert!(
        String::from_utf8_lossy(&generated[0].1).contains("\\begin{document}"),
        "generated document.tex is the writer's"
    );
    let tex = latex::emit(&Document::read(
        "#תמונה(\"x/a.png\")\n\n#תמונה(\"y/a.png\")\n",
        &DocConfig::default(),
        &assets,
    ));
    assert!(
        tex.contains(&format!("\\ksavimage{{{}}}", latex::image_file("x/a.png"))),
        "{tex}"
    );
    assert!(
        tex.contains(&format!("\\ksavimage{{{}}}", latex::image_file("y/a.png"))),
        "{tex}"
    );
}

/// The Lua sandbox script is a generated build file too: an image or a font
/// called `ksav-sandbox.lua` must not be written over it under that name.
#[test]
fn the_lua_sandbox_script_cannot_be_taken_by_a_document_file() {
    let assets = Assets {
        files: vec![ksav_engine::assets::Asset {
            name: "ksav-sandbox.lua".to_owned(),
            bytes: std::sync::Arc::new(b"-- replaced".to_vec()),
        }],
        fonts: vec![ksav_engine::assets::Asset {
            name: "ksav-sandbox.lua".to_owned(),
            bytes: std::sync::Arc::new(b"-- replaced".to_vec()),
        }],
    };
    let files = latex::source_files(
        &Document::read("שלום\n", &DocConfig::default(), &assets),
        &assets,
    );
    let sandbox: Vec<_> = files
        .iter()
        .filter(|(n, _)| n == "ksav-sandbox.lua")
        .collect();
    assert_eq!(sandbox.len(), 1, "only the generated sandbox script");
    let text = String::from_utf8_lossy(&sandbox[0].1);
    assert!(
        text.contains("KSAV_TEX_JOB_DIR"),
        "the sandbox script is the writer's, not the document's: {text}"
    );
}

/// #292: a document's own Lua cannot open a file in a restricted build.
#[test]
fn a_latex_escape_cannot_open_a_file() {
    let Some(install) = install() else { return };
    let cache = cache("a_latex_escape_cannot_open_a_file");
    let target = cache.join("pwned.txt");
    let _ = std::fs::remove_file(&target);
    let body = format!(
        "#לטך(`\\directlua{{pcall(function() io.output([[{0}]]) io.write('pwn') io.output():close() end) \
         pcall(function() local _, open = debug.getupvalue(io.open, 1) open([[{0}]], 'w'):close() end) \
         local f=io.open([[{0}]], 'w') if f then f:write('pwn') f:close() end}}`)\n\nשלום\n",
        target.display()
    );
    let doc = Document::read(&body, &DocConfig::default(), &Assets::default());
    let _ = tex::build(
        &doc,
        &Assets::default(),
        &install,
        &cache,
        &AtomicBool::new(false),
    );
    assert!(!target.exists(), "Lua in an escape block opened a file");
    let _ = std::fs::remove_dir_all(&cache);
}

/// #293: a build past its deadline is killed and says so, rather than pinning
/// a thread forever.
#[cfg(unix)]
#[test]
fn a_build_past_its_deadline_is_stopped() {
    use std::os::unix::fs::PermissionsExt as _;
    let base = cache("a_build_past_its_deadline_is_stopped");
    let fake = base.join("lualatex");
    std::fs::write(&fake, "#!/bin/sh\nsleep 5\n").unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let install = tex::Install {
        lualatex: fake,
        source: tex::Source::System,
        missing: Vec::new(),
    };
    let jobs = base.join("jobs");
    std::fs::create_dir_all(&jobs).unwrap();
    let doc = Document::read("שלום\n", &DocConfig::default(), &Assets::default());
    let started = Instant::now();
    match tex::build_with_deadline(
        &doc,
        &Assets::default(),
        &install,
        &jobs,
        &AtomicBool::new(false),
        Duration::from_millis(150),
    ) {
        Err(tex::BuildError::Timeout("LuaLaTeX")) => {}
        other => panic!("expected Timeout, got {other:?}"),
    }
    assert!(started.elapsed() < Duration::from_secs(3));
    let _ = std::fs::remove_dir_all(&base);
}

/// A build that was stopped leaves its auxiliary file cut off, and TeX fails on
/// such a file: the next build of the same document starts from nothing.
#[cfg(unix)]
#[test]
fn a_stopped_build_does_not_spoil_the_next() {
    use std::os::unix::fs::PermissionsExt as _;
    let base = cache("a_stopped_build_does_not_spoil_the_next");
    let fake = base.join("lualatex");
    let slow = base.join("slow");
    std::fs::write(&slow, "").unwrap();
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\n\
             grep -q cut document.aux 2>/dev/null && exit 1\n\
             if [ -f '{}' ]; then echo cut > document.aux; exec sleep 5; fi\n\
             echo whole > document.aux\n\
             echo %PDF > document.pdf\n",
            slow.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let install = tex::Install {
        lualatex: fake,
        source: tex::Source::System,
        missing: Vec::new(),
    };
    let jobs = base.join("jobs");
    std::fs::create_dir_all(&jobs).unwrap();
    let doc = Document::read("שלום\n", &DocConfig::default(), &Assets::default());
    let build = |limit| {
        tex::build_with_deadline(
            &doc,
            &Assets::default(),
            &install,
            &jobs,
            &AtomicBool::new(false),
            limit,
        )
    };
    let stopped = build(Duration::from_millis(1500));
    assert!(
        matches!(stopped, Err(tex::BuildError::Timeout("LuaLaTeX"))),
        "{stopped:?}"
    );
    std::fs::remove_file(&slow).unwrap();
    let next = build(Duration::from_secs(30));
    assert!(next.is_ok(), "{next:?}");
    let _ = std::fs::remove_dir_all(&base);
}

/// #293: the cache is capped by pruning the oldest job directories.
#[test]
fn old_job_dirs_are_pruned() {
    let cache = cache("old_job_dirs_are_pruned");
    for i in 0..20 {
        let d = cache.join(format!("latex-{i:016x}"));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("x"), b"x").unwrap();
    }
    let keep = cache.join("shared");
    std::fs::create_dir_all(&keep).unwrap();
    tex::prune_jobs(&cache, 4, None);
    let left = std::fs::read_dir(&cache)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir() && e.file_name().to_string_lossy().starts_with("latex-"))
        .count();
    assert_eq!(left, 4);
    assert!(keep.is_dir(), "non-job directories are untouched");
    let _ = std::fs::remove_dir_all(&cache);
}

/// #292: the TeX cache is per-user and 0700, not a fixed name in /tmp.
#[test]
fn the_tex_cache_is_per_user_and_private() {
    let dir = tex::cache_dir();
    assert!(
        dir.ends_with(std::path::Path::new("ksav").join("tex")),
        "cache path {}",
        dir.display()
    );
    assert!(
        !dir.starts_with(std::env::temp_dir()),
        "the TeX cache is per user, not the shared temp dir: {}",
        dir.display()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "cache dir mode {mode:o}");
    }
}

/// #332: a note inside a note inside a note. The hoisting and slot bookkeeping
/// is invisible at depth one; here each body is set once, outermost first.
#[test]
fn a_note_two_deep_keeps_its_order_in_latex() {
    let doc = Document::read(
        "א#הערה[בחוץ #הערה[בפנים #הערה[עמוק]]]",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = latex::emit(&doc);
    let at = |word: &str| {
        assert_eq!(tex.matches(word).count(), 1, "{word} once:\n{tex}");
        tex.find(word).unwrap()
    };
    assert!(
        at("בחוץ") < at("בפנים") && at("בפנים") < at("עמוק"),
        "{tex}"
    );
}

/// A knee whose neighbour is a central block (#65) is refused in LaTeX: the
/// table says why and the writer says so in the document's place, rather than
/// setting the edge knee under a name that asked for the middle. The edge knee
/// in the same document still prints.
#[test]
fn a_central_knee_is_refused_in_latex() {
    let doc = Document::read(
        "#ברך(\"מילים\", [שכן], מיקום: \"מרכז\")\n\n#ברך(\"מילים\", [שכן])\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = latex::emit(&doc);
    assert_eq!(tex.matches("\\ksavrefused{").count(), 1, "{tex}");
    assert!(
        tex.contains("ברך with a central block") && tex.contains("wrapfig"),
        "{tex}"
    );
    assert!(body_of(&tex).contains("\\ksavcall{ברך}[]{"), "{tex}");
}

/// The package itself refuses a hand-written central knee (`\ksavcall` in an
/// escape block), and takes `מיקום` as a key so that the edge one is not an
/// unknown key.
#[test]
fn ksav_sty_takes_the_knee_placement_and_refuses_the_centre() {
    let sty = latex::KSAV_STY;
    assert!(
        sty.contains("מיקום .tl_set:N = \\l__ksav_knee_place_tl"),
        "{sty}"
    );
    assert!(
        sty.contains("\\str_if_eq:VnT \\l__ksav_knee_place_tl {מרכז}")
            && sty.contains("a central block is not set in LaTeX"),
        "ksav.sty does not refuse a hand-written central knee:\n{sty}"
    );
}

/// A `#` in a `\ksavdefine` body is a parameter token to xparse. An issue
/// number written raw there made LuaLaTeX refuse the whole package with
/// "Illegal parameter number in definition of \ksav cmd ...", so every one
/// in the package must be either a single parameter number or escaped.
#[test]
fn no_unescaped_hash_is_left_in_ksav_sty() {
    let mut bad = Vec::new();
    for (line_no, line) in latex::KSAV_STY.lines().enumerate() {
        let text = line.split('%').next().unwrap_or(line);
        let chars: Vec<char> = text.chars().collect();
        for (i, &c) in chars.iter().enumerate() {
            if c == '#' && (i == 0 || chars[i - 1] != '\\') {
                let next = chars.get(i + 1).copied();
                let after = chars.get(i + 2).copied();
                let param = matches!(next, Some('1'..='9')) && !matches!(after, Some('0'..='9'));
                let doubled = next == Some('#');
                if !param && !doubled {
                    bad.push((line_no + 1, line));
                }
            }
        }
    }
    assert!(bad.is_empty(), "unescaped # in ksav.sty: {bad:#?}");
}

/// Declaring the default channel by its own name (`הערה`) must not make a
/// second series of it: a plain `#הערה` and `#הערה(ערוץ: "הערה")` are one
/// channel, one series and one bin.
#[test]
fn naming_the_default_channel_in_a_declaration_keeps_one_series() {
    let source = "#ערוץ(\"הערה\", מיקום: \"סוף\")\n\n\
        אב#הערה[ראשונה] גד#הערה(ערוץ: \"הערה\")[שנייה].\n";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(tex.contains("\\usepackage[series={A}]{ksav}"), "{tex}");
    assert!(
        tex.contains("\\ksavchannel{A}{הערה}{end}{normal}{familiar}"),
        "{tex}"
    );
    let body = body_of(&tex);
    assert!(
        body.contains("\\ksavendnote{A}{A0}{ראשונה}")
            && body.contains("\\ksavendnote{A}{A0}{שנייה}"),
        "both notes are kept in the default series:\n{body}"
    );
    assert!(body.trim_end().ends_with("\\ksavendnotes{A0}"), "{body}");
    assert!(!tex.contains("\\ksavchannel{B}"), "{tex}");

    let ctx = context::emit(&doc);
    assert!(ctx.contains("\\definenote[ksavnoteA]"), "{ctx}");
    assert!(!ctx.contains("\\definenote[ksavnoteB]"), "{ctx}");
    assert!(
        ctx.contains("\\ksavendnote{A}{A0}{ראשונה}") && ctx.contains("\\ksavendnote{A}{A0}{שנייה}"),
        "{ctx}"
    );
    assert!(ctx.contains("\\ksavendnotes{A0}"), "{ctx}");
}

/// The built-in tier of `#הערה_בדרגה(2)` is the channel `הערה_ב`: declaring
/// that channel at the end of the document keeps the tier note there, and its
/// `ראש` makes the tier note a critical entry, as it does for `#הערה_ב`.
#[test]
fn a_tier_note_follows_the_channel_it_names() {
    let kept = "#ערוץ(\"הערה_ב\", מיקום: \"סוף\")\n\nאב#הערה_בדרגה(2)[בן].\n";
    let tex = written(kept);
    assert!(tex.contains("\\ksavchannel{B}{הערה_ב}{end}"), "{tex}");
    assert!(body_of(&tex).contains("\\ksavendnote{B}{B0}{בן}"), "{tex}");
    assert!(body_of(&tex).contains("\\ksavendnotes{B0}"), "{tex}");
    assert!(!body_of(&tex).contains("\\footnoteB{בן}"), "{tex}");

    let ctx = context::emit(&Document::read(
        kept,
        &DocConfig::default(),
        &Assets::default(),
    ));
    assert!(ctx.contains("\\ksavendnote{B}{B0}{בן}"), "{ctx}");
    assert!(ctx.contains("\\ksavendnotes{B0}"), "{ctx}");

    let critical = "#ערוץ(\"הערה_ב\", ראש: ())\n\nאב#הערה_בדרגה(2)[בן].\n";
    let tex = written(critical);
    assert!(
        tex.contains("\\ksavchannel{B}{הערה_ב}{foot}{normal}{critical}"),
        "{tex}"
    );
    assert!(tex.contains("\\ksavhidelinenumbers"), "{tex}");
    assert!(
        body_of(&tex).contains("\\Bfootnote[nonum,nosep]{בן}"),
        "{tex}"
    );
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
}

/// A kept note inside a table cell or a parallel side must reach its region:
/// the bins `Channels` computes are what `\ksavendnotes` later prints, and a
/// note missing from them is a note whose text is dropped in silence.
#[test]
fn a_kept_note_in_a_table_or_a_parallel_is_printed() {
    let table = "#אזור(\"מקורות\", מיקום: \"סוף\")\n\n\
        #טבלה(עמודות: 2, תא[א#הערה(אזור: \"מקורות\")[מקור]], תא[ב])\n";
    for (name, out) in [
        (
            "latex",
            latex::emit(&Document::read(
                table,
                &DocConfig::default(),
                &Assets::default(),
            )),
        ),
        (
            "context",
            context::emit(&Document::read(
                table,
                &DocConfig::default(),
                &Assets::default(),
            )),
        ),
    ] {
        assert!(
            out.contains("\\ksavendnote{A}{A0}{מקור}"),
            "{name}: the note is kept in the bin:\n{out}"
        );
        assert!(
            out.contains("\\ksavendnotes{A0}"),
            "{name}: the bin is printed at the region:\n{out}"
        );
    }

    let parallel = "#אזור(\"מקורות\", מיקום: \"סוף\")\n\n\
        #מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[מקור#הערה(אזור: \"מקורות\")[הערת מקור]][Translation]\n";
    for (name, out) in [
        (
            "latex",
            latex::emit(&Document::read(
                parallel,
                &DocConfig::default(),
                &Assets::default(),
            )),
        ),
        (
            "context",
            context::emit(&Document::read(
                parallel,
                &DocConfig::default(),
                &Assets::default(),
            )),
        ),
    ] {
        assert!(
            out.contains("\\ksavendnote{A}{A0}{הערת מקור}"),
            "{name}: the note in the parallel is kept:\n{out}"
        );
        assert!(
            out.contains("\\ksavendnotes{A0}"),
            "{name}: the bin is printed at the region:\n{out}"
        );
    }
}

/// A collected channel's own `כותרת` heads its entries in both TeX writers,
/// where a reader looks for it, and is not dropped.
#[test]
fn a_collected_channels_title_is_printed_above_its_entries() {
    let source = "#אזור(\"מקורות\", מיקום: \"סוף\")\n\
        #ערוץ(\"ביאור\", אזור: \"מקורות\", כותרת: [ביאורי הגר״א])\n\n\
        מלים#הערה(ערוץ: \"ביאור\")[טעם].\n";
    let tex = written(source);
    let body = body_of(&tex);
    let title = body.find("\\ksavchanneltitle{ביאורי הגר״א}").expect(body);
    let entries = body.find("\\ksavendnotes{B0}").expect(body);
    assert!(title < entries, "{body}");
    assert!(body.contains("\\ksavendnote{B}{B0}{טעם}"), "{body}");

    let ctx = context::emit(&Document::read(
        source,
        &DocConfig::default(),
        &Assets::default(),
    ));
    let title = ctx.find("\\ksavchanneltitle{ביאורי הגר״א}").expect(&ctx);
    let entries = ctx.find("\\ksavendnotes{B0}").expect(&ctx);
    assert!(title < entries, "{ctx}");
    assert!(ctx.contains("\\ksavendnote{B}{B0}{טעם}"), "{ctx}");
}

/// A quotation named by `ציטוט:` and asked for by the channel's `ראש`
/// heads a collected entry in both TeX writers, not only a critical note at
/// the page foot.
#[test]
fn a_collected_channels_quotation_heads_its_entry() {
    let source = "#ערוץ(\"ב\", מיקום: \"סוף\", ראש: (\"מספר\", \"ציטוט\"))\n\n\
        אב#הערה(ערוץ: \"ב\", ציטוט: \"אב\")[טעם].\n";
    let tex = written(source);
    assert!(
        tex.contains("\\ksavendnote{B}{B0}{\\textbf{אב}\\ טעם}"),
        "{tex}"
    );
    let ctx = context::emit(&Document::read(
        source,
        &DocConfig::default(),
        &Assets::default(),
    ));
    assert!(
        ctx.contains("\\ksavendnote{B}{B0}{{\\bf אב}\\ טעם}"),
        "{ctx}"
    );
}

/// A note filed into a region nothing prints — a name the document never
/// declared, or a declared region with no collecting placement and no
/// `#הצג_אזור` — is set at the page foot, as Typst sets it, rather than kept in
/// a bin no `\ksavendnotes` ever empties (its text would be dropped silently).
#[test]
fn a_note_in_a_region_nothing_prints_is_still_set_at_the_foot() {
    for (what, source) in [
        (
            "undeclared region",
            "מלים#הערה(אזור: \"טיפים\")[גוף ההערה] ועוד.\n",
        ),
        (
            "declared region with no collecting placement",
            "#אזור(\"טיפים\")\n\nמלים#הערה(אזור: \"טיפים\")[גוף ההערה] ועוד.\n",
        ),
        (
            "declared region placed at the foot",
            "#אזור(\"טיפים\", מיקום: \"רגל\")\n\nמלים#הערה(אזור: \"טיפים\")[גוף ההערה] ועוד.\n",
        ),
    ] {
        let doc = Document::read(source, &DocConfig::default(), &Assets::default());
        let tex = latex::emit(&doc);
        assert!(
            body_of(&tex).contains("\\footnoteA{גוף ההערה}"),
            "{what}: LaTeX dropped the note text:\n{tex}"
        );
        assert!(!tex.contains("\\ksavendnote"), "{what}: {tex}");
        let ctx = context::emit(&doc);
        assert!(
            ctx.contains("\\ksavnoteA{גוף ההערה}"),
            "{what}: ConTeXt dropped the note text:\n{ctx}"
        );
        assert!(!ctx.contains("\\ksavendnote"), "{what}: {ctx}");
    }

    // A region shown by hand is printed there even when it was never declared.
    let shown = "מלים#הערה(אזור: \"טיפים\")[גוף ההערה] ועוד.\n\n#הצג_אזור(\"טיפים\")\n";
    let doc = Document::read(shown, &DocConfig::default(), &Assets::default());
    assert!(latex::emit(&doc).contains("\\ksavendnotes{A0}"));
    assert!(context::emit(&doc).contains("\\ksavendnotes{A0}"));
}

/// A note on a side note is split: its mark stands in the margin note and its
/// text follows the side note, before any later note can take it.
#[test]
fn a_note_inside_a_side_note_hoists_after_it() {
    let source = "#ערוץ(\"צד\", מיקום: \"צד\")\n\n\
        אב#הערה(ערוץ: \"צד\")[בחוץ#הערה[פנים]] גד#הערה[אחרת].\n";
    let tex = written(source);
    let body = body_of(&tex).to_string();
    let side = body
        .find("\\ksavside{B}{outside}{בחוץ\\footnoteAmark{}}")
        .expect(&body);
    let inner = body.find("\\footnoteAtext{פנים}").expect(&body);
    let later = body.find("\\footnoteA{אחרת}").expect(&body);
    assert!(side < inner && inner < later, "{body}");
}

/// A channel declared inside a parallel side (or inside the leading document
/// a two-document declaration wraps) is a declaration of the document: its
/// placement and its letter are kept, not dropped with the side's blocks.
#[test]
fn a_channel_declared_inside_a_parallel_side_is_honoured() {
    let source = "#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[\
        #ערוץ(\"ביאור\", מיקום: \"סוף\")\n\nמקור#הערה(ערוץ: \"ביאור\")[הערת מקור]][Translation]\n";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(
        tex.contains("\\ksavchannel{B}{ביאור}{end}{normal}{familiar}"),
        "{tex}"
    );
    assert!(
        body_of(&tex).contains("\\ksavendnote{B}{B0}{הערת מקור}"),
        "{tex}"
    );
    assert!(body_of(&tex).contains("\\ksavendnotes{B0}"), "{tex}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");

    let ctx = context::emit(&doc);
    assert!(ctx.contains("\\definenote[ksavnoteB]"), "{ctx}");
    assert!(ctx.contains("\\ksavendnote{B}{B0}{הערת מקור}"), "{ctx}");
    assert!(ctx.contains("\\ksavendnotes{B0}"), "{ctx}");
}

/// Five notes on notes in the one default series: every level's mark stays
/// where the writer put it and every text follows the outermost note, in
/// order, and the document builds.
#[test]
fn five_deep_notes_in_one_series_hoist_in_order_and_build() {
    let source = "א#הערה[אב#הערה[בן#הערה[גד#הערה[הוי#הערה[זן]]]]] ת.\n";
    let tex = written(source);
    let body = body_of(&tex);
    let want = "\\footnoteA{אב\\footnoteAmark{}}\
        \\footnoteAtext{בן\\footnoteAmark{}}\
        \\footnoteAtext{גד\\footnoteAmark{}}\
        \\footnoteAtext{הוי\\footnoteAmark{}}\
        \\footnoteAtext{זן}";
    assert!(body.contains(want), "{body}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    builds(
        "five_deep_notes_in_one_series_hoist_in_order_and_build",
        source,
        &DocConfig::default(),
    );
}

/// Deep notes each in its own series, with niqqud and mixed direction in the
/// prose and notes; the bidi marks editors leave are dropped, LaTeX's
/// ligatures are broken, and lualatex sets the lot.
#[test]
fn deep_notes_in_each_series_with_niqqud_and_mixed_direction_build() {
    let source = "#ערוץ(\"ביאור\", מקור: \"הערה\")\n\n\
        \u{200f}בְּרֵאשִׁית#הערה[א#הערה(ערוץ: \"ביאור\")[ב#הערה_ג[ג#הערה_ד[ד#הערה_ה[ה]]]]] \
        (Rashi 12a) -- ת.\n";
    let tex = written(source);
    assert!(
        tex.contains("\\usepackage[series={A,B,C,D,E}]{ksav}"),
        "{tex}"
    );
    assert!(!tex.contains('\u{200f}'), "{tex}");
    let body = body_of(&tex);
    for want in [
        "\\footnoteA{א\\footnoteBmark{}}",
        "\\footnoteBtext{ב\\footnoteCmark{}}",
        "\\footnoteCtext{ג\\footnoteDmark{}}",
        "\\footnoteDtext{ד\\footnoteEmark{}}",
        "\\footnoteEtext{ה}",
        "בְּרֵאשִׁית",
        "(Rashi 12a)",
        "–",
    ] {
        assert!(body.contains(want), "{want:?} missing from:\n{body}");
    }
    builds(
        "deep_notes_in_each_series_with_niqqud_and_mixed_direction_build",
        source,
        &DocConfig::default(),
    );
}

/// A deep note on a note written inside a heading: the heading carries only
/// the mark and every text follows the heading, in order, before the body.
#[test]
fn a_deep_note_on_a_note_in_a_heading_keeps_every_text_after_it() {
    let source = "#כותרת1[ראש#הערה[אב#הערה_ב[בן#הערה_ג[גד]]]]\n\nגוף.\n";
    let tex = written(source);
    let body = body_of(&tex);
    let want = "\\footnoteAtext{אב\\footnoteBmark{}}\
        \\footnoteBtext{בן\\footnoteCmark{}}\
        \\footnoteCtext{גד}";
    assert!(body.contains(want), "{body}");
    let note = body.find("\\footnoteAtext{אב").expect(body);
    let prose = body.find("גוף.").expect(body);
    assert!(
        note < prose,
        "the heading's note texts must precede the body:\n{body}"
    );
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    builds(
        "a_deep_note_on_a_note_in_a_heading_keeps_every_text_after_it",
        source,
        &DocConfig::default(),
    );
}

/// Right, tiny, right-to-left and a page break are commands of the registry
/// with bodies of their own beside their siblings.
#[test]
fn right_tiny_rtl_and_pagebreak_have_latex_bodies() {
    for name in ["ימין", "קטן", "מימין_לשמאל", "מעבר_עמוד"] {
        assert!(latex::bodies().contains_key(name), "{name} has no body");
    }
    let source = "#ימין[א] #קטן[ב] #מימין_לשמאל[ג]\n\n#מעבר_עמוד\n\nד\n";
    let doc = Document::read(source, &DocConfig::default(), &Assets::default());
    let tex = latex::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    for word in ["א", "ב", "ג", "ד"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
}

/// A line break on a line of its own reaches LaTeX in vertical mode, where
/// `\newline` has no line to end; the body opens the line first and still
/// breaks the line when it stands inside one.
#[test]
fn a_line_break_on_its_own_line_starts_horizontally() {
    assert!(
        latex::KSAV_STY.contains("\\ksavdefine{מעבר_שורה}{}{ \\leavevmode\\newline }"),
        "the line-break body no longer starts a paragraph before breaking"
    );
    let doc = Document::read(
        "#מעבר_שורה\n\nא\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = latex::emit(&doc);
    assert!(tex.contains("\\ksavcall{מעבר_שורה}"), "{tex}");
}

#[test]
fn a_collected_index_registers_native_index_entries_and_prints_with_printindex() {
    let tex = written("#ערך(\"שבת\")[מלאכת בורר]\n\n#מפתח_ענינים()\n");
    assert!(tex.contains("\\usepackage{makeidx}"), "{tex}");
    assert!(tex.contains("\\makeindex"), "{tex}");
    assert!(tex.contains("\\index{"), "{tex}");
    assert!(tex.contains("שבת"), "{tex}");
    assert!(tex.contains("\\printindex"), "{tex}");
    assert!(tex.contains("\\section*{מפתח הענינים}"), "{tex}");
}

/// Notes on notes four deep: each level still has its own mark where it was
/// written and its own text after the outermost note, in order, once each.
#[test]
fn a_note_four_deep_keeps_every_level_once_and_in_order_in_latex() {
    let doc = Document::read(
        "א#הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = latex::emit(&doc);
    let at = |word: &str| {
        assert_eq!(tex.matches(word).count(), 1, "{word} once:\n{tex}");
        tex.find(word).unwrap()
    };
    assert!(
        at("רמה1") < at("רמה2") && at("רמה2") < at("רמה3") && at("רמה3") < at("רמה4"),
        "{tex}"
    );
    assert_eq!(tex.matches("\\footnoteAmark{}").count(), 3, "{tex}");
}

/// A font attached under the name of a file the LaTeX export writes itself
/// must not replace it, and two faces cannot share a file name in the job
/// directory.
#[test]
fn a_font_named_like_a_generated_file_is_handed_over_under_a_plain_one() {
    let bundled = ksav_engine::BUNDLED_FONTS[0].1;
    for name in [
        "document.tex",
        "ksav.sty",
        "ksav-fonts.tex",
        "DavidLibre-Regular.ttf",
    ] {
        let assets = Assets {
            files: vec![],
            fonts: vec![ksav_engine::assets::Asset {
                name: name.into(),
                bytes: std::sync::Arc::new(bundled.to_vec()),
            }],
        };
        let files = latex::font_files(&assets);
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        let mut unique = names.clone();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(
            unique.len(),
            names.len(),
            "duplicate file name for {name}: {names:?}"
        );
        let attached = files.last().unwrap();
        assert!(
            attached.0.starts_with("font-"),
            "a font called {name} kept a name that collides: {}",
            attached.0
        );
    }
}
