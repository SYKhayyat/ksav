//! The model, written as an EPUB 3 book (`.epub`).
//!
//! Same tree as [`super::docx`], [`super::odt`], [`super::typst`],
//! [`super::latex`] and [`super::context`]. The package holds `mimetype` first
//! and stored, `META-INF/container.xml`, the OPF package with a navigation
//! document, one XHTML chapter file per top-level level-1 heading (or one
//! chapter for the whole document), the stylesheet and any images.
//!
//! Footnotes become EPUB 3 `aside epub:type="footnote"` elements at the end of
//! the chapter that references them, numbered and linked both ways. What EPUB
//! has no equivalent for keeps its text and is named in `warnings`, with the
//! same feature names the Word and ODT packages use.

use std::collections::{HashMap, HashSet};

use super::package::{
    self, escape_attr, escape_text, has_visible, image_asset, image_kind, image_size, list_start,
    measure_cm, measure_option, para_shape, single_call, ParaShape, Warning, ZipEntry,
};
use super::{
    Block, BlockKind, Call, Cell, Command, Contents, Document, Flow, Heading, Image, Index, Inline,
    List, ListEntry, ListKind, Mark, Marked, Note, Placement, Table, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// An `.epub` package and the list of things EPUB could not be told about.
pub type Exported = package::Exported;

/// Write a document as an EPUB 3 book (`.epub`).
#[must_use]
pub fn export(doc: &Document, assets: &Assets) -> Exported {
    let (chapters, titles) = split_chapters(doc);
    let mut x = Exporter {
        doc,
        cfg: &doc.setup,
        assets,
        chapters,
        titles,
        chapter_xhtml: Vec::new(),
        out: String::new(),
        notes: Vec::new(),
        media: Vec::new(),
        media_by_name: HashMap::new(),
        next_media: 0,
        bookmarks: HashMap::new(),
        anchor_chapter: HashMap::new(),
        next_bookmark: 0,
        note_count: 0,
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
    x.write_chapters();
    x.finish()
}

/// Split the body at top-level level-1 headings, by index, and take each
/// chapter's title from its first heading.
fn split_chapters(doc: &Document) -> (Vec<Vec<usize>>, Vec<String>) {
    let mut chapters: Vec<Vec<usize>> = vec![Vec::new()];
    let mut titles: Vec<String> = vec![String::new()];
    for (i, block) in doc.body.blocks.iter().enumerate() {
        let starts = matches!(&block.kind, BlockKind::Heading(h) if h.level <= 1);
        if starts && !chapters.last().is_some_and(|c| c.is_empty()) {
            chapters.push(Vec::new());
            titles.push(String::new());
        }
        if let BlockKind::Heading(h) = &block.kind {
            if titles.last().is_some_and(|t| t.is_empty()) {
                let title = package::inline_text(&h.body);
                let title = title.trim();
                if !title.is_empty() {
                    if let Some(last) = titles.last_mut() {
                        last.push_str(title);
                    }
                }
            }
        }
        if let Some(last) = chapters.last_mut() {
            last.push(i);
        }
    }
    (chapters, titles)
}

struct Exporter<'a> {
    doc: &'a Document,
    cfg: &'a DocConfig,
    assets: &'a Assets,
    chapters: Vec<Vec<usize>>,
    titles: Vec<String>,
    chapter_xhtml: Vec<(String, String)>,
    out: String,
    notes: Vec<String>,
    media: Vec<Media>,
    media_by_name: HashMap<String, usize>,
    next_media: u32,
    bookmarks: HashMap<String, u32>,
    /// Which chapter file each anchor id was written into, so a reference from
    /// another chapter links into that file rather than to nothing. Every
    /// reference is written as a fragment of its own chapter and rewritten
    /// from this map once all chapters are written, because a forward
    /// reference is written before its anchor's chapter is known.
    anchor_chapter: HashMap<u32, usize>,
    next_bookmark: u32,
    note_count: u32,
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

#[derive(Debug, Clone)]
struct Media {
    id: String,
    file_name: String,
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

    fn write_chapters(&mut self) {
        for ci in 0..self.chapters.len() {
            let indices = self.chapters[ci].clone();
            self.out.clear();
            self.notes.clear();
            let doc = self.doc;
            for i in indices {
                if let Some(block) = doc.body.blocks.get(i) {
                    self.current_line = Some(doc.line_of_offset(block.span.from));
                    self.write_block(block, 0);
                }
            }
            for aside in &self.notes {
                self.out.push_str(aside);
            }
            let title = self.chapter_title(ci);
            let xhtml = self.chapter_document(&title);
            self.chapter_xhtml.push((title, xhtml));
        }
        // A reference to an anchor in a later chapter was written before that
        // anchor's chapter was known: every reference is written as a bare
        // `#ksav_ref_N`, and here — once every chapter has its anchors — the
        // ones that point into another file are given that file's name. A bare
        // fragment only means something inside its own chapter.
        for ci in 0..self.chapter_xhtml.len() {
            let mut xhtml = self.chapter_xhtml[ci].1.clone();
            for (&id, &chapter) in &self.anchor_chapter {
                if chapter != ci {
                    xhtml = xhtml.replace(
                        &format!("href=\"#ksav_ref_{id}\""),
                        &format!("href=\"chapter{}.xhtml#ksav_ref_{id}\"", chapter + 1),
                    );
                }
            }
            self.chapter_xhtml[ci].1 = xhtml;
        }
    }

    fn chapter_title(&self, ci: usize) -> String {
        let own = self.titles.get(ci).map(|s| s.as_str()).unwrap_or("");
        if !own.trim().is_empty() {
            return own.trim().to_string();
        }
        if !self.cfg.title.trim().is_empty() {
            return self.cfg.title.trim().to_string();
        }
        format!("Chapter {}", ci + 1)
    }

    fn chapter_document(&self, title: &str) -> String {
        let lang = epub_lang(crate::effective_lang(self.cfg));
        let dir = if self.rtl_doc() { "rtl" } else { "ltr" };
        format!(
            "{XML_DECL}<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xml:lang=\"{lang}\" lang=\"{lang}\" dir=\"{dir}\">\
             <head><meta charset=\"utf-8\"/><title>{title}</title><link rel=\"stylesheet\" type=\"text/css\" href=\"../style.css\"/></head>\
             <body>{body}</body></html>",
            title = escape_text(title),
            body = self.out,
        )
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
            BlockKind::Heading(h) => self.write_heading(h),
            BlockKind::Contents(c) => self.write_contents(c),
            BlockKind::Index(i) => self.write_index(i),
            BlockKind::List(l) => self.write_list(l, level),
            BlockKind::Table(t) => self.write_table(t),
            BlockKind::Channel(_) | BlockKind::Region(_) | BlockKind::Define(_) => {}
            BlockKind::ShowRegion(show) => {
                self.warn(
                    "region shown",
                    format!(
                        "region \"{}\" has no EPUB equivalent — its notes are kept as footnotes where they were written",
                        show.name
                    ),
                );
            }
            BlockKind::Anchor(a) => {
                let id = self.bookmark_id(&a.name);
                self.anchor_chapter.insert(id, self.chapter_xhtml.len());
                self.out
                    .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
            }
            BlockKind::Parallel(p) => {
                self.warn(
                    "parallel text",
                    format!(
                        "a parallel text in {} has no EPUB equivalent — both sides are kept one after the other",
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
                let inlines = [Inline::Text(source)];
                self.write_paragraph(&inlines, None);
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
                self.out.push_str(&heading_open(level, centered));
                self.write_call_content(call);
                self.out.push_str(&heading_close(level));
            }
            ParaShape::Align(align) => {
                let Some(call) = single_call(inlines) else {
                    return;
                };
                self.out
                    .push_str(&format!("<p style=\"text-align:{align}\">"));
                self.write_call_content(call);
                self.out.push_str("</p>");
            }
            ParaShape::Rule => self.out.push_str("<hr/>"),
            ParaShape::PageBreak => self.out.push_str("<div class=\"page-break\"></div>"),
            ParaShape::Normal => self.write_paragraph(inlines, None),
        }
    }

    fn write_paragraph(&mut self, inlines: &[Inline], style: Option<&str>) {
        if style.is_none() && !has_visible(inlines) {
            return;
        }
        match style {
            Some(style) => self.out.push_str(&format!("<p style=\"{style}\">")),
            None => self.out.push_str("<p>"),
        }
        self.write_inlines(inlines);
        self.out.push_str("</p>");
    }

    fn write_heading(&mut self, h: &Heading) {
        let level = h.level.max(1);
        let centered = package::align_option(&h.options) == Some("center");
        self.next_heading += 1;
        let bookmark = format!("ksav_toc_{}", self.next_heading);
        let id = self.bookmark_id(&bookmark);
        self.anchor_chapter.insert(id, self.chapter_xhtml.len());
        self.out
            .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
        self.out.push_str(&heading_open(level, centered));
        self.write_inlines(&h.body);
        self.out.push_str(&heading_close(level));
    }

    /// A collected list: its title, group headings, and one entry per line,
    /// each entry linked to the ids on the marks it collects.
    fn write_index(&mut self, index: &Index) {
        let marks = self.index_marks.clone();
        let list = package::index_list(&index.kind, &index.options, &marks);
        if list.is_empty() {
            return;
        }
        if let Some(title) = &list.title {
            let level = list.heading_level.max(1);
            self.out.push_str(&heading_open(level, false));
            self.out.push_str(&escape_text(title));
            self.out.push_str(&heading_close(level));
        }
        for item in &list.items {
            match item {
                package::IndexItem::Group(text) => {
                    self.out
                        .push_str(&format!("<p><strong>{}</strong></p>", escape_text(text)));
                }
                package::IndexItem::Entry(entry) => {
                    self.out.push_str("<p>");
                    if entry.indent > 0 {
                        let spaces = "  ".repeat(usize::from(entry.indent).min(4));
                        self.out.push_str(&escape_text(&spaces));
                    }
                    if !entry.text.is_empty() {
                        if entry.bold {
                            self.out.push_str(&format!(
                                "<strong>{}</strong>",
                                escape_text(&entry.text)
                            ));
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
                        self.out
                            .push_str(&format!("<a href=\"#ksav_ref_{id}\">{}</a>", i + 1));
                    }
                    self.out.push_str("</p>");
                }
            }
        }
    }

    /// The document's own list of headings as real HTML anchors into each
    /// heading, linked into the heading's chapter when that is another file.
    fn write_contents(&mut self, contents: &Contents) {
        let depth = package::contents_depth(&contents.options);
        let entries: Vec<package::ContentsEntry> = self
            .toc_entries
            .iter()
            .filter(|entry| depth.is_none_or(|d| entry.level <= d))
            .cloned()
            .collect();
        self.out.push_str("<nav class=\"contents\">");
        if let Some(title) =
            package::contents_title(&contents.options, crate::config::effective_lang(self.cfg))
        {
            self.out
                .push_str(&format!("<h2>{}</h2>", escape_text(&title)));
        }
        self.out.push_str("<ol class=\"toc\">");
        for entry in &entries {
            let bookmark = format!("ksav_toc_{}", entry.index);
            let id = self.bookmark_id(&bookmark);
            self.out.push_str(&format!(
                "<li class=\"toc-level-{}\"><a href=\"#ksav_ref_{id}\">{}</a></li>",
                entry.level,
                escape_text(&entry.text)
            ));
        }
        self.out.push_str("</ol></nav>");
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
            Inline::Text(t) => {
                let t = t.clone();
                self.write_text(&t);
            }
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
                self.anchor_chapter.insert(id, self.chapter_xhtml.len());
                self.out
                    .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
                if let Some(number) = self.anchor_numbers.get(&a.name) {
                    self.write_text(&number.to_string());
                }
            }
            Inline::Reference(r) => {
                let id = self.bookmark_id(&r.name);
                let name = self
                    .anchor_numbers
                    .get(&r.name)
                    .map_or_else(|| "?".to_string(), u32::to_string);
                let name = escape_text(&name);
                // Written as a fragment of this chapter; `write_chapters`
                // rewrites it to `chapterK.xhtml#ksav_ref_N` when the anchor
                // turns out to live in another file (a later chapter is not
                // known yet while this one is being written).
                self.out
                    .push_str(&format!("<a href=\"#ksav_ref_{id}\">{name}</a>"));
            }
            Inline::Image(image) => self.write_image(image),
            Inline::Foreign(f) => {
                self.warn(
                    &format!("{} escape block", f.engine.name()),
                    "no EPUB equivalent — its source is kept as plain text".to_string(),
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

    /// A mark is an HTML element around its body, so marks compose by nesting
    /// and nothing is carried from one to the next.
    fn write_marked(&mut self, m: &Marked) {
        let (open, close): (String, &'static str) = match m.mark {
            Mark::Bold | Mark::Strong => ("<strong>".to_string(), "</strong>"),
            Mark::Italic | Mark::Emphasis => ("<em>".to_string(), "</em>"),
            Mark::Underline => ("<u>".to_string(), "</u>"),
            Mark::Strike => ("<s>".to_string(), "</s>"),
            Mark::Highlight => match super::paint::painted(&m.options) {
                Some(c) => {
                    let hex = escape_attr(&c.hex);
                    (
                        format!("<span style=\"background-color:#{hex}\">"),
                        "</span>",
                    )
                }
                None => ("<mark>".to_string(), "</mark>"),
            },
            Mark::Superscript => ("<sup>".to_string(), "</sup>"),
            Mark::Subscript => ("<sub>".to_string(), "</sub>"),
            Mark::SmallCaps => ("<span class=\"smallcaps\">".to_string(), "</span>"),
        };
        self.out.push_str(&open);
        self.write_inlines(&m.body);
        self.out.push_str(close);
    }

    fn write_call(&mut self, call: &Call) {
        if package::is_index_mark(call) {
            self.next_mark += 1;
            let key = format!("ksav_idx_{}", self.next_mark);
            let id = self.bookmark_id(&key);
            self.anchor_chapter.insert(id, self.chapter_xhtml.len());
            self.out
                .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
        }
        let name = call.command.name();
        match &call.command {
            Command::Vocab("מעבר_שורה") => {
                self.out.push_str("<br/>");
                return;
            }
            Command::Vocab("מעבר_עמוד") => {
                self.out.push_str("<span class=\"page-break\"></span>");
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
                "the document's own command has no EPUB equivalent — its text is kept".to_string(),
            ),
            Command::Vocab(_) => self.warn(
                &format!("#{name}"),
                "no EPUB equivalent — its text is kept".to_string(),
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
                        let s = s.clone();
                        self.write_text(&s);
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
                self.out.push_str("<br/>");
            }
            match &block.kind {
                BlockKind::Paragraph(inlines) => self.write_inlines(inlines),
                BlockKind::Heading(h) => {
                    self.next_heading += 1;
                    let bookmark = format!("ksav_toc_{}", self.next_heading);
                    let id = self.bookmark_id(&bookmark);
                    self.anchor_chapter.insert(id, self.chapter_xhtml.len());
                    self.out
                        .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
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
                            self.out.push_str("<br/>");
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
                    // A chunk anchor inside an inline flow is still an id.
                    let id = self.bookmark_id(&a.name);
                    self.anchor_chapter.insert(id, self.chapter_xhtml.len());
                    self.out
                        .push_str(&format!("<span id=\"ksav_ref_{id}\"></span>"));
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
                self.out.push_str("<br/>");
            }
            // A `\r` before the `\n` is not a character of the text.
            let line = line.strip_suffix('\r').unwrap_or(line);
            self.out.push_str(&escape_text(line));
        }
    }
}

// ---------------------------------------------------------------- lists and tables

impl Exporter<'_> {
    fn write_list(&mut self, list: &List, _level: u32) {
        let (open, close) = match list.kind {
            ListKind::Bullet => ("<ul>", "</ul>"),
            ListKind::Numbered => ("<ol>", "</ol>"),
            ListKind::HebrewNumbered => ("<ol class=\"hebrew\">", "</ol>"),
        };
        let start = list_start(list);
        if list.kind == ListKind::Bullet {
            self.out.push_str(open);
        } else if let Some(start) = start {
            let tag = if list.kind == ListKind::HebrewNumbered {
                "<ol class=\"hebrew\""
            } else {
                "<ol"
            };
            self.out.push_str(&format!("{tag} start=\"{start}\">"));
        } else {
            self.out.push_str(open);
        }
        for entry in &list.items {
            match entry {
                ListEntry::Item(flow) => {
                    self.out.push_str("<li>");
                    if flow.blocks.is_empty() {
                        self.out.push_str("</li>");
                        continue;
                    }
                    for (i, block) in flow.blocks.iter().enumerate() {
                        self.current_line = Some(self.doc.line_of_offset(block.span.from));
                        match &block.kind {
                            BlockKind::Paragraph(inlines) if i == 0 => {
                                self.write_inlines(inlines);
                            }
                            BlockKind::List(nested) => self.write_list(nested, _level + 1),
                            _ => self.write_block(block, _level + 1),
                        }
                    }
                    self.out.push_str("</li>");
                }
                ListEntry::Other(inline) => {
                    self.out.push_str("<li>");
                    let inline = inline.clone();
                    self.write_inline(&inline, &[], 0);
                    self.out.push_str("</li>");
                }
            }
        }
        self.out.push_str(close);
    }

    fn write_table(&mut self, table: &Table) {
        self.out.push_str("<table>");
        // HTML allows one `<thead>`, ahead of every data row. A header row after
        // a data row is an ordinary row whose cells are `<th>`.
        let mut in_header = false;
        let mut seen_data_row = false;
        for row in &table.rows {
            let has_header = !seen_data_row && row.iter().any(|c| c.header);
            if has_header && !in_header {
                self.out.push_str("<thead>");
                in_header = true;
            } else if !has_header && in_header {
                self.out.push_str("</thead>");
                in_header = false;
            }
            if !has_header {
                seen_data_row = true;
            }
            self.out.push_str("<tr>");
            for cell in row {
                self.write_cell(cell);
            }
            self.out.push_str("</tr>");
        }
        if in_header {
            self.out.push_str("</thead>");
        }
        self.out.push_str("</table>");
    }

    fn write_cell(&mut self, cell: &Cell) {
        let tag = if cell.header { "th" } else { "td" };
        let span = cell.span.max(1);
        if span > 1 {
            self.out.push_str(&format!("<{tag} colspan=\"{span}\">"));
        } else {
            self.out.push_str(&format!("<{tag}>"));
        }
        let before = self.out.len();
        self.write_flow(&cell.body);
        if self.out.len() == before {
            self.out.push_str("<p></p>");
        }
        self.out.push_str(&format!("</{tag}>"));
    }
}

// ---------------------------------------------------------------- notes, images

impl Exporter<'_> {
    fn write_note(&mut self, note: &Note) {
        // EPUB has no note inside a note restriction: the inner note is a
        // note of its own in the same series, its marker at the place it was
        // written and its aside beside its parent's, at any depth.
        self.warn_note_destination(note);
        self.note_count += 1;
        let id = self.note_count;
        self.out.push_str(&format!(
            "<a epub:type=\"noteref\" id=\"fnref{id}\" href=\"#fn{id}\">[{id}]</a>"
        ));
        let outer = std::mem::take(&mut self.out);
        // The asides of the notes inside this one go after it, not before.
        let at = self.notes.len();
        self.out.push_str(&format!(
            "<aside epub:type=\"footnote\" id=\"fn{id}\"><p><a href=\"#fnref{id}\">[{id}]</a> "
        ));
        let body = &note.body;
        let mut rest = 0usize;
        if let Some(block) = body.blocks.first() {
            if let BlockKind::Paragraph(inlines) = &block.kind {
                self.write_inlines(inlines);
                rest = 1;
            }
        }
        self.out.push_str("</p>");
        for block in body.blocks.iter().skip(rest) {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            self.write_block(block, 0);
        }
        self.out.push_str("</aside>");
        let aside = std::mem::replace(&mut self.out, outer);
        self.notes.insert(at, aside);
    }

    fn warn_note_destination(&mut self, note: &Note) {
        if let Some(region) = &note.region {
            self.warn(
                "region note",
                format!(
                    "a note in region \"{region}\" has no EPUB equivalent — kept as a footnote"
                ),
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
        let (_ext, media_type) = image_kind(&asset.bytes).expect("image_asset checked the kind");
        let index = if let Some(&i) = self.media_by_name.get(&image.asset) {
            i
        } else {
            self.next_media += 1;
            let (width_px, height_px) = image_size(&asset.bytes).unwrap_or((100.0, 100.0));
            let ext = image_kind(&asset.bytes).map(|(e, _)| e).unwrap_or("png");
            let file_name = format!("image{}.{ext}", self.next_media);
            self.media.push(Media {
                id: format!("img{}", self.next_media),
                file_name,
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
        let alt = escape_attr(&image.asset);
        self.out.push_str(&format!(
            "<img src=\"../images/{}\" alt=\"{alt}\" style=\"width:{w_cm:.2}cm;height:{h_cm:.2}cm\"/>",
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

const EPUB_MIME: &str = "application/epub+zip";
const XML_DECL: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";

impl Exporter<'_> {
    #[allow(clippy::vec_init_then_push)]
    fn finish(self) -> Exported {
        let lang = epub_lang(crate::effective_lang(self.cfg));
        let dir = if self.rtl_doc() { "rtl" } else { "ltr" };
        let title = if self.cfg.title.trim().is_empty() {
            "Ksav".to_string()
        } else {
            self.cfg.title.clone()
        };
        let mut entries = Vec::new();
        entries.push(ZipEntry::stored("mimetype", EPUB_MIME.as_bytes().to_vec()));
        entries.push(ZipEntry::xml("META-INF/container.xml", container_xml()));
        entries.push(ZipEntry::xml(
            "OEBPS/content.opf",
            self.opf_xml(&title, lang),
        ));
        entries.push(ZipEntry::xml(
            "OEBPS/nav.xhtml",
            self.nav_xhtml(&title, lang, dir),
        ));
        entries.push(ZipEntry::xml("OEBPS/style.css", self.style_css()));
        for (i, (_, xhtml)) in self.chapter_xhtml.iter().enumerate() {
            entries.push(ZipEntry::xml(
                format!("OEBPS/text/chapter{}.xhtml", i + 1),
                xhtml.clone(),
            ));
        }
        for media in &self.media {
            entries.push(ZipEntry::binary(
                format!("OEBPS/images/{}", media.file_name),
                media.bytes.clone(),
            ));
        }
        Exported {
            bytes: package::zip_package(&entries),
            warnings: self.warnings,
        }
    }

    fn opf_xml(&self, title: &str, lang: &str) -> String {
        let mut out = String::from(XML_DECL);
        out.push_str(&format!(
            "<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"pub-id\" xml:lang=\"{lang}\">\
             <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\
             <dc:identifier id=\"pub-id\">urn:ksav:{}</dc:identifier>\
             <dc:title>{}</dc:title>",
            simple_id(title),
            escape_text(title)
        ));
        if !self.cfg.author.is_empty() {
            out.push_str(&format!(
                "<dc:creator>{}</dc:creator>",
                escape_text(&self.cfg.author)
            ));
        }
        out.push_str(&format!(
            "<dc:language>{lang}</dc:language>\
             <meta property=\"dcterms:modified\">2020-01-01T00:00:00Z</meta>\
             </metadata><manifest>\
             <item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\
             <item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>"
        ));
        for i in 0..self.chapter_xhtml.len() {
            out.push_str(&format!(
                "<item id=\"chapter{}\" href=\"text/chapter{}.xhtml\" media-type=\"application/xhtml+xml\"/>",
                i + 1,
                i + 1
            ));
        }
        for media in &self.media {
            out.push_str(&format!(
                "<item id=\"{}\" href=\"images/{}\" media-type=\"{}\"/>",
                escape_attr(&media.id),
                escape_attr(&media.file_name),
                media.media_type
            ));
        }
        // A Hebrew book turns its pages right to left: without the spine's
        // direction a reader advances through the chapters backwards.
        if self.rtl_doc() {
            out.push_str("</manifest><spine page-progression-direction=\"rtl\">");
        } else {
            out.push_str("</manifest><spine>");
        }
        for i in 0..self.chapter_xhtml.len() {
            out.push_str(&format!("<itemref idref=\"chapter{}\"/>", i + 1));
        }
        out.push_str("</spine></package>");
        out
    }

    fn nav_xhtml(&self, title: &str, lang: &str, dir: &str) -> String {
        let mut out = String::from(XML_DECL);
        out.push_str(&format!(
            "<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xml:lang=\"{lang}\" lang=\"{lang}\" dir=\"{dir}\">\
             <head><meta charset=\"utf-8\"/><title>{}</title></head><body>\
             <nav epub:type=\"toc\" id=\"toc\"><h1>{}</h1><ol>",
            escape_text(title),
            escape_text(title)
        ));
        for (i, (chapter_title, _)) in self.chapter_xhtml.iter().enumerate() {
            out.push_str(&format!(
                "<li><a href=\"text/chapter{}.xhtml\">{}</a></li>",
                i + 1,
                escape_text(chapter_title)
            ));
        }
        out.push_str("</ol></nav></body></html>");
        out
    }

    fn style_css(&self) -> String {
        let cfg = self.cfg;
        let dir = if self.rtl_doc() { "rtl" } else { "ltr" };
        let align = if self.rtl_doc() { "right" } else { "left" };
        // A CSS string, so a quote, a brace or a line end in the font name is
        // dropped rather than closing the declaration.
        let font: String = cfg
            .font
            .chars()
            .filter(|c| !matches!(c, '"' | '\\' | '{' | '}' | ';' | '\n' | '\r'))
            .collect();
        format!(
            "html, body {{ direction: {dir}; }}\n\
             body {{ font-family: \"{font}\", serif; font-size: {size}pt; text-align: {align}; line-height: {line}; margin: 0 4%; white-space: pre-wrap; }}\n\
             p {{ margin: 0 0 0.4em; text-indent: {indent}em; }}\n\
             h1, h2, h3, h4, h5, h6, div[role=\"heading\"] {{ font-weight: bold; margin: 0.8em 0 0.3em; text-indent: 0; }}\n\
             .centered {{ text-align: center; }}\n\
             table {{ border-collapse: collapse; width: 100%; }}\n\
             th, td {{ border: 1px solid #000; padding: 0.2em 0.4em; }}\n\
             th {{ font-weight: bold; background-color: #d9d9d9; }}\n\
             .hebrew {{ list-style-type: hebrew; }}\n\
             .smallcaps {{ font-variant: small-caps; }}\n\
             .page-break {{ break-after: page; }}\n\
             aside {{ font-size: 0.9em; border-top: 1px solid #999; padding-top: 0.2em; }}\n\
             img {{ max-width: 100%; }}\n",
            size = cfg.size_pt.max(1.0),
            line = 1.0 + cfg.line_spacing_em.max(0.0),
            indent = if cfg.first_line_indent_em > 0.0 {
                cfg.first_line_indent_em
            } else {
                0.0
            },
        )
    }
}

/// HTML stops at `h6`, so a deeper heading is a role=heading element whose
/// `aria-level` and class keep the real depth rather than flattening to six.
fn heading_open(level: u32, centered: bool) -> String {
    if level <= 6 {
        let class = if centered { " class=\"centered\"" } else { "" };
        format!("<h{level}{class}>")
    } else {
        let class = if centered {
            format!("h{level} centered")
        } else {
            format!("h{level}")
        };
        format!("<div class=\"{class}\" role=\"heading\" aria-level=\"{level}\">")
    }
}

fn heading_close(level: u32) -> String {
    if level <= 6 {
        format!("</h{level}>")
    } else {
        "</div>".to_string()
    }
}

fn container_xml() -> String {
    format!(
        "{XML_DECL}<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\">\
         <rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles>\
         </container>"
    )
}

fn epub_lang(lang: &str) -> &str {
    match lang {
        "he" | "he-IL" => "he",
        "en" | "en-US" => "en",
        other => other,
    }
}

/// The book's identifier from its title: ASCII only, because a URN carrying raw
/// Hebrew is not a URN a checker accepts, and a hash of the title beside the
/// slug so two books with the same ASCII title do not share an identifier and
/// one book gets the same one every export.
fn simple_id(text: &str) -> String {
    let mut slug = String::new();
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.len() >= 24 {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    if slug.is_empty() {
        format!("ksav-{hash:016x}")
    } else {
        format!("ksav-{slug}-{:08x}", hash & 0xffff_ffff)
    }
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
    fn the_package_holds_every_part_an_epub_reader_opens() {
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

        // mimetype first and stored, as EPUB requires.
        assert_eq!(
            &exported.bytes[30 + 8..30 + 8 + EPUB_MIME.len()],
            EPUB_MIME.as_bytes()
        );
        assert_eq!(
            u16::from_le_bytes([exported.bytes[8], exported.bytes[9]]),
            0,
            "mimetype must be stored, not deflated"
        );
        let files = unzip_for_test(&exported.bytes);

        for part in [
            "mimetype",
            "META-INF/container.xml",
            "OEBPS/content.opf",
            "OEBPS/nav.xhtml",
            "OEBPS/style.css",
            "OEBPS/text/chapter1.xhtml",
            "OEBPS/images/image1.png",
        ] {
            assert!(files.contains_key(part), "missing {part}");
        }
        assert_eq!(files["mimetype"].as_slice(), EPUB_MIME.as_bytes());
        assert_eq!(files["OEBPS/images/image1.png"], png());

        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");
        for needle in [
            "xmlns=\"http://www.w3.org/1999/xhtml\"",
            "xmlns:epub=\"http://www.idpf.org/2007/ops\"",
            "xml:lang=\"he\"",
            "dir=\"rtl\"",
            "<h1>פרק <strong>ראשון</strong></h1>",
            "<strong>",
            "<em>",
            "<u>",
            "<s>",
            "<sup>",
            "<sub>",
            "class=\"smallcaps\"",
            "<mark>",
            "<a epub:type=\"noteref\" id=\"fnref1\" href=\"#fn1\">[1]</a>",
            "<aside epub:type=\"footnote\" id=\"fn1\">",
            "<a href=\"#fnref1\">[1]</a>",
            "<ul>",
            "<ol start=\"3\">",
            "<ol class=\"hebrew\">",
            "<table>",
            "<thead>",
            "<th>",
            "<td>",
            "<span id=\"ksav_ref_",
            "href=\"#ksav_ref_",
            "<img src=\"../images/image1.png\"",
            "&amp;",
            "&lt;",
            "<hr/>",
            "class=\"page-break\"",
            "style=\"text-align:center\"",
            "<h1 class=\"centered\">",
            "<h2>פרק משנה</h2>",
        ] {
            assert!(chapter.contains(needle), "chapter1.xhtml has no {needle}");
        }
        assert!(chapter.contains("הערת שוליים"));

        let opf = text_of(&files, "OEBPS/content.opf");
        for needle in [
            "version=\"3.0\"",
            "<dc:title>שערי עיון</dc:title>",
            "<dc:creator>המחבר</dc:creator>",
            "<dc:language>he</dc:language>",
            "properties=\"nav\"",
            "href=\"text/chapter1.xhtml\"",
            "href=\"images/image1.png\"",
            "<itemref idref=\"chapter1\"/>",
        ] {
            assert!(opf.contains(needle), "content.opf has no {needle}");
        }

        let nav = text_of(&files, "OEBPS/nav.xhtml");
        assert!(nav.contains("epub:type=\"toc\""));
        assert!(nav.contains("href=\"text/chapter1.xhtml\""));
        assert!(nav.contains("פרק ראשון"));

        let css = text_of(&files, "OEBPS/style.css");
        assert!(css.contains("direction: rtl"));
        assert!(css.contains("Frank Ruhl Hofshi"));

        let container = text_of(&files, "META-INF/container.xml");
        assert!(container.contains("full-path=\"OEBPS/content.opf\""));

        assert!(
            exported.warnings.is_empty(),
            "everything here has an EPUB form: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn a_top_level_heading_starts_a_new_chapter_with_its_own_nav_entry() {
        let body = "#כותרת1[פרק א]\nטקסט א.\n\n#כותרת1[פרק ב]\nטקסט ב.\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        assert!(files.contains_key("OEBPS/text/chapter1.xhtml"));
        assert!(files.contains_key("OEBPS/text/chapter2.xhtml"));
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        let two = text_of(&files, "OEBPS/text/chapter2.xhtml");
        assert!(one.contains("<h1>פרק א</h1>") && one.contains("טקסט א."));
        assert!(two.contains("<h1>פרק ב</h1>") && two.contains("טקסט ב."));
        assert!(!one.contains("טקסט ב."));
        let opf = text_of(&files, "OEBPS/content.opf");
        assert!(opf.contains("<itemref idref=\"chapter1\"/><itemref idref=\"chapter2\"/>"));
        let nav = text_of(&files, "OEBPS/nav.xhtml");
        assert!(nav.contains(">פרק א</a>") && nav.contains(">פרק ב</a>"));
    }

    #[test]
    fn what_epub_has_no_equivalent_for_keeps_its_text_and_warns() {
        let body = "\
#ערוץ(\"צד\", מיקום: \"צד\")
#אזור(\"מקורות\", מיקום: \"סוף\")

טקסט#הערה(ערוץ: \"צד\")[הערת צד]#הערה(אזור: \"מקורות\")[הערת אזור]#הערה[חיצונית#הערה[פנימית]].

#הצג_אזור(\"מקורות\")

טקסט #לטך(\"\\\\textbf{שלום}\") וגם #גופן_שונה(\"David Libre\")[נשמר] וגם $x^2$.
";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");

        for needle in [
            r"\textbf{שלום}",
            "נשמר",
            "$x^2$",
            "הערת צד",
            "הערת אזור",
            "חיצונית",
            "פנימית",
        ] {
            assert!(chapter.contains(needle), "kept text {needle} is missing");
        }
        let features: Vec<&str> = exported
            .warnings
            .iter()
            .map(|w| w.feature.as_str())
            .collect();
        for wanted in [
            "note channel",
            "region note",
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
        // EPUB has a real note inside a note: nothing is flattened, so no
        // warning names it.
        assert!(
            !features.contains(&"nested note"),
            "a nested note in EPUB is a note: {features:?}"
        );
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
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(chapter.contains("[missing.png]"));
        assert!(chapter.contains("<img src=\"../images/image1.png\""));
        assert!(files.contains_key("OEBPS/images/image1.png"));
        assert!(exported
            .warnings
            .iter()
            .any(|w| w.feature == "image" && w.detail.contains("missing.png")));
    }

    /// What an EPUB checker refuses and what a reader would lose: an identifier
    /// that has to be a URN, a second `<thead>` after a data row, a run of
    /// spaces, an anchor that was the whole paragraph, a reference into another
    /// chapter that pointed at nothing, and niqqud.
    #[test]
    fn identifiers_tables_anchors_and_niqqud_survive() {
        let body = "\
#כותרת1[פרק א]

#טבלה(עמודות: 2, תא[א], תא[ב], כותרת_תא[ג], כותרת_תא[ד])

#סמן(\"יסוד\") וטקסט עם #לטך(\"א  ב\").

בְּרֵאשִׁית בָּרָא אֱלֹהִים

#כותרת1[פרק ב]

וראו #הפניה(\"יסוד\") שוב.
";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let opf = text_of(&files, "OEBPS/content.opf");
        let identifier = opf
            .split("<dc:identifier id=\"pub-id\">")
            .nth(1)
            .and_then(|rest| rest.split('<').next())
            .expect("an identifier");
        assert!(
            identifier.is_ascii(),
            "a URN carrying non-ASCII characters: {identifier}"
        );
        assert!(identifier.starts_with("urn:ksav:ksav-"), "{identifier}");

        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(
            !one.contains("<thead>"),
            "a header row after a data row is not a thead"
        );
        assert!(
            one.contains("<th><p>ג</p></th>"),
            "the header cell keeps its th"
        );
        // A paragraph holding only an anchor still carries its id. The heading
        // above is the book's first anchor, so the anchor's own is the second.
        assert!(one.contains("<span id=\"ksav_ref_2\"></span>"));
        for word in ["בְּרֵאשִׁית", "בָּרָא", "אֱלֹהִים"] {
            assert!(one.contains(word), "the pointed word {word} was lost");
        }
        assert!(one.contains("א  ב"), "the run of spaces was lost");

        let two = text_of(&files, "OEBPS/text/chapter2.xhtml");
        assert!(
            two.contains("href=\"chapter1.xhtml#ksav_ref_2\""),
            "a reference into another chapter must link into that chapter: {two}"
        );
        assert!(
            two.contains(">1</a>"),
            "the reference prints the anchor's number"
        );
        assert!(one.contains("</span>1"), "the anchor prints its own number");

        let css = text_of(&files, "OEBPS/style.css");
        assert!(
            css.contains("white-space: pre-wrap"),
            "the stylesheet must keep the spaces the text carries"
        );
    }

    /// A reference written before the anchor it names lives in a later chapter:
    /// the bare fragment would point at nothing in its own file, so the link
    /// must name the file the anchor is in.
    #[test]
    fn a_forward_reference_links_into_the_later_chapter() {
        let body = "\
#כותרת1[פרק א]

וראו #הפניה(\"יסוד\").

#כותרת1[פרק ב]

#סמן(\"יסוד\") וטקסט.
";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        let two = text_of(&files, "OEBPS/text/chapter2.xhtml");
        assert!(two.contains("<span id=\"ksav_ref_2\"></span>"), "{two}");
        assert!(
            one.contains("href=\"chapter2.xhtml#ksav_ref_2\""),
            "a forward reference must link into the later chapter: {one}"
        );
    }

    /// A Hebrew book turns its pages right to left.
    #[test]
    fn the_spine_runs_right_to_left_for_a_hebrew_book() {
        let body = "טקסט.\n";
        let (_, files) = package(body, &rtl_setup(), &Assets::default());
        let opf = text_of(&files, "OEBPS/content.opf");
        assert!(
            opf.contains("<spine page-progression-direction=\"rtl\">"),
            "the spine of a Hebrew book runs right to left: {opf}"
        );
        let mut cfg = rtl_setup();
        cfg.dir = "ltr".to_string();
        let (_, files) = package(body, &cfg, &Assets::default());
        let opf = text_of(&files, "OEBPS/content.opf");
        assert!(
            opf.contains("<spine>"),
            "an English book keeps the default direction: {opf}"
        );
    }

    /// HTML headings stop at h6, so a deeper heading is a `role=heading` element
    /// with its real aria-level and class instead of being clamped to h6 (#484).
    #[test]
    fn headings_past_six_keep_their_depth_in_epub() {
        let (_, files) = package(
            "#כותרת(רמה: 10)[עשירית]\n\n#כותרת(רמה: 30)[שלשים]\n\nגוף.\n",
            &DocConfig::default(),
            &Assets::default(),
        );
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(
            chapter.contains("<div class=\"h10\" role=\"heading\" aria-level=\"10\">"),
            "{chapter}"
        );
        assert!(
            chapter.contains("<div class=\"h30\" role=\"heading\" aria-level=\"30\">"),
            "{chapter}"
        );
        let css = text_of(&files, "OEBPS/style.css");
        assert!(css.contains("div[role=\"heading\"]"), "{css}");
    }

    #[test]
    fn contents_is_a_list_of_anchored_heading_links() {
        let body = "#תוכן()\n\n#כותרת1[פרק א]\n\nטקסט.\n\n#כותרת2[סעיף]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        let two = text_of(&files, "OEBPS/text/chapter2.xhtml");
        assert!(one.contains("<nav class=\"contents\">"));
        assert!(one.contains("<ol class=\"toc\">"));
        assert!(one.contains("href=\"chapter2.xhtml#ksav_ref_"), "{one}");
        assert!(two.contains("<span id=\"ksav_ref_"), "{two}");
        for wanted in ["פרק א", "סעיף"] {
            assert!(
                one.contains(wanted),
                "{wanted} missing from contents: {one}"
            );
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
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(
            one.contains("</span>1"),
            "the anchor did not print its number: {one}"
        );
        assert!(
            one.contains(">1</a>"),
            "the reference did not print its number: {one}"
        );
    }

    #[test]
    fn contents_honours_its_depth_and_title() {
        let body = "#תוכן(עומק: 1, כותרת: \"ראשי\")\n\n#כותרת1[אחד]\n\n#כותרת2[שניים]\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        let nav = &one[one
            .find("<nav class=\"contents\">")
            .expect("a contents nav")
            ..one.find("</nav>").expect("a contents end")];
        assert!(nav.contains("ראשי"), "the contents title is missing: {nav}");
        assert!(nav.contains("אחד"), "{nav}");
        assert!(
            !nav.contains("שניים"),
            "a level-2 heading was listed under depth 1: {nav}"
        );
    }

    #[test]
    fn contents_lists_a_heading_inside_a_box_and_links_to_it() {
        let body = "#תוכן()\n\n#תיבה[#כותרת2[בפנים]]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(
            one.contains("<a href=\"#ksav_ref_"),
            "the boxed heading is missing from the contents: {one}"
        );
        assert!(one.contains("<span id=\"ksav_ref_"), "{one}");
        assert!(
            !exported.warnings.iter().any(|w| w.feature == "#תוכן"),
            "contents was warned about: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn a_topic_index_is_a_list_of_sorted_entries_linked_across_chapters() {
        let body = "#ערך(\"שבת\")[מלאכת בורר]\n\n#כותרת1[פרק א]\n\n#הערה[בפנים #ערך(\"תפילין\")[הנחת תפילין]#הערה_על_הערה[עמוק #ערך(\"שבת\", תת: \"הדלקה\")[נרות]]]\n\n#טבלה(עמודות: 1, תא[#ערך(\"גמרא\")[לימוד]])\n\n#כותרת1[מפתח]\n\n#מפתח_ענינים()\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let three = text_of(&files, "OEBPS/text/chapter3.xhtml");
        let heading = three.find("מפתח הענינים").expect("the index title");
        let index = &three[heading..];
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
        assert!(index.contains("href=\"chapter1.xhtml#ksav_ref_"), "{index}");
        assert!(index.contains("href=\"chapter2.xhtml#ksav_ref_"), "{index}");
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(one.contains("<span id=\"ksav_ref_"), "{one}");
        let two = text_of(&files, "OEBPS/text/chapter2.xhtml");
        assert!(two.contains("<span id=\"ksav_ref_"), "{two}");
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
        let one = text_of(&files, "OEBPS/text/chapter1.xhtml");
        let heading = one.find("מפתח המקורות").expect("the index title");
        let index = &one[heading..];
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
        assert!(index.contains("href=\"#ksav_ref_"), "{index}");
    }

    /// EPUB has no note-inside-a-note restriction: every depth is a real
    /// note in the same series, its marker where it was written and its
    /// aside beside its parent's, both ways linked.
    #[test]
    fn a_note_inside_a_note_is_a_real_note_four_deep() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף.\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");

        for id in 1..=4u32 {
            assert!(
                chapter.contains(&format!("id=\"fnref{id}\" href=\"#fn{id}\"")),
                "no noteref {id}: {chapter}"
            );
            assert!(
                chapter.contains(&format!("<aside epub:type=\"footnote\" id=\"fn{id}\">")),
                "no aside {id}: {chapter}"
            );
            assert!(
                chapter.contains(&format!("<a href=\"#fnref{id}\">[{id}]</a>")),
                "no back link {id}: {chapter}"
            );
        }
        // The inner asides follow the outer one.
        let mut last = 0;
        for id in 1..=4u32 {
            let at = chapter
                .find(&format!("<aside epub:type=\"footnote\" id=\"fn{id}\">"))
                .unwrap_or_else(|| panic!("no aside {id}: {chapter}"));
            assert!(at > last, "asides are out of order: {chapter}");
            last = at;
        }
        let positions: Vec<usize> = ["רמה1", "רמה2", "רמה3", "רמה4"]
            .into_iter()
            .map(|t| {
                chapter
                    .find(t)
                    .unwrap_or_else(|| panic!("{t} missing: {chapter}"))
            })
            .collect();
        assert!(
            positions.windows(2).all(|w| w[0] < w[1]),
            "note text is out of order: {chapter}"
        );
        assert!(
            !exported.warnings.iter().any(|w| w.feature == "nested note"),
            "a nested note in EPUB is a note: {:?}",
            exported.warnings
        );
    }

    /// A list, a table and a bold run inside a note keep their structure, and
    /// the notes inside them are real notes of the same series.
    #[test]
    fn a_list_a_table_and_a_nested_note_inside_a_note_keep_their_structure() {
        let body = "#הערה[פסקה\n\n#רשימה(פריט[אחד#הערה[ברשימה]])\n\n#טבלה(עמודות: 1, תא[בתא#הערה[בתא]])\n\n#הדגשה[מודגש]]\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");
        for needle in ["<ul>", "<table>", "<strong>", "ברשימה", "בתא", "מודגש"] {
            assert!(chapter.contains(needle), "{needle} missing: {chapter}");
        }
        assert!(
            chapter.contains("<aside epub:type=\"footnote\" id=\"fn3\">"),
            "{chapter}"
        );
    }

    /// A source citation and a Talmud reference print all their words in
    /// EPUB: the sefer and its place, the masechta and the daf.
    #[test]
    fn a_source_citation_and_a_gemara_keep_all_their_words() {
        let body = "ראו #ציון_מקור(\"ברכות\", מקום: \"ל״ה ע״א\") וכן #גמרא(\"שבת\", \"ג.\").\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let chapter = text_of(&files, "OEBPS/text/chapter1.xhtml");
        assert!(chapter.contains("ברכות ל״ה ע״א"), "{chapter}");
        assert!(chapter.contains("שבת ג."), "{chapter}");
    }
}
