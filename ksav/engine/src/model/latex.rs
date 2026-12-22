//! The model, written as LaTeX for LuaLaTeX, `reledmac` and `ksav.sty`
//! (`BACKENDS.md` §9 step 3).
//!
//! The emitter writes a whole document: a preamble from the page setup and the
//! channels the body declares, then the body. It writes every node it can, and
//! for each feature [`super::capability`] says LaTeX refuses it writes
//! `\ksavrefused{what}`, which `ksav.sty` either stops on (the default) or
//! leaves out, as the writer chose (Q2). So the emitted source is the
//! standalone export of §8a as well: it compiles outside Ksav, with `ksav.sty`
//! beside it.
//!
//! # Notes inside notes are hoisted
//!
//! In TeX, an `\insert` made while another note's text is being set never
//! reaches the page (the spike, `decisions/2026-11-30-backends-spike.md`). A
//! note on a note is therefore split, as both TeX engines allow: its mark
//! stays where the writer put it (`\footnoteBmark`), and its text follows the
//! outermost note (`\footnoteBtext{…}`), recursively, in the order the marks
//! were written.
//!
//! # Channels are reledmac series
//!
//! The default channel is series `A`. Each declared channel gets the next
//! letter, in the order the body declares them, and the preamble declares the
//! series and how each is numbered and arranged.
//!
//! # Regions keep their notes
//!
//! A note filed into a region (`#אזור`), or written in a channel placed at the
//! end of a section, of the document, or on a sheet of its own, is not a
//! reledmac note: it is kept (`\ksavendnote{series}{bin}{…}`), one bin per
//! region and series, and printed where `#הצג_אזור` shows the region. What no
//! `#הצג_אזור` shows prints after the body by its placement, as Typst's
//! `#מסמך` prints it. A region is not drawn in a frame of its own; the
//! capability table says so.
//!
//! # Numbered lines and lemmata
//!
//! With line numbers on (`DocConfig::line_numbers`), or with any channel whose
//! entries are not headed by a number, the body is reledmac's numbered text:
//! `\beginnumbering`, each top-level block a `\pstart … \pend` and each
//! heading `\eledsection` and its kin. A channel whose `ראש` leaves out
//! `"מספר"` is a reledmac **critical** series: its notes put no mark in the
//! text and are `\edtext{}{\lemma{quote}\Afootnote[…]{…}}`, headed by the
//! line (`"שורה"`) and the note's `ציטוט` (`"ציטוט"`) as the channel asks.

use std::borrow::Cow;
use std::fmt::Write as _;
use std::path::Path;

