//! The model, written as an OpenDocument text (`.odt`).
//!
//! Same tree as [`super::docx`], [`super::typst`], [`super::latex`] and
//! [`super::context`]: paragraphs, headings, marks, the three list kinds, tables,
//! footnotes, images, anchors and references, page setup and RTL/Hebrew
//! direction. It writes the zip ODT readers open — `mimetype` first and stored,
//! `content.xml`, `styles.xml`, `meta.xml`, `META-INF/manifest.xml` and any
//! `Pictures/` — and it writes the warnings for the constructs ODF has no
//! equivalent for, the same feature names the Word package reports.

use std::collections::{HashMap, HashSet};

use super::package::{
    self, align_option, escape_attr, escape_text, has_visible, image_asset, image_kind, image_size,
    list_start, measure_cm, measure_option, para_shape, single_call, ParaShape, Warning, ZipEntry,
};
use super::{
    Block, BlockKind, Call, Cell, Command, Contents, Document, Flow, Heading, Image, Index, Inline,
    List, ListEntry, ListKind, Mark, Marked, Note, Placement, Table, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// An `.odt` package and the list of things ODF could not be told about.
pub type Exported = package::Exported;

/// Write a document as an OpenDocument text (`.odt`).
#[must_use]
pub fn export(doc: &Document, assets: &Assets) -> Exported {
    let mut x = Exporter {
        doc,
        cfg: &doc.setup,
        assets,
        out: String::new(),
        auto_styles: Vec::new(),
        highlight_styles: HashMap::new(),
        heading_styles: HashMap::new(),
        media: Vec::new(),
        media_by_name: HashMap::new(),
        next_media: 0,
        next_frame: 0,
        bookmarks: HashMap::new(),
        next_bookmark: 0,
        footnote_count: 0,
        note_stack: Vec::new(),
        last_space: false,
        table_count: 0,
        warnings: Vec::new(),
        warned: HashSet::new(),
        current_line: None,
        channels: package::channel_placements(&doc.body),
        toc_entries: package::contents_entries(&doc.body),
        next_heading: 0,
        index_marks: package::collect_index_marks(&doc.body),
        next_mark: 0,
        anchor_numbers: package::anchor_numbers(&doc.body),
    };
    x.write_flow(&doc.body);
    x.finish()
}

struct Exporter<'a> {
    doc: &'a Document,
    cfg: &'a DocConfig,
    assets: &'a Assets,
    out: String,
    auto_styles: Vec<String>,
    highlight_styles: HashMap<String, String>,
    /// Heading styles with an alignment of their own, by level and side.
    heading_styles: HashMap<String, String>,
    media: Vec<Media>,
    media_by_name: HashMap<String, usize>,
    next_media: u32,
    next_frame: u32,
    bookmarks: HashMap<String, u32>,
    next_bookmark: u32,
    footnote_count: u32,
    /// The notes whose text is open right now, outermost first. ODF has no
    /// note inside a note, so a note written inside one is kept as a numbered
    /// child note gathered under its parent (see
    /// [`Exporter::write_child_note`]); the stack carries each open note's
    /// label and the child notes gathered under it.
    note_stack: Vec<NoteFrame>,
    /// Whether the last character written in this paragraph is a literal space
    /// that a following space would collapse into. ODF collapses white space
    /// across inline elements too, so the flag is not cleared by a span's tags.
    last_space: bool,
    table_count: u32,
    warnings: Vec<Warning>,
    warned: HashSet<String>,
    current_line: Option<usize>,
    channels: HashMap<String, Option<Placement>>,
    toc_entries: Vec<package::ContentsEntry>,
    next_heading: u32,
    index_marks: Vec<package::IndexMark>,
    next_mark: u32,
    anchor_numbers: HashMap<String, u32>,
}

/// One open note: its label (`1`, `1.1`, `1.1.1`) and the child notes
/// gathered under it.
struct NoteFrame {
    label: String,
    next_child: u32,
    gathered: Vec<String>,
}

#[derive(Debug, Clone)]
struct Media {
    file_name: String,
    ext: &'static str,
    media_type: &'static str,
    width_px: f64,
    height_px: f64,
    bytes: Vec<u8>,
}

impl Exporter<'_> {
    fn rtl_doc(&self) -> bool {
        self.cfg.dir != "ltr"
    }

    fn warn(&mut self, feature: &str, detail: String) {
        package::push_warning(
            &mut self.warned,
            &mut self.warnings,
            self.current_line,
            feature,
            detail,
        );
    }

    fn default_align(&self) -> &'static str {
        let named = crate::sanitize_text_align(&self.cfg.text_align);
        if !named.is_empty() {
            return match named.as_str() {
                "right" => "right",
                "center" => "center",
                "left" => "left",
                _ => "justify",
            };
        }
        if self.cfg.justify {
            "justify"
        } else if self.rtl_doc() {
            "right"
        } else {
            "left"
        }
    }

    fn write_flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            self.write_block(block, 0);
        }
    }

    fn write_block(&mut self, block: &Block, level: u32) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.write_paragraph_block(inlines),
            BlockKind::Heading(h) => self.write_heading(h, false),
            BlockKind::Contents(c) => self.write_contents(c),
            BlockKind::Index(i) => self.write_index(i),
            BlockKind::List(l) => self.write_list(l, level),
            BlockKind::Table(t) => self.write_table(t),
            BlockKind::Channel(_) | BlockKind::Region(_) | BlockKind::Define(_) => {}
            BlockKind::ShowRegion(show) => {
                self.warn(
                    "region shown",
                    format!(
                        "region \"{}\" has no ODT equivalent — its notes are kept as footnotes where they were written",
                        show.name
                    ),
                );
            }
            BlockKind::Anchor(a) => {
                let id = self.bookmark_id(&a.name);
                self.out
                    .push_str("<text:p><text:bookmark text:name=\"ksav_ref_");
                self.out.push_str(&id.to_string());
                self.out.push_str("\"/></text:p>");
            }
            BlockKind::Parallel(p) => {
                self.warn(
                    "parallel text",
                    format!(
                        "a parallel text in {} has no ODT equivalent — both sides are kept one after the other",
                        p.layout.hebrew()
                    ),
                );
                let (left, right) = super::parallel::sides(p);
                self.write_flow(&left);
                self.write_flow(&right);
            }
            BlockKind::Raw(raw) => {
                self.warn("Typst source", super::capability::describe(&raw.why));
                let source = raw.source.clone();
                self.write_paragraph(&[Inline::Text(source)], "Text_20_body");
            }
        }
    }

    fn write_paragraph_block(&mut self, inlines: &[Inline]) {
        match para_shape(inlines) {
            ParaShape::Heading(level, centered) => {
                let Some(call) = single_call(inlines) else {
                    return;
                };
                let level = level.max(1);
                let style = heading_style(level, centered);
                self.last_space = false;
                self.out.push_str(&format!(
                    "<text:h text:style-name=\"{style}\" text:outline-level=\"{level}\">"
                ));
                self.write_call_content(call);
                self.out.push_str("</text:h>");
            }
            ParaShape::Align(align) => {
                let Some(call) = single_call(inlines) else {
                    return;
                };
                let style = align_style(align);
                self.last_space = false;
                self.out
                    .push_str(&format!("<text:p text:style-name=\"{style}\">"));
                self.write_call_content(call);
                self.out.push_str("</text:p>");
            }
            ParaShape::Rule => {
                self.out.push_str("<text:p text:style-name=\"Rule\"/>");
            }
            ParaShape::PageBreak => {
                self.out.push_str("<text:p text:style-name=\"PageBreak\"/>");
            }
            ParaShape::Normal => self.write_paragraph(inlines, "Text_20_body"),
        }
    }

    fn write_paragraph(&mut self, inlines: &[Inline], style: &str) {
        if style == "Text_20_body" && !has_visible(inlines) {
            return;
        }
        self.last_space = false;
        self.out
            .push_str(&format!("<text:p text:style-name=\"{style}\">"));
        self.write_inlines(inlines);
        self.out.push_str("</text:p>");
    }

    fn write_heading(&mut self, h: &Heading, centered: bool) {
        let level = h.level.max(1);
        // `#כותרת1(יישור: …)` asks for a heading on another side of the page.
        let style = match align_option(&h.options) {
            Some(align) => self.heading_align_style(level, align),
            None => heading_style(level, centered),
        };
        self.next_heading += 1;
        let bookmark = format!("ksav_toc_{}", self.next_heading);
        self.last_space = false;
        self.out.push_str(&format!(
            "<text:h text:style-name=\"{style}\" text:outline-level=\"{level}\">"
        ));
        self.out
            .push_str(&format!("<text:bookmark text:name=\"{bookmark}\"/>"));
        self.write_inlines(&h.body);
        self.out.push_str("</text:h>");
    }

    /// A collected list: its title, group headings, and one entry per line,
    /// each entry linked to the bookmarks on the marks it collects.
    fn write_index(&mut self, index: &Index) {
        let marks = self.index_marks.clone();
        let list = package::index_list(&index.kind, &index.options, &marks);
        if list.is_empty() {
            return;
        }
        if let Some(title) = &list.title {
            let level = list.heading_level.max(1);
            let style = heading_style(level, false);
            self.last_space = false;
            self.out.push_str(&format!(
                "<text:h text:style-name=\"{style}\" text:outline-level=\"{level}\">"
            ));
            self.out.push_str(&escape_text(title));
            self.out.push_str("</text:h>");
        }
        for item in &list.items {
            self.last_space = false;
            self.out
                .push_str("<text:p text:style-name=\"Text_20_body\">");
            match item {
                package::IndexItem::Group(text) => {
                    self.out.push_str("<text:span text:style-name=\"Strong\">");
                    self.out.push_str(&escape_text(text));
                    self.out.push_str("</text:span>");
                }
                package::IndexItem::Entry(entry) => {
                    if entry.indent > 0 {
                        let spaces = "  ".repeat(usize::from(entry.indent).min(4));
                        self.out.push_str(&escape_text(&spaces));
                    }
                    if !entry.text.is_empty() {
                        if entry.bold {
                            self.out.push_str("<text:span text:style-name=\"Strong\">");
                            self.out.push_str(&escape_text(&entry.text));
                            self.out.push_str("</text:span>");
                        } else {
                            self.out.push_str(&escape_text(&entry.text));
                        }
                    }
                    for (i, anchor) in entry.anchors.iter().enumerate() {
                        if !entry.text.is_empty() || i > 0 {
                            self.out.push(' ');
                        }
                        let key = format!("ksav_idx_{anchor}");
                        let id = self.bookmark_id(&key);
                        self.out.push_str(&format!(
                            "<text:a xlink:type=\"simple\" xlink:href=\"#ksav_ref_{id}\">{}</text:a>",
                            i + 1
                        ));
                    }
                }
            }
            self.out.push_str("</text:p>");
        }
    }

    /// A real ODF table of contents: every heading, each entry linked to the
    /// bookmark on its heading.
    fn write_contents(&mut self, contents: &Contents) {
        let depth = package::contents_depth(&contents.options);
        let entries: Vec<package::ContentsEntry> = self
            .toc_entries
            .iter()
            .filter(|entry| depth.is_none_or(|d| entry.level <= d))
            .cloned()
            .collect();
        let title =
            package::contents_title(&contents.options, crate::config::effective_lang(self.cfg));
        let outline_level = entries.iter().map(|e| e.level).max().unwrap_or(1).max(1);
        self.out.push_str(&format!(
            "<text:table-of-content text:name=\"Contents\"><text:table-of-content-source text:outline-level=\"{outline_level}\">"
        ));
        if let Some(title) = &title {
            self.out.push_str(&format!(
                "<text:index-title-template text:style-name=\"Heading_20_1\">{}</text:index-title-template>",
                escape_text(title)
            ));
        }
        self.out
            .push_str("</text:table-of-content-source><text:index-body>");
        if let Some(title) = &title {
            self.out.push_str(&format!(
                "<text:index-title text:name=\"Contents_Head\"><text:p text:style-name=\"Heading_20_1\">{}</text:p></text:index-title>",
                escape_text(title)
            ));
        }
        for entry in &entries {
            self.out
                .push_str("<text:p text:style-name=\"Text_20_body\">");
            self.out.push_str(&format!(
                "<text:a xlink:type=\"simple\" xlink:href=\"#ksav_toc_{}\">",
                entry.index
            ));
            self.out.push_str(&escape_text(&entry.text));
            self.out.push_str("</text:a></text:p>");
        }
        self.out
            .push_str("</text:index-body></text:table-of-content>");
    }
}

