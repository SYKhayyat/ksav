//! Ksav CLI — compile a `.ksav` Hebrew document to PDF + SVG.
//!
//! Usage:
//!   ksav <input.ksav> [output_dir] [--engine typst|latex] [--source] [--html] [--omit-unprintable]
//!   ksav report <input.ksav> [--engine typst|latex|context]
//!
//! Writes `<name>.pdf` and `<name>.page-N.svg` into the output dir
//! (default: alongside the input) and prints any compiler diagnostics.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use ksav_engine::{compile_with, docfile};

/// The usage text, written wherever it is asked for.
///
/// One copy, so the text somebody gets by asking is the text they get by
/// getting it wrong. It used to exist only on the no-arguments path, which
/// meant `ksav --help` fell through to the compile path and came back as
/// `error: cannot read --help: The system cannot find the file specified` —
/// the usage was right there and unreachable by the obvious route.
fn usage(to: &mut dyn Write) {
    let _ = writeln!(to, "usage:");
    let _ = writeln!(
        to,
        "  ksav <input.ksav> [output_dir] [--engine E] [--source] [--html] [--omit-unprintable]\n                                   compile to PDF + SVG; with E=latex, to PDF\n                                   through LuaLaTeX, or to .tex + ksav.sty (--source);\n                                   E defaults to the document's engine setting;\n                                   --html writes reflowable HTML (<name>.html);\n                                   --omit-unprintable leaves out what the engine\n                                   cannot print instead of stopping"
    );
    let _ = writeln!(
        to,
        "  ksav report <input.ksav> [--engine E]\n                                   what each engine prints of it (E: typst, latex, context)"
    );
    let _ = writeln!(
        to,
        "  ksav tex [install|remove]\n                                   what LaTeX this machine has and what it lacks;\n                                   install puts TeX Live in Ksav's own folder"
    );
    let _ = writeln!(
        to,
        "  ksav serve [addr]                launch the web editor (default 127.0.0.1:7878)"
    );
    let _ = writeln!(to, "  ksav --help                      this text");
    let _ = writeln!(to, "  ksav --version                   which Ksav this is");
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        // Asked for, so it goes to stdout and succeeds. Asking for help and
        // being handed a non-zero exit is the same class of small lie as the
        // rest of this file's exit codes exist to avoid.
        Some("--help" | "-h" | "help") => {
            usage(&mut std::io::stdout());
            return ExitCode::SUCCESS;
        }
        Some("--version" | "-V") => {
            println!("ksav {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        // Not asked for: stderr, and 2 — a usage error, like everywhere else.
        None => {
            usage(&mut std::io::stderr());
            return ExitCode::from(2);
        }
        Some(_) => {}
    }

    if args[1] == "report" {
        return report(&args[2..]);
    }

    if args[1] == "tex" {
        return tex_command(args.get(2).map(String::as_str));
    }

    if args[1] == "serve" {
        let addr = args.get(2).map(String::as_str).unwrap_or("127.0.0.1:7878");
        ksav_engine::server::serve(addr);
        return ExitCode::SUCCESS;
    }

    // `--engine E` and `--source` may stand anywhere; what is left is the
    // input and the output directory, read as before.
    // Both override the document's own settings (`engine`, `unprintable`).
    let mut engine_flag = None;
    let mut source_only = false;
    let mut html_only = false;
    let mut unprintable_flag = None;
    let mut rest = vec![args[0].clone()];
    let mut it = args[1..].iter();
    while let Some(arg) = it.next() {
        if let Some(name) = arg
            .strip_prefix("--engine=")
            .or_else(|| (arg == "--engine").then(|| it.next().map_or("", String::as_str)))
        {
            match ksav_engine::model::Engine::read(name) {
                Some(e) => engine_flag = Some(e),
                None => {
                    eprintln!("error: unknown engine {name:?}; one of typst, latex, context");
                    return ExitCode::from(2);
                }
            }
        } else if arg == "--source" {
            source_only = true;
        } else if arg == "--html" {
            html_only = true;
        } else if arg == "--omit-unprintable" {
            unprintable_flag = Some(ksav_engine::model::Unprintable::Omit);
        } else {
            rest.push(arg.clone());
        }
    }
    let args = rest;
    if args.len() < 2 {
        usage(&mut std::io::stderr());
        return ExitCode::from(2);
    }

    let input = PathBuf::from(&args[1]);
    let body = match std::fs::read_to_string(&input) {
        // A byte-order mark is not content (#437): `trim_start` does not strip
        // U+FEFF, so a file saved by Notepad started one line low or, wrapped in
        // JSON, printed its own wrapper.
        Ok(s) => s.strip_prefix('\u{feff}').unwrap_or(&s).to_string(),
        Err(e) => {
            eprintln!("error: cannot read {}: {e}", input.display());
            return ExitCode::from(2);
        }
    };

    // The output directory, and the two ways this used to lie about it.
    //
    // There is no `-o` flag; `usage` documents a bare positional. Somebody typed
    // the flag anyway, and the CLI made a **directory called `-o`**, wrote
    // eleven pages of SVG and two PDFs into it, ignored the real output
    // directory in `args[3]`, and printed a success line. The evidence sat in
    // this repository as an untracked `engine/-o/`.
    //
    // So an option-shaped output argument is a usage error — the same treatment
    // `git.rs::plain` gives an argument that begins with a dash, for the same
    // reason — and an argument nobody has a use for is refused rather than
    // dropped. Silently ignoring `args[3]` is how the `-o` run looked like it
    // had worked.
    if let Some(bad) = args.get(2).filter(|a| a.starts_with('-')) {
        eprintln!("error: unexpected option {bad}; the output directory is a bare path");
        usage(&mut std::io::stderr());
        return ExitCode::from(2);
    }
    if let Some(extra) = args.get(3) {
        eprintln!("error: unexpected argument {extra}");
        usage(&mut std::io::stderr());
        return ExitCode::from(2);
    }
    let out_dir: PathBuf = args
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| input.parent().unwrap_or(Path::new(".")).to_path_buf());
    if let Err(e) = std::fs::create_dir_all(&out_dir) {
        eprintln!("error: cannot create {}: {e}", out_dir.display());
        return ExitCode::from(2);
    }
    let stem = input
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");

    // A `.ksav` is not always its own text.
    //
    // `read_to_string` above is the whole file; `docfile::read` is what is
    // *inside* it. A document carrying an image, its own page setup or its own
    // commands is written as JSON by `serializeDoc`, and this binary used to
    // hand that wrapper to the compiler and print a success line over a PDF of
    // `{"format": "ksav-document", …}`. The usage text has said `<input.ksav>`
    // since the day the CLI existed.
    //
    // The page setup matters as much as the unwrapping did: this compiled with
    // `DocConfig::default()`, so a sefer set to A5 with a gutter came out of the
    // CLI as shipped-default A4 — a PDF that disagreed with the application's
    // preview and said nothing about why.
    let mut doc = docfile::read(&body);
    if let Some(e) = engine_flag {
        doc.cfg.engine = e;
    }
    if let Some(u) = unprintable_flag {
        doc.cfg.unprintable = u;
    }
    let engine = doc.cfg.engine;
    let source = doc.source();

    // A hash with no bytes behind it cannot happen in a file the editor wrote —
    // a file always carries its bytes — so this is a hand-edited or truncated
    // document, and the image would otherwise simply fail to resolve with no
    // hint as to which one or why.
    //
    // And a file that carries its own `#let` commands has them **compiled with
    // it**: `doc.source()` puts the preamble in front of the body, so opening
    // the file runs it. This binary was silent about that while printing a
    // success line and writing a PDF, and a `.ksav` is a file somebody sends
    // you. The wording is the engine's, not this binary's — `advisories()` is
    // where the sentence lives, so the Emacs client and this one cannot drift —
    // and it is deliberately the *small* claim: packages are bundled and never
    // fetched, the resolver's root is the package directory so a document cannot
    // reach anything else on the disk, and the compile sits behind a timeout.
    for advice in doc.advisories() {
        eprintln!("warning: {} {advice}", input.display());
    }

    if html_only {
        // The reflowable export, through the same `compile_html` the app's
        // Export ▸ HTML and Export ▸ Word use (#395). A CLI door is what lets a
        // test check the HTML and Word exports on a real document.
        let whose = input.display().to_string();
        match ksav_engine::wire::compile_html(&source, &doc.cfg, &doc.assets) {
            Ok((html, warnings)) => {
                for d in &warnings {
                    eprintln!("{}", d.one_line(&whose));
                }
                let html_path = out_dir.join(format!("{stem}.html"));
                if let Err(e) = std::fs::write(&html_path, &html) {
                    eprintln!("error: cannot write {}: {e}", html_path.display());
                    return ExitCode::from(1);
                }
                println!("✓ wrote {} ({} bytes)", html_path.display(), html.len());
                return ExitCode::SUCCESS;
            }
            Err(diags) => {
                for d in &diags {
                    eprintln!("{}", d.one_line(&whose));
                }
                return ExitCode::from(1);
            }
        }
    }

    match engine {
        ksav_engine::model::Engine::Typst if source_only => {
            eprintln!(
                "error: --source is for another engine's source; a .ksav is the Typst source"
            );
            return ExitCode::from(2);
        }
        ksav_engine::model::Engine::Typst => {}
        e @ (ksav_engine::model::Engine::Latex | ksav_engine::model::Engine::Context) => {
            return tex_build(e, &input, &out_dir, stem, &doc, source_only);
        }
    }

    let started = std::time::Instant::now();
    let result = compile_with(&source, &doc.cfg, &doc.assets);
    let elapsed = started.elapsed();

    // Report diagnostics from the real Typst compiler, *where they are*.
    //
    // This printed `[severity] message` and nothing else, for as long as the CLI
    // has existed — while the engine was computing a line, a column, the command
    // the trouble is about and a spelling suggestion for every one of them,
    // because the browser editor puts a mark in its gutter. So a writer
    // compiling a sefer here read "the command here is missing an argument:
    // body" with no idea which command or which of three hundred lines.
    //
    // `Diagnostic::one_line` is where that is written now, once, so the Emacs
    // client says the same thing.
    let whose = input.display().to_string();
    // Lines are counted in what the compiler was handed, and what it was handed
    // begins with the document's own `#let` preamble. `Diagnostic::line` says so
    // in as many words — *"a caller that prepends anything subtracts its own
    // line count. It knows what it added; the engine does not."* — and this is
    // that subtraction. Without it every diagnostic in a document that defines
    // one command names a line two further down than the writer's.
    //
    // A diagnostic that lands *inside* the preamble is not a line of the
    // writer's document at all, so it is said in those words rather than
    // clamped to line 1, which would point at innocent text.
    let preamble = doc.preamble_lines();
    for d in &result.diagnostics {
        let mut d = d.clone();
        if preamble > 0 && d.file.is_none() {
            match d.line {
                Some(line) if line > preamble => d.line = Some(line - preamble),
                Some(_) => {
                    d.line = None;
                    d.column = None;
                    d.message
                        .push_str(" — in this document's own commands, not in its text");
                }
                None => {}
            }
        }
        eprintln!("{}", d.one_line(&whose));
    }

    if let Some(pdf) = &result.pdf {
        let pdf_path = out_dir.join(format!("{stem}.pdf"));
        if let Err(e) = std::fs::write(&pdf_path, pdf) {
            eprintln!("error: cannot write {}: {e}", pdf_path.display());
            return ExitCode::from(1);
        }
        // The page images, and whether they arrived.
        //
        // This was `let _ = std::fs::write(...)` under a `✓ compiled … (43
        // page(s))` and an exit code of 0. A full disk, a read-only directory or
        // a path too long produced the success line with no SVGs on disk and
        // nothing said — which is exactly the class of small lie the PDF write
        // three lines up is checked to avoid, in the same loop body's sibling.
        let mut failed = 0usize;
        for (i, svg) in result.pages_svg.iter().enumerate() {
            let svg_path = out_dir.join(format!("{stem}.page-{}.svg", i + 1));
            if let Err(e) = std::fs::write(&svg_path, svg) {
                eprintln!("error: cannot write {}: {e}", svg_path.display());
                failed += 1;
            }
        }
        // The success line comes **after** the failure count, not before it.
        //
        // It used to be printed first, so a run whose page images all failed said
        // `✓ compiled … (43 page(s))` and then `✗ 43 of 43 page image(s) could not
        // be written` and exited 1 — two lines, one of them false, in the order a
        // reader takes them. `tests/cli.rs` asserts the pair: a page image that
        // cannot be written is an error, a non-zero exit, and *no* success line.
        if failed > 0 {
            eprintln!(
                "✗ {failed} of {} page image(s) could not be written",
                result.pages_svg.len()
            );
            return ExitCode::from(1);
        }
        println!(
            "✓ compiled {} → {} ({} page(s), {} bytes PDF) in {:.0}ms",
            input.display(),
            pdf_path.display(),
            result.pages_svg.len(),
            pdf.len(),
            elapsed.as_secs_f64() * 1000.0,
        );
        ExitCode::SUCCESS
    } else {
        eprintln!(
            "✗ compilation failed ({} diagnostic(s))",
            result.diagnostics.len()
        );
        ExitCode::from(1)
    }
}

