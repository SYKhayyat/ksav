//! Where a body's notes go, as both TeX writers read it: the channels it
//! declares, each with its series letter (`A` the default, then `B`…`Z` in
//! the order the body declares them), the regions notes are kept for, and
//! what heads a critical series' entries.

use super::capability;
use super::tex::{tex, Tex};
use super::{
    BlockKind, ChannelDecl, Flow, Inline, ListEntry, Note, Opt, Placement, RegionDecl, Value,
};

/// Whether a font family can be named in a TeX font map (#331): a name TeX
/// takes as a key, which the map looks up as written.
pub(super) fn family_name_ok(name: &str) -> bool {
    super::tex::key_ok(name)
}

/// Where a body's notes go: the channels it declares, each with its series
/// letter, and the regions its kept notes are printed in.
pub(super) struct Channels {
    pub(super) declared: Vec<(ChannelDecl, char)>,
    /// Channels notes name that the body never declared: each gets a series
    /// of its own, after the declared ones, so two streams never share a
    /// counter. The built-in tiers (`הערה_ב`…) and the shared spelling of the
    /// default (`הערה`) are part of this list's rule too.
    pub(super) implicit: Vec<(String, char)>,
    /// The regions the body declares with `#אזור`.
    pub(super) regions: Vec<RegionDecl>,
    /// The regions the body shows with `#הצג_אזור`. What is kept for one of
    /// them is printed there and not again at the end, as in Typst.
    pub(super) shown: Vec<String>,
    /// Every region a note is kept for, declared ones first, then in the
    /// order notes name them. Its index names it in TeX.
    pub(super) kept: Vec<String>,
    /// Every (region, series) a note is kept in.
    pub(super) bins: Vec<(usize, char)>,
    /// The bodies the document gives commands in its own LaTeX.
    pub(super) own: capability::OwnBodies,
}

impl Channels {
    pub(super) fn of(body: &Flow) -> Self {
        let mut declared = Vec::new();
        let mut regions = Vec::new();
        let mut shown = Vec::new();
        declarations(body, &mut declared, &mut regions, &mut shown);
        // Declared channels take B onward, in declaration order, as they
        // always have. The default channel is always series A, however it was
        // declared: `#ערוץ("הערה", …)` names the channel every plain `#הערה`
        // is already in, and must not make a second series of it. A channel a
        // note names without declaring it takes the next letter after those,
        // so a note in it counts on its own.
        let mut declared_out: Vec<(ChannelDecl, char)> = Vec::new();
        for decl in declared {
            if decl.name == "הערה" {
                declared_out.push((decl, 'A'));
                continue;
            }
            let Some(letter) = ('B'..='Z').find(|l| {
                !declared_out
                    .iter()
                    .any(|(_, used): &(ChannelDecl, char)| used == l)
            }) else {
                break;
            };
            declared_out.push((decl, letter));
        }
        let mut used_channels = Vec::new();
        channels_used(body, &mut used_channels);
        let mut implicit: Vec<(String, char)> = Vec::new();
        for name in used_channels {
            if name == "הערה"
                || declared_out.iter().any(|(d, _)| d.name == name)
                || implicit.iter().any(|(n, _)| n == &name)
            {
                continue;
            }
            let Some(letter) = ('B'..='Z').find(|l| {
                *l != 'A'
                    && !declared_out.iter().any(|(_, used)| used == l)
                    && !implicit.iter().any(|(_, used)| used == l)
            }) else {
                break;
            };
            implicit.push((name, letter));
        }
        let kept = regions
            .iter()
            .map(|r: &RegionDecl| r.name.clone())
            .collect();
        let mut channels = Channels {
            declared: declared_out,
            implicit,
            regions,
            shown,
            kept,
            bins: Vec::new(),
            own: capability::own_bodies(body),
        };
        channels.find_bins(body);
        channels
    }

    pub(super) fn decl(&self, channel: Option<&str>) -> Option<&ChannelDecl> {
        // No channel named is the default channel, which a document may also
        // declare by its name (`#ערוץ("הערה", …)`).
        let name = channel.unwrap_or("הערה");
        self.declared
            .iter()
            .map(|(d, _)| d)
            .find(|d| d.name == name)
    }

    /// The channel a note belongs to, whichever way it named it: directly, or
    /// by the built-in tier of `#הערה_בדרגה`. Tier 1 is the default channel
    /// (`None`), as [`super::tier_channel_name`] says.
    pub(super) fn note_channel(note: &Note) -> Option<String> {
        note.channel
            .clone()
            .or_else(|| note.tier.and_then(super::tier_channel_name))
    }

