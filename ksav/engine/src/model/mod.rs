//! The document model: what the writer did, with no renderer in it.
//!
//! A `.ksav` body is Typst markup, and until this module the only thing that
//! could say what a document *is* was the Typst compiler laying it out. That is
//! why a second output backend has nowhere to attach (#184): everything after
//! `docfile::read` is Typst's.
//!
//! # Why it lives in the engine
//!
//! * Typst's parser is the only authority on what a body means, and it is
//!   linked here. The editor's scanner (`app/src/spans.ts`) is checked against
//!   it offline and cannot replace it.
//! * The engine is the one crate the CLI, the server, the browser build, the
//!   desktop shell and the Emacs client all go through, so a model here is one
//!   model. In the editor it would be the editor's, and the CLI would need a
//!   second.
//! * The proof that the model loses nothing is a layout comparison, and layout
//!   is here.
//!
//! # The rule every node obeys
//!
//! No type in this file names a Typst type, and no typed node carries Typst
//! code. A construct is lowered to a typed node only when every part of it reads
//! as a literal the node can hold; anything else is a [`Raw`] node holding the
//! writer's source verbatim, with the reason. Nothing is dropped and nothing is
//! guessed: [`lower`] followed by [`typst::emit`] lays out to the same pages as
//! the body it started from, which `tests/model.rs` holds.
//!
//! # What is typed so far
//!
//! Prose, the eight inline marks, the numbered heading commands, the three list
//! commands, `#הערה` with its channel, region and nesting, channel and region
//! declarations, `#הצג_אזור`, anchors and references, images, escape
//! blocks of another engine's source (`#לטך`, `#קונטקסט`: [`Foreign`]), and a
//! call of any other command of Ksav's vocabulary whose arguments are literals
//! ([`Call`]). Everything else — Typst's own markup shorthand, math, code, a
//! command the document defines itself, and an argument that has to be
//! evaluated — is [`Raw`].
//!
//! # What is not taken apart at all
//!
//! A body comes back as one [`Raw`] of shape [`RawShape::Whole`], and so is
//! written back as the text it was, in four cases. Each is a body that means
//! something by *where its characters stand*, which a model written back from
//! its fields cannot promise to keep:
//!
//! * Typst cannot parse it ([`RawWhy::Syntax`]).
//! * A list item, numbered item or term starts in the middle of a line and a
//!   line after it is indented — or stands against a comment — so that which
//!   lines the item takes in depends on a column.
//! * A `]` that closes nothing cuts line markup short.
//! * The engine's own readers of the text — the page-foot reserve, the body
//!   bands — read the body differently once it is rewritten
//!   ([`RawWhy::Measured`]).
//!
//! # Laying a model out
//!
//! [`typst::compile`] is the compile by way of the model, and what it makes is
//! what [`crate::compile_parts`] makes of the body the model was read from.

pub mod capability;
mod channels;
pub mod context;
pub mod docx;
pub mod epub;
pub mod heading;
pub mod latex;
mod lower;
pub mod odt;
pub mod package;
mod paint;
pub mod parallel;
mod register;
mod tex;
pub mod typst;
pub mod vocab;

pub use lower::lower;

use crate::assets::Assets;
use crate::DocConfig;

/// A document: its page setup, what it carries, and its text.
#[derive(Debug, Clone)]
pub struct Document {
    /// The page setup. `DocConfig` is already renderer-neutral values, except
    /// `pdf_standard`, `pdf_tagged` and `pdf_pages`, which are export options.
    pub setup: DocConfig,
    /// The files and fonts the document carries, by the name it uses for them.
    pub assets: Vec<AssetRef>,
    pub body: Flow,
    /// The source the body was lowered from, so a span offset can be named as
    /// the line the writer wrote (#271).
    pub source: String,
    /// The other documents on the request, by name, for a parallel document
    /// named by `#מקביל("other.ksav", …)` (#277).
    pub parts: std::collections::BTreeMap<String, String>,
}

impl Document {
    /// The 1-based line of the source an offset falls on.
    #[must_use]
    pub fn line_of_offset(&self, offset: usize) -> usize {
        self.source[..offset.min(self.source.len())]
            .matches('\n')
            .count()
            + 1
    }