use super::capability::{self, support, Feature, Support};
use super::channels::{family_name_ok, head, label, one_line, title, Channels, Head};
use super::heading::{self, Headings};
use super::paint::{self, Forms};
use super::{
    Args, Block, BlockKind, Call, Command, Document, Engine, Flow, Gap, Heading, Inline, ListEntry,
    ListKind, Mark, Measure, Note, Opt, Placement, Table, Unit, Unprintable, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// The package every emitted document loads. Written beside the `.tex` by the
/// job runner, and by the source export.
pub const KSAV_STY: &str = include_str!("ksav.sty");

/// The Lua that holds a document's own code away from the filesystem (#292).
pub const KSAV_SANDBOX_LUA: &str = include_str!("ksav-sandbox.lua");

/// Write a document as a LuaLaTeX source file.
#[must_use]
///
/// What happens to a feature LaTeX cannot print is the document's own
/// `unprintable` setting.
pub fn emit(doc: &Document) -> String {
    emit_mapped(doc).0
}

/// [`emit`], with the table beside it: for each line of `document.tex`, the
/// offset in the document it starts from (#271). A preamble line comes from
/// the document's opening, or from the declaration that produced it.
#[must_use]
pub fn emit_mapped(doc: &Document) -> (String, Vec<usize>) {
    let channels = Channels::of(&doc.body);
    let mut out = preamble(&doc.setup, &channels);
    let numbered = doc.setup.line_numbers > 0 || channels.any_critical();
    let (body, marks) = body_text_mapped(&doc.body, &channels, numbered, &doc.setup);
    out.push_str("\\begin{document}\n");
    let prefix = out.len();
    let lead = body.len() - body.trim_start_matches('\n').len();
    out.push_str(body.trim_matches('\n'));
    out.push_str("\n\\end{document}\n");
    let mut anchors = vec![(0, 0)];
    anchors.extend(
        marks
            .into_iter()
            .filter_map(|(pos, at)| pos.checked_sub(lead).map(|pos| (pos + prefix, at))),
    );
    let map = super::line_map(&out, &anchors);
    (out, map)
}

/// The body alone, as it stands between `\begin{document}` and
/// `\end{document}`. For tests and for the `emitted` view.
#[must_use]
pub fn emit_body(body: &Flow) -> String {
    let channels = Channels::of(body);
    let numbered = channels.any_critical();
    body_text(body, &channels, numbered, &DocConfig::default())
}

fn body_text(body: &Flow, channels: &Channels, numbered: bool, setup: &DocConfig) -> String {
    body_text_mapped(body, channels, numbered, setup).0
}

/// The body, numbered as reledmac's text when `numbered`, then what is kept
/// for the end, and the marks tying its lines to the document.
fn body_text_mapped(
    body: &Flow,
    channels: &Channels,
    numbered: bool,
    setup: &DocConfig,
) -> (String, Vec<(usize, usize)>) {
    let mut headings = Headings::new(setup);
    // The preamble wrote these.
    headings.changed(text);
    let mut w = Writer {
        out: String::new(),
        channels,
        depth: 0,
        hoisted: Vec::new(),
        numbered,
        in_text: false,
        in_heading: false,
        heading_notes: Vec::new(),
        headings,
        small_caps: false,
        marks: Vec::new(),
    };
    if numbered {
        w.push("\\beginnumbering\n");
    }
    w.flow(body);
    if numbered {
        w.push("\n\\endnumbering\n");
    }
    w.kept_at_end();
    (w.out, w.marks)
}

/// The command for each heading level; a deeper heading is written as the
/// last, as the prelude's ramp has it. The sixth is ksav.sty's own (#472).
const HEADS: [&str; heading::LEVELS] = [
    "section",
    "subsection",
    "subsubsection",
    "paragraph",
    "subparagraph",
    "subsubparagraph",
];

fn preamble(setup: &DocConfig, channels: &Channels) -> String {
    let mut p = String::new();
    let _ = writeln!(p, "\\documentclass[12pt]{{article}}");
    // Page and type.
    let mut geometry = vec![];
    match (setup.page_width_cm, setup.page_height_cm) {
        (Some(w), Some(h)) => geometry.push(format!("paperwidth={w}cm,paperheight={h}cm")),
        _ => geometry.push(format!("{}paper", setup.paper.to_ascii_lowercase())),
    }
    let m = setup.margin_cm;
    geometry.push(format!("top={}cm", setup.margin_top_cm.unwrap_or(m)));
    geometry.push(format!("bottom={}cm", setup.margin_bottom_cm.unwrap_or(m)));
    geometry.push(format!("inner={}cm", setup.margin_inner_cm.unwrap_or(m)));
    geometry.push(format!("outer={}cm", setup.margin_outer_cm.unwrap_or(m)));
    if setup.gutter_cm > 0.0 {
        geometry.push(format!("bindingoffset={}cm", setup.gutter_cm));
    }
    if setup.two_sided {
        geometry.push("twoside".to_string());
    }
    let _ = writeln!(p, "\\usepackage[{}]{{geometry}}", geometry.join(","));

    let letters: Vec<String> = channels.letters().map(String::from).collect();
    let omit = match setup.unprintable {
        Unprintable::Stop => "",
        Unprintable::Omit => "refused=omit,",
    };
    let _ = writeln!(
        p,
        "\\usepackage[{omit}series={{{}}}]{{ksav}}",
        letters.join(",")
    );
    // The document's own bodies, before any call to them, and after
    // ksav.sty's, which they may replace.
    for source in &channels.own.latex_sources {
        p.push_str(source.trim_matches('\n'));
        p.push('\n');
    }
    let _ = writeln!(
        p,
        "\\ksavsetup{{lang={},font={{{}}},size={}pt,leading={}em,parskip={}em,indent={}em,justify={},hebrewnumbering={},numbering={},columns={}}}",
        text(&setup.lang),
        text(&setup.font),
        setup.size_pt,
        setup.line_spacing_em,
        setup.para_spacing_em,
        setup.first_line_indent_em,
        setup.justify,
        setup.hebrew_numbering,
        setup.numbering,
        setup.columns.max(1),
    );
    if setup.line_numbers > 0 {
        let n = setup.line_numbers;
        let _ = writeln!(p, "\\firstlinenum{{{n}}}\\linenumincrement{{{n}}}");
    } else if channels.any_critical() {
        // Numbered for the lemmata, which need line numbers kept, but not
        // printed in the margin.
        let _ = writeln!(p, "\\ksavhidelinenumbers");
    }
    for (i, keys) in Headings::new(setup).changed(text) {
        let _ = writeln!(p, "\\ksavheading{{{}}}{{{keys}}}", i + 1);
    }
    p.push_str(looks());
    if !setup.title.is_empty() || !setup.author.is_empty() {
        let _ = writeln!(
            p,
            "\\hypersetup{{pdftitle={{{}}},pdfauthor={{{}}}}}",
            text(&setup.title),
            text(&setup.author)
        );
    }
    for (decl, letter) in &channels.declared {
        let _ = write!(p, "\\ksavchannel{{{letter}}}{{{}}}", text(&decl.name));
        let placement = decl.placement.map_or("foot", placement_key);
        let kind = if head(&decl.options).is_some() {
            "critical"
        } else {
            "familiar"
        };
        let _ = writeln!(
            p,
            "{{{placement}}}{{{}}}{{{kind}}}",
            arrangement(&decl.options)
        );
    }
    p
}

/// How reledmac arranges a channel's series: its `טורים`, up to three, and
/// otherwise run in as one paragraph when the channel's `גלישה` lists `רצף`.
/// Typst runs a channel in only when its region is full; reledmac's paragraph
/// arrangement is for every page, and the report says so.
fn arrangement(options: &[Opt]) -> &'static str {
    match super::channels::arranged(options) {
        (2, _) => "twocol",
        (n, _) if n > 2 => "threecol",
        (_, true) => "paragraph",
        _ => "normal",
    }
}

