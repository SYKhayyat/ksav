//! Where each note's entry printed, against where its marker printed (#386/#387).
//!
//! # The invariant a footnote has
//!
//! A note's entry belongs at the foot of the page its marker is on, or the
//! next one when the entry is too long or the engine pushed it over. It is
//! never printed on a page **before** its marker's page. Two upstream Typst
//! layout faults break that (`ksav` does not patch Typst for either):
//!
//! * a run of headings migrates to the next page and leaves its notes' entries
//!   behind on the previous one (#386);
//! * a line carrying several notes moves to the next page while the first
//!   note's entry stays behind (#387).
//!
//! Both print the right text on the wrong page, with nothing said. This module
//! reads the laid-out pages and the writer's source and says so, naming both
//! pages, in Hebrew and English.
//!
//! # How it reads the pages
//!
//! Every glyph carries the span of the writer's text it came from, so a note's
//! own prose (`noteindex` gives its byte range) is found on the page its entry
//! printed on. The marker a note prints inline is generated text with no writer
//! span, so the walk that pairs it with the prose beside it (`notemarks`)
//! records which page it printed on; its paired prose lies outside every note
//! body, while an entry marker's paired prose is the note's own text.
//!
//! A note whose inline marker cannot be paired falls back to the prose printed
//! next to its call in the source: the nearest span before or after the call,
//! preferring the side in the same paragraph.

use std::collections::BTreeMap;

use typst::layout::{Frame, FrameItem};
use typst::syntax::{LinkedNode, Source};

use crate::diagnostics::Diagnostic;
use crate::noteindex::{self, NoteRow, Rules};
use crate::notemarks;

/// Whether the document holds any note call at all.
///
/// Said before any tree walk or page walk: most compiles have no notes, and
/// they should pay almost nothing for a check about notes.
pub(crate) fn may_have_notes(shape: &crate::parse::ApparatusShape) -> bool {
    let rules = Rules::app();
    shape
        .calls
        .iter()
        .any(|c| rules.body.contains(&c.name) || rules.refs.contains_key(&c.name))
}

/// One note's own prose range, with its row in the note index.
struct BodySpan {
    from: usize,
    to: usize,
    row: usize,
}

/// A printed source span and the pages it appeared on (first and last).
#[derive(Clone, Copy)]
struct Placed {
    min: usize,
    max: usize,
}

/// Warnings for every note whose entry printed before its marker's page.
pub(crate) fn misplaced_notes(
    doc: &crate::PagedDocument,
    main: &Source,
    body: &str,
    root: &LinkedNode,
) -> Vec<Diagnostic> {
    let rules = Rules::app();
    let rows = noteindex::notes_in_tree(root, body, &rules);
    let bodies: Vec<BodySpan> = rows
        .iter()
        .enumerate()
        .filter(|(_, r)| r.has_body && r.body_from < r.body_to)
        .map(|(i, r)| BodySpan {
            from: r.body_from,
            to: r.body_to,
            row: i,
        })
        .collect();
    if bodies.is_empty() {
        return Vec::new();
    }

    // The entry page: the first page a note's own prose printed on. The
    // anchor map: every writer span outside every note body, with its page.
    let mut entry: Vec<Option<usize>> = vec![None; rows.len()];
    let mut placed: BTreeMap<(usize, usize), Placed> = BTreeMap::new();
    let offset = crate::diagnostics::body_offset_of(main.text(), body);
    let offsets = crate::diagnostics::Offsets::of(main);
    let walk = SpanWalk {
        main,
        offset,
        offsets: &offsets,
        bodies: &bodies,
    };
    for (i, page) in doc.pages().iter().enumerate() {
        let number = i + 1;
        walk.walk(&page.frame, number, &mut entry, &mut placed);
    }

    // The inline marker page, from the walk that pairs generated markers with
    // the prose beside them.
    let markers = notemarks::note_markers_by_page(doc, main, body);
    let mut by_call: Vec<(usize, usize)> =
        rows.iter().enumerate().map(|(i, r)| (r.from, i)).collect();
    by_call.sort_unstable();
    let mut inline_page: Vec<Option<usize>> = vec![None; rows.len()];
    for (page, m) in &markers {
        // An entry marker's paired prose is the note's own body: that is the
        // marker printed at the foot, not the one in the sentence.
        if body_at(&bodies, m.at).is_some() {
            continue;
        }
        // The marker belongs to the last note call that started before its
        // paired prose, provided that call finished before the prose too.
        // Bisected: walking the calls backwards from the end was one visit per
        // note in the sefer per marker — the square of the note count on every
        // compile.
        let candidate = last_call_before(&by_call, m.at).filter(|&idx| rows[idx].to <= m.at);
        if let Some(idx) = candidate {
            inline_page[idx].get_or_insert(*page);
        }
    }

    let (by_start, by_end) = sorted_placed(&placed);
    let ids: Vec<usize> = rows
        .iter()
        .enumerate()
        .filter(|(_, r)| {
            r.depth == 0 && r.has_body && r.deferred.is_none() && r.body_from < r.body_to
        })
        .map(|(i, _)| i)
        .collect();
    let mut out = Vec::new();
    for idx in ids {
        let row = &rows[idx];
        let Some(entry_page) = entry[idx] else {
            continue;
        };
        let anchor_page =
            inline_page[idx].or_else(|| nearest_prose_page(body, row, &by_start, &by_end));
        let Some(anchor_page) = anchor_page else {
            continue;
        };
        if entry_page >= anchor_page {
            continue;
        }
        let (line, column) = line_column(body, row.from);
        out.push(Diagnostic {
            severity: "warning".into(),
            message: format!(
                "הערה שמסומנת בעמוד {anchor_page} הודפסה בעמוד {entry_page} — לפני העמוד של הסימן שלה. \
                 הטקסט נדפס בעמוד הלא נכון (תקלה ב-Typst) · \
                 a note marked on page {anchor_page} is printed on page {entry_page} — before the page \
                 of its marker. The text is on the wrong page (a Typst layout bug)"
            ),
            raw: format!("note anchor p{anchor_page}, entry p{entry_page}"),
            line: Some(line),
            column: Some(column),
            about: None,
            did_you_mean: None,
            file: None,
        });
    }
    out
}