    /// Model a document from the three things a compile is given.
    #[must_use]
    pub fn read(source: &str, setup: &DocConfig, assets: &Assets) -> Self {
        Document::read_with_parts(source, setup, assets, &std::collections::HashMap::new())
    }

    /// [`Document::read`], with the other documents a request carries: a
    /// parallel declaration names one and needs its body on the right side.
    #[must_use]
    pub fn read_with_parts(
        source: &str,
        setup: &DocConfig,
        assets: &Assets,
        parts: &std::collections::HashMap<String, String>,
    ) -> Self {
        let files = assets.files.iter().map(|a| (AssetKind::File, a));
        let fonts = assets.fonts.iter().map(|a| (AssetKind::Font, a));
        let mut body = lower(source);
        attach_parts(&mut body, parts);
        Document {
            setup: setup.clone(),
            assets: files
                .chain(fonts)
                .map(|(kind, a)| AssetRef {
                    name: a.name.clone(),
                    kind,
                })
                .collect(),
            body,
            source: source.to_string(),
            parts: parts.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        }
    }
}

/// Put each named document on the right side of the parallel declaration that
/// names it, if the request carried it.
fn attach_parts(flow: &mut Flow, parts: &std::collections::HashMap<String, String>) {
    for block in &mut flow.blocks {
        if let BlockKind::Parallel(p) = &mut block.kind {
            if let Some(other) = &p.other {
                if p.right.is_none() {
                    if let Some(text) = parts.get(other) {
                        let mut right = lower(text);
                        attach_parts(&mut right, parts);
                        p.right = Some(right);
                    }
                }
            }
            if let Some(left) = &mut p.left {
                attach_parts(left, parts);
            }
            if let Some(right) = &mut p.right {
                attach_parts(right, parts);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRef {
    pub name: String,
    pub kind: AssetKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    /// A file the text can place, which today means an image.
    File,
    Font,
}

/// A byte range of the source a model was lowered from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Span {
    pub from: usize,
    pub to: usize,
}

/// For each emitted line, the source offset it starts from (#271).
///
/// `marks` are `(byte in the emitted text, offset in the source)` pairs in
/// output order; each line takes the last mark at or before its start.
pub(crate) fn line_map(text: &str, marks: &[(usize, usize)]) -> Vec<usize> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut mark = 0usize;
    let mut at = 0usize;
    loop {
        while mark < marks.len() && marks[mark].0 <= start {
            at = marks[mark].1;
            mark += 1;
        }
        out.push(at);
        match text[start..].find('\n') {
            Some(i) => {
                start += i + 1;
                if start >= text.len() {
                    break;
                }
            }
            None => break,
        }
    }
    out
}

/// A run of blocks: a document body, a note body, a list item.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Flow {
    pub blocks: Vec<Block>,
    /// What the writer left after the last block.
    pub tail: Gap,
}

/// How the writer separated a block from what came before it.
///
/// Kept because it is not always a paragraph break: a declaration and the
/// sentence after it are routinely on adjacent lines, and making that a break
/// is a different document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum Gap {
    /// Nothing between them.
    #[default]
    None,
    /// White space within one paragraph, a line end included.
    Space,
    /// A blank line.
    Break,
}

#[derive(Debug, Clone)]
pub struct Block {
    pub gap: Gap,
    pub span: Span,
    pub kind: BlockKind,
}

/// Two blocks are the same block wherever in a source they were found.
impl PartialEq for Block {
    fn eq(&self, other: &Self) -> bool {
        self.gap == other.gap && self.kind == other.kind
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum BlockKind {
    /// Prose. Never starts or ends with [`Inline::Space`]; that is a [`Gap`].
    Paragraph(Vec<Inline>),
    Heading(Heading),
    Contents(Contents),
    Index(Index),
    List(List),
    Table(Table),
    Channel(ChannelDecl),
    Region(RegionDecl),
    ShowRegion(ShowRegion),
    /// The document's own command: `#let שלי(א, ב: 1) = …`.
    Define(Define),
    /// A named chunk boundary for a parallel text (#277).
    Anchor(Anchor),
    /// Two flows printed side by side (#277).
    Parallel(Parallel),
    Raw(Raw),
}

/// The layout of a parallel pair: facing pages or facing columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ParallelLayout {
    Pages,
    Columns,
}

impl ParallelLayout {
    pub const ALL: &'static [ParallelLayout] = &[ParallelLayout::Pages, ParallelLayout::Columns];

