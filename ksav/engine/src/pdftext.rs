//! Making a printed PDF's text layer say each pointed cluster once (#425).
//!
//! # The fault
//!
//! Typst's PDF writer (krilla) assigns the text of a glyph cluster to the
//! cluster's first glyph, and wraps the rest in `/ActualText`. When GPOS moves
//! a mark off the baseline, Typst starts a new text object for it, so the mark
//! and its base letter each become the first glyph of their own object. Both
//! then get the whole cluster in `/ToUnicode`, and an extractor that reads
//! `/ToUnicode` — poppler's `pdftotext` — reads the cluster once per glyph:
//! `אֱלֹהִים` copies as `ֱא ֹלֹלִה ים`, and bold `בְּ` as three copies.
//!
//! # The correction
//!
//! Printing is already right: `/ToUnicode` and `/ActualText` are only the
//! copy/search mappings, so this pass changes nothing that is drawn.
//!
//! Two places put a cluster's text on more than one glyph:
//!
//!   - `/ToUnicode` maps a zero-width (mark) glyph to the whole cluster beside
//!     its base glyph. A mark glyph loses every multi-character cluster
//!     mapping; a pointed cluster's text is carried by its base glyph's
//!     mapping and, per occurrence, by the `/ActualText` span around it.
//!   - A mark GPOS moves off the baseline starts a text object of its own, and
//!     Typst gives each such object its own `/ActualText` with the whole
//!     cluster. So the mark object repeats in the text layer what the base
//!     glyph's object already says. A page's `/ActualText` spans are read with
//!     the font widths; a multi-character span whose glyphs are all zero-width
//!     is emptied when the same cluster has a span with a positive-width glyph.
//!
//! # Why a post-pass
//!
//! The choice belongs to the extractor's input, and krilla does not expose its
//! CMap writer. Rewriting the compressed CMap streams and their xref is small
//! and does not touch the page content, fonts or structure tree. A PDF this
//! does not recognise is returned unchanged rather than damaged.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;

/// Rewrite the PDF's `/ToUnicode` CMaps so a split cluster maps its text once.
///
/// Returns the input bytes unchanged when there is nothing to correct, or when
/// the file is not a PDF whose cross-reference table and streams this reads.
#[must_use]
pub fn dedupe_mark_glyphs(pdf: &[u8]) -> Vec<u8> {
    rewrite(pdf).unwrap_or_else(|| pdf.to_vec())
}

/// How many glyph mappings repeat a multi-codepoint cluster in this PDF.
///
/// The before/after measure the regression test leans on: a compiled pointed
/// document had tens before this pass and none after.
#[must_use]
pub fn duplicate_cluster_glyphs(pdf: &[u8]) -> usize {
    let Some(parsed) = Parsed::read(pdf) else {
        return 0;
    };
    let mut total = 0;
    for (_, cmap) in parsed.cmaps() {
        let entries = parse_entries(&cmap);
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for (_, value) in &entries {
            if cluster_chars(value) > 1 {
                *counts.entry(value.as_str()).or_default() += 1;
            }
        }
        total += counts
            .values()
            .filter(|&&n| n > 1)
            .map(|&n| n - 1)
            .sum::<usize>();
    }
    total
}

/// How many mark-only `/ActualText` spans repeat a pointed cluster that a
/// positive-width glyph's span already carries, across the PDF's pages.
///
/// The companion of [`duplicate_cluster_glyphs`]: the CMap measure says zero
/// while a split cluster can still be read once per text object, because
/// Typst's `/ActualText` spans carry the whole cluster too. Zero after the pass
/// is what `tests/pdf_document.rs` asserts over the bold template.
#[must_use]
pub fn duplicate_actual_text_spans(pdf: &[u8]) -> usize {
    let Some(parsed) = Parsed::read(pdf) else {
        return 0;
    };
    let mut total = 0;
    for obj in &parsed.objects {
        if stream_of(&obj.body).is_some() || !is_page(&obj.body) {
            continue;
        }
        let Some((content_num, fonts)) = parsed.page_content(obj) else {
            continue;
        };
        let Some(cobj) = parsed.object(content_num) else {
            continue;
        };
        let Some(content) = stream_bytes(&cobj.body) else {
            continue;
        };
        total += blank_ranges(&content, &fonts).len();
    }
    total
}

/// One top-level PDF object, as its body bytes between `N G obj` and `endobj`.
struct Object {
    num: u32,
    gen: u16,
    body: Vec<u8>,
}

struct Parsed<'a> {
    /// Bytes before the first object (the header line and binary marker).
    header: &'a [u8],
    objects: Vec<Object>,
    trailer: Vec<u8>,
}

impl<'a> Parsed<'a> {
    fn read(pdf: &'a [u8]) -> Option<Self> {
        let xref_off = parse_startxref(pdf)?;
        let (entries, trailer) = parse_xref(pdf, xref_off)?;
        let mut sorted: Vec<(u32, usize, u16)> = entries
            .iter()
            .filter(|(_, (_, _, used))| *used)
            .map(|(&num, &(off, gen, _))| (num, off, gen))
            .collect();
        sorted.sort_by_key(|&(_, off, _)| off);
        if sorted.is_empty() {
            return None;
        }
        let header = &pdf[..sorted[0].1];
        let mut objects = Vec::with_capacity(sorted.len());
        for (i, &(num, off, gen)) in sorted.iter().enumerate() {
            let end = sorted.get(i + 1).map_or(xref_off, |&(_, next, _)| next);
            if off >= end || end > pdf.len() {
                return None;
            }
            let seg = &pdf[off..end];
            let body = object_body(seg, num)?;
            objects.push(Object { num, gen, body });
        }
        objects.sort_by_key(|o| o.num);
        Some(Self {
            header,
            objects,
            trailer,
        })
    }

    fn object(&self, num: u32) -> Option<&Object> {
        self.objects
            .binary_search_by_key(&num, |o| o.num)
            .ok()
            .map(|i| &self.objects[i])
    }

    /// Every CMap this file's fonts point at, with its decoded text and the
    /// widths of its descendant CID font.
    fn cmaps(&self) -> Vec<(u32, String)> {
        let mut out = Vec::new();
        for obj in &self.objects {
            if stream_of(&obj.body).is_some() {
                continue;
            }
            let Some(cmap_num) = reference(&obj.body, b"/ToUnicode") else {
                continue;
            };
            if out.iter().any(|(n, _)| *n == cmap_num) {
                continue;
            }
            let Some(cmap_obj) = self.object(cmap_num) else {
                continue;
            };
            if let Some(text) = stream_text(&cmap_obj.body) {
                out.push((cmap_num, text));
            }
        }
        out
    }