#[cfg(test)]
std::thread_local! {
    static PAIR_STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn count_pair_step() {
    PAIR_STEPS.with(|c| c.set(c.get() + 1));
}

/// The row of the last note call that starts before `at`, by bisection.
fn last_call_before(by_call: &[(usize, usize)], at: usize) -> Option<usize> {
    let mut lo = 0usize;
    let mut hi = by_call.len();
    while lo < hi {
        #[cfg(test)]
        count_pair_step();
        let mid = usize::midpoint(lo, hi);
        if by_call[mid].0 < at {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo.checked_sub(1).map(|i| by_call[i].1)
}

/// The innermost note body holding this byte, if any.
fn body_at(bodies: &[BodySpan], byte: usize) -> Option<usize> {
    let mut best: Option<(usize, usize)> = None;
    for (i, b) in bodies.iter().enumerate() {
        if b.from <= byte && byte < b.to {
            let len = b.to - b.from;
            if best.is_none_or(|(l, _)| len < l) {
                best = Some((len, i));
            }
        }
    }
    best.map(|(_, i)| i)
}

/// The fixed context one page walk reads: where the writer's source is, the
/// body offset, the Typst-offset map, and the note bodies.
struct SpanWalk<'a> {
    main: &'a Source,
    offset: usize,
    offsets: &'a crate::diagnostics::Offsets,
    bodies: &'a [BodySpan],
}

impl SpanWalk<'_> {
    /// Every glyph's source span on one page: note-body spans fill `entry`, the
    /// rest fill `placed`.
    fn walk(
        &self,
        frame: &Frame,
        page: usize,
        entry: &mut [Option<usize>],
        placed: &mut BTreeMap<(usize, usize), Placed>,
    ) {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(g) => self.walk(&g.frame, page, entry, placed),
                FrameItem::Text(t) => {
                    let mut last: Option<typst::syntax::Span> = None;
                    for glyph in &t.glyphs {
                        if last == Some(glyph.span.0) {
                            continue;
                        }
                        last = Some(glyph.span.0);
                        let Some((start, end)) = crate::diagnostics::body_range_of(
                            glyph.span.0,
                            self.main,
                            self.offset,
                            self.offsets,
                        ) else {
                            continue;
                        };
                        if start >= end {
                            continue;
                        }
                        if let Some(bi) = body_at(self.bodies, start) {
                            let row = self.bodies[bi].row;
                            entry[row] = Some(entry[row].map_or(page, |p| p.min(page)));
                            continue;
                        }
                        // A span partly inside a body is not prose outside it; skip
                        // rather than let a note's own text become an anchor.
                        if self.bodies.iter().any(|b| start < b.to && end > b.from) {
                            continue;
                        }
                        let slot = placed.entry((start, end)).or_insert(Placed {
                            min: page,
                            max: page,
                        });
                        slot.min = slot.min.min(page);
                        slot.max = slot.max.max(page);
                    }
                }
                _ => {}
            }
        }
    }
}