// ---------------------------------------------------------------- inline nodes

impl Exporter<'_> {
    fn write_inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            self.write_inline(inline, inlines, i);
        }
    }

    fn write_inline(&mut self, inline: &Inline, inlines: &[Inline], i: usize) {
        match inline {
            Inline::Text(t) => self.write_text(t),
            Inline::Space => self.write_text(" "),
            Inline::Quote { double } => {
                let opens = i == 0
                    || match inlines.get(i.wrapping_sub(1)) {
                        Some(Inline::Space) => true,
                        Some(Inline::Text(t)) => t.ends_with(['(', '[', '{', ' ']),
                        _ => false,
                    };
                let mark = match (double, opens) {
                    (true, true) => "“",
                    (true, false) => "”",
                    (false, true) => "‘",
                    (false, false) => "’",
                };
                self.write_text(mark);
            }
            Inline::Comment(_) => {}
            Inline::Marked(m) => self.write_marked(m),
            Inline::Note(n) => self.write_note(n),
            Inline::Anchor(a) => {
                let id = self.bookmark_id(&a.name);
                self.out.push_str("<text:bookmark text:name=\"ksav_ref_");
                self.out.push_str(&id.to_string());
                self.out.push_str("\"/>");
                if let Some(number) = self.anchor_numbers.get(&a.name) {
                    self.write_text(&number.to_string());
                }
            }
            Inline::Reference(r) => {
                let id = self.bookmark_id(&r.name);
                self.out.push_str(
                    "<text:bookmark-ref text:reference-format=\"text\" text:ref-name=\"ksav_ref_",
                );
                self.out.push_str(&id.to_string());
                self.out.push_str("\">");
                let shown = self
                    .anchor_numbers
                    .get(&r.name)
                    .map_or_else(|| "?".to_string(), u32::to_string);
                self.write_text(&shown);
                self.out.push_str("</text:bookmark-ref>");
            }
            Inline::Image(image) => self.write_image(image),
            Inline::Foreign(f) => {
                self.warn(
                    &format!("{} escape block", f.engine.name()),
                    "no ODT equivalent — its source is kept as plain text".to_string(),
                );
                let source = f.source.clone();
                self.write_text(&source);
            }
            Inline::Call(c) => self.write_call(c),
            Inline::Raw(raw) => {
                self.warn("Typst source", super::capability::describe(&raw.why));
                let source = raw.source.clone();
                self.write_text(&source);
            }
        }
    }

    /// A mark is a nested `<text:span>` with a character style, so the marks
    /// compose by nesting: no property set is carried from one to the next.
    fn write_marked(&mut self, m: &Marked) {
        let span_style: Option<String> = match m.mark {
            Mark::Bold | Mark::Strong => Some("Strong".to_string()),
            Mark::Italic | Mark::Emphasis => Some("Emphasis".to_string()),
            Mark::Underline => Some("Underline".to_string()),
            Mark::Strike => Some("Strike".to_string()),
            Mark::Highlight => Some(match super::paint::painted(&m.options) {
                Some(c) => self.highlight_style(&c.hex),
                None => "Highlight".to_string(),
            }),
            Mark::Superscript => Some("Superscript".to_string()),
            Mark::Subscript => Some("Subscript".to_string()),
            Mark::SmallCaps => Some("SmallCaps".to_string()),
        };
        match span_style {
            Some(style) => {
                self.out
                    .push_str(&format!("<text:span text:style-name=\"{style}\">"));
                self.write_inlines(&m.body);
                self.out.push_str("</text:span>");
            }
            None => self.write_inlines(&m.body),
        }
    }

    /// A paragraph style that is `Heading N` with `fo:text-align` on it, kept
    /// in the content file's automatic styles because the level's own style
    /// lives in `styles.xml`.
    fn heading_align_style(&mut self, level: u32, align: &str) -> String {
        let key = format!("{level}-{align}");
        if let Some(name) = self.heading_styles.get(&key) {
            return name.clone();
        }
        let side = match align {
            "center" => "Center",
            "right" => "Right",
            _ => "Left",
        };
        let name = format!("HeadingAlign{level}{side}");
        self.auto_styles.push(format!(
            "<style:style style:name=\"{name}\" style:family=\"paragraph\" style:parent-style-name=\"Heading_20_{level}\"><style:paragraph-properties fo:text-align=\"{align}\"/></style:style>"
        ));
        self.heading_styles.insert(key, name.clone());
        name
    }

    fn highlight_style(&mut self, hex: &str) -> String {
        let key = hex.to_ascii_uppercase();
        if let Some(name) = self.highlight_styles.get(&key) {
            return name.clone();
        }
        let name = format!("Highlight_{key}");
        self.auto_styles.push(format!(
            "<style:style style:name=\"{name}\" style:family=\"text\"><style:text-properties fo:background-color=\"#{key}\"/></style:style>"
        ));
        self.highlight_styles.insert(key, name.clone());
        name
    }

    fn write_call(&mut self, call: &Call) {
        if package::is_index_mark(call) {
            self.next_mark += 1;
            let key = format!("ksav_idx_{}", self.next_mark);
            let id = self.bookmark_id(&key);
            self.out
                .push_str(&format!("<text:bookmark text:name=\"ksav_ref_{id}\"/>"));
        }
        let name = call.command.name();
        match &call.command {
            Command::Vocab("מעבר_שורה") => {
                self.out.push_str("<text:line-break/>");
                return;
            }
            Command::Vocab("מעבר_עמוד") => {
                self.out.push_str("<text:soft-page-break/>");
                return;
            }
            Command::Vocab(n)
                if super::heading::is_settings(n)
                    || n.starts_with("הגדרות_")
                    || *n == "התחל_מספור"
                    || *n == "המשך_מספור" =>
            {
                return;
            }
            Command::Vocab("מרכז" | "ימין" | "שמאל" | "שער" | "תת_שער") => {
                self.write_call_content(call);
                return;
            }
            _ => {}
        }
        match &call.command {
            Command::Own(_) => self.warn(
                &format!("#{name}"),
                "the document's own command has no ODT equivalent — its text is kept".to_string(),
            ),
            Command::Vocab(_) => self.warn(
                &format!("#{name}"),
                "no ODT equivalent — its text is kept".to_string(),
            ),
        }
        self.write_call_content(call);
    }

    fn write_call_content(&mut self, call: &Call) {
        let Some(args) = &call.args else {
            return;
        };
        if let Some(text) = package::mark_printed(call) {
            self.write_text(&text);
            return;
        }
        let mut wrote = false;
        for value in &args.positional {
            match value {
                Value::Content(flow) => {
                    self.write_flow_inline(flow);
                    wrote = true;
                }
                Value::Inline(inline) => {
                    self.write_inline(inline, &[], 0);
                    wrote = true;
                }
                _ => {}
            }
        }
        if !wrote {
            for value in &args.positional {
                match value {
                    Value::Str(s) => {
                        self.write_text(s);
                        return;
                    }
                    Value::Int(n) => {
                        let n = n.to_string();
                        self.write_text(&n);
                        return;
                    }
                    _ => {}
                }
            }
        }
    }

    fn write_flow_inline(&mut self, flow: &Flow) {
        for (i, block) in flow.blocks.iter().enumerate() {
            if i > 0 {
                self.out.push_str("<text:line-break/>");
            }
            match &block.kind {
                BlockKind::Paragraph(inlines) => self.write_inlines(inlines),
                BlockKind::Heading(h) => {
                    self.next_heading += 1;
                    let bookmark = format!("ksav_toc_{}", self.next_heading);
                    self.out
                        .push_str(&format!("<text:bookmark text:name=\"{bookmark}\"/>"));
                    self.write_inlines(&h.body);
                }
                BlockKind::Contents(_) | BlockKind::Index(_) => {}
                BlockKind::List(l) => {
                    for (j, entry) in l.items.iter().enumerate() {
                        if j > 0 {
                            self.write_text(" ");
                        }
                        match entry {
                            ListEntry::Item(item) => self.write_flow_inline(item),
                            ListEntry::Other(inline) => self.write_inline(inline, &[], 0),
                        }
                    }
                }
                BlockKind::Table(t) => {
                    for (r, row) in t.rows.iter().enumerate() {
                        if r > 0 {
                            self.out.push_str("<text:line-break/>");
                        }
                        for (c, cell) in row.iter().enumerate() {
                            if c > 0 {
                                self.write_text(" ");
                            }
                            self.write_flow_inline(&cell.body);
                        }
                    }
                }
                BlockKind::Raw(raw) => {
                    self.warn("Typst source", super::capability::describe(&raw.why));
                    let source = raw.source.clone();
                    self.write_text(&source);
                }
                BlockKind::Parallel(p) => {
                    let (left, right) = super::parallel::sides(p);
                    self.write_flow_inline(&left);
                    self.write_text(" ");
                    self.write_flow_inline(&right);
                }
                BlockKind::Anchor(a) => {
                    // A chunk anchor inside an inline flow is still a bookmark.
                    let id = self.bookmark_id(&a.name);
                    self.out.push_str("<text:bookmark text:name=\"ksav_ref_");
                    self.out.push_str(&id.to_string());
                    self.out.push_str("\"/>");
                }
                BlockKind::Channel(_)
                | BlockKind::Region(_)
                | BlockKind::Define(_)
                | BlockKind::ShowRegion(_) => {}
            }
        }
    }

    fn write_text(&mut self, text: &str) {
        for (line_no, line) in text.split('\n').enumerate() {
            if line_no > 0 {
                self.out.push_str("<text:line-break/>");
                self.last_space = false;
            }
            // A `\r` before the `\n` is not a character of the text: XML
            // line-ending normalisation would turn it into a second break.
            let line = line.strip_suffix('\r').unwrap_or(line);
            for (i, segment) in line.split('\t').enumerate() {
                if i > 0 {
                    self.out.push_str("<text:tab/>");
                    self.last_space = false;
                }
                self.write_segment(segment);
            }
        }
    }

    /// ODF collapses white space the way XSL-FO does: a run of spaces becomes
    /// one space unless it is written as `<text:s>`, which is the element a
    /// reader keeps. A single space stays text.
    fn write_segment(&mut self, segment: &str) {
        let mut rest = segment;
        while !rest.is_empty() {
            let spaces = rest.bytes().take_while(|b| *b == b' ').count();
            if spaces == 0 {
                let end = rest.find(' ').unwrap_or(rest.len());
                self.out.push_str(&escape_text(&rest[..end]));
                self.last_space = false;
                rest = &rest[end..];
                continue;
            }
            // A literal space already written (even inside the previous span)
            // collapses with the first of these, so only the extra spaces have
            // to be preserved with `<text:s>`.
            if self.last_space {
                self.out.push_str(&format!("<text:s text:c=\"{spaces}\"/>"));
            } else {
                self.out.push(' ');
                if spaces > 1 {
                    self.out
                        .push_str(&format!("<text:s text:c=\"{}\"/>", spaces - 1));
                }
            }
            self.last_space = true;
            rest = &rest[spaces..];
        }
    }
}