    /// The glyph advance widths of the CID font whose CMap is `cmap_num`.
    fn widths_of(&self, cmap_num: u32) -> Option<Widths> {
        for obj in &self.objects {
            if stream_of(&obj.body).is_some()
                || reference(&obj.body, b"/ToUnicode") != Some(cmap_num)
            {
                continue;
            }
            let descendant = reference_after(&obj.body, b"/DescendantFonts")?;
            let cid = self.object(descendant)?;
            return Some(Widths::parse(&cid.body));
        }
        None
    }

    /// One page's content stream, with its resource name → glyph width map.
    ///
    /// `None` for a page this pass cannot read safely: a content stream that
    /// is an array or has a filter other than flate, or a font whose widths do
    /// not parse. A page left out keeps its text layer as Typst wrote it.
    fn page_content(&self, page: &Object) -> Option<(u32, HashMap<String, FontWidths>)> {
        let content = single_ref(&page.body, b"/Contents")?;
        // An array of streams is legal PDF and not something Typst writes;
        // left alone rather than guessed at.
        if array_after(&page.body, b"/Contents") {
            return None;
        }
        let resources = self.dict_value(&page.body, b"/Resources")?;
        let font_dict = self.dict_value(resources, b"/Font")?;
        let mut fonts = HashMap::new();
        for (name, num) in font_refs(font_dict) {
            let Some(obj) = self.object(num) else {
                continue;
            };
            let two_byte = find(&obj.body, b"/Type0", 0).is_some();
            let Some(cmap_num) = reference(&obj.body, b"/ToUnicode") else {
                continue;
            };
            let Some(widths) = self.widths_of(cmap_num) else {
                continue;
            };
            if widths.has_positive() {
                let cmap = self
                    .object(cmap_num)
                    .and_then(|o| stream_text(&o.body))
                    .map(|text| {
                        parse_entries(&text)
                            .into_iter()
                            .filter_map(|(key, value)| hex_glyph(&key).map(|g| (g, value)))
                            .collect()
                    })
                    .unwrap_or_default();
                fonts.insert(
                    name,
                    FontWidths {
                        widths,
                        two_byte,
                        cmap,
                    },
                );
            }
        }
        if fonts.is_empty() {
            return None;
        }
        Some((content, fonts))
    }

    /// The body of a dictionary value: inline (`<<…>>`) or an indirect object.
    fn dict_value<'b>(&'b self, body: &'b [u8], key: &[u8]) -> Option<&'b [u8]> {
        let at = find(body, key, 0)?;
        let i = skip_ws(body, at + key.len());
        if body[i..].starts_with(b"<<") {
            let (dict, _) = balanced_dict(body, i)?;
            return Some(dict);
        }
        let num = reference_at(body, at + key.len(), false)?;
        let obj = self.object(num)?;
        Some(&obj.body)
    }
}

fn rewrite(pdf: &[u8]) -> Option<Vec<u8>> {
    let mut parsed = Parsed::read(pdf)?;
    let cmaps = parsed.cmaps();
    if cmaps.is_empty() {
        return None;
    }
    let mut changed = false;
    let mut replacements: Vec<(u32, Vec<u8>)> = Vec::new();
    for (cmap_num, text) in cmaps {
        let Some(widths) = parsed.widths_of(cmap_num) else {
            continue;
        };
        let Some(next) = rewrite_cmap(&text, &widths) else {
            continue;
        };
        let Some(obj) = parsed.object(cmap_num) else {
            continue;
        };
        let Some(body) = replace_stream(&obj.body, next.as_bytes()) else {
            continue;
        };
        replacements.push((cmap_num, body));
        changed = true;
    }
    for (num, body) in replacements {
        if let Ok(i) = parsed.objects.binary_search_by_key(&num, |o| o.num) {
            parsed.objects[i].body = body;
            changed = true;
        }
    }
    if dedupe_actual_texts(&mut parsed) {
        changed = true;
    }
    if !changed {
        return None;
    }
    Some(serialise(&parsed))
}

/// Empty the `/ActualText` of a mark-only text object when the same pointed
/// cluster is carried by a text object that draws its base glyph.
///
/// Returns whether any page was rewritten.
fn dedupe_actual_texts(parsed: &mut Parsed) -> bool {
    let page_nums: Vec<u32> = parsed
        .objects
        .iter()
        .filter(|o| stream_of(&o.body).is_none() && is_page(&o.body))
        .map(|o| o.num)
        .collect();
    let mut changed = false;
    for num in page_nums {
        let next = {
            let Some(page) = parsed.object(num) else {
                continue;
            };
            let Some((content_num, fonts)) = parsed.page_content(page) else {
                continue;
            };
            let Some(obj) = parsed.object(content_num) else {
                continue;
            };
            let Some(mut content) = stream_bytes(&obj.body) else {
                continue;
            };
            let mut touched = false;
            // One pass can expose another duplicate (two spans with the same
            // cluster beside a bare CMap glyph), so settle the page.
            for _ in 0..8 {
                let Some(next) = rewrite_content(&content, &fonts) else {
                    break;
                };
                content = next;
                touched = true;
            }
            if !touched {
                continue;
            }
            let Some(body) = replace_stream(&obj.body, &content) else {
                continue;
            };
            (content_num, body)
        };
        if let Ok(i) = parsed.objects.binary_search_by_key(&next.0, |o| o.num) {
            parsed.objects[i].body = next.1;
            changed = true;
        }
    }
    changed
}

// ---------------------------------------------------------------- PDF reading

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from > hay.len() || needle.is_empty() {
        return None;
    }
    hay[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|i| i + from)
}

fn rfind(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).rposition(|w| w == needle)
}

fn ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | 0)
}

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && ws(b[i]) {
        i += 1;
    }
    i
}

fn uint(b: &[u8], i: &mut usize) -> Option<u64> {
    *i = skip_ws(b, *i);
    let start = *i;
    while *i < b.len() && b[*i].is_ascii_digit() {
        *i += 1;
    }
    if *i == start {
        return None;
    }
    std::str::from_utf8(&b[start..*i]).ok()?.parse().ok()
}

