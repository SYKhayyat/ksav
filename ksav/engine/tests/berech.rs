//! The knee, and the primitive underneath it.
//!
//! `ברך` — a knee — is the step where a block indents around its neighbour and
//! the text carries on underneath it: the shape of a Vilna daf, where the
//! peirush runs beside the gemara and then continues full width below. The trade
//! has a word for it and `NOTES-PLAN` borrowed "L-shape" and "Vilna wrap" from
//! English tooling instead.
//!
//! # The ❌ it is answering
//!
//! The sefer-engine survey scores Typst ❌ on this, citing Typst's own creator:
//! regions in a sequence must share a width, and regions can only be
//! rectangular. That is **right about the mechanism and wrong as a limit on the
//! page**, because the knee does not need flow — it needs to know where the
//! column runs out, and `measure` answers that exactly.
//!
//! So the ❌ stands for "Typst will not flow this for you" and falls for "this
//! cannot be typeset". The distinction matters because the first is a fact and
//! the second was being treated as one.
//!
//! # And it is the same function as note splitting
//!
//! `_ct_fit` is `fitPrefix(content, width, height) -> (head, tail)`. Applied
//! across a page break it carries the overflow of a note; applied across a
//! corner it is this. They looked like two problems for a long time.

use ksav_engine::{probe, DocConfig};

fn laid(body: &str) -> Vec<probe::TextRun> {
    let doc = probe::layout(body, &DocConfig::default())
        .unwrap_or_else(|d| panic!("did not compile: {d:?}"));
    probe::text_runs(&doc)
}

/// Fifty numbered words beside a neighbour of a stated depth.
fn knee(width: &str) -> Vec<probe::TextRun> {
    let words: Vec<String> = (1..=50).map(|i| format!("מילה{i:03}")).collect();
    let gemara = "גמרא. ".repeat(20);
    laid(&format!(
        "#ברך(\n  \"{}\",\n  [{}],\n  רוחב: {width},\n)\n",
        words.join(" "),
        gemara
    ))
}

/// Every word arrives, once.
///
/// The failure this is really about is a cut that loses what it could not
/// divide, or repeats the seam. Both are silent on the page — a missing word in
/// the middle of a peirush reads as a peirush.
#[test]
fn a_knee_loses_no_words_and_repeats_none() {
    let runs = knee("35%");
    let all: String = runs.iter().map(|r| r.text.clone()).collect();
    for i in 1..=50 {
        let w = format!("מילה{i:03}");
        let n = all.matches(&w).count();
        assert_eq!(n, 1, "{w} appears {n} times, and should appear once");
    }
}

/// The text is continuous across the corner: what is beside the neighbour comes
/// before what is under it, in the order it was written.
#[test]
fn the_text_carries_on_under_the_neighbour() {
    let runs = knee("35%");
    // Lines, not runs. A word can be split across shaping boundaries — the
    // sister test passes because it concatenates everything — so asking a single
    // run whether it contains a word is asking where Typst happened to break.
    let lines = probe::lines(&runs, 1.0);
    let y_of = |w: &str| {
        lines
            .iter()
            .find(|l| l.contains(w))
            .unwrap_or_else(|| panic!("{w} printed nowhere"))
            .y
    };
    assert!(
        y_of("מילה001") < y_of("מילה050"),
        "the tail printed above the head"
    );
    // The neighbour is beside the head and above the tail, which is what makes
    // this a knee rather than two stacked blocks.
    let gem = lines
        .iter()
        .find(|l| l.contains("גמרא"))
        .expect("the neighbour printed nowhere");
    assert!(
        (gem.y - y_of("מילה001")).abs() < 2.0,
        "the neighbour starts at y={} and the column at y={} — they are not level",
        gem.y,
        y_of("מילה001")
    );
    assert!(
        y_of("מילה050") > gem.y,
        "the tail did not carry on below the neighbour"
    );
}