// ---------------------------------------------------------------- lists and tables

impl Exporter<'_> {
    fn write_list(&mut self, list: &List, level: u32) {
        let style = match list.kind {
            ListKind::Bullet => "L1",
            ListKind::Numbered => "L2",
            ListKind::HebrewNumbered => "L3",
        };
        // A nested list is a list inside a list item, so the nesting is the
        // level: ODF's `<text:list>` has no `text:level` of its own. The one
        // place a starting number can be said is the list's first item.
        let mut start = list_start(list);
        self.out
            .push_str(&format!("<text:list text:style-name=\"{style}\">"));
        for entry in &list.items {
            let opening = match start.take() {
                Some(n) => format!("<text:list-item text:start-value=\"{n}\">"),
                None => "<text:list-item>".to_string(),
            };
            match entry {
                ListEntry::Item(flow) => {
                    self.out.push_str(&opening);
                    if flow.blocks.is_empty() {
                        self.out
                            .push_str("<text:p text:style-name=\"Text_20_body\"/>");
                    } else {
                        for (i, block) in flow.blocks.iter().enumerate() {
                            self.current_line = Some(self.doc.line_of_offset(block.span.from));
                            match &block.kind {
                                BlockKind::List(nested) => self.write_list(nested, level + 1),
                                BlockKind::Paragraph(inlines) if i == 0 => {
                                    self.write_paragraph(inlines, "Text_20_body")
                                }
                                _ => self.write_block(block, level + 1),
                            }
                        }
                    }
                    self.out.push_str("</text:list-item>");
                }
                ListEntry::Other(inline) => {
                    self.out.push_str(&opening);
                    let inline = inline.clone();
                    self.write_paragraph(std::slice::from_ref(&inline), "Text_20_body");
                    self.out.push_str("</text:list-item>");
                }
            }
        }
        self.out.push_str("</text:list>");
    }

    fn write_table(&mut self, table: &Table) {
        self.table_count += 1;
        let name = format!("Table{}", self.table_count);
        let columns = table.columns.max(1);
        self.out.push_str(&format!(
            "<table:table table:name=\"{name}\" table:style-name=\"Table1\">\
             <table:table-column table:style-name=\"TableCol\" table:number-columns-repeated=\"{columns}\"/>"
        ));
        // `table:table-header-rows` may hold only the rows a table starts with:
        // a header row written after a data row is an ordinary row whose header
        // cells keep the header style.
        let mut in_header = false;
        let mut seen_data_row = false;
        for row in &table.rows {
            let is_header = !seen_data_row && row.iter().any(|c| c.header);
            if is_header && !in_header {
                self.out.push_str("<table:table-header-rows>");
                in_header = true;
            } else if !is_header && in_header {
                self.out.push_str("</table:table-header-rows>");
                in_header = false;
            }
            if !is_header {
                seen_data_row = true;
            }
            self.out.push_str("<table:table-row>");
            for cell in row {
                self.write_cell(cell);
            }
            self.out.push_str("</table:table-row>");
        }
        if in_header {
            self.out.push_str("</table:table-header-rows>");
        }
        self.out.push_str("</table:table>");
    }

    fn write_cell(&mut self, cell: &Cell) {
        let span = cell.span.max(1);
        let style = if cell.header {
            "HeaderCell"
        } else {
            "TableCell"
        };
        self.out.push_str(&format!(
            "<table:table-cell table:style-name=\"{style}\" office:value-type=\"string\""
        ));
        if span > 1 {
            self.out
                .push_str(&format!(" table:number-columns-spanned=\"{span}\""));
        }
        self.out.push('>');
        let before = self.out.len();
        self.write_flow(&cell.body);
        if self.out.len() == before
            || self.out.ends_with("</table:table>")
            || self.out.ends_with("</text:list>")
        {
            self.out
                .push_str("<text:p text:style-name=\"Text_20_body\"/>");
        }
        self.out.push_str("</table:table-cell>");
        for _ in 1..span {
            self.out.push_str("<table:covered-table-cell/>");
        }
    }
}

// ---------------------------------------------------------------- notes, images

