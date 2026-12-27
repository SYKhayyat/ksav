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
//! # Every string written is a `Tex`
//!
//! As in LaTeX (see [`super::tex`]): the buffer takes escaped text and the
//! writer's own `'static` strings and nothing else (#329).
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
//! `\note[series][ref]`, in the inner note's own note class, and its text
//! follows the outermost note as `\setnotetext[series][ref]{…}`, in the
//! order the marks were written.
//!
//! # Regions keep their notes
//!
//! As in LaTeX (see [`super::latex`]): a note kept for a region is
//! `\ksavendnote{series}{bin}{…}` and prints where the region is shown, or
//! after the body by its placement.

use std::borrow::Cow;

use super::capability::{self, support, Feature, Support};
use super::channels::{family_name_ok, title, Channels, Head};
use super::heading::{self, Headings};
use super::latex::{font_files, image_file, svg_to_pdf, Body};
use super::paint::{self, Forms};
use super::tex::{tex, Out, Tex};
use super::{
    parallel, Args, Block, BlockKind, Call, Colour, Command, Document, Engine, Flow, Gap, Heading,
    Index, Inline, ListEntry, ListKind, Mark, Measure, Note, Opt, Parallel, Placement, Table,
    Unprintable, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// The environment every emitted document loads, written beside it.
pub const KSAV_ENV: &str = include_str!("ksav-env.tex");

/// The file [`font_map`] is written to, which the document reads.
pub const FONT_MAP: &str = "ksav-fonts.tex";

/// ConTeXt's head for the six named heading levels. A deeper one is written
/// with `\ksavdeepheading{level}`, which leaves its level intact (#484). None
/// is numbered (#354): `DocConfig::numbering` is page numbers.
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
    let paired = parallel::apply_declaration(&doc.body, false);
    let flow = paired.as_ref().unwrap_or(&doc.body);
    let channels = Channels::of(flow);
    let mut out = setup(&doc.setup, &channels);
    out.lit("\\starttext\n");
    let columns = doc.setup.columns.max(1);
    if columns > 1 {
        out.put(&tex!["\\startcolumns[n=", columns, "]\n"]);
    }
    let prefix = out.len();
    let step = doc.setup.line_numbers;
    let (body, marks) = body_text_mapped(flow, &channels, &doc.setup, step);
    let lead = body.len() - body.as_str().trim_start_matches('\n').len();
    out.append(body.trimmed());
    out.lit("\n");
    if columns > 1 {
        out.lit("\\stopcolumns\n");
    }
    out.lit("\\stoptext\n");
    let mut anchors = vec![(0, 0)];
    anchors.extend(
        marks
            .into_iter()
            .filter_map(|(pos, at)| pos.checked_sub(lead).map(|pos| (pos + prefix, at))),
    );
    let out = out.into_string();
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
    body_text_mapped(body, channels, setup, step)
        .0
        .into_string()
}

/// The body, its lines numbered when the setup asks, then what is
/// kept for the end, and the marks tying its lines to the document.
fn body_text_mapped(
    body: &Flow,
    channels: &Channels,
    setup: &DocConfig,
    step: u32,
) -> (Out, Vec<(usize, usize)>) {
    let mut headings = Headings::new(setup);
    // The setup wrote these.
    headings.changed(text);
    let mut w = Writer {
        out: Out::default(),
        channels,
        depth: 0,
        parallel_depth: 0,
        hoisted: Vec::new(),
        refs: 0,
        note_series: Vec::new(),
        headings,
        small_caps: false,
        marks: Vec::new(),
        index_marks: super::package::collect_index_marks(body),
    };
    if step > 0 {
        w.put(&tex!["\\startlinenumbering[step=", step, "]\n"]);
    }
    w.flow(body);
    if step > 0 {
        w.lit("\n\\stoplinenumbering\n");
    }
    w.kept_at_end();
    (w.out, w.marks)
}