fn parse_startxref(pdf: &[u8]) -> Option<usize> {
    let at = rfind(pdf, b"startxref")?;
    let mut i = at + b"startxref".len();
    uint(pdf, &mut i).map(|n| n as usize)
}

type XrefEntries = HashMap<u32, (usize, u16, bool)>;

fn parse_xref(pdf: &[u8], xref_off: usize) -> Option<(XrefEntries, Vec<u8>)> {
    if xref_off >= pdf.len() {
        return None;
    }
    let mut i = skip_ws(pdf, xref_off);
    if !pdf[i..].starts_with(b"xref") {
        return None;
    }
    i += 4;
    let mut entries: XrefEntries = HashMap::new();
    loop {
        i = skip_ws(pdf, i);
        if pdf[i..].starts_with(b"trailer") {
            i += b"trailer".len();
            break;
        }
        let first = uint(pdf, &mut i)? as u32;
        let count = uint(pdf, &mut i)? as u32;
        for n in 0..count {
            let off = uint(pdf, &mut i)? as usize;
            let gen = uint(pdf, &mut i)? as u16;
            i = skip_ws(pdf, i);
            if i >= pdf.len() {
                return None;
            }
            let used = pdf[i] == b'n';
            if pdf[i] != b'n' && pdf[i] != b'f' {
                return None;
            }
            i += 1;
            entries.insert(first + n, (off, gen, used));
        }
    }
    i = skip_ws(pdf, i);
    if !pdf[i..].starts_with(b"<<") {
        return None;
    }
    let (dict, _) = balanced_dict(pdf, i)?;
    Some((entries, dict.to_vec()))
}

/// The dictionary starting at `at`, and the offset just past its closing `>>`.
fn balanced_dict(pdf: &[u8], at: usize) -> Option<(&[u8], usize)> {
    let mut depth = 0usize;
    let mut i = at;
    while i + 1 < pdf.len() {
        if pdf[i] == b'<' && pdf[i + 1] == b'<' {
            depth += 1;
            i += 2;
        } else if pdf[i] == b'>' && pdf[i + 1] == b'>' {
            depth = depth.checked_sub(1)?;
            i += 2;
            if depth == 0 {
                return Some((&pdf[at..i], i));
            }
        } else {
            i += 1;
        }
    }
    None
}

fn object_body(seg: &[u8], want: u32) -> Option<Vec<u8>> {
    let mut i = 0;
    let num = uint(seg, &mut i)? as u32;
    let _gen = uint(seg, &mut i)?;
    i = skip_ws(seg, i);
    if num != want || !seg[i..].starts_with(b"obj") {
        return None;
    }
    i += 3;
    let end = rfind(seg, b"endobj")?;
    if end < i {
        return None;
    }
    let mut body = &seg[i..end];
    while body.last().is_some_and(|b| ws(*b)) {
        body = &body[..body.len() - 1];
    }
    Some(body.to_vec())
}

/// The first `N 0 R` reference after a key in a dictionary.
fn reference(body: &[u8], key: &[u8]) -> Option<u32> {
    let at = find(body, key, 0)?;
    reference_at(body, at + key.len(), false)
}

/// Like [`reference`], for a key whose value is an array holding the reference.
fn reference_after(body: &[u8], key: &[u8]) -> Option<u32> {
    let at = find(body, key, 0)?;
    reference_at(body, at + key.len(), true)
}

fn reference_at(body: &[u8], mut i: usize, array: bool) -> Option<u32> {
    i = skip_ws(body, i);
    if array && body.get(i) == Some(&b'[') {
        i = skip_ws(body, i + 1);
    }
    let num = uint(body, &mut i)? as u32;
    i = skip_ws(body, i);
    let _gen = uint(body, &mut i)?;
    i = skip_ws(body, i);
    if body.get(i) == Some(&b'R') {
        Some(num)
    } else {
        None
    }
}

struct Stream<'a> {
    dict: &'a [u8],
    data_start: usize,
    data_end: usize,
}

fn stream_of(body: &[u8]) -> Option<Stream<'_>> {
    let dict_start = skip_ws(body, 0);
    if !body[dict_start..].starts_with(b"<<") {
        return None;
    }
    let (dict, dict_end) = balanced_dict(body, dict_start)?;
    let mut i = skip_ws(body, dict_end);
    if !body[i..].starts_with(b"stream") {
        return None;
    }
    i += b"stream".len();
    if body.get(i) == Some(&b'\r') {
        i += 1;
    }
    if body.get(i) == Some(&b'\n') {
        i += 1;
    }
    let start = i;
    let len = direct_length(dict)?;
    let end = start.checked_add(len)?;
    if end > body.len() {
        return None;
    }
    let after = skip_ws(body, end);
    if !body[after..].starts_with(b"endstream") {
        return None;
    }
    Some(Stream {
        dict,
        data_start: start,
        data_end: end,
    })
}

