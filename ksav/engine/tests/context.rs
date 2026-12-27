//! The ConTeXt writer and the job runner that builds with it (`BACKENDS.md`
//! §9 step 8).
//!
//! As for LaTeX, the writer is held to a committed golden file,
//! `fixtures/context/model-document.tex`:
//!
//! ```text
//! cargo test --test main -- context::                  # is it current?
//! KSAV_BLESS=1 cargo test --test main -- context::     # make it current
//! ```
//!
//! The builds need a TeX Live with ConTeXt beside `lualatex`. Where there is
//! none they say so and pass, unless `KSAV_REQUIRE_TEX` is set.
//!
//! ConTeXt makes its format on the first build in a fresh cache, which takes
//! minutes; so the builds here share one cache, kept between runs, and take
//! turns on it.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use ksav_engine::assets::{Asset, Assets};
use ksav_engine::model::heading;
use ksav_engine::model::{context, Document, Engine, Unprintable};
use ksav_engine::{tex, DocConfig};

/// ConTeXt's heads for levels 1 to 6.
const HEADS: [&str; 6] = [
    "section",
    "subsection",
    "subsubsection",
    "subsubsubsection",
    "subsubsubsubsection",
    "subsubsubsubsubsection",
];

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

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

fn read(source: &str, unprintable: Unprintable) -> Document {
    let cfg = DocConfig {
        unprintable,
        ..DocConfig::default()
    };
    Document::read(source, &cfg, &Assets::default())
}

fn model_document() -> Document {
    let source = std::fs::read_to_string(fixture("model-document.ksav")).unwrap();
    read(&source, Unprintable::Stop)
}

#[test]
fn context_notes_split_and_headings_are_styled() {
    let out = context::emit(&model_document());
    assert!(
        out.contains("\\setupnote[ksavnoteA][split=tolerant,interlinespace=ksavnote]"),
        "notes must be allowed to continue across pages (#356), with their own line spacing (#463)"
    );
    for (name, h) in HEADS.iter().zip(heading::ramp()) {
        let line = format!(
            "\\ksavheading{{{name}}}{{גודל={{{}}},ריווח_לפני={{{}}},ריווח_אחרי={{{}}},משקל={{bold}}}}\n",
            h.size, h.above, h.below
        );
        assert!(
            out.contains(&line),
            "{line} is not in the preamble, so the level is not on the prelude's ramp (#356)"
        );
    }
}

/// A heading level's settings and one heading's own arguments reach the
/// environment's headings, as LaTeX's do (#468).
#[test]
fn a_heading_level_and_one_heading_are_set_from_the_document() {
    let doc = read(
        "#הגדרות_כותרת2(גודל: 2em)\n\n#כותרת1[ראשונה]\n\n#כותרת2[שניה]\n\n#כותרת1(גודל: 1.5em, יישור: left)[שלישית]\n\nגוף.\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    assert!(
        tex.contains("\\ksavheading{subsection}{גודל={2.4},"),
        "the level's own size did not reach the environment:\n{tex}"
    );
    assert!(
        tex.contains("\\ksavheadingwith{גודל={2.1},") && tex.contains("יישור={left}"),
        "one heading's own arguments did not reach the environment:\n{tex}"
    );
    assert!(tex.contains("\\section{ראשונה}"), "{tex}");
    assert!(tex.contains("\\subsection{שניה}"), "{tex}");
}

/// A numbering scheme set for a level or for all prints the heading's number
/// inside its title, and `\\placecontent` prints it with the title (#468).
#[test]
fn a_heading_number_is_part_of_its_title() {
    let doc = read(
        "#הגדרות_כותרות(מספור: \"1.\")\n\n#כותרת1[ראשונה]\n\nגוף.\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    assert!(
        tex.contains("\\section{\\ksavheadnumber{1.}ראשונה}"),
        "the heading's number is not part of its title:\n{tex}"
    );
}

#[test]
fn the_written_context_is_the_golden_file() {
    let wanted = context::emit(&model_document());
    let path = fixture("context/model-document.tex");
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
        "{} is not what the ConTeXt writer writes; \
         run `KSAV_BLESS=1 cargo test --test main -- context::` and read the diff",
        path.display(),
    );
}