/// The setup lines: the environment, the page, the type, and a note series
/// for each channel.
fn setup(setup: &DocConfig, channels: &Channels) -> Out {
    let mut p = Out::default();
    p.lit("% Written by Ksav for ConTeXt (LuaMetaTeX).\n");
    p.lit("\\environment ksav-env\n");
    if setup.unprintable == Unprintable::Omit {
        p.lit("\\ksavomitrefused\n");
    }
    p.put(&tex!["\\input ", FONT_MAP, "\n"]);
    // The document's own ConTeXt bodies, before any call to them, as the
    // LaTeX writer moves its escape-block bodies into the preamble.
    for source in &channels.own.context_sources {
        p.own_tex(source.trim_matches('\n'));
        p.lit("\n");
    }

    // Page.
    match (setup.page_width_cm, setup.page_height_cm) {
        (Some(w), Some(h)) => {
            p.put(&tex![
                "\\definepapersize[ksav][width=",
                w,
                "cm,height=",
                h,
                "cm]\n"
            ]);
            p.lit("\\setuppapersize[ksav][ksav]\n");
        }
        _ => {
            let paper = paper(&setup.paper);
            p.put(&tex!["\\setuppapersize[", &paper, "][", &paper, "]\n"]);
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
        tex![Tex::fixed(space, 4), "cm"]
    } else {
        tex!["1sp"]
    };
    p.put(&tex![
        "\\setuplayout[backspace=",
        inner,
        "cm,cutspace=",
        setup.margin_outer_cm.unwrap_or(m),
        "cm,topspace=",
        setup.margin_top_cm.unwrap_or(m),
        "cm,bottomspace=",
        &space,
        ",width=middle,height=middle,header=0pt,headerdistance=0pt,footer=",
        Tex::fixed(footer, 4),
        "cm,footerdistance=",
        Tex::fixed(distance, 4),
        "cm]\n",
    ]);
    let sides = if setup.two_sided {
        "alternative=doublesided,"
    } else {
        ""
    };
    p.put(&tex![
        "\\setuppagenumbering[",
        sides,
        "location={footer,middle}]\n"
    ]);

    // Language and direction.
    if setup.lang == "en" {
        p.lit("\\mainlanguage[en]\n");
    } else {
        p.lit("\\mainlanguage[he]\n\\setupdirections[bidi=global,method=three]\n");
    }
    let align = match (setup.lang == "en", setup.justify) {
        (true, true) => "",
        (true, false) => "raggedright",
        (false, true) => "r2l",
        (false, false) => "r2l,raggedleft",
    };
    if !align.is_empty() {
        p.put(&tex!["\\setupalign[", align, "]\n"]);
    }

    // Type, and the measure and headings of ksav-env.tex, in ems of the body.
    let size = setup.size_pt;
    p.put(&tex!["\\ksavfont{", text(&setup.font), "}{", size, "pt}\n"]);
    p.put(&tex![
        "\\ksavmeasure{",
        setup.line_spacing_em,
        "}{",
        setup.para_spacing_em,
        "}{",
        setup.first_line_indent_em,
        "}\n"
    ]);
    for (i, keys) in Headings::new(setup).changed(text) {
        p.put(&tex!["\\ksavheading{", HEADS[i], "}{", &keys, "}\n"]);
    }
    p.put(looks());
    if setup.hebrew_numbering {
        p.lit("\\settrue\\ksavhebrewnumbers\n\\setupuserpagenumber[numberconversion=ksavhebrew]\n");
    }
    if !setup.title.is_empty() || !setup.author.is_empty() {
        p.put(&tex![
            "\\setupinteraction[state=start,title={",
            text(&setup.title),
            "},author={",
            text(&setup.author),
            "}]\n",
        ]);
    }

    // A note series per channel; set right to left before they are defined,
    // as each series takes its rule when it is made.
    if setup.lang != "en" {
        p.lit("\\ksavrighttoleftnotes\n");
    }
    for letter in channels.letters() {
        p.put(&tex!["\\definenote[ksavnote", letter, "]\n"]);
        // A long note continues across the break instead of pinning a page's
        // body to a few lines (#356). Its own named line spacing keeps the
        // note's lines independent of the body's fixed `line=21pt`, which with
        // a long list in a note made ConTeXt's splitter loop pages forever
        // (#463).
        p.put(&tex![
            "\\setupnote[ksavnote",
            letter,
            "][split=tolerant,interlinespace=ksavnote]\n"
        ]);
        if setup.hebrew_numbering {
            p.put(&tex![
                "\\setupnotation[ksavnote",
                letter,
                "][numberconversion=ksavhebrew]\n"
            ]);
        }
    }
    for (decl, letter) in &channels.declared {
        p.put(&tex![
            "% ערוץ ",
            Tex::comment(&decl.name),
            " = series ",
            *letter,
            "\n"
        ]);
        let settings = series_settings(&decl.options);
        if !settings.is_empty() {
            p.put(&tex![
                "\\setupnote[ksavnote",
                *letter,
                "][",
                &settings,
                "]\n"
            ]);
        }
    }
    p
}

/// A paper name as ConTeXt names it: `A4`, `B5`, `letter`.
///
/// A name ConTeXt does not know is written as the document gave it, uppercased,
/// and escaped for ConTeXt: `Tex::latex`'s `\}` is LaTeX's brace and ConTeXt
/// reads none of its `\textbackslash{}` family (#329).
fn paper(name: &str) -> Tex {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "us-letter" | "letter" => tex!["letter"],
        "us-legal" | "legal" => tex!["legal"],
        _ => text(&lower.to_ascii_uppercase()),
    }
}

