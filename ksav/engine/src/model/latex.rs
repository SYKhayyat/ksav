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
//! # Every string written is a `Tex`
//!
//! The writer's buffer ([`Out`]) takes escaped text ([`Tex`]) and its own
//! `'static` strings and nothing else, so a field of the document cannot be
//! interpolated before it has been through an escaper (`model/tex.rs`, #329).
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
use std::path::Path;

use super::capability::{self, support, Feature, Support};
use super::channels::{family_name_ok, head, title, Channels, Head};
use super::heading::{self, Headings};
use super::paint::{self, Forms};
use super::tex::{piece, plain_name, tex, Out, Tex};
use super::{
    parallel, Args, Block, BlockKind, Call, Colour, Command, Document, Engine, Flow, Gap, Heading,
    Index, Inline, ListEntry, ListKind, Mark, Measure, Note, Opt, Parallel, ParallelLayout,
    Placement, Table, Unprintable, Value,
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
    let paired = parallel::apply_declaration(&doc.body, false);
    let flow = paired.as_ref().unwrap_or(&doc.body);
    let channels = Channels::of(flow);
    let has_index = super::package::has_index(flow);
    let mut out = preamble(&doc.setup, &channels, has_index);
    // A parallel pair numbers each side itself (reledpar's beginnumbering), so
    // the numbered text around it stops at each pair and starts again after
    // (`body_text_mapped`). The body outside the pairs is still numbered, so a
    // critical note or line number outside a pair keeps its lines.
    let numbered = doc.setup.line_numbers > 0 || channels.any_critical();
    let (body, marks) = body_text_mapped(flow, &channels, numbered, &doc.setup);
    out.lit("\\begin{document}\n");
    let prefix = out.len();
    let lead = body.len() - body.as_str().trim_start_matches('\n').len();
    out.append(body.trimmed());
    out.lit("\n\\end{document}\n");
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

/// The body alone, as it stands between `\begin{document}` and
/// `\end{document}`. For tests and for the `emitted` view.
#[must_use]
pub fn emit_body(body: &Flow) -> String {
    let channels = Channels::of(body);
    let numbered = channels.any_critical();
    body_text(body, &channels, numbered, &DocConfig::default())
}

fn body_text(body: &Flow, channels: &Channels, numbered: bool, setup: &DocConfig) -> String {
    body_text_mapped(body, channels, numbered, setup)
        .0
        .into_string()
}

/// The body, numbered as reledmac's text when `numbered`, then what is kept
/// for the end, and the marks tying its lines to the document.
fn body_text_mapped(
    body: &Flow,
    channels: &Channels,
    numbered: bool,
    setup: &DocConfig,
) -> (Out, Vec<(usize, usize)>) {
    let mut headings = Headings::new(setup);
    // The preamble wrote these.
    headings.changed(text);
    let mut w = Writer {
        out: Out::default(),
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
        index_marks: super::package::collect_index_marks(body),
    };
    if numbered {
        // Each side of a reledpar pair carries its own `\beginnumbering`
        // (`parallel_side`). A `\beginnumbering` around the pair itself, or a
        // `\pstart` around the parallel block, would nest reledmac's numbered
        // text inside reledpar's; so the numbered text stops before the pair and
        // starts again after it, and every other block is numbered as usual.
        let mut open = false;
        for block in &body.blocks {
            w.anchor(block.span.from);
            w.gap(block.gap);
            if let BlockKind::Parallel(p) = &block.kind {
                if open {
                    w.lit("\\endnumbering\n");
                    open = false;
                }
                w.parallel(p);
            } else {
                if !open {
                    w.lit("\\beginnumbering\n");
                    open = true;
                }
                w.numbered_block(block);
            }
        }
        w.gap(body.tail);
        if open {
            w.lit("\n\\endnumbering\n");
        }
    } else {
        w.flow(body);
    }
    w.kept_at_end();
    (w.out, w.marks)
}

/// The command for the six named heading levels. A deeper one is written with
/// `\ksavdeepheading{level}`, which leaves its level intact (#484). The sixth
/// is ksav.sty's own (#472).
const HEADS: [&str; heading::LEVELS] = [
    "section",
    "subsection",
    "subsubsection",
    "paragraph",
    "subparagraph",
    "subsubparagraph",
];

fn preamble(setup: &DocConfig, channels: &Channels, has_index: bool) -> Out {
    let mut p = Out::default();
    p.lit("\\documentclass[12pt]{article}\n");
    if has_index {
        p.lit("\\usepackage{makeidx}\n\\makeindex\n");
    }
    // Page and type.
    let mut geometry: Vec<Tex> = Vec::new();
    match (setup.page_width_cm, setup.page_height_cm) {
        (Some(w), Some(h)) => geometry.push(tex!["paperwidth=", w, "cm,paperheight=", h, "cm"]),
        // A paper name is a setting, not prose: the engine's own escaper keeps
        // whatever arrived from being markup (#329).
        _ => geometry.push(tex![Tex::latex(&setup.paper.to_ascii_lowercase()), "paper"]),
    }
    let m = setup.margin_cm;
    geometry.push(tex!["top=", setup.margin_top_cm.unwrap_or(m), "cm"]);
    geometry.push(tex!["bottom=", setup.margin_bottom_cm.unwrap_or(m), "cm"]);
    geometry.push(tex!["inner=", setup.margin_inner_cm.unwrap_or(m), "cm"]);
    geometry.push(tex!["outer=", setup.margin_outer_cm.unwrap_or(m), "cm"]);
    if setup.gutter_cm > 0.0 {
        geometry.push(tex!["bindingoffset=", setup.gutter_cm, "cm"]);
    }
    if setup.two_sided {
        geometry.push(tex!["twoside"]);
    }
    p.lit("\\usepackage[");
    for (i, option) in geometry.iter().enumerate() {
        if i > 0 {
            p.lit(",");
        }
        p.put(option);
    }
    p.lit("]{geometry}\n");

    let mut series = Tex::new();
    for (i, letter) in channels.letters().enumerate() {
        if i > 0 {
            series.lit(",");
        }
        series.push(&tex![letter]);
    }
    let omit = match setup.unprintable {
        Unprintable::Stop => "",
        Unprintable::Omit => "refused=omit,",
    };
    p.put(&tex![
        "\\usepackage[",
        omit,
        "series={",
        &series,
        "}]{ksav}\n"
    ]);
    // The document's own bodies, before any call to them, and after
    // ksav.sty's, which they may replace.
    for source in &channels.own.latex_sources {
        p.own_tex(source.trim_matches('\n'));
        p.lit("\n");
    }
    p.put(&tex![
        "\\ksavsetup{lang=",
        text(&setup.lang),
        ",font={",
        text(&setup.font),
        "},size=",
        setup.size_pt,
        "pt,leading=",
        setup.line_spacing_em,
        "em,parskip=",
        setup.para_spacing_em,
        "em,indent=",
        setup.first_line_indent_em,
        "em,justify=",
        setup.justify,
        ",hebrewnumbering=",
        setup.hebrew_numbering,
        ",numbering=",
        setup.numbering,
        ",columns=",
        setup.columns.max(1),
        "}\n",
    ]);
    if setup.line_numbers > 0 {
        let n = setup.line_numbers;
        p.put(&tex![
            "\\firstlinenum{",
            n,
            "}\\linenumincrement{",
            n,
            "}\n"
        ]);
    } else if channels.any_critical() {
        // Numbered for the lemmata, which need line numbers kept, but not
        // printed in the margin.
        p.lit("\\ksavhidelinenumbers\n");
    }
    for (i, keys) in Headings::new(setup).changed(text) {
        p.put(&tex!["\\ksavheading{", i + 1, "}{", &keys, "}\n"]);
    }
    p.put(looks());
    if !setup.title.is_empty() || !setup.author.is_empty() {
        p.put(&tex![
            "\\hypersetup{pdftitle={",
            text(&setup.title),
            "},pdfauthor={",
            text(&setup.author),
            "}}\n",
        ]);
    }
    for (decl, letter) in &channels.declared {
        let placement = decl.placement.map_or("foot", placement_key);
        let kind = if head(&decl.options).is_some() {
            "critical"
        } else {
            "familiar"
        };
        p.put(&tex![
            "\\ksavchannel{",
            *letter,
            "}{",
            Tex::key(&decl.name, Tex::latex),
            "}{",
            placement,
            "}{",
            arrangement(&decl.options),
            "}{",
            kind,
            "}\n",
        ]);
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

/// The quotation a note is on (`ציטוט:`), when it gave one.
fn note_quote(note: &Note) -> Option<&str> {
    note.options
        .iter()
        .find_map(|o| match (&*o.name, &o.value) {
            ("ציטוט", Value::Str(s)) => Some(s.as_str()),
            _ => None,
        })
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
    index_marks: Vec<super::package::IndexMark>,
    out: Out,
    channels: &'a Channels,
    /// How many notes deep the writer is.
    depth: usize,
    /// The texts of notes written inside the outermost note, in order, to be
    /// written after it.
    hoisted: Vec<Tex>,
    /// Whether the body is reledmac's numbered text.
    numbered: bool,
    /// Whether a `\pstart` is open, or the writer is inside a heading.
    in_text: bool,
    /// Inside a heading's argument, where a literal blank line (`\par`) would
    /// end `\@sect` before the heading is finished.
    in_heading: bool,
    /// Notes whose mark printed in a heading: their bodies go right after the
    /// heading, where a list or a paragraph cannot end `\@sect` early.
    heading_notes: Vec<Tex>,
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

    /// Remember where in the document the text about to be written came from.
    fn anchor(&mut self, at: usize) {
        if self.marks.last().is_none_or(|&(_, prev)| prev != at) {
            self.marks.push((self.out.len(), at));
        }
    }

    fn flush_heading_notes(&mut self) {
        for note in std::mem::take(&mut self.heading_notes) {
            self.put(&note);
        }
    }

    fn gap(&mut self, gap: Gap) {
        match gap {
            Gap::None => {}
            Gap::Space => self.lit("\n"),
            // A blank line inside a heading's note is `\par` when the note
            // prints, but must not be a literal `\par` token while LaTeX is
            // still scanning the heading argument (`\@sect` is not `\long`).
            Gap::Break if self.in_heading => self.lit("\n\\ksavpar "),
            Gap::Break => self.lit("\n\n"),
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
            // A kept region printed after `\endnumbering` has no numbered
            // text open; a title is never a `\pstart`.
            let in_text = std::mem::replace(&mut self.in_text, true);
            self.flow(head);
            self.in_text = in_text;
            self.lit("}");
        }
        for (letter, bin) in bins {
            if let Some(head) = channels.channel_title(letter) {
                self.lit("\\ksavchanneltitle{");
                let in_text = std::mem::replace(&mut self.in_text, true);
                self.flow(head);
                self.in_text = in_text;
                self.lit("}");
            }
            self.put(&tex!["\\ksavendnotes{", &bin, "}"]);
        }
    }

    fn refused(&mut self, feature: Feature) {
        let why = match support(Engine::Latex, feature) {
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

    /// A command, as `ksav.sty` defines it: `\ksavcall{name}[key={v},…]{…}…`.
    /// What its body cannot take is refused, and says why.
    fn call(&mut self, c: &Call) {
        if let Some(key) = super::package::mark_index_key(c) {
            // makeindex nests a sub-entry under its entry with a bare `!`: the
            // separator is the index's syntax, so each term is quoted on its
            // own and the `!` between them is left bare. Quoting the joined
            // key made the separator a literal and printed one flat entry
            // with a `!` in it.
            self.put(&tex![
                "\\index{",
                Tex::latex_index(&super::package::makeindex_quote(&key.entry)),
            ]);
            if !key.sub.is_empty() {
                self.lit("!");
                self.put(&Tex::latex_index(&super::package::makeindex_quote(
                    &key.sub,
                )));
            }
            self.lit("}");
        }
        if !self.channels.own.latex.contains_key(c.command.name()) && self.headings.settle(c) {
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
                self.put(&tex!["\\ksavheading{", i + 1, "}{", &keys, "}"]);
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
        // A command's name is a key of the package's, looked up as written:
        // a Typst identifier, so it is a name TeX can take (#329).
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

    /// One argument's value, as the body takes it.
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
            // A list is a group sequence inside the argument's own braces:
            // `{{a}{b}{c}}`, which a body reads as its own groups.
            Value::List(items) => {
                for item in items {
                    self.lit("{");
                    self.argument(item);
                    self.lit("}");
                }
            }
            // A dictionary is a nested `key={value}` list, which l3keys reads.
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

    /// A native LaTeX index: the title, if the list gives one, over
    /// `\printindex`, which prints the entries the `\index` marks registered.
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
        self.lit("\\printindex\n");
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
            BlockKind::Contents(_) => {
                self.put(&tex!["\\tableofcontents"]);
            }
            BlockKind::Index(index) => self.index(index),
            BlockKind::List(list) => {
                let env = match list.kind {
                    ListKind::Bullet => "itemize",
                    ListKind::Numbered => "enumerate",
                    ListKind::HebrewNumbered => "ksavhebrewenumerate",
                };
                self.put(&tex!["\\begin{", env, "}\n"]);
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
                self.put(&tex!["\\end{", env, "}"]);
            }
            BlockKind::Table(table) => self.table(table),
            // The preamble declared it. The name is in a comment, where the
            // one character that matters is a line break (#329).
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
            // A declaration: what it says is read in `Channels::of`.
            BlockKind::Region(_) => {}
            BlockKind::ShowRegion(show) => {
                let asked = title(&show.options);
                self.show(&show.name, asked);
            }
            // A definition prints nothing: its calls print through the
            // body the document gives LaTeX, if any.
            BlockKind::Define(_) => {}
            BlockKind::Anchor(a) => {
                self.put(&tex!["\\ksavanchor{", Tex::label(&a.name), "}"]);
            }
            BlockKind::Parallel(p) => self.parallel(p),
            BlockKind::Raw(_) => self.refused(Feature::TypstSource),
        }
    }

    /// Two texts kept in step by reledpar (#277): facing pages or facing
    /// columns, each side numbered, one `\pstart … \pend` per paired chunk.
    fn parallel(&mut self, p: &Parallel) {
        let (left, right) = parallel::sides(p);
        let (open, close) = match p.layout {
            ParallelLayout::Pages => ("pages", "\\Pages"),
            ParallelLayout::Columns => ("pairs", "\\Columns"),
        };
        let pairs = parallel::pairs(&left, &right, p.anchoring);
        // Two empty sides have no chunk to pair and no text to keep in step;
        // reledpar refuses a `Leftside` with no `\pstart` in it.
        if pairs.is_empty() {
            return;
        }
        self.put(&tex!["\\begin{", open, "}\n"]);
        let left_chunks: Vec<parallel::Chunk> = pairs.iter().map(|(l, _)| l.clone()).collect();
        let right_chunks: Vec<parallel::Chunk> = pairs.iter().map(|(_, r)| r.clone()).collect();
        self.parallel_side("Leftside", &left_chunks);
        self.parallel_side("Rightside", &right_chunks);
        self.put(&tex!["\\end{", open, "}\n", close, "\n"]);
    }

    fn parallel_side(&mut self, env: &'static str, chunks: &[parallel::Chunk]) {
        self.put(&tex!["\\begin{", env, "}\n\\beginnumbering\n"]);
        for chunk in chunks {
            self.lit("\\pstart ");
            if let Some(name) = &chunk.name {
                self.put(&tex!["\\ksavanchor{", Tex::label(name), "}"]);
            }
            let flow = parallel::chunk_flow(chunk);
            // The side's own `\pstart … \pend` is the whole of this chunk's
            // numbered text. `in_text` keeps a block inside it from opening a
            // second nested `\pstart` now that the outer body is numbered too.
            let in_text = std::mem::replace(&mut self.in_text, true);
            self.flow(&flow);
            self.in_text = in_text;
            self.lit("\\pend\n");
        }
        self.lit("\\endnumbering\n");
        self.put(&tex!["\\end{", env, "}\n"]);
    }

    /// A heading, its number and its line under the text within its title. A
    /// look its head does not have is given beside it.
    fn heading(&mut self, h: &Heading, heads: &[&'static str]) {
        let look = self.headings.next(h.level, &h.options);
        let (head, own) = self.headings.head(h.level, &look, text);
        if let Some(keys) = &own {
            self.put(&tex!["\\ksavheadingwith{", keys, "}{"]);
        }
        // Six named heads; a deeper level names itself in the deep command.
        match head {
            heading::Head::Named(i) => self.put(&tex!["\\", heads[i], "{"]),
            heading::Head::Deep => {
                self.put(&tex!["\\ksavdeepheading{", h.level.max(1), "}{"]);
            }
        }
        self.in_heading = true;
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
        self.in_heading = false;
        self.lit(if own.is_some() { "}}" } else { "}" });
        self.flush_heading_notes();
    }

    /// Characters, a heading's lower case as small capitals when it asks.
    fn letters(&mut self, s: &str) {
        if self.small_caps && self.depth == 0 {
            self.put(&heading::small_caps(s, text));
        } else {
            self.put(&text(s));
        }
    }

    /// A table as LaTeX's `tabular`, one column per model column. A header
    /// cell is bold; a span is `\multicolumn`. The cell's own flow is written
    /// into the cell and trimmed so its paragraph gaps do not become blank
    /// lines inside the tabular — unless the table has a cell that needs those
    /// paragraph breaks, in which case the columns are `p{…}` and the cell is
    /// allowed to be a paragraph (#502).
    fn table(&mut self, table: &Table) {
        // An `l` column is LR mode: a blank line inside the cell, or a
        // `\begin{itemize}` in it, is a LaTeX error. A cell holding a second
        // paragraph or a block list is not a corner case — it is a table cell
        // written the way every other paragraph in the document is — so those
        // tables get paragraph columns sized across the text width instead.
        let blocky = table.rows.iter().flatten().any(|c| cell_is_blocky(&c.body));
        let mut columns = Tex::new();
        for _ in 0..table.columns {
            if blocky {
                columns.push(&paragraph_column(table.columns, 1));
            } else {
                columns.lit("l");
            }
        }
        self.put(&tex!["\\par\\begin{longtable}{", &columns, "}\n"]);
        for row in &table.rows {
            for (i, cell) in row.iter().enumerate() {
                if i > 0 {
                    self.lit(" & ");
                }
                if cell.span > 1 {
                    let spec = if blocky {
                        paragraph_column(table.columns, cell.span)
                    } else {
                        tex!["l"]
                    };
                    self.put(&tex!["\\multicolumn{", cell.span, "}{", &spec, "}{"]);
                }
                if cell.header {
                    self.lit("\\textbf{");
                }
                self.cell_body(&cell.body);
                if cell.header {
                    self.lit("}");
                }
                if cell.span > 1 {
                    self.lit("}");
                }
            }
            self.lit(" \\\\\n");
        }
        self.lit("\\end{longtable}\\par\n");
    }

    fn cell_body(&mut self, flow: &Flow) {
        let outer = std::mem::take(&mut self.out);
        self.flow(flow);
        let body = std::mem::replace(&mut self.out, outer);
        self.out.append(body.trim());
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
                self.lit("\\pstart ");
                self.block(block);
                self.lit("\\pend");
            }
        }
        self.in_text = false;
    }

    /// A note in a critical series: no mark, its text in reledmac's critical
    /// footnote, headed as the channel asks.
    fn lemma(&self, series: char, head: Head, note: &Note, body: Out) -> Tex {
        let quote = note_quote(note).map(text);
        let mut options = Tex::new();
        if !head.line {
            options.lit("nonum");
        }
        let lemma = match quote {
            Some(q) if head.quote => q,
            _ => {
                if !options.is_empty() {
                    options.lit(",");
                }
                options.lit("nosep");
                Tex::new()
            }
        };
        let options = if options.is_empty() {
            Tex::new()
        } else {
            tex!["[", &options, "]"]
        };
        tex![
            "\\edtext{}{\\lemma{",
            &lemma,
            "}\\",
            series,
            "footnote",
            &options,
            "{",
            &body.trimmed(),
            "}}",
        ]
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            match inline {
                Inline::Text(t) => self.letters(t),
                Inline::Space => self.lit(" "),
                Inline::Quote { double } => {
                    // Typst's rule, near enough: a quote opens after nothing,
                    // a space or an opening bracket, and closes otherwise.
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
                        self.put(&tex![
                            "{\\definecolor{ksav@mark}{HTML}{",
                            text(&c.hex),
                            "}\\,",
                            command,
                            "[{ksav@mark}]{",
                        ]);
                    } else {
                        self.put(&tex!["\\", command, "{"]);
                    }
                    self.inlines(&m.body);
                    self.lit(if colour.is_some() { "}}" } else { "}" });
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
                    // A caption is set in a box, where a note's insert is
                    // lost: its notes are a heading's, their marks in the
                    // caption and their texts after the picture.
                    let heading = std::mem::replace(&mut self.in_heading, true);
                    if !image.options.is_empty() {
                        self.named(&image.options);
                    }
                    self.in_heading = heading;
                    self.put(&tex!["{", Tex::file(&image_file(&image.asset)), "}"]);
                    if !heading {
                        self.flush_heading_notes();
                    }
                }
                // A block that declares bodies is in the preamble.
                Inline::Foreign(f) if f.engine == Engine::Latex && declares(&f.source) => {}
                Inline::Foreign(f) if f.engine == Engine::Latex => self.out.own_tex(&f.source),
                Inline::Foreign(f) => self.refused(Feature::Foreign(f.engine)),
                Inline::Call(c) => self.call(c),
                Inline::Raw(_) => self.refused(Feature::TypstSource),
            }
        }
    }

    /// A note, where it is kept, set at the foot, beside the text or inside
    /// another note (see the module's notes on hoisting).
    fn note(&mut self, n: &Note) {
        let series = self.channels.note_series(n);
        if let Some(region) = self.channels.region_of(n) {
            // Kept, not inserted, so never hoisted; and a note inside it is a
            // note in kept text, not in an insert.
            let bin = self.channels.bin(&region, series);
            self.put(&tex!["\\ksavendnote{", series, "}{", &bin, "}{"]);
            let depth = std::mem::replace(&mut self.depth, 0);
            let hoisted = std::mem::take(&mut self.hoisted);
            let outer = std::mem::take(&mut self.out);
            self.flow(&n.body);
            for text in std::mem::take(&mut self.hoisted) {
                self.put(&text);
            }
            let body = std::mem::replace(&mut self.out, outer);
            self.depth = depth;
            self.hoisted = hoisted;
            if self.channels.quotes_head(n) {
                if let Some(quote) = note_quote(n) {
                    self.put(&tex!["\\textbf{", text(quote), "}\\ "]);
                }
            }
            self.out.append(body.trimmed());
            self.lit("}");
        } else if self.depth == 0
            && self
                .channels
                .note_placement(n)
                .and_then(side_edge)
                .is_some()
        {
            let edge = self
                .channels
                .note_placement(n)
                .and_then(side_edge)
                .unwrap_or("outside");
            self.put(&tex!["\\ksavside{", series, "}{", edge, "}{"]);
            self.depth += 1;
            let outer = std::mem::take(&mut self.out);
            self.flow(&n.body);
            let body = std::mem::replace(&mut self.out, outer);
            self.depth -= 1;
            self.out.append(body.trimmed());
            self.lit("}");
            // A note on a side note was split: its mark is in the margin note
            // and its text follows here, as it does after any outermost note.
            for text in std::mem::take(&mut self.hoisted) {
                self.put(&text);
            }
        } else if let Some(head) = self.channels.note_head(n) {
            // Critical: no mark, so nothing to split. Inside another note it
            // follows the outermost one, as a hoisted text does.
            self.depth += 1;
            let outer = std::mem::take(&mut self.out);
            let slot = self.hoisted.len();
            self.hoisted.push(Tex::new());
            self.flow(&n.body);
            let body = std::mem::replace(&mut self.out, outer);
            self.depth -= 1;
            let text = self.lemma(series, head, n, body);
            if self.depth == 0 {
                self.hoisted.remove(slot);
                self.put(&text);
                for text in std::mem::take(&mut self.hoisted) {
                    self.put(&text);
                }
            } else {
                self.hoisted[slot] = text;
            }
        } else if self.depth == 0 && self.in_heading {
            self.put(&tex!["\\textsuperscript{\\footnote", series, "mark{}}"]);
            self.depth += 1;
            let outer = std::mem::take(&mut self.out);
            // Keep `in_heading` on: `\footnoteAtext` is not
            // `\long`, so every paragraph break in the note body
            // has to be `\ksavpar`, not a blank line, as well.
            self.flow(&n.body);
            let body = std::mem::replace(&mut self.out, outer);
            self.depth -= 1;
            let mut note = tex!["\\footnote", series, "text{", &body.trimmed(), "}"];
            for extra in std::mem::take(&mut self.hoisted) {
                note.push(&extra);
            }
            self.heading_notes.push(note);
        } else if self.depth == 0 {
            self.put(&tex!["\\footnote", series, "{"]);
            self.depth += 1;
            let outer = std::mem::take(&mut self.out);
            self.flow(&n.body);
            let body = std::mem::replace(&mut self.out, outer);
            self.depth -= 1;
            self.out.append(body.trimmed());
            self.lit("}");
            for text in std::mem::take(&mut self.hoisted) {
                self.put(&text);
            }
        } else {
            self.put(&tex!["\\footnote", series, "mark{}"]);
            // Reserve the slot first, so a note inside this one
            // follows it.
            let slot = self.hoisted.len();
            self.hoisted.push(Tex::new());
            self.depth += 1;
            let outer = std::mem::take(&mut self.out);
            self.flow(&n.body);
            let body = std::mem::replace(&mut self.out, outer);
            self.depth -= 1;
            self.hoisted[slot] = tex!["\\footnote", series, "text{", &body.trimmed(), "}"];
        }
    }
}

/// Whether a table cell holds anything an `l` column cannot hold (#502).
///
/// LR-mode cells accept one run of text. A cell with a second paragraph would
/// put a blank line in the column, and a list or a nested table puts a block
/// environment there; LaTeX stops on both. A single paragraph — however long —
/// is still just text.
fn cell_is_blocky(flow: &Flow) -> bool {
    flow.blocks.len() > 1
        || matches!(flow.blocks.first(), Some(b) if !matches!(b.kind, BlockKind::Paragraph(_)))
}

/// A `p{…}` column, `span` columns wide, sharing the text width equally.
///
/// The width subtracts the `2\tabcolsep` between columns so the table stays
/// inside the margins the page geometry set.
fn paragraph_column(columns: usize, span: usize) -> Tex {
    let columns = columns.max(1);
    let span = span.max(1);
    // The writer's own macro text and the two counts, in the order the
    // arithmetic reads: share = (\linewidth - 2\tabcolsep*(n-1))/n, times the
    // span, plus the `2\tabcolsep` between the columns it spans.
    let mut t = Tex::new();
    t.lit("p{\\dimexpr(\\linewidth-2\\tabcolsep*");
    piece(&mut t, columns - 1);
    t.lit(")/");
    piece(&mut t, columns);
    t.lit("*");
    piece(&mut t, span);
    t.lit("+2\\tabcolsep*");
    piece(&mut t, span - 1);
    t.lit("\\relax}");
    t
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
pub fn text(s: &str) -> Tex {
    Tex::latex(s)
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
    let plain = plain_name;
    let mut files: Vec<(String, &[u8])> = crate::BUNDLED_FONTS
        .iter()
        .map(|(name, bytes)| ((*name).to_owned(), *bytes))
        .collect();
    let mut taken: std::collections::BTreeSet<String> =
        files.iter().map(|(name, _)| name.clone()).collect();
    for font in &assets.fonts {
        let original = Path::new(&font.name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        // A font's file name is a file name in the job directory. The build's
        // own files — `document.tex`, `ksav.sty`, `ksav-fonts.tex` — and a face
        // already supplied under that name are not the document's to replace:
        // a font called `document.tex` was written after the generated source
        // and could overwrite it on unpack, while `ksav-fonts.tex` would bury
        // the font map. Give such a face the same content-addressed name as an
        // unsafe one.
        let name =
            if plain(original) && !GENERATED_FILES.contains(&original) && !taken.contains(original)
            {
                original.to_owned()
            } else {
                // FNV-1a, not the std hasher: the name must be the same in
                // every build of Ksav, so one document exports to the same bytes.
                let hash = font.bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
                    (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
                });
                let ext = Path::new(original)
                    .extension()
                    .and_then(|e| e.to_str())
                    .filter(|e| plain(e))
                    .unwrap_or("otf");
                format!("font-{hash:016x}.{ext}")
            };
        taken.insert(name.clone());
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
    let mut out = Tex::new();
    out.push(&tex![
        "% Written by Ksav: each font family the document can name, by file.\n"
    ]);
    for (family, faces) in &families {
        // TeX would read these as commands; no font family needs them.
        if !family_name_ok(family) {
            continue;
        }
        let Some((_, upright)) = faces[0] else {
            continue;
        };
        let upright = Tex::file(upright);
        let mut options = Tex::new();
        options.lit("Path=./");
        for (key, face) in ["BoldFont", "ItalicFont", "BoldItalicFont"]
            .iter()
            .zip(&faces[1..])
        {
            if let Some((_, file)) = face {
                options.push(&tex![",", *key, "=", Tex::file(file)]);
            }
        }
        // A family that ships no italic face still has to lean when a heading
        // or a look asks for one (#468): the bundled Hebrew faces have only
        // upright and bold, and Typst shears them where TeX substituted the
        // upright face in silence.
        let bold = faces[1]
            .map(|(_, file)| Tex::file(file))
            .unwrap_or_else(|| upright.clone());
        if faces[2].is_none() {
            options.push(&tex![
                ",ItalicFont=",
                &upright,
                ",ItalicFeatures={FakeSlant=0.2}"
            ]);
        }
        if faces[3].is_none() {
            options.push(&tex![
                ",BoldItalicFont=",
                &bold,
                ",BoldItalicFeatures={FakeSlant=0.2}"
            ]);
        }
        out.push(&tex![
            "\\ksavfontfile{",
            text(family),
            "}{",
            &upright,
            "}{",
            &options,
            "}\n"
        ]);
    }
    out.into_string()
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
    // The Lua sandbox the job's `ksav.sty` runs with `dofile` (#292). An image
    // or font written under this name replaces it, and the document's own Lua
    // then runs unconfined.
    "ksav-sandbox.lua",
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
    let plain = plain_name;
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
pub fn length(m: Measure) -> Option<Tex> {
    Tex::length(m, "\\linewidth")
}

/// The `\ksavlook` lines, as `ksav.sty`'s keys take them.
#[must_use]
pub fn looks() -> &'static Tex {
    static LOOKS: std::sync::OnceLock<Tex> = std::sync::OnceLock::new();
    LOOKS.get_or_init(|| paint::looks(&FORMS))
}

/// A colour as `\definecolor` takes it: a model and a value.
fn colour(c: &Colour) -> Tex {
    tex!["{HTML}{", text(&c.hex), "}"]
}

/// The values LaTeX writes in a form of its own.
const FORMS: Forms = Forms {
    length,
    text,
    colour,
};