    #[must_use]
    pub fn hebrew(self) -> &'static str {
        match self {
            ParallelLayout::Pages => "עמודים",
            ParallelLayout::Columns => "טורים",
        }
    }

    #[must_use]
    pub fn read(written: &str) -> Option<ParallelLayout> {
        match written.trim() {
            "עמודים" | "pages" | "page" => Some(ParallelLayout::Pages),
            "טורים" | "columns" | "column" => Some(ParallelLayout::Columns),
            _ => None,
        }
    }
}

/// How the two sides of a parallel pair are kept in step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ParallelAnchoring {
    /// Pair by `#עוגן` names.
    Anchors,
    /// Pair by the order of the top-level blocks.
    Blocks,
}

impl ParallelAnchoring {
    pub const ALL: &'static [ParallelAnchoring] =
        &[ParallelAnchoring::Anchors, ParallelAnchoring::Blocks];

    #[must_use]
    pub fn hebrew(self) -> &'static str {
        match self {
            ParallelAnchoring::Anchors => "עוגנים",
            ParallelAnchoring::Blocks => "בלוקים",
        }
    }

    #[must_use]
    pub fn read(written: &str) -> Option<ParallelAnchoring> {
        match written.trim() {
            "עוגנים" | "anchors" | "anchor" => Some(ParallelAnchoring::Anchors),
            "בלוקים" | "blocks" | "block" => Some(ParallelAnchoring::Blocks),
            _ => None,
        }
    }
}

/// A parallel pair: two flows the writer prints side by side (#277).
///
/// A two-document parallel is written in the leading document as
/// `#מקביל("other.ksav", פריסה: "עמודים", עיגון: "עוגנים")` and names its
/// other side; a one-file parallel carries both sides as the command's two
/// content bodies. `left` and `right` are `None` on the declaration until the
/// other document is handed over.
#[derive(Debug, Clone, PartialEq)]
pub struct Parallel {
    pub other: Option<String>,
    pub layout: ParallelLayout,
    pub anchoring: ParallelAnchoring,
    pub left: Option<Flow>,
    pub right: Option<Flow>,
    pub options: Vec<Opt>,
}

/// A command the document defines for itself, at its top level, with plain
/// parameters: `#let שלי(א, ב: 1) = …`. Its body is Typst, which only Typst
/// runs; another engine prints a call to it through a body the writer gives
/// that engine (`\ksavdefine` in a `#לטך` block, `BACKENDS.md` §9 step 5).
#[derive(Debug, Clone, PartialEq)]
pub struct Define {
    pub name: String,
    pub params: Vec<Param>,
    /// The whole statement as written, from its `#`, without a closing `;`:
    /// Typst gets it back byte for byte.
    pub source: String,
}

/// One parameter of a [`Define`].
#[derive(Debug, Clone, PartialEq)]
pub enum Param {
    Positional(String),
    /// `name: default`. The default is `None` when it is not a literal, which
    /// only Typst can read.
    Named {
        name: String,
        default: Option<Value>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum Inline {
    /// Characters as they print, escapes and shorthands already resolved.
    Text(String),
    Space,
    /// A typed quotation mark, whose printed shape follows the language.
    Quote {
        double: bool,
    },
    /// A source comment. It prints nothing and it is the writer's.
    Comment(Comment),
    Marked(Marked),
    Note(Note),
    Anchor(Anchor),
    Reference(Reference),
    Image(Image),
    Foreign(Foreign),
    Call(Call),
    Raw(Raw),
}

/// A call to a command of Ksav's vocabulary that has no node of its own:
/// `#שער[…]`, `#מרכז[…]`, `#קו_מפריד`. The model holds what was asked for —
/// which command, with which literal arguments — and leaves what it means to
/// each engine: Typst runs the prelude's body, and another engine prints it
/// only if it has a body of its own for the command (`BACKENDS.md` §6).
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub command: Command,
    /// `None` for the bare name, `#קו_מפריד`, which is the command's value
    /// rather than a call of it.
    pub args: Option<Args>,
}

/// Whose command a [`Call`] calls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// One of Ksav's vocabulary, by its Hebrew name, whichever spelling the
    /// writer used.
    Vocab(&'static str),
    /// One the document defines for itself ([`Define`]), which may shadow a
    /// name of the vocabulary.
    Own(String),
}

impl Command {
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Command::Vocab(name) => name,
            Command::Own(name) => name,
        }
    }
}

