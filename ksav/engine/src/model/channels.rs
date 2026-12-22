//! Where a body's notes go, as both TeX writers read it: the channels it
//! declares, each with its series letter (`A` the default, then `B`…`Z` in
//! the order the body declares them), the regions notes are kept for, and
//! what heads a critical series' entries.

use super::capability;
use super::{
    BlockKind, ChannelDecl, Flow, Inline, ListEntry, Note, Opt, Placement, RegionDecl, Value,
};

/// A name as a reference key: one answer for both TeX writers (#331).
/// ConTeXt reads a prefix's `:`, a list's `,`, brackets and `|` in a reference,
/// so those are replaced along with the TeX specials. LaTeX takes the same key,
/// so a document's anchor resolves to one name whichever engine printed it.
pub(super) fn label(name: &str) -> String {
    let mut key = String::from("ksav-");
    for c in name.chars() {
        key.push(
            if matches!(
                c,
                '{' | '}' | '[' | ']' | '\\' | '#' | '%' | ',' | ':' | '|'
            ) {
                '_'
            } else {
                c
            },
        );
    }
    key
}

/// Whether a font family can be named in a TeX font map (#331).
pub(super) fn family_name_ok(name: &str) -> bool {
    !name.contains(['\\', '{', '}', '%', '#', '[', ']']) && !name.chars().any(char::is_control)
}

/// A document's string as a TeX comment can hold it. A line break ends the
/// comment, and what follows it is live TeX (#329).
pub(super) fn one_line(s: &str) -> String {
    s.replace(char::is_control, " ")
}

/// Where a body's notes go: the channels it declares, each with its series
/// letter, and the regions its kept notes are printed in.
pub(super) struct Channels {
    pub(super) declared: Vec<(ChannelDecl, char)>,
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
        let declared = declared.into_iter().zip('B'..='Z').collect::<Vec<_>>();
        let kept = regions
            .iter()
            .map(|r: &RegionDecl| r.name.clone())
            .collect();
        let mut channels = Channels {
            declared,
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
        let name = channel?;
        self.declared
            .iter()
            .map(|(d, _)| d)
            .find(|d| d.name == name)
    }

    /// The series a note in this channel goes into. A channel the body never
    /// declared is the default series: that is what Typst does with it too.
    pub(super) fn series(&self, channel: Option<&str>) -> char {
        channel
            .and_then(|name| self.declared.iter().find(|(d, _)| d.name == name))
            .map_or('A', |(_, letter)| *letter)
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

    /// What heads a channel's entries, when it is a critical series: its
    /// `ראש` leaves out the number. `None` for a numbered channel.
    pub(super) fn head(&self, channel: Option<&str>) -> Option<Head> {
        head(&self.decl(channel)?.options)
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
        std::iter::once('A').chain(self.declared.iter().map(|(_, l)| *l))
    }

    /// The region a note is kept for, to be printed where the region is
    /// shown, or `None` for a note set at the page foot. A note names its
    /// region, or its channel points into a declared one, or its channel is
    /// placed somewhere notes are collected for and is its own region.
    pub(super) fn region_of(&self, note: &Note) -> Option<String> {
        if let Some(region) = &note.region {
            return Some(region.clone());
        }
        let decl = self.decl(note.channel.as_deref())?;
        if let Some(region) = &decl.region {
            if self.regions.iter().any(|r| &r.name == region) {
                return Some(region.clone());
            }
        }
        decl.placement
            .filter(|p| collects(*p))
            .map(|_| decl.region.clone().unwrap_or_else(|| decl.name.clone()))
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
    pub(super) fn bin(&self, region: &str, series: char) -> String {
        let index = self.kept.iter().position(|r| r == region).unwrap_or(0);
        format!("{series}{index}")
    }

    /// A region's bins, in channel order.
    pub(super) fn bins_of(&self, region: &str) -> Vec<String> {
        let Some(index) = self.kept.iter().position(|r| r == region) else {
            return Vec::new();
        };
        self.letters()
            .filter(|l| self.bins.contains(&(index, *l)))
            .map(|l| format!("{l}{index}"))
            .collect()
    }

    pub(super) fn find_bins(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            match &block.kind {
                BlockKind::Paragraph(inlines) => self.find_bins_in(inlines),
                BlockKind::Heading(h) => self.find_bins_in(&h.body),
                BlockKind::List(list) => {
                    for entry in &list.items {
                        if let ListEntry::Item(item) = entry {
                            self.find_bins(item);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn find_bins_in(&mut self, inlines: &[Inline]) {
        for inline in inlines {
            match inline {
                Inline::Marked(m) => self.find_bins_in(&m.body),
                Inline::Note(n) => {
                    if let Some(region) = self.region_of(n) {
                        if !self.kept.contains(&region) {
                            self.kept.push(region.clone());
                        }
                        let index = self.kept.iter().position(|r| *r == region).unwrap_or(0);
                        let bin = (index, self.series(n.channel.as_deref()));
                        if !self.bins.contains(&bin) {
                            self.bins.push(bin);
                        }
                    }
                    self.find_bins(&n.body);
                }
                _ => {}
            }
        }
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
            BlockKind::List(list) => {
                for entry in &list.items {
                    if let ListEntry::Item(item) = entry {
                        declarations(item, channels, regions, shown);
                    }
                }
            }
            _ => {}
        }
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
