//! The model, written as a ConTeXt (LuaMetaTeX) document (`BACKENDS.md` §9
//! step 8).
//!
//! The writer sets the page, the type and the note series in the document's
//! own setup lines, and leaves to `ksav-env.tex` only the macros the body
//! calls. Like the LaTeX writer, it writes every node it can and
//! `\ksavrefused{what}{why}` for each feature [`super::capability`] says
//! ConTeXt refuses, which stops the run, or is left out when the document asks
//! (`\ksavomitrefused`). The emitted source is the standalone export as well.
//!
//! # Channels are note series
//!
//! As in LaTeX, the default channel is series `A` and each declared channel
//! the next letter; in ConTeXt the series is `\definenote[ksavnoteA]`, and its
//! columns (`n=`) and run-in (`paragraph=yes`) are the series' own settings.
//! A critical channel (its `ראש` leaves out the number) has no unmarked
//! lemma in ConTeXt's notes: its notes are set as marked notes, the
//! quotation leading the text, and the report says so.
//!
//! # Notes inside notes
//!
//! A note's text cannot hold another note's insert. The inner mark is
//! `\note[ref]`, and its text follows the outermost note as
//! `\setnotetext[series][ref]{…}`, in the order the marks were written.
//!
//! # Regions keep their notes
//!
//! As in LaTeX (see [`super::latex`]): a note kept for a region is
//! `\ksavendnote{series}{bin}{…}` and prints where the region is shown, or
//! after the body by its placement.

use std::borrow::Cow;
use std::fmt::Write as _;

