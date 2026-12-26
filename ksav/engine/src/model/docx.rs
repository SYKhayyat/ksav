//! The model, written as a real Word document (OOXML, `.docx`) (#482).
//!
//! This is the fourth backend over the same [`Document`] tree as
//! [`super::typst`], [`super::latex`] and [`super::context`]. It writes the
//! parts Word opens: the body, the style sheet, the numbering definitions, the
//! real footnotes, the relationships, and the media files, all inside one zip.
//! It does not read HTML and it does not compile the page: what a Word file
//! holds is a flow of text with formatting, which is what the model is.
//!
//! # What crosses, and what keeps its text
//!
//! Paragraphs, headings, the marks Word has, the three list kinds, tables
//! (cell spans included), footnotes, images, anchors and references cross as
//! Word constructs. RTL documents carry `<w:bidi/>` on their paragraphs, Hebrew
//! runs carry `<w:rtl/>`, and the complex-script font is named on every run and
//! in the style defaults.
//!
//! A construct Word has no equivalent for is never dropped silently: its text
//! is written as ordinary text (or its note as an ordinary footnote) and a
//! [`Warning`] names it, once, with the line it came from. That is what
//! `warnings` in the service answer is.
//!
//! # Html is not a source of truth
//!
//! The old export took Typst's HTML and put it in a Word envelope under a
//! `.doc` name. It lost everything the HTML flattens — channels, regions, the
//! distinction between a note and a sentence — and Word showed the writer a web
//! page. This module reads the model instead, the same tree `tests/model.rs`
//! proves is the document.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;

use super::package;
use super::paint;
use super::{
    Block, BlockKind, Call, Cell, ChannelDecl, Command, Contents, Document, Flow, Foreign, Heading,
    Image, Index, Inline, List, ListEntry, ListKind, Mark, Marked, Note, Opt, Placement, Table,
    Unit, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// A `.docx` package and the list of things Word could not be told about.
#[derive(Debug, Clone)]
pub struct Exported {
    /// The zip bytes of the OOXML package.
    pub bytes: Vec<u8>,
    /// One entry per thing that had no Word equivalent and was kept as text.
    pub warnings: Vec<Warning>,
}

/// A construct Word has no equivalent for, and what became of its text.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Warning {
    /// What in the document had no Word equivalent — a destination, a command,
    /// an escape block, a note inside a note.
    pub feature: String,
    /// What was done instead, in a sentence the writer can act on.
    pub detail: String,
    /// The 1-based line of the source it came from, when the node carried a
    /// span.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

/// Write a document as a real OOXML (`.docx`) package.
#[must_use]
pub fn export(doc: &Document, assets: &Assets) -> Exported {
    let parts = extra_parts(&doc.setup);
    let mut next_rid = 5u32; // rId1..rId4 are styles, settings, numbering, footnotes.
    let mut placed = Vec::with_capacity(parts.len());
    for mut part in parts {
        part.rel_id = format!("rId{next_rid}");
        next_rid += 1;
        placed.push(part);
    }
    let mut x = Exporter {
        doc,
        cfg: &doc.setup,
        assets,
        out: String::new(),
        footnotes: Vec::new(),
        footnote_count: 0,
        media: Vec::new(),
        media_by_name: HashMap::new(),
        next_rid,
        next_drawing: 0,
        bookmarks: HashMap::new(),
        next_bookmark: 0,
        nums: Vec::new(),
        warnings: Vec::new(),
        warned: HashSet::new(),
        current_line: None,
        base_bold: false,
        in_note: false,
        note_stack: Vec::new(),
        channels: channel_placements(&doc.body),
        parts: placed,
        toc_entries: package::contents_entries(&doc.body),
        next_heading: 0,
        index_marks: package::collect_index_marks(&doc.body),
        next_mark: 0,
        short_note_key: 0,
        anchor_numbers: package::anchor_numbers(&doc.body),
    };
    x.write_flow(&doc.body);
    x.finish()
}

// ---------------------------------------------------------------- the walk

struct Exporter<'a> {
    doc: &'a Document,
    cfg: &'a DocConfig,
    assets: &'a Assets,
    out: String,
    footnotes: Vec<String>,
    footnote_count: u32,
    media: Vec<Media>,
    media_by_name: HashMap<String, usize>,
    next_rid: u32,
    next_drawing: u32,
    bookmarks: HashMap<String, u32>,
    next_bookmark: u32,
    nums: Vec<NumDef>,
    warnings: Vec<Warning>,
    warned: HashSet<String>,
    current_line: Option<usize>,
    base_bold: bool,
    in_note: bool,
    /// The notes whose text is open right now, outermost first. Word refuses
    /// a footnote reference inside a footnote, so a note inside a note is
    /// kept as a numbered child note gathered under its parent (see
    /// [`Exporter::write_child_note`]); the stack carries each open note's
    /// label and the child notes gathered under it.
    note_stack: Vec<NoteFrame>,
    channels: HashMap<String, Option<Placement>>,
    parts: Vec<ExtraPart>,
    toc_entries: Vec<package::ContentsEntry>,
    next_heading: u32,
    index_marks: Vec<package::IndexMark>,
    next_mark: u32,
    /// Short bookmark keys for nested notes past the name-length Word allows.
    short_note_key: u32,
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
    rid: String,
    file_name: String,
    ext: &'static str,
    content_type: &'static str,
    width_px: f64,
    height_px: f64,
    bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
struct NumDef {
    id: u32,
    abstract_id: u32,
    level: u32,
    start: Option<u32>,
}

#[derive(Debug, Clone)]
struct ExtraPart {
    name: String,
    rel_id: String,
    rel_type: &'static str,
    content_type: &'static str,
    ref_kind: Option<(&'static str, &'static str)>,
    xml: String,
}

#[derive(Debug, Clone, Default)]
struct Props {
    rstyle: Option<&'static str>,
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    highlight: Option<String>,
    vert: Option<&'static str>,
    small_caps: bool,
    rtl: Option<bool>,
}

#[derive(Debug, Clone, Copy)]
struct ListCtx {
    num_id: u32,
    ilvl: u32,
}

#[derive(Default)]
struct ParaExtra<'a> {
    indent: Option<(i32, i32)>,
    rule: bool,
    page_break: bool,
    prefix: Option<&'a str>,
    outline: Option<u32>,
}

