//! The capability table, held to the one emitter that exists (`BACKENDS.md` §2).

use std::path::Path;

use ksav_engine::model::capability::{self, portable, support, Feature, Report, Support};
use ksav_engine::model::{self, Engine};

fn templates() -> Vec<(String, String)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("templates");
    let mut out: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "ksav"))
        .map(|p| {
            let text = std::fs::read_to_string(&p).unwrap();
            let body = ksav_engine::docfile::read(&text).body;
            (p.file_name().unwrap().to_string_lossy().into_owned(), body)
        })
        .collect();
    out.sort();
    assert!(!out.is_empty());
    out
}

/// Typst prints every template as it is: nothing in one is refused or
/// approximated, because there is no escape block in a template.
#[test]
fn typst_prints_every_template_natively() {
    for (name, body) in templates() {
        let report = Report::of(&model::lower(&body), Engine::Typst);
        assert!(report.is_clean(), "{name}: {:?}", report.gaps);
    }
}

/// The one thing Typst does not print is another engine's source, and the
/// report says where it is.
#[test]
fn an_escape_block_is_a_gap_everywhere_but_its_engine() {
    let body = "פסקה\n\nטקסט #לטך(`\\hfill`) טקסט\n";
    let flow = model::lower(body);
    let typst = Report::of(&flow, Engine::Typst);
    assert_eq!(typst.gaps.len(), 1);
    let gap = &typst.gaps[0];
    assert_eq!(gap.feature, Feature::Foreign(Engine::Latex));
    assert!(matches!(gap.support, Support::Refused(_)));
    assert_eq!(
        &body[gap.span.from..gap.span.to],
        "טקסט #לטך(`\\hfill`) טקסט"
    );
    assert!(Report::of(&flow, Engine::Latex)
        .gaps
        .iter()
        .all(|g| g.feature != Feature::Foreign(Engine::Latex)));
    assert_eq!(portable(&flow), vec![Engine::Latex]);
}

/// Unread Typst carries to no other engine, and neither does a prelude
/// command no other engine has a body for yet: the first useful things the
/// report says before any other engine exists.
#[test]
fn unread_typst_is_typst_only() {
    let flow = model::lower("#let x = 1\n\nטקסט #כתב_רשי[א]\n");
    assert_eq!(portable(&flow), vec![Engine::Typst]);
    let latex = Report::of(&flow, Engine::Latex);
    assert_eq!(latex.refused().count(), 2);
    assert!(latex.gaps.iter().any(|g| g.feature == Feature::TypstSource));
    assert!(latex
        .gaps
        .iter()
        .any(|g| g.feature == Feature::Command("כתב_רשי")));
}

/// A plain document — prose, headings, notes, a note on a note — is portable
/// to all three: the spike printed each of these in each engine.
#[test]
fn the_shared_vocabulary_is_portable() {
    let flow = model::lower(
        "#כותרת1[א]\n\nטקסט#הערה[פירוש#הערה(ערוץ: \"ב\")[עיין]] #הדגשה[ב] #סמן(\"x\") #הפניה(\"x\")\n",
    );
    assert_eq!(portable(&flow), Engine::ALL);
    let uses = capability::uses(&flow);
    assert!(uses.iter().any(|(f, _, _)| *f == Feature::NestedNote));
}

/// The tier and stream spellings of a note are notes on every engine: they
/// are the same node as `#הערה`, not commands an engine has to have a body
/// for.
#[test]
fn the_note_tier_spellings_are_printable_everywhere() {
    for source in [
        "א#הערה_ב[ב]\n",
        "א#הערה_על_הערה[ב]\n",
        "א#הערה_בדרגה(3)[ב]\n",
        "א#הערה_זרם(\"מקורות\")[ב]\n",
    ] {
        let flow = model::lower(source);
        for &engine in Engine::ALL {
            let report = Report::of(&flow, engine);
            assert_eq!(
                report.refused().count(),
                0,
                "{source} on {engine:?}: {:?}",
                report.gaps
            );
        }
    }
}

