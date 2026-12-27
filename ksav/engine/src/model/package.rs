//! What the package-shaped writers share: the zip, the escapes and the reads
//! of the model that more than one of them asks for.
//!
//! `model/docx.rs` carries its own copy of the zip writer and the small value
//! helpers (it was written first, and lifting them out is a change that belongs
//! with a build of that module). The ODT and EPUB writers added beside it read
//! them from here, so the three packages are built by the same deflate and the
//! same CRC rather than by three that agree only by inspection.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;

use super::{
    BlockKind, Call, Command, Flow, Heading, Image, IndexKind, Inline, List, ListEntry, Measure,
    Opt, Placement, Unit, Value,
};
use crate::DocConfig;

/// A construct the format has no equivalent for, and what became of its text.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Warning {
    /// What in the document had no equivalent — a destination, a command, an
    /// escape block, a note inside a note.
    pub feature: String,
    /// What was done instead, in a sentence the writer can act on.
    pub detail: String,
    /// The 1-based line of the source it came from, when the node carried a span.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

/// A package and the list of things its format could not be told about.
#[derive(Debug, Clone)]
pub struct Exported {
    /// The zip bytes of the package.
    pub bytes: Vec<u8>,
    /// One entry per thing that had no equivalent and was kept as text.
    pub warnings: Vec<Warning>,
}

/// Record a warning once per distinct feature and detail.
pub fn push_warning(
    warned: &mut HashSet<String>,
    warnings: &mut Vec<Warning>,
    line: Option<usize>,
    feature: &str,
    detail: String,
) {
    let key = format!("{feature}|{detail}");
    if warned.insert(key) {
        warnings.push(Warning {
            feature: feature.to_string(),
            detail,
            line,
        });
    }
}

// ---------------------------------------------------------------- the zip writer

pub struct ZipEntry {
    pub name: String,
    pub bytes: Vec<u8>,
    pub compress: bool,
}

impl ZipEntry {
    pub fn xml(name: impl Into<String>, text: String) -> Self {
        ZipEntry {
            name: name.into(),
            bytes: text.into_bytes(),
            compress: true,
        }
    }

    pub fn binary(name: impl Into<String>, bytes: Vec<u8>) -> Self {
        ZipEntry {
            name: name.into(),
            bytes,
            compress: false,
        }
    }

    /// A member that must be stored (ODF and EPUB both require `mimetype`
    /// first and uncompressed).
    pub fn stored(name: impl Into<String>, bytes: Vec<u8>) -> Self {
        ZipEntry {
            name: name.into(),
            bytes,
            compress: false,
        }
    }
}

/// A zip of the parts, written byte by byte with `flate2`.
pub fn zip_package(entries: &[ZipEntry]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    let mut count = 0u16;
    for entry in entries {
        let name = entry.name.as_bytes();
        let crc = crc32(&entry.bytes);
        let (method, payload) = if entry.compress {
            (8u16, deflate(&entry.bytes))
        } else {
            (0u16, entry.bytes.clone())
        };
        let offset = out.len() as u32;
        push_u32(&mut out, 0x0403_4b50);
        push_u16(&mut out, 20);
        push_u16(&mut out, 0x0800);
        push_u16(&mut out, method);
        push_u16(&mut out, 0);
        push_u16(&mut out, 0x0021);
        push_u32(&mut out, crc);
        push_u32(&mut out, payload.len() as u32);
        push_u32(&mut out, entry.bytes.len() as u32);
        push_u16(&mut out, name.len() as u16);
        push_u16(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(&payload);

        push_u32(&mut central, 0x0201_4b50);
        push_u16(&mut central, 20);
        push_u16(&mut central, 20);
        push_u16(&mut central, 0x0800);
        push_u16(&mut central, method);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0x0021);
        push_u32(&mut central, crc);
        push_u32(&mut central, payload.len() as u32);
        push_u32(&mut central, entry.bytes.len() as u32);
        push_u16(&mut central, name.len() as u16);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u32(&mut central, 0);
        push_u32(&mut central, offset);
        central.extend_from_slice(name);
        count = count.saturating_add(1);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    push_u32(&mut out, 0x0605_4b50);
    push_u16(&mut out, 0);
    push_u16(&mut out, 0);
    push_u16(&mut out, count);
    push_u16(&mut out, count);
    push_u32(&mut out, central_size);
    push_u32(&mut out, central_offset);
    push_u16(&mut out, 0);
    out
}

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(bytes);
    crc.sum()
}

fn deflate(bytes: &[u8]) -> Vec<u8> {
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder
        .write_all(bytes)
        .expect("deflate into a Vec cannot fail");
    encoder.finish().expect("deflate into a Vec cannot fail")
}

// ---------------------------------------------------------------- XML escaping

pub fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\t' | '\n' | '\r' => out.push(c),
            // Control characters and the two non-characters are not XML.
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

pub fn escape_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(c),
            // Control characters and the two non-characters are not XML.
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

// ---------------------------------------------------------------- images

/// The image formats the package writers can embed, by extension and media type.
pub fn image_kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("png", "image/png"))
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        Some(("jpeg", "image/jpeg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else if bytes.starts_with(b"BM") {
        Some(("bmp", "image/bmp"))
    } else {
        None
    }
}

pub fn image_size(bytes: &[u8]) -> Option<(f64, f64)> {
    if let Some((w, h)) = png_size(bytes) {
        return Some((f64::from(w), f64::from(h)));
    }
    if let Some((w, h)) = jpeg_size(bytes) {
        return Some((f64::from(w), f64::from(h)));
    }
    if let Some((w, h)) = gif_size(bytes) {
        return Some((f64::from(w), f64::from(h)));
    }
    bmp_size(bytes).map(|(w, h)| (f64::from(w), f64::from(h)))
}

fn png_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 24 || !b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return None;
    }
    if &b[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes([b[16], b[17], b[18], b[19]]);
    let h = u32::from_be_bytes([b[20], b[21], b[22], b[23]]);
    (w > 0 && h > 0).then_some((w, h))
}

fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 4 || b[0] != 0xFF || b[1] != 0xD8 {
        return None;
    }
    let mut i = 2usize;
    while i + 2 <= b.len() {
        if b[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < b.len() && b[i] == 0xFF {
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        let marker = b[i];
        i += 1;
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xDA || marker == 0xD9 || i + 2 > b.len() {
            break;
        }
        let len = usize::from(u16::from_be_bytes([b[i], b[i + 1]]));
        if len < 2 || i + len > b.len() {
            break;
        }
        let is_sof = matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        );
        if is_sof && i + 7 <= b.len() {
            let h = u32::from(u16::from_be_bytes([b[i + 3], b[i + 4]]));
            let w = u32::from(u16::from_be_bytes([b[i + 5], b[i + 6]]));
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        }
        i += len;
    }
    None
}

