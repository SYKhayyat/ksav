//! A built PDF's pages as the SVG the preview draws (#273).
//!
//! `/build` prints the document with its own engine and answers with the PDF.
//! A `printed` box shows those pages beside the Typst preview, so the PDF is
//! vectorised here — with `hayro-svg`, already in the tree through `typst-svg`
//! — and answered as `pages_svg`, the same contract `/compile` answers with.
//! That keeps one page renderer in the application: the preview's drawing,
//! scrolling and zoom read these strings exactly as they read Typst's.
//!
//! `hayro-svg` writes each glyph as a `<use>` pointing into a `<path>` table in
//! `<defs>`. The Typst exporter did the same until `pagesvg::flatten_glyphs`
//! showed what it cost the browser: one page measured 496 ms with `<use>`
//! against 21 ms with the path in place. So the outlines are flattened here,
//! for the same reason and by the same kind of pass — the engine owns the SVG
//! and the client should not rewrite every page it draws.

use hayro_svg::hayro_interpret::InterpreterSettings;
use hayro_svg::hayro_syntax::Pdf;
use hayro_svg::{convert, RenderCache, SvgRenderSettings};

use crate::pagesvg::{attr, attrs_of};

/// Every page of `pdf`, in page order, as an SVG string.
///
/// A PDF that cannot be read is an error rather than an empty page set: `/build`
/// answers with `pages_svg: []` and the reason, and the box says no page came
/// back instead of showing a blank sheet as if the document were empty.
pub fn pages_svg(pdf: &[u8]) -> Result<Vec<String>, String> {
    let pdf = Pdf::new(pdf.to_vec()).map_err(|e| format!("{e:?}"))?;
    let cache = RenderCache::new();
    let interpreter = InterpreterSettings::default();
    let render = SvgRenderSettings::default();
    Ok(pdf
        .pages()
        .iter()
        .map(|page| flatten_uses(&convert(page, &cache, &interpreter, &render)))
        .collect())
}

/// Replace `<use>` references to glyph outlines with the outline itself.
///
/// Only a reference to a plain `<path id d>` is replaced; a Type3 glyph is a
/// group, and its `<use>` is left alone — the client's allow-list admits a
/// fragment `use`, and the common case (outlines, which is all a text page
/// emits) is flat. A declaration is dropped so the result starts at `<svg>`.
fn flatten_uses(svg: &str) -> String {
    let svg = match svg.find("<svg") {
        Some(at) if at > 0 => &svg[at..],
        _ => svg,
    };
    let mut outlines: Vec<(String, String)> = Vec::new();
    let mut from = 0;
    while let Some(rel) = svg[from..].find("<defs") {
        let start = from + rel;
        let Some(end_rel) = svg[start..].find("</defs>") else {
            break;
        };
        let end = start + end_rel;
        let body = &svg[start..end];
        let mut at = 0;
        while let Some(p) = body[at..].find("<path") {
            let p_start = at + p;
            let Some(gt_rel) = body[p_start..].find('>') else {
                break;
            };
            let p_end = p_start + gt_rel;
            let tag = &body[p_start..=p_end];
            if let (Some(id), Some(d)) = (attr(tag, "id"), attr(tag, "d")) {
                outlines.push((id.to_string(), d.to_string()));
            }
            at = p_end + 1;
        }
        from = end + "</defs>".len();
    }
    if outlines.is_empty() {
        return svg.to_string();
    }

    let mut out = String::with_capacity(svg.len());
    let mut pos = 0usize;
    let mut leftover = 0usize;
    while let Some(rel) = svg[pos..].find("<use") {
        let start = pos + rel;
        let after = &svg[start + 4..];
        if !after.starts_with(|c: char| c.is_whitespace() || c == '/' || c == '>') {
            out.push_str(&svg[pos..start + 4]);
            pos = start + 4;
            continue;
        }
        let Some(gt_rel) = svg[start..].find('>') else {
            break;
        };
        let tag_end = start + gt_rel;
        let tag = &svg[start..=tag_end];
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
            let rest = svg[consumed..].trim_start();
            if rest.starts_with("</use>") {
                consumed = svg.len() - rest.len() + "</use>".len();
            }
        }
        let Some((_, d)) = href.and_then(|id| outlines.iter().find(|(key, _)| key == id)) else {
            leftover += 1;
            out.push_str(&svg[pos..consumed]);
            pos = consumed;
            continue;
        };
        out.push_str(&svg[pos..start]);
        out.push_str("<path d=\"");
        out.push_str(d);
        out.push('"');
        for (a, b, name, _) in attrs {
            if matches!(name.as_str(), "xlink:href" | "href") {
                continue;
            }
            out.push_str(&tail[a..b]);
        }
        out.push_str("/>");
        pos = consumed;
    }
    out.push_str(&svg[pos..]);

    // The outline table is unused once every use points at a path; leaving it
    // would double every page's bytes with paths nothing draws.
    if leftover == 0 {
        if let Some(start) = out.find("<defs id=\"outline-glyph\">") {
            if let Some(rel) = out[start..].find("</defs>") {
                let end = start + rel + "</defs>".len();
                let mut trimmed = String::with_capacity(out.len());
                trimmed.push_str(&out[..start]);
                trimmed.push_str(&out[end..]);
                return trimmed;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::flatten_uses;

    #[test]
    fn a_use_of_a_glyph_outline_becomes_the_path() {
        let svg = concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">"##,
            r##"<g><use xlink:href="#g0" transform="translate(1 2)" fill="#000000"/></g>"##,
            r##"<defs id="outline-glyph"><path id="g0" d="M0 0 L1 1 Z"/></defs>"##,
            r##"</svg>"##
        );
        let flat = flatten_uses(svg);
        assert!(!flat.contains("<use"), "{flat}");
        assert!(!flat.contains("outline-glyph"), "{flat}");
        assert!(
            flat.contains(r##"<path d="M0 0 L1 1 Z" transform="translate(1 2)" fill="#000000"/>"##),
            "{flat}"
        );
    }

    #[test]
    fn a_type3_group_reference_is_left_for_the_client() {
        let svg = concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">"##,
            r##"<use xlink:href="#e0"/>"##,
            r##"<defs id="type3-glyph"><g id="e0"><path d="M0 0"/></g></defs>"##,
            r##"</svg>"##
        );
        assert_eq!(flatten_uses(svg), svg);
    }
}