/// A placed source span as (start, end, first page, last page).
type SpanRow = (usize, usize, usize, usize);

/// The same spans sorted by where they start and by where they end, for the
/// neighbour lookup on either side of a call.
fn sorted_placed(placed: &BTreeMap<(usize, usize), Placed>) -> (Vec<SpanRow>, Vec<SpanRow>) {
    let mut by_start: Vec<SpanRow> = placed
        .iter()
        .map(|(&(start, end), p)| (start, end, p.min, p.max))
        .collect();
    by_start.sort_unstable();
    let mut by_end = by_start.clone();
    by_end.sort_unstable_by_key(|&(start, end, _, _)| (end, start));
    (by_start, by_end)
}

/// The page of the prose nearest the note's call, when the inline marker was
/// not paired. Prefers the paragraph the call is written in.
fn nearest_prose_page(
    body: &str,
    row: &NoteRow,
    by_start: &[SpanRow],
    by_end: &[SpanRow],
) -> Option<usize> {
    let next = by_start.iter().find(|&&(start, _, _, _)| start >= row.to);
    let prev = by_end.iter().rev().find(|&&(_, end, _, _)| end <= row.from);
    match (prev, next) {
        (Some(p), Some(n)) => {
            let prev_page = p.3;
            let next_page = n.2;
            if prev_page == next_page {
                return Some(prev_page);
            }
            let before_from = crate::diagnostics::floor_boundary(body, p.1);
            let before_to = crate::diagnostics::floor_boundary(body, row.from);
            let after_from = crate::diagnostics::floor_boundary(body, row.to);
            let after_to = crate::diagnostics::floor_boundary(body, n.0);
            let before = if before_from <= before_to {
                &body[before_from..before_to]
            } else {
                ""
            };
            let after = if after_from <= after_to {
                &body[after_from..after_to]
            } else {
                ""
            };
            if blank_line(before) {
                return Some(next_page);
            }
            if blank_line(after) {
                return Some(prev_page);
            }
            if n.0.saturating_sub(row.to) <= row.from.saturating_sub(p.1) {
                Some(next_page)
            } else {
                Some(prev_page)
            }
        }
        (Some(p), None) => Some(p.3),
        (None, Some(n)) => Some(n.2),
        (None, None) => None,
    }
}

fn blank_line(s: &str) -> bool {
    let mut newlines = 0usize;
    for c in s.chars() {
        if c == '\n' {
            newlines += 1;
            if newlines >= 2 {
                return true;
            }
        } else if !c.is_whitespace() {
            newlines = 0;
        }
    }
    false
}

/// 1-based line and character column of a byte in the body.
fn line_column(body: &str, at: usize) -> (usize, usize) {
    let at = crate::diagnostics::floor_boundary(body, at);
    let upto = &body[..at];
    let line = upto.matches('\n').count() + 1;
    let start = upto.rfind('\n').map_or(0, |i| i + 1);
    let column = upto[start..].chars().count() + 1;
    (line, column)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn pairing_a_marker_with_its_call_costs_a_bisection() {
        // 8,192 calls; the old reverse walk read nearly all of them for a
        // marker near the end of the sefer, 8,192 steps for each such marker.
        let by_call: Vec<(usize, usize)> = (0..8_192).map(|i| (i * 100, i)).collect();
        PAIR_STEPS.with(|c| c.set(0));
        for at in [0usize, 1, 99, 100, 5_050, 819_250] {
            let got = last_call_before(&by_call, at);
            let want = by_call
                .iter()
                .rev()
                .find(|&&(from, _)| from < at)
                .map(|&(_, i)| i);
            assert_eq!(got, want, "at {at}");
        }
        let steps = PAIR_STEPS.with(Cell::get);
        assert!(
            steps <= 6 * 2 * 13,
            "{steps} steps for six lookups in 8,192 calls"
        );
    }
}