/// A call's arguments, every one a literal.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Args {
    pub positional: Vec<Value>,
    pub named: Vec<Opt>,
}

/// An engine a document can be printed by (`BACKENDS.md`). A document
/// setting (`"engine"`), so it is serialised the way a setting is written.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[default]
    Typst,
    Latex,
    Context,
}

impl Engine {
    pub const ALL: &'static [Engine] = &[Engine::Typst, Engine::Latex, Engine::Context];

    /// The engine's own name, as a writer would say it.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Engine::Typst => "Typst",
            Engine::Latex => "LaTeX",
            Engine::Context => "ConTeXt",
        }
    }

    /// Read an engine named on a command line or in a setting, in any case.
    #[must_use]
    pub fn read(written: &str) -> Option<Engine> {
        let w = written.to_ascii_lowercase();
        Engine::ALL.iter().copied().find(|e| {
            e.name().to_ascii_lowercase() == w || (w == "lualatex" && *e == Engine::Latex)
        })
    }
}

/// What a build does with a feature its engine cannot print (Q2: the writer
/// chooses, per document, in the `"unprintable"` setting). Typst prints
/// everything, so it is a choice for LaTeX and ConTeXt.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Unprintable {
    /// Stop the build at the first one, saying what and why.
    #[default]
    Stop,
    /// Leave each out, with a warning.
    Omit,
}

impl Unprintable {
    pub const ALL: &'static [Unprintable] = &[Unprintable::Stop, Unprintable::Omit];

    /// The setting's own spelling.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Unprintable::Stop => "stop",
            Unprintable::Omit => "omit",
        }
    }

    /// Read the setting, in any case.
    #[must_use]
    pub fn read(written: &str) -> Option<Unprintable> {
        let w = written.trim().to_ascii_lowercase();
        Unprintable::ALL.iter().copied().find(|u| u.name() == w)
    }
}