use super::capability::{self, support, Feature, Support};
use super::channels::{family_name_ok, label, one_line, title, Channels, Head};
use super::heading::{self, Headings};
use super::latex::{font_files, image_file, svg_to_pdf, Body};
use super::paint::{self, Forms};
use super::{
    Args, Block, BlockKind, Call, Command, Document, Engine, Flow, Gap, Heading, Inline, ListEntry,
    ListKind, Mark, Measure, Note, Opt, Placement, Table, Unprintable, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// The environment every emitted document loads, written beside it.
pub const KSAV_ENV: &str = include_str!("ksav-env.tex");

/// The file [`font_map`] is written to, which the document reads.
pub const FONT_MAP: &str = "ksav-fonts.tex";

/// ConTeXt's head for each heading level; a deeper heading is written as the
/// last. None is numbered (#354): `DocConfig::numbering` is page numbers.
const HEADS: [&str; heading::LEVELS] = [
    "section",
    "subsection",
    "subsubsection",
    "subsubsubsection",
    "subsubsubsubsection",
    "subsubsubsubsubsection",
];

/// Write a document as a ConTeXt source file.
#[must_use]
pub fn emit(doc: &Document) -> String {
    emit_mapped(doc).0
}

/// [`emit`], with the table beside it: for each line of `document.tex`, the
/// offset in the document it starts from (#271).
#[must_use]
pub fn emit_mapped(doc: &Document) -> (String, Vec<usize>) {
    let channels = Channels::of(&doc.body);
    let mut out = setup(&doc.setup, &channels);
    out.push_str("\\starttext\n");
    let columns = doc.setup.columns.max(1);
    if columns > 1 {
        let _ = writeln!(out, "\\startcolumns[n={columns}]");
    }
    let prefix = out.len();
    let step = doc.setup.line_numbers;
    let (body, marks) = body_text_mapped(&doc.body, &channels, &doc.setup, step);
    let lead = body.len() - body.trim_start_matches('\n').len();
    out.push_str(body.trim_matches('\n'));
    out.push('\n');
    if columns > 1 {
        out.push_str("\\stopcolumns\n");
    }
    out.push_str("\\stoptext\n");
    let mut anchors = vec![(0, 0)];
    anchors.extend(
        marks
            .into_iter()
            .filter_map(|(pos, at)| pos.checked_sub(lead).map(|pos| (pos + prefix, at))),
    );
    let map = super::line_map(&out, &anchors);
    (out, map)
}

/// The body alone, as it stands between `\starttext` and `\stoptext`. For
/// tests and for the `emitted` view.
#[must_use]
pub fn emit_body(body: &Flow) -> String {
    let channels = Channels::of(body);
    body_text(body, &channels, &DocConfig::default())
}

fn body_text(body: &Flow, channels: &Channels, setup: &DocConfig) -> String {
    let step = setup.line_numbers;
    body_text_mapped(body, channels, setup, step).0
}

/// The body, its lines numbered when the setup asks, then what is
/// kept for the end, and the marks tying its lines to the document.
fn body_text_mapped(
    body: &Flow,
    channels: &Channels,
    setup: &DocConfig,
    step: u32,
) -> (String, Vec<(usize, usize)>) {
    let mut headings = Headings::new(setup);
    // The setup wrote these.
    headings.changed(text);
    let mut w = Writer {
        out: String::new(),
        channels,
        depth: 0,
        hoisted: Vec::new(),
        refs: 0,
        headings,
        small_caps: false,
        marks: Vec::new(),
    };
    if step > 0 {
        let _ = writeln!(w.out, "\\startlinenumbering[step={step}]");
    }
    w.flow(body);
    if step > 0 {
        w.push("\n\\stoplinenumbering\n");
    }
    w.kept_at_end();
    (w.out, w.marks)
}

/// The setup lines: the environment, the page, the type, and a note series
/// for each channel.
fn setup(setup: &DocConfig, channels: &Channels) -> String {
    let mut p = String::new();
    p.push_str("% Written by Ksav for ConTeXt (LuaMetaTeX).\n");
    p.push_str("\\environment ksav-env\n");
    if setup.unprintable == Unprintable::Omit {
        p.push_str("\\ksavomitrefused\n");
    }
    let _ = writeln!(p, "\\input {FONT_MAP}");
    // The document's own ConTeXt bodies, before any call to them, as the
    // LaTeX writer moves its escape-block bodies into the preamble.
    for source in &channels.own.context_sources {
        p.push_str(source.trim_matches('\n'));
        p.push('\n');
    }

    // Page.
    match (setup.page_width_cm, setup.page_height_cm) {
        (Some(w), Some(h)) => {
            let _ = writeln!(p, "\\definepapersize[ksav][width={w}cm,height={h}cm]");
            p.push_str("\\setuppapersize[ksav][ksav]\n");
        }
        _ => {
            let paper = paper(&setup.paper);
            let _ = writeln!(p, "\\setuppapersize[{paper}][{paper}]");
        }
    }
    let m = setup.margin_cm;
    let inner = setup.margin_inner_cm.unwrap_or(m) + setup.gutter_cm.max(0.0);
    // The page number stands in the bottom margin, three tenths of the way
    // down it as Typst's does. ConTeXt counts the footer in the page's height,
    // so the margin is given to it rather than the text (#356). A bottom space
    // of exactly nothing means "the same as the top" to ConTeXt, so none is 1sp.
    let bottom = setup.margin_bottom_cm.unwrap_or(m);
    let (space, distance, footer) = if setup.numbering {
        // One line of the body, its strut's height and depth: ConTeXt stands
        // the number on the footer's last line.
        let line = (1.05 * setup.size_pt * 2.54 / 72.0).min(0.7 * bottom);
        (0.7 * bottom - line, 0.3 * bottom, line)
    } else {
        (bottom, 0.0, 0.0)
    };
    let space = if space >= 0.0001 {
        format!("{space:.4}cm")
    } else {
        "1sp".to_string()
    };
    let _ = writeln!(
        p,
        "\\setuplayout[backspace={inner}cm,cutspace={}cm,topspace={}cm,bottomspace={space},\
         width=middle,height=middle,header=0pt,headerdistance=0pt,footer={footer:.4}cm,\
         footerdistance={distance:.4}cm]",
        setup.margin_outer_cm.unwrap_or(m),
        setup.margin_top_cm.unwrap_or(m),
    );
    let sides = if setup.two_sided {
        "alternative=doublesided,"
    } else {
        ""
    };
    let _ = writeln!(p, "\\setuppagenumbering[{sides}location={{footer,middle}}]");

    // Language and direction.
    if setup.lang == "en" {
        p.push_str("\\mainlanguage[en]\n");
    } else {
        p.push_str("\\mainlanguage[he]\n\\setupdirections[bidi=global,method=three]\n");
    }
    let align = match (setup.lang == "en", setup.justify) {
        (true, true) => "",
        (true, false) => "raggedright",
        (false, true) => "r2l",
        (false, false) => "r2l,raggedleft",
    };
    if !align.is_empty() {
        let _ = writeln!(p, "\\setupalign[{align}]");
    }

    // Type, and the measure and headings of ksav-env.tex, in ems of the body.
    let size = setup.size_pt;
    let _ = writeln!(
        p,
        "\\ksavfont{{{}}}{{{size}pt}}",
        crate::model::latex::text(&setup.font)
    );
    let _ = writeln!(
        p,
        "\\ksavmeasure{{{}}}{{{}}}{{{}}}",
        setup.line_spacing_em, setup.para_spacing_em, setup.first_line_indent_em
    );
    for (i, keys) in Headings::new(setup).changed(text) {
        let _ = writeln!(p, "\\ksavheading{{{}}}{{{keys}}}", HEADS[i]);
    }
    p.push_str(looks());
    if setup.hebrew_numbering {
        p.push_str(
            "\\settrue\\ksavhebrewnumbers\n\\setupuserpagenumber[numberconversion=ksavhebrew]\n",
        );
    }
    if !setup.title.is_empty() || !setup.author.is_empty() {
        let _ = writeln!(
            p,
            "\\setupinteraction[state=start,title={{{}}},author={{{}}}]",
            text(&setup.title),
            text(&setup.author)
        );
    }

    // A note series per channel; set right to left before they are defined,
    // as each series takes its rule when it is made.
    if setup.lang != "en" {
        p.push_str("\\ksavrighttoleftnotes\n");
    }
    for letter in channels.letters() {
        let _ = writeln!(p, "\\definenote[ksavnote{letter}]");
        // A long note continues across the break instead of pinning a page's
        // body to a few lines (#356). Its own named line spacing keeps the
        // note's lines independent of the body's fixed `line=21pt`, which with
        // a long list in a note made ConTeXt's splitter loop pages forever
        // (#463).
        let _ = writeln!(
            p,
            "\\setupnote[ksavnote{letter}][split=tolerant,interlinespace=ksavnote]"
        );
        if setup.hebrew_numbering {
            let _ = writeln!(
                p,
                "\\setupnotation[ksavnote{letter}][numberconversion=ksavhebrew]"
            );
        }
    }
    for (decl, letter) in &channels.declared {
        let _ = writeln!(p, "% ערוץ {} = series {letter}", one_line(&decl.name));
        let settings = series_settings(&decl.options);
        if !settings.is_empty() {
            let _ = writeln!(p, "\\setupnote[ksavnote{letter}][{settings}]");
        }
    }
    p
}

/// A paper name as ConTeXt names it: `A4`, `B5`, `letter`.
fn paper(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "us-letter" | "letter" => "letter".to_owned(),
        "us-legal" | "legal" => "legal".to_owned(),
        _ => lower.to_ascii_uppercase(),
    }
}