/// A narrower column knees earlier, which is the whole of what "computed" means.
///
/// If the split were a constant this would not move, and a constant is what the
/// prior art uses: "~45–50 Hebrew characters per line", "lines ≈ height / 13.5".
#[test]
fn a_narrower_column_runs_out_sooner() {
    let last_beside = |width: &str| {
        let runs = knee(width);
        let top = runs
            .iter()
            .filter(|r| r.text.contains("מילה"))
            .map(|r| r.y)
            .fold(f64::MAX, f64::min);
        // The words on the first line of the column, which is the widest
        // evidence of how much fitted beside the neighbour.
        let first: String = runs
            .iter()
            .filter(|r| (r.y - top).abs() < 1.0)
            .map(|r| r.text.clone())
            .collect();
        (1..=50)
            .filter(|i| first.contains(&format!("מילה{i:03}")))
            .count()
    };
    let narrow = last_beside("25%");
    let wide = last_beside("45%");
    assert!(
        wide > narrow,
        "a 45% column fitted {wide} words on its first line and a 25% one {narrow} \
         — the split is not being computed"
    );
}

/// A knee whose neighbour is a **central block** (#65): the text runs down
/// both sides of it, and on at full width underneath.
///
/// The edge knee puts the neighbour at the reading side's far edge, so the only
/// evidence it leaves is a column on one side of it. Here the measure is split
/// three ways and the first words are on the other side of the neighbour as
/// well, which is the shape a one-sided knee cannot make.
#[test]
fn a_central_block_has_the_text_down_both_sides() {
    let words: Vec<String> = (1..=60).map(|i| format!("מילה{i:03}")).collect();
    let gemara = "גמרא ".repeat(18);
    let runs = laid(&format!(
        "#ברך(\n  \"{}\",\n  [{}],\n  רוחב: 30%,\n  מיקום: \"מרכז\",\n)\n",
        words.join(" "),
        gemara
    ));
    // Every word arrives, once — the two cuts are two slices of one string,
    // and a seam that repeated or dropped a word is silent on the page.
    let all: String = runs.iter().map(|r| r.text.clone()).collect();
    for i in 1..=60 {
        let w = format!("מילה{i:03}");
        let n = all.matches(&w).count();
        assert_eq!(n, 1, "{w} appears {n} times, and should appear once");
    }
    // The neighbour's own box, from its first line.
    let gem: Vec<&probe::TextRun> = runs.iter().filter(|r| r.text.contains("גמרא")).collect();
    let gem_lo = gem.iter().map(|r| r.x).fold(f64::MAX, f64::min);
    let gem_hi = gem.iter().map(|r| r.x + r.width).fold(f64::MIN, f64::max);
    let gem_y = gem.iter().map(|r| r.y).fold(f64::MAX, f64::min);
    // Words on the neighbour's first line, on each side of it. Typst splits a
    // word like `מילה001` into two runs (the Hebrew stem and the digits), so the
    // word is recognised by its stem and its extent is the stem's own.
    let mut left = 0usize;
    let mut right = 0usize;
    for r in runs.iter().filter(|r| r.text.contains("מילה")) {
        if (r.y - gem_y).abs() >= 2.0 {
            continue;
        }
        if r.x + r.width <= gem_lo + 1.0 {
            left += 1;
        } else if r.x >= gem_hi - 1.0 {
            right += 1;
        }
    }
    assert!(
        left > 0 && right > 0,
        "the neighbour has {left} word(s) on its left and {right} on its right on its \
         first line — a central block has text on both sides of it"
    );
    // And what did not fit beside it carries on underneath, at full width: the
    // tail reaches past the neighbour on both sides, which a line still in a
    // side column could not do.
    let last_y = probe::lines(&runs, 1.0)
        .iter()
        .find(|l| l.reading.contains("מילה060"))
        .expect("the last word printed nowhere")
        .y;
    assert!(
        last_y > gem_y + 2.0,
        "the tail printed at y={last_y} and the neighbour starts at y={gem_y}",
    );
    let tail: Vec<&probe::TextRun> = runs
        .iter()
        .filter(|r| r.text.contains("מילה") && r.y > gem_y + 2.0)
        .collect();
    let tail_lo = tail.iter().map(|r| r.x).fold(f64::MAX, f64::min);
    let tail_hi = tail.iter().map(|r| r.x + r.width).fold(f64::MIN, f64::max);
    assert!(
        tail_hi > gem_hi && tail_lo < gem_lo,
        "the tail spans {tail_lo:.1}..{tail_hi:.1}pt and the neighbour {gem_lo:.1}..{gem_hi:.1}pt \
         — the tail is not at full width"
    );
}