#[test]
fn the_written_context_loads_the_environment_and_nothing_raw() {
    let tex = context::emit(&model_document());
    assert!(tex.contains("\\environment ksav-env"), "{tex}");
    assert!(tex.contains("\\starttext") && tex.trim_end().ends_with("\\stoptext"));
    assert!(!tex.contains("#let"), "{tex}");
    assert!(!tex.contains("\\begin{"), "no LaTeX in ConTeXt: {tex}");
}

#[test]
fn the_writer_refuses_only_what_the_table_refuses() {
    use ksav_engine::model::capability::{Report, Support};
    let doc = model_document();
    let refused = Report::of(&doc.body, Engine::Context)
        .gaps
        .iter()
        .filter(|g| matches!(g.support, Support::Refused(_)))
        .count();
    assert_eq!(
        context::emit(&doc).matches("\\ksavrefused{").count(),
        refused
    );
}

#[test]
fn each_channel_is_a_note_series_of_its_own() {
    let doc = read(
        "#ערוץ(\"ב\", טורים: 2)\n#ערוץ(\"ג\", גלישה: (\"רצף\",))\n\n\
         מלים#הערה[א]#הערה(ערוץ: \"ב\")[ב]#הערה(ערוץ: \"ג\")[ג].\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    for line in [
        // Right to left before any series is made: each takes its rule then.
        "\\ksavrighttoleftnotes\n\\definenote[ksavnoteA]",
        "\\definenote[ksavnoteB]",
        "\\setupnote[ksavnoteB][n=2]",
        "\\setupnote[ksavnoteC][paragraph=yes]",
        "\\ksavnoteA{א}\\ksavnoteB{ב}\\ksavnoteC{ג}",
    ] {
        assert!(tex.contains(line), "{line} in {tex}");
    }
}

#[test]
fn a_note_inside_a_note_follows_the_outer_one() {
    let doc = read(
        "מלים#הערה[בחוץ#הערה[בפנים#הערה[עמוק]]] ועוד.\n",
        Unprintable::Stop,
    );
    let body = context::emit_body(&doc.body);
    assert!(
        body.contains(
            "\\ksavnoteA{בחוץ\\note[ksavinner1]}\
             \\setnotetext[ksavnoteA][ksavinner1]{בפנים\\note[ksavinner2]}\
             \\setnotetext[ksavnoteA][ksavinner2]{עמוק}"
        ),
        "a note in the same class keeps the plain reference form: {body}"
    );
}

