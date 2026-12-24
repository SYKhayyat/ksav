//! What each engine does with each thing a document can say (`BACKENDS.md` §2).
//!
//! One table, [`support`], keyed by engine and [`Feature`]. A feature is a
//! piece of the model's own vocabulary: a node kind, a mark, a list kind, a
//! placement, an escape block's engine. Each engine prints it as asked
//! ([`Support::Native`]), prints it differently and says how
//! ([`Support::Approximate`]), or cannot print it ([`Support::Refused`]).
//!
//! [`Report`] is the table read over one document: every use of a feature the
//! engine does not print natively, with where it is. It is what the
//! compatibility report in the document settings shows, and what `ksav report`
//! prints.
//!
//! # Holding the table to the emitters
//!
//! Only the Typst emitter exists so far, and `tests/capability.rs` holds it to
//! the Typst column: every template's features are native on Typst except
//! another engine's escape blocks, which print nothing. The LaTeX and ConTeXt
//! columns are what the spike (`decisions/2026-11-30-backends-spike.md`)
//! established and what steps 3 and 8 build against; each emitter's test holds
//! it to its column when it lands.

use super::{
    BlockKind, Engine, Flow, Inline, ListEntry, ListKind, Mark, Placement, RawWhy, Span, Unit,
    Value,
};

/// One thing a document can ask an engine for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Feature {
    Paragraph,
    Heading,
    Contents,
    Index,
    List(ListKind),
    Table,
    Mark(Mark),
    /// A typed quotation mark, shaped by the language.
    Quote,
    Note,
    /// A note written inside another note's text.
    NestedNote,
    /// A channel declared with this placement, or with none (the default).
    Channel(Option<Placement>),
    /// A region declared with this placement, or with none.
    Region(Option<Placement>),
    /// Two texts kept in step, in this layout and by this anchoring (#277).
    Parallel {
        layout: super::ParallelLayout,
        anchoring: super::ParallelAnchoring,
    },
    /// A channel set in this many columns (`טורים`).
    NoteColumns(i64),
    /// A setting of a channel, by its Hebrew name: one of the prelude's
    /// `_ch_own`, other than `טורים`, which is [`Feature::NoteColumns`].
    ChannelOption(&'static str),
    /// One part of what heads a channel's entries (`ראש`), by its Hebrew
    /// name, and whether the channel's notes are collected (kept for a
    /// region) or set at the page foot.
    EntryHead {
        part: &'static str,
        kept: bool,
    },
    ShowRegion,
    Anchor,
    Reference,
    Image,
    /// A named setting on one of these that only Typst reads.
    Setting(On),
    /// An escape block of this engine's source.
    Foreign(Engine),
    /// A command of the vocabulary with no node of its own, by its Hebrew name.
    Command(&'static str),
    /// How a call to a command is written: its count of positional arguments,
    /// and whether it names any. An engine's body for the command takes one
    /// shape; a call of another is not one it can pass on.
    Signature {
        command: &'static str,
        positional: usize,
        named: bool,
        /// Bit `i` is set when positional argument `i` is a list or a map.
        lists: u32,
        maps: u32,
    },
    /// A call whose body the document gives itself: a command it defines
    /// (`#let`), or one of the vocabulary whose body it replaces. Each
    /// engine prints it through the body the document gives that engine:
    /// LaTeX's is the `\ksavdefine` in one of its `#לטך` blocks, ConTeXt's
    /// the `\ksavdefine` in one of its `#קונטקסט` blocks, if any.
    Own {
        /// The vocabulary command this call is, when the document replaced
        /// its body; `None` for a command the document defined itself.
        vocab: Option<&'static str>,
        latex: Option<super::latex::Body>,
        context: Option<super::latex::Body>,
        positional: usize,
        named: bool,
        lists: u32,
        maps: u32,
    },
    /// An argument value of this shape, in a call.
    Argument(ArgShape),
    /// A knee whose neighbour sits in the middle of the measure, with the text
    /// down both sides of it (#65): `#ברך(…, מיקום: "מרכז")`. The edge knee is
    /// [`Feature::Command`].
    CentralKnee,
    /// A table cell spanning several columns (`#מיזוג`).
    TableSpan,
    /// Typst the model could not type.
    TypstSource,
}

/// What a [`Feature::Setting`] is written on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum On {
    Heading,
    List,
    Table,
    Mark,
    Note,
    Image,
    /// A setting on a region declaration (`#אזור`).
    Region,
}

impl On {
    fn name(self) -> &'static str {
        match self {
            On::Heading => "heading",
            On::List => "list",
            On::Table => "table",
            On::Mark => "mark",
            On::Note => "note",
            On::Image => "image",
            On::Region => "region",
        }
    }
}

/// The argument values not every engine has a way to write.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ArgShape {
    /// `(a, b)`
    List,
    /// `(k: v)`
    Map,
    /// `1fr`: a share of what is left, which only a layout that shares has.
    Fraction,
    /// `90deg`
    Angle,
}