impl Exporter<'_> {
    fn write_note(&mut self, note: &Note) {
        if !self.note_stack.is_empty() {
            self.write_child_note(note);
            return;
        }
        self.warn_note_destination(note);
        self.footnote_count += 1;
        let id = self.footnote_count;
        self.out.push_str(&format!(
            "<text:note text:id=\"ftn{id}\" text:note-class=\"footnote\">\
             <text:note-citation>{id}</text:note-citation><text:note-body>"
        ));
        self.note_stack.push(NoteFrame {
            label: id.to_string(),
            next_child: 0,
            gathered: Vec::new(),
        });
        let body = &note.body;
        // The note's own blocks are ordinary ODF blocks inside note-body.
        for block in &body.blocks {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            self.write_block(block, 0);
        }
        // The notes written inside this one are gathered under it, in the
        // order their markers appeared.
        if let Some(frame) = self.note_stack.pop() {
            for child in frame.gathered {
                self.out.push_str(&child);
            }
        }
        if self.out.ends_with("<text:note-body>") {
            self.out
                .push_str("<text:p text:style-name=\"Text_20_body\"/>");
        }
        self.out.push_str("</text:note-body></text:note>");
    }

    /// A note inside a note. ODF footnotes do not nest, so the note is kept
    /// as the next child note of the note it was written in: numbered
    /// `parent.n` (a series of its own per parent, `1.1`, `1.1.1`, at any
    /// depth), marked at the place it was written by a superscript link to
    /// the child's bookmark, and its text gathered under the parent's note
    /// body with a link back to that marker.
    fn write_child_note(&mut self, note: &Note) {
        self.warn(
            "nested note",
            "a note inside a note has no ODT footnote form — kept as a numbered child note gathered under its parent, with a two-way link"
                .to_string(),
        );
        let (parent_label, number) = match self.note_stack.last_mut() {
            Some(frame) => {
                frame.next_child += 1;
                (frame.label.clone(), frame.next_child)
            }
            None => return,
        };
        let label = format!("{parent_label}.{number}");
        let key = label.replace('.', "_");
        let marker_bookmark = format!("ksav_note_ref_{key}");
        let body_bookmark = format!("ksav_note_{key}");
        let _ = self.bookmark_id(&marker_bookmark);
        let _ = self.bookmark_id(&body_bookmark);
        // The marker stays where the note was written, and links to the
        // child's text below.
        self.last_space = false;
        self.out.push_str(&format!(
            "<text:bookmark text:name=\"{marker_bookmark}\"/>\
             <text:a xlink:type=\"simple\" xlink:href=\"#{body_bookmark}\">\
             <text:span text:style-name=\"Superscript\">{label}</text:span></text:a>"
        ));
        let outer = std::mem::take(&mut self.out);
        self.note_stack.push(NoteFrame {
            label: label.clone(),
            next_child: 0,
            gathered: Vec::new(),
        });
        // The child's text opens with a paragraph holding its bookmark and a
        // marker linking back to where it was written.
        self.last_space = false;
        self.out.push_str(&format!(
            "<text:p text:style-name=\"Text_20_body\">\
             <text:bookmark text:name=\"{body_bookmark}\"/>\
             <text:a xlink:type=\"simple\" xlink:href=\"#{marker_bookmark}\">\
             <text:span text:style-name=\"Superscript\">{label}</text:span></text:a><text:s/></text:p>"
        ));
        for block in &note.body.blocks {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            self.write_block(block, 0);
        }
        if let Some(frame) = self.note_stack.pop() {
            for child in frame.gathered {
                self.out.push_str(&child);
            }
        }
        let body = std::mem::replace(&mut self.out, outer);
        if let Some(frame) = self.note_stack.last_mut() {
            frame.gathered.push(body);
        }
    }

    fn warn_note_destination(&mut self, note: &Note) {
        if let Some(region) = &note.region {
            self.warn(
                "region note",
                format!("a note in region \"{region}\" has no ODT equivalent — kept as a footnote"),
            );
            return;
        }
        if let Some(channel) = &note.channel {
            let placed = self
                .channels
                .get(channel)
                .copied()
                .flatten()
                .filter(|placement| *placement != Placement::Foot)
                .map(Placement::hebrew);
            if let Some(placed) = placed {
                self.warn(
                    "note channel",
                    format!("channel \"{channel}\" is placed {placed} — kept as a footnote"),
                );
            }
        }
    }

    fn bookmark_id(&mut self, name: &str) -> u32 {
        if let Some(&id) = self.bookmarks.get(name) {
            return id;
        }
        self.next_bookmark += 1;
        let id = self.next_bookmark;
        self.bookmarks.insert(name.to_string(), id);
        id
    }

    fn write_image(&mut self, image: &Image) {
        let asset = match image_asset(
            self.assets,
            image,
            &mut self.warned,
            &mut self.warnings,
            self.current_line,
        ) {
            Ok(asset) => asset,
            Err(shown) => {
                self.write_text(&shown);
                return;
            }
        };
        let (ext, media_type) = image_kind(&asset.bytes).expect("image_asset checked the kind");
        let index = if let Some(&i) = self.media_by_name.get(&image.asset) {
            i
        } else {
            self.next_media += 1;
            let (width_px, height_px) = image_size(&asset.bytes).unwrap_or((100.0, 100.0));
            let file_name = format!("image{}.{ext}", self.next_media);
            self.media.push(Media {
                file_name,
                ext,
                media_type,
                width_px,
                height_px,
                bytes: asset.bytes.as_ref().clone(),
            });
            let i = self.media.len() - 1;
            self.media_by_name.insert(image.asset.clone(), i);
            i
        };
        let (file_name, width_px, height_px) = {
            let m = &self.media[index];
            (m.file_name.clone(), m.width_px, m.height_px)
        };
        let (w_cm, h_cm) = self.image_extent_cm(image, width_px, height_px);
        self.next_frame += 1;
        let frame_id = self.next_frame;
        let alt = escape_attr(&image.asset);
        self.out.push_str(&format!(
            "<draw:frame draw:name=\"Image{frame_id}\" text:anchor-type=\"as-char\" \
             svg:width=\"{w_cm:.3}cm\" svg:height=\"{h_cm:.3}cm\">\
             <svg:title>{alt}</svg:title>\
             <draw:image xlink:href=\"Pictures/{}\" xlink:type=\"simple\" xlink:show=\"embed\" xlink:actuate=\"onLoad\"/>\
             </draw:frame>",
            escape_attr(&file_name)
        ));
    }

    fn image_extent_cm(&self, image: &Image, width_px: f64, height_px: f64) -> (f64, f64) {
        let (page_w, page_h, _top, _bottom, left, right) = package::page_box(self.cfg);
        let text_w = (page_w - left - right).max(1.0);
        let text_h = (page_h
            - self.cfg.margin_top_cm.unwrap_or(self.cfg.margin_cm)
            - self.cfg.margin_bottom_cm.unwrap_or(self.cfg.margin_cm))
        .max(1.0);
        let width = measure_option(&image.options, &["רוחב", "width"], |m| {
            measure_cm(m, self.cfg.size_pt, text_w)
        });
        let height = measure_option(&image.options, &["גובה", "height"], |m| {
            measure_cm(m, self.cfg.size_pt, text_h)
        });
        let aspect = if width_px > 0.0 && height_px > 0.0 {
            width_px / height_px
        } else {
            1.0
        };
        match (width, height) {
            (Some(w), Some(h)) => (w, h),
            (Some(w), None) => (w, w / aspect),
            (None, Some(h)) => (h * aspect, h),
            (None, None) => (width_px / 96.0 * 2.54, height_px / 96.0 * 2.54),
        }
    }
}

// ---------------------------------------------------------------- the package

const ODF_VERSION: &str = "1.2";
const NS_OFFICE: &str = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const NS_STYLE: &str = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
const NS_TEXT: &str = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const NS_TABLE: &str = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const NS_DRAW: &str = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const NS_FO: &str = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
const NS_SVG: &str = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0";
const NS_XLINK: &str = "http://www.w3.org/1999/xlink";
const NS_DC: &str = "http://purl.org/dc/elements/1.1/";
const NS_META: &str = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const NS_MANIFEST: &str = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0";
const XML_DECL: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
const MIME: &str = "application/vnd.oasis.opendocument.text";