/// The key `ksav.sty`'s `\ksavchannel` takes for a placement.
fn placement_key(p: Placement) -> &'static str {
    match p {
        Placement::Foot | Placement::Top => "foot",
        Placement::Side | Placement::Outside => "outside",
        Placement::Inside => "inside",
        Placement::Right => "right",
        Placement::Left => "left",
        Placement::SectionEnd => "section",
        Placement::DocumentEnd => "end",
        Placement::File => "file",
        Placement::Body => "body",
    }
}

/// The edge a side note stands on, in `ksav.sty`'s `\ksavside` terms.
fn side_edge(p: Placement) -> Option<&'static str> {
    match p {
        Placement::Side | Placement::Outside => Some("outside"),
        Placement::Inside => Some("inside"),
        Placement::Right => Some("right"),
        Placement::Left => Some("left"),
        _ => None,
    }
}

struct Writer<'a> {
    out: String,
    channels: &'a Channels,
    /// How many notes deep the writer is.
    depth: usize,
    /// The texts of notes written inside the outermost note, in order, to be
    /// written after it.
    hoisted: Vec<String>,
    /// Whether the body is reledmac's numbered text.
    numbered: bool,
    /// Whether a `\pstart` is open, or the writer is inside a heading.
    in_text: bool,
    /// Inside a heading's argument, where a literal blank line (`\par`) would
    /// end `\@sect` before the heading is finished.
    in_heading: bool,
    /// Notes whose mark printed in a heading: their bodies go right after the
    /// heading, where a list or a paragraph cannot end `\@sect` early.
    heading_notes: Vec<String>,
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

    /// Remember where in the document the text about to be written came from.
    fn anchor(&mut self, at: usize) {
        if self.marks.last().is_none_or(|&(_, prev)| prev != at) {
            self.marks.push((self.out.len(), at));
        }
    }

    fn flush_heading_notes(&mut self) {
        for note in std::mem::take(&mut self.heading_notes) {
            self.push(&note);
        }
    }

    fn gap(&mut self, gap: Gap) {
        match gap {
            Gap::None => {}
            Gap::Space => self.push("\n"),
            // A blank line inside a heading's note is `\par` when the note
            // prints, but must not be a literal `\par` token while LaTeX is
            // still scanning the heading argument (`\@sect` is not `\long`).
            Gap::Break if self.in_heading => self.push("\n\\ksavpar "),
            Gap::Break => self.push("\n\n"),
        }
    }

    /// What no `#הצג_אזור` printed: the regions at the end of the last
    /// section, then at the end of the document, then each on a sheet of its
    /// own, which is the order Typst's `#מסמך` prints them in.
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
        let why = match support(Engine::Latex, feature) {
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

    /// A command, as `ksav.sty` defines it: `\ksavcall{name}[key={v},…]{…}…`.
    /// What its body cannot take is refused, and says why.
    fn call(&mut self, c: &Call) {
        if !self.channels.own.latex.contains_key(c.command.name()) && self.headings.settle(c) {
            for name in self.headings.unknown(c) {
                let _ = write!(
                    self.out,
                    "\\ksavrefused{{{}}}{{{}}}",
                    text(&name),
                    text("אין הגדרה כזאת בהגדרות הכותרות · no such heading setting")
                );
            }
            for (i, keys) in self.headings.changed(text) {
                let _ = write!(self.out, "\\ksavheading{{{}}}{{{keys}}}", i + 1);
            }
            return;
        }
        let empty = Args::default();
        let args = c.args.as_ref().unwrap_or(&empty);
        // Every refusal the capability table reports for this call, in its
        // order: the command, its signature, then each argument's shape.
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
        .filter(|f| matches!(support(Engine::Latex, *f), Support::Refused(_)))
        .collect();
        let name = c.command.name();
        let found = match &c.command {
            Command::Vocab(_) => self
                .channels
                .own
                .latex
                .get(name)
                .copied()
                .or_else(|| body(name)),
            Command::Own(_) => self.channels.own.latex.get(name).copied(),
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

    /// One argument's value, as the body takes it.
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
            // A list is a group sequence inside the argument's own braces:
            // `{{a}{b}{c}}`, which a body reads as its own groups.
            Value::List(items) => {
                for item in items {
                    self.push("{");
                    self.argument(item);
                    self.push("}");
                }
            }
            // A dictionary is a nested `key={value}` list, which l3keys reads.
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

    fn block(&mut self, block: &Block) {
        if self.numbered && !self.in_text {
            self.numbered_block(block);
            return;
        }
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines),
            BlockKind::Heading(h) => {
                self.heading(h, &HEADS);
            }
            BlockKind::List(list) => {
                let env = match list.kind {
                    ListKind::Bullet => "itemize",
                    ListKind::Numbered => "enumerate",
                    ListKind::HebrewNumbered => "ksavhebrewenumerate",
                };
                let _ = writeln!(self.out, "\\begin{{{env}}}");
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
                let _ = write!(self.out, "\\end{{{env}}}");
            }
            BlockKind::Table(table) => self.table(table),
            // The preamble declared it.
            BlockKind::Channel(d) => {
                let letter = self.channels.series(Some(&d.name));
                let _ = writeln!(self.out, "% ערוץ {} = series {letter}", one_line(&d.name));
            }
            // A declaration: what it says is read in `Channels::of`.
            BlockKind::Region(_) => {}
            BlockKind::ShowRegion(show) => {
                let asked = title(&show.options);
                self.show(&show.name, asked);
            }
            // A definition prints nothing: its calls print through the
            // body the document gives LaTeX, if any.
            BlockKind::Define(_) => {}
            BlockKind::Raw(_) => self.refused(Feature::TypstSource),
        }
    }

    /// A heading, its number and its line under the text within its title. A
    /// look its head does not have is given beside it.
    fn heading(&mut self, h: &Heading, heads: &[&str]) {
        let look = self.headings.next(h.level, &h.options);
        let (head, own) = self.headings.head(h.level, &look, text);
        if let Some(keys) = &own {
            let _ = write!(self.out, "\\ksavheadingwith{{{keys}}}{{");
        }
        let _ = write!(self.out, "\\{}{{", heads[head]);
        self.in_heading = true;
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
        self.in_heading = false;
        self.push(if own.is_some() { "}}" } else { "}" });
        self.flush_heading_notes();
    }

    /// Characters, a heading's lower case as small capitals when it asks.
    fn letters(&mut self, s: &str) {
        if self.small_caps && self.depth == 0 {
            self.push(&heading::small_caps(s, text));
        } else {
            self.push(&text(s));
        }
    }

    /// A table as LaTeX's `tabular`, one column per model column. A header
    /// cell is bold; a span is `\multicolumn`. The cell's own flow is written
    /// into the cell and trimmed so its paragraph gaps do not become blank
    /// lines inside the tabular.
    fn table(&mut self, table: &Table) {
        let columns = vec!["l"; table.columns].join("");
        let _ = writeln!(self.out, "\\par\\begin{{longtable}}{{{columns}}}");
        for row in &table.rows {
            for (i, cell) in row.iter().enumerate() {
                if i > 0 {
                    self.push(" & ");
                }
                if cell.span > 1 {
                    let _ = write!(self.out, "\\multicolumn{{{}}}{{l}}{{", cell.span);
                }
                if cell.header {
                    self.push("\\textbf{");
                }
                self.cell_body(&cell.body);
                if cell.header {
                    self.push("}");
                }
                if cell.span > 1 {
                    self.push("}");
                }
            }
            self.push(" \\\\\n");
        }
        self.push("\\end{longtable}\\par\n");
    }

    fn cell_body(&mut self, flow: &Flow) {
        let outer = std::mem::take(&mut self.out);
        self.flow(flow);
        let body = std::mem::replace(&mut self.out, outer);
        self.push(body.trim());
    }

    /// A top-level block of numbered text: a heading as reledmac's, a
    /// declaration as it is, and anything else in a `\pstart … \pend`.
    fn numbered_block(&mut self, block: &Block) {
        self.in_text = true;
        match &block.kind {
            BlockKind::Channel(_) | BlockKind::Region(_) => self.block(block),
            BlockKind::Heading(h) if h.level <= 3 => {
                self.heading(h, &["eledsection", "eledsubsection", "eledsubsubsection"]);
            }
            // Heading settings print nothing, and an empty numbered paragraph
            // would.
            BlockKind::Paragraph(inlines) if silent(inlines) => self.block(block),
            _ => {
                self.push("\\pstart ");
                self.block(block);
                self.push("\\pend");
            }
        }
        self.in_text = false;
    }

    /// A note in a critical series: no mark, its text in reledmac's critical
    /// footnote, headed as the channel asks.
    fn lemma(&self, series: char, head: Head, note: &Note, body: &str) -> String {
        let quote = note
            .options
            .iter()
            .find_map(|o| match (&*o.name, &o.value) {
                ("ציטוט", Value::Str(s)) => Some(text(s)),
                _ => None,
            });
        let mut options = vec![];
        if !head.line {
            options.push("nonum");
        }
        let lemma = match quote {
            Some(q) if head.quote => q,
            _ => {
                options.push("nosep");
                String::new()
            }
        };
        let options = if options.is_empty() {
            String::new()
        } else {
            format!("[{}]", options.join(","))
        };
        format!(
            "\\edtext{{}}{{\\lemma{{{lemma}}}\\{series}footnote{options}{{{}}}}}",
            body.trim_matches('\n')
        )
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            match inline {
                Inline::Text(t) => self.letters(t),
                Inline::Space => self.push(" "),
                Inline::Quote { double } => {
                    // Typst's rule, near enough: a quote opens after nothing,
                    // a space or an opening bracket, and closes otherwise.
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
                    let command = match m.mark {
                        Mark::Bold => "textbf",
                        Mark::Italic => "textsl",
                        Mark::Underline => "underLine",
                        Mark::Strike => "strikeThrough",
                        Mark::Highlight => "highLight",
                        Mark::Superscript => "textsuperscript",
                        Mark::Subscript => "textsubscript",
                        Mark::SmallCaps => "textsc",
                        Mark::Strong => "textbf",
                        Mark::Emphasis => "emph",
                    };
                    let colour = match m.mark {
                        Mark::Highlight => paint::painted(&m.options),
                        _ => None,
                    };
                    if let Some(c) = colour {
                        let _ = write!(
                            self.out,
                            "{{\\definecolor{{ksav@mark}}{{HTML}}{{{}}}\\{command}[{{ksav@mark}}]{{",
                            c.hex
                        );
                    } else {
                        let _ = write!(self.out, "\\{command}{{");
                    }
                    self.inlines(&m.body);
                    self.push(if colour.is_some() { "}}" } else { "}" });
                }
                Inline::Note(n) => {
                    let series = self.channels.series(n.channel.as_deref());
                    if let Some(region) = self.channels.region_of(n) {
                        // Kept, not inserted, so never hoisted; and a note
                        // inside it is a note in kept text, not in an insert.
                        let bin = self.channels.bin(&region, series);
                        let _ = write!(self.out, "\\ksavendnote{{{series}}}{{{bin}}}{{");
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
                        self.push(body.trim_matches('\n'));
                        self.push("}");
                    } else if self.depth == 0
                        && self
                            .channels
                            .channel_placement(n.channel.as_deref())
                            .and_then(side_edge)
                            .is_some()
                    {
                        let edge = self
                            .channels
                            .channel_placement(n.channel.as_deref())
                            .and_then(side_edge)
                            .unwrap_or("outside");
                        let _ = write!(self.out, "\\ksavside{{{series}}}{{{edge}}}{{");
                        self.depth += 1;
                        let outer = std::mem::take(&mut self.out);
                        self.flow(&n.body);
                        let body = std::mem::replace(&mut self.out, outer);
                        self.depth -= 1;
                        self.push(body.trim_matches('\n'));
                        self.push("}");
                    } else if let Some(head) = self.channels.head(n.channel.as_deref()) {
                        // Critical: no mark, so nothing to split. Inside
                        // another note it follows the outermost one, as a
                        // hoisted text does.
                        self.depth += 1;
                        let outer = std::mem::take(&mut self.out);
                        let slot = self.hoisted.len();
                        self.hoisted.push(String::new());
                        self.flow(&n.body);
                        let body = std::mem::replace(&mut self.out, outer);
                        self.depth -= 1;
                        let text = self.lemma(series, head, n, &body);
                        if self.depth == 0 {
                            self.hoisted.remove(slot);
                            self.push(&text);
                            for text in std::mem::take(&mut self.hoisted) {
                                self.push(&text);
                            }
                        } else {
                            self.hoisted[slot] = text;
                        }
                    } else if self.depth == 0 && self.in_heading {
                        let _ = write!(self.out, "\\textsuperscript{{\\footnote{series}mark{{}}}}");
                        self.depth += 1;
                        let outer = std::mem::take(&mut self.out);
                        // Keep `in_heading` on: `\footnoteAtext` is not
                        // `\long`, so every paragraph break in the note body
                        // has to be `\ksavpar`, not a blank line, as well.
                        self.flow(&n.body);
                        let body = std::mem::replace(&mut self.out, outer);
                        self.depth -= 1;
                        let mut note =
                            format!("\\footnote{series}text{{{}}}", body.trim_matches('\n'));
                        for extra in std::mem::take(&mut self.hoisted) {
                            note.push_str(&extra);
                        }
                        self.heading_notes.push(note);
                    } else if self.depth == 0 {
                        let _ = write!(self.out, "\\footnote{series}{{");
                        self.depth += 1;
                        let outer = std::mem::take(&mut self.out);
                        self.flow(&n.body);
                        let body = std::mem::replace(&mut self.out, outer);
                        self.depth -= 1;
                        self.push(body.trim_matches('\n'));
                        self.push("}");
                        for text in std::mem::take(&mut self.hoisted) {
                            self.push(&text);
                        }
                    } else {
                        let _ = write!(self.out, "\\footnote{series}mark{{}}");
                        // Reserve the slot first, so a note inside this one
                        // follows it.
                        let slot = self.hoisted.len();
                        self.hoisted.push(String::new());
                        self.depth += 1;
                        let outer = std::mem::take(&mut self.out);
                        self.flow(&n.body);
                        let body = std::mem::replace(&mut self.out, outer);
                        self.depth -= 1;
                        self.hoisted[slot] =
                            format!("\\footnote{series}text{{{}}}", body.trim_matches('\n'));
                    }
                }
                Inline::Anchor(a) => {
                    let _ = write!(self.out, "\\ksavanchor{{{}}}", label(&a.name));
                }
                Inline::Reference(r) => {
                    let _ = write!(self.out, "\\ksavref{{{}}}", label(&r.name));
                }
                Inline::Image(image) => {
                    self.push("\\ksavimage");
                    // A caption is set in a box, where a note's insert is
                    // lost: its notes are a heading's, their marks in the
                    // caption and their texts after the picture.
                    let heading = std::mem::replace(&mut self.in_heading, true);
                    if !image.options.is_empty() {
                        self.named(&image.options);
                    }
                    self.in_heading = heading;
                    let _ = write!(self.out, "{{{}}}", image_file(&image.asset));
                    if !heading {
                        self.flush_heading_notes();
                    }
                }
                // A block that declares bodies is in the preamble.
                Inline::Foreign(f) if f.engine == Engine::Latex && declares(&f.source) => {}
                Inline::Foreign(f) if f.engine == Engine::Latex => self.push(&f.source),
                Inline::Foreign(f) => self.refused(Feature::Foreign(f.engine)),
                Inline::Call(c) => self.call(c),
                Inline::Raw(_) => self.refused(Feature::TypstSource),
            }
        }
    }
}