    /// The series a note in this channel goes into. A channel the body never
    /// declared is a series of its own (see [`Channels::implicit`]); only a
    /// note naming no channel, or naming the default one when it was never
    /// declared, is series `A`.
    pub(super) fn series(&self, channel: Option<&str>) -> char {
        let Some(name) = channel else {
            return 'A';
        };
        self.declared
            .iter()
            .find(|(d, _)| d.name == name)
            .map(|(_, letter)| *letter)
            .or_else(|| {
                self.implicit
                    .iter()
                    .find(|(n, _)| n == name)
                    .map(|(_, letter)| *letter)
            })
            .unwrap_or('A')
    }

    /// The series of a note, whichever way it named its channel: directly, or
    /// by the built-in tier of `#הערה_בדרגה`.
    pub(super) fn note_series(&self, note: &Note) -> char {
        let channel = Self::note_channel(note);
        self.series(channel.as_deref())
    }

    /// Where a channel's notes print, when the channel declared it: by the
    /// series letter, so spelling the default channel by name finds it too.
    pub(super) fn channel_placement(&self, channel: Option<&str>) -> Option<Placement> {
        let series = self.series(channel);
        self.declared
            .iter()
            .find(|(_, letter)| *letter == series)
            .and_then(|(d, _)| d.placement)
    }

    /// Where one note prints, through the channel it named or the tier it named.
    pub(super) fn note_placement(&self, note: &Note) -> Option<Placement> {
        let channel = Self::note_channel(note);
        self.channel_placement(channel.as_deref())
    }

    /// What heads a channel's entries, when it is a critical series: its
    /// `ראש` leaves out the number. `None` for a numbered channel.
    pub(super) fn head(&self, channel: Option<&str>) -> Option<Head> {
        head(&self.decl(channel)?.options)
    }

    /// [`Channels::head`] for one note, through the channel it named or the
    /// tier it named.
    pub(super) fn note_head(&self, note: &Note) -> Option<Head> {
        let channel = Self::note_channel(note);
        self.head(channel.as_deref())
    }

    /// Whether a channel's `ראש` asks for the note's quotation to head its
    /// entries. Unlike [`Channels::note_head`] this is true for a numbered
    /// channel too: the quotation is an ingredient of the head, not only of a
    /// markerless series.
    pub(super) fn quotes_head(&self, note: &Note) -> bool {
        let channel = Self::note_channel(note);
        let Some(decl) = self.decl(channel.as_deref()) else {
            return false;
        };
        let Some(opt) = decl.options.iter().find(|o| o.name == "ראש") else {
            return false;
        };
        capability::entry_head(&opt.value).contains(&"ציטוט")
    }

    /// Whether any channel set at the page foot is a critical series, which
    /// needs the text numbered.
    pub(super) fn any_critical(&self) -> bool {
        self.declared
            .iter()
            .any(|(d, _)| head(&d.options).is_some() && !self.is_kept(d))
    }

    pub(super) fn is_kept(&self, d: &ChannelDecl) -> bool {
        d.region
            .as_ref()
            .is_some_and(|r| self.regions.iter().any(|x| &x.name == r))
            || d.placement.is_some_and(collects)
    }

