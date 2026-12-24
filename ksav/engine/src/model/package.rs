//! What the package-shaped writers share: the zip, the escapes and the reads
//! of the model that more than one of them asks for.
//!
//! `model/docx.rs` carries its own copy of the zip writer and the small value
//! helpers (it was written first, and lifting them out is a change that belongs
//! with a build of that module). The ODT and EPUB writers added beside it read
//! them from here, so the three packages are built by the same deflate and the
//! same CRC rather than by three that agree only by inspection.

use std::collections::{HashMap, HashSet};
use std::io::Write;

use super::{
    BlockKind, Call, Command, Flow, Heading, Image, Inline, List, ListEntry, Measure, Opt,
    Placement, Unit, Value,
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
            BlockKind::ShowRegion(_) | BlockKind::Contents(_) => {}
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
            _ => {}
        }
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

/// The deepest heading level a flow contains, at least 1. A package writer
/// defines a heading style for every level up to this one, so a document
/// nested deeper than Word's or ODF's stock six keeps every level (#484).
pub(crate) fn max_heading_level(flow: &Flow) -> u32 {
    let mut max = 1;
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Heading(h) => max = max.max(h.level.max(1)),
            BlockKind::Paragraph(inlines) => max = max.max(max_inline_heading(inlines)),
            BlockKind::List(list) => {
                for entry in &list.items {
                    if let ListEntry::Item(item) = entry {
                        max = max.max(max_heading_level(item));
                    }
                }
            }
            BlockKind::Table(table) => {
                for row in &table.rows {
                    for cell in row {
                        max = max.max(max_heading_level(&cell.body));
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    max = max.max(max_heading_level(left));
                }
                if let Some(right) = &p.right {
                    max = max.max(max_heading_level(right));
                }
            }
            _ => {}
        }
    }
    max
}

fn max_inline_heading(inlines: &[Inline]) -> u32 {
    let mut max = 1;
    for inline in inlines {
        match inline {
            Inline::Marked(m) => max = max.max(max_inline_heading(&m.body)),
            Inline::Note(n) => max = max.max(max_heading_level(&n.body)),
            _ => {}
        }
    }
    max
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