fn gif_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 10 || !(b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a")) {
        return None;
    }
    let w = u32::from(u16::from_le_bytes([b[6], b[7]]));
    let h = u32::from(u16::from_le_bytes([b[8], b[9]]));
    (w > 0 && h > 0).then_some((w, h))
}

fn bmp_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 26 || !b.starts_with(b"BM") {
        return None;
    }
    let w = i32::from_le_bytes([b[18], b[19], b[20], b[21]]);
    let h = i32::from_le_bytes([b[22], b[23], b[24], b[25]]).unsigned_abs();
    let w = w.unsigned_abs();
    (w > 0 && h > 0).then_some((w, h))
}

// ---------------------------------------------------------------- model helpers

/// The shape of a paragraph that is one typed call: alignment, a division rule,
/// a page break, a heading command.
pub enum ParaShape {
    Normal,
    Heading(u32, bool),
    Align(&'static str),
    Rule,
    PageBreak,
}

pub fn single_call(inlines: &[Inline]) -> Option<&Call> {
    let mut found = None;
    for inline in inlines {
        match inline {
            Inline::Space | Inline::Comment(_) => {}
            Inline::Call(call) => {
                if found.is_some() {
                    return None;
                }
                found = Some(call);
            }
            _ => return None,
        }
    }
    found
}

pub fn para_shape(inlines: &[Inline]) -> ParaShape {
    let Some(call) = single_call(inlines) else {
        return ParaShape::Normal;
    };
    let Command::Vocab(name) = &call.command else {
        return ParaShape::Normal;
    };
    match *name {
        "מרכז" => ParaShape::Align("center"),
        "ימין" => ParaShape::Align("right"),
        "שמאל" => ParaShape::Align("left"),
        "שער" => ParaShape::Heading(1, true),
        "תת_שער" => ParaShape::Heading(2, true),
        "קו_מפריד" if call.args.is_none() => ParaShape::Rule,
        "מעבר_עמוד" => ParaShape::PageBreak,
        _ => ParaShape::Normal,
    }
}

pub fn align_option(options: &[Opt]) -> Option<&'static str> {
    options.iter().find_map(|o| match &o.value {
        Value::Align(a) if o.name == "יישור" || o.name == "align" => Some(a.name()),
        _ => None,
    })
}

pub fn list_start(list: &List) -> Option<u32> {
    list.options.iter().find_map(|o| {
        if o.name == "start" || o.name == "התחלה" {
            if let Value::Int(n) = &o.value {
                u32::try_from(*n).ok().filter(|n| *n >= 1)
            } else {
                None
            }
        } else {
            None
        }
    })
}

pub fn measure_option(
    options: &[Opt],
    names: &[&str],
    read: impl Fn(&Measure) -> Option<f64>,
) -> Option<f64> {
    options.iter().find_map(|o| {
        if !names.contains(&o.name.as_str()) {
            return None;
        }
        match &o.value {
            Value::Measure(m) => read(m),
            _ => None,
        }
    })
}

pub fn measure_cm(m: &Measure, size_pt: f64, relative_cm: f64) -> Option<f64> {
    let value = m.value;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    match m.unit {
        Unit::Cm => Some(value),
        Unit::Mm => Some(value / 10.0),
        Unit::In => Some(value * 2.54),
        Unit::Pt => Some(value * 2.54 / 72.0),
        Unit::Em => Some(value * size_pt * 2.54 / 72.0),
        Unit::Percent => Some(value / 100.0 * relative_cm),
        Unit::Fraction | Unit::Deg | Unit::Rad => None,
    }
}

pub fn has_visible(inlines: &[Inline]) -> bool {
    inlines.iter().any(|inline| match inline {
        Inline::Text(t) => !t.is_empty(),
        Inline::Space => false,
        Inline::Quote { .. } => true,
        Inline::Comment(_) => false,
        Inline::Marked(m) => has_visible(&m.body),
        Inline::Note(_) | Inline::Reference(_) | Inline::Image(_) => true,
        // An anchor prints no ink, but it does write a bookmark or an id, and a
        // paragraph holding only one must not be dropped with it.
        Inline::Anchor(_) => true,
        Inline::Foreign(f) => !f.source.is_empty(),
        Inline::Call(c) => match &c.command {
            Command::Vocab(n) if super::heading::is_settings(n) => false,
            Command::Vocab("קו_מפריד") if c.args.is_none() => true,
            _ => true,
        },
        Inline::Raw(raw) => !raw.source.is_empty(),
    })
}

pub fn has_hebrew(text: &str) -> bool {
    text.chars()
        .any(|c| girsa_hebrew::is_hebrew_letter(c) || girsa_hebrew::is_mark(c))
}

pub fn flow_text(flow: &Flow) -> String {
    let mut out = String::new();
    for block in &flow.blocks {
        if !out.is_empty() {
            out.push(' ');
        }
        match &block.kind {
            BlockKind::Paragraph(inlines) => out.push_str(&inline_text(inlines)),
            BlockKind::Heading(h) => out.push_str(&inline_text(&h.body)),
            BlockKind::List(l) => {
                for entry in &l.items {
                    match entry {
                        ListEntry::Item(item) => out.push_str(&flow_text(item)),
                        ListEntry::Other(inline) => {
                            out.push_str(&inline_text(std::slice::from_ref(inline)))
                        }
                    }
                }
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        out.push_str(&flow_text(&cell.body));
                        out.push(' ');
                    }
                }
            }
            BlockKind::Raw(raw) => out.push_str(&raw.source),
            BlockKind::Parallel(p) => {
                let (left, right) = super::parallel::sides(p);
                out.push_str(&flow_text(&left));
                out.push(' ');
                out.push_str(&flow_text(&right));
            }
            BlockKind::ShowRegion(_) | BlockKind::Contents(_) | BlockKind::Index(_) => {}
            BlockKind::Anchor(_)
            | BlockKind::Channel(_)
            | BlockKind::Region(_)
            | BlockKind::Define(_) => {}
        }
    }
    out
}