impl Exporter<'_> {
    fn rtl_doc(&self) -> bool {
        self.cfg.dir != "ltr"
    }

    fn warn(&mut self, feature: &str, detail: String) {
        let key = format!("{feature}|{detail}");
        if self.warned.insert(key) {
            self.warnings.push(Warning {
                feature: feature.to_string(),
                detail,
                line: self.current_line,
            });
        }
    }

    fn write_flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            self.write_block(block, None, 0);
        }
    }

    fn write_block(&mut self, block: &Block, list: Option<ListCtx>, level: u32) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.write_paragraph_block(inlines, list),
            BlockKind::Heading(h) => self.write_heading(h),
            BlockKind::Contents(c) => self.write_contents(c),
            BlockKind::Index(i) => self.write_index(i),
            BlockKind::List(l) => self.write_list(l, level),
            BlockKind::Table(t) => {
                // Two `w:tbl` elements with nothing between them are merged by
                // Word; a paragraph keeps them separate tables.
                if self.out.ends_with("</w:tbl>") {
                    self.out.push_str("<w:p/>");
                }
                self.write_table(t);
            }
            BlockKind::Channel(_) | BlockKind::Region(_) | BlockKind::Define(_) => {}
            BlockKind::ShowRegion(show) => {
                self.warn(
                    "region shown",
                    format!(
                        "region \"{}\" has no Word equivalent — its notes are kept as Word footnotes where they were written",
                        show.name
                    ),
                );
            }
            BlockKind::Anchor(a) => {
                let id = self.bookmark_id(&a.name);
                self.out.push_str("<w:p><w:pPr>");
                self.push_bidi();
                self.out.push_str("</w:pPr>");
                self.out.push_str(&format!(
                    "<w:bookmarkStart w:id=\"{id}\" w:name=\"ksav_ref_{id}\"/><w:bookmarkEnd w:id=\"{id}\"/>"
                ));
                self.out.push_str("</w:p>");
            }
            BlockKind::Parallel(p) => {
                self.warn(
                    "parallel text",
                    format!(
                        "a parallel text in {} has no Word equivalent — both sides are kept one after the other",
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
                self.paragraph(
                    &[Inline::Text(source)],
                    None,
                    None,
                    None,
                    ParaExtra::default(),
                );
            }
        }
    }

    fn write_heading(&mut self, h: &Heading) {
        let level = h.level.max(1);
        let style = format!("Heading{level}");
        let align = align_option(&h.options);
        self.next_heading += 1;
        let bookmark = format!("ksav_toc_{}", self.next_heading);
        let id = self.bookmark_id(&bookmark);
        self.open_paragraph(
            Some(&style),
            None,
            align,
            &ParaExtra {
                outline: (level <= 9).then_some(level - 1),
                ..ParaExtra::default()
            },
        );
        self.out.push_str(&format!(
            "<w:bookmarkStart w:id=\"{id}\" w:name=\"{bookmark}\"/>"
        ));
        let props = Props {
            bold: self.base_bold,
            ..Props::default()
        };
        self.write_inlines(&h.body, &props);
        self.out
            .push_str(&format!("<w:bookmarkEnd w:id=\"{id}\"/>"));
        self.close_paragraph();
    }

    /// A real Word table of contents: a `TOC` field whose result is the
    /// document's headings, each one linked to its heading's bookmark.
    fn write_contents(&mut self, contents: &Contents) {
        let depth = package::contents_depth(&contents.options);
        let entries: Vec<package::ContentsEntry> = self
            .toc_entries
            .iter()
            .filter(|entry| depth.is_none_or(|d| entry.level <= d))
            .cloned()
            .collect();
        if let Some(title) =
            package::contents_title(&contents.options, crate::config::effective_lang(self.cfg))
        {
            let align = self.default_align();
            self.open_paragraph(
                Some("Heading1"),
                None,
                Some(align),
                &ParaExtra {
                    outline: Some(0),
                    ..ParaExtra::default()
                },
            );
            let props = Props {
                bold: self.base_bold,
                ..Props::default()
            };
            self.write_text(&title, &props);
            self.close_paragraph();
        }
        if entries.is_empty() {
            self.out.push_str(
                "<w:p><w:pPr></w:pPr><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r>\
                 <w:r><w:instrText xml:space=\"preserve\"> TOC \\o \"1-9\" \\h \\z \\u </w:instrText></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"end\"/></w:r></w:p>",
            );
            return;
        }
        let last = entries.len() - 1;
        for (i, entry) in entries.iter().enumerate() {
            let indent = i32::try_from(entry.level.saturating_sub(1))
                .unwrap_or(9)
                .min(9)
                * 360;
            self.out.push_str("<w:p><w:pPr>");
            self.push_bidi();
            self.push_spacing();
            if indent > 0 {
                self.out.push_str(&format!("<w:ind w:left=\"{indent}\"/>"));
            }
            let align = self.default_align();
            self.out.push_str(&format!("<w:jc w:val=\"{align}\"/>"));
            self.out.push_str("</w:pPr>");
            if i == 0 {
                self.out.push_str(
                    "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r>\
                     <w:r><w:instrText xml:space=\"preserve\"> TOC \\o \"1-9\" \\h \\z \\u </w:instrText></w:r>\
                     <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>",
                );
            }
            self.out.push_str(&format!(
                "<w:hyperlink w:anchor=\"ksav_toc_{}\">",
                entry.index
            ));
            let props = Props {
                rstyle: Some("Hyperlink"),
                ..Props::default()
            };
            self.write_text(&entry.text, &props);
            self.out.push_str("</w:hyperlink>");
            if i == last {
                self.out
                    .push_str("<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>");
            }
            self.out.push_str("</w:p>");
        }
    }

    /// A collected list: the title, group headings, and one entry per line,
    /// each entry linked to the bookmarks on the marks it collects.
    fn write_index(&mut self, index: &Index) {
        let marks = self.index_marks.clone();
        let list = package::index_list(&index.kind, &index.options, &marks);
        if list.is_empty() {
            return;
        }
        if let Some(title) = &list.title {
            let level = list.heading_level.max(1);
            let style = format!("Heading{level}");
            let align = self.default_align();
            self.open_paragraph(
                Some(&style),
                None,
                Some(align),
                &ParaExtra {
                    outline: (level <= 9).then_some(level - 1),
                    ..ParaExtra::default()
                },
            );
            let props = Props {
                bold: self.base_bold,
                ..Props::default()
            };
            self.write_text(title, &props);
            self.close_paragraph();
        }
        for item in &list.items {
            match item {
                package::IndexItem::Group(text) => {
                    let align = self.default_align();
                    self.out.push_str("<w:p><w:pPr>");
                    self.push_bidi();
                    self.push_spacing();
                    self.out.push_str(&format!("<w:jc w:val=\"{align}\"/>"));
                    self.out.push_str("</w:pPr>");
                    let props = Props {
                        bold: true,
                        ..Props::default()
                    };
                    self.write_text(text, &props);
                    self.out.push_str("</w:p>");
                }
                package::IndexItem::Entry(entry) => {
                    let align = self.default_align();
                    self.out.push_str("<w:p><w:pPr>");
                    self.push_bidi();
                    self.push_spacing();
                    if entry.indent > 0 {
                        let indent = i32::from(entry.indent) * 360;
                        self.out.push_str(&format!("<w:ind w:left=\"{indent}\"/>"));
                    }
                    self.out.push_str(&format!("<w:jc w:val=\"{align}\"/>"));
                    self.out.push_str("</w:pPr>");
                    if !entry.text.is_empty() {
                        let props = Props {
                            bold: entry.bold,
                            ..Props::default()
                        };
                        self.write_text(&entry.text, &props);
                    }
                    for (i, anchor) in entry.anchors.iter().enumerate() {
                        if !entry.text.is_empty() || i > 0 {
                            let props = Props::default();
                            self.write_text(" ", &props);
                        }
                        let key = format!("ksav_idx_{anchor}");
                        let id = self.bookmark_id(&key);
                        self.out
                            .push_str(&format!("<w:hyperlink w:anchor=\"ksav_ref_{id}\">"));
                        let props = Props {
                            rstyle: Some("Hyperlink"),
                            ..Props::default()
                        };
                        self.write_text(&(i + 1).to_string(), &props);
                        self.out.push_str("</w:hyperlink>");
                    }
                    self.out.push_str("</w:p>");
                }
            }
        }
    }

    fn write_paragraph_block(&mut self, inlines: &[Inline], list: Option<ListCtx>) {
        match para_shape(inlines) {
            ParaShape::Heading(level, centered) => {
                let Some(call) = single_call(inlines) else {
                    return;
                };
                let level = level.max(1);
                // `#שער` and `#תת_שער` are the title page, as Word names it,
                // not a numbered heading: the importer reads Title/Subtitle
                // back as those commands (#418 is the same distinction from
                // the Org side).
                let style = match (centered, level) {
                    (true, 1) => "Title".to_string(),
                    (true, 2) => "Subtitle".to_string(),
                    _ => format!("Heading{level}"),
                };
                let align = if centered { Some("center") } else { None };
                self.paragraph_call(
                    call,
                    Some(&style),
                    list,
                    align,
                    ParaExtra {
                        outline: (level <= 9).then_some(level - 1),
                        ..ParaExtra::default()
                    },
                );
            }
            ParaShape::Align(align) => {
                let Some(call) = single_call(inlines) else {
                    return;
                };
                self.paragraph_call(call, None, list, Some(align), ParaExtra::default());
            }
            ParaShape::Rule => {
                self.paragraph(
                    &[],
                    None,
                    list,
                    None,
                    ParaExtra {
                        rule: true,
                        ..ParaExtra::default()
                    },
                );
            }
            ParaShape::PageBreak => {
                self.paragraph(
                    &[],
                    None,
                    list,
                    None,
                    ParaExtra {
                        page_break: true,
                        ..ParaExtra::default()
                    },
                );
            }
            ParaShape::Normal => {
                self.paragraph(inlines, None, list, None, ParaExtra::default());
            }
        }
    }

    fn paragraph_call(
        &mut self,
        call: &Call,
        style: Option<&str>,
        list: Option<ListCtx>,
        align: Option<&str>,
        extra: ParaExtra<'_>,
    ) {
        self.open_paragraph(style, list, align, &extra);
        let props = Props {
            bold: self.base_bold,
            ..Props::default()
        };
        self.write_call_content(call, &props);
        self.close_paragraph();
    }

    fn paragraph(
        &mut self,
        inlines: &[Inline],
        style: Option<&str>,
        list: Option<ListCtx>,
        align: Option<&str>,
        extra: ParaExtra<'_>,
    ) {
        if style.is_none()
            && list.is_none()
            && !extra.rule
            && !extra.page_break
            && extra.prefix.is_none()
            && !has_visible(inlines)
        {
            return;
        }
        self.open_paragraph(style, list, align, &extra);
        if let Some(prefix) = extra.prefix {
            self.out.push_str(prefix);
        }
        if extra.page_break {
            self.out.push_str("<w:r><w:br w:type=\"page\"/></w:r>");
        } else if !extra.rule {
            let props = Props {
                bold: self.base_bold,
                ..Props::default()
            };
            self.write_inlines(inlines, &props);
        }
        self.close_paragraph();
    }

    /// Open a paragraph and its properties.
    fn open_paragraph(
        &mut self,
        style: Option<&str>,
        list: Option<ListCtx>,
        align: Option<&str>,
        extra: &ParaExtra<'_>,
    ) {
        let pstyle = style.or(if self.in_note {
            Some("FootnoteText")
        } else {
            None
        });
        self.out.push_str("<w:p>");
        self.out.push_str("<w:pPr>");
        if let Some(s) = pstyle {
            self.out.push_str(&format!("<w:pStyle w:val=\"{s}\"/>"));
        }
        if style.is_some_and(|s| s.starts_with("Heading")) {
            self.out.push_str("<w:keepNext/>");
        }
        if let Some(ctx) = list {
            self.push_num_pr(ctx);
        }
        if extra.rule {
            self.out.push_str(
                "<w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"1\" w:color=\"auto\"/></w:pBdr>",
            );
        }
        self.push_bidi();
        self.push_spacing();
        let first_line = (self.cfg.first_line_indent_em * self.cfg.size_pt * 20.0).round() as i32;
        let mut ind = String::new();
        if let Some((left, right)) = extra.indent {
            ind.push_str(&format!(" w:left=\"{left}\" w:right=\"{right}\""));
        }
        if first_line > 0 {
            ind.push_str(&format!(" w:firstLine=\"{first_line}\""));
        }
        if !ind.is_empty() {
            self.out.push_str(&format!("<w:ind{ind}/>"));
        }
        let jc = align.unwrap_or_else(|| self.default_align());
        self.out.push_str(&format!("<w:jc w:val=\"{jc}\"/>"));
        if let Some(level) = extra.outline {
            self.out
                .push_str(&format!("<w:outlineLvl w:val=\"{level}\"/>"));
        }
        self.out.push_str("</w:pPr>");
    }

    fn close_paragraph(&mut self) {
        self.out.push_str("</w:p>");
    }

    fn push_bidi(&mut self) {
        if self.rtl_doc() {
            self.out.push_str("<w:bidi/>");
        }
    }

    fn push_num_pr(&mut self, ctx: ListCtx) {
        self.out.push_str(&format!(
            "<w:numPr><w:ilvl w:val=\"{}\"/><w:numId w:val=\"{}\"/></w:numPr>",
            ctx.ilvl, ctx.num_id
        ));
    }

    fn push_spacing(&mut self) {
        let leading = (1.0 + self.cfg.line_spacing_em.max(0.0)) * 240.0;
        let line = leading.round() as i64;
        let after = (self.cfg.para_spacing_em.max(0.0) * self.cfg.size_pt * 20.0).round() as i64;
        self.out.push_str(&format!(
            "<w:spacing w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"auto\"/>"
        ));
    }

    fn default_align(&self) -> &'static str {
        let named = crate::sanitize_text_align(&self.cfg.text_align);
        if !named.is_empty() {
            return match named.as_str() {
                "right" => "right",
                "center" => "center",
                "left" => "left",
                _ => "both",
            };
        }
        if self.cfg.justify {
            "both"
        } else if self.rtl_doc() {
            "right"
        } else {
            "left"
        }
    }
}

// ---------------------------------------------------------------- inline nodes

