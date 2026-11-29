//! Read a `.ksav` into the document model and say what came of it.
//!
//! `cargo run --example model -- file.ksav` prints what the model typed, what
//! it kept verbatim and why, and whether the document written back from the
//! model lays out to the same pages. Add `--typst` to print that written-back
//! source instead.

use std::collections::HashSet;

use ksav_engine::model::{typst, Census, Document, RawWhy};
use ksav_engine::{compile_parts, docfile, Wants};

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let show_source = args.iter().any(|a| a == "--typst");
    args.retain(|a| a != "--typst");
    let Some(path) = args.first() else {
        eprintln!("usage: model <file.ksav> [--typst]");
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
        };
        println!("  {n:5}  {why}");
    }

    let wants = Wants {
        pdf: true,
        ..Wants::default()
    };
    let before = compile_parts(&source, &file.cfg, &file.assets, wants, &HashSet::new());
    let after = compile_parts(&written, &doc.setup, &file.assets, wants, &HashSet::new());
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