/// The edge knee is still the default: `מיקום` unspoken puts the neighbour at
/// the reading side's far edge, with the column on one side of it only.
#[test]
fn the_edge_knee_has_no_text_on_the_far_side_of_its_neighbour() {
    let words: Vec<String> = (1..=60).map(|i| format!("מילה{i:03}")).collect();
    let gemara = "גמרא ".repeat(18);
    let runs = laid(&format!(
        "#ברך(\n  \"{}\",\n  [{}],\n  רוחב: 30%,\n)\n",
        words.join(" "),
        gemara
    ));
    let gem: Vec<&probe::TextRun> = runs.iter().filter(|r| r.text.contains("גמרא")).collect();
    let gem_lo = gem.iter().map(|r| r.x).fold(f64::MAX, f64::min);
    let gem_y = gem.iter().map(|r| r.y).fold(f64::MAX, f64::min);
    let beside_on_the_far_side = runs.iter().any(|r| {
        r.text.contains("מילה") && (r.y - gem_y).abs() < 2.0 && r.x + r.width <= gem_lo + 1.0
    });
    assert!(
        !beside_on_the_far_side,
        "the edge knee put a word beyond its neighbour, which is the central knee"
    );
}

/// A central knee with a short commentary keeps every word beside the neighbour;
/// with a long one it carries the remainder below. Both stay on the sheet (#65).
#[test]
fn a_central_knee_handles_short_and_long_commentary_inside_the_sheet() {
    for (n, expect_tail) in [(8usize, false), (90usize, true)] {
        let words: Vec<String> = (1..=n).map(|i| format!("מילה{i:03}")).collect();
        let gemara = "גמרא ".repeat(18);
        let cfg = DocConfig {
            dir: "rtl".to_string(),
            ..Default::default()
        };
        let doc = probe::layout(
            &format!(
                "#ברך(\n  \"{}\",\n  [{}],\n  רוחב: 30%,\n  מיקום: \"מרכז\",\n)\n",
                words.join(" "),
                gemara
            ),
            &cfg,
        )
        .unwrap_or_else(|d| panic!("did not compile: {d:?}"));
        let runs = probe::text_runs(&doc);
        let (page_w, page_h) = probe::page_sizes(&doc)[0];
        let all: String = runs.iter().map(|r| r.text.clone()).collect();
        for w in &words {
            let count = all.matches(w).count();
            assert_eq!(
                count, 1,
                "with {n} words, {w} appears {count} times and should appear once"
            );
        }
        let gem: Vec<&probe::TextRun> = runs.iter().filter(|r| r.text.contains("גמרא")).collect();
        let gem_bottom = gem.iter().map(|r| r.y).fold(f64::MIN, f64::max);
        let words_below = runs
            .iter()
            .filter(|r| r.text.contains("מילה") && r.y > gem_bottom + 1.0)
            .count();
        assert_eq!(
            words_below > 0,
            expect_tail,
            "with {n} words, {words_below} word run(s) fell below the neighbour \
             (tail expected: {expect_tail})"
        );
        assert!(
            runs.iter()
                .all(|r| r.y <= page_h && r.x >= -1.0 && r.x + r.width <= page_w + 1.0),
            "with {n} words something was laid outside the {page_w:.1}×{page_h:.1}pt sheet"
        );
    }
}