/// A series' own settings: its `טורים` as columns, and run in as a
/// paragraph when its `גלישה` lists `רצף`.
fn series_settings(options: &[Opt]) -> String {
    let (columns, runs_in) = super::channels::arranged(options);
    let mut settings = Vec::new();
    if columns > 1 {
        settings.push(format!("n={columns}"));
    }
    if runs_in {
        settings.push("paragraph=yes".to_owned());
    }
    settings.join(",")
}

struct Writer<'a> {
    out: String,
    channels: &'a Channels,
    /// How many notes deep the writer is.
    depth: usize,
    /// The texts of notes written inside the outermost note, in order, to be
    /// written after it.
    hoisted: Vec<String>,
    /// How many inner notes have been given a reference.
    refs: usize,
    /// What headings look like from here on.
    headings: Headings,
    /// In the text of a heading set in small capitals.
    small_caps: bool,
    /// `(byte in out, document offset)` at the start of each block.
    marks: Vec<(usize, usize)>,
}

impl Writer<'_> {
    fn push(&mut self, s: &str) {
        self.out.push_str(s);
    }

    fn anchor(&mut self, at: usize) {
        if self.marks.last().is_none_or(|&(_, prev)| prev != at) {
            self.marks.push((self.out.len(), at));
        }
    }

    fn gap(&mut self, gap: Gap) {
        match gap {
            Gap::None => {}
            Gap::Space => self.push("\n"),
            Gap::Break => self.push("\n\n"),
        }
    }

    /// What no `#הצג_אזור` printed, in the order Typst's `#מסמך` prints it.
    fn kept_at_end(&mut self) {
        for place in [
            Placement::SectionEnd,
            Placement::DocumentEnd,
            Placement::File,
        ] {
            let regions = self
                .channels
                .kept
                .iter()
                .filter(|r| {
                    !self.channels.shown.contains(r) && self.channels.placement(r) == Some(place)
                })
                .cloned()
                .collect::<Vec<_>>();
            for region in regions {
                self.push("\n");
                self.show(&region, None);
            }
        }
    }

    /// Print what is kept for a region: its title, then each channel's notes.
    /// A region with nothing kept prints nothing, not even its title.
    fn show(&mut self, region: &str, asked: Option<&Flow>) {
        let channels = self.channels;
        let bins = channels.bins_of(region);
        if bins.is_empty() {
            return;
        }
        if channels.placement(region) == Some(Placement::File) {
            self.push("\\ksavsheet");
        }
        let decl = channels.regions.iter().find(|r| r.name == region);
        if let Some(head) = asked.or_else(|| decl.and_then(|d| title(&d.options))) {
            self.push("\\ksavregiontitle{");
            self.flow(head);
            self.push("}");
        }
        for bin in bins {
            let _ = write!(self.out, "\\ksavendnotes{{{bin}}}");
        }
    }

    fn refused(&mut self, feature: Feature) {
        let why = match support(Engine::Context, feature) {
            Support::Refused(why) => why,
            _ => "",
        };
        let _ = write!(
            self.out,
            "\\ksavrefused{{{}}}{{{}}}",
            text(&feature.to_string()),
            text(why)
        );
    }

    /// A command: the body `ksav-env.tex` defines for it, or each refusal the
    /// capability table reports for the call, in its order.
    fn call(&mut self, c: &Call) {
        if !self.channels.own.context.contains_key(c.command.name()) && self.headings.settle(c) {
            for name in self.headings.unknown(c) {
                let _ = write!(
                    self.out,
                    "\\ksavrefused{{{}}}{{{}}}",
                    text(&name),
                    text("אין הגדרה כזאת בהגדרות הכותרות · no such heading setting")
                );
            }
            for (i, keys) in self.headings.changed(text) {
                let _ = write!(self.out, "\\ksavheading{{{}}}{{{keys}}}", HEADS[i]);
            }
            return;
        }
        let empty = Args::default();
        let args = c.args.as_ref().unwrap_or(&empty);
        let values = args
            .positional
            .iter()
            .chain(args.named.iter().map(|o| &o.value));
        let (lists, maps) = capability::positional_shapes(&args.positional);
        let refused: Vec<Feature> = capability::call_features(
            c,
            &self.channels.own,
            args.positional.len(),
            !args.named.is_empty(),
            lists,
            maps,
        )
        .into_iter()
        .chain(
            values
                .filter_map(capability::arg_shape)
                .map(Feature::Argument),
        )
        .filter(|f| matches!(support(Engine::Context, *f), Support::Refused(_)))
        .collect();
        let name = c.command.name();
        let found = match &c.command {
            Command::Vocab(_) => self
                .channels
                .own
                .context
                .get(name)
                .copied()
                .or_else(|| body(name)),
            Command::Own(_) => self.channels.own.context.get(name).copied(),
        };
        let body = match found {
            Some(body) if refused.is_empty() => body,
            _ => {
                for feature in refused {
                    self.refused(feature);
                }
                return;
            }
        };
        let _ = write!(self.out, "\\ksavcall{{{name}}}");
        if body.named {
            self.named(&args.named);
        }
        for v in &args.positional {
            self.push("{");
            self.argument(v);
            self.push("}");
        }
    }

    /// Named settings, as the bracketed argument a macro takes them in.
    fn named(&mut self, options: &[Opt]) {
        self.push("[");
        for (i, opt) in options.iter().enumerate() {
            if i > 0 {
                self.push(",");
            }
            if let Some(setting) = paint::setting(&opt.name, &opt.value, &FORMS) {
                self.push(&setting);
            } else {
                let _ = write!(self.out, "{}={{", opt.name);
                self.argument(&opt.value);
                self.push("}");
            }
        }
        self.push("]");
    }

    /// One argument's value, as a body takes it.
    fn argument(&mut self, value: &Value) {
        match value {
            Value::None | Value::Auto => {}
            Value::Bool(b) => self.push(if *b { "true" } else { "false" }),
            Value::Int(n) => {
                let _ = write!(self.out, "{n}");
            }
            Value::Float(f) => {
                let _ = write!(self.out, "{f}");
            }
            Value::Measure(m) => {
                if let Some(l) = length(*m) {
                    self.push(&l);
                }
            }
            Value::Str(s) => self.push(&text(s)),
            Value::Content(flow) => self.flow(flow),
            Value::Inline(inline) => self.inlines(std::slice::from_ref(inline)),
            Value::Colour(c) => self.push(&c.hex),
            Value::Align(a) => self.push(a.name()),
            // A list is a group sequence inside the argument's own braces, as
            // in LaTeX; a map is a nested `key={value}` list.
            Value::List(items) => {
                for item in items {
                    self.push("{");
                    self.argument(item);
                    self.push("}");
                }
            }
            Value::Map(pairs) => {
                for (i, (k, v)) in pairs.iter().enumerate() {
                    if i > 0 {
                        self.push(",");
                    }
                    let _ = write!(self.out, "{}={{", text(k));
                    self.argument(v);
                    self.push("}");
                }
            }
            // Refused before the call is written.
            Value::Stroke(..) => {}
        }
    }

    fn flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            self.anchor(block.span.from);
            self.gap(block.gap);
            self.block(block);
        }
        self.gap(flow.tail);
    }

    /// A heading, its number and its line under the text within its title. A
    /// look its head does not have is given beside it.
    fn heading(&mut self, h: &Heading) {
        let look = self.headings.next(h.level, &h.options);
        let (head, own) = self.headings.head(h.level, &look, text);
        if let Some(keys) = &own {
            let _ = write!(self.out, "\\ksavheadingwith{{{keys}}}{{");
        }
        let _ = write!(self.out, "\\{}{{", HEADS[head]);
        self.small_caps = look.small_caps;
        if look.underline {
            self.push("\\ksavheadline{");
        }
        if let Some(number) = &look.number {
            self.push("\\ksavheadnumber{");
            self.letters(number);
            self.push("}");
        }
        self.inlines(&h.body);
        if look.underline {
            self.push("}");
        }
        self.small_caps = false;
        self.push(if own.is_some() { "}}" } else { "}" });
    }

    /// Characters, a heading's lower case as small capitals when it asks.
    fn letters(&mut self, s: &str) {
        if self.small_caps && self.depth == 0 {
            self.push(&heading::small_caps(s, text));
        } else {
            self.push(&text(s));
        }
    }

    fn block(&mut self, block: &Block) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines),
            BlockKind::Heading(h) => self.heading(h),
            BlockKind::List(list) => {
                let kind = match list.kind {
                    ListKind::Bullet => "",
                    ListKind::Numbered => "[n]",
                    ListKind::HebrewNumbered => "[hebrewnumerals]",
                };
                let _ = writeln!(self.out, "\\startitemize{kind}");
                for entry in &list.items {
                    match entry {
                        ListEntry::Item(item) => {
                            self.push("\\item ");
                            self.flow(item);
                            self.push("\n");
                        }
                        ListEntry::Other(inline) => {
                            self.inlines(std::slice::from_ref(inline));
                            self.push("\n");
                        }
                    }
                }
                self.push("\\stopitemize");
            }
            BlockKind::Table(table) => self.table(table),
            // The setup declared it.
            BlockKind::Channel(d) => {
                let letter = self.channels.series(Some(&d.name));
                let _ = writeln!(self.out, "% ערוץ {} = series {letter}", one_line(&d.name));
            }
            BlockKind::Region(_) | BlockKind::Define(_) => {}
            BlockKind::ShowRegion(show) => {
                let asked = title(&show.options);
                self.show(&show.name, asked);
            }
            BlockKind::Raw(_) => self.refused(Feature::TypstSource),
        }
    }

    /// A table as ConTeXt's tabulate, one column per model column.
    fn table(&mut self, table: &Table) {
        let columns = vec!["l"; table.columns].join("|");
        let _ = writeln!(self.out, "\\starttabulate[|{columns}|]");
        for row in &table.rows {
            for cell in row {
                self.push("\\NC ");
                if cell.header {
                    self.push("{\\bf ");
                }
                self.cell_body(&cell.body);
                if cell.header {
                    self.push("}");
                }
                self.push(" ");
            }
            self.push("\\NC\\NR\n");
        }
        self.push("\\stoptabulate\n");
    }

    fn cell_body(&mut self, flow: &Flow) {
        let outer = std::mem::take(&mut self.out);
        self.flow(flow);
        let body = std::mem::replace(&mut self.out, outer);
        self.push(body.trim());
    }

    /// A note's text, written apart from the text around it.
    fn note_text(&mut self, note: &Note) -> String {
        self.depth += 1;
        let outer = std::mem::take(&mut self.out);
        self.flow(&note.body);
        let body = std::mem::replace(&mut self.out, outer);
        self.depth -= 1;
        body.trim_matches('\n').to_owned()
    }

    /// A critical channel's note: its quotation, when the channel heads its
    /// entries with one, leads the text.
    fn lemma(head: Option<Head>, note: &Note, body: String) -> String {
        let quote = note
            .options
            .iter()
            .find_map(|o| match (&*o.name, &o.value) {
                ("ציטוט", Value::Str(s)) => Some(text(s)),
                _ => None,
            });
        match (head, quote) {
            (Some(h), Some(q)) if h.quote => format!("\\ksavlemma{{{q}}}{body}"),
            _ => body,
        }
    }

    fn note(&mut self, n: &Note) {
        let series = self.channels.series(n.channel.as_deref());
        let head = self.channels.head(n.channel.as_deref());
        if let Some(region) = self.channels.region_of(n) {
            // Kept, not inserted, so never hoisted; and a note inside it is a
            // note in kept text, not in an insert.
            let bin = self.channels.bin(&region, series);
            let depth = std::mem::replace(&mut self.depth, 0);
            let hoisted = std::mem::take(&mut self.hoisted);
            let outer = std::mem::take(&mut self.out);
            self.flow(&n.body);
            for text in std::mem::take(&mut self.hoisted) {
                self.out.push_str(&text);
            }
            let body = std::mem::replace(&mut self.out, outer);
            self.depth = depth;
            self.hoisted = hoisted;
            let _ = write!(
                self.out,
                "\\ksavendnote{{{series}}}{{{bin}}}{{{}}}",
                body.trim_matches('\n')
            );
        } else if self.depth == 0 {
            let body = self.note_text(n);
            let body = Self::lemma(head, n, body);
            let _ = write!(self.out, "\\ksavnote{series}{{{body}}}");
            for text in std::mem::take(&mut self.hoisted) {
                self.push(&text);
            }
        } else {
            self.refs += 1;
            let reference = format!("ksavinner{}", self.refs);
            let _ = write!(self.out, "\\note[{reference}]");
            // Reserve the slot first, so a note inside this one follows it.
            let slot = self.hoisted.len();
            self.hoisted.push(String::new());
            let body = self.note_text(n);
            let body = Self::lemma(head, n, body);
            self.hoisted[slot] = format!("\\setnotetext[ksavnote{series}][{reference}]{{{body}}}");
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            match inline {
                Inline::Text(t) => self.letters(t),
                Inline::Space => self.push(" "),
                Inline::Quote { double } => {
                    let opens = i == 0
                        || match &inlines[i - 1] {
                            Inline::Space => true,
                            Inline::Text(t) => t.ends_with(['(', '[', '{', ' ']),
                            _ => false,
                        };
                    self.push(match (double, opens) {
                        (true, true) => "\\ksavlqq{}",
                        (true, false) => "\\ksavrqq{}",
                        (false, true) => "\\ksavlq{}",
                        (false, false) => "\\ksavrq{}",
                    });
                }
                Inline::Comment(c) => {
                    for line in c.source.lines() {
                        self.push("%");
                        self.push(line);
                        self.push("\n");
                    }
                }
                Inline::Marked(m) => {
                    if let (Mark::Highlight, Some(c)) = (m.mark, paint::painted(&m.options)) {
                        let _ = write!(self.out, "{{\\definecolor[ksavmark][h={}]", c.hex);
                        self.push("\\ksavhighlight[color=ksavmark]{");
                        self.inlines(&m.body);
                        self.push("}}");
                        continue;
                    }
                    let (open, close) = match m.mark {
                        Mark::Bold | Mark::Strong => ("{\\bf ", "}"),
                        Mark::Italic => ("{\\sl ", "}"),
                        Mark::Emphasis => ("\\emph{", "}"),
                        Mark::Underline => ("\\underbar{", "}"),
                        Mark::Strike => ("\\overstrike{", "}"),
                        Mark::Highlight => ("\\ksavhighlight{", "}"),
                        Mark::Superscript => ("\\high{", "}"),
                        Mark::Subscript => ("\\low{", "}"),
                        Mark::SmallCaps => ("{\\sc ", "}"),
                    };
                    self.push(open);
                    self.inlines(&m.body);
                    self.push(close);
                }
                Inline::Note(n) => self.note(n),
                Inline::Anchor(a) => {
                    let _ = write!(self.out, "\\ksavanchor{{{}}}", label(&a.name));
                }
                Inline::Reference(r) => {
                    let _ = write!(self.out, "\\ksavref{{{}}}", label(&r.name));
                }
                Inline::Image(image) => {
                    self.push("\\ksavimage");
                    if !image.options.is_empty() {
                        self.named(&image.options);
                    }
                    let _ = write!(self.out, "{{{}}}", image_file(&image.asset));
                }
                Inline::Foreign(f) if f.engine == Engine::Context && declares(&f.source) => {}
                Inline::Foreign(f) if f.engine == Engine::Context => self.push(&f.source),
                Inline::Foreign(f) => self.refused(Feature::Foreign(f.engine)),
                Inline::Call(c) => self.call(c),
                Inline::Raw(_) => self.refused(Feature::TypstSource),
            }
        }
    }
}