impl Exporter<'_> {
    fn write_inlines(&mut self, inlines: &[Inline], props: &Props) {
        for (i, inline) in inlines.iter().enumerate() {
            self.write_inline(inline, props, inlines, i);
        }
    }

    fn write_inline(&mut self, inline: &Inline, props: &Props, inlines: &[Inline], i: usize) {
        match inline {
            Inline::Text(t) => self.write_text(t, props),
            Inline::Space => self.write_text(" ", props),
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
                self.write_text(mark, props);
            }
            Inline::Comment(_) => {}
            Inline::Marked(m) => self.write_marked(m, props),
            Inline::Note(n) => self.write_note(n, props),
            Inline::Anchor(a) => {
                let id = self.bookmark_id(&a.name);
                self.out.push_str(&format!(
                    "<w:bookmarkStart w:id=\"{id}\" w:name=\"ksav_ref_{id}\"/><w:bookmarkEnd w:id=\"{id}\"/>"
                ));
                if let Some(number) = self.anchor_numbers.get(&a.name) {
                    let props = props.clone();
                    self.write_text(&number.to_string(), &props);
                }
            }
            Inline::Reference(r) => {
                let id = self.bookmark_id(&r.name);
                let props = Props {
                    rstyle: Some("Hyperlink"),
                    ..props.clone()
                };
                let shown = self
                    .anchor_numbers
                    .get(&r.name)
                    .map_or_else(|| "?".to_string(), u32::to_string);
                self.out
                    .push_str(&format!("<w:hyperlink w:anchor=\"ksav_ref_{id}\">"));
                self.write_text(&shown, &props);
                self.out.push_str("</w:hyperlink>");
            }
            Inline::Image(image) => self.write_image(image, props),
            Inline::Foreign(f) => self.write_foreign(f, props),
            Inline::Call(c) => self.write_call(c, props),
            Inline::Raw(raw) => {
                self.warn("Typst source", super::capability::describe(&raw.why));
                let source = raw.source.clone();
                self.write_text(&source, props);
            }
        }
    }

    fn write_marked(&mut self, m: &Marked, props: &Props) {
        let mut p = props.clone();
        match m.mark {
            Mark::Bold | Mark::Strong => p.bold = true,
            Mark::Italic | Mark::Emphasis => p.italic = true,
            Mark::Underline => p.underline = true,
            Mark::Strike => p.strike = true,
            Mark::Highlight => {
                p.highlight = Some(match paint::painted(&m.options) {
                    Some(c) => format!("fill:{}", c.hex),
                    None => "yellow".to_string(),
                });
            }
            Mark::Superscript => p.vert = Some("superscript"),
            Mark::Subscript => p.vert = Some("subscript"),
            Mark::SmallCaps => p.small_caps = true,
        }
        self.write_inlines(&m.body, &p);
    }

    fn write_foreign(&mut self, f: &Foreign, props: &Props) {
        self.warn(
            &format!("{} escape block", f.engine.name()),
            "no Word equivalent — its source is kept as plain text".to_string(),
        );
        let source = f.source.clone();
        self.write_text(&source, props);
    }

    fn write_call(&mut self, call: &Call, props: &Props) {
        if package::is_index_mark(call) {
            self.next_mark += 1;
            let key = format!("ksav_idx_{}", self.next_mark);
            let id = self.bookmark_id(&key);
            self.out.push_str(&format!(
                "<w:bookmarkStart w:id=\"{id}\" w:name=\"ksav_ref_{id}\"/><w:bookmarkEnd w:id=\"{id}\"/>"
            ));
        }
        let name = call.command.name();
        match &call.command {
            Command::Vocab("מעבר_שורה") => {
                self.out.push_str("<w:r><w:br/></w:r>");
                return;
            }
            Command::Vocab("מעבר_עמוד") => {
                self.out.push_str("<w:r><w:br w:type=\"page\"/></w:r>");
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
                self.write_call_content(call, props);
                return;
            }
            _ => {}
        }
        match &call.command {
            Command::Own(_) => self.warn(
                &format!("#{name}"),
                "the document's own command has no Word equivalent — its text is kept".to_string(),
            ),
            Command::Vocab(_) => self.warn(
                &format!("#{name}"),
                "no Word equivalent — its text is kept".to_string(),
            ),
        }
        self.write_call_content(call, props);
    }

    fn write_call_content(&mut self, call: &Call, props: &Props) {
        let Some(args) = &call.args else {
            return;
        };
        if let Some(text) = package::mark_printed(call) {
            self.write_text(&text, props);
            return;
        }
        let mut wrote = false;
        for value in &args.positional {
            match value {
                Value::Content(flow) => {
                    self.write_flow_inline(flow, props);
                    wrote = true;
                }
                Value::Inline(inline) => {
                    self.write_inline(inline, props, &[], 0);
                    wrote = true;
                }
                _ => {}
            }
        }
        if !wrote {
            for value in &args.positional {
                match value {
                    Value::Str(s) => {
                        self.write_text(s, props);
                        return;
                    }
                    Value::Int(n) => {
                        let n = n.to_string();
                        self.write_text(&n, props);
                        return;
                    }
                    _ => {}
                }
            }
        }
    }

    fn write_flow_inline(&mut self, flow: &Flow, props: &Props) {
        for (i, block) in flow.blocks.iter().enumerate() {
            if i > 0 {
                // A break is a run-level element: `<w:br/>` beside `<w:p>` is not
                // WordprocessingML.
                self.out.push_str("<w:r><w:br/></w:r>");
            }
            match &block.kind {
                BlockKind::Paragraph(inlines) => self.write_inlines(inlines, props),
                BlockKind::Heading(h) => {
                    self.next_heading += 1;
                    let bookmark = format!("ksav_toc_{}", self.next_heading);
                    let id = self.bookmark_id(&bookmark);
                    self.out.push_str(&format!(
                        "<w:bookmarkStart w:id=\"{id}\" w:name=\"{bookmark}\"/>"
                    ));
                    self.write_inlines(&h.body, props);
                    self.out
                        .push_str(&format!("<w:bookmarkEnd w:id=\"{id}\"/>"));
                }
                BlockKind::List(l) => {
                    for (j, entry) in l.items.iter().enumerate() {
                        if j > 0 {
                            self.write_text(" ", props);
                        }
                        match entry {
                            ListEntry::Item(item) => self.write_flow_inline(item, props),
                            ListEntry::Other(inline) => self.write_inline(inline, props, &[], 0),
                        }
                    }
                }
                BlockKind::Table(t) => {
                    for (r, row) in t.rows.iter().enumerate() {
                        if r > 0 {
                            self.out.push_str("<w:r><w:br/></w:r>");
                        }
                        for (c, cell) in row.iter().enumerate() {
                            if c > 0 {
                                self.write_text(" ", props);
                            }
                            self.write_flow_inline(&cell.body, props);
                        }
                    }
                }
                BlockKind::Raw(raw) => {
                    self.warn("Typst source", super::capability::describe(&raw.why));
                    let source = raw.source.clone();
                    self.write_text(&source, props);
                }
                BlockKind::Parallel(p) => {
                    let (left, right) = super::parallel::sides(p);
                    self.write_flow_inline(&left, props);
                    self.write_text(" ", props);
                    self.write_flow_inline(&right, props);
                }
                BlockKind::Anchor(a) => {
                    // A chunk anchor inside an inline flow is still a bookmark.
                    let id = self.bookmark_id(&a.name);
                    self.out.push_str(&format!(
                        "<w:bookmarkStart w:id=\"{id}\" w:name=\"ksav_ref_{id}\"/><w:bookmarkEnd w:id=\"{id}\"/>"
                    ));
                }
                BlockKind::Channel(_)
                | BlockKind::Region(_)
                | BlockKind::Define(_)
                | BlockKind::ShowRegion(_)
                | BlockKind::Contents(_)
                | BlockKind::Index(_) => {}
            }
        }
    }

    fn write_text(&mut self, text: &str, props: &Props) {
        for (line_no, line) in text.split('\n').enumerate() {
            if line_no > 0 {
                // Both are run-level elements; Word reads neither beside `<w:p>`.
                self.out.push_str("<w:r><w:br/></w:r>");
            }
            // A `\r` left before the `\n` is not a character of the text: XML
            // line-ending normalisation would turn it into a second break.
            let line = line.strip_suffix('\r').unwrap_or(line);
            for (i, segment) in line.split('\t').enumerate() {
                if i > 0 {
                    self.out.push_str("<w:r><w:tab/></w:r>");
                }
                if !segment.is_empty() {
                    self.write_run(segment, props);
                }
            }
        }
    }

    fn write_run(&mut self, text: &str, props: &Props) {
        let rtl = props.rtl.unwrap_or_else(|| has_hebrew(text));
        let rpr = self.run_props(props, rtl);
        self.out.push_str("<w:r>");
        self.out.push_str(&rpr);
        self.out.push_str(&format!(
            "<w:t xml:space=\"preserve\">{}</w:t>",
            escape_text(text)
        ));
        self.out.push_str("</w:r>");
    }

    fn run_props(&self, props: &Props, rtl: bool) -> String {
        let mut out = String::from("<w:rPr>");
        if let Some(style) = props.rstyle {
            out.push_str(&format!("<w:rStyle w:val=\"{style}\"/>"));
        }
        let font = escape_attr(&self.cfg.font);
        let size = (self.cfg.size_pt.max(1.0) * 2.0).round() as i64;
        out.push_str(&format!(
            "<w:rFonts w:ascii=\"{font}\" w:hAnsi=\"{font}\" w:cs=\"{font}\"{} />",
            if rtl { " w:hint=\"cs\"" } else { "" }
        ));
        if props.bold || self.base_bold {
            out.push_str("<w:b/><w:bCs/>");
        }
        if props.italic {
            out.push_str("<w:i/><w:iCs/>");
        }
        if props.small_caps {
            out.push_str("<w:smallCaps/>");
        }
        if props.strike {
            out.push_str("<w:strike/>");
        }
        out.push_str(&format!(
            "<w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>"
        ));
        // CT_RPr is a sequence and Word reads it in order: `highlight`, then `u`,
        // then `shd`. A shaded fill written before the underline is a run Word
        // reads out of sequence.
        if let Some(hl) = &props.highlight {
            if !hl.starts_with("fill:") {
                out.push_str(&format!("<w:highlight w:val=\"{}\"/>", escape_attr(hl)));
            }
        }
        if props.underline {
            out.push_str("<w:u w:val=\"single\"/>");
        }
        if let Some(hl) = &props.highlight {
            if let Some(hex) = hl.strip_prefix("fill:") {
                out.push_str(&format!(
                    "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{}\"/>",
                    escape_attr(hex)
                ));
            }
        }
        if let Some(vert) = props.vert {
            out.push_str(&format!("<w:vertAlign w:val=\"{vert}\"/>"));
        }
        if rtl {
            out.push_str("<w:rtl/>");
        }
        out.push_str("</w:rPr>");
        out
    }
}

// ---------------------------------------------------------------- lists and tables

impl Exporter<'_> {
    fn write_list(&mut self, list: &List, level: u32) {
        let start = list_start(list);
        let ilvl = level.min(8);
        let num_id = self.new_num(list.kind, start, ilvl);
        for entry in &list.items {
            match entry {
                ListEntry::Item(flow) => {
                    if flow.blocks.is_empty() {
                        self.paragraph(
                            &[],
                            None,
                            Some(ListCtx { num_id, ilvl }),
                            None,
                            ParaExtra::default(),
                        );
                        continue;
                    }
                    for (i, block) in flow.blocks.iter().enumerate() {
                        self.current_line = Some(self.doc.line_of_offset(block.span.from));
                        if let BlockKind::List(nested) = &block.kind {
                            self.write_list(nested, level + 1);
                        } else if i == 0 {
                            self.write_block(block, Some(ListCtx { num_id, ilvl }), level + 1);
                        } else {
                            self.write_block(block, None, level + 1);
                        }
                    }
                }
                ListEntry::Other(inline) => {
                    self.paragraph(
                        std::slice::from_ref(inline),
                        None,
                        None,
                        None,
                        ParaExtra::default(),
                    );
                }
            }
        }
    }

    fn new_num(&mut self, kind: ListKind, start: Option<u32>, level: u32) -> u32 {
        let abstract_id = match kind {
            ListKind::Bullet => 0,
            ListKind::Numbered => 1,
            ListKind::HebrewNumbered => 2,
        };
        let id = self.nums.len() as u32 + 1;
        self.nums.push(NumDef {
            id,
            abstract_id,
            level,
            start,
        });
        id
    }

    fn write_table(&mut self, table: &Table) {
        let columns = table.columns.max(1);
        let (page_w, _) = crate::geometry::sheet_cm_of(self.cfg);
        let margin_lr = self.cfg.margin_cm * 2.0;
        let text_w_twips = cm_twips((page_w - margin_lr).max(2.0));
        let col_w = (text_w_twips / columns as f64).round() as i32;
        self.out.push_str("<w:tbl><w:tblPr>");
        if self.rtl_doc() {
            self.out.push_str("<w:bidiVisual/>");
        }
        self.out.push_str(
            "<w:tblW w:w=\"5000\" w:type=\"pct\"/>\
             <w:tblBorders>\
             <w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             <w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             <w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             <w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             <w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             <w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>\
             </w:tblBorders>\
             <w:tblLayout w:type=\"fixed\"/></w:tblPr>",
        );
        self.out.push_str("<w:tblGrid>");
        for _ in 0..columns {
            self.out.push_str(&format!("<w:gridCol w:w=\"{col_w}\"/>"));
        }
        self.out.push_str("</w:tblGrid>");
        let mut leading_headers = true;
        for row in &table.rows {
            let has_header = row.iter().any(|c| c.header);
            self.out.push_str("<w:tr>");
            if has_header && leading_headers {
                self.out.push_str("<w:trPr><w:tblHeader/></w:trPr>");
            }
            if !has_header {
                leading_headers = false;
            }
            for cell in row {
                self.write_cell(cell, col_w);
            }
            self.out.push_str("</w:tr>");
        }
        self.out.push_str("</w:tbl>");
    }

    fn write_cell(&mut self, cell: &Cell, col_w: i32) {
        let span = cell.span.max(1);
        self.out.push_str("<w:tc><w:tcPr>");
        self.out.push_str(&format!(
            "<w:tcW w:w=\"{}\" w:type=\"dxa\"/>",
            col_w * span as i32
        ));
        if span > 1 {
            self.out
                .push_str(&format!("<w:gridSpan w:val=\"{span}\"/>"));
        }
        if cell.header {
            self.out
                .push_str("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"D9D9D9\"/>");
        }
        self.out.push_str("</w:tcPr>");
        let before = self.out.len();
        // The header is marked by `<w:tblHeader/>` and the shaded fill, not by
        // bolding the runs: a bold run would come back as `#הדגשה` inside the
        // cell, which the writer never wrote.
        self.write_flow(&cell.body);
        // A `w:tc` must hold at least one block, and a table must be followed by
        // a paragraph. `paragraph` writes nothing for an empty one, so the cell's
        // closing paragraph is written here.
        if !self.out[before..].ends_with("</w:p>") {
            self.out.push_str("<w:p/>");
        }
        self.out.push_str("</w:tc>");
    }
}