/// What an engine does with a [`Feature`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    /// Printed as asked.
    Native,
    /// Printed differently: the sentence says how.
    Approximate(&'static str),
    /// Cannot be printed: the sentence says why. Whether the document then
    /// stops or leaves it out and lists it is the writer's choice (Q2).
    Refused(&'static str),
}

impl Support {
    #[must_use]
    pub fn is_native(self) -> bool {
        self == Support::Native
    }
}

/// The table.
#[must_use]
pub fn support(engine: Engine, feature: Feature) -> Support {
    use Engine::{Context, Latex, Typst};
    use Feature as F;
    use Support::{Approximate, Native, Refused};
    match (engine, feature) {
        (_, F::Foreign(e)) if e == engine => Native,
        (_, F::Foreign(Latex)) => Refused("LaTeX source: only LaTeX prints it"),
        (_, F::Foreign(Context)) => Refused("ConTeXt source: only ConTeXt prints it"),
        // Unreachable through a document: Typst has no escape block, because
        // Typst in a body is the body. Kept total for the table's sake.
        (_, F::Foreign(Typst)) => Refused("Typst source: only Typst prints it"),

        // A central block with the text down both sides (#65). Typst measures
        // the two cuts, `_ct_fit` twice. wrapfig and `\starthanging` each put
        // the neighbour at one edge and nothing beside it, so the two TeX
        // engines refuse the central knee rather than set the edge knee under
        // the wrong name.
        (Latex, F::CentralKnee) => Refused(
            "a central block with the text down both sides is not set in LaTeX: \
             wrapfig places the neighbour at one edge, and the route is cutwin's \
             opencutcenter, which ksav.sty does not load (#65)",
        ),
        (Context, F::CentralKnee) => Refused(
            "a central block with the text down both sides is not set in ConTeXt: \
             its hanging indent is one-sided, and a middle span is a page of columns, \
             not a knee (#65)",
        ),
        // A merged cell is a model feature of its own: LaTeX writes
        // `\multicolumn` and Typst a colspan cell; ConTeXt's tabulate carries
        // no column span here, so the cell is set in one column and the report
        // says so rather than letting the merge vanish.
        (Context, F::TableSpan) => Refused(
            "a merged table cell is not set in ConTeXt: its tabulate has no \
             column span, so the cell is set in one column",
        ),

        // reledpar prints paired texts chunk by chunk on facing pages or
        // columns (#277). Typst and ConTeXt set the two flows beside each
        // other without keeping their chunks together.
        (Latex, F::Parallel { .. }) => Native,
        (Typst, F::Parallel { .. }) => {
            Approximate("the two texts are set side by side, with no chunk synchronisation")
        }
        (Context, F::Parallel { .. }) => Approximate(
            "the two texts are set side by side in a two-column table, one row per chunk: \
             a pair breaks across pages, a note in a chunk is set at the foot of the page \
             where that chunk ends (a note in a chunk that crosses a page waits for that \
             chunk's last page), a heading inside a chunk is set as plain bold text, and \
             there is no chunk synchronisation across pages",
        ),

        (Typst, _) => Native,

        // Each engine prints a command through a body of its own for it
        // (`BACKENDS.md` §6, step 5): LaTeX's are the `\ksavdefine`s in
        // ksav.sty, ConTeXt's the `\ksavdefine` lines in ksav-env.tex.
        // The writers follow the heading settings themselves.
        (_, F::Command(c) | F::Signature { command: c, .. }) if super::heading::is_settings(c) => {
            Native
        }
        // A formula is written in Typst's own math notation. The TeX bodies
        // print the argument as text, which is not the formula the writer
        // asked for: say so rather than flattening it in silence.
        (Latex, F::Command("נוסחה" | "נוסחה_בשורה")) => Approximate(
            "a formula is written in Typst's math notation, which LaTeX does not read: \
             its source is set as text",
        ),
        (Context, F::Command("נוסחה" | "נוסחה_בשורה")) => Approximate(
            "a formula is written in Typst's math notation, which ConTeXt does not read: \
             its source is set as text",
        ),
        (Latex, F::Command(c)) if super::latex::body(c).is_some() => Native,
        (Latex, F::Command(_)) => Refused("no LaTeX body for this command yet"),
        (Context, F::Command(c)) if super::context::body(c).is_some() => Native,
        (Context, F::Command(_)) => Refused("no ConTeXt body for this command yet"),
        // A command with no body is refused as a command, once.
        (
            Latex,
            F::Signature {
                command,
                positional,
                named,
                lists,
                maps,
            },
        ) => match super::latex::body(command) {
            Some(b) if b.positional != positional => {
                Refused("its LaTeX body takes another number of arguments")
            }
            Some(b) if named && !b.named => Refused("its LaTeX body takes no named arguments"),
            Some(b) if !b.takes(lists, maps) => {
                Refused("its LaTeX body takes another shape of positional argument")
            }
            _ => Native,
        },
        (
            Context,
            F::Signature {
                command,
                positional,
                named,
                lists,
                maps,
            },
        ) => match super::context::body(command) {
            Some(b) if b.positional != positional => {
                Refused("its ConTeXt body takes another number of arguments")
            }
            Some(b) if named && !b.named => {
                Refused("its ConTeXt body takes no named arguments")
            }
            Some(b) if !b.takes(lists, maps) => {
                Refused("its ConTeXt body takes another shape of positional argument")
            }
            _ => Native,
        },
        (
            Latex,
            F::Own {
                vocab,
                latex,
                positional,
                named,
                lists,
                maps,
                ..
            },
        ) => {
            let body = latex.or_else(|| vocab.and_then(super::latex::body));
            match body {
                None if vocab.is_some() => Refused("no LaTeX body for this command yet"),
                None => Refused(
                    "no LaTeX body for this command of the document's; give it one with \\ksavdefine in a #לטך block",
                ),
                Some(b) if b.positional != positional => {
                    Refused("the document's LaTeX body for it takes another number of arguments")
                }
                Some(b) if named && !b.named => {
                    Refused("the document's LaTeX body for it takes no named arguments")
                }
                Some(b) if !b.takes(lists, maps) => {
                    Refused("the document's LaTeX body for it takes another shape of positional argument")
                }
                Some(_) => Native,
            }
        }
        (
            Context,
            F::Own {
                vocab,
                context,
                positional,
                named,
                lists,
                maps,
                ..
            },
        ) => {
            let body = context.or_else(|| vocab.and_then(super::context::body));
            match body {
                None if vocab.is_some() => Refused("no ConTeXt body for this command yet"),
                None => Refused("no ConTeXt body for this command of the document's"),
                Some(b) if b.positional != positional => {
                    Refused("its ConTeXt body takes another number of arguments")
                }
                Some(b) if named && !b.named => {
                    Refused("its ConTeXt body takes no named arguments")
                }
                Some(b) if !b.takes(lists, maps) => {
                    Refused("its ConTeXt body takes another shape of positional argument")
                }
                Some(_) => Native,
            }
        }
        (_, F::Argument(ArgShape::List | ArgShape::Map)) => Native,
        (_, F::Argument(ArgShape::Fraction)) => {
            Refused("a fraction of the free space has no TeX form as an argument")
        }
        (_, F::Argument(ArgShape::Angle)) => Refused("an angle has no TeX form as an argument"),

        (_, F::TypstSource) => Refused("Typst source the model could not read as a Ksav command"),

        (_, F::Channel(Some(Placement::Top)) | F::Region(Some(Placement::Top))) => {
            Approximate("a band above the text is set at the page foot, as a series of its own")
        }
        (
            Latex,
            F::Channel(Some(
                Placement::Side
                | Placement::Outside
                | Placement::Inside
                | Placement::Right
                | Placement::Left,
            )),
        ) => Native,
        (
            _,
            F::Channel(Some(
                Placement::Side
                | Placement::Outside
                | Placement::Inside
                | Placement::Right
                | Placement::Left,
            )),
        ) => Approximate("set at the page foot, as a series of its own, for now (#269)"),
        // A stream in the page body — a column beside the text (#79) or a band
        // under it (#43) — is laid out as a document of its own and composited
        // page by page, which is the Typst engine's (`bodystream`). Neither TeX
        // engine has that compositor: its notes print at the page foot as a
        // series of its own, one column, and are not divided off the sheet.
        (Latex | Context, F::Channel(Some(Placement::Body))) => Approximate(
            "a stream in the page body — a column beside the text or a band under it — is \
             set at the page foot, as a series of its own (#79, #43)",
        ),
        // reledmac arranges a familiar series as `normal`, `twocol`,
        // `threecol` or `paragraph` (`BACKENDS.md` §5, step 6).
        (Latex, F::NoteColumns(1..=3)) => Native,
        (Latex, F::NoteColumns(_)) => {
            Approximate("reledmac sets a series in at most three columns: it is set in three")
        }
        (Latex, F::ChannelOption("כותרת")) => Native,
        (Latex, F::ChannelOption("גלישה")) => Approximate(
            "only the run-in move reaches LaTeX, as reledmac's paragraph arrangement, \
             and it applies to every page rather than only to a full one",
        ),
        (Latex, F::EntryHead { part: "מספר", .. }) => Native,
        (Latex, F::EntryHead { part: "ציטוט", kept: true }) => Native,
        (Latex, F::EntryHead { part: "ציטוט" | "שורה", kept: false }) => Native,
        (Latex, F::EntryHead { part: "תווית", .. }) => {
            Approximate("a channel's label is not printed in LaTeX yet")
        }
        (Latex, F::EntryHead { kept: true, .. }) => {
            Approximate("collected notes in LaTeX are headed by their number only")
        }
        (Latex, F::EntryHead { .. }) => Approximate(
            "an entry at the page foot is addressed by line or quotation in LaTeX, not by page, daf or siman",
        ),
        (Latex, F::ChannelOption(_)) => Approximate("this channel setting is not passed to LaTeX yet"),
        // A ConTeXt note series takes any number of columns (`n=`), and runs
        // in with `paragraph=yes` (`BACKENDS.md` §9 step 8).
        (Context, F::NoteColumns(_)) => Native,
        (Context, F::ChannelOption("גלישה")) => Approximate(
            "only the run-in move reaches ConTeXt, as the series' paragraph setting, \
             and it applies to every page rather than only to a full one",
        ),
        (Context, F::ChannelOption("כותרת")) => Native,
        (Context, F::EntryHead { part: "מספר", .. }) => Native,
        (Context, F::EntryHead { part: "ציטוט", kept: true }) => Native,
        (Context, F::EntryHead { kept: true, .. }) => {
            Approximate("collected notes in ConTeXt are headed by their number only")
        }
        (Context, F::EntryHead { part: "ציטוט", .. }) => Approximate(
            "ConTeXt sets a critical note as a marked, numbered note, its quotation leading the text",
        ),
        (Context, F::EntryHead { .. }) => Approximate(
            "ConTeXt sets a critical note as a marked, numbered note: it is not addressed by line, page, daf or siman",
        ),
        (Context, F::ChannelOption(_)) => {
            Approximate("this channel setting is not passed to ConTeXt yet")
        }
        (Latex, F::Setting(_)) => Approximate("this setting is not passed to LaTeX yet"),
        (Context, F::Setting(_)) => Approximate("this setting is not passed to ConTeXt yet"),
        (_, F::Region(_)) => Approximate(
            "its notes are collected and printed where it is shown, not in a frame of its own",
        ),
        (Latex | Context, _) => Native,
    }
}

impl Feature {
    /// What a command of the vocabulary asks for, by how the model reads it.
    #[must_use]
    pub fn of_entry(hebrew: &'static str, entry: super::vocab::Entry) -> Feature {
        use super::vocab::Entry as E;
        match entry {
            E::Mark(m) => Feature::Mark(m),
            E::Heading(_) => Feature::Heading,
            E::Contents => Feature::Contents,
            E::TopicsIndex | E::SourcesIndex | E::MarkList | E::PlacesIndex => Feature::Index,
            E::List(k) => Feature::List(k),
            E::Table => Feature::Table,
            E::Note | E::NoteIn(_) | E::NoteTier(_) | E::TierNote | E::StreamNote => Feature::Note,
            E::Channel => Feature::Channel(None),
            E::Region => Feature::Region(None),
            E::ShowRegion => Feature::ShowRegion,
            E::Anchor | E::ChunkAnchor => Feature::Anchor,
            E::Parallel => Feature::Parallel {
                layout: super::ParallelLayout::Pages,
                anchoring: super::ParallelAnchoring::Blocks,
            },
            E::Reference => Feature::Reference,
            E::Image => Feature::Image,
            E::Foreign(e) => Feature::Foreign(e),
            E::Call => Feature::Command(hebrew),
        }
    }
}

/// A palette command an engine does not print as asked: what the editor's
/// completion and palette show beside it when the document is set by that
/// engine, read from the table so they cannot disagree with a build.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct CommandSupport {
    /// The command's Hebrew name.
    pub command: &'static str,
    pub engine: Engine,
    /// `"refused"` or `"approximate"`, as a build's report says it.
    pub kind: &'static str,
    pub why: &'static str,
}