/// The quotation a note is on (`ציטוט:`), when it gave one.
fn note_quote(note: &Note) -> Option<&str> {
    note.options
        .iter()
        .find_map(|o| match (&*o.name, &o.value) {
            ("ציטוט", Value::Str(s)) => Some(s.as_str()),
            _ => None,
        })
}

/// A series' own settings: its `טורים` as columns, and run in as a
/// paragraph when its `גלישה` lists `רצף`.
fn series_settings(options: &[Opt]) -> Tex {
    let (columns, runs_in) = super::channels::arranged(options);
    let mut settings = Tex::new();
    if columns > 1 {
        settings.push(&tex!["n=", columns]);
    }
    if runs_in {
        if !settings.is_empty() {
            settings.lit(",");
        }
        settings.lit("paragraph=yes");
    }
    settings
}

struct Writer<'a> {
    index_marks: Vec<super::package::IndexMark>,
    out: Out,
    channels: &'a Channels,
    /// How many notes deep the writer is.
    depth: usize,
    /// How deep inside a parallel pair the writer is; inside a pair a table
    /// cannot be a nested tabulate, so it is a Natural TABLE instead.
    parallel_depth: usize,
    /// The texts of notes written inside the outermost note, in order, to be
    /// written after it.
    hoisted: Vec<Tex>,
    /// How many inner notes have been given a reference.
    refs: usize,
    /// The series of each note whose text is being written, outermost first.
    /// A note inside a note of the *same* class keeps ConTeXt's plain
    /// `\note[ref]`, which stays in the class already being set; naming the
    /// class again inside itself recurses.
    note_series: Vec<char>,
    /// What headings look like from here on.
    headings: Headings,
    /// In the text of a heading set in small capitals.
    small_caps: bool,
    /// `(byte in out, document offset)` at the start of each block.
    marks: Vec<(usize, usize)>,
}