/// Whether a paragraph is only settings that print nothing.
fn silent(inlines: &[Inline]) -> bool {
    inlines.iter().all(|i| match i {
        Inline::Space | Inline::Comment(_) => true,
        Inline::Call(c) => heading::is_silent(c),
        _ => false,
    })
}

/// Characters as they print, written so LaTeX prints them: its specials
/// escaped, and the TeX ligatures (`--`, `` ` ``, `'`, `!``, `?``) broken.
#[must_use]
pub fn text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev = None;
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\textbackslash{}"),
            '{' | '}' | '#' | '$' | '%' | '&' | '_' => {
                out.push('\\');
                out.push(c);
            }
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            '\'' | '\u{201b}' => out.push_str("\\textquotesingle{}"),
            '`' => out.push_str("\\textasciigrave{}"),
            '"' => out.push_str("\\textquotedbl{}"),
            '<' | '>' if prev == Some(c) => {
                out.push_str("{}");
                out.push(c);
            }
            '-' if prev == Some('-') => out.push_str("{}-"),
            '\u{a0}' => out.push('~'),
            // Symbols the text face lacks: set them from the math fonts rather
            // than leave a tofu box (photography2 had ∞ and ≈ as .notdef).
            '∞' => out.push_str("\\ensuremath{\\infty}"),
            '≈' => out.push_str("\\ensuremath{\\approx}"),
            // Babel already sets the direction; the font has no glyph for the
            // invisible marks Org editors leave at the start of a note (#355).
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            _ => out.push(c),
        }
        prev = Some(c);
    }
    out
}