/// Every palette command on every engine, where it is not native. A command
/// the model does not read is Typst source to every other engine.
#[must_use]
pub fn command_support() -> Vec<CommandSupport> {
    let mut out = Vec::new();
    for command in crate::commands::COMMANDS {
        let feature = super::vocab::spelled(command.he).map_or(Feature::TypstSource, |s| {
            Feature::of_entry(s.hebrew, s.entry)
        });
        for &engine in Engine::ALL {
            let (kind, why) = match support(engine, feature) {
                Support::Native => continue,
                Support::Approximate(why) => ("approximate", why),
                Support::Refused(why) => ("refused", why),
            };
            out.push(CommandSupport {
                command: command.he,
                engine,
                kind,
                why,
            });
        }
    }
    out
}

/// One feature used where an engine does not print it natively.
#[derive(Debug, Clone, PartialEq)]
pub struct Gap {
    pub feature: Feature,
    pub support: Support,
    /// The top-level block it is in. Inline nodes carry no span of their own.
    pub span: Span,
    /// What it is, when the feature alone does not say: the command an
    /// unread call is to, or the kind of Typst code.
    pub detail: Option<String>,
}

/// A document's features, read against one engine.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub engine: Engine,
    pub gaps: Vec<Gap>,
}

impl Report {
    #[must_use]
    pub fn of(body: &Flow, engine: Engine) -> Report {
        let mut gaps = Vec::new();
        for (feature, span, detail) in uses(body) {
            let support = support(engine, feature);
            if !support.is_native() {
                gaps.push(Gap {
                    feature,
                    support,
                    span,
                    detail,
                });
            }
        }
        Report { engine, gaps }
    }