pub fn inline_text(inlines: &[Inline]) -> String {
    let mut out = String::new();
    for inline in inlines {
        match inline {
            Inline::Text(t) => out.push_str(t),
            Inline::Space => out.push(' '),
            Inline::Quote { double } => out.push(if *double { '"' } else { '\'' }),
            Inline::Comment(_) | Inline::Anchor(_) => {}
            Inline::Marked(m) => out.push_str(&inline_text(&m.body)),
            Inline::Note(n) => {
                let text = flow_text(&n.body);
                if !text.trim().is_empty() {
                    out.push_str(&format!(" ({})", text.trim()));
                }
            }
            Inline::Reference(r) => out.push_str(&r.name),
            Inline::Image(i) => out.push_str(&i.asset),
            Inline::Foreign(f) => out.push_str(&f.source),
            Inline::Call(c) => out.push_str(&call_text(c)),
            Inline::Raw(raw) => out.push_str(&raw.source),
        }
    }
    out
}

pub fn call_text(call: &Call) -> String {
    let Some(args) = &call.args else {
        return String::new();
    };
    let mut out = String::new();
    for value in &args.positional {
        match value {
            Value::Content(flow) => {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(&flow_text(flow));
            }
            Value::Str(s) => {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(s);
            }
            _ => {}
        }
    }
    out
}

pub fn channel_placements(flow: &Flow) -> HashMap<String, Option<Placement>> {
    let mut out = HashMap::new();
    walk_channels(flow, &mut out);
    out
}

/// One heading as a contents list shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContentsEntry {
    pub level: u32,
    pub text: String,
    /// The heading's 1-based position among all headings, nested ones
    /// included, which is the number its anchor carries.
    pub index: u32,
}

/// Every heading a flow holds, in the order the writers meet them, skipping a
/// heading that opts out with `בתוכן: false` (`outlined: false`).
#[must_use]
pub fn contents_entries(flow: &Flow) -> Vec<ContentsEntry> {
    let mut out = Vec::new();
    let mut index = 0u32;
    collect_contents(flow, &mut index, &mut out);
    out
}

/// How deep the contents go, from `#תוכן(עומק: n)` — `None` is every level.
#[must_use]
pub fn contents_depth(options: &[Opt]) -> Option<u32> {
    match option_value(options, &["עומק", "depth"]) {
        Some(Value::Int(n)) if *n > 0 => u32::try_from(*n).ok(),
        _ => None,
    }
}

/// The title over the contents, from `#תוכן(כותרת: …)`. `None` is no title at
/// all; an absent or `auto` title is the document language's own.
#[must_use]
pub fn contents_title(options: &[Opt], lang: &str) -> Option<String> {
    match option_value(options, &["כותרת", "title"]) {
        None | Some(Value::Auto) => Some(if lang == "he" {
            "תוכן העניינים".to_string()
        } else {
            "Contents".to_string()
        }),
        Some(Value::None) => None,
        Some(value) => {
            let text = value_text(value).trim().to_string();
            (!text.is_empty()).then_some(text)
        }
    }
}