    pub(super) fn letters(&self) -> impl Iterator<Item = char> + '_ {
        std::iter::once('A')
            .chain(self.declared.iter().map(|(_, l)| *l).filter(|l| *l != 'A'))
            .chain(self.implicit.iter().map(|(_, l)| *l))
    }

    /// Whether a region is one the writers print something for: shown by hand
    /// (`#הצג_אזור`), or placed where `kept_at_end` dumps it. A region placed at
    /// the page foot (or any placement that is not a collected bin) has its
    /// notes set at the foot, as Typst's own foot region does.
    pub(super) fn kept_printed(&self, region: &str) -> bool {
        self.shown.iter().any(|s| s == region)
            || matches!(
                self.placement(region),
                Some(Placement::SectionEnd | Placement::DocumentEnd | Placement::File)
            )
    }

    /// The region a note is kept for, to be printed where the region is
    /// shown, or `None` for a note set at the page foot. A note names its
    /// region, or its channel points into a declared one, or its channel is
    /// placed somewhere notes are collected for and is its own region.
    ///
    /// A note that names a region nothing will print is not kept: a bin with no
    /// `\ksavendnotes` (or ConTeXt's `\ksavendnotes`) is text dropped in
    /// silence. Typst sets such a note at the page foot and warns
    /// (`layout::unknown_destinations`); the TeX writers set it at the foot too.
    pub(super) fn region_of(&self, note: &Note) -> Option<String> {
        if let Some(region) = &note.region {
            if self.kept_printed(region) {
                return Some(region.clone());
            }
        }
        let channel = Self::note_channel(note);
        let decl = self.decl(channel.as_deref())?;
        if let Some(region) = &decl.region {
            if self.kept_printed(region) {
                return Some(region.clone());
            }
        }
        let region = decl.region.clone().unwrap_or_else(|| decl.name.clone());
        decl.placement
            .filter(|p| collects(*p))
            .filter(|_| self.kept_printed(&region))
            .map(|_| region)
    }

    /// Where a region prints when no `#הצג_אזור` shows it: its own placement,
    /// or the placement of the channel it is.
    pub(super) fn placement(&self, region: &str) -> Option<Placement> {
        if let Some(r) = self.regions.iter().find(|r| r.name == region) {
            return r.placement;
        }
        self.declared
            .iter()
            .map(|(d, _)| d)
            .find(|d| d.region.as_deref().unwrap_or(&d.name) == region)
            .and_then(|d| d.placement)
    }

    /// The name `ksav.sty` keeps a region's notes in one series under.
    pub(super) fn bin(&self, region: &str, series: char) -> Tex {
        let index = self.kept.iter().position(|r| r == region).unwrap_or(0);
        tex![series, index]
    }

    /// A region's bins, in channel order, with the channel letter each belongs to.
    pub(super) fn bins_of(&self, region: &str) -> Vec<(char, Tex)> {
        let Some(index) = self.kept.iter().position(|r| r == region) else {
            return Vec::new();
        };
        self.letters()
            .filter(|l| self.bins.contains(&(index, *l)))
            .map(|l| (l, tex![l, index]))
            .collect()
    }

    /// The title a collected channel asks to print above its entries (`כותרת`).
    pub(super) fn channel_title(&self, letter: char) -> Option<&Flow> {
        self.declared
            .iter()
            .find(|(_, l)| *l == letter)
            .and_then(|(d, _)| title(&d.options))
    }

    pub(super) fn find_bins(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            match &block.kind {
                BlockKind::Paragraph(inlines) => self.find_bins_in(inlines),
                BlockKind::Heading(h) => {
                    self.find_bins_in(&h.body);
                    self.find_bins_options(&h.options);
                }
                BlockKind::Contents(c) => self.find_bins_options(&c.options),
                BlockKind::Index(i) => self.find_bins_options(&i.options),
                BlockKind::List(list) => {
                    self.find_bins_options(&list.options);
                    for entry in &list.items {
                        match entry {
                            ListEntry::Item(item) => self.find_bins(item),
                            ListEntry::Other(inline) => {
                                self.find_bins_in(std::slice::from_ref(inline));
                            }
                        }
                    }
                }
                BlockKind::Table(t) => {
                    self.find_bins_options(&t.options);
                    for row in &t.rows {
                        for cell in row {
                            self.find_bins(&cell.body);
                        }
                    }
                }
                BlockKind::Channel(d) => self.find_bins_options(&d.options),
                BlockKind::Region(d) => self.find_bins_options(&d.options),
                BlockKind::ShowRegion(s) => self.find_bins_options(&s.options),
                BlockKind::Parallel(p) => {
                    self.find_bins_options(&p.options);
                    if let Some(left) = &p.left {
                        self.find_bins(left);
                    }
                    if let Some(right) = &p.right {
                        self.find_bins(right);
                    }
                }
                BlockKind::Define(d) => {
                    for p in &d.params {
                        if let super::Param::Named {
                            default: Some(v), ..
                        } = p
                        {
                            self.find_bins_value(v);
                        }
                    }
                }
                BlockKind::Anchor(_) | BlockKind::Raw(_) => {}
            }
        }
    }

    pub(super) fn find_bins_in(&mut self, inlines: &[Inline]) {
        for inline in inlines {
            match inline {
                Inline::Marked(m) => {
                    self.find_bins_in(&m.body);
                    self.find_bins_options(&m.options);
                }
                Inline::Note(n) => {
                    if let Some(region) = self.region_of(n) {
                        if !self.kept.contains(&region) {
                            self.kept.push(region.clone());
                        }
                        let index = self.kept.iter().position(|r| *r == region).unwrap_or(0);
                        let bin = (index, self.note_series(n));
                        if !self.bins.contains(&bin) {
                            self.bins.push(bin);
                        }
                    }
                    self.find_bins(&n.body);
                    self.find_bins_options(&n.options);
                }
                Inline::Image(i) => self.find_bins_options(&i.options),
                Inline::Call(c) => {
                    if let Some(args) = &c.args {
                        for v in &args.positional {
                            self.find_bins_value(v);
                        }
                        self.find_bins_options(&args.named);
                    }
                }
                _ => {}
            }
        }
    }

    fn find_bins_options(&mut self, options: &[Opt]) {
        for opt in options {
            self.find_bins_value(&opt.value);
        }
    }

    fn find_bins_value(&mut self, value: &Value) {
        match value {
            Value::Content(flow) => self.find_bins(flow),
            Value::Inline(inline) => self.find_bins_in(std::slice::from_ref(inline)),
            Value::List(items) => {
                for item in items {
                    self.find_bins_value(item);
                }
            }
            Value::Map(pairs) => {
                for (_, v) in pairs {
                    self.find_bins_value(v);
                }
            }
            _ => {}
        }
    }
}