fn direct_length(dict: &[u8]) -> Option<usize> {
    let at = find(dict, b"/Length", 0)?;
    let mut i = at + b"/Length".len();
    i = skip_ws(dict, i);
    let start = i;
    while i < dict.len() && dict[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    // An indirect length (`/Length 12 0 R`) is not a number we can trust.
    let after = skip_ws(dict, i);
    if dict.get(after).is_some_and(|b| b.is_ascii_digit()) {
        return None;
    }
    std::str::from_utf8(&dict[start..i]).ok()?.parse().ok()
}

fn stream_bytes(body: &[u8]) -> Option<Vec<u8>> {
    let stream = stream_of(body)?;
    let raw = &body[stream.data_start..stream.data_end];
    if find(stream.dict, b"/FlateDecode", 0).is_some() {
        let mut decoder = ZlibDecoder::new(raw);
        let mut out = Vec::new();
        decoder.read_to_end(&mut out).ok()?;
        Some(out)
    } else if find(stream.dict, b"/Filter", 0).is_some() {
        None
    } else {
        Some(raw.to_vec())
    }
}

fn stream_text(body: &[u8]) -> Option<String> {
    String::from_utf8(stream_bytes(body)?).ok()
}

fn replace_stream(body: &[u8], text: &[u8]) -> Option<Vec<u8>> {
    let stream = stream_of(body)?;
    let compressed = find(stream.dict, b"/FlateDecode", 0).is_some();
    if !compressed && find(stream.dict, b"/Filter", 0).is_some() {
        return None;
    }
    let data = if compressed {
        let mut enc = ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(text).ok()?;
        enc.finish().ok()?
    } else {
        text.to_vec()
    };
    let prefix = &body[..stream.data_start];
    let new_prefix = replace_length(prefix, data.len())?;
    let mut out = new_prefix;
    out.extend_from_slice(&data);
    out.extend_from_slice(&body[stream.data_end..]);
    Some(out)
}

fn replace_length(prefix: &[u8], len: usize) -> Option<Vec<u8>> {
    let at = find(prefix, b"/Length", 0)?;
    let mut i = at + b"/Length".len();
    i = skip_ws(prefix, i);
    let start = i;
    while i < prefix.len() && prefix[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    let mut out = Vec::with_capacity(prefix.len() + 8);
    out.extend_from_slice(&prefix[..start]);
    out.extend_from_slice(len.to_string().as_bytes());
    out.extend_from_slice(&prefix[i..]);
    Some(out)
}

// ------------------------------------------------------------------- glyph map

/// A CID font's advance widths: `/DW` and the `/W` array.
struct Widths {
    default: f64,
    map: BTreeMap<u32, f64>,
}

impl Widths {
    fn parse(dict: &[u8]) -> Self {
        let mut default = 0.0;
        if let Some(at) = find(dict, b"/DW", 0) {
            let mut i = at + b"/DW".len();
            if let Some(n) = number(dict, &mut i) {
                default = n;
            }
        }
        let mut map = BTreeMap::new();
        if let Some(at) = find(dict, b"/W", 0) {
            let mut i = skip_ws(dict, at + b"/W".len());
            if dict.get(i) == Some(&b'[') {
                i += 1;
                let mut items: Vec<Item> = Vec::new();
                while i < dict.len() {
                    i = skip_ws(dict, i);
                    match dict.get(i) {
                        Some(b']') | None => break,
                        Some(b'[') => {
                            i += 1;
                            let mut arr = Vec::new();
                            loop {
                                i = skip_ws(dict, i);
                                if dict.get(i) == Some(&b']') {
                                    i += 1;
                                    break;
                                }
                                match number(dict, &mut i) {
                                    Some(n) => arr.push(n),
                                    None => break,
                                }
                            }
                            items.push(Item::Array(arr));
                        }
                        _ => match number(dict, &mut i) {
                            Some(n) => items.push(Item::Num(n)),
                            None => break,
                        },
                    }
                }
                let mut k = 0;
                while k < items.len() {
                    let Item::Num(first) = items[k] else {
                        k += 1;
                        continue;
                    };
                    k += 1;
                    match items.get(k) {
                        Some(Item::Num(last)) => {
                            let first = first as u32;
                            let last = *last as u32;
                            k += 1;
                            if let Some(Item::Num(w)) = items.get(k) {
                                for g in first..=last {
                                    map.insert(g, *w);
                                }
                                k += 1;
                            }
                        }
                        Some(Item::Array(arr)) => {
                            let first = first as u32;
                            for (j, w) in arr.iter().enumerate() {
                                map.insert(first + j as u32, *w);
                            }
                            k += 1;
                        }
                        _ => break,
                    }
                }
            }
        }
        Self { default, map }
    }

    fn width(&self, glyph: u32) -> f64 {
        self.map.get(&glyph).copied().unwrap_or(self.default)
    }

    /// Whether the font has any advance width at all. A font whose widths did
    /// not parse reads as all-zero, and treating every glyph in it as a mark
    /// would throw away its whole text layer.
    fn has_positive(&self) -> bool {
        self.default > 0.0 || self.map.values().any(|w| *w > 0.0)
    }
}

enum Item {
    Num(f64),
    Array(Vec<f64>),
}

fn number(b: &[u8], i: &mut usize) -> Option<f64> {
    *i = skip_ws(b, *i);
    let start = *i;
    if matches!(b.get(*i), Some(b'-' | b'+')) {
        *i += 1;
    }
    let digits = *i;
    while *i < b.len() && (b[*i].is_ascii_digit() || b[*i] == b'.') {
        *i += 1;
    }
    if *i == digits {
        *i = start;
        return None;
    }
    std::str::from_utf8(&b[start..*i]).ok()?.parse().ok()
}

fn hex_val(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

fn hex_bytes(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    if !b.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(b.len() / 2);
    for pair in b.chunks(2) {
        out.push((hex_val(pair[0])? << 4) | hex_val(pair[1])?);
    }
    Some(out)
}

fn hex_glyph(s: &str) -> Option<u32> {
    if s.is_empty() || s.len() > 8 {
        return None;
    }
    u32::from_str_radix(s, 16).ok()
}

/// How many Unicode scalar values a CMap destination hex string spells.
fn cluster_chars(hex: &str) -> usize {
    let Some(bytes) = hex_bytes(hex) else {
        return 1;
    };
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_be_bytes([c[0], c[1]]))
        .collect();
    // `/ActualText` hex strings begin with a UTF-16 BOM (FEFF). It is not a
    // character of the text, and counting it made every one-character
    // ActualText look like a multi-character cluster.
    String::from_utf16(&units).map_or(units.len(), |s| {
        s.chars().filter(|&c| c != '\u{feff}').count()
    })
}

/// Every `<key> <value>` pair inside the `beginbfchar` blocks, in order.
fn parse_entries(cmap: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while let Some(at) = find(cmap.as_bytes(), b"beginbfchar", i) {
        let mut j = at + b"beginbfchar".len();
        while j < cmap.len() {
            while j < cmap.len() && ws(cmap.as_bytes()[j]) {
                j += 1;
            }
            if cmap[j..].starts_with("endbfchar") {
                j += "endbfchar".len();
                break;
            }
            if cmap.as_bytes()[j] != b'<' {
                break;
            }
            let close = match cmap[j..].find('>') {
                Some(k) => j + k,
                None => break,
            };
            let key = cmap[j + 1..close].trim().to_uppercase();
            j = skip_ws(cmap.as_bytes(), close + 1);
            if cmap.as_bytes().get(j) != Some(&b'<') {
                break;
            }
            let close2 = match cmap[j..].find('>') {
                Some(k) => j + k,
                None => break,
            };
            let value = cmap[j + 1..close2].trim().to_uppercase();
            j = close2 + 1;
            if !key.is_empty() && !value.is_empty() {
                out.push((key, value));
            }
        }
        i = j;
    }
    out
}

/// Replace the CMap with one where no zero-width glyph repeats a cluster its
/// base glyph already maps. `None` when nothing changed.
fn rewrite_cmap(cmap: &str, widths: &Widths) -> Option<String> {
    let entries = parse_entries(cmap);
    if entries.len() < 2 {
        return None;
    }
    // A cluster is any multi-character destination; a single character shared
    // by two glyphs can be two real glyphs and must not be touched.
    //
    // A zero-advance glyph is a mark, and a mark's whole-cluster mapping is
    // always a repeat: the cluster's text is carried by its base glyph's
    // mapping or by the `/ActualText` span around the base glyph's text object.
    // Unconditional, not only when another glyph maps the same string — in the
    // bold face a base glyph carries one vowel's cluster in `/ToUnicode` and
    // every other vowel comes through `/ActualText`, so the mark glyph's
    // mapping of `בֶּ` can be the only entry for that value and still be the
    // duplicate. Never on a font whose widths did not parse.
    let mut drop = vec![false; entries.len()];
    let mut any = false;
    if widths.has_positive() {
        for (i, (key, value)) in entries.iter().enumerate() {
            if cluster_chars(value) > 1 && hex_glyph(key).is_some_and(|g| widths.width(g) <= 0.0) {
                drop[i] = true;
                any = true;
            }
        }
        // A mark can have a positive advance too: in a large pointed document
        // Typst gives the holam its own width, and both the base glyph and the
        // mark glyph then map to the whole cluster (`לֹ`). A multi-character
        // cluster is one word, not two glyphs that happen to coincide, so keep
        // a single carrier — the widest glyph, which is the base letter. Only
        // the duplicates with a positive width are left to settle here; the
        // zero-width marks above already went.
        let mut widest: HashMap<&str, (usize, f64)> = HashMap::new();
        for (i, (key, value)) in entries.iter().enumerate() {
            if drop[i] || cluster_chars(value) <= 1 {
                continue;
            }
            let width = hex_glyph(key).map_or(0.0, |g| widths.width(g));
            match widest.get(value.as_str()) {
                Some(&(_, best)) if best >= width => {}
                _ => {
                    widest.insert(value.as_str(), (i, width));
                }
            }
        }
        for (value, (keep, _)) in widest {
            let mut kept = false;
            for (i, (_, v)) in entries.iter().enumerate() {
                if drop[i] || v.as_str() != value {
                    continue;
                }
                if i == keep {
                    kept = true;
                } else {
                    drop[i] = true;
                    any = true;
                }
            }
            // If somehow nothing was kept, do not leave the value dropped.
            if !kept {
                drop[keep] = false;
            }
        }
    }
    if !any {
        return None;
    }
    // Keep the original prefix and suffix around the CMap's mapping blocks.
    let bytes = cmap.as_bytes();
    let first = find(bytes, b"beginbfchar", 0)?;
    let first_line = bytes[..first]
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(0, |i| i + 1);
    let last_end = rfind(bytes, b"endbfchar")? + b"endbfchar".len();
    let after = bytes[last_end..]
        .iter()
        .position(|&b| b == b'\n')
        .map_or(cmap.len(), |i| last_end + i + 1);
    let kept: Vec<&(String, String)> = entries
        .iter()
        .enumerate()
        .filter(|(i, _)| !drop[*i])
        .map(|(_, e)| e)
        .collect();
    let mut blocks = String::new();
    for chunk in kept.chunks(100) {
        blocks.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for e in chunk {
            blocks.push_str(&format!("<{}> <{}>\n", e.0, e.1));
        }
        blocks.push_str("endbfchar\n");
    }
    let mut out = String::with_capacity(cmap.len() + blocks.len());
    out.push_str(&cmap[..first_line]);
    out.push_str(&blocks);
    out.push_str(&cmap[after..]);
    Some(out)
}

// -------------------------------------------------------------------- writing

fn serialise(parsed: &Parsed) -> Vec<u8> {
    let max = parsed.objects.iter().map(|o| o.num).max().unwrap_or(0);
    let mut out = Vec::new();
    out.extend_from_slice(parsed.header);
    let mut offsets: HashMap<u32, usize> = HashMap::new();
    for obj in &parsed.objects {
        offsets.insert(obj.num, out.len());
        out.extend_from_slice(format!("{} {} obj\n", obj.num, obj.gen).as_bytes());
        out.extend_from_slice(&obj.body);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref_off = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n", max + 1).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f\r\n");
    for num in 1..=max {
        match offsets.get(&num) {
            Some(&off) => {
                let gen = parsed
                    .objects
                    .iter()
                    .find(|o| o.num == num)
                    .map_or(0, |o| o.gen);
                out.extend_from_slice(format!("{off:010} {gen:05} n\r\n").as_bytes());
            }
            None => out.extend_from_slice(b"0000000000 65535 f\r\n"),
        }
    }
    out.extend_from_slice(b"trailer\n");
    out.extend_from_slice(&parsed.trailer);
    out.extend_from_slice(b"\nstartxref\n");
    out.extend_from_slice(xref_off.to_string().as_bytes());
    out.extend_from_slice(b"\n%%EOF\n");
    out
}

// ---------------------------------------------------- content streams (#425)

/// A font a page's content selects: its glyph advance widths and whether its
/// character codes are two bytes (`Type0` / `Identity-H`).
struct FontWidths {
    widths: Widths,
    two_byte: bool,
    /// Glyph code → the multi-character cluster its CMap maps it to.
    cmap: HashMap<u32, String>,
}

#[derive(Debug, Clone)]
struct Actual {
    /// The `/ActualText` hex string, uppercase, BOM included.
    text: String,
    /// The byte range of the hex digits between `<` and `>` in the content.
    digits: (usize, usize),
}

/// One marked-content span, with the glyphs shown inside it when it carries an
/// `/ActualText`.
#[derive(Debug, Clone)]
struct Span {
    actual: Option<Actual>,
    any_glyph: bool,
    /// Every glyph shown in the span so far has zero advance.
    zero_only: bool,
    /// The text object (`BT` … `ET`) this span was opened in.
    bt: usize,
    /// The sum of the widths of the glyphs shown in it, which tells a real
    /// repeated cluster (same advance) from two glyphs of one split cluster
    /// (their own different advances).
    advance: f64,
    /// The show-operation sequence number of its last glyph.
    seq: usize,
}

#[derive(Debug, Clone)]
enum Tok {
    Name(String),
    Str(Vec<u8>),
    Array(Vec<Tok>),
    Dict(Option<Actual>),
    Num,
    Op(String),
}

fn delim(b: u8) -> bool {
    matches!(
        b,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

fn is_page(body: &[u8]) -> bool {
    let mut from = 0;
    while let Some(at) = find(body, b"/Type", from) {
        let i = skip_ws(body, at + b"/Type".len());
        if body[i..].starts_with(b"/Page") && body.get(i + b"/Page".len()) != Some(&b's') {
            return true;
        }
        from = at + b"/Type".len();
    }
    false
}

fn array_after(body: &[u8], key: &[u8]) -> bool {
    find(body, key, 0).is_some_and(|at| body.get(skip_ws(body, at + key.len())) == Some(&b'['))
}

fn single_ref(body: &[u8], key: &[u8]) -> Option<u32> {
    let at = find(body, key, 0)?;
    reference_at(body, at + key.len(), false)
}

/// The `/name N 0 R` entries of a page's font resource dictionary.
fn font_refs(dict: &[u8]) -> Vec<(String, u32)> {
    let mut out = Vec::new();
    let mut i = skip_ws(dict, 0);
    if dict[i..].starts_with(b"<<") {
        i += 2;
    }
    while i < dict.len() {
        i = skip_ws(dict, i);
        if i >= dict.len() || dict[i] != b'/' {
            break;
        }
        let start = i + 1;
        let mut j = start;
        while j < dict.len() && !ws(dict[j]) && !delim(dict[j]) {
            j += 1;
        }
        let name = String::from_utf8_lossy(&dict[start..j]).into_owned();
        i = skip_ws(dict, j);
        let Some(num) = uint(dict, &mut i) else {
            break;
        };
        i = skip_ws(dict, i);
        if uint(dict, &mut i).is_none() {
            break;
        }
        i = skip_ws(dict, i);
        if dict.get(i) != Some(&b'R') {
            break;
        }
        i += 1;
        out.push((name, num as u32));
    }
    out
}

/// The `/ActualText` property of a BDC property dictionary, if it has one.
fn actual_in_dict(content: &[u8], dict_start: usize, dict_end: usize) -> Option<Actual> {
    let dict = &content[dict_start..dict_end];
    let at = find(dict, b"/ActualText", 0)?;
    let mut i = skip_ws(dict, at + b"/ActualText".len());
    if dict.get(i) != Some(&b'<') {
        return None;
    }
    i += 1;
    let open = i;
    while i < dict.len() && dict[i] != b'>' {
        i += 1;
    }
    if i >= dict.len() {
        return None;
    }
    let text = String::from_utf8_lossy(&dict[open..i])
        .trim()
        .to_uppercase();
    Some(Actual {
        text,
        digits: (dict_start + open, dict_start + i),
    })
}

struct Tokenizer<'a> {
    b: &'a [u8],
    i: usize,
}

impl Tokenizer<'_> {
    fn skip(&mut self) {
        loop {
            while self.i < self.b.len() && ws(self.b[self.i]) {
                self.i += 1;
            }
            if self.i < self.b.len() && self.b[self.i] == b'%' {
                while self.i < self.b.len() && self.b[self.i] != b'\n' && self.b[self.i] != b'\r' {
                    self.i += 1;
                }
            } else {
                break;
            }
        }
    }

    fn token(&mut self) -> Option<Tok> {
        self.skip();
        let c = *self.b.get(self.i)?;
        match c {
            b'/' => {
                self.i += 1;
                let start = self.i;
                while self.i < self.b.len() && !ws(self.b[self.i]) && !delim(self.b[self.i]) {
                    self.i += 1;
                }
                Some(Tok::Name(
                    String::from_utf8_lossy(&self.b[start..self.i]).into_owned(),
                ))
            }
            b'(' => Some(Tok::Str(self.literal())),
            b'<' => {
                if self.b.get(self.i + 1) == Some(&b'<') {
                    let start = self.i;
                    let (_, end) = balanced_dict(self.b, start)?;
                    self.i = end;
                    Some(Tok::Dict(actual_in_dict(self.b, start, end)))
                } else {
                    let start = self.i + 1;
                    let close = self.b[start..].iter().position(|&b| b == b'>')? + start;
                    let mut hex: String = self.b[start..close]
                        .iter()
                        .filter(|b| !ws(**b))
                        .map(|&b| b as char)
                        .collect();
                    if hex.len() % 2 == 1 {
                        hex.push('0');
                    }
                    self.i = close + 1;
                    Some(Tok::Str(hex_bytes(&hex)?))
                }
            }
            b'[' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    self.skip();
                    match self.b.get(self.i) {
                        None => break,
                        Some(b']') => {
                            self.i += 1;
                            break;
                        }
                        _ => {}
                    }
                    let before = self.i;
                    match self.token() {
                        Some(t) => items.push(t),
                        None => {
                            if self.i == before {
                                self.i += 1;
                            }
                        }
                    }
                }
                Some(Tok::Array(items))
            }
            b'\'' | b'"' => {
                self.i += 1;
                Some(Tok::Op((c as char).to_string()))
            }
            b'0'..=b'9' | b'-' | b'+' | b'.' => {
                self.i += 1;
                while self.i < self.b.len()
                    && (self.b[self.i].is_ascii_digit() || self.b[self.i] == b'.')
                {
                    self.i += 1;
                }
                Some(Tok::Num)
            }
            _ => {
                let start = self.i;
                while self.i < self.b.len()
                    && !ws(self.b[self.i])
                    && !delim(self.b[self.i])
                    && self.b[self.i] != b'\''
                    && self.b[self.i] != b'"'
                {
                    self.i += 1;
                }
                if self.i == start {
                    self.i += 1;
                    return Some(Tok::Num);
                }
                Some(Tok::Op(
                    String::from_utf8_lossy(&self.b[start..self.i]).into_owned(),
                ))
            }
        }
    }

    fn literal(&mut self) -> Vec<u8> {
        self.i += 1;
        let mut depth = 0usize;
        let mut out = Vec::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            self.i += 1;
            if c == b'\\' {
                let Some(&n) = self.b.get(self.i) else { break };
                self.i += 1;
                match n {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'0'..=b'7' => {
                        let mut v = (n - b'0') as u32;
                        let mut k = 1;
                        while k < 3
                            && self
                                .b
                                .get(self.i)
                                .is_some_and(|b| (b'0'..=b'7').contains(b))
                        {
                            v = v * 8 + (self.b[self.i] - b'0') as u32;
                            self.i += 1;
                            k += 1;
                        }
                        out.push((v & 0xFF) as u8);
                    }
                    b'\n' | b'\r' => {
                        if n == b'\r' && self.b.get(self.i) == Some(&b'\n') {
                            self.i += 1;
                        }
                    }
                    other => out.push(other),
                }
            } else if c == b'(' {
                depth += 1;
                out.push(c);
            } else if c == b')' {
                if depth == 0 {
                    break;
                }
                depth -= 1;
                out.push(c);
            } else {
                out.push(c);
            }
        }
        out
    }
}