fn collect_contents(flow: &Flow, index: &mut u32, out: &mut Vec<ContentsEntry>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Heading(h) => {
                *index += 1;
                if heading_in_contents(h) {
                    out.push(ContentsEntry {
                        level: h.level.max(1),
                        text: inline_text(&h.body),
                        index: *index,
                    });
                }
            }
            BlockKind::Paragraph(inlines) => collect_contents_inlines(inlines, index, out),
            BlockKind::List(list) => {
                for entry in &list.items {
                    if let ListEntry::Item(item) = entry {
                        collect_contents(item, index, out);
                    }
                }
            }
            BlockKind::Table(table) => {
                for row in &table.rows {
                    for cell in row {
                        collect_contents(&cell.body, index, out);
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    collect_contents(left, index, out);
                }
                if let Some(right) = &p.right {
                    collect_contents(right, index, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_contents_inlines(inlines: &[Inline], index: &mut u32, out: &mut Vec<ContentsEntry>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => collect_contents_inlines(&m.body, index, out),
            Inline::Note(n) => collect_contents(&n.body, index, out),
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for value in &args.positional {
                        collect_contents_value(value, index, out);
                    }
                    for opt in &args.named {
                        collect_contents_value(&opt.value, index, out);
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_contents_value(value: &Value, index: &mut u32, out: &mut Vec<ContentsEntry>) {
    match value {
        Value::Content(flow) => collect_contents(flow, index, out),
        Value::Inline(inline) => collect_contents_inlines(std::slice::from_ref(inline), index, out),
        Value::List(items) => items
            .iter()
            .for_each(|v| collect_contents_value(v, index, out)),
        Value::Map(pairs) => pairs
            .iter()
            .for_each(|(_, v)| collect_contents_value(v, index, out)),
        _ => {}
    }
}

/// Whether a heading enters the contents: `בתוכן: false` (or its English
/// `outlined: false`) leaves it out.
#[must_use]
pub fn heading_in_contents(h: &Heading) -> bool {
    !h.options.iter().any(|o| {
        (o.name == "בתוכן" || o.name == "outlined") && matches!(o.value, Value::Bool(false))
    })
}

/// One collected mark as the index builders see it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexMark {
    /// Its 1-based place in the document's collected marks, which is the
    /// number the writer's anchor for it carries.
    pub anchor: u32,
    /// The mark class its command registers under (`ערך`, `ציון_מקור`, …).
    pub class: &'static str,
    /// The list entry the prelude's register holds.
    pub entry: String,
    /// The sub-entry: a topic's `תת`, a source's place.
    pub sub: String,
    /// The canonical sefer name, for a source citation.
    pub sefer: String,
    /// The sefer's catalogue kind (`tanach`, `mishnah`, … or `other`).
    pub kind: &'static str,
    /// The sefer's catalogue sort rank.
    pub order: u32,
    /// The printed form of the mark.
    pub printed: String,
    /// The stored ref, for a `#מראה_מקום` or `#מקור_חי`.
    pub reference: Option<String>,
}

/// Whether a call places a collected mark in the document.
#[must_use]
pub fn is_index_mark(call: &Call) -> bool {
    mark_record(call).is_some()
}

/// The words a collected mark prints, for a writer that keeps the text but
/// cannot build the index: `#ציון_מקור("ברכות", מקום: "ל״ה ע״א")` prints the
/// sefer and its place, and `#גמרא("שבת", "ג.")` prints both halves.
///
/// A call whose positional arguments already hold content is left to the
/// ordinary content walker, which writes that content itself.
#[must_use]
pub fn mark_printed(call: &Call) -> Option<String> {
    let Command::Vocab(name) = &call.command else {
        return None;
    };
    let args = call.args.as_ref()?;
    if args
        .positional
        .iter()
        .any(|value| matches!(value, Value::Content(_) | Value::Inline(_)))
    {
        return None;
    }
    let text_at = |i: usize| args.positional.get(i).map(value_text).unwrap_or_default();
    let named = |names: &[&str]| {
        args.named
            .iter()
            .find(|o| names.contains(&o.name.as_str()))
            .map(|o| value_text(&o.value).trim().to_string())
            .unwrap_or_default()
    };
    match *name {
        "ציון_מקור" => {
            let own = text_at(1);
            if !own.trim().is_empty() {
                return Some(own.trim().to_string());
            }
            let sefer = text_at(0);
            let canon = if sefer.trim().is_empty() {
                String::new()
            } else {
                crate::sefarim::canonical(sefer.trim())
            };
            let place = named(&["מקום", "place"]);
            let out = if place.is_empty() {
                canon
            } else {
                format!("{} {}", canon.trim(), place.trim())
                    .trim()
                    .to_string()
            };
            (!out.is_empty()).then_some(out)
        }
        "גמרא" => {
            let joined = args
                .positional
                .iter()
                .map(|value| value_text(value).trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            (!joined.is_empty()).then_some(joined)
        }
        _ => None,
    }
}

/// One mark call as the register records it, if it is one.
fn mark_record(call: &Call) -> Option<IndexMark> {
    let Command::Vocab(name) = &call.command else {
        return None;
    };
    let args = call.args.as_ref()?;
    let listed = !args.named.iter().any(|o| {
        (o.name == "ברשימה" || o.name == "inlist") && matches!(o.value, Value::Bool(false))
    });
    if !listed {
        return None;
    }
    let positional = |i: usize| args.positional.get(i).map(value_text).unwrap_or_default();
    let named = |names: &[&str]| {
        args.named
            .iter()
            .find(|o| names.contains(&o.name.as_str()))
            .map(|o| value_text(&o.value).trim().to_string())
    };
    let record = match *name {
        "ערך" => IndexMark {
            anchor: 0,
            class: "ערך",
            entry: positional(0).trim().to_string(),
            sub: named(&["תת", "sub"]).unwrap_or_default(),
            sefer: String::new(),
            kind: "other",
            order: 0,
            printed: positional(1).trim().to_string(),
            reference: None,
        },
        "ציון_מקור" => {
            let written = positional(0);
            let canon = crate::sefarim::canonical(&written);
            let place = named(&["מקום", "place"]).unwrap_or_default();
            let found = crate::sefarim::lookup(&written);
            let entry = if place.is_empty() {
                canon.clone()
            } else {
                format!("{canon} {place}")
            };
            IndexMark {
                anchor: 0,
                class: "ציון_מקור",
                entry,
                sub: place,
                sefer: canon,
                kind: found.map_or("other", |s| s.kind.as_str()),
                order: crate::sefarim::rank(&written),
                printed: positional(1).trim().to_string(),
                reference: None,
            }
        }
        "גמרא" => {
            let entry = format!("{} {}", positional(0).trim(), positional(1).trim())
                .trim()
                .to_string();
            IndexMark {
                anchor: 0,
                class: "גמרא",
                printed: positional(2).trim().to_string(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: None,
            }
        }
        "דיבור_המתחיל" => {
            let entry = positional(0).trim().to_string();
            IndexMark {
                anchor: 0,
                class: "דיבור_המתחיל",
                printed: entry.clone(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: None,
            }
        }
        "ציון" => {
            let entry = positional(0).trim().to_string();
            IndexMark {
                anchor: 0,
                class: "ציון",
                printed: entry.clone(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: None,
            }
        }
        "פסוק" => {
            let entry = positional(0).trim().to_string();
            IndexMark {
                anchor: 0,
                class: "פסוק",
                printed: entry.clone(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: None,
            }
        }
        "מראה_מקום" | "מקור_חי" => {
            let reference = named(&["מקור", "source"]).filter(|r| !r.is_empty())?;
            let entry = positional(0).trim().to_string();
            IndexMark {
                anchor: 0,
                class: "מראה_מקום",
                printed: entry.clone(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: Some(reference),
            }
        }
        "סימן" => {
            let number = positional(0);
            let title = positional(1);
            let mut entry = format!("סימן {}", number.trim());
            if !title.trim().is_empty() {
                entry.push_str(&format!(" — {}", title.trim()));
            }
            IndexMark {
                anchor: 0,
                class: "סימן",
                printed: entry.clone(),
                entry,
                sub: String::new(),
                sefer: String::new(),
                kind: "other",
                order: 0,
                reference: None,
            }
        }
        _ => return None,
    };
    Some(record)
}

fn value_text(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Content(flow) => flow_text(flow),
        Value::Int(n) => n.to_string(),
        Value::Inline(inline) => inline_text(std::slice::from_ref(inline)),
        Value::None | Value::Auto => String::new(),
        _ => String::new(),
    }
}

/// The number each `#סמן` prints: its 1-based place among all anchors in
/// document order, as the prelude's `_xref_number` counts them. A name that
/// appears more than once is numbered by its first appearance, matching the
/// prelude's `position`.
#[must_use]
pub fn anchor_numbers(flow: &Flow) -> HashMap<String, u32> {
    let mut out = HashMap::new();
    let mut next = 0u32;
    collect_anchor_flow(flow, &mut next, &mut out);
    out
}

fn collect_anchor_flow(flow: &Flow, next: &mut u32, out: &mut HashMap<String, u32>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Paragraph(inlines) => collect_anchor_inlines(inlines, next, out),
            BlockKind::Heading(h) => collect_anchor_inlines(&h.body, next, out),
            BlockKind::List(l) => {
                for entry in &l.items {
                    match entry {
                        ListEntry::Item(item) => collect_anchor_flow(item, next, out),
                        ListEntry::Other(inline) => {
                            collect_anchor_inlines(std::slice::from_ref(inline), next, out)
                        }
                    }
                }
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        collect_anchor_flow(&cell.body, next, out);
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    collect_anchor_flow(left, next, out);
                }
                if let Some(right) = &p.right {
                    collect_anchor_flow(right, next, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_anchor_inlines(inlines: &[Inline], next: &mut u32, out: &mut HashMap<String, u32>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => collect_anchor_inlines(&m.body, next, out),
            Inline::Note(n) => collect_anchor_flow(&n.body, next, out),
            Inline::Anchor(a) => {
                *next += 1;
                out.entry(a.name.clone()).or_insert(*next);
            }
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for value in &args.positional {
                        collect_anchor_value(value, next, out);
                    }
                    for opt in &args.named {
                        collect_anchor_value(&opt.value, next, out);
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_anchor_value(value: &Value, next: &mut u32, out: &mut HashMap<String, u32>) {
    match value {
        Value::Content(flow) => collect_anchor_flow(flow, next, out),
        Value::Inline(inline) => collect_anchor_inlines(std::slice::from_ref(inline), next, out),
        Value::List(items) => items
            .iter()
            .for_each(|v| collect_anchor_value(v, next, out)),
        Value::Map(pairs) => pairs
            .iter()
            .for_each(|(_, v)| collect_anchor_value(v, next, out)),
        _ => {}
    }
}

/// Every collected mark in a document, in the order the writers meet them, at
/// any depth: inside notes, notes on notes, table cells, lists and the content
/// bodies of other commands.
#[must_use]
pub fn collect_index_marks(flow: &Flow) -> Vec<IndexMark> {
    let mut out = Vec::new();
    let mut anchor = 0u32;
    collect_marks_flow(flow, &mut anchor, &mut out);
    out
}

fn collect_marks_flow(flow: &Flow, anchor: &mut u32, out: &mut Vec<IndexMark>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Paragraph(inlines) => collect_marks_inlines(inlines, anchor, out),
            BlockKind::Heading(h) => collect_marks_inlines(&h.body, anchor, out),
            BlockKind::List(l) => {
                for entry in &l.items {
                    match entry {
                        ListEntry::Item(item) => collect_marks_flow(item, anchor, out),
                        ListEntry::Other(inline) => {
                            collect_marks_inlines(std::slice::from_ref(inline), anchor, out)
                        }
                    }
                }
                collect_marks_options(&l.options, anchor, out);
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        collect_marks_flow(&cell.body, anchor, out);
                    }
                }
                collect_marks_options(&t.options, anchor, out);
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    collect_marks_flow(left, anchor, out);
                }
                if let Some(right) = &p.right {
                    collect_marks_flow(right, anchor, out);
                }
            }
            BlockKind::Index(i) => collect_marks_options(&i.options, anchor, out),
            BlockKind::Channel(d) => collect_marks_options(&d.options, anchor, out),
            BlockKind::Region(d) => collect_marks_options(&d.options, anchor, out),
            BlockKind::ShowRegion(s) => collect_marks_options(&s.options, anchor, out),
            BlockKind::Contents(c) => collect_marks_options(&c.options, anchor, out),
            BlockKind::Define(d) => {
                for p in &d.params {
                    if let super::Param::Named {
                        default: Some(v), ..
                    } = p
                    {
                        collect_marks_value(v, anchor, out);
                    }
                }
            }
            BlockKind::Anchor(_) | BlockKind::Raw(_) => {}
        }
    }
}

fn collect_marks_inlines(inlines: &[Inline], anchor: &mut u32, out: &mut Vec<IndexMark>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => {
                collect_marks_inlines(&m.body, anchor, out);
                collect_marks_options(&m.options, anchor, out);
            }
            Inline::Note(n) => {
                collect_marks_flow(&n.body, anchor, out);
                collect_marks_options(&n.options, anchor, out);
            }
            Inline::Call(c) => {
                if let Some(mut record) = mark_record(c) {
                    *anchor += 1;
                    record.anchor = *anchor;
                    out.push(record);
                }
                if let Some(args) = &c.args {
                    for value in &args.positional {
                        collect_marks_value(value, anchor, out);
                    }
                    collect_marks_options(&args.named, anchor, out);
                }
            }
            Inline::Image(i) => collect_marks_options(&i.options, anchor, out),
            _ => {}
        }
    }
}

fn collect_marks_options(options: &[Opt], anchor: &mut u32, out: &mut Vec<IndexMark>) {
    for opt in options {
        collect_marks_value(&opt.value, anchor, out);
    }
}

fn collect_marks_value(value: &Value, anchor: &mut u32, out: &mut Vec<IndexMark>) {
    match value {
        Value::Content(flow) => collect_marks_flow(flow, anchor, out),
        Value::Inline(inline) => collect_marks_inlines(std::slice::from_ref(inline), anchor, out),
        Value::List(items) => items
            .iter()
            .for_each(|v| collect_marks_value(v, anchor, out)),
        Value::Map(pairs) => pairs
            .iter()
            .for_each(|(_, v)| collect_marks_value(v, anchor, out)),
        _ => {}
    }
}

/// One printed line of a collected list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexEntry {
    pub text: String,
    /// The anchors of the places this entry points at, in document order.
    pub anchors: Vec<u32>,
    /// 0 for a main entry, 1 for a sub-entry or a place under its sefer.
    pub indent: u8,
    /// Whether the entry is printed in bold (a main term or a sefer name).
    pub bold: bool,
}

/// A group heading over entries, as a source index groups its sefarim by kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IndexItem {
    Group(String),
    Entry(IndexEntry),
}

/// A collected list, ready for a writer to print.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexList {
    pub title: Option<String>,
    pub heading_level: u32,
    pub items: Vec<IndexItem>,
}

impl IndexList {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

/// The default title a collected list prints over itself, when the document
/// gives no `כותרת` setting.
fn index_default_title(kind: &IndexKind) -> Option<&'static str> {
    match kind {
        IndexKind::Topics => Some("מפתח הענינים"),
        IndexKind::Sources => Some("מפתח המקורות"),
        IndexKind::Places => None,
        IndexKind::Marks(class) => Some(match class.as_str() {
            "ציון" => "רשימת הציונים",
            "גמרא" => "מראי המקומות בגמרא",
            "דיבור_המתחיל" => "רשימת הדיבורים המתחילים",
            "פסוק" => "רשימת הפסוקים",
            "ציון_מקור" => "רשימת המקורות",
            "ערך" => "רשימת הערכים",
            "סימן" => "רשימת הסימנים",
            "מראה_מקום" => "רשימת מראי המקומות",
            _ => "רשימת הסימונים",
        }),
    }
}

fn option_value<'a>(options: &'a [Opt], names: &[&str]) -> Option<&'a Value> {
    options
        .iter()
        .find(|o| names.contains(&o.name.as_str()))
        .map(|o| &o.value)
}

/// The title the block's settings give it: `None` prints no title.
fn index_title(kind: &IndexKind, options: &[Opt]) -> Option<String> {
    match option_value(options, &["כותרת", "title"]) {
        None => index_default_title(kind).map(str::to_string),
        Some(Value::None) => None,
        Some(Value::Auto) => index_default_title(kind).map(str::to_string),
        Some(value) => {
            let text = value_text(value).trim().to_string();
            (!text.is_empty()).then_some(text)
        }
    }
}

/// A term as it sorts: finals folded, points and mark characters dropped, as
/// the prelude's `_ix_sortkey` does.
fn index_sort_key(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if girsa_hebrew::is_mark(c) || matches!(c, '\u{05F3}' | '\u{05F4}' | '"' | '\'') {
            continue;
        }
        out.push(match c {
            'ך' => 'כ',
            'ם' => 'מ',
            'ן' => 'נ',
            'ף' => 'פ',
            'ץ' => 'צ',
            other => other,
        });
    }
    out.trim().to_lowercase()
}

fn gematria(s: &str) -> u32 {
    let value = |c: char| match c {
        'א' => 1,
        'ב' => 2,
        'ג' => 3,
        'ד' => 4,
        'ה' => 5,
        'ו' => 6,
        'ז' => 7,
        'ח' => 8,
        'ט' => 9,
        'י' => 10,
        'כ' | 'ך' => 20,
        'ל' => 30,
        'מ' | 'ם' => 40,
        'נ' | 'ן' => 50,
        'ס' => 60,
        'ע' => 70,
        'פ' | 'ף' => 80,
        'צ' | 'ץ' => 90,
        'ק' => 100,
        'ר' => 200,
        'ש' => 300,
        'ת' => 400,
        _ => 0,
    };
    s.chars().map(value).sum()
}

fn pad6(n: u32) -> String {
    let mut s = n.to_string();
    while s.len() < 6 {
        s.insert(0, '0');
    }
    s
}

/// A place as it sorts, as the prelude's `_ix_place_key` does: numbers and
/// gematria compared by value, the amud as a second key.
fn place_key(place: &str) -> String {
    let s = place;
    let amud = s.contains(':') || s.contains("ע\"ב") || s.contains("ע״ב") || s.ends_with('b');
    let mut clean = s.to_string();
    for junk in [
        "ע״א", "ע״ב", "ע\"א", "ע\"ב", "דף", ".", ":", "״", "\"", "׳", "'", " ", "a", "b",
    ] {
        clean = clean.replace(junk, "");
    }
    let digits: String = clean
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    let n = if digits.is_empty() {
        gematria(&clean)
    } else {
        digits.parse::<u32>().unwrap_or(0)
    };
    format!("{}{}", pad6(n), if amud { 1 } else { 0 })
}

fn kind_heading(kind: &str) -> &'static str {
    match kind {
        "tanach" => "תנ״ך",
        "mishnah" => "משנה וגמרא",
        "midrash" => "מדרש",
        "rambam" => "רמב״ם",
        "poskim" => "הלכה",
        _ => "שאר המקורות",
    }
}

/// Build the list a collected-list block prints, sorted and grouped as the
/// Typst prelude does it.
/// A topic under collection: its term, its own anchors, and each sub-entry's.
type TopicGroup = (String, Vec<u32>, Vec<(String, Vec<u32>)>);
/// A sefer under collection: its name, order, kind, and the places cited in it.
type SeferGroup = (String, u32, &'static str, Vec<(String, Vec<u32>)>);

#[must_use]
pub fn index_list(kind: &IndexKind, options: &[Opt], marks: &[IndexMark]) -> IndexList {
    let heading_level = if matches!(kind, IndexKind::Places) {
        2
    } else {
        1
    };
    let title = index_title(kind, options);
    let mut items = Vec::new();
    match kind {
        IndexKind::Topics => {
            let mut groups: Vec<TopicGroup> = Vec::new();
            for m in marks.iter().filter(|m| m.class == "ערך") {
                let at = match groups.iter().position(|(term, ..)| *term == m.entry) {
                    Some(i) => i,
                    None => {
                        groups.push((m.entry.clone(), Vec::new(), Vec::new()));
                        groups.len() - 1
                    }
                };
                if m.sub.is_empty() {
                    groups[at].1.push(m.anchor);
                } else {
                    let subs = &mut groups[at].2;
                    match subs.iter().position(|(sub, ..)| *sub == m.sub) {
                        Some(i) => subs[i].1.push(m.anchor),
                        None => subs.push((m.sub.clone(), vec![m.anchor])),
                    }
                }
            }
            groups.sort_by_key(|a| index_sort_key(&a.0));
            for (term, anchors, mut subs) in groups {
                items.push(IndexItem::Entry(IndexEntry {
                    text: term,
                    anchors,
                    indent: 0,
                    bold: true,
                }));
                subs.sort_by_key(|a| index_sort_key(&a.0));
                for (sub, anchors) in subs {
                    items.push(IndexItem::Entry(IndexEntry {
                        text: sub,
                        anchors,
                        indent: 1,
                        bold: false,
                    }));
                }
            }
        }
        IndexKind::Sources => {
            let grouped = !matches!(
                option_value(options, &["קבוצות", "groups"]),
                Some(Value::Bool(false))
            );
            let mut sefarim: Vec<SeferGroup> = Vec::new();
            for m in marks.iter().filter(|m| m.class == "ציון_מקור") {
                let at = match sefarim.iter().position(|(name, ..)| *name == m.sefer) {
                    Some(i) => i,
                    None => {
                        sefarim.push((m.sefer.clone(), m.order, m.kind, Vec::new()));
                        sefarim.len() - 1
                    }
                };
                let places = &mut sefarim[at].3;
                match places.iter().position(|(place, ..)| *place == m.sub) {
                    Some(i) => places[i].1.push(m.anchor),
                    None => places.push((m.sub.clone(), vec![m.anchor])),
                }
            }
            sefarim.sort_by(|a, b| {
                (pad6(a.1), index_sort_key(&a.0)).cmp(&(pad6(b.1), index_sort_key(&b.0)))
            });
            let mut last_kind: Option<&'static str> = None;
            for (name, _order, kind, mut places) in sefarim {
                if grouped && last_kind != Some(kind) {
                    last_kind = Some(kind);
                    items.push(IndexItem::Group(kind_heading(kind).to_string()));
                }
                let bare = places
                    .iter()
                    .find(|(place, ..)| place.is_empty())
                    .map(|(_, anchors)| anchors.clone())
                    .unwrap_or_default();
                items.push(IndexItem::Entry(IndexEntry {
                    text: name,
                    anchors: bare,
                    indent: 0,
                    bold: true,
                }));
                places.retain(|(place, ..)| !place.is_empty());
                places.sort_by_key(|a| place_key(&a.0));
                for (place, anchors) in places {
                    items.push(IndexItem::Entry(IndexEntry {
                        text: place,
                        anchors,
                        indent: 1,
                        bold: false,
                    }));
                }
            }
        }
        IndexKind::Marks(class) => {
            let sort = matches!(
                option_value(options, &["מיון", "sort"]),
                Some(Value::Bool(true))
            );
            let mut entries: Vec<(String, Vec<u32>)> = Vec::new();
            for m in marks.iter().filter(|m| m.class == class.as_str()) {
                if m.entry.is_empty() {
                    continue;
                }
                match entries.iter().position(|(entry, ..)| *entry == m.entry) {
                    Some(i) => entries[i].1.push(m.anchor),
                    None => entries.push((m.entry.clone(), vec![m.anchor])),
                }
            }
            if sort {
                entries.sort_by_key(|a| index_sort_key(&a.0));
            }
            for (text, anchors) in entries {
                items.push(IndexItem::Entry(IndexEntry {
                    text,
                    anchors,
                    indent: 0,
                    bold: false,
                }));
            }
        }
        IndexKind::Places => {
            let mut seen: Vec<String> = Vec::new();
            for m in marks.iter().filter(|m| m.class == "מראה_מקום") {
                let key = m.reference.clone().unwrap_or_default();
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                items.push(IndexItem::Entry(IndexEntry {
                    text: m.printed.clone(),
                    anchors: vec![m.anchor],
                    indent: 0,
                    bold: false,
                }));
            }
        }
    }
    IndexList {
        title,
        heading_level,
        items,
    }
}

/// Whether the document uses an index in any form, so LaTeX can define one.
#[must_use]
pub fn has_index(flow: &Flow) -> bool {
    let mut found = false;
    has_index_flow(flow, &mut found);
    found || !collect_index_marks(flow).is_empty()
}

fn has_index_flow(flow: &Flow, found: &mut bool) {
    for block in &flow.blocks {
        if *found {
            return;
        }
        match &block.kind {
            BlockKind::Index(_) => *found = true,
            BlockKind::Paragraph(inlines) => has_index_inlines(inlines, found),
            BlockKind::Heading(h) => has_index_inlines(&h.body, found),
            BlockKind::List(l) => {
                for entry in &l.items {
                    match entry {
                        ListEntry::Item(item) => has_index_flow(item, found),
                        ListEntry::Other(inline) => {
                            has_index_inlines(std::slice::from_ref(inline), found)
                        }
                    }
                }
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        has_index_flow(&cell.body, found);
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    has_index_flow(left, found);
                }
                if let Some(right) = &p.right {
                    has_index_flow(right, found);
                }
            }
            _ => {}
        }
    }
}

fn has_index_inlines(inlines: &[Inline], found: &mut bool) {
    for inline in inlines {
        if *found {
            return;
        }
        match inline {
            Inline::Marked(m) => has_index_inlines(&m.body, found),
            Inline::Note(n) => has_index_flow(&n.body, found),
            Inline::Call(c) if mark_record(c).is_some() => *found = true,
            _ => {}
        }
    }
}

/// A key as makeindex takes it: its special characters quoted.
#[must_use]
pub fn makeindex_quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '!' | '@' | '|' | '"' | '\\') {
            out.push('"');
        }
        out.push(c);
    }
    out
}