/// Every channel a note in this flow names, in order, including a channel
/// implied by a built-in tier and channels inside note bodies, list items,
/// table cells and parallel sides.
fn channels_used(flow: &Flow, out: &mut Vec<String>) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Paragraph(inlines) => inlines_used(inlines, out),
            BlockKind::Heading(h) => {
                inlines_used(&h.body, out);
                options_used(&h.options, out);
            }
            BlockKind::Contents(c) => options_used(&c.options, out),
            BlockKind::Index(i) => options_used(&i.options, out),
            BlockKind::List(list) => {
                options_used(&list.options, out);
                for entry in &list.items {
                    match entry {
                        ListEntry::Item(item) => channels_used(item, out),
                        ListEntry::Other(inline) => inlines_used(std::slice::from_ref(inline), out),
                    }
                }
            }
            BlockKind::Table(t) => {
                options_used(&t.options, out);
                for row in &t.rows {
                    for cell in row {
                        channels_used(&cell.body, out);
                    }
                }
            }
            BlockKind::Channel(d) => options_used(&d.options, out),
            BlockKind::Region(d) => options_used(&d.options, out),
            BlockKind::ShowRegion(s) => options_used(&s.options, out),
            BlockKind::Parallel(p) => {
                options_used(&p.options, out);
                if let Some(left) = &p.left {
                    channels_used(left, out);
                }
                if let Some(right) = &p.right {
                    channels_used(right, out);
                }
            }
            BlockKind::Define(_) | BlockKind::Anchor(_) | BlockKind::Raw(_) => {}
        }
    }
}

fn inlines_used(inlines: &[Inline], out: &mut Vec<String>) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => {
                inlines_used(&m.body, out);
                options_used(&m.options, out);
            }
            Inline::Note(n) => {
                if let Some(channel) = &n.channel {
                    out.push(channel.clone());
                } else if let Some(tier) = n.tier.and_then(super::tier_channel_name) {
                    out.push(tier);
                }
                channels_used(&n.body, out);
                options_used(&n.options, out);
            }
            Inline::Image(i) => options_used(&i.options, out),
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for v in &args.positional {
                        value_used(v, out);
                    }
                    options_used(&args.named, out);
                }
            }
            _ => {}
        }
    }
}

fn options_used(options: &[Opt], out: &mut Vec<String>) {
    for opt in options {
        value_used(&opt.value, out);
    }
}

fn value_used(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Content(flow) => channels_used(flow, out),
        Value::Inline(inline) => inlines_used(std::slice::from_ref(inline), out),
        Value::List(items) => {
            for item in items {
                value_used(item, out);
            }
        }
        Value::Map(pairs) => {
            for (_, v) in pairs {
                value_used(v, out);
            }
        }
        _ => {}
    }
}

/// Placements whose notes are kept and printed later: at the end of the
/// section, of the document, or on a sheet of their own.
pub(super) fn collects(p: Placement) -> bool {
    matches!(
        p,
        Placement::SectionEnd | Placement::DocumentEnd | Placement::File
    )
}

/// A title option, in either spelling.
pub(super) fn title(options: &[Opt]) -> Option<&Flow> {
    options.iter().find_map(|o| match (&*o.name, &o.value) {
        ("כותרת" | "title", Value::Content(flow)) => Some(flow),
        _ => None,
    })
}