/// The features this document uses that LaTeX refuses. The writer's
/// `refused=omit` leaves them out; otherwise the build stops on the first.
#[must_use]
pub fn refusals(doc: &Document) -> Vec<capability::Gap> {
    capability::Report::of(&doc.body, Engine::Latex)
        .refused()
        .cloned()
        .collect()
}

/// The file [`font_map`] is written to, which `ksav.sty` reads.
pub const FONT_MAP: &str = "ksav-fonts.tex";

/// Every font a build hands LuaLaTeX — the bundled ones and the document's
/// own — under a name TeX can take as a file name: the document's own name
/// when it is plain ASCII, otherwise one made from its bytes.
#[must_use]
pub fn font_files(assets: &Assets) -> Vec<(String, &[u8])> {
    let plain = |name: &str| {
        !name.is_empty()
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    };
    let mut files: Vec<(String, &[u8])> = crate::BUNDLED_FONTS
        .iter()
        .map(|(name, bytes)| ((*name).to_owned(), *bytes))
        .collect();
    for font in &assets.fonts {
        let name = Path::new(&font.name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        let name = if plain(name) {
            name.to_owned()
        } else {
            // FNV-1a, not the std hasher: the name must be the same in
            // every build of Ksav, so one document exports to the same bytes.
            let hash = font.bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
                (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
            });
            let ext = Path::new(name)
                .extension()
                .and_then(|e| e.to_str())
                .filter(|e| plain(e))
                .unwrap_or("otf");
            format!("font-{hash:016x}.{ext}")
        };
        files.push((name, font.bytes.as_slice()));
    }
    files
}