    /// Does the engine print everything the document asks for, as asked?
    #[must_use]
    pub fn is_clean(&self) -> bool {
        self.gaps.is_empty()
    }

    pub fn refused(&self) -> impl Iterator<Item = &Gap> {
        self.gaps
            .iter()
            .filter(|g| matches!(g.support, Support::Refused(_)))
    }
}

/// The engines that refuse nothing in this document. Approximations do not
/// make a document unportable; they are listed, not refused.
#[must_use]
pub fn portable(body: &Flow) -> Vec<Engine> {
    let used = uses(body);
    Engine::ALL
        .iter()
        .copied()
        .filter(|&e| {
            used.iter()
                .all(|(f, _, _)| !matches!(support(e, *f), Support::Refused(_)))
        })
        .collect()
}

/// Every feature a body uses, in order, with the top-level block it is in.
#[must_use]
pub fn uses(body: &Flow) -> Vec<(Feature, Span, Option<String>)> {
    let own = own_bodies(body);
    walk(body, &own).out
}

/// The bodies a document gives commands for engines other than Typst.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OwnBodies {
    /// Every LaTeX escape block that declares a body (`\ksavdefine{…}`), in
    /// order. The LaTeX writer moves them into the preamble, so a body is
    /// declared before any call to it.
    pub latex_sources: Vec<String>,
    /// The bodies they declare, by command name. A later one wins, as in TeX.
    pub latex: std::collections::BTreeMap<String, super::latex::Body>,
    /// Every ConTeXt escape block that declares a body (`\ksavdefine{…}`), in
    /// order, for the same reason.
    pub context_sources: Vec<String>,
    /// The ConTeXt bodies they declare, by command name.
    pub context: std::collections::BTreeMap<String, super::latex::Body>,
}