impl Exporter<'_> {
    #[allow(clippy::vec_init_then_push)]
    fn finish(self) -> Exported {
        let content = self.content_xml();
        let styles = self.styles_xml();
        let meta = meta_xml(self.cfg);
        let manifest = self.manifest_xml();
        let mut entries = Vec::new();
        // The mimetype member is first and uncompressed, as ODF requires.
        entries.push(ZipEntry::stored("mimetype", MIME.as_bytes().to_vec()));
        entries.push(ZipEntry::xml("META-INF/manifest.xml", manifest));
        entries.push(ZipEntry::xml("content.xml", content));
        entries.push(ZipEntry::xml("styles.xml", styles));
        entries.push(ZipEntry::xml("meta.xml", meta));
        for media in &self.media {
            entries.push(ZipEntry::binary(
                format!("Pictures/{}", media.file_name),
                media.bytes.clone(),
            ));
        }
        Exported {
            bytes: package::zip_package(&entries),
            warnings: self.warnings,
        }
    }

    fn content_xml(&self) -> String {
        let mut out = String::from(XML_DECL);
        out.push_str(&format!(
            "<office:document-content xmlns:office=\"{NS_OFFICE}\" xmlns:style=\"{NS_STYLE}\" \
             xmlns:text=\"{NS_TEXT}\" xmlns:table=\"{NS_TABLE}\" xmlns:draw=\"{NS_DRAW}\" \
             xmlns:fo=\"{NS_FO}\" xmlns:svg=\"{NS_SVG}\" xmlns:xlink=\"{NS_XLINK}\" \
             office:version=\"{ODF_VERSION}\">"
        ));
        out.push_str("<office:automatic-styles>");
        for style in &self.auto_styles {
            out.push_str(style);
        }
        out.push_str("</office:automatic-styles>");
        out.push_str(&format!(
            "<office:body><office:text>{}</office:text></office:body></office:document-content>",
            self.out
        ));
        out
    }

    fn styles_xml(&self) -> String {
        let cfg = self.cfg;
        let max_heading = package::max_heading_level(&self.doc.body);
        let rtl = self.rtl_doc();
        let align = self.default_align();
        let mode = if rtl { "rl-tb" } else { "lr-tb" };
        let (page_w, page_h, top, bottom, left, right) = package::page_box(cfg);
        let font = escape_attr(&cfg.font);
        let line = (100.0 + cfg.line_spacing_em.max(0.0) * 100.0).round();
        let mut out = String::from(XML_DECL);
        out.push_str(&format!(
            "<office:document-styles xmlns:office=\"{NS_OFFICE}\" xmlns:style=\"{NS_STYLE}\" \
             xmlns:text=\"{NS_TEXT}\" xmlns:table=\"{NS_TABLE}\" xmlns:fo=\"{NS_FO}\" \
             xmlns:svg=\"{NS_SVG}\" office:version=\"{ODF_VERSION}\">"
        ));
        out.push_str(&format!(
            "<office:font-face-decls><style:font-face style:name=\"KsavFont\" svg:font-family=\"&apos;{font}&apos;\"/></office:font-face-decls>"
        ));
        out.push_str("<office:styles>");
        out.push_str(&format!(
            "<style:default-style style:family=\"paragraph\">\
             <style:paragraph-properties fo:text-align=\"{align}\" style:writing-mode=\"{mode}\" fo:line-height=\"{line}%\"/>\
             <style:text-properties style:font-name=\"KsavFont\" style:font-name-complex=\"KsavFont\" fo:font-size=\"{size}pt\" style:font-size-complex=\"{size}pt\"/>\
             </style:default-style>",
            align = align,
            mode = mode,
            line = line,
            size = cfg.size_pt.max(1.0),
        ));
        out.push_str(&format!(
            "<style:style style:name=\"Text_20_body\" style:family=\"paragraph\">\
             <style:paragraph-properties fo:text-align=\"{align}\" style:writing-mode=\"{mode}\" fo:line-height=\"{line}%\" fo:margin-bottom=\"{after}cm\"/>\
             </style:style>",
            align = align,
            mode = mode,
            line = line,
            after = cfg.para_spacing_em.max(0.0) * cfg.size_pt * 2.54 / 72.0,
        ));
        let ramp = [1.75f64, 1.5, 1.25, 1.1, 1.0, 0.95];
        for level in 1..=max_heading.max(6) {
            let scale = ramp.get((level - 1) as usize).copied().unwrap_or(0.95);
            let size = (cfg.size_pt.max(1.0) * scale).round();
            let slant = if level > 6 {
                " fo:font-style=\"italic\" style:font-style-complex=\"italic\""
            } else {
                ""
            };
            out.push_str(&format!(
                "<style:style style:name=\"Heading_20_{level}\" style:family=\"paragraph\" style:parent-style-name=\"Text_20_body\">\
                 <style:paragraph-properties fo:margin-top=\"0.3cm\" fo:margin-bottom=\"0.2cm\" fo:keep-with-next=\"always\"/>\
                 <style:text-properties fo:font-size=\"{size}pt\" style:font-size-complex=\"{size}pt\" fo:font-weight=\"bold\" style:font-weight-complex=\"bold\"{slant}/>\
                 </style:style>"
            ));
        }
        for level in [1u32, 2] {
            out.push_str(&format!(
                "<style:style style:name=\"Heading_20_{level}_20_Centered\" style:family=\"paragraph\" style:parent-style-name=\"Heading_20_{level}\">\
                 <style:paragraph-properties fo:text-align=\"center\"/></style:style>"
            ));
        }
        for (name, value) in [
            ("AlignLeft", "left"),
            ("AlignCenter", "center"),
            ("AlignRight", "right"),
        ] {
            out.push_str(&format!(
                "<style:style style:name=\"{name}\" style:family=\"paragraph\" style:parent-style-name=\"Text_20_body\">\
                 <style:paragraph-properties fo:text-align=\"{value}\"/></style:style>"
            ));
        }
        out.push_str(
            "<style:style style:name=\"Rule\" style:family=\"paragraph\" style:parent-style-name=\"Text_20_body\">\
             <style:paragraph-properties fo:border-bottom=\"0.5pt solid #000000\" fo:margin-bottom=\"0.2cm\"/></style:style>",
        );
        out.push_str(
            "<style:style style:name=\"PageBreak\" style:family=\"paragraph\" style:parent-style-name=\"Text_20_body\">\
             <style:paragraph-properties fo:break-before=\"page\"/></style:style>",
        );
        // Character styles for the marks and the two link shapes.
        for (name, props) in [
            ("Strong", "fo:font-weight=\"bold\" style:font-weight-complex=\"bold\""),
            ("Emphasis", "fo:font-style=\"italic\" style:font-style-complex=\"italic\""),
            ("Underline", "style:text-underline-style=\"solid\" style:text-underline-width=\"auto\" style:text-underline-color=\"font-color\""),
            ("Strike", "style:text-line-through-style=\"solid\" style:text-line-through-type=\"single\""),
            ("Highlight", "fo:background-color=\"#FFFF00\""),
            ("Superscript", "style:text-position=\"super 58%\""),
            ("Subscript", "style:text-position=\"sub 58%\""),
            ("SmallCaps", "fo:font-variant=\"small-caps\""),
            ("Hyperlink", "fo:color=\"#0563C1\" style:text-underline-style=\"solid\" style:text-underline-color=\"#0563C1\""),
        ] {
            out.push_str(&format!(
                "<style:style style:name=\"{name}\" style:family=\"text\"><style:text-properties {props}/></style:style>"
            ));
        }
        // Tables.
        out.push_str(
            "<style:style style:name=\"Table1\" style:family=\"table\">\
             <style:table-properties style:width=\"100%\" table:align=\"margins\"/></style:style>",
        );
        out.push_str(
            "<style:style style:name=\"TableCol\" style:family=\"table-column\">\
             <style:table-column-properties style:column-width=\"2.5cm\"/></style:style>",
        );
        out.push_str(
            "<style:style style:name=\"TableCell\" style:family=\"table-cell\">\
             <style:table-cell-properties fo:border=\"0.5pt solid #000000\" fo:padding=\"0.1cm\"/></style:style>",
        );
        out.push_str(
            "<style:style style:name=\"HeaderCell\" style:family=\"table-cell\" style:parent-style-name=\"TableCell\">\
             <style:table-cell-properties fo:border=\"0.5pt solid #000000\" fo:padding=\"0.1cm\" fo:background-color=\"#D9D9D9\"/>\
             <style:text-properties fo:font-weight=\"bold\"/></style:style>",
        );
        // Lists: nine levels each for bullet, decimal and Hebrew letters.
        out.push_str(&list_styles_xml());
        out.push_str("</office:styles>");
        out.push_str("<office:automatic-styles>");
        out.push_str(&format!(
            "<style:page-layout style:name=\"pm1\"><style:page-layout-properties \
             fo:page-width=\"{page_w:.3}cm\" fo:page-height=\"{page_h:.3}cm\" \
             style:print-orientation=\"{orient}\" \
             fo:margin-top=\"{top:.3}cm\" fo:margin-bottom=\"{bottom:.3}cm\" \
             fo:margin-left=\"{left:.3}cm\" fo:margin-right=\"{right:.3}cm\" \
             style:writing-mode=\"{mode}\">",
            orient = if page_w > page_h {
                "landscape"
            } else {
                "portrait"
            },
        ));
        if cfg.columns > 1 {
            out.push_str(&format!(
                "<style:columns fo:column-count=\"{}\" fo:column-gap=\"0.5cm\"/>",
                cfg.columns
            ));
        }
        out.push_str("</style:page-layout-properties></style:page-layout>");
        out.push_str("</office:automatic-styles>");
        // Running head and foot.
        let head_align = head_align_of(cfg);
        let header = running_text(cfg, true);
        let footer = running_text(cfg, false);
        out.push_str("<office:master-styles><style:master-page style:name=\"Standard\" style:page-layout-name=\"pm1\">");
        if !header.is_empty() {
            out.push_str(&format!(
                "<style:header><text:p text:style-name=\"Align{ha}\">{}</text:p></style:header>",
                escape_text(&header),
                ha = head_align,
            ));
        }
        if !footer.is_empty() || cfg.numbering {
            out.push_str("<style:footer><text:p text:style-name=\"Align");
            out.push_str(head_align);
            out.push_str("\">");
            if !footer.is_empty() {
                out.push_str(&escape_text(&footer));
            } else {
                out.push_str("<text:page-number text:select-page=\"current\">1</text:page-number>");
            }
            out.push_str("</text:p></style:footer>");
        }
        out.push_str("</style:master-page></office:master-styles>");
        out.push_str("</office:document-styles>");
        out
    }

    fn manifest_xml(&self) -> String {
        let mut out = String::from(XML_DECL);
        out.push_str(&format!(
            "<manifest:manifest xmlns:manifest=\"{NS_MANIFEST}\" manifest:version=\"{ODF_VERSION}\">"
        ));
        out.push_str(&format!(
            "<manifest:file-entry manifest:full-path=\"/\" manifest:media-type=\"{MIME}\"/>"
        ));
        for (path, media) in [
            ("content.xml", "text/xml"),
            ("styles.xml", "text/xml"),
            ("meta.xml", "text/xml"),
        ] {
            out.push_str(&format!(
                "<manifest:file-entry manifest:full-path=\"{path}\" manifest:media-type=\"{media}\"/>"
            ));
        }
        for media in &self.media {
            let _ = media.ext;
            out.push_str(&format!(
                "<manifest:file-entry manifest:full-path=\"Pictures/{}\" manifest:media-type=\"{}\"/>",
                escape_attr(&media.file_name),
                media.media_type
            ));
        }
        out.push_str("</manifest:manifest>");
        out
    }
}