// ---------------------------------------------------------------- notes, images, parts

impl Exporter<'_> {
    fn write_note(&mut self, note: &Note, _props: &Props) {
        if self.in_note {
            self.write_child_note(note);
            return;
        }
        self.warn_note_destination(note);
        self.footnote_count += 1;
        let id = self.footnote_count;
        let outer = std::mem::take(&mut self.out);
        let was_in_note = self.in_note;
        self.in_note = true;
        self.note_stack.push(NoteFrame {
            label: id.to_string(),
            next_child: 0,
            gathered: Vec::new(),
        });
        let prefix =
            "<w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:footnoteRef/></w:r>\
             <w:r><w:t xml:space=\"preserve\"> </w:t></w:r>"
                .to_string();
        self.write_note_flow(&note.body, &prefix);
        // The notes written inside this one are gathered under it, in the
        // order their markers appeared.
        if let Some(frame) = self.note_stack.pop() {
            for child in frame.gathered {
                self.out.push_str(&child);
            }
        }
        if self.out.ends_with("</w:tbl>") {
            self.out.push_str("<w:p/>");
        }
        let body = std::mem::replace(&mut self.out, outer);
        self.in_note = was_in_note;
        self.footnotes
            .push(format!("<w:footnote w:id=\"{id}\">{body}</w:footnote>"));
        self.out.push_str(&format!(
            "<w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:footnoteReference w:id=\"{id}\"/></w:r>"
        ));
    }

    /// A note inside a note. Word's footnotes cannot hold a footnote
    /// reference, so the note is kept as the next child note of the note it
    /// was written in: numbered `parent.n` (a series of its own per parent,
    /// `1.1`, `1.1.1`, at any depth), marked at the place it was written by a
    /// superscript link to the child's bookmark, and its text gathered under
    /// the parent's note body with a link back to that marker.
    fn write_child_note(&mut self, note: &Note) {
        self.warn(
            "nested note",
            "a note inside a note has no Word footnote form — kept as a numbered child note gathered under its parent, with a two-way link"
                .to_string(),
        );
        let (label, number) = match self.note_stack.last_mut() {
            Some(frame) => {
                frame.next_child += 1;
                (frame.label.clone(), frame.next_child)
            }
            None => return,
        };
        let label = format!("{label}.{number}");
        let key = label.replace('.', "_");
        // Word allows forty characters in a bookmark name. A note nested
        // deeper than about a dozen levels outgrows that, so its links use a
        // short sequential key while the printed label keeps its full depth.
        let key = if "ksav_note_ref_".len() + key.len() <= 40 {
            key
        } else {
            self.short_note_key += 1;
            format!("n{}", self.short_note_key)
        };
        let marker_bookmark = format!("ksav_note_ref_{key}");
        let body_bookmark = format!("ksav_note_{key}");
        let marker_id = self.bookmark_id(&marker_bookmark);
        let body_id = self.bookmark_id(&body_bookmark);
        // The marker stays where the note was written, and links to the
        // child's text below.
        self.out.push_str(&format!(
            "<w:bookmarkStart w:id=\"{marker_id}\" w:name=\"{marker_bookmark}\"/>\
             <w:hyperlink w:anchor=\"{body_bookmark}\">\
             <w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:t>{label}</w:t></w:r>\
             </w:hyperlink>\
             <w:bookmarkEnd w:id=\"{marker_id}\"/>"
        ));
        let outer = std::mem::take(&mut self.out);
        self.note_stack.push(NoteFrame {
            label: label.clone(),
            next_child: 0,
            gathered: Vec::new(),
        });
        // The child's first paragraph opens with its bookmark and a marker
        // linking back to where it was written.
        let prefix = format!(
            "<w:bookmarkStart w:id=\"{body_id}\" w:name=\"{body_bookmark}\"/>\
             <w:bookmarkEnd w:id=\"{body_id}\"/>\
             <w:hyperlink w:anchor=\"{marker_bookmark}\">\
             <w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:t>{label}</w:t></w:r>\
             </w:hyperlink>\
             <w:r><w:t xml:space=\"preserve\"> </w:t></w:r>"
        );
        self.write_note_flow(&note.body, &prefix);
        if let Some(frame) = self.note_stack.pop() {
            for child in frame.gathered {
                self.out.push_str(&child);
            }
        }
        if self.out.ends_with("</w:tbl>") {
            self.out.push_str("<w:p/>");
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
                format!(
                    "a note in region \"{region}\" has no Word equivalent — kept as a Word footnote"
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
                    format!("channel \"{channel}\" is placed {placed} — kept as a Word footnote"),
                );
            }
        }
    }

    fn write_note_flow(&mut self, flow: &Flow, prefix: &str) {
        let mut pending = Some(prefix.to_string());
        for block in &flow.blocks {
            self.current_line = Some(self.doc.line_of_offset(block.span.from));
            if pending.is_some() {
                if let BlockKind::Paragraph(inlines) = &block.kind {
                    let p = pending.take();
                    self.paragraph(
                        inlines,
                        None,
                        None,
                        None,
                        ParaExtra {
                            prefix: p.as_deref(),
                            ..ParaExtra::default()
                        },
                    );
                    continue;
                }
                if !matches!(
                    block.kind,
                    BlockKind::Channel(_) | BlockKind::Region(_) | BlockKind::Define(_)
                ) {
                    let p = pending.take();
                    self.paragraph(
                        &[],
                        None,
                        None,
                        None,
                        ParaExtra {
                            prefix: p.as_deref(),
                            ..ParaExtra::default()
                        },
                    );
                }
            }
            self.write_block(block, None, 0);
        }
        if let Some(p) = pending {
            self.paragraph(
                &[],
                None,
                None,
                None,
                ParaExtra {
                    prefix: Some(p.as_str()),
                    ..ParaExtra::default()
                },
            );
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

    fn write_image(&mut self, image: &Image, props: &Props) {
        let assets = self.assets;
        let Some(asset) = assets.files.iter().find(|a| a.name == image.asset) else {
            self.warn(
                "image",
                format!(
                    "\"{}\" is not among the document's assets — its name is kept as text",
                    image.asset
                ),
            );
            let shown = format!("[{}]", image.asset);
            self.write_text(&shown, props);
            return;
        };
        let Some((ext, content_type)) = image_kind(&asset.bytes) else {
            self.warn(
                "image",
                format!(
                    "\"{}\" is not an image format Word can hold here — its name is kept as text",
                    image.asset
                ),
            );
            let shown = format!("[{}]", image.asset);
            self.write_text(&shown, props);
            return;
        };
        let index = if let Some(&i) = self.media_by_name.get(&image.asset) {
            i
        } else {
            let (width_px, height_px) = image_size(&asset.bytes).unwrap_or((100.0, 100.0));
            let rid = format!("rId{}", self.next_rid);
            self.next_rid += 1;
            let file_name = format!("image{}.{ext}", self.media.len() + 1);
            self.media.push(Media {
                rid,
                file_name,
                ext,
                content_type,
                width_px,
                height_px,
                bytes: asset.bytes.as_ref().clone(),
            });
            let i = self.media.len() - 1;
            self.media_by_name.insert(image.asset.clone(), i);
            i
        };
        let (rid, file_name, width_px, height_px) = {
            let m = &self.media[index];
            (m.rid.clone(), m.file_name.clone(), m.width_px, m.height_px)
        };
        let (cx, cy) = self.image_extent(image, width_px, height_px);
        self.next_drawing += 1;
        let drawing_id = self.next_drawing;
        let rpr = self.run_props(props, false);
        let alt = escape_attr(&image.asset);
        self.out.push_str("<w:r>");
        self.out.push_str(&rpr);
        self.out.push_str(&format!(
            "<w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\">\
             <wp:extent cx=\"{cx}\" cy=\"{cy}\"/>\
             <wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/>\
             <wp:docPr id=\"{drawing_id}\" name=\"{}\" descr=\"{alt}\"/>\
             <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect=\"1\"/></wp:cNvGraphicFramePr>\
             <a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">\
             <pic:pic><pic:nvPicPr><pic:cNvPr id=\"{drawing_id}\" name=\"{}\"/><pic:cNvPicPr/></pic:nvPicPr>\
             <pic:blipFill><a:blip r:embed=\"{rid}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>\
             <pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>\
             <a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>\
             </a:graphicData></a:graphic></wp:inline></w:drawing></w:r>",
            escape_attr(&file_name),
            escape_attr(&file_name),
        ));
    }

    fn image_extent(&self, image: &Image, width_px: f64, height_px: f64) -> (i64, i64) {
        let (page_w, page_h) = crate::geometry::sheet_cm_of(self.cfg);
        let text_w = (page_w - self.cfg.margin_cm * 2.0).max(1.0);
        let text_h = (page_h - self.cfg.margin_cm * 2.0).max(1.0);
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
        let (w_cm, h_cm) = match (width, height) {
            (Some(w), Some(h)) => (w, h),
            (Some(w), None) => (w, w / aspect),
            (None, Some(h)) => (h * aspect, h),
            (None, None) => {
                let w = width_px / 96.0 * 2.54;
                let h = height_px / 96.0 * 2.54;
                (w, h)
            }
        };
        (
            (w_cm.max(0.01) * 360_000.0).round() as i64,
            (h_cm.max(0.01) * 360_000.0).round() as i64,
        )
    }
}

// ---------------------------------------------------------------- helpers

enum ParaShape {
    Normal,
    Heading(u32, bool),
    Align(&'static str),
    Rule,
    PageBreak,
}

fn single_call(inlines: &[Inline]) -> Option<&Call> {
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

fn para_shape(inlines: &[Inline]) -> ParaShape {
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

fn align_option(options: &[Opt]) -> Option<&'static str> {
    options.iter().find_map(|o| match &o.value {
        Value::Align(a) if o.name == "יישור" || o.name == "align" => Some(a.name()),
        _ => None,
    })
}

fn list_start(list: &List) -> Option<u32> {
    list.options.iter().find_map(|o| {
        if o.name == "start" || o.name == "התחלה" {
            if let Value::Int(n) = &o.value {
                u32::try_from(*n).ok()
            } else {
                None
            }
        } else {
            None
        }
    })
}

fn measure_option(
    options: &[Opt],
    names: &[&str],
    read: impl Fn(&super::Measure) -> Option<f64>,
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

fn measure_cm(m: &super::Measure, size_pt: f64, relative_cm: f64) -> Option<f64> {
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

fn has_visible(inlines: &[Inline]) -> bool {
    inlines.iter().any(|inline| match inline {
        Inline::Text(t) => !t.is_empty(),
        Inline::Space => false,
        Inline::Quote { .. } => true,
        Inline::Comment(_) => false,
        Inline::Marked(m) => has_visible(&m.body),
        Inline::Note(_) | Inline::Reference(_) | Inline::Image(_) => true,
        // An anchor prints no ink but it does write a bookmark, and a paragraph
        // holding only one must not be dropped with it.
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

fn has_hebrew(text: &str) -> bool {
    text.chars()
        .any(|c| girsa_hebrew::is_hebrew_letter(c) || girsa_hebrew::is_mark(c))
}

fn channel_placements(flow: &Flow) -> HashMap<String, Option<Placement>> {
    let mut out = HashMap::new();
    walk_channels(flow, &mut out);
    out
}

fn walk_channels(flow: &Flow, out: &mut HashMap<String, Option<Placement>>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Channel(ChannelDecl {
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

// ---------------------------------------------------------------- the package

const XML_DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
const NS_W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const NS_PKG_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const NS_CONTENT_TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";

const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
const REL_FOOTNOTES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes";
const REL_IMAGE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const REL_HEADER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const REL_FOOTER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";

const CT_MAIN: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const CT_STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const CT_NUMBERING: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const CT_FOOTNOTES: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml";
const CT_HEADER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const CT_FOOTER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";

impl Exporter<'_> {
    #[allow(clippy::vec_init_then_push)]
    fn finish(mut self) -> Exported {
        let mut body = std::mem::take(&mut self.out);
        // Word writes a paragraph after a table, and opens a body with no
        // block at all only after repairing it: the body always closes with a
        // paragraph before its section properties.
        if body.is_empty() || body.ends_with("</w:tbl>") {
            body.push_str("<w:p/>");
        }
        let document = format!(
            "{XML_DECLARATION}<w:document xmlns:w=\"{NS_W}\" xmlns:r=\"{NS_R}\" xmlns:wp=\"{NS_WP}\" xmlns:a=\"{NS_A}\" xmlns:pic=\"{NS_PIC}\"><w:body>{}{}</w:body></w:document>",
            body,
            self.sect_pr()
        );
        let levels = super::package::heading_levels(&self.doc.body);
        let styles = styles_xml(self.cfg, &levels);
        let settings = settings_xml(self.cfg);
        let numbering = self.numbering_xml();
        let footnotes = self.footnotes_xml();
        let rels = self.document_rels_xml();
        let content_types = self.content_types_xml();
        let root_rels = root_rels_xml();
        let core = core_xml(self.cfg);
        let app = app_xml();

        let mut entries: Vec<ZipEntry> = Vec::new();
        entries.push(ZipEntry::xml("[Content_Types].xml", content_types));
        entries.push(ZipEntry::xml("_rels/.rels", root_rels));
        entries.push(ZipEntry::xml("docProps/core.xml", core));
        entries.push(ZipEntry::xml("docProps/app.xml", app));
        entries.push(ZipEntry::xml("word/document.xml", document));
        entries.push(ZipEntry::xml("word/_rels/document.xml.rels", rels));
        entries.push(ZipEntry::xml("word/styles.xml", styles));
        entries.push(ZipEntry::xml("word/settings.xml", settings));
        entries.push(ZipEntry::xml("word/numbering.xml", numbering));
        entries.push(ZipEntry::xml("word/footnotes.xml", footnotes));
        if !self.media.is_empty() {
            entries.push(ZipEntry::xml(
                "word/_rels/footnotes.xml.rels",
                self.footnotes_rels_xml(),
            ));
        }
        for part in &self.parts {
            entries.push(ZipEntry::xml(part.name.clone(), part.xml.clone()));
        }
        for media in &self.media {
            entries.push(ZipEntry::binary(
                format!("word/media/{}", media.file_name),
                media.bytes.clone(),
            ));
        }
        Exported {
            bytes: zip_package(&entries),
            warnings: self.warnings,
        }
    }

    fn sect_pr(&self) -> String {
        let (page_w, page_h) = crate::geometry::sheet_cm_of(self.cfg);
        let top = self.cfg.margin_top_cm.unwrap_or(self.cfg.margin_cm);
        let bottom = self.cfg.margin_bottom_cm.unwrap_or(self.cfg.margin_cm);
        let inner = self.cfg.margin_inner_cm.unwrap_or(self.cfg.margin_cm);
        let outer = self.cfg.margin_outer_cm.unwrap_or(self.cfg.margin_cm);
        let (left, right) = if self.rtl_doc() {
            (outer, inner)
        } else {
            (inner, outer)
        };
        let mut out = String::from("<w:sectPr>");
        for part in &self.parts {
            if let Some((kind, ty)) = part.ref_kind {
                out.push_str(&format!(
                    "<w:{}Reference w:type=\"{ty}\" r:id=\"{}\"/>",
                    kind, part.rel_id
                ));
            }
        }
        out.push_str(&format!(
            "<w:pgSz w:w=\"{:.0}\" w:h=\"{:.0}\"/>\
             <w:pgMar w:top=\"{:.0}\" w:right=\"{:.0}\" w:bottom=\"{:.0}\" w:left=\"{:.0}\" w:header=\"709\" w:footer=\"709\" w:gutter=\"{:.0}\"/>",
            cm_twips(page_w),
            cm_twips(page_h),
            cm_twips(top),
            cm_twips(right),
            cm_twips(bottom),
            cm_twips(left),
            cm_twips(self.cfg.gutter_cm.max(0.0)),
        ));
        if self.cfg.columns > 1 {
            out.push_str(&format!("<w:cols w:num=\"{}\"/>", self.cfg.columns));
        }
        if self.rtl_doc() {
            out.push_str("<w:bidi/>");
        }
        out.push_str("</w:sectPr>");
        out
    }

    fn numbering_xml(&self) -> String {
        let mut out = String::from(XML_DECLARATION);
        out.push_str(&format!("<w:numbering xmlns:w=\"{NS_W}\">"));
        for (abstract_id, kind) in [(0u32, "bullet"), (1, "decimal"), (2, "hebrew1")] {
            out.push_str(&format!(
                "<w:abstractNum w:abstractNumId=\"{abstract_id}\"><w:multiLevelType w:val=\"hybridMultilevel\"/>"
            ));
            for ilvl in 0..9u32 {
                let lvl_text = match kind {
                    "bullet" => match ilvl % 3 {
                        0 => "•".to_string(),
                        1 => "o".to_string(),
                        _ => "▪".to_string(),
                    },
                    _ => format!("%{}.", ilvl + 1),
                };
                let left = 720 * (ilvl as i32 + 1);
                let hanging = 360;
                out.push_str(&format!(
                    "<w:lvl w:ilvl=\"{ilvl}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"{kind}\"/>\
                     <w:lvlText w:val=\"{}\"/><w:lvlJc w:val=\"left\"/>\
                     <w:pPr><w:tabs><w:tab w:val=\"num\" w:pos=\"{left}\"/></w:tabs>\
                     <w:ind w:left=\"{left}\" w:hanging=\"{hanging}\"/></w:pPr></w:lvl>",
                    escape_attr(&lvl_text)
                ));
            }
            out.push_str("</w:abstractNum>");
        }
        for num in &self.nums {
            out.push_str(&format!(
                "<w:num w:numId=\"{}\"><w:abstractNumId w:val=\"{}\"/>",
                num.id, num.abstract_id
            ));
            if let Some(start) = num.start {
                out.push_str(&format!(
                    "<w:lvlOverride w:ilvl=\"{}\"><w:startOverride w:val=\"{start}\"/></w:lvlOverride>",
                    num.level
                ));
            }
            out.push_str("</w:num>");
        }
        out.push_str("</w:numbering>");
        out
    }

    fn footnotes_xml(&self) -> String {
        let mut out = String::from(XML_DECLARATION);
        out.push_str(&format!(
            "<w:footnotes xmlns:w=\"{NS_W}\" xmlns:r=\"{NS_R}\" xmlns:wp=\"{NS_WP}\" xmlns:a=\"{NS_A}\" xmlns:pic=\"{NS_PIC}\">"
        ));
        out.push_str(
            "<w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>\
             <w:footnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>",
        );
        for footnote in &self.footnotes {
            out.push_str(footnote);
        }
        out.push_str("</w:footnotes>");
        out
    }

    fn document_rels_xml(&self) -> String {
        let mut out = String::from(XML_DECLARATION);
        out.push_str(&format!("<Relationships xmlns=\"{NS_PKG_REL}\">"));
        out.push_str(&rel("rId1", REL_STYLES, "styles.xml"));
        out.push_str(&rel("rId2", REL_SETTINGS, "settings.xml"));
        out.push_str(&rel("rId3", REL_NUMBERING, "numbering.xml"));
        out.push_str(&rel("rId4", REL_FOOTNOTES, "footnotes.xml"));
        for part in &self.parts {
            let target = part.name.strip_prefix("word/").unwrap_or(&part.name);
            out.push_str(&rel(&part.rel_id, part.rel_type, target));
        }
        for media in &self.media {
            out.push_str(&rel(
                &media.rid,
                REL_IMAGE,
                &format!("media/{}", media.file_name),
            ));
        }
        out.push_str("</Relationships>");
        out
    }

    fn footnotes_rels_xml(&self) -> String {
        let mut out = String::from(XML_DECLARATION);
        out.push_str(&format!("<Relationships xmlns=\"{NS_PKG_REL}\">"));
        for media in &self.media {
            out.push_str(&rel(
                &media.rid,
                REL_IMAGE,
                &format!("media/{}", media.file_name),
            ));
        }
        out.push_str("</Relationships>");
        out
    }

    fn content_types_xml(&self) -> String {
        let mut out = String::from(XML_DECLARATION);
        out.push_str(&format!("<Types xmlns=\"{NS_CONTENT_TYPES}\">"));
        out.push_str(
            "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
             <Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        );
        let mut seen: Vec<&str> = Vec::new();
        for media in &self.media {
            if !seen.contains(&media.ext) {
                seen.push(media.ext);
                out.push_str(&format!(
                    "<Default Extension=\"{}\" ContentType=\"{}\"/>",
                    media.ext, media.content_type
                ));
            }
        }
        for (name, content_type) in [
            ("/word/document.xml", CT_MAIN),
            ("/word/styles.xml", CT_STYLES),
            ("/word/settings.xml", CT_SETTINGS),
            ("/word/numbering.xml", CT_NUMBERING),
            ("/word/footnotes.xml", CT_FOOTNOTES),
            (
                "/docProps/core.xml",
                "application/vnd.openxmlformats-package.core-properties+xml",
            ),
            (
                "/docProps/app.xml",
                "application/vnd.openxmlformats-officedocument.extended-properties+xml",
            ),
        ] {
            out.push_str(&format!(
                "<Override PartName=\"{name}\" ContentType=\"{content_type}\"/>"
            ));
        }
        for part in &self.parts {
            out.push_str(&format!(
                "<Override PartName=\"/{}\" ContentType=\"{}\"/>",
                escape_attr(&part.name),
                part.content_type
            ));
        }
        out.push_str("</Types>");
        out
    }
}

fn extra_parts(cfg: &DocConfig) -> Vec<ExtraPart> {
    let rtl = cfg.dir != "ltr";
    let align = match crate::sanitize_head_align(&cfg.head_align).as_str() {
        "outside" => {
            if rtl {
                "left"
            } else {
                "right"
            }
        }
        "inside" => {
            if rtl {
                "right"
            } else {
                "left"
            }
        }
        _ => "center",
    };
    let mut out = Vec::new();
    let header = if cfg.two_sided && !cfg.header_odd.is_empty() {
        cfg.header_odd.as_str()
    } else {
        cfg.header.as_str()
    };
    if !header.is_empty() {
        out.push(ExtraPart {
            name: "word/header1.xml".to_string(),
            rel_id: String::new(),
            rel_type: REL_HEADER,
            content_type: CT_HEADER,
            ref_kind: Some(("header", "default")),
            xml: header_footer_xml(true, Some(header), cfg, align),
        });
    }
    let footer = if cfg.two_sided && !cfg.footer_odd.is_empty() {
        cfg.footer_odd.as_str()
    } else {
        cfg.footer.as_str()
    };
    let page_number = footer.is_empty() && cfg.numbering;
    if !footer.is_empty() || page_number {
        out.push(ExtraPart {
            name: "word/footer1.xml".to_string(),
            rel_id: String::new(),
            rel_type: REL_FOOTER,
            content_type: CT_FOOTER,
            ref_kind: Some(("footer", "default")),
            xml: header_footer_xml(
                false,
                if footer.is_empty() {
                    None
                } else {
                    Some(footer)
                },
                cfg,
                align,
            ),
        });
    }
    out
}

fn header_footer_xml(header: bool, text: Option<&str>, cfg: &DocConfig, align: &str) -> String {
    let tag = if header { "hdr" } else { "ftr" };
    let rtl = cfg.dir != "ltr";
    let mut out = String::from(XML_DECLARATION);
    out.push_str(&format!(
        "<w:{tag} xmlns:w=\"{NS_W}\" xmlns:r=\"{NS_R}\"><w:p><w:pPr>"
    ));
    if rtl {
        out.push_str("<w:bidi/>");
    }
    out.push_str(&format!("<w:jc w:val=\"{align}\"/></w:pPr>"));
    // A Hebrew running head is a right-to-left run like any other, not plain
    // text that merely sits in a bidi paragraph.
    let text_rtl = text.is_some_and(has_hebrew);
    let font = escape_attr(&cfg.font);
    let size = (cfg.size_pt.max(1.0) * 2.0).round() as i64;
    let rpr = format!(
        "<w:rPr><w:rFonts w:ascii=\"{font}\" w:hAnsi=\"{font}\" w:cs=\"{font}\"{} />\
         <w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>{}</w:rPr>",
        if text_rtl { " w:hint=\"cs\"" } else { "" },
        if text_rtl { "<w:rtl/>" } else { "" }
    );
    match text {
        Some(text) => out.push_str(&format!(
            "<w:r>{rpr}<w:t xml:space=\"preserve\">{}</w:t></w:r>",
            escape_text(text)
        )),
        None => out.push_str(&format!(
            "<w:fldSimple w:instr=\" PAGE \"><w:r>{rpr}<w:t>1</w:t></w:r></w:fldSimple>"
        )),
    }
    out.push_str(&format!("</w:p></w:{tag}>"));
    out
}

fn styles_xml(cfg: &DocConfig, levels: &BTreeSet<u32>) -> String {
    let font = escape_attr(&cfg.font);
    let size = (cfg.size_pt.max(1.0) * 2.0).round() as i64;
    let lang = lang_tag(crate::effective_lang(cfg));
    let mut out = String::from(XML_DECLARATION);
    out.push_str(&format!(
        "<w:styles xmlns:w=\"{NS_W}\"><w:docDefaults><w:rPrDefault><w:rPr>\
         <w:rFonts w:ascii=\"{font}\" w:hAnsi=\"{font}\" w:cs=\"{font}\"/>\
         <w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>\
         <w:lang w:val=\"{lang}\" w:bidi=\"he-IL\"/></w:rPr></w:rPrDefault>\
         <w:pPrDefault><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault>\
         </w:docDefaults>"
    ));
    out.push_str(
        "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>",
    );
    let ramp = [1.75f64, 1.5, 1.25, 1.1, 1.0, 0.95];
    let mut all: BTreeSet<u32> = (1..=6).collect();
    for &level in levels {
        all.insert(level.max(1));
    }
    for level in all {
        let scale = ramp.get((level - 1) as usize).copied().unwrap_or(0.95);
        let half = (cfg.size_pt.max(1.0) * scale * 2.0).round() as i64;
        let outline = if level <= 9 {
            format!("<w:outlineLvl w:val=\"{}\"/>", level - 1)
        } else {
            String::new()
        };
        let slant = if level > 6 { "<w:i/><w:iCs/>" } else { "" };
        out.push_str(&format!(
            "<w:style w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/>\
             <w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:uiPriority w:val=\"9\"/><w:qFormat/>\
             <w:pPr><w:keepNext/>{outline}</w:pPr>\
             <w:rPr><w:b/><w:bCs/>{slant}<w:sz w:val=\"{half}\"/><w:szCs w:val=\"{half}\"/></w:rPr></w:style>"
        ));
    }
    let title_half = (cfg.size_pt.max(1.0) * 1.75 * 2.0).round() as i64;
    let subtitle_half = (cfg.size_pt.max(1.0) * 1.5 * 2.0).round() as i64;
    out.push_str(&format!(
        "<w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/>\
         <w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/>\
         <w:rPr><w:b/><w:bCs/><w:sz w:val=\"{title_half}\"/><w:szCs w:val=\"{title_half}\"/></w:rPr></w:style>\
         <w:style w:type=\"paragraph\" w:styleId=\"Subtitle\"><w:name w:val=\"Subtitle\"/>\
         <w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/>\
         <w:rPr><w:b/><w:bCs/><w:sz w:val=\"{subtitle_half}\"/><w:szCs w:val=\"{subtitle_half}\"/></w:rPr></w:style>"
    ));
    out.push_str(
        "<w:style w:type=\"paragraph\" w:styleId=\"FootnoteText\"><w:name w:val=\"footnote text\"/>\
         <w:basedOn w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr>\
         <w:rPr><w:sz w:val=\"20\"/><w:szCs w:val=\"20\"/></w:rPr></w:style>",
    );
    out.push_str(
        "<w:style w:type=\"character\" w:styleId=\"FootnoteReference\"><w:name w:val=\"footnote reference\"/>\
         <w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr></w:style>",
    );
    out.push_str(
        "<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/>\
         <w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr></w:style>",
    );
    out.push_str("</w:styles>");
    out
}

fn settings_xml(cfg: &DocConfig) -> String {
    let mut out = String::from(XML_DECLARATION);
    out.push_str(&format!("<w:settings xmlns:w=\"{NS_W}\">"));
    out.push_str("<w:zoom w:percent=\"100\"/>");
    if cfg.two_sided {
        out.push_str("<w:mirrorMargins/>");
    }
    out.push_str("<w:defaultTabStop w:val=\"720\"/>");
    out.push_str("<w:characterSpacingControl w:val=\"doNotCompress\"/>");
    out.push_str(
        "<w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat>",
    );
    out.push_str("</w:settings>");
    out
}

fn root_rels_xml() -> String {
    let mut out = String::from(XML_DECLARATION);
    out.push_str(&format!("<Relationships xmlns=\"{NS_PKG_REL}\">"));
    out.push_str(&rel(
        "rId1",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
        "word/document.xml",
    ));
    out.push_str(&rel(
        "rId2",
        "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        "docProps/core.xml",
    ));
    out.push_str(&rel(
        "rId3",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties",
        "docProps/app.xml",
    ));
    out.push_str("</Relationships>");
    out
}

fn rel(id: &str, kind: &str, target: &str) -> String {
    format!(
        "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"/>",
        escape_attr(id),
        escape_attr(kind),
        escape_attr(target)
    )
}

fn core_xml(cfg: &DocConfig) -> String {
    let mut out = String::from(XML_DECLARATION);
    out.push_str(
        "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" \
         xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" \
         xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\">",
    );
    if !cfg.title.is_empty() {
        out.push_str(&format!("<dc:title>{}</dc:title>", escape_text(&cfg.title)));
    }
    if !cfg.author.is_empty() {
        out.push_str(&format!(
            "<dc:creator>{}</dc:creator>",
            escape_text(&cfg.author)
        ));
    }
    if !cfg.keywords.is_empty() {
        out.push_str(&format!(
            "<cp:keywords>{}</cp:keywords>",
            escape_text(&cfg.keywords.join(", "))
        ));
    }
    out.push_str("</cp:coreProperties>");
    out
}

fn app_xml() -> String {
    format!(
        "{XML_DECLARATION}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Application>Ksav</Application></Properties>"
    )
}

fn lang_tag(lang: &str) -> &str {
    match lang {
        "he" | "he-IL" => "he-IL",
        "en" | "en-US" => "en-US",
        other => other,
    }
}

// ---------------------------------------------------------------- value helpers

fn cm_twips(cm: f64) -> f64 {
    cm * 1440.0 / 2.54
}

fn escape_text(s: &str) -> String {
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

fn escape_attr(s: &str) -> String {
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

fn image_kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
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

fn image_size(bytes: &[u8]) -> Option<(f64, f64)> {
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

// ---------------------------------------------------------------- the zip writer

struct ZipEntry {
    name: String,
    bytes: Vec<u8>,
    compress: bool,
}

impl ZipEntry {
    fn xml(name: impl Into<String>, text: String) -> Self {
        ZipEntry {
            name: name.into(),
            bytes: text.into_bytes(),
            compress: true,
        }
    }

    fn binary(name: impl Into<String>, bytes: Vec<u8>) -> Self {
        ZipEntry {
            name: name.into(),
            bytes,
            compress: false,
        }
    }
}

/// A zip of the parts, written byte by byte.
///
/// The reader side of this format is `docx.rs`'s (in `work/ds7-docx`), which
/// uses `flate2`; the writer uses the same crate already in the tree, so no new
/// dependency is added for the import branch to share.
fn zip_package(entries: &[ZipEntry]) -> Vec<u8> {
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

    /// Every `<w:t>` of a part joined into one string. Word splits a sentence
    /// into runs at spaces and at script changes, so a phrase in the source is
    /// the concatenation of the runs, not one element.
    fn all_text(xml: &str) -> String {
        xml.split("<w:t xml:space=\"preserve\">")
            .skip(1)
            .filter_map(|rest| rest.split("</w:t>").next())
            .collect()
    }

    /// Open the zip with a reader that checks every local header and CRC.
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
    fn the_package_holds_every_part_word_opens() {
        let body = "\
#כותרת1[פרק #הדגשה[ראשון]]

טקסט #הדגשה[מודגש] #נטוי[נטוי] #קו_תחתון[קו] #קו_חוצה[מחוק] #עילי[עילי] #תחתי[תחתי] #רברבתי[רבתי] #סימון[מסומן] עם #הערה[הערת שוליים] וסוף & < סימן.

#רשימה(פריט[אחד], פריט[שניים])

#ממוספרת(פריט[ראשון], פריט[שני])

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
        let (exported, files) = package(body, &cfg, &assets);

        for part in [
            "[Content_Types].xml",
            "_rels/.rels",
            "docProps/core.xml",
            "docProps/app.xml",
            "word/document.xml",
            "word/_rels/document.xml.rels",
            "word/styles.xml",
            "word/settings.xml",
            "word/numbering.xml",
            "word/footnotes.xml",
            "word/media/image1.png",
        ] {
            assert!(files.contains_key(part), "missing {part}");
        }
        assert_eq!(files["word/media/image1.png"], png());

        let document = text_of(&files, "word/document.xml");
        for needle in [
            "<w:pStyle w:val=\"Heading1\"/>",
            "<w:pStyle w:val=\"Heading2\"/>",
            "<w:b/>",
            "<w:bCs/>",
            "<w:i/>",
            "<w:u w:val=\"single\"/>",
            "<w:strike/>",
            "<w:vertAlign w:val=\"superscript\"/>",
            "<w:vertAlign w:val=\"subscript\"/>",
            "<w:smallCaps/>",
            "<w:highlight w:val=\"yellow\"/>",
            "<w:numPr>",
            "<w:numId w:val=\"1\"/>",
            "<w:numId w:val=\"2\"/>",
            "<w:tbl>",
            "<w:tblHeader/>",
            "<w:bidi/>",
            "<w:bidiVisual/>",
            "<w:rtl/>",
            "w:cs=\"Frank Ruhl Hofshi\"",
            "<w:szCs",
            "<w:footnoteReference w:id=\"1\"/>",
            "<w:drawing>",
            "r:embed=\"rId",
            "<w:bookmarkStart",
            "<w:hyperlink w:anchor=\"ksav_ref_",
            "&amp;",
            "&lt;",
            "<w:pBdr>",
            "<w:br w:type=\"page\"/>",
            "<w:jc w:val=\"center\"/>",
        ] {
            assert!(document.contains(needle), "document.xml has no {needle}");
        }

        let footnotes = text_of(&files, "word/footnotes.xml");
        assert!(footnotes.contains("<w:footnote w:id=\"1\">"), "{footnotes}");
        assert!(all_text(&footnotes).contains("הערת שוליים"), "{footnotes}");
        assert!(footnotes.contains("<w:footnoteRef/>"), "{footnotes}");

        let styles = text_of(&files, "word/styles.xml");
        for needle in [
            "w:styleId=\"Heading1\"",
            "w:styleId=\"Heading6\"",
            "w:styleId=\"FootnoteText\"",
            "w:styleId=\"FootnoteReference\"",
            "w:cs=\"Frank Ruhl Hofshi\"",
            "w:bidi=\"he-IL\"",
        ] {
            assert!(styles.contains(needle), "styles.xml has no {needle}");
        }

        let numbering = text_of(&files, "word/numbering.xml");
        assert!(numbering.contains("w:numFmt w:val=\"bullet\""));
        assert!(numbering.contains("w:numFmt w:val=\"decimal\""));
        assert!(numbering.contains("w:numFmt w:val=\"hebrew1\""));
        assert!(numbering.contains("<w:num w:numId=\"2\">"));

        let content_types = text_of(&files, "[Content_Types].xml");
        assert!(content_types.contains("/word/document.xml"));
        assert!(content_types.contains("/word/footnotes.xml"));
        assert!(content_types.contains("image/png"));
        let rels = text_of(&files, "word/_rels/document.xml.rels");
        assert!(rels.contains("styles.xml"));
        assert!(rels.contains("footnotes.xml"));
        assert!(rels.contains("media/image1.png"));
        let root = text_of(&files, "_rels/.rels");
        assert!(root.contains("officeDocument"));
        let core = text_of(&files, "docProps/core.xml");
        assert!(core.contains("<dc:title>שערי עיון</dc:title>"));
        assert!(core.contains("<dc:creator>המחבר</dc:creator>"));
        assert!(
            exported.warnings.is_empty(),
            "everything here has a Word form: {:?}",
            exported.warnings
        );
    }

    #[test]
    fn what_word_has_no_equivalent_for_keeps_its_text_and_warns() {
        let body = "\
#ערוץ(\"צד\", מיקום: \"צד\")
#אזור(\"מקורות\", מיקום: \"סוף\")

טקסט#הערה(ערוץ: \"צד\")[הערת צד]#הערה(אזור: \"מקורות\")[הערת אזור]#הערה[חיצונית#הערה[פנימית]].

#הצג_אזור(\"מקורות\")

טקסט #לטך(\"\\\\textbf{שלום}\") וגם #גופן_שונה(\"David Libre\")[נשמר] וגם $x^2$.
";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        let footnotes = text_of(&files, "word/footnotes.xml");
        let footnotes_text = all_text(&footnotes);

        for needle in [r"\textbf{שלום}", "נשמר", "$x^2$"] {
            assert!(document.contains(needle), "kept text {needle} is missing");
        }
        for needle in ["הערת צד", "הערת אזור", "חיצונית", "פנימית"] {
            assert!(
                footnotes_text.contains(needle),
                "kept note {needle} is missing: {footnotes}"
            );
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
        let document = text_of(&files, "word/document.xml");
        assert!(document.contains("[missing.png]"));
        assert!(document.contains("<w:drawing>"));
        assert!(files.contains_key("word/media/image1.png"));
        assert!(exported
            .warnings
            .iter()
            .any(|w| w.feature == "image" && w.detail.contains("missing.png")));
    }

    /// The `<w:r>…</w:r>` element that holds `needle`.
    fn run_with<'a>(document: &'a str, needle: &str) -> &'a str {
        let at = document
            .find(needle)
            .unwrap_or_else(|| panic!("no run holds {needle}"));
        let start = document[..at]
            .rfind("<w:r>")
            .expect("a run before the text");
        let end = document[at..]
            .find("</w:r>")
            .map(|i| at + i + "</w:r>".len())
            .expect("the run closes");
        &document[start..end]
    }

    /// What Word refuses to read: a break or a tab written beside `<w:p>`
    /// instead of inside a run, a run property out of the CT_RPr order, a cell
    /// with no block in it, and a paragraph holding only an anchor.
    #[test]
    fn a_break_a_tab_an_empty_cell_and_a_run_property_are_wordprocessingml() {
        let body = "\
#טבלה(עמודות: 2, כותרת_תא[א], כותרת_תא[], תא[ג], כותרת_תא[ד])

#קו_תחתון[#סימון(צבע: red)[מסומן]]

#לטך(\"ראשונה\nשנייה\tשלישית\")

#סמן(\"לבד\")
";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");

        // Every break and tab is inside a run: no `<w:br/>` or `<w:tab/>` stands
        // on its own beside a paragraph.
        let breaks = document.matches("<w:br/>").count();
        let taps = document.matches("<w:tab/>").count();
        assert!(breaks >= 1, "the foreign source keeps its line break");
        assert!(taps >= 1, "the foreign source keeps its tab");
        assert_eq!(
            breaks,
            document.matches("<w:r><w:br/></w:r>").count(),
            "a break stands beside a paragraph, not inside a run"
        );
        assert_eq!(
            taps,
            document.matches("<w:r><w:tab/></w:r>").count(),
            "a tab stands beside a paragraph, not inside a run"
        );

        // Every cell holds at least one paragraph, the empty one included.
        let cells: Vec<&str> = document.split("<w:tc>").skip(1).collect();
        assert_eq!(cells.len(), 4, "four cells in the table");
        for cell in &cells {
            let content = cell.split("</w:tc>").next().unwrap_or("");
            assert!(
                content.contains("<w:p>") || content.contains("<w:p/>"),
                "a table cell holds no paragraph: {content}"
            );
        }

        // CT_RPr order: highlight, u, shd, vertAlign, rtl.
        let run = run_with(&document, "מסומן");
        let u = run.find("<w:u ").expect("the underline in the run");
        let shd = run.find("<w:shd ").expect("the shading in the run");
        assert!(u < shd, "w:shd is written before w:u: {run}");

        // A paragraph that holds only an anchor still carries its bookmark.
        assert!(document.contains("<w:bookmarkStart w:id="));
        assert!(document.contains("w:name=\"ksav_ref_"));
    }

    /// Niqqud is text, not markup: the pointed letters cross into Word runs
    /// unchanged and the run is a right-to-left complex-script run.
    #[test]
    fn pointed_hebrew_crosses_unchanged_into_a_right_to_left_run() {
        let body = "בְּרֵאשִׁית בָּרָא אֱלֹהִים\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        for word in ["בְּרֵאשִׁית", "בָּרָא", "אֱלֹהִים"] {
            assert!(document.contains(word), "the pointed word {word} was lost");
        }
        let run = run_with(&document, "בְּרֵאשִׁית");
        assert!(
            run.contains("<w:rtl/>"),
            "a Hebrew run carries w:rtl: {run}"
        );
        assert!(
            run.contains("w:hint=\"cs\""),
            "a Hebrew run hints cs: {run}"
        );
        assert!(document.contains("<w:bidi/>"), "the paragraph is bidi");
    }

    /// What the writer wrote has to survive the trip out and back: the title
    /// is still a title, small caps and highlight are still marks, a rule is
    /// still a rule and a header row still names its cells.
    #[test]
    fn a_word_round_trip_reads_back_the_title_marks_rule_and_header() {
        let body = "\
#שער[ספר]

טקסט #רברבתי[רבתי] #סימון[מסומן] #סימון(צבע: red)[אדום].

#קו_מפריד

#טבלה(עמודות: 2, כותרת_תא[א], כותרת_תא[ב], תא[ג], תא[ד])
";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        assert!(text_of(&files, "word/document.xml").contains("w:val=\"Title\""));
        let back = crate::docx::import_docx(&exported.bytes).expect("read back");
        for needle in [
            "#שער[ספר]",
            "#רברבתי[רבתי]",
            "#סימון[מסומן]",
            // Typst's named `red` is this hex, and Word stores the hex.
            "rgb(\"#FF4136\")",
            "#קו_מפריד",
            "כותרת_תא[א]",
            "תא[ג]",
        ] {
            assert!(
                back.body.contains(needle),
                "round trip lost {needle}: {}",
                back.body
            );
        }
    }

    /// Word writes a paragraph after a table and opens a body with no block at
    /// all only after repairing it: the body always closes with a paragraph
    /// before its section properties.
    #[test]
    fn the_body_closes_with_a_paragraph_after_a_table_or_when_empty() {
        let cfg = rtl_setup();
        let (_exported, files) = package("#טבלה(עמודות: 1, תא[א])\n", &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("</w:tbl><w:p/><w:sectPr>"),
            "a table at the end of the body has no closing paragraph: {document}"
        );
        let (_exported, files) = package("", &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("<w:body><w:p/><w:sectPr>"),
            "an empty document opens with no paragraph at all: {document}"
        );
    }

    /// A heading deeper than the six stock styles keeps its level: a style of
    /// its own is defined and the paragraph names it (#484).
    #[test]
    fn headings_past_six_keep_their_depth_in_docx() {
        let (_, files) = package(
            "#כותרת(רמה: 10)[עשירית]\n\n#כותרת(רמה: 30)[שלשים]\n\nגוף.\n",
            &DocConfig::default(),
            &Assets::default(),
        );
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("<w:pStyle w:val=\"Heading10\"/>"),
            "{document}"
        );
        assert!(
            document.contains("<w:pStyle w:val=\"Heading30\"/>"),
            "{document}"
        );
        let styles = text_of(&files, "word/styles.xml");
        assert!(styles.contains("w:styleId=\"Heading10\""), "{styles}");
        assert!(styles.contains("w:styleId=\"Heading30\""), "{styles}");
    }

    #[test]
    fn contents_is_a_real_toc_field_linking_every_heading() {
        let body = "#תוכן()\n\n#כותרת1[פרק א]\n\nטקסט.\n\n#כותרת2[סעיף]\n\n#כותרת(רמה: 10)[עמוק]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("TOC \\o \"1-9\" \\h \\z \\u"),
            "{document}"
        );
        assert_eq!(document.matches("w:fldCharType=\"begin\"").count(), 1);
        assert_eq!(document.matches("w:fldCharType=\"separate\"").count(), 1);
        assert_eq!(document.matches("w:fldCharType=\"end\"").count(), 1);
        for i in 1..=3 {
            assert!(document.contains(&format!("w:anchor=\"ksav_toc_{i}\"")));
            assert!(document.contains(&format!("w:name=\"ksav_toc_{i}\"")));
        }
        for wanted in ["פרק א", "סעיף", "עמוק"] {
            assert!(document.contains(wanted), "{wanted} missing");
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
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        let text = all_text(&document);
        assert_eq!(
            text.matches('1').count(),
            2,
            "expected two 1s, got {text:?}"
        );
        assert!(
            !text.contains("start"),
            "the anchor name was printed: {text:?}"
        );
    }

    #[test]
    fn contents_honours_its_depth_and_title() {
        let body = "#תוכן(עומק: 1, כותרת: \"ראשי\")\n\n#כותרת1[אחד]\n\n#כותרת2[שניים]\n";
        let cfg = rtl_setup();
        let (_exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("ראשי"),
            "the contents title is missing: {document}"
        );
        assert!(
            document.contains("<w:hyperlink w:anchor=\"ksav_toc_1\">"),
            "{document}"
        );
        assert!(
            !document.contains("<w:hyperlink w:anchor=\"ksav_toc_2\">"),
            "a level-2 heading was listed under depth 1: {document}"
        );
        // `כותרת: none` prints no title at all.
        let (_exported, files) = package(
            "#תוכן(כותרת: none)\n\n#כותרת1[אחד]\n",
            &cfg,
            &Assets::default(),
        );
        let document = text_of(&files, "word/document.xml");
        assert!(!document.contains("תוכן העניינים"), "{document}");
    }

    #[test]
    fn contents_lists_a_heading_inside_a_box_and_links_to_it() {
        let body = "#תוכן()\n\n#תיבה[#כותרת2[בפנים]]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("<w:hyperlink w:anchor=\"ksav_toc_1\">"),
            "the boxed heading is missing from the contents: {document}"
        );
        assert!(document.contains("w:name=\"ksav_toc_1\""), "{document}");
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
        let document = text_of(&files, "word/document.xml");
        let heading = document.find("מפתח הענינים").expect("the index title");
        let index = &document[heading..];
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
        assert!(document.matches("w:hyperlink w:anchor=\"ksav_ref_").count() >= 4);
        assert!(
            document.contains("w:name=\"ksav_ref_"),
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
        let document = text_of(&files, "word/document.xml");
        let heading = document.find("מפתח המקורות").expect("the index title");
        let index = &document[heading..];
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
        assert!(
            index.contains("xlink")
                || index.contains("w:hyperlink")
                || document.contains("w:hyperlink")
        );
    }

    /// A note inside a note has no Word footnote form, so it becomes a
    /// numbered child note gathered under its parent with a two-way link, at
    /// any depth: `1.1`, `1.1.1`, `1.1.1.1`.
    #[test]
    fn a_note_inside_a_note_keeps_its_number_marker_and_links_four_deep() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף.\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let document = text_of(&files, "word/document.xml");
        let footnotes = text_of(&files, "word/footnotes.xml");

        // Only the outermost note is a Word footnote of its own.
        assert_eq!(
            footnotes.matches("<w:footnote w:id=\"").count(),
            1,
            "{footnotes}"
        );
        assert!(footnotes.contains("<w:footnote w:id=\"1\">"), "{footnotes}");
        assert!(
            !footnotes.contains("<w:footnoteReference"),
            "a footnote reference inside a footnote: {footnotes}"
        );
        assert!(
            document.contains("<w:footnoteReference w:id=\"1\"/>"),
            "{document}"
        );

        for label in ["1.1", "1.1.1", "1.1.1.1"] {
            let key = label.replace('.', "_");
            let body_bookmark = format!("ksav_note_{key}");
            let marker_bookmark = format!("ksav_note_ref_{key}");
            assert!(
                footnotes.contains(&format!("<w:hyperlink w:anchor=\"{body_bookmark}\">")),
                "no marker link for {label}: {footnotes}"
            );
            assert!(
                footnotes.contains(&format!("<w:hyperlink w:anchor=\"{marker_bookmark}\">")),
                "no back link for {label}: {footnotes}"
            );
            assert!(
                footnotes.contains(&format!("w:name=\"{body_bookmark}\"")),
                "no bookmark for {label}: {footnotes}"
            );
            assert!(
                footnotes.contains(&format!("w:name=\"{marker_bookmark}\"")),
                "no marker bookmark for {label}: {footnotes}"
            );
            assert!(
                footnotes.contains(&format!("<w:t>{label}</w:t>")),
                "no label {label}: {footnotes}"
            );
        }
        let positions: Vec<usize> = ["רמה1", "רמה2", "רמה3", "רמה4"]
            .into_iter()
            .map(|t| {
                footnotes
                    .find(t)
                    .unwrap_or_else(|| panic!("{t} missing: {footnotes}"))
            })
            .collect();
        assert!(
            positions.windows(2).all(|w| w[0] < w[1]),
            "child notes are out of order: {footnotes}"
        );
        assert!(
            exported.warnings.iter().any(|w| w.feature == "nested note"),
            "warnings: {:?}",
            exported.warnings
        );
    }

    /// Re-importing Ksav's own Word output must not turn the generated back
    /// link in a child note into a second `#הפניה` next to its marker.
    #[test]
    fn a_nested_note_round_trips_without_a_duplicate_back_link() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2]] סוף.\n";
        let cfg = rtl_setup();
        let (exported, _files) = package(body, &cfg, &Assets::default());
        let imported =
            crate::docx::import_docx(&exported.bytes).expect("the exported package imports");
        let markup = imported.body;
        assert!(markup.contains("רמה2"), "the child note was lost: {markup}");
        // The marker comes back as its label, once. A `#הפניה` would point at a
        // label no Ksav document has, and the back link would repeat it.
        assert!(
            !markup.contains("#הפניה"),
            "a generated note link became a reference: {markup}"
        );
        assert_eq!(
            markup.matches("1.1").count(),
            1,
            "the child marker is missing or duplicated: {markup}"
        );
    }

    /// A list, a table and a bold run inside a note keep their structure, and
    /// the notes inside them are numbered in their parent note's series.
    #[test]
    fn a_list_a_table_and_a_nested_note_inside_a_note_keep_their_structure() {
        let body = "#הערה[פסקה\n\n#רשימה(פריט[אחד#הערה[ברשימה]])\n\n#טבלה(עמודות: 1, תא[בתא#הערה[בתא]])\n\n#הדגשה[מודגש]]\n";
        let cfg = rtl_setup();
        let (exported, files) = package(body, &cfg, &Assets::default());
        let footnotes = text_of(&files, "word/footnotes.xml");
        for needle in ["<w:numPr>", "<w:tbl>", "<w:b/>", "ברשימה", "בתא", "מודגש"] {
            assert!(footnotes.contains(needle), "{needle} missing: {footnotes}");
        }
        for label in ["1.1", "1.2"] {
            assert!(
                footnotes.contains(&format!("<w:t>{label}</w:t>")),
                "no label {label}: {footnotes}"
            );
        }
        assert!(
            exported.warnings.iter().any(|w| w.feature == "nested note"),
            "warnings: {:?}",
            exported.warnings
        );
    }

    /// A numbered list may start at zero, and a nested list's starting number
    /// belongs to the level the list is actually written at.
    #[test]
    fn list_numbering_starts_at_zero_and_overrides_the_lists_own_level() {
        let body = "#ממוספרת(פריט[אפס], פריט[אחת], התחלה: 0)\n\n#ממוספרת(פריט[אב, #ממוספרת(פריט[בן], פריט[בת], התחלה: 5)])\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let numbering = text_of(&files, "word/numbering.xml");
        assert!(
            numbering.contains("<w:num w:numId=\"1\"><w:abstractNumId w:val=\"1\"/><w:lvlOverride w:ilvl=\"0\"><w:startOverride w:val=\"0\"/></w:lvlOverride></w:num>"),
            "a start of zero was dropped: {numbering}"
        );
        assert!(
            numbering.contains("<w:num w:numId=\"3\"><w:abstractNumId w:val=\"1\"/><w:lvlOverride w:ilvl=\"1\"><w:startOverride w:val=\"5\"/></w:lvlOverride></w:num>"),
            "a nested list's start was put on level 0: {numbering}"
        );
        let document = text_of(&files, "word/document.xml");
        assert!(
            document.contains("<w:numPr><w:ilvl w:val=\"1\"/><w:numId w:val=\"3\"/></w:numPr>"),
            "{document}"
        );
    }

    /// `<w:tblHeader/>` repeats a row at the top of every page; only leading
    /// rows are a table header, not a header row written after data rows.
    #[test]
    fn only_leading_table_rows_are_repeating_header_rows() {
        let body = "#טבלה(עמודות: 2, תא[א], תא[ב], כותרת_תא[ג], כותרת_תא[ד])\n\n#טבלה(עמודות: 2, כותרת_תא[ה], כותרת_תא[ו], תא[ז], תא[ח])\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let document = text_of(&files, "word/document.xml");
        let tables: Vec<&str> = document.split("<w:tbl>").skip(1).collect();
        let late = tables[0].split("</w:tbl>").next().unwrap_or("");
        assert!(
            !late.contains("<w:tblHeader/>"),
            "a header row after data rows was marked repeating: {late}"
        );
        let leading = tables[1].split("</w:tbl>").next().unwrap_or("");
        assert!(
            leading.contains("<w:tblHeader/>"),
            "a leading header row was not marked: {leading}"
        );
    }

    /// Word merges two tables written with nothing between them; a paragraph
    /// has to separate them.
    #[test]
    fn adjacent_tables_are_separated_by_a_paragraph() {
        let body = "#טבלה(עמודות: 1, תא[א])\n\n#טבלה(עמודות: 1, תא[ב])\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let document = text_of(&files, "word/document.xml");
        assert!(
            !document.contains("</w:tbl><w:tbl>"),
            "two tables stood beside each other: {document}"
        );
        assert!(
            document.contains("</w:tbl><w:p/><w:tbl>"),
            "no separating paragraph between the tables: {document}"
        );
    }

    /// One very deep heading should define its own style and the stock six,
    /// not a style for every level from one to its depth.
    #[test]
    fn a_deep_heading_does_not_write_a_style_for_every_level_below_it() {
        let (_exported, files) = package(
            "#כותרת(רמה: 4000)[עמוק]\n",
            &DocConfig::default(),
            &Assets::default(),
        );
        let styles = text_of(&files, "word/styles.xml");
        assert!(
            styles.contains("w:styleId=\"Heading4000\""),
            "the deep heading has no style: {}",
            &styles[..styles.len().min(200)]
        );
        let count = styles.matches("<w:style ").count();
        assert!(count <= 20, "one heading wrote {count} style definitions");
    }

    /// A table at the end of a footnote still gets a closing paragraph before
    /// the footnote ends, just as the body does.
    #[test]
    fn a_note_ending_with_a_table_closes_with_a_paragraph() {
        let body =
            "טקסט#הערה[#טבלה(עמודות: 1, תא[פנים])]#הערה[אב#הערה[#טבלה(עמודות: 1, תא[פנימי])]].\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let footnotes = text_of(&files, "word/footnotes.xml");
        assert!(
            !footnotes.contains("</w:tbl></w:footnote>"),
            "a footnote ends with a table: {footnotes}"
        );
        assert!(
            !footnotes.contains("</w:tbl></w:p>"),
            "a child note ends with a table: {footnotes}"
        );
        assert!(
            footnotes.matches("</w:tbl><w:p/>").count() >= 2,
            "the closing paragraph is missing: {footnotes}"
        );
    }

    /// Word allows forty characters in a bookmark name. Notes nested more
    /// than a dozen levels deep have longer labels, so their links use short
    /// bookmark keys.
    #[test]
    fn deep_nested_note_bookmarks_fit_the_word_name_limit() {
        let body = format!("טקסט{}{}", "#הערה[רמה".repeat(20), "]".repeat(20));
        let (_exported, files) = package(&body, &rtl_setup(), &Assets::default());
        let footnotes = text_of(&files, "word/footnotes.xml");
        let names: Vec<&str> = footnotes
            .split("w:name=\"")
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .collect();
        assert!(
            names.len() >= 38,
            "expected child-note bookmarks: {footnotes}"
        );
        let longest = names.iter().max_by_key(|n| n.len()).copied().unwrap_or("");
        assert!(
            longest.len() <= 40,
            "a bookmark name is {} characters: {longest}",
            longest.len()
        );
    }

    /// A Hebrew running head is a right-to-left run with the complex-script
    /// hint, like a Hebrew run in the body.
    #[test]
    fn hebrew_header_and_footer_runs_are_right_to_left() {
        let mut cfg = rtl_setup();
        cfg.header = "בְּרֵאשִׁית ראש".to_string();
        cfg.footer = "עמוד".to_string();
        let (_exported, files) = package("גוף.\n", &cfg, &Assets::default());
        let header = text_of(&files, "word/header1.xml");
        let head_run = run_with(&header, "בְּרֵאשִׁית");
        assert!(head_run.contains("<w:rtl/>"), "{head_run}");
        assert!(head_run.contains("w:hint=\"cs\""), "{head_run}");
        let footer = text_of(&files, "word/footer1.xml");
        let foot_run = run_with(&footer, "עמוד");
        assert!(foot_run.contains("<w:rtl/>"), "{foot_run}");
    }

    /// A source citation and a Talmud reference print all their words in
    /// Word: the sefer and its place, the masechta and the daf. Only the first
    /// string argument used to reach the document.
    #[test]
    fn a_source_citation_and_a_gemara_keep_all_their_words() {
        let body = "ראו #ציון_מקור(\"ברכות\", מקום: \"ל״ה ע״א\") וכן #גמרא(\"שבת\", \"ג.\").\n";
        let (_exported, files) = package(body, &rtl_setup(), &Assets::default());
        let document = text_of(&files, "word/document.xml");
        let text = all_text(&document);
        assert!(text.contains("ברכות ל״ה ע״א"), "{text}");
        assert!(text.contains("שבת ג."), "{text}");
    }
}