/// An index mark as a native TeX index registers it: the entry as it prints,
/// and the sub-entry it stands under (`#ערך("שבת", תת: "מלאכת בורר")`).
///
/// The two are kept apart here and joined by each writer with its own
/// engine's separator — makeindex's `!` in LaTeX, ConTeXt's `+` — because the
/// separator is the index's syntax and not part of either term's text: a
/// quoted `!` in the middle of one flattened key is a literal `!` printed in
/// the entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexKey {
    pub entry: String,
    /// Empty when the mark stands on its own.
    pub sub: String,
}

/// The key an index mark is registered under in a native TeX index.
#[must_use]
pub fn mark_index_key(call: &Call) -> Option<IndexKey> {
    let record = mark_record(call)?;
    let (entry, sub) = if record.class == "ערך" {
        (record.entry, record.sub)
    } else if record.class == "ציון_מקור" {
        (record.sefer, record.sub)
    } else {
        (record.entry, String::new())
    };
    Some(IndexKey { entry, sub })
}

/// The deepest heading level a flow contains, at least 1. A package writer
/// defines a heading style for every level up to this one, so a document
/// nested deeper than Word's or ODF's stock six keeps every level (#484).
pub(crate) fn max_heading_level(flow: &Flow) -> u32 {
    heading_levels(flow).last().copied().unwrap_or(1)
}