impl Writer<'_> {
    /// TeX this writer itself writes: a macro name, an environment, a keyword.
    fn lit(&mut self, s: &'static str) {
        self.out.lit(s);
    }

    /// Escaped text, into the output.
    fn put(&mut self, t: &Tex) {
        self.out.put(t);
    }

    fn anchor(&mut self, at: usize) {
        if self.marks.last().is_none_or(|&(_, prev)| prev != at) {
            self.marks.push((self.out.len(), at));
        }
    }

    fn gap(&mut self, gap: Gap) {
        match gap {
            Gap::None => {}
            Gap::Space => self.lit("\n"),
            Gap::Break => self.lit("\n\n"),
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
                self.lit("\n");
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
            self.lit("\\ksavsheet");
        }
        let decl = channels.regions.iter().find(|r| r.name == region);
        if let Some(head) = asked.or_else(|| decl.and_then(|d| title(&d.options))) {
            self.lit("\\ksavregiontitle{");
            self.flow(head);
            self.lit("}");
        }
        for (letter, bin) in bins {
            if let Some(head) = channels.channel_title(letter) {
                self.lit("\\ksavchanneltitle{");
                self.flow(head);
                self.lit("}");
            }
            self.put(&tex!["\\ksavendnotes{", &bin, "}"]);
        }
    }

    fn refused(&mut self, feature: Feature) {
        let why = match support(Engine::Context, feature) {
            Support::Refused(why) => why,
            _ => "",
        };
        self.put(&tex![
            "\\ksavrefused{",
            text(&feature.to_string()),
            "}{",
            text(why),
            "}"
        ]);
    }

    /// A command: the body `ksav-env.tex` defines for it, or each refusal the
    /// capability table reports for the call, in its order.
    fn call(&mut self, c: &Call) {
        if let Some(key) = super::package::mark_index_key(c) {
            // ConTeXt's own register syntax: a sub-entry is `entry+sub`, and
            // makeindex's quoting is no syntax to ConTeXt — a quoted `!` was
            // a `"` printed in the entry, and the `!` it guarded was not a
            // separator either.
            self.put(&tex!["\\index{", text(&key.entry)]);
            if !key.sub.is_empty() {
                self.lit("+");
                self.put(&text(&key.sub));
            }
            self.lit("}");
        }
        if !self.channels.own.context.contains_key(c.command.name()) && self.headings.settle(c) {
            for name in self.headings.unknown(c) {
                self.put(&tex![
                    "\\ksavrefused{",
                    text(&name),
                    "}{",
                    text("אין הגדרה כזאת בהגדרות הכותרות · no such heading setting"),
                    "}"
                ]);
            }
            for (i, keys) in self.headings.changed(text) {
                self.put(&tex!["\\ksavheading{", HEADS[i], "}{", &keys, "}"]);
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
        // A command's name is a key of the environment's, looked up as
        // written: a Typst identifier, so it is a name TeX can take (#329).
        self.put(&tex!["\\ksavcall{", Tex::key(name, text), "}"]);
        if body.named {
            self.named(&args.named);
        }
        for v in &args.positional {
            self.lit("{");
            self.argument(v);
            self.lit("}");
        }
    }

    /// Named settings, as the bracketed argument a macro takes them in.
    fn named(&mut self, options: &[Opt]) {
        self.lit("[");
        for (i, opt) in options.iter().enumerate() {
            if i > 0 {
                self.lit(",");
            }
            if let Some(setting) = paint::setting(&opt.name, &opt.value, &FORMS) {
                self.put(&setting);
            } else {
                self.put(&tex![Tex::key(&opt.name, text), "={"]);
                self.argument(&opt.value);
                self.lit("}");
            }
        }
        self.lit("]");
    }

    /// One argument's value, as a body takes it.
    fn argument(&mut self, value: &Value) {
        match value {
            Value::None | Value::Auto => {}
            Value::Bool(b) => self.lit(if *b { "true" } else { "false" }),
            Value::Int(n) => self.put(&tex![*n]),
            Value::Float(f) => self.put(&tex![*f]),
            Value::Measure(m) => {
                if let Some(l) = length(*m) {
                    self.put(&l);
                }
            }
            Value::Str(s) => self.put(&text(s)),
            Value::Content(flow) => self.flow(flow),
            Value::Inline(inline) => self.inlines(std::slice::from_ref(inline)),
            Value::Colour(c) => self.put(&text(&c.hex)),
            Value::Align(a) => self.put(&text(a.name())),
            // A list is a group sequence inside the argument's own braces, as
            // in LaTeX; a map is a nested `key={value}` list.
            Value::List(items) => {
                for item in items {
                    self.lit("{");
                    self.argument(item);
                    self.lit("}");
                }
            }
            Value::Map(pairs) => {
                for (i, (k, v)) in pairs.iter().enumerate() {
                    if i > 0 {
                        self.lit(",");
                    }
                    self.put(&tex![text(k), "={"]);
                    self.argument(v);
                    self.lit("}");
                }
            }
            // Refused before the call is written.
            Value::Stroke(..) => {}
        }
    }

    /// A native ConTeXt index: the title over `\placeindex`, which prints
    /// the entries the `\index` marks registered.
    fn index(&mut self, index: &Index) {
        let list = super::package::index_list(&index.kind, &index.options, &self.index_marks);
        if list.is_empty() {
            return;
        }
        if let Some(title) = &list.title {
            let section = if list.heading_level <= 1 {
                "section"
            } else {
                "subsection"
            };
            self.put(&tex!["\\", section, "*{", text(title), "}"]);
            self.lit("\n");
        }
        self.lit("\\placeindex\n");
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
    ///
    /// Inside a parallel pair's tabulate cell ConTeXt's heading setup fails
    /// (`Missing \endcsname inserted` from `\getgparameters` inside the cell),
    /// so the heading's text is kept as plain bold text and the log says what
    /// was left out, rather than losing the whole run.
    fn heading(&mut self, h: &Heading) {
        let look = self.headings.next(h.level, &h.options);
        if self.parallel_depth > 0 {
            self.put(&tex![
                "\\ksavwarn{",
                text("a heading inside a parallel pair is set as plain bold text"),
                "}\n{\\bf "
            ]);
            if let Some(number) = &look.number {
                self.letters(number);
                self.lit(" ");
            }
            self.inlines(&h.body);
            self.lit("}");
            return;
        }
        let (head, own) = self.headings.head(h.level, &look, text);
        if let Some(keys) = &own {
            self.put(&tex!["\\ksavheadingwith{", keys, "}{"]);
        }
        match head {
            heading::Head::Named(i) => self.put(&tex!["\\", HEADS[i], "{"]),
            heading::Head::Deep => {
                self.put(&tex!["\\ksavdeepheading{", h.level.max(1), "}{"]);
            }
        }
        self.small_caps = look.small_caps;
        if look.underline {
            self.lit("\\ksavheadline{");
        }
        if let Some(number) = &look.number {
            self.lit("\\ksavheadnumber{");
            self.letters(number);
            self.lit("}");
        }
        self.inlines(&h.body);
        if look.underline {
            self.lit("}");
        }
        self.small_caps = false;
        self.lit(if own.is_some() { "}}" } else { "}" });
    }

    /// Characters, a heading's lower case as small capitals when it asks.
    fn letters(&mut self, s: &str) {
        if self.small_caps && self.depth == 0 {
            self.put(&heading::small_caps(s, text));
        } else {
            self.put(&text(s));
        }
    }

    fn block(&mut self, block: &Block) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines),
            BlockKind::Heading(h) => self.heading(h),
            BlockKind::Contents(_) => self.put(&tex!["\\completecontent"]),
            BlockKind::Index(index) => self.index(index),
            BlockKind::List(list) => {
                let kind = match list.kind {
                    ListKind::Bullet => "",
                    ListKind::Numbered => "[n]",
                    ListKind::HebrewNumbered => "[hebrewnumerals]",
                };
                self.put(&tex!["\\startitemize", kind, "\n"]);
                for entry in &list.items {
                    match entry {
                        ListEntry::Item(item) => {
                            self.lit("\\item ");
                            self.flow(item);
                            self.lit("\n");
                        }
                        ListEntry::Other(inline) => {
                            self.inlines(std::slice::from_ref(inline));
                            self.lit("\n");
                        }
                    }
                }
                self.lit("\\stopitemize");
            }
            BlockKind::Table(table) => self.table(table),
            // The setup declared it. The name is in a comment, where the one
            // character that matters is a line break (#329).
            BlockKind::Channel(d) => {
                let letter = self.channels.series(Some(&d.name));
                self.put(&tex![
                    "% ערוץ ",
                    Tex::comment(&d.name),
                    " = series ",
                    letter,
                    "\n"
                ]);
            }
            BlockKind::Region(_) | BlockKind::Define(_) => {}
            BlockKind::ShowRegion(show) => {
                let asked = title(&show.options);
                self.show(&show.name, asked);
            }
            BlockKind::Anchor(a) => {
                self.put(&tex!["\\ksavanchor{", Tex::label(&a.name), "}"]);
            }
            // ConTeXt has no chunk-synchronised pairs here: the two texts are
            // set side by side in a two-column table, one row per chunk, and the
            // capability report says what a page break does to a pair and its
            // notes.
            BlockKind::Parallel(p) => self.parallel(p),
            BlockKind::Raw(_) => self.refused(Feature::TypstSource),
        }
    }

    /// Two texts beside each other, one row of a two-column tabulate per paired
    /// chunk (`ksav-env.tex`: `P` split-paragraph columns). A row breaks across
    /// pages with both columns kept in step, where `\defineparagraphs` boxed the
    /// pair into one block that could not break and cut off what overflowed.
    /// The chunks reledpar would keep together start together here; there is no
    /// chunk synchronisation across pages, and the capability report says so.
    /// Every chunk of either side is written, including one with no counterpart,
    /// so no text is dropped.
    fn parallel(&mut self, p: &Parallel) {
        let (left, right) = parallel::sides(p);
        // A pair inside a pair's cell has no tabulate to open: set both sides
        // one after the other, so no nested table swallows their text.
        if self.parallel_depth > 0 {
            for (left_chunk, right_chunk) in parallel::pairs(&left, &right, p.anchoring) {
                self.parallel_chunk(&left_chunk);
                self.lit("\n");
                self.parallel_chunk(&right_chunk);
                self.lit("\n");
            }
            return;
        }
        // A two-document declaration whose other file was not handed over has
        // nothing to set beside its side: print the side that was written in
        // order, without a tabulate row. Its whole document is that side, so a
        // page break or table in it must not land in a lone table cell.
        if p.other.is_some() && (left.blocks.is_empty() || right.blocks.is_empty()) {
            for (left_chunk, right_chunk) in parallel::pairs(&left, &right, p.anchoring) {
                self.parallel_chunk(&left_chunk);
                self.parallel_chunk(&right_chunk);
            }
            return;
        }
        self.parallel_depth += 1;
        for (left_chunk, right_chunk) in parallel::pairs(&left, &right, p.anchoring) {
            self.lit("\\startksavpair\n");
            self.parallel_chunk(&left_chunk);
            self.lit("\\ksavpair\n");
            self.parallel_chunk(&right_chunk);
            self.lit("\\stopksavpair\n");
            // The stop is literal: tabulate finds its end in the input stream,
            // so a macro cannot expand to it.
            self.lit("\\stoptabulate\n");
        }
        self.parallel_depth -= 1;
    }

    fn parallel_chunk(&mut self, chunk: &parallel::Chunk) {
        if let Some(name) = &chunk.name {
            self.put(&tex!["\\ksavanchor{", Tex::label(name), "}"]);
        }
        let flow = parallel::chunk_flow(chunk);
        if flow.blocks.is_empty() {
            if self.parallel_depth > 0 {
                // An empty tabulate cell collapses its row to the next cell;
                // a strut holds the side's column open.
                self.lit("\\ksavcellstrut");
            }
            return;
        }
        self.flow(&flow);
    }

    /// A table as ConTeXt's tabulate, one column per model column. Inside a
    /// parallel cell it is a Natural TABLE: a tabulate cannot carry another
    /// tabulate's row scan and would print a refusal in place of the table.
    fn table(&mut self, table: &Table) {
        if self.parallel_depth > 0 {
            self.pair_table(table);
            return;
        }
        let mut columns = Tex::new();
        columns.lit("|");
        for _ in 0..table.columns {
            columns.lit("l|");
        }
        self.put(&tex!["\\starttabulate[", &columns, "]\n"]);
        for row in &table.rows {
            for cell in row {
                self.lit("\\NC ");
                if cell.span > 1 {
                    self.refused(Feature::TableSpan);
                }
                if cell.header {
                    self.lit("{\\bf ");
                }
                self.cell_body(&cell.body);
                if cell.header {
                    self.lit("}");
                }
                self.lit(" ");
            }
            self.lit("\\NC\\NR\n");
        }
        self.lit("\\stoptabulate\n");
    }

    /// A table inside a parallel cell, as a Natural TABLE (nestable where a
    /// tabulate is not).
    fn pair_table(&mut self, table: &Table) {
        self.lit("\\bTABLE[frame=off]\n");
        for row in &table.rows {
            self.lit("\\bTR\n");
            for cell in row {
                self.lit("\\bTD ");
                if cell.span > 1 {
                    self.refused(Feature::TableSpan);
                }
                if cell.header {
                    self.lit("{\\bf ");
                }
                self.cell_body(&cell.body);
                if cell.header {
                    self.lit("}");
                }
                self.lit(" \\eTD\n");
            }
            self.lit("\\eTR\n");
        }
        self.lit("\\eTABLE\n");
    }

    fn cell_body(&mut self, flow: &Flow) {
        let outer = std::mem::take(&mut self.out);
        self.flow(flow);
        let body = std::mem::replace(&mut self.out, outer);
        self.out.append(body.trim());
    }

    /// A note's text, written apart from the text around it.
    fn note_text(&mut self, note: &Note, series: char) -> Out {
        self.depth += 1;
        self.note_series.push(series);
        let outer = std::mem::take(&mut self.out);
        self.flow(&note.body);
        let body = std::mem::replace(&mut self.out, outer);
        self.note_series.pop();
        self.depth -= 1;
        body.trimmed()
    }

    /// A critical channel's note: its quotation, when the channel heads its
    /// entries with one, leads the text.
    fn lemma(head: Option<Head>, note: &Note, body: Out) -> Tex {
        let quote = note_quote(note);
        match (head, quote) {
            (Some(h), Some(q)) if h.quote => tex!["\\ksavlemma{", text(q), "}", body],
            _ => tex![body],
        }
    }

    fn note(&mut self, n: &Note) {
        let series = self.channels.note_series(n);
        let head = self.channels.note_head(n);
        if let Some(region) = self.channels.region_of(n) {
            // Kept, not inserted, so never hoisted; and a note inside it is a
            // note in kept text, not in an insert.
            let bin = self.channels.bin(&region, series);
            let depth = std::mem::replace(&mut self.depth, 0);
            let hoisted = std::mem::take(&mut self.hoisted);
            let outer = std::mem::take(&mut self.out);
            self.note_series.push(series);
            self.flow(&n.body);
            self.note_series.pop();
            for text in std::mem::take(&mut self.hoisted) {
                self.put(&text);
            }
            let body = std::mem::replace(&mut self.out, outer);
            self.depth = depth;
            self.hoisted = hoisted;
            let quote = if self.channels.quotes_head(n) {
                note_quote(n)
            } else {
                None
            };
            let entry = match quote {
                Some(quote) => tex!["{\\bf ", text(quote), "}\\ ", body.trimmed()],
                None => tex![body.trimmed()],
            };
            self.put(&tex![
                "\\ksavendnote{",
                series,
                "}{",
                &bin,
                "}{",
                &entry,
                "}"
            ]);
        } else if self.depth == 0 {
            let body = self.note_text(n, series);
            let body = Self::lemma(head, n, body);
            self.put(&tex!["\\ksavnote", series, "{", &body, "}"]);
            for text in std::mem::take(&mut self.hoisted) {
                self.put(&text);
            }
        } else {
            self.refs += 1;
            let reference = tex!["ksavinner", self.refs];
            // The note class is the inner note's own series: `\note[ref]`
            // without it names the footnote class, whatever series the note
            // was set in, and prints the wrong mark (or a `??`). Inside a note
            // of the same class, though, naming the class again is the class
            // already being set: keep the plain reference form.
            if self.note_series.last().copied() == Some(series) {
                self.put(&tex!["\\note[", &reference, "]"]);
            } else {
                self.put(&tex!["\\note[ksavnote", series, "][", &reference, "]"]);
            }
            // Reserve the slot first, so a note inside this one follows it.
            let slot = self.hoisted.len();
            self.hoisted.push(Tex::new());
            let body = self.note_text(n, series);
            let body = Self::lemma(head, n, body);
            self.hoisted[slot] = tex![
                "\\setnotetext[ksavnote",
                series,
                "][",
                &reference,
                "]{",
                &body,
                "}"
            ];
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            match inline {
                Inline::Text(t) => self.letters(t),
                Inline::Space => self.lit(" "),
                Inline::Quote { double } => {
                    let opens = i == 0
                        || match &inlines[i - 1] {
                            Inline::Space => true,
                            Inline::Text(t) => t.ends_with(['(', '[', '{', ' ']),
                            _ => false,
                        };
                    self.lit(match (double, opens) {
                        (true, true) => "\\ksavlqq{}",
                        (true, false) => "\\ksavrqq{}",
                        (false, true) => "\\ksavlq{}",
                        (false, false) => "\\ksavrq{}",
                    });
                }
                Inline::Comment(c) => {
                    // The writer's own comment, in a TeX comment: one line at a
                    // time, so a line break in it cannot end the comment early.
                    for line in c.source.lines() {
                        self.put(&tex!["%", Tex::comment(line), "\n"]);
                    }
                }
                Inline::Marked(m) => {
                    if let (Mark::Highlight, Some(c)) = (m.mark, paint::painted(&m.options)) {
                        self.put(&tex!["{\\definecolor[ksavmark][h=", text(&c.hex), "]"]);
                        self.lit("\\ksavhighlight[color=ksavmark]{");
                        self.inlines(&m.body);
                        self.lit("}}");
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
                    self.lit(open);
                    self.inlines(&m.body);
                    self.lit(close);
                }
                Inline::Note(n) => self.note(n),
                Inline::Anchor(a) => {
                    self.put(&tex!["\\ksavanchor{", Tex::label(&a.name), "}"]);
                }
                Inline::Reference(r) => {
                    self.put(&tex!["\\ksavref{", Tex::label(&r.name), "}"]);
                }
                Inline::Image(image) => {
                    self.lit("\\ksavimage");
                    if !image.options.is_empty() {
                        self.named(&image.options);
                    }
                    self.put(&tex!["{", Tex::file(&image_file(&image.asset)), "}"]);
                }
                Inline::Foreign(f) if f.engine == Engine::Context && declares(&f.source) => {}
                Inline::Foreign(f) if f.engine == Engine::Context => self.out.own_tex(&f.source),
                Inline::Foreign(f) => self.refused(Feature::Foreign(f.engine)),
                Inline::Call(c) => self.call(c),
                Inline::Raw(_) => self.refused(Feature::TypstSource),
            }
        }
    }
}