/// What [`OwnBodies`] a document declares.
#[must_use]
pub fn own_bodies(body: &Flow) -> OwnBodies {
    let empty = OwnBodies::default();
    let found = walk(body, &empty);
    let mut out = OwnBodies {
        latex_sources: found.latex,
        context_sources: found.context,
        ..OwnBodies::default()
    };
    out.latex_sources.retain(|s| super::latex::declares(s));
    for source in &out.latex_sources {
        for (name, b) in super::latex::declared(source) {
            out.latex.insert(name.to_string(), b);
        }
    }
    out.context_sources.retain(|s| super::context::declares(s));
    for source in &out.context_sources {
        for (name, b) in super::context::declared(source) {
            out.context.insert(name.to_string(), b);
        }
    }
    out
}

fn walk<'a>(body: &Flow, own: &'a OwnBodies) -> Walk<'a> {
    let mut walk = Walk {
        out: Vec::new(),
        span: Span::default(),
        notes: 0,
        own,
        latex: Vec::new(),
        context: Vec::new(),
    };
    for block in &body.blocks {
        walk.span = block.span;
        walk.block(&block.kind);
    }
    walk
}

struct Walk<'a> {
    out: Vec<(Feature, Span, Option<String>)>,
    span: Span,
    /// How many notes deep the walk is.
    notes: usize,
    /// The document's own bodies.
    own: &'a OwnBodies,
    /// The source of every LaTeX escape block, in order.
    latex: Vec<String>,
    /// The source of every ConTeXt escape block, in order.
    context: Vec<String>,
}