/// A length as ConTeXt writes it: LaTeX's, but the line is `\hsize`.
fn length(m: Measure) -> Option<String> {
    super::latex::length(m).map(|l| l.replace("\\linewidth", "\\hsize"))
}

/// The `\ksavlook` lines, as `ksav-env.tex`'s keys take them.
fn looks() -> &'static str {
    static LOOKS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    LOOKS.get_or_init(|| paint::looks(&FORMS))
}

/// The values ConTeXt writes in a form of its own.
const FORMS: Forms = Forms {
    length,
    text,
    colour: |c| c.hex.clone(),
};

/// Characters as they print, written so ConTeXt prints them: its specials,
/// `|` among them, as the letters ConTeXt names. Ligatures need nothing: the
/// `ksav` font feature turns them off.
#[must_use]
pub fn text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\letterbackslash{}"),
            '{' => out.push_str("\\letterleftbrace{}"),
            '}' => out.push_str("\\letterrightbrace{}"),
            '#' => out.push_str("\\letterhash{}"),
            '$' => out.push_str("\\letterdollar{}"),
            '%' => out.push_str("\\letterpercent{}"),
            '&' => out.push_str("\\letterampersand{}"),
            '_' => out.push_str("\\letterunderscore{}"),
            '~' => out.push_str("\\lettertilde{}"),
            '^' => out.push_str("\\letterhat{}"),
            '|' => out.push_str("\\letterbar{}"),
            '\u{a0}' => out.push('~'),
            // Direction is set by the environment; an invisible bidi mark would
            // print as a missing glyph in the bundled font (#355).
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            _ => out.push(c),
        }
    }
    out
}