fn record_show(
    stack: &mut [Span],
    font: &str,
    bytes: &[u8],
    fonts: &HashMap<String, FontWidths>,
    seq: usize,
) {
    // The nearest open span that carries an `/ActualText` — a plain `BMC` span
    // inside it (Typst's `/ReversedChars`) does not interrupt the ActualText.
    let Some(span) = stack.iter_mut().rev().find(|s| s.actual.is_some()) else {
        return;
    };
    span.any_glyph = true;
    span.seq = seq;
    let Some(info) = fonts.get(font) else {
        // A font this pass could not read: its glyphs may carry text.
        span.zero_only = false;
        return;
    };
    if info.two_byte {
        for pair in bytes.chunks(2) {
            if pair.len() < 2 {
                span.zero_only = false;
                break;
            }
            let code = u32::from(u16::from_be_bytes([pair[0], pair[1]]));
            let width = info.widths.width(code);
            span.advance += width;
            if width > 0.0 {
                span.zero_only = false;
            }
        }
    } else {
        for &code in bytes {
            let width = info.widths.width(u32::from(code));
            span.advance += width;
            if width > 0.0 {
                span.zero_only = false;
            }
        }
    }
}

/// Note the multi-character CMap clusters shown by glyphs that are not inside
/// any `/ActualText` span.
fn collect_bare(
    bytes: &[u8],
    font: &str,
    fonts: &HashMap<String, FontWidths>,
    seq: usize,
    bare: &mut Vec<(usize, String)>,
) {
    let Some(info) = fonts.get(font) else { return };
    let mut note = |code: u32| {
        if let Some(text) = info.cmap.get(&code) {
            if cluster_chars(text) > 1 {
                bare.push((seq, text.clone()));
            }
        }
    };
    if info.two_byte {
        for pair in bytes.chunks(2) {
            if pair.len() == 2 {
                note(u32::from(u16::from_be_bytes([pair[0], pair[1]])));
            }
        }
    } else {
        for &code in bytes {
            note(u32::from(code));
        }
    }
}