/// Which file is each family's upright, bold, italic and bold italic face,
/// as `\ksavfontfile{family}{file}{fontspec options}` lines.
///
/// `ksav.sty` loads a family it finds here by file. Asked by family name,
/// luaotfload would have to index the job directory — and an index with local
/// entries is one it rebuilds on every run, which cost every pass most of a
/// minute.
#[must_use]
pub fn font_map(files: &[(String, &[u8])]) -> String {
    use typst::text::{FontInfo, FontStyle};
    // family → [upright, bold, italic, bold italic], each (distance from the
    // weight it stands for, file).
    let mut families: std::collections::BTreeMap<String, [Option<(u16, &str)>; 4]> =
        Default::default();
    for (name, bytes) in files {
        // A collection's first face only: fontspec takes a file, not an index.
        let Some(info) = FontInfo::iter(bytes).next() else {
            continue;
        };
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
    for (family, faces) in &families {
        // TeX would read these as commands; no font family needs them.
        if !family_name_ok(family) {
            continue;
        }
        let Some((_, upright)) = faces[0] else {
            continue;
        };
        let mut options = String::from("Path=./");
        for (key, face) in ["BoldFont", "ItalicFont", "BoldItalicFont"]
            .iter()
            .zip(&faces[1..])
        {
            if let Some((_, file)) = face {
                let _ = write!(options, ",{key}={file}");
            }
        }
        // A family that ships no italic face still has to lean when a heading
        // or a look asks for one (#468): the bundled Hebrew faces have only
        // upright and bold, and Typst shears them where TeX substituted the
        // upright face in silence.
        let bold = faces[1].map(|(_, file)| file).unwrap_or(upright);
        if faces[2].is_none() {
            let _ = write!(
                options,
                ",ItalicFont={upright},ItalicFeatures={{FakeSlant=0.2}}"
            );
        }
        if faces[3].is_none() {
            let _ = write!(
                options,
                ",BoldItalicFont={bold},BoldItalicFeatures={{FakeSlant=0.2}}"
            );
        }
        let _ = writeln!(out, "\\ksavfontfile{{{family}}}{{{upright}}}{{{options}}}");
    }
    out
}

/// Every file a LaTeX build reads, under the name it reads it by: what
/// `tex::build` writes into its job directory, and what a source export ships, so
/// the exported source builds as the application's build does.
///
/// `document.tex`, `ksav.sty`, the font map, the fonts and the document's
/// images. Names are the document's to choose, so only a name's last
/// component is used: nothing is written outside the directory it goes to.
#[must_use]
pub fn source_files<'a>(doc: &Document, assets: &'a Assets) -> Vec<(String, Cow<'a, [u8]>)> {
    let fonts = font_files(assets);
    let mut files: Vec<(String, Cow<'a, [u8]>)> = vec![
        (
            "document.tex".to_owned(),
            Cow::Owned(emit(doc).into_bytes()),
        ),
        ("ksav.sty".to_owned(), Cow::Borrowed(KSAV_STY.as_bytes())),
        (
            FONT_MAP.to_owned(),
            Cow::Owned(font_map(&fonts).into_bytes()),
        ),
        (
            "ksav-sandbox.lua".to_owned(),
            Cow::Borrowed(KSAV_SANDBOX_LUA.as_bytes()),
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
        let bytes = if is_svg(&file.name) {
            svg_to_pdf(&file.bytes, &faces).map_or(Cow::Borrowed(file.bytes.as_slice()), Cow::Owned)
        } else {
            Cow::Borrowed(file.bytes.as_slice())
        };
        files.push((name, bytes));
    }
    files
}

fn is_svg(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
}

/// Names the build writes itself, which an image must never take (#294).
const GENERATED_FILES: &[&str] = &[
    "document.tex",
    "document.pdf",
    "document.log",
    "document.aux",
    "document.out",
    "built.pdf",
    "ksav.sty",
    "ksav-fonts.tex",
    "ksav-env.tex",
];

/// The name a document's image is handed to LaTeX under.
///
/// A plain, unique basename stays as it is, and an SVG (which graphicx cannot
/// include) is handed over as the PDF `source_files` makes of it. Anything
/// else — a path, an unsafe character, or a name the build itself writes — is
/// `img-<fnv>.<ext>` (#294), the rule `font_files` already follows, so a
/// filename can neither inject TeX nor replace `document.tex` and two images
/// in different folders cannot collide.
#[must_use]
pub fn image_file(asset: &str) -> String {
    let asset = asset.trim();
    let Some(name) = Path::new(asset).file_name().and_then(|n| n.to_str()) else {
        return String::new();
    };
    let plain = |name: &str| {
        !name.is_empty()
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    };
    let simple = !asset.contains(['/', '\\']) && plain(name) && !GENERATED_FILES.contains(&name);
    let ext = if is_svg(name) {
        "pdf".to_owned()
    } else {
        Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| plain(e))
            .unwrap_or("bin")
            .to_owned()
    };
    if simple {
        Path::new(name)
            .with_extension(ext)
            .to_string_lossy()
            .into_owned()
    } else {
        // FNV-1a over the whole asset name: stable across builds and enough
        // to keep `x/a.png` and `y/a.png` apart.
        let hash = asset
            .as_bytes()
            .iter()
            .fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
                (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
            });
        format!("img-{hash:016x}.{ext}")
    }
}