/// A length as ConTeXt writes it: LaTeX's, but the line is `\hsize`.
fn length(m: Measure) -> Option<Tex> {
    Tex::length(m, "\\hsize")
}

/// The `\ksavlook` lines, as `ksav-env.tex`'s keys take them.
fn looks() -> &'static Tex {
    static LOOKS: std::sync::OnceLock<Tex> = std::sync::OnceLock::new();
    LOOKS.get_or_init(|| paint::looks(&FORMS))
}

/// A colour as `\definecolor` takes it.
fn colour(c: &Colour) -> Tex {
    text(&c.hex)
}

/// The values ConTeXt writes in a form of its own.
const FORMS: Forms = Forms {
    length,
    text,
    colour,
};

/// Characters as they print, written so ConTeXt prints them: its specials,
/// `|` among them, as the letters ConTeXt names. Ligatures need nothing: the
/// `ksav` font feature turns them off.
#[must_use]
pub fn text(s: &str) -> Tex {
    Tex::context(s)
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
    let mut out = Tex::new();
    out.push(&tex![
        "% Written by Ksav: each font family the document can name, by file.\n"
    ]);
    // A face without an italic file still leans when asked (#468): the bundled
    // Hebrew families ship upright and bold only, and ConTeXt substituted the
    // upright face for \sl in silence.
    out.push(&tex!["\\definefontfeature[ksavslanted][ksav][slant=.2]\n"]);
    out.push(&fallbacks(files));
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
        let face = tex!["ksavface", index];
        out.push(&tex!["\\starttypescript[serif][", &face, "]\n"]);
        for (slot, file, features) in [
            ("Serif", upright, "ksav"),
            ("SerifBold", bold, "ksav"),
            ("SerifItalic", italic, italic_features),
            ("SerifSlanted", italic, italic_features),
            ("SerifBoldItalic", bold_italic, bold_italic_features),
            ("SerifBoldSlanted", bold_italic, bold_italic_features),
        ] {
            out.push(&tex![
                "  \\definefontsynonym[",
                slot,
                "][file:",
                Tex::file(file),
                "][features=",
                features,
                ",fallbacks=",
                borrow,
                "]\n"
            ]);
        }
        out.push(&tex!["\\stoptypescript\n"]);
        out.push(&tex![
            "\\definetypeface[",
            &face,
            "][rm][serif][",
            &face,
            "][default][features=ksav]\n"
        ]);
        out.push(&tex![
            "\\expandafter\\def\\csname ksavfamily:",
            text(family),
            "\\endcsname{",
            &face,
            "}\n"
        ]);
    }
    out.into_string()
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
fn fallbacks(files: &[(String, &[u8])]) -> Tex {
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
    let mut out = Tex::new();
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
                out.push(&tex![
                    "\\definefontfallback[",
                    name,
                    "][file:",
                    Tex::file(file),
                    "][0x",
                    Tex::hex(*from),
                    "-0x",
                    Tex::hex(*to),
                    "][force=no,check=yes,target=0x",
                    Tex::hex(*from),
                    "]\n"
                ]);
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
        assert_eq!(Tex::label("a:b[c]"), "ksav-a_b_c_");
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