/// The hex-digit ranges of mark-only `/ActualText` spans whose cluster also
/// has a span drawing a positive-width glyph.
fn blank_ranges(content: &[u8], fonts: &HashMap<String, FontWidths>) -> Vec<(usize, usize)> {
    let mut tk = Tokenizer { b: content, i: 0 };
    let mut operands: Vec<Tok> = Vec::new();
    let mut font = String::new();
    let mut stack: Vec<Span> = Vec::new();
    let mut spans: Vec<Span> = Vec::new();
    let mut bare: Vec<(usize, String)> = Vec::new();
    let mut bt = 0usize;
    let mut seq = 0usize;
    while let Some(tok) = tk.token() {
        match tok {
            Tok::Op(op) => {
                match op.as_str() {
                    "BT" => bt += 1,
                    "Tf" => {
                        if let Some(Tok::Name(n)) =
                            operands.iter().rev().find(|t| matches!(t, Tok::Name(_)))
                        {
                            font.clone_from(n);
                        }
                    }
                    "BDC" | "BMC" => {
                        let actual = if op == "BDC" {
                            operands.iter().rev().find_map(|t| match t {
                                Tok::Dict(a) => a.clone(),
                                _ => None,
                            })
                        } else {
                            None
                        };
                        stack.push(Span {
                            actual,
                            any_glyph: false,
                            zero_only: true,
                            bt,
                            advance: 0.0,
                            seq: 0,
                        });
                    }
                    "EMC" => {
                        if let Some(span) = stack.pop() {
                            if span.actual.is_some() {
                                spans.push(span);
                            }
                        }
                    }
                    "Tj" | "'" | "\"" => {
                        if let Some(Tok::Str(bytes)) =
                            operands.iter().rev().find(|t| matches!(t, Tok::Str(_)))
                        {
                            seq += 1;
                            if !stack.iter().rev().any(|s| s.actual.is_some()) {
                                collect_bare(bytes, &font, fonts, seq, &mut bare);
                            }
                            record_show(&mut stack, &font, bytes, fonts, seq);
                        }
                    }
                    "TJ" => {
                        if let Some(Tok::Array(items)) =
                            operands.iter().rev().find(|t| matches!(t, Tok::Array(_)))
                        {
                            for item in items {
                                if let Tok::Str(bytes) = item {
                                    seq += 1;
                                    if !stack.iter().rev().any(|s| s.actual.is_some()) {
                                        collect_bare(bytes, &font, fonts, seq, &mut bare);
                                    }
                                    record_show(&mut stack, &font, bytes, fonts, seq);
                                }
                            }
                        }
                    }
                    _ => {}
                }
                operands.clear();
            }
            other => operands.push(other),
        }
    }
    // Positive multi-character clusters by text object, in content order. A
    // split cluster's parts belong beside the cluster they were cut from, so
    // pair them with a nearby cluster in the same text object rather than with
    // any span on the page (the same mark occurs in many words).
    let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, span) in spans.iter().enumerate() {
        let Some(a) = &span.actual else { continue };
        if span.any_glyph && !span.zero_only && cluster_chars(&a.text) > 1 {
            clusters.entry(span.bt).or_default().push(i);
        }
    }
    let mut blanks: Vec<(usize, usize)> = Vec::new();
    for (i, span) in spans.iter().enumerate() {
        let Some(a) = &span.actual else { continue };
        if !span.any_glyph || a.text.len() <= 4 {
            continue;
        }
        // A split mark object is zero-width. A cantillated cluster also leaves
        // one-character objects (the base letter or a mark) drawn with the
        // placeholder glyph, which has a positive width in the font; their
        // one character is still already in the full cluster beside them.
        let split_part = span.zero_only || cluster_chars(&a.text) == 1;
        if !split_part {
            continue;
        }
        let Some(near) = clusters.get(&span.bt) else {
            continue;
        };
        let at = near.partition_point(|&j| j < i);
        let mut hit = false;
        // The cluster a split part belongs to carries the same text with the
        // UTF-16 BOM at its start; a single mark never has the BOM in the
        // middle of its own string, so comparing the raw hex strings missed
        // every one-character part (`שִׁ֖` carried its hiriq, shin dot and
        // tipha a second time as three one-character `/ActualText` spans).
        let text = a.text.strip_prefix("FEFF").unwrap_or(&a.text);
        for &j in near[at.saturating_sub(4)..at.min(near.len())]
            .iter()
            .rev()
            .chain(near[at..near.len().min(at + 4)].iter())
        {
            if j != i && i.abs_diff(j) <= 8 {
                if let Some(b) = &spans[j].actual {
                    let cluster = b.text.strip_prefix("FEFF").unwrap_or(&b.text);
                    if cluster.contains(text) {
                        hit = true;
                        break;
                    }
                }
            }
        }
        if hit {
            blanks.push(a.digits);
        }
    }
    // A cluster split between *two* text objects can get the whole cluster as
    // `/ActualText` on both halves. They are consecutive in the content and
    // carry different advances: the mark's glyph and the base's glyph are not
    // the same width. A genuinely repeated word or letter has the same advance
    // and is left alone. Blank the smaller-advance half — that is the mark's
    // glyph; the base keeps its CMap mapping and its ActualText.
    let mut last: HashMap<&str, (usize, f64)> = HashMap::new();
    for (i, span) in spans.iter().enumerate() {
        let Some(a) = &span.actual else { continue };
        if !span.any_glyph || a.text.len() <= 4 {
            continue;
        }
        if let Some(&(j, advance)) = last.get(a.text.as_str()) {
            if i - j <= 8 && (span.advance - advance).abs() > 0.01 {
                let earlier = spans[j].actual.as_ref().map(|b| b.digits);
                if span.advance < advance {
                    blanks.push(a.digits);
                } else if let Some(digits) = earlier {
                    blanks.push(digits);
                }
            }
        }
        last.insert(a.text.as_str(), (i, span.advance));
    }
    // A cluster can also be split between an `/ActualText` span and a *bare*
    // glyph whose `/ToUnicode` mapping carries the same whole cluster. Both
    // would be extracted; blank the span, leaving the bare glyph's CMap text
    // as the one carrier.
    for span in &spans {
        let Some(a) = &span.actual else { continue };
        if !span.any_glyph || a.text.len() <= 4 {
            continue;
        }
        let text = a.text.strip_prefix("FEFF").unwrap_or(&a.text);
        if bare
            .iter()
            .any(|(s, t)| s.abs_diff(span.seq) <= 4 && t == text)
        {
            blanks.push(a.digits);
        }
    }
    blanks.sort_unstable();
    blanks.dedup();
    blanks
}