/// A nested note in another series prints its mark from that series' class,
/// and the note on a note of a note keeps every level.
#[test]
fn a_note_on_a_note_of_its_own_series_keeps_its_class() {
    let doc = read(
        "מלים#הערה[חיצוני#הערה_ב[פנימי#הערה_ג[עמוק]]] ועוד.\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    assert!(tex.contains("\\definenote[ksavnoteB]"), "{tex}");
    assert!(tex.contains("\\definenote[ksavnoteC]"), "{tex}");
    let body = context::emit_body(&doc.body);
    assert!(
        body.contains(
            "\\ksavnoteA{חיצוני\\note[ksavnoteB][ksavinner1]}\
             \\setnotetext[ksavnoteB][ksavinner1]{פנימי\\note[ksavnoteC][ksavinner2]}\
             \\setnotetext[ksavnoteC][ksavinner2]{עמוק}"
        ),
        "{body}"
    );
    builds(&doc, &Assets::default());
}

#[test]
fn specials_print_as_written() {
    let doc = read("a|b {c} 50% \\#1 \\$2 --- ''\n", Unprintable::Stop);
    let body = context::emit_body(&doc.body);
    for want in [
        "\\letterbar{}",
        "\\letterleftbrace{}",
        "\\letterpercent{}",
        "\\letterhash{}",
        "\\letterdollar{}",
    ] {
        assert!(body.contains(want), "{want} in {body}");
    }
}

/// The TeX to build with, and the one cache every build here shares, taken
/// in turn: a fresh cache makes ConTeXt's format, and two builds making it
/// at once would each make it.
fn install() -> Option<(tex::Install, std::sync::MutexGuard<'static, ()>)> {
    static TURN: Mutex<()> = Mutex::new(());
    let found = tex::detect().filter(|i| tex::context_binary(i).is_some());
    if found.is_none() {
        assert!(
            std::env::var_os("KSAV_REQUIRE_TEX").is_none(),
            "KSAV_REQUIRE_TEX is set and there is no ConTeXt beside lualatex: {:?}",
            tex::detect(),
        );
        eprintln!("skipped: no ConTeXt beside lualatex");
    }
    let turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    found.map(|i| (i, turn))
}

fn cache() -> PathBuf {
    let dir = std::env::temp_dir().join("ksav-context-tests");
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Built with ConTeXt when it is here; the errors and the source on failure.
fn builds(doc: &Document, assets: &Assets) -> Option<tex::Built> {
    let (install, _turn) = install()?;
    match tex::build_context(doc, assets, &install, &cache(), &AtomicBool::new(false)) {
        Ok(built) => {
            assert!(built.pdf.starts_with(b"%PDF"), "not a PDF");
            Some(built)
        }
        Err(tex::BuildError::Failed { errors, .. }) => panic!(
            "ConTeXt stopped:\n{}\n{}",
            errors.join("\n"),
            context::emit(doc)
        ),
        Err(e) => panic!("{e}"),
    }
}

/// Every body `ksav.sty` has a command for, `ksav-env.tex` has one for too:
/// the same commands with the same spec (#280).
#[test]
fn every_latex_body_has_a_context_body() {
    let latex = ksav_engine::model::latex::bodies();
    let context = context::bodies();
    for (name, b) in latex {
        assert_eq!(
            context.get(name),
            Some(b),
            "{name} has a LaTeX body {b:?} and no matching ConTeXt body"
        );
    }
    assert_eq!(context.len(), latex.len(), "the two body lists differ");
}

/// A command the document defines (`#let`) prints in ConTeXt through the body
/// given in a `#קונטקסט` block, moved into the setup before any call.
#[test]
fn a_documents_own_command_prints_through_its_context_body() {
    let source = "#let שלי(גוף, צבע: \"אדום\") = text(fill: red)[#גוף]\n\n        #קונטקסט(`\\ksavdefine{שלי}{O{}+m}{[#2]}`)\n\n        פסקה #שלי[שלום] ועוד #שלי(צבע: \"כחול\")[עולם].\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    let (before, body) = tex.split_once("\\starttext").unwrap();
    assert!(before.contains("\\ksavdefine{שלי}"), "{tex}");
    assert!(!body.contains("\\ksavdefine"), "{body}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    assert!(body.contains("\\ksavcall{שלי}[צבע={כחול}]{עולם}"), "{body}");
    builds(&doc, &Assets::default());
}

/// A list or map argument reaches a document's own ConTeXt body too (#276).
#[test]
fn a_list_and_a_map_argument_reach_a_context_body() {
    let source = "#let שלי(פריטים, הגדרות) = [#פריטים]\n\n        #קונטקסט(`\\ksavdefine{שלי}{lk}{#1 (#2)}`)\n\n        פסקה #שלי((\"א\", \"ב\"), (שם: \"ערך\", שני: 2)).\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    assert!(
        context::emit_body(&doc.body).contains("\\ksavcall{שלי}{{א}{ב}}{שם={ערך},שני={2}}"),
        "{tex}"
    );
    builds(&doc, &Assets::default());
}

/// Every command body `ksav-env.tex` gives is callable and builds (#280).
#[test]
fn every_command_body_builds_with_context() {
    let source = "#שער[שער] #תת_שער[תת שער] #מקור[מקור]\n\n\
        #הערת_צד[הערה] #אזהרה[אזהרה] #הצלחה[הצלחה] #תיבה(מרווח: 4pt, רדיוס: 0pt)[תיבה]\n\n\
        #ציטוט[ציטוט] #סעיף(\"א\")[סעיף] #פסוק(\"בראשית א, א\")[בראשית ברא]\n\n\
        #מרכז[מרכז] #שמאל[שמאל] #משמאל_לימין[left to right] #גדול[גדול] #הזחה[הזחה]\n\n\
        א#רווח_אופקי(מידה: 2em)ב #מרווח(מידה: 1cm) #חסר() #קו_מפריד #מעבר_פסקה ג #מעבר_טור ד\n\n\
        #נוסחה_בשורה(\"x\") #נוסחה(\"y\")\n\n\
        #ברך(רוחב: 40%)[טקסט ראשי ארוך כדי לעטוף][שכן]\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    builds(&doc, &Assets::default());
}

#[test]
fn the_model_document_builds_with_context() {
    let source = std::fs::read_to_string(fixture("model-document.ksav")).unwrap();
    let doc = read(&source, Unprintable::Omit);
    if builds(&doc, &model_assets()).is_none() {
        return;
    }
    // An unchanged document is the PDF already built.
    let again = builds(&doc, &model_assets()).unwrap();
    assert_eq!(again.passes, 0);
}

#[test]
fn notes_of_every_kind_build_with_context() {
    let doc = read(
        "#ערוץ(\"ב\", טורים: 2)\n#ערוץ(\"ג\", גלישה: (\"רצף\",))\n\
         #ערוץ(\"ביאור\", מיקום: \"סוף\")\n\
         #אזור(\"מקורות\", מיקום: \"סוף_מדור\", כותרת: [מקורות])\n\n\
         #כותרת1[כותרת]\n\n\
         מלים#הערה[בחוץ#הערה[בפנים]]#הערה(ערוץ: \"ב\")[ב]#הערה(ערוץ: \"ג\")[ג] \
         ועוד#הערה(ערוץ: \"ביאור\")[בסוף]#הערה(אזור: \"מקורות\")[מקור] a|b {c} 50%.\n\n\
         #רשימה(פריט[פריט], פריט[עוד])\n",
        Unprintable::Stop,
    );
    builds(&doc, &Assets::default());
}

/// A quotation mark, then a note. The mark looks up the text's language, and a
/// note sets its own line spacing, so the two must not share a scratch macro:
/// when they did, the note read `he` where a number belongs and nothing built.
#[test]
fn a_note_after_a_quotation_mark_builds_with_context() {
    let doc = read(
        "לשון הרמב\"ם בהלכה זו#הערה[דברי ההערה.] וסוף.\n",
        Unprintable::Stop,
    );
    assert!(
        context::emit(&doc).contains("\\ksavrqq"),
        "the quotation mark is not written as the language-aware one, so this tests nothing"
    );
    builds(&doc, &Assets::default());
}

/// The sixth level printed as a fifth, though the ramp has its size (#472).
/// A block command whose class is centred runs `\setupalign[middle]` through
/// `\processaction`; an action with a bracket in it ended that list early and
/// ConTeXt stopped on the page's first title (#468).
#[test]
fn a_centred_block_command_builds_with_context() {
    let doc = read("#שער[כותרת]\n\nגוף.\n", Unprintable::Stop);
    builds(&doc, &Assets::default());
}

#[test]
fn a_sixth_heading_level_has_its_own_head() {
    let doc = read(
        "#כותרת5[חמישית]\n\n#כותרת6[שישית]\n\nטקסט.\n\n#כותרת(רמה: 7)[שביעית]\n\nסוף.\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    for line in [
        "\\subsubsubsubsection{חמישית}",
        "\\subsubsubsubsubsection{שישית}",
        "\\ksavdeepheading{7}{שביעית}",
    ] {
        assert!(tex.contains(line), "{line} is not in\n{tex}");
    }
    builds(&doc, &Assets::default());
}

#[test]
fn hebrew_numbering_and_numbered_lines_build_with_context() {
    let cfg = DocConfig {
        hebrew_numbering: true,
        line_numbers: 5,
        ..DocConfig::default()
    };
    let doc = Document::read(
        "#כותרת1[כותרת]\n\nפסקה#הערה[הערה] ועוד.\n\n#ממוספרת_עברית(פריט[אחד], פריט[שתיים])\n",
        &cfg,
        &Assets::default(),
    );
    builds(&doc, &Assets::default());
}

#[test]
fn a_refusal_stops_the_build_and_says_why() {
    let Some((install, _turn)) = install() else {
        return;
    };
    let doc = read("א #let x = 1\n", Unprintable::Stop);
    assert!(context::emit(&doc).contains("\\ksavrefused{"));
    match tex::build_context(
        &doc,
        &Assets::default(),
        &install,
        &cache(),
        &AtomicBool::new(false),
    ) {
        Err(tex::BuildError::Failed { errors, .. }) => assert!(
            errors
                .iter()
                .any(|e| e.contains("ksav: ConTeXt cannot print")),
            "{errors:?}"
        ),
        other => panic!("expected the refusal to stop ConTeXt, got {other:?}"),
    }
}

/// A ConTeXt column set numbers its columns from the left even under `r2l`.
/// `direction=reverse` is the option that puts them right to left, and the
/// spike's grid keeps it (#264).
#[test]
fn a_column_set_under_r2l_runs_right_to_left() {
    let grid = include_str!("../../../spike/backends/verify/grid.tex");
    assert!(
        grid.contains("\\definecolumnset[daf][n=3,direction=reverse]"),
        "the spike's grid lost the RTL column-set direction"
    );
    let doc = read(
        "#קונטקסט(`\\definecolumnset[ksavcols][n=3,direction=reverse]`)\n\n\
         #קונטקסט(`\\startcolumnset[ksavcols]`)\n\nאחד\n\nשנים\n\nשלוש\n\n\
         #קונטקסט(`\\stopcolumnset`)\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    assert!(tex.contains("direction=reverse"), "{tex}");
    builds(&doc, &Assets::default());
}

#[test]
fn context_headings_are_never_numbered_even_when_page_numbers_are_on() {
    let cfg = DocConfig {
        numbering: true,
        ..DocConfig::default()
    };
    let doc = Document::read("טקסט\n", &cfg, &Assets::default());
    let tex = context::emit(&doc);
    // Every head goes through `\ksavheading`, which is where numbers are off.
    for name in HEADS {
        assert!(
            tex.contains(&format!("\\ksavheading{{{name}}}")),
            "{name} is not set up, so ConTeXt numbers it:\n{tex}"
        );
    }
    let environment = include_str!("../src/model/ksav-env.tex");
    assert!(
        environment.contains("\\setuphead[#1]\n     [number=no,"),
        "\\ksavheading must switch the head's number off"
    );
}

#[test]
fn hebrew_lost_to_the_default_face_is_a_failed_build() {
    let log = "ksav > no font file for the family X: ConTeXt's default is used\n\
               fonts > checking > char מ (U+005DE) in font 'LMRoman10-Regular' with id 1: missing\n";
    let said = ksav_engine::tex::lost_to_fallback(log);
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[0].contains("the family X"), "{said:?}");
    // The same family named, with no Hebrew to lose, builds.
    let latin = log.lines().next().unwrap_or_default();
    assert!(ksav_engine::tex::lost_to_fallback(latin).is_empty());
}

/// A knee whose neighbour is a central block (#65) is refused in ConTeXt as it
/// is in LaTeX: `\starthanging` is one-sided, and a middle span is a page of
/// columns rather than a knee. The edge knee still prints.
#[test]
fn a_central_knee_is_refused_in_context() {
    let doc = Document::read(
        "#ברך(\"מילים\", [שכן], מיקום: \"מרכז\")\n\n#ברך(\"מילים\", [שכן])\n",
        &DocConfig::default(),
        &Assets::default(),
    );
    let tex = context::emit(&doc);
    assert_eq!(tex.matches("\\ksavrefused{").count(), 1, "{tex}");
    assert!(
        tex.contains("ברך with a central block") && tex.contains("hanging indent"),
        "{tex}"
    );
    assert!(tex.contains("\\ksavcall{ברך}[]{"), "{tex}");
}

/// Five notes on notes, each in its own class, keep every level's mark and
/// text in order, with niqqud and mixed direction in the prose, and build.
#[test]
fn five_deep_notes_keep_every_class_and_level_in_context() {
    let source = "\u{200e}בְּרֵאשִׁית#הערה[אב#הערה_ב[בן#הערה_ג[גד#הערה_ד[הוי#הערה_ה[זן]]]]] \
        English (Rashi 12a) -- סוף.\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    for line in [
        "\\definenote[ksavnoteA]",
        "\\definenote[ksavnoteB]",
        "\\definenote[ksavnoteC]",
        "\\definenote[ksavnoteD]",
        "\\definenote[ksavnoteE]",
    ] {
        assert!(tex.contains(line), "{line} missing:\n{tex}");
    }
    assert!(!tex.contains('\u{200e}'), "{tex}");
    for want in ["בְּרֵאשִׁית", "English (Rashi 12a)", "–", "סוף"] {
        assert!(tex.contains(want), "{want:?} missing:\n{tex}");
    }
    let body = context::emit_body(&doc.body);
    let want = "\\ksavnoteA{אב\\note[ksavnoteB][ksavinner1]}\
        \\setnotetext[ksavnoteB][ksavinner1]{בן\\note[ksavnoteC][ksavinner2]}\
        \\setnotetext[ksavnoteC][ksavinner2]{גד\\note[ksavnoteD][ksavinner3]}\
        \\setnotetext[ksavnoteD][ksavinner3]{הוי\\note[ksavnoteE][ksavinner4]}\
        \\setnotetext[ksavnoteE][ksavinner4]{זן}";
    assert!(body.contains(want), "{body}");
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    builds(&doc, &Assets::default());
}

/// A stream note on a note, with a tiered note inside it: each names a class
/// of its own and the hoisted texts follow the outermost note.
#[test]
fn a_stream_and_a_tier_on_a_note_keep_their_classes() {
    let doc = read(
        "אב#הערה[בן#הערה_זרם(\"מקורות\")[גד#הערה_בדרגה(3)[הוי]]] סוף.\n",
        Unprintable::Stop,
    );
    let tex = context::emit(&doc);
    for line in [
        "\\definenote[ksavnoteA]",
        "\\definenote[ksavnoteB]",
        "\\definenote[ksavnoteC]",
    ] {
        assert!(tex.contains(line), "{line} missing:\n{tex}");
    }
    let body = context::emit_body(&doc.body);
    assert!(
        body.contains(
            "\\ksavnoteA{בן\\note[ksavnoteB][ksavinner1]}\
             \\setnotetext[ksavnoteB][ksavinner1]{גד\\note[ksavnoteC][ksavinner2]}\
             \\setnotetext[ksavnoteC][ksavinner2]{הוי}"
        ),
        "{body}"
    );
    builds(&doc, &Assets::default());
}

/// Depths 10, 12 and 30 keep their number in the ConTeXt emission (#484).
#[test]
fn headings_deeper_than_nine_keep_their_depth_in_context() {
    let mut source = String::new();
    for lvl in [10, 12, 30] {
        source.push_str(&format!("#כותרת(רמה: {lvl})[רמה{lvl}]\n\nגוף.\n\n"));
    }
    let doc = read(&source, Unprintable::Stop);
    let tex = context::emit(&doc);
    for lvl in [10, 12, 30] {
        let want = format!("\\ksavdeepheading{{{lvl}}}{{רמה{lvl}}}");
        assert!(tex.contains(&want), "{want} is not in\n{tex}");
    }
}

/// A merged cell cannot be set by ConTeXt's tabulate: the cell keeps its
/// text and the writer says what it could not do, instead of dropping the
/// span in silence.
#[test]
fn a_merged_table_cell_is_refused_and_keeps_its_text_in_context() {
    use ksav_engine::model::capability::{Feature, Report, Support};
    let source = "#טבלה(עמודות: 2, תא[א], תא[ב], מיזוג(2)[רחב])\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    assert_eq!(tex.matches("\\ksavrefused{").count(), 1, "{tex}");
    assert!(tex.contains("a merged table cell"), "{tex}");
    for word in ["א", "ב", "רחב"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
    let report = Report::of(&doc.body, Engine::Context);
    let gap = report
        .gaps
        .iter()
        .find(|g| g.feature == Feature::TableSpan)
        .expect("the merged cell is reported");
    assert!(matches!(gap.support, Support::Refused(_)), "{gap:?}");
}

/// The rule's colour and alignment are settings of its own, and ConTeXt's
/// body reads them as LaTeX's does.
#[test]
fn context_rule_honours_its_colour_and_alignment() {
    // The shipped look reaches the rule, and a call's own colour and alignment
    // are handed to the body rather than dropped on the way.
    let source = "טקסט #קו_מפריד(צבע: rgb(\"#b91c1c\"), יישור: \"center\") עוד\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    let look = tex
        .lines()
        .find(|l| l.starts_with("\\ksavlook{קו_מפריד}"))
        .unwrap_or_else(|| panic!("no rule look in:\n{tex}"));
    for want in ["עובי={0.5bp}", "צבע={B4B4B4}", "רוחב={1\\hsize}"] {
        assert!(look.contains(want), "{want:?} missing from {look}");
    }
    assert!(
        tex.contains("\\ksavcall{קו_מפריד}[צבע={B91C1C},יישור={center}]"),
        "the call's own settings did not reach the body:\n{tex}"
    );
    let env = context::KSAV_ENV;
    assert!(
        env.contains("\\ksavcolor{ksavrule}{צבע}") && env.contains(",color=ksavrule"),
        "the rule body no longer reads its colour"
    );
    assert!(
        env.contains("\\ksavifknob{יישור}{\\ksavflush}{}"),
        "the rule body no longer reads its alignment"
    );
}

/// Right, tiny, right-to-left and a page break are commands of the registry
/// with bodies of their own beside their siblings.
#[test]
fn right_tiny_rtl_and_pagebreak_have_context_bodies() {
    for name in ["ימין", "קטן", "מימין_לשמאל", "מעבר_עמוד"] {
        assert!(context::bodies().contains_key(name), "{name} has no body");
    }
    let source = "#ימין[א] #קטן[ב] #מימין_לשמאל[ג]\n\n#מעבר_עמוד\n\nד\n";
    let doc = read(source, Unprintable::Stop);
    let tex = context::emit(&doc);
    assert!(!tex.contains("\\ksavrefused"), "{tex}");
    for word in ["א", "ב", "ג", "ד"] {
        assert!(tex.contains(word), "{word} missing from:\n{tex}");
    }
}

#[test]
fn a_collected_index_registers_native_index_entries_and_prints_with_placeindex() {
    let doc = read(
        "#ערך(\"שבת\")[מלאכת בורר]\n\n#מפתח_ענינים()\n",
        Unprintable::Omit,
    );
    let out = context::emit(&doc);
    assert!(out.contains("\\index{"), "{out}");
    assert!(out.contains("שבת"), "{out}");
    assert!(out.contains("\\placeindex"), "{out}");
    assert!(out.contains("\\section*{מפתח הענינים}"), "{out}");
}

/// Notes on notes four deep in ConTeXt: every level below the outermost has
/// its own reference and its own text set, in order.
#[test]
fn a_note_four_deep_keeps_every_level_once_and_in_order() {
    let doc = read(
        "מלים#הערה[רמה1#הערה[רמה2#הערה[רמה3#הערה[רמה4]]]] ועוד.\n",
        Unprintable::Stop,
    );
    let body = context::emit_body(&doc.body);
    assert!(
        body.contains("ksavnoteA"),
        "the outermost note is the note: {body}"
    );
    let mut last = 0usize;
    for (level, word) in ["רמה1", "רמה2", "רמה3", "רמה4"].iter().enumerate() {
        assert_eq!(body.matches(word).count(), 1, "{word} once: {body}");
        if level > 0 {
            let reference = format!("ksavinner{level}");
            let at = body
                .find(&reference)
                .unwrap_or_else(|| panic!("{reference} missing: {body}"));
            assert!(at >= last, "{reference} out of order: {body}");
            last = at;
        }
    }
    builds(&doc, &Assets::default());
}