/// Every command `ksav-env.tex` has a body for, by its Hebrew name. A line
/// starting `% \ksavdefine{` is the whole of declaring one, so the
/// capability table and the writer read the environment itself and cannot
/// drift from it.
#[must_use]
pub fn bodies() -> &'static std::collections::BTreeMap<&'static str, Body> {
    static BODIES: std::sync::OnceLock<std::collections::BTreeMap<&'static str, Body>> =
        std::sync::OnceLock::new();
    BODIES.get_or_init(|| declared(KSAV_ENV).collect())
}

/// Every body a ConTeXt source declares: each line that starts (after
/// indentation) `% \ksavdefine{name}{spec}`, as `ksav-env.tex` writes them.
pub fn declared(source: &str) -> impl Iterator<Item = (&str, Body)> {
    source.lines().filter_map(|line| {
        let rest = line
            .trim_start()
            .strip_prefix("% \\ksavdefine{")
            .or_else(|| line.trim_start().strip_prefix("\\ksavdefine{"))?;
        let (name, rest) = rest.split_once('}')?;
        let spec = rest.strip_prefix('{')?;
        Some((name, super::latex::parse_spec(spec)))
    })
}

/// Whether a ConTeXt escape block declares a body.
#[must_use]
pub fn declares(source: &str) -> bool {
    declared(source).next().is_some()
}

