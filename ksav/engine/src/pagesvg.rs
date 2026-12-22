//! Turning laid-out pages into SVG, on every core rather than one.
//!
//! # The finding (#218)
//!
//! A 634 KB sefer — 258 pages — took **3.4 s** per compile on the server, and the
//! editor's promise is that the page follows the typing. The audit that filed
//! `#218` blamed the layout, reading 3.4× the bytes for 5.3× the time as a
//! superlinear pagination curve.
//!
//! The curve is not in the layout. Measured on this tree, per page:
//!
//! | pages | layout | preview (all SVGs) | export (+PDF) |
//! |---|---|---|---|
//! | 60 | 8 ms | 131 ms | 154 ms |
//! | 160 | 24 ms | 332 ms | 403 ms |
//! | 260 | 35 ms | 543 ms | 656 ms |
//!
//! Layout is flat and cheap: ~0.13 ms a page, ratio 1.03 across a 4.3× document.
//! **Serialising the pages is 15× the layout**, and `lib.rs` had already recorded
//! the same shape on a 28-page document — layout 42 ms, all 28 SVGs 310 ms. So a
//! keystroke costs what it costs because one thread writes one page at a time.
//!
//! # Why this is safe to parallelise, and how it is proven
//!
//! Serialising a page is a **pure function of the page and the options**: the
//! frame and its fill and bleed in, a string out. No shared state, no I/O, no
//! order dependence — the pages are laid out before this module is called and
//! nothing here touches Typst. So the work divides by page, and the answers are
//! put back in the order they came out, which is the order the client asks for.
//!
//! *Proven*, not asserted: `tests/pagesvg.rs` compiles a document of several
//! pages, serialises it on one thread and on four, and requires the two vectors
//! to be **byte-identical**, element for element — including the empty strings
//! standing in for pages the caller already holds. A parallel writer that
//! reordered a page or produced different bytes fails there rather than in a
//! writer's PDF.
//!
//! # Two threads is not always better than one
//!
//! A short document has one or two pages, and the thread bookkeeping costs more
//! than the page. `MIN_PAGES_PER_THREAD` keeps a one-page preview on the calling
//! thread, which is the common case in an editor and must not pay for machinery
//! it cannot use. The box's own core count caps the rest, and the browser build
//! has no threads at all: it serialises in place, which is the same answer.
//!
//! The fingerprint is computed first, for every page, before any page is
//! serialised — the same decision `lib.rs` records at length: a fingerprint taken
//! from the SVG forces the work it was meant to avoid.

use std::collections::{HashMap, HashSet};

use typst_layout::Page;
use typst_svg::SvgOptions;

/// Pages below this count are serialised on the calling thread.
///
/// The cost of a scoped thread is tens of microseconds; a page is a few
/// milliseconds. Two pages a thread is the point where a thread has paid for
/// itself twice over, and a one-page preview — every keystroke in a short sefer —
/// never reaches here.
const MIN_PAGES_PER_THREAD: usize = 2;

/// How many threads to use for `pages` pages.
///
/// Capped by the box's core count and by the pages there are to write. The knob
/// exists for two reasons this file cannot answer for itself: a caller that knows
/// the machine is busy (the server has `KSAV_POOL_THREADS` compiles in flight
/// already, each of which now wants every core), and a test that needs the
/// sequential answer on a box with many cores.
pub fn threads_for(pages: usize) -> usize {
    let wanted = typst_threads();
    let per = pages / MIN_PAGES_PER_THREAD;
    wanted.min(per).max(1)
}

/// `KSAV_SVG_THREADS` if set, else the box's core count, else 4.
fn typst_threads() -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if let Some(n) = crate::knobs::number("KSAV_SVG_THREADS") {
            return (n as usize).clamp(1, 16);
        }
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 16)
    }
    // No threads in the browser build. Same answers, written in place.
    #[cfg(target_arch = "wasm32")]
    {
        1
    }
}