impl Walk<'_> {
    fn add(&mut self, feature: Feature, detail: Option<String>) {
        self.out.push((feature, self.span, detail));
    }

    fn flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            self.block(&block.kind);
        }
    }

    fn block(&mut self, kind: &BlockKind) {
        match kind {
            BlockKind::Paragraph(inlines) => {
                self.add(Feature::Paragraph, None);
                self.inlines(inlines);
            }
            BlockKind::Heading(h) => {
                self.add(Feature::Heading, None);
                self.settings_but(On::Heading, &h.options, super::heading::reads);
                self.inlines(&h.body);
            }
            BlockKind::Contents(c) => {
                self.add(Feature::Contents, None);
                for opt in &c.options {
                    self.value(&opt.value);
                }
            }
            BlockKind::Index(i) => {
                self.add(Feature::Index, None);
                for opt in &i.options {
                    self.value(&opt.value);
                }
            }
            BlockKind::List(l) => {
                self.add(Feature::List(l.kind), None);
                self.settings(On::List, &l.options);
                for entry in &l.items {
                    match entry {
                        ListEntry::Item(item) => self.flow(item),
                        ListEntry::Other(inline) => self.inlines(std::slice::from_ref(inline)),
                    }
                }
            }
            BlockKind::Table(t) => {
                self.add(Feature::Table, None);
                self.settings(On::Table, &t.options);
                for row in &t.rows {
                    for cell in row {
                        if cell.span > 1 {
                            self.add(Feature::TableSpan, None);
                        }
                        self.flow(&cell.body);
                    }
                }
            }
            BlockKind::Channel(d) => {
                self.add(Feature::Channel(d.placement), Some(d.name.clone()));
                if d.height.is_some() {
                    self.add(Feature::ChannelOption("גובה"), Some(d.name.clone()));
                }
                for opt in &d.options {
                    if opt.name == "ראש" {
                        let kept = d.region.is_some()
                            || d.placement.is_some_and(|p| {
                                matches!(
                                    p,
                                    Placement::SectionEnd
                                        | Placement::DocumentEnd
                                        | Placement::File
                                )
                            });
                        for part in entry_head(&opt.value) {
                            self.add(Feature::EntryHead { part, kept }, Some(d.name.clone()));
                        }
                        continue;
                    }
                    if let Some(f) = channel_setting(opt) {
                        self.add(f, Some(d.name.clone()));
                    }
                }
                self.options(&d.options);
            }
            BlockKind::Region(d) => {
                self.add(Feature::Region(d.placement), Some(d.name.clone()));
                if d.height.is_some() {
                    self.add(Feature::Setting(On::Region), Some("גובה".to_string()));
                }
                // `כותרת` is printed where the region is shown; every other
                // setting of a region is one the TeX writers do not pass on.
                self.settings_but(On::Region, &d.options, |o| o.name == "כותרת");
            }
            BlockKind::ShowRegion(s) => {
                self.add(Feature::ShowRegion, Some(s.name.clone()));
                self.options(&s.options);
            }
            // A definition prints nothing; its calls are what each engine
            // needs a body for.
            BlockKind::Define(d) => {
                for p in &d.params {
                    if let super::Param::Named {
                        default: Some(v), ..
                    } = p
                    {
                        self.value(v);
                    }
                }
            }
            BlockKind::Anchor(a) => self.add(Feature::Anchor, Some(a.name.clone())),
            BlockKind::Parallel(p) => {
                self.add(
                    Feature::Parallel {
                        layout: p.layout,
                        anchoring: p.anchoring,
                    },
                    p.other.clone(),
                );
                for flow in [&p.left, &p.right].into_iter().flatten() {
                    self.flow(flow);
                }
                self.options(&p.options);
            }
            BlockKind::Raw(raw) => self.add(Feature::TypstSource, Some(describe(&raw.why))),
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for inline in inlines {
            match inline {
                Inline::Text(_) | Inline::Space | Inline::Comment(_) => {}
                Inline::Quote { .. } => self.add(Feature::Quote, None),
                Inline::Marked(m) => {
                    self.add(Feature::Mark(m.mark), None);
                    // A highlight's colour reaches every engine.
                    let painted = m.mark == Mark::Highlight;
                    self.settings_but(On::Mark, &m.options, |o| {
                        painted && o.name == "צבע" && matches!(o.value, Value::Colour(_))
                    });
                    self.inlines(&m.body);
                }
                Inline::Note(n) => {
                    let nested = self.notes > 0;
                    self.add(
                        if nested {
                            Feature::NestedNote
                        } else {
                            Feature::Note
                        },
                        None,
                    );
                    // The quotation is what heads a critical note.
                    self.settings_but(On::Note, &n.options, |o| {
                        o.name == "ציטוט" && matches!(o.value, Value::Str(_))
                    });
                    self.notes += 1;
                    self.flow(&n.body);
                    self.notes -= 1;
                }
                Inline::Anchor(a) => self.add(Feature::Anchor, Some(a.name.clone())),
                Inline::Reference(r) => self.add(Feature::Reference, Some(r.name.clone())),
                Inline::Image(i) => {
                    self.add(Feature::Image, Some(i.asset.clone()));
                    self.settings_but(On::Image, &i.options, image_setting);
                }
                Inline::Foreign(f) => {
                    if f.engine == Engine::Latex {
                        self.latex.push(f.source.clone());
                    } else if f.engine == Engine::Context {
                        self.context.push(f.source.clone());
                    }
                    self.add(Feature::Foreign(f.engine), None);
                }
                Inline::Call(c) => {
                    let (positional, named) = c
                        .args
                        .as_ref()
                        .map_or((0, false), |a| (a.positional.len(), !a.named.is_empty()));
                    let (lists, maps) = c
                        .args
                        .as_ref()
                        .map_or((0, 0), |a| positional_shapes(&a.positional));
                    for feature in call_features(c, self.own, positional, named, lists, maps) {
                        self.add(feature, Some(format!("#{}", c.command.name())));
                    }
                    let settings = matches!(&c.command, super::Command::Vocab(name)
                        if super::heading::is_settings(name)
                            && !self.own.latex.contains_key(*name)
                            && !self.own.context.contains_key(*name));
                    if let Some(args) = &c.args {
                        if settings {
                            self.settings_but(On::Heading, &args.named, super::heading::reads);
                            continue;
                        }
                        let values = args
                            .positional
                            .iter()
                            .chain(args.named.iter().map(|o| &o.value));
                        for v in values {
                            self.argument(c.command.name(), v);
                            self.value(v);
                        }
                    }
                }
                Inline::Raw(raw) => self.add(Feature::TypstSource, Some(describe(&raw.why))),
            }
        }
    }

    /// The shape of one argument of a call, when not every engine writes it.
    fn argument(&mut self, command: &str, value: &Value) {
        if let Some(shape) = arg_shape(value) {
            self.add(Feature::Argument(shape), Some(format!("#{command}")));
        }
    }

    /// The settings on one node, none of which a TeX engine reads.
    fn settings(&mut self, on: On, options: &[super::Opt]) {
        self.settings_but(on, options, |_| false);
    }

    /// The settings on one node, but for those every engine reads.
    fn settings_but(&mut self, on: On, options: &[super::Opt], read: impl Fn(&super::Opt) -> bool) {
        for opt in options.iter().filter(|o| !read(o)) {
            self.add(Feature::Setting(on), Some(opt.name.clone()));
        }
        self.options(options);
    }

    fn options(&mut self, options: &[super::Opt]) {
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

/// What one option of a channel asks of an engine. `None` for a name the
/// prelude does not take: Typst refuses that one itself.
#[must_use]
pub fn channel_setting(opt: &super::Opt) -> Option<Feature> {
    match (opt.name.as_str(), &opt.value) {
        ("טורים", Value::Int(n)) => Some(Feature::NoteColumns(*n)),
        ("טורים", Value::Auto | Value::None) => None,
        (name, _) => channel_options()
            .iter()
            .find(|o| **o == name)
            .map(|o| Feature::ChannelOption(o)),
    }
}

/// Whether every engine reads this setting of a picture: one of the look's
/// knobs or the caption, with a value the TeX macros take.
fn image_setting(opt: &super::Opt) -> bool {
    static KNOBS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    let knobs = KNOBS.get_or_init(|| {
        let mut knobs = prelude_strings("_mk_knobs");
        knobs.extend(prelude_strings("_mk_block_knobs"));
        knobs.push("כיתוב".to_owned());
        knobs
    });
    knobs.contains(&opt.name)
        && !matches!(
            opt.value,
            Value::Int(_) | Value::Float(_) | Value::List(_) | Value::Map(_)
        )
        && arg_shape(&opt.value).is_none()
}

/// The settings a channel takes: the prelude's `_ch_own`, read off its source
/// so the two cannot drift.
#[must_use]
pub fn channel_options() -> &'static [String] {
    static OWN: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    OWN.get_or_init(|| prelude_strings("_ch_own"))
}

/// What may head a channel's entries: the prelude's `_eh_parts` and the
/// addresses in `_xa_kinds`.
#[must_use]
pub fn entry_head_parts() -> &'static [String] {
    static PARTS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    PARTS.get_or_init(|| {
        let mut parts = prelude_strings("_eh_parts");
        parts.extend(prelude_strings("_xa_kinds"));
        parts
    })
}