fn heading_style(level: u32, centered: bool) -> String {
    if centered {
        format!("Heading_20_{level}_20_Centered")
    } else {
        format!("Heading_20_{level}")
    }
}

fn align_style(align: &str) -> &'static str {
    match align {
        "center" => "AlignCenter",
        "right" => "AlignRight",
        "left" => "AlignLeft",
        _ => "AlignCenter",
    }
}

fn head_align_of(cfg: &DocConfig) -> &'static str {
    let rtl = cfg.dir != "ltr";
    match crate::sanitize_head_align(&cfg.head_align).as_str() {
        "outside" => {
            if rtl {
                "Left"
            } else {
                "Right"
            }
        }
        "inside" => {
            if rtl {
                "Right"
            } else {
                "Left"
            }
        }
        _ => "Center",
    }
}

fn running_text(cfg: &DocConfig, header: bool) -> String {
    if header {
        if cfg.two_sided && !cfg.header_odd.is_empty() {
            cfg.header_odd.clone()
        } else {
            cfg.header.clone()
        }
    } else if cfg.two_sided && !cfg.footer_odd.is_empty() {
        cfg.footer_odd.clone()
    } else {
        cfg.footer.clone()
    }
}

fn list_styles_xml() -> String {
    let mut out = String::new();
    for (name, kind) in [("L1", "bullet"), ("L2", "decimal"), ("L3", "hebrew")] {
        out.push_str(&format!("<text:list-style style:name=\"{name}\">"));
        for level in 1..=9u32 {
            let before = format!("{:.2}cm", 0.5 * level as f64);
            let min = "0.5cm";
            if kind == "bullet" {
                let ch = match (level - 1) % 3 {
                    0 => "•",
                    1 => "o",
                    _ => "▪",
                };
                out.push_str(&format!(
                    "<text:list-level-style-bullet text:level=\"{level}\" text:bullet-char=\"{ch}\">\
                     <style:list-level-properties text:space-before=\"{before}\" text:min-label-width=\"{min}\"/>\
                     </text:list-level-style-bullet>"
                ));
            } else {
                // ODF spells Hebrew letter numbering with the letter א.
                let num_format = if kind == "hebrew" { "א" } else { "1" };
                out.push_str(&format!(
                    "<text:list-level-style-number text:level=\"{level}\" style:num-suffix=\".\" style:num-format=\"{num_format}\">\
                     <style:list-level-properties text:space-before=\"{before}\" text:min-label-width=\"{min}\"/>\
                     </text:list-level-style-number>"
                ));
            }
        }
        out.push_str("</text:list-style>");
    }
    out
}