/// Empty the `/ActualText` of a mark-only span when the same cluster has a
/// span drawing a positive-width glyph. `None` when nothing changed.
fn rewrite_content(content: &[u8], fonts: &HashMap<String, FontWidths>) -> Option<Vec<u8>> {
    let blanks = blank_ranges(content, fonts);
    if blanks.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(content.len());
    let mut at = 0usize;
    for (start, end) in blanks {
        if start < at || end > content.len() || start > end {
            continue;
        }
        out.extend_from_slice(&content[at..start]);
        out.extend_from_slice(b"FEFF");
        at = end;
    }
    out.extend_from_slice(&content[at..]);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A cluster mapped by two glyphs of one font — the base and a mark with a
    /// positive advance — must keep one carrier, the wider (base) glyph.
    #[test]
    fn a_positive_width_mark_glyph_does_not_repeat_a_cluster_in_the_cmap() {
        let cmap = "%!PS
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
2 beginbfchar
<0017> <05DC05B9>
<0018> <05DC05B9>
endbfchar
endcmap
";
        let mut widths = Widths {
            default: 0.0,
            map: BTreeMap::new(),
        };
        widths.map.insert(0x17, 530.0);
        widths.map.insert(0x18, 275.0);
        let out = rewrite_cmap(cmap, &widths).expect("the repeat was not dropped");
        assert!(out.contains("<0017> <05DC05B9>"), "{out}");
        assert!(!out.contains("<0018> <05DC05B9>"), "{out}");
    }
    fn font_with(widths: &[(u32, f64)]) -> HashMap<String, FontWidths> {
        let mut map = BTreeMap::new();
        for &(glyph, width) in widths {
            map.insert(glyph, width);
        }
        let mut fonts = HashMap::new();
        fonts.insert(
            "f0".to_string(),
            FontWidths {
                widths: Widths { default: 0.0, map },
                two_byte: true,
                cmap: HashMap::new(),
            },
        );
        fonts
    }

    /// A single-character mark span repeats the mark its full cluster's span
    /// already carries, and must be emptied even though the cluster's text
    /// begins with the UTF-16 BOM the single mark's text does not repeat.
    #[test]
    fn a_single_mark_span_inside_a_carried_cluster_is_emptied() {
        let fonts = font_with(&[(4, 0.0), (5, 500.0)]);
        let content = b"/Span<</ActualText<FEFF05B4>>>BDC 0 Tr/f0 12 Tf 1 0 0 -1 0 0 Tm( )Tj EMC/Span<</ActualText<FEFF05E905B405C10596>>>BDC 0 Tr/f0 12 Tf 1 0 0 -1 12 0 Tm( )Tj EMC".to_vec();
        let out =
            rewrite_content(&content, &fonts).expect("the repeated single mark was not emptied");
        assert!(
            find(&out, b"<FEFF>>>BDC", 0).is_some(),
            "the single mark's ActualText still carries its mark"
        );
        assert!(
            find(&out, b"<FEFF05E905B405C10596>>>BDC", 0).is_some(),
            "the full cluster lost its ActualText"
        );
    }
}