/// The parts a `ראש` value names, in order: one name or a list of them. A
/// name the prelude does not take is left out; Typst refuses it itself.
#[must_use]
pub fn entry_head(value: &Value) -> Vec<&'static str> {
    let names: Vec<&str> = match value {
        Value::Str(s) => vec![s.as_str()],
        Value::List(items) => items
            .iter()
            .filter_map(|v| match v {
                Value::Str(s) => Some(s.as_str()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    names
        .into_iter()
        .filter_map(|n| entry_head_parts().iter().find(|p| *p == n))
        .map(String::as_str)
        .collect()
}

/// A top-level `#let name = ("…", …)` of the prelude, as its strings.
fn prelude_strings(name: &str) -> Vec<String> {
    use typst::syntax::ast;
    let root = crate::lang::prelude::prelude_source().root();
    let Some(markup) = root.cast::<ast::Markup>() else {
        return Vec::new();
    };
    markup
        .exprs()
        .find_map(|expr| match expr {
            ast::Expr::LetBinding(b) => match (b.kind(), b.init()) {
                (
                    ast::LetBindingKind::Normal(ast::Pattern::Normal(ast::Expr::Ident(id))),
                    Some(ast::Expr::Array(items)),
                ) if id.as_str() == name => Some(
                    items
                        .items()
                        .filter_map(|item| match item {
                            ast::ArrayItem::Pos(ast::Expr::Str(s)) => Some(s.get().to_string()),
                            _ => None,
                        })
                        .collect(),
                ),
                _ => None,
            },
            _ => None,
        })
        .unwrap_or_default()
}

/// What a piece of unread Typst is, in a few words.
#[must_use]
pub fn describe(why: &RawWhy) -> String {
    match why {
        RawWhy::Markup(what) => format!("Typst markup: {what}"),
        RawWhy::Code(what) => format!("Typst code: {what}"),
        RawWhy::Command(name) => format!("#{name}, a command the model does not read yet"),
        RawWhy::Rebound(name) => format!("#{name}, redefined in this document"),
        RawWhy::Argument { command, what } => format!("#{command}: {what}"),
        RawWhy::Syntax => "a body Typst cannot parse".to_string(),
        RawWhy::Measured => "a body the engine measures as written".to_string(),
    }
}

impl std::fmt::Display for Feature {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Feature::Paragraph => write!(f, "paragraph"),
            Feature::Heading => write!(f, "heading"),
            Feature::Contents => write!(f, "table of contents"),
            Feature::Index => write!(f, "index"),
            Feature::List(k) => write!(f, "list (#{})", k.command()),
            Feature::Table => write!(f, "table"),
            Feature::TableSpan => write!(f, "a merged table cell"),
            Feature::Mark(m) => match m.delimiter() {
                Some(d) => write!(f, "{d}{}{d}", m.command()),
                None => write!(f, "#{}", m.command()),
            },
            Feature::Quote => write!(f, "quotation mark"),
            Feature::Note => write!(f, "note"),
            Feature::NestedNote => write!(f, "note inside a note"),
            Feature::Channel(None) => write!(f, "channel"),
            Feature::Channel(Some(p)) => write!(f, "channel placed {}", p.hebrew()),
            Feature::NoteColumns(n) => write!(f, "channel in {n} columns"),
            Feature::ChannelOption(name) => write!(f, "channel setting {name}"),
            Feature::EntryHead { part, kept: false } => write!(f, "entry head {part}"),
            Feature::EntryHead { part, kept: true } => {
                write!(f, "entry head {part} in collected notes")
            }
            Feature::Region(None) => write!(f, "region"),
            Feature::Region(Some(p)) => write!(f, "region placed {}", p.hebrew()),
            Feature::ShowRegion => write!(f, "region shown"),
            Feature::Parallel { layout, anchoring } => write!(
                f,
                "parallel texts ({} layout, {} anchoring)",
                layout.hebrew(),
                anchoring.hebrew()
            ),
            Feature::Anchor => write!(f, "anchor"),
            Feature::Reference => write!(f, "reference"),
            Feature::Image => write!(f, "image"),
            Feature::Setting(on) => write!(f, "{} setting", on.name()),
            Feature::Foreign(e) => write!(f, "{} escape block", e.name()),
            Feature::Command(name) => write!(f, "#{name}"),
            Feature::Signature {
                command,
                positional,
                named,
                ..
            } => {
                write!(f, "#{command} with {positional} positional argument")?;
                if *positional != 1 {
                    write!(f, "s")?;
                }
                if *named {
                    write!(f, " and named ones")?;
                }
                Ok(())
            }
            Feature::Own { .. } => write!(f, "the document's own command"),
            Feature::Argument(ArgShape::List) => write!(f, "a list argument"),
            Feature::Argument(ArgShape::Map) => write!(f, "a dictionary argument"),
            Feature::Argument(ArgShape::Fraction) => write!(f, "a fraction argument"),
            Feature::Argument(ArgShape::Angle) => write!(f, "an angle argument"),
            Feature::CentralKnee => write!(f, "#ברך with a central block"),
            Feature::TypstSource => write!(f, "Typst source"),
        }
    }
}

/// What a call asks of an engine, before its arguments: a vocabulary command
/// and its signature, or a body the document gives it ([`Feature::Own`]).
#[must_use]
pub fn call_features(
    c: &super::Call,
    own: &OwnBodies,
    positional: usize,
    named: bool,
    lists: u32,
    maps: u32,
) -> Vec<Feature> {
    match &c.command {
        super::Command::Vocab(name)
            if !own.latex.contains_key(*name) && !own.context.contains_key(*name) =>
        {
            let mut out = vec![
                Feature::Command(name),
                Feature::Signature {
                    command: name,
                    positional,
                    named,
                    lists,
                    maps,
                },
            ];
            if let Some(feature) = setting_feature(name, c.args.as_ref()) {
                out.push(feature);
            }
            out
        }
        super::Command::Vocab(name) => vec![Feature::Own {
            vocab: Some(name),
            latex: own.latex.get(*name).copied(),
            context: own.context.get(*name).copied(),
            positional,
            named,
            lists,
            maps,
        }],
        command => vec![Feature::Own {
            vocab: None,
            latex: own.latex.get(command.name()).copied(),
            context: own.context.get(command.name()).copied(),
            positional,
            named,
            lists,
            maps,
        }],
    }
}

/// The setting of a call that changes what an engine can do, by the command's
/// Hebrew name.
///
/// A knee's `מיקום` names where the neighbour sits: at the reading side's far
/// edge (`"צד"`, the default) or in the middle of the measure, which only
/// Typst sets (#65). The value is read in either language, because an English
/// document writes `placement: "center"` and the model sees the value as the
/// writer spelled it.
#[must_use]
pub fn setting_feature(command: &str, args: Option<&super::Args>) -> Option<Feature> {
    let args = args?;
    match command {
        "ברך" => args
            .named
            .iter()
            .find(|o| o.name == "מיקום")
            .and_then(|o| match &o.value {
                Value::Str(s) if matches!(s.as_str(), "מרכז" | "center" | "centre") => {
                    Some(Feature::CentralKnee)
                }
                _ => None,
            }),
        _ => None,
    }
}

/// The positional arguments' shapes as two bit masks, one for lists and one
/// for maps, as a body's spec states them.
#[must_use]
pub fn positional_shapes(values: &[Value]) -> (u32, u32) {
    let (mut lists, mut maps) = (0u32, 0u32);
    for (i, value) in values.iter().enumerate() {
        if i >= 32 {
            break;
        }
        match arg_shape(value) {
            Some(ArgShape::List) => lists |= 1 << i,
            Some(ArgShape::Map) => maps |= 1 << i,
            _ => {}
        }
    }
    (lists, maps)
}

/// The shape of an argument, when not every engine writes it.
#[must_use]
pub fn arg_shape(value: &Value) -> Option<ArgShape> {
    Some(match value {
        Value::List(_) => ArgShape::List,
        Value::Map(_) => ArgShape::Map,
        Value::Measure(m) if m.unit == Unit::Fraction => ArgShape::Fraction,
        Value::Measure(m) if matches!(m.unit, Unit::Deg | Unit::Rad) => ArgShape::Angle,
        _ => return None,
    })
}