/// The body `ksav-env.tex` has for a command, if any.
#[must_use]
pub fn body(command: &str) -> Option<Body> {
    bodies().get(command).copied()
}

/// The features this document uses that ConTeXt refuses.
#[must_use]
pub fn refusals(doc: &Document) -> Vec<capability::Gap> {
    capability::Report::of(&doc.body, Engine::Context)
        .refused()
        .cloned()
        .collect()
}

/// Each family's faces as a typescript by file, and the family's name mapped
/// to it, which `\ksavfont` reads. By file, as for LaTeX: a family looked up
/// by name would need ConTeXt's font database to index the job directory.
#[must_use]
pub fn font_map(files: &[(String, &[u8])]) -> String {
    use typst::text::{FontInfo, FontStyle};
    let mut families: std::collections::BTreeMap<String, [Option<(u16, &str)>; 4]> =
        Default::default();
    let mut hebrew = std::collections::BTreeSet::new();
    for (name, bytes) in files {
        let Some(info) = FontInfo::iter(bytes).next() else {
            continue;
        };
        if info.coverage.contains(u32::from('א')) {
            hebrew.insert(name.as_str());
        }
        let weight = info.variant.weight.to_number();
        let bold = weight >= 600;
        let italic = info.variant.style != FontStyle::Normal;
        let slot = usize::from(bold) + 2 * usize::from(italic);
        let distance = weight.abs_diff(if bold { 700 } else { 400 });
        let faces = families.entry(info.family).or_default();
        if faces[slot].is_none_or(|(d, _)| distance < d) {
            faces[slot] = Some((distance, name));
        }
    }
    let mut out =
        String::from("% Written by Ksav: each font family the document can name, by file.\n");
    // A face without an italic file still leans when asked (#468): the bundled
    // Hebrew families ship upright and bold only, and ConTeXt substituted the
    // upright face for \sl in silence.
    out.push_str("\\definefontfeature[ksavslanted][ksav][slant=.2]\n");
    out.push_str(&fallbacks(files));
    for (index, (family, faces)) in families
        .iter()
        .filter(|(family, faces)| family_name_ok(family) && faces[0].is_some())
        .enumerate()
    {
        let Some((_, upright)) = faces[0] else {
            continue;
        };
        let bold = faces[1].map_or(upright, |(_, f)| f);
        let (italic, italic_features) =
            faces[2].map_or((upright, "ksavslanted"), |(_, f)| (f, "ksav"));
        let (bold_italic, bold_italic_features) =
            faces[3].map_or((bold, "ksavslanted"), |(_, f)| (f, "ksav"));
        let borrow = if hebrew.contains(upright) {
            "ksavsymbols"
        } else {
            "ksavletters"
        };
        let face = format!("ksavface{index}");
        let _ = writeln!(out, "\\starttypescript[serif][{face}]");
        for (slot, file, features) in [
            ("Serif", upright, "ksav"),
            ("SerifBold", bold, "ksav"),
            ("SerifItalic", italic, italic_features),
            ("SerifSlanted", italic, italic_features),
            ("SerifBoldItalic", bold_italic, bold_italic_features),
            ("SerifBoldSlanted", bold_italic, bold_italic_features),
        ] {
            let _ = writeln!(
                out,
                "  \\definefontsynonym[{slot}][file:{file}][features={features},fallbacks={borrow}]"
            );
        }
        out.push_str("\\stoptypescript\n");
        let _ = writeln!(
            out,
            "\\definetypeface[{face}][rm][serif][{face}][default][features=ksav]"
        );
        let _ = writeln!(
            out,
            "\\expandafter\\def\\csname ksavfamily:{family}\\endcsname{{{face}}}"
        );
    }
    out
}