pub(super) fn declarations(
    flow: &Flow,
    channels: &mut Vec<ChannelDecl>,
    regions: &mut Vec<RegionDecl>,
    shown: &mut Vec<String>,
) {
    for block in &flow.blocks {
        match &block.kind {
            BlockKind::Channel(d) if !channels.iter().any(|c| c.name == d.name) => {
                channels.push(d.clone());
            }
            BlockKind::Region(d) if !regions.iter().any(|r| r.name == d.name) => {
                regions.push(d.clone());
            }
            BlockKind::ShowRegion(s) if !shown.contains(&s.name) => shown.push(s.name.clone()),
            BlockKind::Paragraph(inlines) => {
                declarations_inlines(inlines, channels, regions, shown);
            }
            BlockKind::Heading(h) => {
                declarations_inlines(&h.body, channels, regions, shown);
            }
            BlockKind::List(list) => {
                for entry in &list.items {
                    match entry {
                        ListEntry::Item(item) => declarations(item, channels, regions, shown),
                        ListEntry::Other(inline) => declarations_inlines(
                            std::slice::from_ref(inline),
                            channels,
                            regions,
                            shown,
                        ),
                    }
                }
            }
            BlockKind::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        declarations(&cell.body, channels, regions, shown);
                    }
                }
            }
            BlockKind::Parallel(p) => {
                if let Some(left) = &p.left {
                    declarations(left, channels, regions, shown);
                }
                if let Some(right) = &p.right {
                    declarations(right, channels, regions, shown);
                }
            }
            _ => {}
        }
    }
}

fn declarations_inlines(
    inlines: &[Inline],
    channels: &mut Vec<ChannelDecl>,
    regions: &mut Vec<RegionDecl>,
    shown: &mut Vec<String>,
) {
    for inline in inlines {
        match inline {
            Inline::Marked(m) => {
                declarations_inlines(&m.body, channels, regions, shown);
                declarations_options(&m.options, channels, regions, shown);
            }
            Inline::Note(n) => {
                declarations(&n.body, channels, regions, shown);
                declarations_options(&n.options, channels, regions, shown);
            }
            Inline::Image(i) => declarations_options(&i.options, channels, regions, shown),
            Inline::Call(c) => {
                if let Some(args) = &c.args {
                    for v in &args.positional {
                        declarations_value(v, channels, regions, shown);
                    }
                    declarations_options(&args.named, channels, regions, shown);
                }
            }
            _ => {}
        }
    }
}

fn declarations_options(
    options: &[Opt],
    channels: &mut Vec<ChannelDecl>,
    regions: &mut Vec<RegionDecl>,
    shown: &mut Vec<String>,
) {
    for opt in options {
        declarations_value(&opt.value, channels, regions, shown);
    }
}

fn declarations_value(
    value: &Value,
    channels: &mut Vec<ChannelDecl>,
    regions: &mut Vec<RegionDecl>,
    shown: &mut Vec<String>,
) {
    match value {
        Value::Content(flow) => declarations(flow, channels, regions, shown),
        Value::Inline(inline) => {
            declarations_inlines(std::slice::from_ref(inline), channels, regions, shown);
        }
        Value::List(items) => {
            for item in items {
                declarations_value(item, channels, regions, shown);
            }
        }
        Value::Map(pairs) => {
            for (_, v) in pairs {
                declarations_value(v, channels, regions, shown);
            }
        }
        _ => {}
    }
}

/// What a critical series heads its entries with.
#[derive(Debug, Clone, Copy)]
pub(super) struct Head {
    /// The line the note is on (`"שורה"`).
    pub(super) line: bool,
    /// The note's `ציטוט` (`"ציטוט"`).
    pub(super) quote: bool,
}

/// A channel's `ראש`, when it leaves out the number: the channel is then a
/// critical series. Unset, it is the prelude's default, which numbers.
pub(super) fn head(options: &[Opt]) -> Option<Head> {
    let parts = capability::entry_head(&options.iter().find(|o| o.name == "ראש")?.value);
    (!parts.contains(&"מספר")).then(|| Head {
        line: parts.contains(&"שורה"),
        quote: parts.contains(&"ציטוט"),
    })
}

/// A channel's arrangement as its options ask for it. One reading for both TeX
/// writers: how many columns, and whether its notes run into one paragraph
/// (#331).
pub(crate) fn arranged(options: &[Opt]) -> (i64, bool) {
    let get = |name: &str| options.iter().find(|o| o.name == name).map(|o| &o.value);
    let columns = match get("טורים") {
        Some(Value::Int(n)) if *n > 1 => *n,
        _ => 1,
    };
    let run_in = |v: &Value| matches!(v, Value::Str(s) if s == "רצף");
    let runs_in = match get("גלישה") {
        Some(Value::List(moves)) => moves.iter().any(run_in),
        Some(v) => run_in(v),
        None => false,
    };
    (columns, runs_in)
}