/// What the SVG of each page is, and the fingerprint that identifies the page.
///
/// `have` is the set of fingerprints the caller is still holding: those pages
/// come back as the empty string beside their fingerprint, never serialised. The
/// two vectors are the length of `pages` and in its order.
pub fn serialise(
    pages: &[Page],
    have: &HashSet<String>,
    opts: &SvgOptions,
    threads: usize,
) -> (Vec<String>, Vec<String>) {
    // Fingerprint first, and for every page: it is what decides whether the page
    // is serialised at all, so it cannot be taken from the serialisation.
    let hashes: Vec<String> = pages.iter().map(fingerprint).collect();

    let mut svgs: Vec<String> = vec![String::new(); pages.len()];
    let todo: Vec<usize> = (0..pages.len())
        .filter(|&i| !have.contains(&hashes[i]))
        .collect();

    if threads <= 1 || todo.len() < threads * MIN_PAGES_PER_THREAD {
        for &i in &todo {
            svgs[i] = flatten_glyphs(&typst_svg::svg(&pages[i], opts));
        }
        return (hashes, svgs);
    }

    // One chunk a thread, in page order, so nothing has to be sorted afterwards.
    let chunk = todo.len().div_ceil(threads);
    #[cfg(not(target_arch = "wasm32"))]
    {
        let done: Vec<(usize, String)> = std::thread::scope(|scope| {
            let handles: Vec<_> = todo
                .chunks(chunk)
                .map(|ids| {
                    scope.spawn(move || {
                        ids.iter()
                            .map(|&i| (i, flatten_glyphs(&typst_svg::svg(&pages[i], opts))))
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            let mut all = Vec::with_capacity(todo.len());
            for h in handles {
                // A panicking serialiser is a bug in Typst or in a font, and the
                // honest answer is to fail the compile rather than to hand back a
                // document with a missing page. `resume_unwind` keeps the panic
                // and its message, which a swallowed one would lose.
                match h.join() {
                    Ok(part) => all.extend(part),
                    Err(payload) => std::panic::resume_unwind(payload),
                }
            }
            all
        });
        for (i, svg) in done {
            svgs[i] = svg;
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = chunk;
        for &i in &todo {
            svgs[i] = flatten_glyphs(&typst_svg::svg(&pages[i], opts));
        }
    }

    (hashes, svgs)
}

/// A glyph symbol's attributes, as the SVG the exporter wrote.
pub(crate) fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let needle = format!(" {name}=\"");
    let at = tag.find(&needle)? + needle.len();
    let rest = &tag[at..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

/// Every attribute in a tag's tail, as `(start, end, name, value)` spans over
/// `tail`. Starts and ends include the whitespace before each attribute so a
/// surviving attribute can be copied byte for byte.
pub(crate) fn attrs_of(tail: &str) -> Vec<(usize, usize, String, String)> {
    let bytes = tail.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let ws = i;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'/' {
            break;
        }
        let name_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let name = tail[name_start..i].to_string();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if bytes.get(i) != Some(&b'=') {
            out.push((ws, i, name, String::new()));
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let quote = bytes.get(i).copied().unwrap_or(b'"');
        i += 1;
        let value_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        let value = tail[value_start..i].to_string();
        if i < bytes.len() {
            i += 1;
        }
        out.push((ws, i, name, value));
    }
    out
}

/// Flatten the exporter's glyph table into direct paths.
///
/// Typst writes a page as a `<symbol>` table plus one `<use>` per glyph. In a
/// browser each `<use>` instantiates a shadow node, and one measured page of
/// this document took 496 ms that way against 21 ms with the path in place —
/// the whole of the preview's stutter at page boundaries. The engine owns the
/// SVG, so the flat form is produced here once instead of every client
/// rewriting every page it draws.
///
/// A symbol that is anything but one plain `<path d="…"/>` keeps its `<use>`,
/// and a conformance table with one such glyph keeps its whole `<defs>`, so a
/// letterform is never dropped.
fn flatten_glyphs(svg: &str) -> String {
    if !svg.contains("<symbol") {
        return svg.to_string();
    }
    let mut paths: HashMap<String, String> = HashMap::new();
    let mut simple: Vec<(usize, usize)> = Vec::new();
    let mut at = 0;
    while let Some(rel) = svg[at..].find("<symbol") {
        let start = at + rel;
        let Some(open_rel) = svg[start..].find('>') else {
            break;
        };
        let open_end = start + open_rel;
        let open = &svg[start..=open_end];
        let Some(close_rel) = svg[open_end + 1..].find("</symbol>") else {
            break;
        };
        let close_start = open_end + 1 + close_rel;
        let close_end = close_start + "</symbol>".len();
        let body = svg[open_end + 1..close_start].trim();
        let mut ok = false;
        if let Some(after) = body.strip_prefix("<path") {
            if after.starts_with(|c: char| c.is_whitespace()) {
                if let Some(tag_rel) = body.find('>') {
                    let tag = &body[..=tag_rel];
                    let tail = &tag["<path".len()..tag.len() - 1];
                    let self_closing = tail.trim_end().ends_with('/');
                    let tail = tail.trim_end();
                    let tail = if self_closing {
                        tail.strip_suffix('/').unwrap_or(tail)
                    } else {
                        tail
                    };
                    let rest = body[tag_rel + 1..].trim();
                    let closed = self_closing || rest == "</path>";
                    if let (Some(d), true) = (attr(tag, "d"), closed) {
                        let attrs = attrs_of(tail);
                        ok = attrs.len() == 1 && attrs[0].2 == "d";
                        if ok {
                            if let Some(id) = attr(open, "id") {
                                paths.insert(id.to_string(), d.to_string());
                            } else {
                                ok = false;
                            }
                        }
                    }
                }
            }
        }
        if ok {
            simple.push((start, close_end));
        }
        at = close_end;
    }
    if simple.is_empty() {
        return svg.to_string();
    }

    // Drop the simple symbols before rewriting uses, so a later pass sees only
    // the page content and the uncommon symbols that stay.
    let mut stripped = String::with_capacity(svg.len());
    let mut from = 0;
    for (start, end) in &simple {
        stripped.push_str(&svg[from..*start]);
        from = *end;
    }
    stripped.push_str(&svg[from..]);

    let mut out = String::with_capacity(stripped.len());
    let mut missed = 0usize;
    let mut pos = 0usize;
    while let Some(rel) = stripped[pos..].find("<use") {
        let start = pos + rel;
        let after = &stripped[start + 4..];
        if !after.starts_with(|c: char| c.is_whitespace()) {
            out.push_str(&stripped[pos..start + 4]);
            pos = start + 4;
            continue;
        }
        let Some(end_rel) = stripped[start..].find('>') else {
            break;
        };
        let tag_end = start + end_rel;
        let tag = &stripped[start..=tag_end];
        let mut tail = &tag[4..tag.len() - 1];
        let self_closing = tail.trim_end().ends_with('/');
        if self_closing {
            tail = tail.trim_end();
            tail = tail.strip_suffix('/').unwrap_or(tail);
        }
        let attrs = attrs_of(tail);
        let href = attrs
            .iter()
            .find(|(_, _, name, _)| name == "xlink:href" || name == "href")
            .and_then(|(_, _, _, value)| value.strip_prefix('#'));
        let mut consumed = tag_end + 1;
        if !self_closing {
            let rest = stripped[consumed..].trim_start();
            if rest.starts_with("</use>") {
                consumed = stripped.len() - rest.len() + "</use>".len();
            }
        }
        let Some(d) = href.and_then(|id| paths.get(id)) else {
            missed += 1;
            out.push_str(&stripped[pos..consumed]);
            pos = consumed;
            continue;
        };
        let x = attrs
            .iter()
            .find(|(_, _, name, _)| name == "x")
            .map_or("0", |(_, _, _, v)| v.as_str());
        let y = attrs
            .iter()
            .find(|(_, _, name, _)| name == "y")
            .map_or("0", |(_, _, _, v)| v.as_str());
        out.push_str(&stripped[pos..start]);
        out.push_str("<path d=\"");
        out.push_str(d);
        out.push('"');
        if x != "0" || y != "0" {
            out.push_str(&format!(" transform=\"translate({x} {y})\""));
        }
        for (a, b, name, _) in attrs {
            if matches!(name.as_str(), "xlink:href" | "href" | "x" | "y") {
                continue;
            }
            out.push_str(&tail[a..b]);
        }
        out.push_str("/>");
        pos = consumed;
    }
    out.push_str(&stripped[pos..]);

    if missed == 0 {
        // A `<defs>` that held only glyph symbols is empty now; keep any that
        // still holds a clip path or another definition still in use.
        let mut cleaned = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(open) = rest.find("<defs>") {
            let Some(close_rel) = rest[open..].find("</defs>") else {
                break;
            };
            let close = open + close_rel + "</defs>".len();
            let inner = &rest[open + "<defs>".len()..open + close_rel];
            cleaned.push_str(&rest[..open]);
            if !inner.trim().is_empty() {
                cleaned.push_str(&rest[open..close]);
            }
            rest = &rest[close..];
        }
        cleaned.push_str(rest);
        return cleaned;
    }
    out
}

/// A page's identity for the client's cache: the frame and what is drawn behind
/// and beyond it.
///
/// Not stable across processes, and it does not need to be: the client stores
/// these in memory and hands them straight back, and every response carries a
/// fresh set. A restarted engine simply finds nothing in `have` and sends
/// everything once.
pub fn fingerprint(page: &Page) -> String {
    format!(
        "{:032x}",
        typst::utils::hash128(&(&page.frame, &page.fill, &page.bleed))
    )
}

#[cfg(test)]
mod tests {
    use super::flatten_glyphs;

    #[test]
    fn glyph_symbols_become_paths_and_their_table_is_dropped() {
        let svg = concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg">"##,
            r##"<defs><symbol id="gA" overflow="visible"><path d="M0 0 L1 1 Z"/></symbol></defs>"##,
            r##"<g transform="translate(10 20)"><use xlink:href="#gA" x="3" y="4" fill="#000"/></g>"##,
            r##"</svg>"##
        );
        let flat = flatten_glyphs(svg);
        assert!(!flat.contains("<symbol"), "{flat}");
        assert!(!flat.contains("<use"), "{flat}");
        assert!(!flat.contains("<defs"), "{flat}");
        assert!(
            flat.contains(r##"<path d="M0 0 L1 1 Z" transform="translate(3 4)" fill="#000"/>"##),
            "{flat}"
        );
    }

    #[test]
    fn a_symbol_that_is_not_one_plain_path_keeps_its_use_and_defs() {
        let svg = concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg">"##,
            r##"<defs><symbol id="gA"><path d="M0 0" fill="red"/></symbol></defs>"##,
            r##"<use xlink:href="#gA"/>"##,
            r##"</svg>"##
        );
        assert_eq!(flatten_glyphs(svg), svg);
    }
}