/// The faces a character is borrowed from when the document's own lacks it.
/// Typst does this unasked; ConTeXt drops the character and only its log says
/// so (#477). `ksavsymbols` leaves Hebrew alone, because a mark from another
/// face has no anchor on this one's letter; `ksavletters` is for a family
/// with no Hebrew at all.
///
/// `target` is each range's own start: without it `check=yes` looks up
/// nothing (`font-col.lmt`) and borrows no character. Bidi controls are in no
/// range, since a face lacking one has nothing to draw.
fn fallbacks(files: &[(String, &[u8])]) -> String {
    const SYMBOLS: &[(u32, u32)] = &[
        (0x21, 0x7E),
        (0xA0, 0x58F),
        (0x1E00, 0x1FFF),
        (0x2010, 0x2027),
        (0x2030, 0x205E),
        (0x2070, 0x2BFF),
    ];
    const HEBREW: &[(u32, u32)] = &[(0x591, 0x5F4), (0xFB1D, 0xFB4F)];
    const MATH: &str = "NewCMMath-Regular.otf";
    const MONO: &str = "CascadiaMono.ttf";
    const DAVID: &str = "DavidLibre-Regular.ttf";
    let mut out = String::new();
    for (name, lenders) in [
        ("ksavsymbols", &[(MATH, SYMBOLS), (MONO, SYMBOLS)][..]),
        (
            "ksavletters",
            &[(MATH, SYMBOLS), (MONO, SYMBOLS), (DAVID, HEBREW)][..],
        ),
    ] {
        for (file, ranges) in lenders {
            if !files.iter().any(|(name, _)| name == file) {
                continue;
            }
            for (from, to) in *ranges {
                let _ = writeln!(
                    out,
                    "\\definefontfallback[{name}][file:{file}][0x{from:04X}-0x{to:04X}][force=no,check=yes,target=0x{from:04X}]"
                );
            }
        }
    }
    out
}