/// An SVG drawn as a one-page PDF of the SVG's own size. Its text is set in
/// `fonts` (the bundled and the document's), never the machine's, so one document
/// exports to the same bytes anywhere. `None` when it does not parse.
#[must_use]
pub fn svg_to_pdf(svg: &[u8], fonts: &[&[u8]]) -> Option<Vec<u8>> {
    use krilla::geom::Size;
    use krilla::page::PageSettings;
    use krilla_svg::{SurfaceExt, SvgSettings};

    let mut options = usvg::Options::default();
    let fontdb = std::sync::Arc::make_mut(&mut options.fontdb);
    for bytes in fonts {
        fontdb.load_font_data(bytes.to_vec());
    }
    let tree = usvg::Tree::from_data(svg, &options).ok()?;
    let size = Size::from_wh(tree.size().width(), tree.size().height())?;
    let mut document = krilla::Document::new();
    let mut page = document.start_page_with(PageSettings::new(size));
    let mut surface = page.surface();
    surface.draw_svg(&tree, size, SvgSettings::default())?;
    surface.finish();
    page.finish();
    document.finish().ok()
}

/// What `ksav.sty`, or a document's own LaTeX, gives a command: its body's
/// shape, read off its `\ksavdefine{name}{spec}` line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Body {
    /// One mandatory argument (`m`, `+m`, `l` or `k`) per positional argument.
    pub positional: usize,
    /// An optional argument (`O{}`) first, which holds the named ones.
    pub named: bool,
    /// Bit `i` is set when positional argument `i` is written as a list
    /// (`l`, or an l3 seq of brace groups) rather than a plain value.
    pub lists: u32,
    /// Bit `i` is set when positional argument `i` is a key-value map (`k`).
    pub maps: u32,
}