/// `ksav --engine latex`: the document written as LaTeX and built with the
/// system's LuaLaTeX, or with `--source`, the `.tex` and `ksav.sty` written
/// beside each other as a standalone export.
fn tex_build(
    engine: ksav_engine::model::Engine,
    input: &Path,
    out_dir: &Path,
    stem: &str,
    file: &docfile::DocFile,
    source_only: bool,
) -> ExitCode {
    use ksav_engine::model::{context, latex, Document, Engine};
    use ksav_engine::tex;

    let context = engine == Engine::Context;
    let name = if context { "ConTeXt" } else { "LuaLaTeX" };
    let assets = &file.assets;
    let doc = Document::read(&file.source(), &file.cfg, assets);
    let refusals = if context {
        context::refusals(&doc)
    } else {
        latex::refusals(&doc)
    };
    for gap in refusals {
        let why = match gap.support {
            ksav_engine::model::capability::Support::Refused(why) => why,
            _ => continue,
        };
        let done = match doc.setup.unprintable {
            ksav_engine::model::Unprintable::Stop => "refuses",
            ksav_engine::model::Unprintable::Omit => "leaves out",
        };
        eprintln!(
            "warning: {}: {} {done} {}: {why}",
            input.display(),
            engine.name(),
            gap.feature
        );
    }
    if source_only {
        // The document is named after its source; everything beside it keeps
        // the name it is read by, so `lualatex {stem}.tex` (or `context
        // {stem}.tex`) builds it.
        let tex_path = out_dir.join(format!("{stem}.tex"));
        let files = if context {
            context::source_files(&doc, assets)
        } else {
            latex::source_files(&doc, assets)
        };
        let written = files.iter().try_for_each(|(name, bytes)| {
            let path = if name == "document.tex" {
                tex_path.clone()
            } else {
                out_dir.join(name)
            };
            std::fs::write(path, bytes)
        });
        return match written {
            Ok(()) => {
                println!(
                    "✓ wrote {}, {} and {} more files",
                    tex_path.display(),
                    if context { "ksav-env.tex" } else { "ksav.sty" },
                    files.len() - 2
                );
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("error: cannot write {}: {e}", tex_path.display());
                ExitCode::from(1)
            }
        };
    }
    let Some(install) = tex::detect() else {
        eprintln!(
            "error: no {name} on this machine; `ksav tex install` puts a TeX Live with it in Ksav's own folder, or use --source"
        );
        return ExitCode::from(1);
    };
    if !install.missing.is_empty() {
        eprintln!(
            "warning: this TeX installation lacks {}",
            install.missing.join(", ")
        );
        if let Some(fix) = install.fix() {
            eprintln!("  to add them: {fix}");
        }
    }
    let cache = tex::cache_dir();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let started = std::time::Instant::now();
    if context && tex::context_binary(&install).is_none() {
        eprintln!(
            "error: this TeX has no ConTeXt beside {}; add TeX Live's collection-context, or use --source",
            install.lualatex.display()
        );
        return ExitCode::from(1);
    }
    let built = if context {
        tex::build_context(&doc, assets, &install, &cache, &cancel)
    } else {
        tex::build(&doc, assets, &install, &cache, &cancel)
    };
    match built {
        Ok(built) => {
            let pdf_path = out_dir.join(format!("{stem}.pdf"));
            if let Err(e) = std::fs::write(&pdf_path, &built.pdf) {
                eprintln!("error: cannot write {}: {e}", pdf_path.display());
                return ExitCode::from(1);
            }
            println!(
                "✓ built {} with {name} → {} ({} pass(es), {} bytes PDF) in {:.0}ms",
                input.display(),
                pdf_path.display(),
                built.passes,
                built.pdf.len(),
                started.elapsed().as_secs_f64() * 1000.0,
            );
            ExitCode::SUCCESS
        }
        Err(tex::BuildError::Failed { errors, .. }) => {
            for e in &errors {
                eprintln!("{e}");
            }
            eprintln!("✗ {name} stopped ({} error(s))", errors.len());
            ExitCode::from(1)
        }
        Err(e) => {
            eprintln!("✗ {e}");
            ExitCode::from(1)
        }
    }
}

