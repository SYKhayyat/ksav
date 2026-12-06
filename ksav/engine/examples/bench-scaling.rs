//! The scaling datapoints, reproducible.
//!
//! The 23 August audit measured three shapes and recorded them as numbers in
//! prose — a 2 MB single word at 10 s, a 4.7 MB body over HTTP at 20 s, and
//! 240 collected endnotes at 225 ms wall with the endnote path flat. A number
//! in prose is a claim nobody has to keep true; this example is the same three
//! measurements as a command anybody can re-run, so the next audit compares
//! against an instrument instead of a paragraph.
//!
//! ```sh
//! cargo run --release --example bench-scaling
//! ```
//!
//! Not a test on purpose: wall-clock assertions fail on a loaded CI box and
//! pass while hiding a regression twice their size. The numbers are for the
//! human reading them, beside `bench-incr`'s per-keystroke costs.
use ksav_engine::{compile_doc, DocConfig};
use std::time::Instant;

/// One enormous single word: the pathological case, where layout cannot break
/// a line and every shaping attempt covers the whole thing.
fn one_word(mb: usize) -> String {
    // A real Hebrew letter repeated; a single glyph means no font fallback and
    // keeps the measurement about layout rather than about shapings.
    "א".repeat(mb * 1024 * 1024 / 2)
}

/// Many collected endnotes: the apparatus path the audit found flat, held to
/// that finding.
fn endnotes(n: usize) -> String {
    let body = "פסק קצר של טקסט לפני ההערה";
    let mut s = String::new();
    for i in 1..=n {
        s.push_str(&format!(
            "{body}#הערה(ערוץ: \"ג\")[הערה מספר {i} בת ארבע מילים בערך.] "
        ));
    }
    s.push_str("\n#הצג_אזור(\"ג\")\n");
    s
}

/// Many pages, each carrying notes into a fixed foot band: the footer
/// machinery's own scaling shape — the assignment walk runs per page, per
/// footer evaluation, so the question is whether its cost grows quadratically
/// in the page count at sizes a real sefer reaches. Beside it, the same
/// pagination with no apparatus, so the base layout cost can be subtracted
/// rather than guessed.
fn paged_notes(pages: usize, per_page: usize, with_notes: bool) -> String {
    let mut s = String::from("#אזור(\"ב\", מיקום: \"רגל\", גובה: שורות(4))\n");
    for p in 1..=pages {
        for i in 1..=per_page {
            if with_notes {
                s.push_str(&format!(
                    "פסק {p}־{i} קצר לפני הערתו#הערה(אזור: \"ב\")[הערה {p}/{i} בת ארבע מילים בערך.] "
                ));
            } else {
                s.push_str(&format!("פסק {p}־{i} קצר בלי הערה כלל. "));
            }
        }
        s.push_str("\n#מעבר_עמוד\n");
    }
    s
}

/// Many pages, each with notes in the side column: the other walk E5 named.
/// A page's column is drawn from the page's foreground, and the foreground
/// places every note up to its own page before it draws the ones that are its.
///
/// One wrapper per page, because a page break is not allowed inside one.
fn paged_side_notes(pages: usize, per_page: usize, with_notes: bool) -> String {
    let mut s = String::new();
    for p in 1..=pages {
        s.push_str("#sidenotes[\n");
        for i in 1..=per_page {
            if with_notes {
                s.push_str(&format!(
                    "Passage {p}-{i}, short, before its note#sidenote[Note {p}/{i} at the side.] and a few more words of the body after it to fill a line.\n\n"
                ));
            } else {
                s.push_str(&format!(
                    "Passage {p}-{i}, short, with no note at all and a few more words of the body after it to fill a line.\n\n"
                ));
            }
        }
        s.push_str("]\n#pbreak\n");
    }
    s
}

fn timed(name: &str, body: &str) {
    let t = Instant::now();
    let out = compile_doc(body, &DocConfig::default());
    let ms = t.elapsed().as_secs_f64() * 1000.0;
    match out {
        Ok(doc) => println!("{name:24} {ms:>8.0}ms  pages={}", doc.pages().len()),
        Err(diags) => {
            let first = diags
                .first()
                .map(|d| d.message.split('·').next().unwrap_or("").trim().to_string())
                .unwrap_or_default();
            println!("{name:24} {ms:>8.0}ms  REFUSED: {first}");
        }
    }
}

fn main() {
    // `bench-scaling walks` prints only the two apparatus walks, at the sizes
    // where their growth shows; `bench-scaling write <dir>` writes those
    // documents as files, for `examples/timing.rs` to read.
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("walks") => return walks(),
        Some("write") => {
            let dir = args.get(2).expect("usage: bench-scaling write <dir>");
            for pages in [40usize, 80, 160] {
                for (name, body) in walk_shapes(pages) {
                    let path = format!("{dir}/{name}-{pages}.ksav");
                    std::fs::write(&path, body).unwrap_or_else(|e| panic!("write {path}: {e}"));
                }
            }
            return;
        }
        _ => {}
    }
    println!("single 2 MB word (audit: ~10 s):");
    timed("  one-word 2 MB", &one_word(2));
    println!("collected endnotes (audit: 240 in 225 ms):");
    for n in [120usize, 240] {
        timed(&format!("  {n} endnotes"), &endnotes(n));
    }
    println!("foot-band notes on every page (the E4/E5 shape):");
    for pages in [10usize, 20, 40] {
        timed(
            &format!("  {pages}p x 4 notes"),
            &paged_notes(pages, 4, true),
        );
        timed(&format!("  {pages}p bare"), &paged_notes(pages, 4, false));
    }
}

/// The shapes of plan item 7 (1 December 2026), each beside the same pages
/// with no notes: three notes a page into a foot band that holds them, so
/// nothing carries; four a page, which is the shape above; four a page in the
/// side column.
fn walk_shapes(pages: usize) -> Vec<(&'static str, String)> {
    vec![
        ("foot-3", paged_notes(pages, 3, true)),
        ("foot-4", paged_notes(pages, 4, true)),
        ("foot-bare", paged_notes(pages, 4, false)),
        ("side-4", paged_side_notes(pages, 4, true)),
        ("side-bare", paged_side_notes(pages, 4, false)),
    ]
}

fn walks() {
    println!("the foot and side walks, by page count (linear growth doubles a row):");
    for pages in [40usize, 80, 160] {
        for (name, body) in walk_shapes(pages) {
            timed(&format!("  {name} {pages}p"), &body);
        }
    }
}