/// Every heading level a flow actually uses. A writer that needs a style per
/// level defines these (plus the stock six) rather than one for every level
/// up to the deepest, which made a single deep heading write thousands of
/// unused styles.
pub(crate) fn heading_levels(flow: &Flow) -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    collect_heading_levels(flow, &mut out);
    out
}

fn collect_heading_levels(flow: &Flow, out: &mut BTreeSet<u32>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Heading(h) => {
                out.insert(h.level.max(1));
            }
            BlockKind::Paragraph(inlines) => collect_inline_heading_levels(inlines, out),
            BlockKind::List(list) => {
                for entry in &list.items {
                    if let ListEntry::Item(item) = entry {
                        collect_heading_levels(item, out);
                    }
                }
            }
            BlockKind::Table(table) => {
                for row in &table.rows {
                    for cell in row {
                        collect_heading_levels(&cell.body, out);
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    collect_heading_levels(left, out);
                }
                if let Some(right) = &p.right {
                    collect_heading_levels(right, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_inline_heading_levels(inlines: &[Inline], out: &mut BTreeSet<u32>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => collect_inline_heading_levels(&m.body, out),
            Inline::Note(n) => collect_heading_levels(&n.body, out),
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for value in &args.positional {
                        collect_value_heading_levels(value, out);
                    }
                    for opt in &args.named {
                        collect_value_heading_levels(&opt.value, out);
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_value_heading_levels(value: &Value, out: &mut BTreeSet<u32>) {
    match value {
        Value::Content(flow) => collect_heading_levels(flow, out),
        Value::Inline(inline) => {
            collect_inline_heading_levels(std::slice::from_ref(inline), out);
        }
        Value::List(items) => {
            for item in items {
                collect_value_heading_levels(item, out);
            }
        }
        Value::Map(pairs) => {
            for (_, v) in pairs {
                collect_value_heading_levels(v, out);
            }
        }
        _ => {}
    }
}

fn walk_channels(flow: &Flow, out: &mut HashMap<String, Option<Placement>>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Channel(super::ChannelDecl {
                name, placement, ..
            }) => {
                out.insert(name.clone(), *placement);
            }
            BlockKind::Paragraph(inlines) => walk_inline_channels(inlines, out),
            BlockKind::Heading(h) => walk_inline_channels(&h.body, out),
            BlockKind::List(l) => {
                for entry in &l.items {
                    if let ListEntry::Item(item) = entry {
                        walk_channels(item, out);
                    }
                }
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        walk_channels(&cell.body, out);
                    }
                }
            }
            _ => {}
        }
    }
}

fn walk_inline_channels(inlines: &[Inline], out: &mut HashMap<String, Option<Placement>>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => walk_inline_channels(&m.body, out),
            Inline::Note(n) => walk_channels(&n.body, out),
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for value in &args.positional {
                        if let Value::Content(flow) = value {
                            walk_channels(flow, out);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

pub fn lang_tag(lang: &str) -> &str {
    match lang {
        "he" | "he-IL" => "he-IL",
        "en" | "en-US" => "en-US",
        other => other,
    }
}

/// Whether the image is one of the document's assets, and its bytes — or the
/// `[name]` text kept in its place and the warning that says why.
pub fn image_asset<'a>(
    assets: &'a crate::assets::Assets,
    image: &Image,
    warned: &mut HashSet<String>,
    warnings: &mut Vec<Warning>,
    line: Option<usize>,
) -> Result<&'a crate::assets::Asset, String> {
    let Some(asset) = assets.files.iter().find(|a| a.name == image.asset) else {
        push_warning(
            warned,
            warnings,
            line,
            "image",
            format!(
                "\"{}\" is not among the document's assets — its name is kept as text",
                image.asset
            ),
        );
        return Err(format!("[{}]", image.asset));
    };
    if image_kind(&asset.bytes).is_none() {
        push_warning(
            warned,
            warnings,
            line,
            "image",
            format!(
                "\"{}\" is not an image format this export can hold — its name is kept as text",
                image.asset
            ),
        );
        return Err(format!("[{}]", image.asset));
    }
    Ok(asset)
}

/// The page's text width and height in centimetres, and margins after the RTL
/// inner/outer swap, as both ODT and EPUB describe the page.
pub fn page_box(cfg: &DocConfig) -> (f64, f64, f64, f64, f64, f64) {
    let (page_w, page_h) = crate::geometry::sheet_cm_of(cfg);
    let top = cfg.margin_top_cm.unwrap_or(cfg.margin_cm);
    let bottom = cfg.margin_bottom_cm.unwrap_or(cfg.margin_cm);
    let inner = cfg.margin_inner_cm.unwrap_or(cfg.margin_cm);
    let outer = cfg.margin_outer_cm.unwrap_or(cfg.margin_cm);
    let (left, right) = if cfg.dir != "ltr" {
        (outer, inner)
    } else {
        (inner, outer)
    };
    let gutter = cfg.gutter_cm.max(0.0);
    (page_w, page_h, top, bottom, left + gutter, right)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_list_collects_one_class_and_a_place_list_dedupes_by_ref() {
        let flow = super::super::lower(
            "#גמרא(\"ברכות\", \"ב.\")\n\n#גמרא(\"שבת\", \"ג.\")\n\n#מראה_מקום([ברכות ב.], מקור: \"girsa:bavli/berakhot/2a:1\")\n",
        );
        let marks = collect_index_marks(&flow);
        let list = index_list(&IndexKind::Marks("גמרא".to_string()), &[], &marks);
        assert_eq!(list.title.as_deref(), Some("מראי המקומות בגמרא"));
        let entries: Vec<(&str, Vec<u32>)> = list
            .items
            .iter()
            .filter_map(|item| match item {
                IndexItem::Entry(entry) => Some((entry.text.as_str(), entry.anchors.clone())),
                IndexItem::Group(_) => None,
            })
            .collect();
        assert_eq!(
            entries,
            vec![("ברכות ב.", vec![1u32]), ("שבת ג.", vec![2u32])]
        );

        let places = index_list(&IndexKind::Places, &[], &marks);
        assert_eq!(places.title, None);
        assert_eq!(places.items.len(), 1);
        match &places.items[0] {
            IndexItem::Entry(entry) => {
                assert_eq!(entry.text, "ברכות ב.");
                assert_eq!(entry.anchors, vec![3]);
            }
            IndexItem::Group(_) => panic!("a place list has no group heading"),
        }
    }

    #[test]
    fn marks_inside_notes_notes_on_notes_and_table_cells_are_collected() {
        let flow = super::super::lower(
            "#ערך(\"ראשון\")[א]\n\n#הערה[בפנים #ערך(\"שני\")[ב]#הערה_על_הערה[עמוק #ערך(\"שלישי\")[ג]]]\n\n#טבלה(עמודות: 1, תא[#ערך(\"רביעי\")[ד]])\n",
        );
        let marks = collect_index_marks(&flow);
        let names: Vec<&str> = marks.iter().map(|m| m.entry.as_str()).collect();
        assert_eq!(names, vec!["ראשון", "שני", "שלישי", "רביעי"]);
        let anchors: Vec<u32> = marks.iter().map(|m| m.anchor).collect();
        assert_eq!(anchors, vec![1, 2, 3, 4]);
    }

    #[test]
    fn a_heading_inside_a_box_is_listed_in_the_contents() {
        let flow =
            super::super::lower("#כותרת1[ראשון]\n\n#תיבה[#כותרת2[בפנים]]\n\n#כותרת1[אחרון]\n");
        let entries = contents_entries(&flow);
        let rows: Vec<(&str, u32, u32)> = entries
            .iter()
            .map(|e| (e.text.as_str(), e.level, e.index))
            .collect();
        assert_eq!(
            rows,
            vec![("ראשון", 1, 1), ("בפנים", 2, 2), ("אחרון", 1, 3)]
        );
    }
}