/// `ksav report`: the capability table read over one document
/// (`BACKENDS.md` §2). Exits 1 when the chosen engine refuses something in it,
/// so a build script can ask before it builds.
fn report(args: &[String]) -> ExitCode {
    use ksav_engine::model::capability::{portable, Report, Support};
    use ksav_engine::model::{self, Engine};

    let mut input = None;
    let mut engine = None;
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if let Some(name) = arg
            .strip_prefix("--engine=")
            .or_else(|| (arg == "--engine").then(|| it.next().map(String::as_str).unwrap_or("")))
        {
            match Engine::read(name) {
                Some(e) => engine = Some(e),
                None => {
                    eprintln!("error: unknown engine {name:?}; one of typst, latex, context");
                    return ExitCode::from(2);
                }
            }
        } else if arg.starts_with('-') || input.is_some() {
            eprintln!("error: unexpected argument {arg}");
            usage(&mut std::io::stderr());
            return ExitCode::from(2);
        } else {
            input = Some(PathBuf::from(arg));
        }
    }
    let Some(input) = input else {
        usage(&mut std::io::stderr());
        return ExitCode::from(2);
    };
    let text = match std::fs::read_to_string(&input) {
        Ok(s) => s.strip_prefix('\u{feff}').unwrap_or(&s).to_string(),
        Err(e) => {
            eprintln!("error: cannot read {}: {e}", input.display());
            return ExitCode::from(2);
        }
    };
    let body = docfile::read(&text).body;
    let flow = model::lower(&body);
    let line = |at: usize| {
        body.as_bytes()[..at.min(body.len())]
            .iter()
            .filter(|&&b| b == b'\n')
            .count()
            + 1
    };

    let names: Vec<_> = portable(&flow).iter().map(|e| e.name()).collect();
    println!(
        "portable to: {}",
        if names.is_empty() {
            "none".to_string()
        } else {
            names.join(", ")
        }
    );
    let engines: Vec<Engine> = engine.map_or_else(|| Engine::ALL.to_vec(), |e| vec![e]);
    let mut refused = false;
    for e in engines {
        let report = Report::of(&flow, e);
        let name = e.name();
        if report.is_clean() {
            println!("{name}: prints everything as written");
            continue;
        }
        println!("{name}:");
        for gap in &report.gaps {
            let (kind, why) = match gap.support {
                Support::Refused(why) => ("refused", why),
                Support::Approximate(how) => ("approximate", how),
                Support::Native => continue,
            };
            let what = gap.detail.as_ref().map_or_else(
                || gap.feature.to_string(),
                |d| format!("{} — {d}", gap.feature),
            );
            println!(
                "  {}:{}: {kind}: {what}: {why}",
                input.display(),
                line(gap.span.from)
            );
        }
        refused |= engine.is_some() && report.refused().next().is_some();
    }
    if refused {
        ExitCode::from(1)
    } else {
        ExitCode::SUCCESS
    }
}