fn meta_xml(cfg: &DocConfig) -> String {
    let mut out = String::from(XML_DECL);
    out.push_str(&format!(
        "<office:document-meta xmlns:office=\"{NS_OFFICE}\" xmlns:meta=\"{NS_META}\" xmlns:dc=\"{NS_DC}\" office:version=\"{ODF_VERSION}\">\
         <office:meta>"
    ));
    if !cfg.title.is_empty() {
        out.push_str(&format!("<dc:title>{}</dc:title>", escape_text(&cfg.title)));
    }
    if !cfg.author.is_empty() {
        out.push_str(&format!(
            "<dc:creator>{}</dc:creator>",
            escape_text(&cfg.author)
        ));
    }
    for keyword in &cfg.keywords {
        out.push_str(&format!(
            "<meta:keyword>{}</meta:keyword>",
            escape_text(keyword)
        ));
    }
    out.push_str(&format!(
        "<dc:language>{}</dc:language><meta:generator>Ksav</meta:generator></office:meta></office:document-meta>",
        escape_text(package::lang_tag(crate::effective_lang(cfg)))
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::Asset;
    use base64::Engine as _;
    use std::io::Read;

    fn png() -> Vec<u8> {
        base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==")
            .expect("a valid test PNG")
    }

    fn assets_with_image() -> Assets {
        Assets {
            files: vec![Asset {
                name: "diagram.png".to_string(),
                bytes: png().into(),
            }],
            fonts: Vec::new(),
        }
    }

    fn rtl_setup() -> DocConfig {
        DocConfig {
            dir: "rtl".to_string(),
            title: "שערי עיון".to_string(),
            author: "המחבר".to_string(),
            keywords: vec!["עיון".to_string()],
            ..DocConfig::default()
        }
    }

    fn package(
        body: &str,
        cfg: &DocConfig,
        assets: &Assets,
    ) -> (Exported, HashMap<String, Vec<u8>>) {
        let doc = Document::read(body, cfg, assets);
        let exported = export(&doc, assets);
        let files = unzip_for_test(&exported.bytes);
        (exported, files)
    }

    fn text_of(files: &HashMap<String, Vec<u8>>, name: &str) -> String {
        String::from_utf8(
            files
                .get(name)
                .unwrap_or_else(|| panic!("{name} is missing"))
                .clone(),
        )
        .expect("a UTF-8 part")
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = flate2::Crc::new();
        crc.update(bytes);
        crc.sum()
    }

    /// Open the zip with a reader that checks every local header, size and CRC.
    fn unzip_for_test(bytes: &[u8]) -> HashMap<String, Vec<u8>> {
        fn u16_at(b: &[u8], at: usize) -> u16 {
            u16::from_le_bytes([b[at], b[at + 1]])
        }
        fn u32_at(b: &[u8], at: usize) -> u32 {
            u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
        }
        assert!(bytes.len() >= 22, "a zip has an end record");
        let eocd = (0..=bytes.len() - 22)
            .rev()
            .find(|&i| u32_at(bytes, i) == 0x0605_4b50)
            .expect("an end-of-central-directory record");
        let count = u16_at(bytes, eocd + 10) as usize;
        let mut at = u32_at(bytes, eocd + 16) as usize;
        let mut out = HashMap::new();
        for _ in 0..count {
            assert_eq!(u32_at(bytes, at), 0x0201_4b50, "central directory entry");
            let method = u16_at(bytes, at + 10);
            let crc = u32_at(bytes, at + 16);
            let compressed = u32_at(bytes, at + 20) as usize;
            let declared = u32_at(bytes, at + 24) as usize;
            let name_len = u16_at(bytes, at + 28) as usize;
            let extra_len = u16_at(bytes, at + 30) as usize;
            let comment_len = u16_at(bytes, at + 32) as usize;
            let local_at = u32_at(bytes, at + 42) as usize;
            let name = String::from_utf8(bytes[at + 46..at + 46 + name_len].to_vec())
                .expect("a UTF-8 entry name");
            at += 46 + name_len + extra_len + comment_len;

            assert_eq!(u32_at(bytes, local_at), 0x0403_4b50, "{name}: local header");
            let local_name_len = u16_at(bytes, local_at + 26) as usize;
            let local_extra_len = u16_at(bytes, local_at + 28) as usize;
            let data_at = local_at + 30 + local_name_len + local_extra_len;
            let raw = &bytes[data_at..data_at + compressed];
            let plain = match method {
                0 => raw.to_vec(),
                8 => {
                    let mut decoder = flate2::read::DeflateDecoder::new(raw);
                    let mut plain = Vec::new();
                    decoder.read_to_end(&mut plain).expect("deflate");
                    plain
                }
                other => panic!("{name}: unexpected zip method {other}"),
            };
            assert_eq!(plain.len(), declared, "{name}: uncompressed size");
            assert_eq!(crc32(&plain), crc, "{name}: CRC");
            out.insert(name, plain);
        }
        out
    }

    #[test]
    fn the_package_holds_every_part_an_odt_reader_opens() {
        let body = "\
#כותרת1[פרק #הדגשה[ראשון]]

טקסט #הדגשה[מודגש] #נטוי[נטוי] #קו_תחתון[קו] #קו_חוצה[מחוק] #עילי[עילי] #תחתי[תחתי] #רברבתי[רבתי] #סימון[מסומן] עם #הערה[הערת שוליים] וסוף & < סימן.

#רשימה(פריט[אחד], פריט[שניים])

#ממוספרת(התחלה: 3, פריט[ראשון], פריט[שני])

#ממוספרת_עברית(פריט[א], פריט[ב])

#טבלה(עמודות: 2, כותרת_תא[א], כותרת_תא[ב], תא[ג], תא[ד])

#תמונה(\"diagram.png\", רוחב: 40%)

#סמן(\"יסוד\") וטקסט #הפניה(\"יסוד\")

#כותרת2[פרק משנה]

#שער[שער הספר]

#מרכז[ממורכז]

#קו_מפריד

#מעבר_עמוד
";
        let assets = assets_with_image();
        let cfg = rtl_setup();
        let doc = Document::read(body, &cfg, &assets);
        let exported = export(&doc, &assets);

        // The mimetype member is first and stored, as ODF requires.
        assert_eq!(
            &exported.bytes[30 + 8..30 + 8 + MIME.len()],
            MIME.as_bytes()
        );
        assert_eq!(
            u16::from_le_bytes([exported.bytes[8], exported.bytes[9]]),
            0,
            "mimetype must be stored, not deflated"
        );
        let files = unzip_for_test(&exported.bytes);

        for part in [
            "mimetype",
            "META-INF/manifest.xml",
            "content.xml",
            "styles.xml",
            "meta.xml",
            "Pictures/image1.png",
        ] {
            assert!(files.contains_key(part), "missing {part}");
        }
        assert_eq!(files["mimetype"].as_slice(), MIME.as_bytes());
        assert_eq!(files["Pictures/image1.png"], png());

        let content = text_of(&files, "content.xml");
        for needle in [
            "<office:document-content",
            "text:style-name=\"Heading_20_1\" text:outline-level=\"1\"",
            "text:style-name=\"Heading_20_2\" text:outline-level=\"2\"",
            "text:style-name=\"Heading_20_1_20_Centered\"",
            "<text:span text:style-name=\"Strong\">",
            "<text:span text:style-name=\"Emphasis\">",
            "<text:span text:style-name=\"Underline\">",
            "<text:span text:style-name=\"Strike\">",
            "<text:span text:style-name=\"Superscript\">",
            "<text:span text:style-name=\"Subscript\">",
            "<text:span text:style-name=\"SmallCaps\">",
            "<text:span text:style-name=\"Highlight\">",
            "<text:note text:id=\"ftn1\" text:note-class=\"footnote\">",
            "<text:note-citation>1</text:note-citation>",
            "<text:note-body>",
            "<text:list text:style-name=\"L1\">",
            "<text:list text:style-name=\"L2\">",
            "<text:list text:style-name=\"L3\">",
            "<text:list-item text:start-value=\"3\">",
            "<table:table ",
            "<table:table-header-rows>",
            "<table:table-cell",
            "<text:bookmark text:name=\"ksav_ref_",
            "<text:bookmark-ref",
            "draw:name=\"Image1\"",
            "xlink:href=\"Pictures/image1.png\"",
            "<text:p text:style-name=\"Rule\"/>",
            "<text:p text:style-name=\"PageBreak\"/>",
            "<text:p text:style-name=\"AlignCenter\">",
            "&amp;",
            "&lt;",
        ] {
            assert!(content.contains(needle), "content.xml has no {needle}");
        }
        assert!(content.contains("הערת שוליים"));

        let styles = text_of(&files, "styles.xml");
        for needle in [
            "<office:document-styles",
            "style:name=\"Heading_20_1\"",
            "style:name=\"Heading_20_6\"",
            "style:name=\"Heading_20_1_20_Centered\"",
            "style:name=\"Strong\"",
            "style:name=\"Emphasis\"",
            "style:name=\"Underline\"",
            "style:name=\"Strike\"",
            "style:name=\"Superscript\"",
            "style:name=\"Subscript\"",
            "style:name=\"SmallCaps\"",
            "style:name=\"Highlight\"",
            "style:name=\"Hyperlink\"",
            "style:name=\"Table1\"",
            "style:name=\"HeaderCell\"",
            "style:name=\"L1\"",
            "style:name=\"L2\"",
            "style:name=\"L3\"",
            "style:writing-mode=\"rl-tb\"",
            "fo:page-width=",
            "<style:page-layout",
            "Frank Ruhl Hofshi",
        ] {
            assert!(styles.contains(needle), "styles.xml has no {needle}");
        }

        let manifest = text_of(&files, "META-INF/manifest.xml");
        assert!(
            manifest.contains("manifest:media-type=\"application/vnd.oasis.opendocument.text\"")
        );
        assert!(manifest.contains("full-path=\"content.xml\""));
        assert!(manifest.contains("full-path=\"styles.xml\""));
        assert!(manifest.contains("full-path=\"meta.xml\""));
        assert!(manifest.contains("full-path=\"Pictures/image1.png\""));
        assert!(manifest.contains("manifest:media-type=\"image/png\""));

        let meta = text_of(&files, "meta.xml");
        assert!(meta.contains("<dc:title>שערי עיון</dc:title>"));
        assert!(meta.contains("<dc:creator>המחבר</dc:creator>"));
        assert!(meta.contains("<meta:keyword>עיון</meta:keyword>"));
        assert!(meta.contains("<dc:language>he-IL</dc:language>"));

        assert!(
            exported.warnings.is_empty(),
            "everything here has an ODF form: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn what_odf_has_no_equivalent_for_keeps_its_text_and_warns() {
        let body = "\
#ערוץ(\"צד\", מיקום: \"צד\")
#אזור(\"מקורות\", מיקום: \"סוף\")

טקסט#הערה(ערוץ: \"צד\")[הערת צד]#הערה(אזור: \"מקורות\")[הערת אזור]#הערה[חיצונית#הערה[פנימית]].

#הצג_אזור(\"מקורות\")

טקסט #לטך(\"\\\\textbf{שלום}\") וגם #גופן_שונה(\"David Libre\")[נשמר] וגם $x^2$.
";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");

        for needle in [
            r"\textbf{שלום}",
            "נשמר",
            "$x^2$",
            "הערת צד",
            "הערת אזור",
            "חיצונית",
            "פנימית",
        ] {
            assert!(content.contains(needle), "kept text {needle} is missing");
        }
        let features: Vec<&str> = exported
            .warnings
            .iter()
            .map(|w| w.feature.as_str())
            .collect();
        for wanted in [
            "note channel",
            "region note",
            "nested note",
            "region shown",
            "LaTeX escape block",
            "#גופן_שונה",
            "Typst source",
        ] {
            assert!(
                features.contains(&wanted),
                "no warning for {wanted}: {features:?}"
            );
        }
        assert!(exported
            .warnings
            .iter()
            .all(|w| !w.detail.is_empty() && !w.feature.is_empty()));
    }

    #[test]
    fn a_missing_image_keeps_its_name_and_a_real_one_is_embedded() {
        let body = "טקסט #תמונה(\"missing.png\") ועוד #תמונה(\"diagram.png\").\n";
        let assets = assets_with_image();
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &assets);
        let content = text_of(&files, "content.xml");
        assert!(content.contains("[missing.png]"));
        assert!(content.contains("<draw:frame"));
        assert!(files.contains_key("Pictures/image1.png"));
        assert!(exported
            .warnings
            .iter()
            .any(|w| w.feature == "image" && w.detail.contains("missing.png")));
    }

    /// What an ODF reader collapses or refuses: a run of spaces, a header row
    /// written after a data row, an anchor that was the whole paragraph, and
    /// niqqud.
    #[test]
    fn spaces_header_order_anchors_and_niqqud_survive() {
        let body = "\
#טבלה(עמודות: 2, תא[א], תא[ב], כותרת_תא[ג], כותרת_תא[ד])

טקסט #לטך(\"א  ב\") ועוד.

#סמן(\"לבד\")

#כותרת1(יישור: right)[מיושר]

בְּרֵאשִׁית בָּרָא אֱלֹהִים
";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");

        // A run of spaces is written as `<text:s>`, the element a reader keeps
        // where XSL-FO white-space collapsing would keep one space.
        assert!(
            content.contains("א <text:s text:c=\"1\"/>ב"),
            "the run of spaces was collapsed: {content}"
        );

        // `table:table-header-rows` holds only a table's leading header rows.
        assert!(
            !content.contains("<table:table-header-rows>"),
            "a header row after a data row is not a table-header-rows"
        );
        assert!(content.contains("table:style-name=\"HeaderCell\""));

        // A paragraph holding only an anchor still carries its bookmark.
        assert!(content.contains("<text:bookmark text:name=\"ksav_ref_"));

        // Niqqud is text: the pointed words cross unchanged.
        for word in ["בְּרֵאשִׁית", "בָּרָא", "אֱלֹהִים"] {
            assert!(content.contains(word), "the pointed word {word} was lost");
        }

        // A heading asked to sit on another side gets a paragraph style that
        // inherits its level and sets the side.
        assert!(content.contains("style:name=\"HeadingAlign1Right\""));
        assert!(content.contains("fo:text-align=\"right\""));
        assert!(content
            .contains("<text:h text:style-name=\"HeadingAlign1Right\" text:outline-level=\"1\">"));
    }

    /// ODF collapses white space across inline element boundaries as well as
    /// inside one text node: a space at the end of one span and a space at the
    /// start of the next would read as one space, so the second is written as
    /// `<text:s>`.
    #[test]
    fn a_space_between_two_inline_spans_is_not_collapsed() {
        let body = "טקסט #לטך(\"א \")#לטך(\" ב\") ועוד.\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        assert!(
            content.contains("א <text:s text:c=\"1\"/>ב"),
            "the two spaces across the inline boundary collapsed into one: {content}"
        );
    }

    /// A heading deeper than six keeps its level in ODT: its style is defined
    /// and `text:outline-level` is the real depth (#484).
    #[test]
    fn headings_past_six_keep_their_depth_in_odt() {
        let (_, files) = package(
            "#כותרת(רמה: 12)[שתים עשרה]\n\n#כותרת(רמה: 30)[שלשים]\n\nגוף.\n",
            &DocConfig::default(),
            &Assets::default(),
        );
        let content = text_of(&files, "content.xml");
        assert!(
            content.contains("text:style-name=\"Heading_20_12\" text:outline-level=\"12\""),
            "{content}"
        );
        assert!(
            content.contains("text:style-name=\"Heading_20_30\" text:outline-level=\"30\""),
            "{content}"
        );
        let styles = text_of(&files, "styles.xml");
        assert!(styles.contains("style:name=\"Heading_20_12\""), "{styles}");
        assert!(styles.contains("style:name=\"Heading_20_30\""), "{styles}");
    }

    #[test]
    fn contents_is_an_odf_index_linking_every_heading() {
        let body = "#תוכן()\n\n#כותרת1[פרק א]\n\nטקסט.\n\n#כותרת2[סעיף]\n\n#כותרת(רמה: 10)[עמוק]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        assert!(content.contains("<text:table-of-content"));
        assert!(content.contains("text:outline-level=\"10\""));
        for i in 1..=3 {
            assert!(content.contains(&format!("xlink:href=\"#ksav_toc_{i}\"")));
            assert!(content.contains(&format!("<text:bookmark text:name=\"ksav_toc_{i}\"/>")));
        }
        for wanted in ["פרק א", "סעיף", "עמוק"] {
            assert!(content.contains(wanted), "{wanted} missing");
        }
        assert!(
            !exported.warnings.iter().any(|w| w.feature == "#תוכן"),
            "contents was warned about: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn an_anchor_and_a_reference_print_their_numbers() {
        let body = "#סמן(\"start\") first #הפניה(\"start\")\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let content = text_of(&files, "content.xml");
        assert!(
            content.contains("/>1"),
            "the anchor did not print its number: {content}"
        );
        assert!(
            content.contains(">1</text:bookmark-ref>"),
            "the reference did not print its number: {content}"
        );
    }

    #[test]
    fn contents_honours_its_depth_and_title() {
        let body = "#תוכן(עומק: 1, כותרת: \"ראשי\")\n\n#כותרת1[אחד]\n\n#כותרת2[שניים]\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        let start = content.find("<text:table-of-content").expect("a contents");
        let end = content
            .find("</text:table-of-content>")
            .expect("a contents end");
        let toc = &content[start..end];
        assert!(toc.contains("ראשי"), "the contents title is missing: {toc}");
        assert!(toc.contains("אחד"), "{toc}");
        assert!(
            !toc.contains("שניים"),
            "a level-2 heading was listed under depth 1: {toc}"
        );
        let (_exported, files) = package(
            "#תוכן(כותרת: none)\n\n#כותרת1[אחד]\n",
            &cfg,
            &Assets::default(),
        );
        let content = text_of(&files, "content.xml");
        assert!(!content.contains("תוכן העניינים"), "{content}");
    }

    #[test]
    fn contents_lists_a_heading_inside_a_box_and_links_to_it() {
        let body = "#תוכן()\n\n#תיבה[#כותרת2[בפנים]]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        assert!(
            content.contains("xlink:href=\"#ksav_toc_1\""),
            "the boxed heading is missing from the contents: {content}"
        );
        assert!(
            content.contains("<text:bookmark text:name=\"ksav_toc_1\"/>"),
            "{content}"
        );
        assert!(
            !exported.warnings.iter().any(|w| w.feature == "#תוכן"),
            "contents was warned about: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn a_topic_index_is_a_list_of_sorted_entries_linked_to_their_marks() {
        let body = "#ערך(\"שבת\")[מלאכת בורר]\n\n#הערה[בפנים #ערך(\"תפילין\")[הנחת תפילין]#הערה_על_הערה[עמוק #ערך(\"שבת\", תת: \"הדלקה\")[נרות]]]\n\n#טבלה(עמודות: 1, תא[#ערך(\"גמרא\")[לימוד]])\n\n#מפתח_ענינים()\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        let heading = content.find("מפתח הענינים").expect("the index title");
        let index = &content[heading..];
        let positions: Vec<usize> = ["גמרא", "שבת", "הדלקה", "תפילין"]
            .into_iter()
            .map(|entry| {
                index
                    .find(entry)
                    .unwrap_or_else(|| panic!("{entry} missing from {index}"))
            })
            .collect();
        assert!(
            positions.windows(2).all(|w| w[0] < w[1]),
            "entries are not sorted: {index}"
        );
        assert!(index.contains("<text:a xlink:type=\"simple\" xlink:href=\"#ksav_ref_"));
        assert!(
            content.contains("<text:bookmark text:name=\"ksav_ref_"),
            "mark anchors missing"
        );
        assert!(
            !exported
                .warnings
                .iter()
                .any(|w| w.feature == "#מפתח_ענינים"),
            "index was warned about: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn a_source_index_groups_by_kind_and_sorts_in_shas_order() {
        let body = "#ציון_מקור(\"ב״ב\", מקום: \"ב.\")\n\n#ציון_מקור(\"ברכות\", מקום: \"ב:\")\n\n#ציון_מקור(\"שבת\", מקום: \"ג.\")\n\n#מפתח_מקורות()\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        let heading = content.find("מפתח המקורות").expect("the index title");
        let index = &content[heading..];
        assert!(
            index.contains("משנה וגמרא"),
            "the kind group heading is missing: {index}"
        );
        let positions: Vec<usize> = ["ברכות", "שבת", "בבא בתרא"]
            .into_iter()
            .map(|entry| {
                index
                    .find(entry)
                    .unwrap_or_else(|| panic!("{entry} missing from {index}"))
            })
            .collect();
        assert!(
            positions.windows(2).all(|w| w[0] < w[1]),
            "sefarim are not in Shas order: {index}"
        );
        assert!(index.contains("xlink:href=\"#ksav_ref_"));
    }

    /// A note inside a note has no ODF footnote form, so it becomes a
    /// numbered child note gathered under its parent with a two-way link, at
    /// any depth: `1.1`, `1.1.1`, `1.1.1.1`.
    #[test]
    fn a_note_inside_a_note_keeps_its_number_marker_and_links_four_deep() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף.\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");

        // Only the outermost note is a `<text:note>` of its own.
        assert_eq!(
            content.matches("text:note-class=\"footnote\"").count(),
            1,
            "{content}"
        );
        assert!(content.contains("<text:note text:id=\"ftn1\""), "{content}");

        for label in ["1.1", "1.1.1", "1.1.1.1"] {
            let key = label.replace('.', "_");
            assert!(
                content.contains(&format!("<text:bookmark text:name=\"ksav_note_{key}\"/>")),
                "no bookmark for {label}: {content}"
            );
            assert!(
                content.contains(&format!(
                    "<text:bookmark text:name=\"ksav_note_ref_{key}\"/>"
                )),
                "no marker bookmark for {label}: {content}"
            );
            assert!(
                content.contains(&format!("xlink:href=\"#ksav_note_{key}\"")),
                "no marker link for {label}: {content}"
            );
            assert!(
                content.contains(&format!("xlink:href=\"#ksav_note_ref_{key}\"")),
                "no back link for {label}: {content}"
            );
            assert!(
                content.contains(&format!(
                    "<text:span text:style-name=\"Superscript\">{label}</text:span>"
                )),
                "no label {label}: {content}"
            );
        }
        let positions: Vec<usize> = ["רמה1", "רמה2", "רמה3", "רמה4"]
            .into_iter()
            .map(|t| {
                content
                    .find(t)
                    .unwrap_or_else(|| panic!("{t} missing: {content}"))
            })
            .collect();
        assert!(
            positions.windows(2).all(|w| w[0] < w[1]),
            "child notes are out of order: {content}"
        );
        assert!(
            exported.warnings.iter().any(|w| w.feature == "nested note"),
            "warnings: {:?}",
            exported.warnings
        );
    }

    /// A list, a table and a bold run inside a note keep their structure, and
    /// the notes inside them are numbered in their parent note's series.
    #[test]
    fn a_list_a_table_and_a_nested_note_inside_a_note_keep_their_structure() {
        let body = "#הערה[פסקה\n\n#רשימה(פריט[אחד#הערה[ברשימה]])\n\n#טבלה(עמודות: 1, תא[בתא#הערה[בתא]])\n\n#הדגשה[מודגש]]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let content = text_of(&files, "content.xml");
        for needle in [
            "<text:list ",
            "<table:table ",
            "<text:span text:style-name=\"Strong\">",
            "ברשימה",
            "בתא",
            "מודגש",
        ] {
            assert!(content.contains(needle), "{needle} missing: {content}");
        }
        for label in ["1.1", "1.2"] {
            assert!(
                content.contains(&format!(
                    "<text:span text:style-name=\"Superscript\">{label}</text:span>"
                )),
                "no label {label}: {content}"
            );
        }
        assert!(
            exported.warnings.iter().any(|w| w.feature == "nested note"),
            "warnings: {:?}",
            exported.warnings
        );
    }

    /// A source citation and a Talmud reference print all their words in the
    /// ODT: the sefer and its place, the masechta and the daf.
    #[test]
    fn a_source_citation_and_a_gemara_keep_all_their_words() {
        let body = "ראו #ציון_מקור(\"ברכות\", מקום: \"ל״ה ע״א\") וכן #גמרא(\"שבת\", \"ג.\").\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let content = text_of(&files, "content.xml");
        assert!(content.contains("ברכות ל״ה ע״א"), "{content}");
        assert!(content.contains("שבת ג."), "{content}");
    }
}
