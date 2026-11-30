//! Read a `.ksav` into the document model and say what came of it.
//!
//! `cargo run --example model -- file.ksav` prints what the model typed, what
//! it kept verbatim and why, and whether the document laid out from the model
//! is the same pages as the document laid out as written.
//!
//! * `--typst` prints the source the model writes instead.
//! * `--out DIR` writes the pages laid out from the model into `DIR`, under
//!   the names `ksav file.ksav DIR` gives them — `file.pdf` and
//!   `file.page-N.svg` — so the two directories can be compared with `diff -r`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ksav_engine::model::{typst, Census, Document, RawWhy};
use ksav_engine::{compile_parts, docfile, Wants};

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let show_source = args.iter().any(|a| a == "--typst");
    args.retain(|a| a != "--typst");
    let out_dir: Option<PathBuf> = args.iter().position(|a| a == "--out").map(|at| {
        args.remove(at);
        if at >= args.len() {
            eprintln!("--out takes a directory");
            std::process::exit(2);
        }
        PathBuf::from(args.remove(at))
    });
    let Some(path) = args.first() else {
        eprintln!("usage: model <file.ksav> [--typst] [--out DIR]");
        std::process::exit(2);
    };
    let text = std::fs::read_to_string(path).expect("read");
    let file = docfile::read(&text);
    let source = file.source();
    let doc = Document::read(&source, &file.cfg, &file.assets);
    let written = typst::emit(&doc.body);
    if show_source {
        print!("{written}");
        return;
    }
    if let Some(dir) = out_dir {
        let out = typst::compile(&doc, &file.assets, Wants::export());
        let Some(pdf) = &out.pdf else {
            eprintln!("laid out from the model, the document does not compile");
            std::process::exit(1);
        };
        let stem = Path::new(path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("document");
        std::fs::create_dir_all(&dir).expect("create the directory");
        std::fs::write(dir.join(format!("{stem}.pdf")), pdf).expect("write the PDF");
        for (i, svg) in out.pages_svg.iter().enumerate() {
            std::fs::write(dir.join(format!("{stem}.page-{}.svg", i + 1)), svg)
                .expect("write a page");
        }
        println!(
            "from the model: {} page(s) in {}",
            out.pages_svg.len(),
            dir.display()
        );
        return;
    }

    let census = Census::of(&doc.body);
    println!("typed nodes: {}", census.typed_nodes());
    for (name, n) in &census.typed {
        println!("  {n:5}  {name}");
    }
    println!(
        "kept verbatim: {} node(s), {} of {} bytes",
        census.raw_nodes(),
        census.raw_bytes,
        source.len()
    );
    for (why, n) in &census.raw {
        let why = match why {
            RawWhy::Markup(what) => format!("Typst markup: {what}"),
            RawWhy::Code(what) => format!("Typst code: {what}"),
            RawWhy::Command(name) => format!("a command the model does not type: #{name}"),
            RawWhy::Rebound(name) => format!("#{name}, which this document redefines"),
            RawWhy::Argument { command, what } => format!("#{command}: {what}"),
            RawWhy::Syntax => "the body does not parse".to_string(),
            RawWhy::Measured => {
                "the engine measures this body off its text, and differently rewritten".to_string()
            }
        };
        println!("  {n:5}  {why}");
    }

    let wants = Wants {
        pdf: true,
        ..Wants::default()
    };
    let before = compile_parts(&source, &file.cfg, &file.assets, wants, &HashSet::new());
    let after = typst::compile(&doc, &file.assets, wants);
    if !before.ok() {
        println!("pages: the document does not compile, so there is nothing to compare");
        return;
    }
    let same_text = written == source;
    println!(
        "written back: {} bytes, {}",
        written.len(),
        if same_text {
            "the same text"
        } else {
            "not the same text"
        }
    );
    let mut different = Vec::new();
    for n in 0..before.pages_svg.len().max(after.pages_svg.len()) {
        if before.pages_svg.get(n) != after.pages_svg.get(n) {
            different.push(n + 1);
        }
    }
    println!(
        "pages: {} as written, {} from the model, {} identical as SVG; PDF {}",
        before.pages_svg.len(),
        after.pages_svg.len(),
        before.pages_svg.len().max(after.pages_svg.len()) - different.len(),
        if before.pdf == after.pdf {
            "identical"
        } else {
            "different"
        },
    );
    if !different.is_empty() {
        println!("different pages: {different:?}");
        std::process::exit(1);
    }
    if before.pdf != after.pdf {
        std::process::exit(1);
    }
}