/// `ksav tex`: what LaTeX there is, and Ksav's own install of it (§8).
fn tex_command(action: Option<&str>) -> ExitCode {
    use ksav_engine::tex;
    use ksav_engine::texinstall::{self, State};
    match action {
        None | Some("status") => {}
        Some("install") => {
            eprintln!(
                "installing TeX Live (about {} MB) from {} into {}",
                texinstall::SIZE_MB,
                texinstall::MIRROR,
                tex::home().map_or_else(|| "?".into(), |h| h.display().to_string())
            );
            texinstall::start();
            let mut shown = 0;
            let mut last_step = String::new();
            loop {
                match texinstall::state() {
                    State::Running { step, log } => {
                        if step != last_step {
                            eprintln!("· {step}");
                            last_step = step;
                        }
                        shown = shown.min(log.len());
                        for l in &log[shown..] {
                            eprintln!("  {l}");
                        }
                        shown = log.len();
                        std::thread::sleep(std::time::Duration::from_millis(500));
                    }
                    State::Done => break,
                    State::Failed { error, .. } => {
                        eprintln!("error: {error}");
                        return ExitCode::from(1);
                    }
                    State::Cancelled | State::Idle => return ExitCode::from(1),
                }
            }
        }
        Some("remove") => {
            if let Err(e) = texinstall::remove() {
                eprintln!("error: {e}");
                return ExitCode::from(1);
            }
        }
        Some(other) => {
            eprintln!("error: unknown `ksav tex {other}`; try status, install or remove");
            return ExitCode::from(2);
        }
    }
    match tex::detect() {
        None => {
            println!(
                "no TeX (LuaLaTeX or ConTeXt); `ksav tex install` puts TeX Live in Ksav's own folder"
            );
            ExitCode::from(1)
        }
        Some(found) => {
            println!("{} ({:?})", found.lualatex.display(), found.source);
            if found.missing.is_empty() {
                println!("it has everything Ksav uses");
                ExitCode::SUCCESS
            } else {
                println!("it lacks {}", found.missing.join(", "));
                if let Some(fix) = found.fix() {
                    println!("to add them: {fix}");
                }
                ExitCode::from(1)
            }
        }
    }
}