/// Every file a ConTeXt build reads, under the name it reads it by: what the
/// job runner writes into its job directory, and what a source export ships.
#[must_use]
pub fn source_files<'a>(doc: &Document, assets: &'a Assets) -> Vec<(String, Cow<'a, [u8]>)> {
    let fonts = font_files(assets);
    let mut files: Vec<(String, Cow<'a, [u8]>)> = vec![
        (
            "document.tex".to_owned(),
            Cow::Owned(emit(doc).into_bytes()),
        ),
        (
            "ksav-env.tex".to_owned(),
            Cow::Borrowed(KSAV_ENV.as_bytes()),
        ),
        (
            FONT_MAP.to_owned(),
            Cow::Owned(font_map(&fonts).into_bytes()),
        ),
    ];
    let faces: Vec<&[u8]> = fonts.iter().map(|(_, bytes)| *bytes).collect();
    files.extend(
        fonts
            .into_iter()
            .map(|(name, bytes)| (name, Cow::Borrowed(bytes))),
    );
    for file in &assets.files {
        let name = image_file(&file.name);
        if name.is_empty() {
            continue;
        }
        let svg = std::path::Path::new(&file.name)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("svg"));
        let bytes = if svg {
            svg_to_pdf(&file.bytes, &faces).map_or(Cow::Borrowed(file.bytes.as_slice()), Cow::Owned)
        } else {
            Cow::Borrowed(file.bytes.as_slice())
        };
        files.push((name, bytes));
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specials_are_letters() {
        assert_eq!(text("a|b_c"), "a\\letterbar{}b\\letterunderscore{}c");
        assert_eq!(text("--"), "--");
    }

    #[test]
    fn a_label_holds_no_reference_syntax() {
        assert_eq!(label("a:b[c]"), "ksav-a_b_c_");
    }

    /// Every face borrows what it lacks, and a range names its target:
    /// without one ConTeXt's `check=yes` borrows nothing.
    #[test]
    fn a_face_borrows_the_characters_it_lacks() {
        let map = font_map(&font_files(&Assets::default()));
        let lines = |start: &str| -> Vec<&str> {
            map.lines()
                .filter(|l| l.trim_start().starts_with(start))
                .collect()
        };
        let ranges = lines("\\definefontfallback");
        assert!(!ranges.is_empty());
        for line in ranges {
            let from = line.split("][").nth(2).and_then(|r| r.split('-').next());
            assert!(
                from.is_some_and(|f| line.ends_with(&format!("target={f}]"))),
                "{line}"
            );
        }
        for line in lines("\\definefontsynonym") {
            let lender = if line.contains("NewCMMath") || line.contains("Cascadia") {
                "fallbacks=ksavletters]"
            } else {
                "fallbacks=ksavsymbols]"
            };
            assert!(line.ends_with(lender), "{line}");
        }
    }

    #[test]
    fn papers_are_contexts_names() {
        assert_eq!(paper("a4"), "A4");
        assert_eq!(paper("us-letter"), "letter");
    }

    #[test]
    fn a_channel_takes_its_columns_and_run_in() {
        let opts = vec![
            Opt {
                name: "טורים".into(),
                value: Value::Int(4),
            },
            Opt {
                name: "גלישה".into(),
                value: Value::Str("רצף".into()),
            },
        ];
        assert_eq!(series_settings(&opts), "n=4,paragraph=yes");
    }
}