/// Another engine's source, written by the writer in an escape block
/// (`#לטך(…)`, `#קונטקסט(…)`) and printed only by that engine.
///
/// Not a [`Raw`]: a `Raw` is Typst the model could not type, and this is a
/// block the writer meant for one engine. To a LaTeX emitter a `Raw` is exactly
/// what a LaTeX `Foreign` is to Typst — someone else's source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Foreign {
    pub engine: Engine,
    /// The source as the engine is to read it: the string's characters, or the
    /// raw block's lines joined by line ends.
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Comment {
    /// The comment as written, delimiters included.
    pub source: String,
    /// `// …`, which runs to the end of its line, as opposed to `/* … */`.
    pub line: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Mark {
    Bold,
    /// `#נטוי`, which slants. Not Typst's `_emph_`, which asks the font for an
    /// italic face the Hebrew families do not have.
    Italic,
    Underline,
    Strike,
    Highlight,
    Superscript,
    Subscript,
    SmallCaps,
    /// Typst's `*strong*` markup: the next weight up.
    Strong,
    /// Typst's `_emph_` markup: the italic face, where the font has one.
    Emphasis,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Marked {
    pub mark: Mark,
    pub options: Vec<Opt>,
    pub body: Vec<Inline>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Heading {
    pub level: u32,
    pub options: Vec<Opt>,
    pub body: Vec<Inline>,
}

/// A table of contents: `#תוכן` / `#toc`, the document's own list of its
/// headings.
///
/// The block carries the call's settings so Typst writes back what the writer
/// wrote; the other engines list every heading level without limit.
#[derive(Debug, Clone, PartialEq)]
pub struct Contents {
    pub options: Vec<Opt>,
    /// Written bare as `#תוכן`, with no parentheses.
    pub bare: bool,
}

/// A collected list of marks: a topic index, a source index, the list of one
/// class of marks, or the list of cited places.
///
/// Every one is built from marks placed in the document — the same marks the
/// Typst prelude queries — and the block carries the call's settings so Typst
/// writes back what the writer wrote.
#[derive(Debug, Clone, PartialEq)]
pub struct Index {
    pub kind: IndexKind,
    pub options: Vec<Opt>,
}

/// Which collected list a [`Index`] block is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IndexKind {
    /// `#מפתח_ענינים` — the topic index, from the `#ערך` marks.
    Topics,
    /// `#מפתח_מקורות` — the source index, from the `#ציון_מקור` marks.
    Sources,
    /// `#רשימת_סימונים("class")` — every mark of one class.
    Marks(String),
    /// `#מראה_מקומות` — the cited places, from the `#מראה_מקום` marks.
    Places,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ListKind {
    Bullet,
    Numbered,
    HebrewNumbered,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Table {
    /// How many cells fit in one row.
    pub columns: usize,
    pub options: Vec<Opt>,
    pub rows: Vec<Vec<Cell>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Cell {
    pub header: bool,
    pub span: usize,
    pub body: Flow,
}

#[derive(Debug, Clone, PartialEq)]
pub struct List {
    pub kind: ListKind,
    pub options: Vec<Opt>,
    pub items: Vec<ListEntry>,
}

/// What a list's argument list holds: items, and between them whatever prints
/// nothing of its own there — another engine's source, a command.
#[derive(Debug, Clone, PartialEq)]
pub enum ListEntry {
    Item(Flow),
    /// Only [`Inline::Foreign`] or [`Inline::Call`].
    Other(Inline),
}

/// A note, where the writer put it. Its nesting is the tree: a note on a note
/// is a `Note` inside this one's `body`.
#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    /// The channel it is numbered in. `None` is the default channel.
    pub channel: Option<String>,
    /// The built-in tier of a note written by a tier command (`#הערה_בדרגה(n)`):
    /// where in the apparatus it sits, as against `channel`, which names a
    /// stream the writer declared. A channel of the prelude's own tier names
    /// is carried in `channel`, so only the bare tier command uses this.
    pub tier: Option<u32>,
    /// The named region it is filed into, if the writer named one.
    pub region: Option<String>,
    /// The note's own name, which a reference to the note uses.
    pub name: Option<String>,
    pub options: Vec<Opt>,
    pub body: Flow,
}

/// The prelude's name for a tier of the built-in apparatus: tier 1 is the
/// default channel (`None` here), tier 2 is `הערה_ב`, and so on
/// (`_ch_tier_name` in `ksav.typ`).
#[must_use]
pub fn tier_channel_name(tier: u32) -> Option<String> {
    match tier {
        0 | 1 => None,
        2 => Some("הערה_ב".to_string()),
        3 => Some("הערה_ג".to_string()),
        4 => Some("הערה_ד".to_string()),
        5 => Some("הערה_ה".to_string()),
        6 => Some("הערה_ו".to_string()),
        7 => Some("הערה_ז".to_string()),
        n => Some(format!("הערה_{n}")),
    }
}

/// Where a channel or a region prints. The names are the prelude's
/// `_ch_places`, and `tests/model.rs` holds the two together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Placement {
    Foot,
    Top,
    Side,
    Outside,
    Inside,
    Right,
    Left,
    SectionEnd,
    DocumentEnd,
    File,
    Body,
}

/// A channel as the writer declared it. Every field is what was written, not
/// what the renderer resolves it to: an absent placement is absent.
#[derive(Debug, Clone, PartialEq)]
pub struct ChannelDecl {
    pub name: String,
    /// The channel this one's notes are written on. `None` is the body text.
    pub source: Option<String>,
    pub placement: Option<Placement>,
    pub region: Option<String>,
    pub height: Option<Measure>,
    pub options: Vec<Opt>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegionDecl {
    pub name: String,
    pub placement: Option<Placement>,
    pub height: Option<Measure>,
    pub options: Vec<Opt>,
}

/// "Print this region here."
#[derive(Debug, Clone, PartialEq)]
pub struct ShowRegion {
    pub name: String,
    pub options: Vec<Opt>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Anchor {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Image {
    /// The name of an entry in [`Document::assets`].
    pub asset: String,
    pub options: Vec<Opt>,
}

/// A named setting on a node, under the command's Hebrew parameter name.
#[derive(Debug, Clone, PartialEq)]
pub struct Opt {
    pub name: String,
    pub value: Value,
}

/// A literal. There is no variant for an expression: a setting whose value is
/// computed makes the whole construct [`Raw`].
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    None,
    Auto,
    Bool(bool),
    Int(i64),
    Float(f64),
    Measure(Measure),
    Colour(Colour),
    /// A line's width and colour, `1pt + red`.
    Stroke(Measure, Colour),
    Align(Align),
    Str(String),
    Content(Flow),
    /// A command written as an argument in code — `תא[1]` in a table,
    /// `קו_מפריד` in a list. Never [`Inline::Raw`] or plain text.
    Inline(Box<Inline>),
    List(Vec<Value>),
    Map(Vec<(String, Value)>),
}

/// An opaque colour.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Colour {
    /// As the writer wrote it: `red`, `rgb("#00f")`.
    pub source: String,
    /// As it prints, `RRGGBB`.
    pub hex: String,
}

/// A side of the page: physical, as Typst's own names are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Align {
    Left,
    Center,
    Right,
}

impl Align {
    /// Typst's name for it, which is LaTeX's and ConTeXt's here as well.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Align::Left => "left",
            Align::Center => "center",
            Align::Right => "right",
        }
    }

    #[must_use]
    pub fn read(name: &str) -> Option<Align> {
        [Align::Left, Align::Center, Align::Right]
            .into_iter()
            .find(|a| a.name() == name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Measure {
    pub value: f64,
    pub unit: Unit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Unit {
    /// 1/72 inch — a PostScript point, which is what the engine means by `pt`.
    Pt,
    Mm,
    Cm,
    In,
    /// Relative to the font size in force.
    Em,
    Percent,
    Fraction,
    Deg,
    Rad,
}

/// Source the model does not understand, kept exactly as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Raw {
    pub source: String,
    pub shape: RawShape,
    pub why: RawWhy,
}

/// What kind of source a [`Raw`] holds, which is what decides how it can be
/// written back beside its neighbours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawShape {
    /// `#…`: an expression in code. Stored without a closing `;`.
    Code,
    /// `#let`, `#set`, `#show`, `#import`, `#include`. Stored without a closing
    /// `;`, and without the line end that closes one written without it: that
    /// line end is not a space, so it is not a [`Gap`] either.
    Statement,
    /// Markup that sits in a line: `*strong*`, `$x$`, a label, a link.
    Inline,
    /// Markup that only means what it means at the start of a line: `= …`,
    /// `- …`, `+ …`, `/ …`.
    Line,
    /// A whole body, kept as one piece and not taken apart.
    Whole,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum RawWhy {
    /// Typst's own markup shorthand, by what it is.
    Markup(&'static str),
    /// A Typst statement or expression, by what it is.
    Code(&'static str),
    /// A call to a command this vocabulary does not model.
    Command(String),
    /// A command of the vocabulary that the document itself may have redefined.
    Rebound(String),
    /// A command of the vocabulary, written in a way a typed node cannot hold.
    Argument { command: String, what: String },
    /// The body does not parse.
    Syntax,
    /// The engine measures this body off its text before it is laid out — how
    /// much page foot its notes need, which channels are bands beside the
    /// text — and measures it differently written any other way.
    Measured,
}

/// What a model is made of: how many of each node, and how much is [`Raw`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Census {
    pub typed: std::collections::BTreeMap<&'static str, usize>,
    pub raw: std::collections::BTreeMap<RawWhy, usize>,
    /// Bytes of source held verbatim in [`Raw`] nodes.
    pub raw_bytes: usize,
}

impl Census {
    #[must_use]
    pub fn of(flow: &Flow) -> Self {
        let mut c = Census::default();
        c.flow(flow);
        c
    }

    #[must_use]
    pub fn typed_nodes(&self) -> usize {
        self.typed.values().sum()
    }

    #[must_use]
    pub fn raw_nodes(&self) -> usize {
        self.raw.values().sum()
    }

    fn count(&mut self, name: &'static str) {
        *self.typed.entry(name).or_default() += 1;
    }

    fn raw(&mut self, raw: &Raw) {
        *self.raw.entry(raw.why.clone()).or_default() += 1;
        self.raw_bytes += raw.source.len();
    }

    fn flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            match &block.kind {
                BlockKind::Paragraph(inlines) => {
                    self.count("paragraph");
                    self.inlines(inlines);
                }
                BlockKind::Heading(h) => {
                    self.count("heading");
                    self.options(&h.options);
                    self.inlines(&h.body);
                }
                BlockKind::Contents(c) => {
                    self.count("contents");
                    self.options(&c.options);
                }
                BlockKind::Index(i) => {
                    self.count("index");
                    self.options(&i.options);
                }
                BlockKind::List(l) => {
                    self.count("list");
                    self.options(&l.options);
                    for entry in &l.items {
                        match entry {
                            ListEntry::Item(item) => {
                                self.count("list item");
                                self.flow(item);
                            }
                            ListEntry::Other(inline) => self.inlines(std::slice::from_ref(inline)),
                        }
                    }
                }
                BlockKind::Table(t) => {
                    self.count("table");
                    self.options(&t.options);
                    for row in &t.rows {
                        for cell in row {
                            self.count("cell");
                            self.flow(&cell.body);
                        }
                    }
                }
                BlockKind::Channel(d) => {
                    self.count("channel declaration");
                    self.options(&d.options);
                }
                BlockKind::Region(d) => {
                    self.count("region declaration");
                    self.options(&d.options);
                }
                BlockKind::ShowRegion(s) => {
                    self.count("region shown");
                    self.options(&s.options);
                }
                BlockKind::Define(d) => {
                    self.count("command definition");
                    for p in &d.params {
                        if let Param::Named {
                            default: Some(v), ..
                        } = p
                        {
                            self.value(v);
                        }
                    }
                }
                BlockKind::Anchor(_) => self.count("chunk anchor"),
                BlockKind::Parallel(p) => {
                    self.count("parallel");
                    self.options(&p.options);
                    if let Some(left) = &p.left {
                        self.flow(left);
                    }
                    if let Some(right) = &p.right {
                        self.flow(right);
                    }
                }
                BlockKind::Raw(raw) => self.raw(raw),
            }
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for inline in inlines {
            match inline {
                Inline::Text(_) | Inline::Space | Inline::Quote { .. } => {}
                Inline::Comment(_) => self.count("comment"),
                Inline::Marked(m) => {
                    self.count("mark");
                    self.options(&m.options);
                    self.inlines(&m.body);
                }
                Inline::Note(n) => {
                    self.count("note");
                    self.options(&n.options);
                    self.flow(&n.body);
                }
                Inline::Anchor(_) => self.count("anchor"),
                Inline::Reference(_) => self.count("reference"),
                Inline::Foreign(_) => self.count("foreign"),
                Inline::Call(c) => {
                    self.count(match c.command {
                        Command::Vocab(_) => "command",
                        Command::Own(_) => "own command",
                    });
                    if let Some(args) = &c.args {
                        args.positional.iter().for_each(|v| self.value(v));
                        self.options(&args.named);
                    }
                }
                Inline::Image(i) => {
                    self.count("image");
                    self.options(&i.options);
                }
                Inline::Raw(raw) => self.raw(raw),
            }
        }
    }

    fn options(&mut self, options: &[Opt]) {
        for opt in options {
            self.value(&opt.value);
        }
    }

    fn value(&mut self, value: &Value) {
        match value {
            Value::Content(flow) => self.flow(flow),
            Value::Inline(inline) => self.inlines(std::slice::from_ref(inline)),
            Value::List(items) => items.iter().for_each(|v| self.value(v)),
            Value::Map(pairs) => pairs.iter().for_each(|(_, v)| self.value(v)),
            _ => {}
        }
    }
}