/// The central knee in both directions: the commentary runs down both sides of
/// the block and on underneath it, whatever the reading direction.
#[test]
fn a_central_knee_holds_its_shape_in_rtl_and_ltr() {
    for (dir, stem, neighbour) in [("rtl", "מילה", "גמרא"), ("ltr", "word", "gemara")] {
        let words: Vec<String> = (1..=60).map(|i| format!("{stem}{i:03}")).collect();
        let block = format!("{neighbour} ").repeat(18);
        let cfg = DocConfig {
            dir: dir.to_string(),
            ..Default::default()
        };
        let doc = probe::layout(
            &format!(
                "#ברך(\n  \"{}\",\n  [{}],\n  רוחב: 30%,\n  מיקום: \"מרכז\",\n)\n",
                words.join(" "),
                block
            ),
            &cfg,
        )
        .unwrap_or_else(|d| panic!("{dir} did not compile: {d:?}"));
        let runs = probe::text_runs(&doc);
        let all: String = runs.iter().map(|r| r.text.clone()).collect();
        for w in &words {
            let count = all.matches(w).count();
            assert_eq!(
                count, 1,
                "{dir}: {w} appears {count} times and should appear once"
            );
        }
        let middle: Vec<&probe::TextRun> =
            runs.iter().filter(|r| r.text.contains(neighbour)).collect();
        let lo = middle.iter().map(|r| r.x).fold(f64::MAX, f64::min);
        let hi = middle
            .iter()
            .map(|r| r.x + r.width)
            .fold(f64::MIN, f64::max);
        let top = middle.iter().map(|r| r.y).fold(f64::MAX, f64::min);
        let mut left = 0usize;
        let mut right = 0usize;
        for r in runs.iter().filter(|r| r.text.contains(stem)) {
            if (r.y - top).abs() >= 2.0 {
                continue;
            }
            if r.x + r.width <= lo + 1.0 {
                left += 1;
            } else if r.x >= hi - 1.0 {
                right += 1;
            }
        }
        assert!(
            left > 0 && right > 0,
            "{dir}: {left} word(s) left of the neighbour and {right} right of it \
             — a central knee needs text on both sides"
        );
        let last_y = probe::lines(&runs, 1.0)
            .iter()
            .find(|l| l.reading.contains(&words[words.len() - 1]))
            .unwrap_or_else(|| panic!("{dir}: the last word printed nowhere"))
            .y;
        assert!(
            last_y > top + 2.0,
            "{dir}: the tail printed at y={last_y} and the neighbour starts at y={top}"
        );
    }
}

/// A table has no word boundary to cut at, so the knee refuses it and says
/// why instead of silently dropping or flattening it. This is the
/// word-granularity limit (#65, NOTES-PRIOR-ART §5c), pinned so a future
/// rich-content route has to change this deliberately.
#[test]
fn a_table_in_the_commentary_is_refused_and_says_why() {
    let cells: Vec<String> = (1..=16).map(|i| format!("מילה{i:03}")).collect();
    let rows: Vec<String> = cells
        .chunks(2)
        .map(|pair| format!("[{}], [{}]", pair[0], pair[1]))
        .collect();
    let table = format!("#טבלה(עמודות: 2, {},)", rows.join(", "));
    let gemara = "גמרא ".repeat(18);
    let source = format!(
        "#ברך(\n  [{}],\n  [{}],\n  רוחב: 30%,\n  מיקום: \"מרכז\",\n)\n",
        table, gemara
    );
    let result = probe::layout(&source, &DocConfig::default());
    let Err(diags) = result else {
        panic!("a table in the commentary compiled — the knee has no word boundary to cut it at");
    };
    let text = diags
        .iter()
        .map(|d| format!("{d:?}"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        text.contains("word boundary") || text.contains("מחרוזת מילים"),
        "the refusal did not say why: {text}"
    );
}