impl Body {
    /// Whether this body takes the positional arguments as the call wrote
    /// them: a list argument where the spec says `l`, a map where it says
    /// `k`, and a plain value where it says `m`.
    #[must_use]
    pub fn takes(&self, lists: u32, maps: u32) -> bool {
        self.lists == lists && self.maps == maps
    }
}

/// The body a spec describes: `O{}` names an optional argument, `m` a plain
/// positional one, `l` a list argument and `k` a key-value map argument.
#[must_use]
pub fn parse_spec(spec: &str) -> Body {
    let (mut depth, mut positional, mut named, mut lists, mut maps) =
        (0usize, 0usize, false, 0u32, 0u32);
    for c in spec.chars() {
        match c {
            '{' => depth += 1,
            '}' if depth == 0 => break,
            '}' => depth -= 1,
            'm' if depth == 0 => positional += 1,
            'l' | 'L' if depth == 0 => {
                if positional < 32 {
                    lists |= 1 << positional;
                }
                positional += 1;
            }
            'k' | 'K' if depth == 0 => {
                if positional < 32 {
                    maps |= 1 << positional;
                }
                positional += 1;
            }
            'O' if depth == 0 => named = true,
            _ => {}
        }
    }
    Body {
        positional,
        named,
        lists,
        maps,
    }
}

/// Every command `ksav.sty` has a body for, by its Hebrew name. A line that
/// starts `\ksavdefine{` is the whole of declaring one, so the capability
/// table and the writer read the package itself and cannot drift from it.
#[must_use]
pub fn bodies() -> &'static std::collections::BTreeMap<&'static str, Body> {
    static BODIES: std::sync::OnceLock<std::collections::BTreeMap<&'static str, Body>> =
        std::sync::OnceLock::new();
    BODIES.get_or_init(|| declared(KSAV_STY).collect())
}

/// Every body a LaTeX source declares: each line that starts (after
/// indentation) `\ksavdefine{name}{spec}`, in order.
pub fn declared(source: &str) -> impl Iterator<Item = (&str, Body)> {
    source.lines().filter_map(|line| {
        let rest = line.trim_start().strip_prefix("\\ksavdefine{")?;
        let (name, rest) = rest.split_once('}')?;
        let spec = rest.strip_prefix('{')?;
        Some((name, parse_spec(spec)))
    })
}

/// Whether a LaTeX escape block declares a body. Such a block belongs in the
/// preamble, and the writer puts it there.
#[must_use]
pub fn declares(source: &str) -> bool {
    declared(source).next().is_some()
}

/// The body `ksav.sty` has for a command, if any.
#[must_use]
pub fn body(command: &str) -> Option<Body> {
    bodies().get(command).copied()
}

/// A length as TeX writes it. Typst's `pt` is the PostScript point, TeX's
/// `bp`; a share of the line is a share of `\linewidth`. A fraction or an
/// angle has no length to be.
#[must_use]
pub fn length(m: Measure) -> Option<String> {
    let v = m.value;
    Some(match m.unit {
        Unit::Pt => format!("{v}bp"),
        Unit::Mm => format!("{v}mm"),
        Unit::Cm => format!("{v}cm"),
        Unit::In => format!("{v}in"),
        Unit::Em => format!("{v}em"),
        Unit::Percent => format!("{}\\linewidth", v / 100.0),
        Unit::Fraction | Unit::Deg | Unit::Rad => return None,
    })
}

/// The `\ksavlook` lines, as `ksav.sty`'s keys take them.
#[must_use]
pub fn looks() -> &'static str {
    static LOOKS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    LOOKS.get_or_init(|| paint::looks(&FORMS))
}

/// The values LaTeX writes in a form of its own. A colour is a model and a
/// value, as `\definecolor` takes them.
const FORMS: Forms = Forms {
    length,
    text,
    colour: |c| format!("{{HTML}}{{{}}}", c.hex),
};