/// Every engine prints its own escape blocks, and refuses every other's.
#[test]
fn each_engine_prints_only_its_own_source() {
    for &e in Engine::ALL {
        for &f in Engine::ALL {
            let s = support(e, Feature::Foreign(f));
            assert_eq!(s.is_native(), e == f, "{e:?} on {f:?}: {s:?}");
        }
        assert_eq!(Engine::read(e.name()), Some(e));
    }
    assert_eq!(Engine::read("lualatex"), Some(Engine::Latex));
}

/// The engine and the unprintable choice are the document's own settings
/// (BACKENDS.md Q1, Q2), read like every other one.
#[test]
fn the_engine_and_the_unprintable_choice_are_document_settings() {
    use ksav_engine::model::Unprintable;
    use ksav_engine::DocConfig;

    let cfg = DocConfig::default();
    assert_eq!(
        (cfg.engine, cfg.unprintable),
        (Engine::Typst, Unprintable::Stop)
    );

    let cfg = DocConfig::from_json(&serde_json::json!({"engine": "LaTeX", "unprintable": "omit"}));
    assert_eq!(
        (cfg.engine, cfg.unprintable),
        (Engine::Latex, Unprintable::Omit)
    );
    assert!(cfg.spec_refusals.is_empty());

    // Serialised as written, so the app's defaults (facts.gen.json) read them back.
    let back = DocConfig::from_json(&serde_json::to_value(&cfg).unwrap());
    assert_eq!(
        (back.engine, back.unprintable),
        (Engine::Latex, Unprintable::Omit)
    );
}

/// A word the setting does not know is named, not dropped: a document set to
/// an engine that is not there must not print through Typst in silence.
#[test]
fn an_unknown_engine_or_choice_is_refused_out_loud() {
    use ksav_engine::DocConfig;

    let cfg = DocConfig::from_json(&serde_json::json!({"engine": "word", "unprintable": "maybe"}));
    assert_eq!(cfg.engine, Engine::Typst);
    let keys: Vec<_> = cfg
        .spec_refusals
        .iter()
        .map(|r| (r.key.as_str(), r.asked.as_str()))
        .collect();
    assert_eq!(keys, [("engine", "word"), ("unprintable", "maybe")]);
}

/// A channel's settings are each a feature of their own, so a report says
/// which ones an engine passes on: LaTeX arranges up to three columns, and
/// says what it does with the rest instead of dropping them in silence.
#[test]
fn a_channel_setting_is_reported_by_name() {
    let flow =
        model::lower("#ערוץ(\"ב\", טורים: 2, גודל: 0.8, גובה: 3cm)\n\n#ערוץ(\"ג\", טורים: 5)\n");
    let uses = capability::uses(&flow);
    for f in [
        Feature::NoteColumns(2),
        Feature::NoteColumns(5),
        Feature::ChannelOption("גודל"),
        Feature::ChannelOption("גובה"),
    ] {
        assert!(uses.iter().any(|(u, _, _)| *u == f), "{f:?} in {uses:?}");
    }
    let latex = Report::of(&flow, Engine::Latex);
    let approximate: Vec<_> = latex.gaps.iter().map(|g| g.feature).collect();
    assert!(
        !approximate.contains(&Feature::NoteColumns(2)),
        "{approximate:?}"
    );
    assert!(
        approximate.contains(&Feature::NoteColumns(5)),
        "{approximate:?}"
    );
    assert!(
        approximate.contains(&Feature::ChannelOption("גודל")),
        "{approximate:?}"
    );
    assert_eq!(latex.refused().count(), 0);
    assert!(Report::of(&flow, Engine::Typst).gaps.is_empty());
}

/// A setting a TeX engine does not read is reported by name instead of being
/// dropped in silence; those it reads are not (#268).
#[test]
fn a_setting_only_typst_reads_is_reported() {
    use ksav_engine::model::capability::On;
    let settings = |source: &str, engine| {
        Report::of(&model::lower(source), engine)
            .gaps
            .into_iter()
            .filter_map(|g| match g.feature {
                Feature::Setting(on) => Some((on, g.detail.unwrap_or_default())),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let source = "#כותרת1(צבע: red)[א]\n\n\
        טקסט #סימון(צבע: red)[ב] #הדגשה(צבע: red)[ג]\n\n\
        #תמונה(\"a.png\", רוחב: 40%, מסגרת: 1pt + red, כיתוב: [ד], פטור: true)\n";
    for engine in [Engine::Latex, Engine::Context] {
        assert_eq!(
            settings(source, engine),
            [(On::Image, "פטור".to_owned())],
            "{engine:?}"
        );
    }
    assert!(settings(source, Engine::Typst).is_empty());
}

/// The names a channel takes are the prelude's own list.
#[test]
fn the_channel_settings_are_read_off_the_prelude() {
    let own = capability::channel_options();
    for name in ["טורים", "גלישה", "כותרת", "גודל", "מספור"] {
        assert!(own.iter().any(|o| o == name), "{name} in {own:?}");
    }
}

/// A channel's `ראש` is reported part by part: LaTeX heads a note at the
/// page foot by its line and quotation, and says what it leaves out.
#[test]
fn an_entry_head_is_reported_part_by_part() {
    let flow = model::lower(
        "#ערוץ(\"ב\", ראש: (\"שורה\", \"ציטוט\"))\n\n\
         #ערוץ(\"ג\", מיקום: \"סוף\", ראש: (\"עמוד\", \"ציטוט\"))\n\n\
         #ערוץ(\"ד\", ראש: \"תווית\")\n",
    );
    let uses: Vec<_> = capability::uses(&flow)
        .into_iter()
        .map(|(f, _, _)| f)
        .collect();
    let head = |part, kept| Feature::EntryHead { part, kept };
    for f in [
        head("שורה", false),
        head("ציטוט", false),
        head("עמוד", true),
        head("ציטוט", true),
        head("תווית", false),
    ] {
        assert!(uses.contains(&f), "{f:?} in {uses:?}");
    }
    assert!(
        !uses
            .iter()
            .any(|f| matches!(f, Feature::ChannelOption("ראש"))),
        "{uses:?}"
    );
    let latex = Report::of(&flow, Engine::Latex);
    let gaps: Vec<_> = latex.gaps.iter().map(|g| g.feature).collect();
    assert!(!gaps.contains(&head("שורה", false)), "{gaps:?}");
    assert!(!gaps.contains(&head("ציטוט", false)), "{gaps:?}");
    assert!(!gaps.contains(&head("ציטוט", true)), "{gaps:?}");
    assert!(gaps.contains(&head("עמוד", true)), "{gaps:?}");
    assert!(gaps.contains(&head("תווית", false)), "{gaps:?}");
    assert!(Report::of(&flow, Engine::Typst).gaps.is_empty());
}

/// The parts are the prelude's own.
#[test]
fn the_entry_head_parts_are_read_off_the_prelude() {
    let parts = capability::entry_head_parts();
    for name in ["מספר", "תווית", "ציטוט", "עמוד", "דף", "סימן", "שורה"]
    {
        assert!(parts.iter().any(|p| p == name), "{name} in {parts:?}");
    }
}

/// A command the document defines is its own: Typst prints it, LaTeX only
/// through a body the document gives it, and the report names the command.
#[test]
fn a_documents_own_command_is_reported_by_its_body() {
    use ksav_engine::model::latex::Body;
    let own = |source: &str, engine| {
        Report::of(&model::lower(source), engine)
            .gaps
            .into_iter()
            .filter(|g| matches!(g.feature, Feature::Own { .. }))
            .collect::<Vec<_>>()
    };
    let bare = "#let שלי(גוף) = [#גוף]\n\nפסקה #שלי[שלום].\n";
    assert!(own(bare, Engine::Typst).is_empty());
    let gaps = own(bare, Engine::Latex);
    assert_eq!(gaps.len(), 1, "{gaps:?}");
    assert_eq!(
        gaps[0].feature,
        Feature::Own {
            vocab: None,
            latex: None,
            context: None,
            positional: 1,
            named: false,
            lists: 0,
            maps: 0
        }
    );
    assert_eq!(gaps[0].detail.as_deref(), Some("#שלי"));
    assert!(matches!(gaps[0].support, Support::Refused(why) if why.contains("\\ksavdefine")));

    let bodied =
        "#let שלי(גוף) = [#גוף]\n\n#לטך(`\\ksavdefine{שלי}{+m}{#1}`)\n\nפסקה #שלי[שלום].\n";
    assert!(own(bodied, Engine::Latex).is_empty());

    // A body of another shape is refused, and says so.
    let two = Feature::Own {
        vocab: None,
        latex: Some(Body {
            positional: 2,
            named: false,
            lists: 0,
            maps: 0,
        }),
        context: None,
        positional: 1,
        named: false,
        lists: 0,
        maps: 0,
    };
    assert!(matches!(support(Engine::Latex, two), Support::Refused(_)));
    assert!(matches!(support(Engine::Context, two), Support::Refused(_)));
}

/// The bodies a document declares are read off its `#לטך` blocks, a later
/// one winning, and only the blocks that declare one are moved.
#[test]
fn a_documents_bodies_are_read_off_its_escape_blocks() {
    let source = "#לטך(`\\ksavdefine{א}{m}{#1}`)\n\n#לטך(`\\hfill`)\n\n\
        #לטך(`  \\ksavdefine{א}{O{}mm}{#2#3}`)\n";
    let own = capability::own_bodies(&model::lower(source));
    assert_eq!(own.latex_sources.len(), 2, "{own:?}");
    let a = own.latex["א"];
    assert_eq!((a.positional, a.named), (2, true));
}

/// A knee whose neighbour is a central block (#65): Typst measures the two
/// cuts, and the two TeX engines refuse it and say why.
///
/// The edge knee is the other question and stays portable: `ברך` has a body in
/// `ksav.sty` (wrapfig) and in `ksav-env.tex` (`\starthanging`), so what makes
/// the central one a gap is the setting and not the command.
#[test]
fn a_central_knee_is_typst_only() {
    let flow = model::lower("טקסט #ברך(\"מילים\", [שכן], מיקום: \"מרכז\") עוד טקסט\n");
    let uses = capability::uses(&flow);
    assert!(
        uses.iter().any(|(f, _, _)| *f == Feature::CentralKnee),
        "{uses:?}"
    );
    assert!(Report::of(&flow, Engine::Typst).is_clean());
    for engine in [Engine::Latex, Engine::Context] {
        let report = Report::of(&flow, engine);
        let gap = report
            .gaps
            .iter()
            .find(|g| g.feature == Feature::CentralKnee)
            .unwrap_or_else(|| {
                panic!(
                    "the central knee is not reported for {engine:?}: {:?}",
                    report.gaps
                )
            });
        assert!(matches!(gap.support, Support::Refused(_)), "{gap:?}");
        assert!(!portable(&flow).contains(&engine), "{engine:?}");
    }

    // Written in English, through the alias, the value is the same request.
    let english = model::lower("text #knee(\"words\", [neighbour], placement: \"center\") text\n");
    assert!(capability::uses(&english)
        .iter()
        .any(|(f, _, _)| *f == Feature::CentralKnee));

    // The edge knee asks for nothing either TeX engine refuses.
    let edge = model::lower("טקסט #ברך(\"מילים\", [שכן]) עוד טקסט\n");
    assert!(!capability::uses(&edge)
        .iter()
        .any(|(f, _, _)| *f == Feature::CentralKnee));
    for &engine in Engine::ALL {
        assert!(
            !matches!(
                support(engine, Feature::Command("ברך")),
                Support::Refused(_)
            ),
            "{engine:?} refuses the edge knee"
        );
    }
}

/// A stream in the page body: Typst sets it — a band beside the text (#79) or
/// under it (#43) is a document of its own, composited page by page — and the
/// two TeX engines print its notes at the page foot as a series of their own.
#[test]
fn a_stream_in_the_page_body_is_typst_only() {
    let flow = model::lower(
        "#ערוץ(\"מקורות\", מיקום: \"גוף\", גובה: 50%)\n\n\
         טקסט#הערה(ערוץ: \"מקורות\")[הערה].\n",
    );
    let uses = capability::uses(&flow);
    let body = Feature::Channel(Some(model::Placement::Body));
    assert!(uses.iter().any(|(f, _, _)| *f == body), "{uses:?}");
    assert!(
        uses.iter()
            .any(|(f, _, _)| *f == Feature::ChannelOption("גובה")),
        "{uses:?}"
    );
    assert!(Report::of(&flow, Engine::Typst).is_clean());
    for engine in [Engine::Latex, Engine::Context] {
        let report = Report::of(&flow, engine);
        let gap = report
            .gaps
            .iter()
            .find(|g| g.feature == body)
            .unwrap_or_else(|| {
                panic!(
                    "the body stream is not reported for {engine:?}: {:?}",
                    report.gaps
                )
            });
        assert!(
            matches!(gap.support, Support::Approximate(why) if why.contains("page foot")),
            "{gap:?}"
        );
        assert!(
            report
                .gaps
                .iter()
                .any(|g| g.feature == Feature::ChannelOption("גובה")),
            "the band's height is a setting the TeX writers do not pass on: {:?}",
            report.gaps
        );
    }
}

/// A region's own settings and its height are not passed to either TeX
/// writer, and the report says so by name instead of dropping them.
#[test]
fn a_region_setting_is_reported_by_name() {
    use ksav_engine::model::capability::On;
    let flow = model::lower(
        "#אזור(\"ב\", מיקום: \"סוף\", גובה: 3cm, פריסה: \"צד\", כותרת: [ביאורים])\n\n\
         טקסט#הערה(אזור: \"ב\")[גוף].\n\n#הצג_אזור(\"ב\")\n",
    );
    for engine in [Engine::Latex, Engine::Context] {
        let reported: Vec<String> = Report::of(&flow, engine)
            .gaps
            .into_iter()
            .filter_map(|g| match g.feature {
                Feature::Setting(On::Region) => Some(g.detail.unwrap_or_default()),
                _ => None,
            })
            .collect();
        for name in ["גובה", "פריסה"] {
            assert!(
                reported.iter().any(|r| r == name),
                "{name} is not reported for {engine:?}: {reported:?}"
            );
        }
        assert!(
            !reported.iter().any(|r| r == "כותרת"),
            "the title is printed, so it is not a gap: {reported:?}"
        );
    }
    assert!(Report::of(&flow, Engine::Typst).gaps.is_empty());
}

/// A formula is written in Typst's math notation, and the TeX writers set
/// its source as text: the report says so rather than flattening it silently.
#[test]
fn a_formula_in_a_tex_engine_is_reported_as_text() {
    let flow = model::lower("#נוסחה(\"x^2 + 1\")\n\nוכן #נוסחה_בשורה(\"y^2\")\n");
    assert!(Report::of(&flow, Engine::Typst).gaps.is_empty());
    for (engine, message) in [
        (Engine::Latex, "LaTeX does not read"),
        (Engine::Context, "ConTeXt does not read"),
    ] {
        let report = Report::of(&flow, engine);
        for name in ["נוסחה", "נוסחה_בשורה"] {
            let gap = report
                .gaps
                .iter()
                .find(|g| g.feature == Feature::Command(name))
                .unwrap_or_else(|| panic!("{name} is not reported for {engine:?}"));
            assert!(
                matches!(gap.support, Support::Approximate(why) if why.contains(message)),
                "{gap:?}"
            );
        }
    }
}
