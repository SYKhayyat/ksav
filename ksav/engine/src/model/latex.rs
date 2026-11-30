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

use std::borrow::Cow;
use std::fmt::Write as _;
use std::path::Path;

use super::capability::{self, support, Feature, Support};
use super::{
    Block, BlockKind, ChannelDecl, Document, Engine, Flow, Gap, Inline, ListEntry, ListKind, Mark,
    Note, Opt, Placement, RegionDecl, Value,
};
use crate::assets::Assets;
use crate::DocConfig;

/// The package every emitted document loads. Written beside the `.tex` by the
/// job runner, and by the source export.
pub const KSAV_STY: &str = include_str!("ksav.sty");

/// What a build does with a feature the capability table refuses on LaTeX
/// (Q2: the writer chooses, per document).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum Refused {
    /// Stop the build at the first one, saying what and why.
    #[default]
    Stop,
    /// Leave each out, with a warning in the log.
    Omit,
}

/// Write a document as a LuaLaTeX source file.
#[must_use]
pub fn emit(doc: &Document, refused: Refused) -> String {
    let channels = Channels::of(&doc.body);
    let mut out = preamble(&doc.setup, &channels, refused);
    let mut w = Writer {
        out: String::new(),
        channels: &channels,
        depth: 0,
        hoisted: Vec::new(),
    };
    w.flow(&doc.body);
    w.kept_at_end();
    out.push_str("\\begin{document}\n");
    out.push_str(w.out.trim_matches('\n'));
    out.push_str("\n\\end{document}\n");
    out
}

/// The body alone, as it stands between `\begin{document}` and
/// `\end{document}`. For tests and for the `emitted` view.
#[must_use]
pub fn emit_body(body: &Flow) -> String {
    let channels = Channels::of(body);
    let mut w = Writer {
        out: String::new(),
        channels: &channels,
        depth: 0,
        hoisted: Vec::new(),
    };
    w.flow(body);
    w.kept_at_end();
    w.out
}

/// Where a body's notes go: the channels it declares, each with its series
/// letter, and the regions its kept notes are printed in.
struct Channels {
    declared: Vec<(ChannelDecl, char)>,
    /// The regions the body declares with `#אזור`.
    regions: Vec<RegionDecl>,
    /// The regions the body shows with `#הצג_אזור`. What is kept for one of
    /// them is printed there and not again at the end, as in Typst.
    shown: Vec<String>,
    /// Every region a note is kept for, declared ones first, then in the
    /// order notes name them. Its index names it in TeX.
    kept: Vec<String>,
    /// Every (region, series) a note is kept in.
    bins: Vec<(usize, char)>,
}

impl Channels {
    fn of(body: &Flow) -> Self {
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
        };
        channels.find_bins(body);
        channels
    }

    fn decl(&self, channel: Option<&str>) -> Option<&ChannelDecl> {
        let name = channel?;
        self.declared
            .iter()
            .map(|(d, _)| d)
            .find(|d| d.name == name)
    }

    /// The series a note in this channel goes into. A channel the body never
    /// declared is the default series: that is what Typst does with it too.
    fn series(&self, channel: Option<&str>) -> char {
        channel
            .and_then(|name| self.declared.iter().find(|(d, _)| d.name == name))
            .map_or('A', |(_, letter)| *letter)
    }

    fn letters(&self) -> impl Iterator<Item = char> + '_ {
        std::iter::once('A').chain(self.declared.iter().map(|(_, l)| *l))
    }

    /// The region a note is kept for, to be printed where the region is
    /// shown, or `None` for a note set at the page foot. A note names its
    /// region, or its channel points into a declared one, or its channel is
    /// placed somewhere notes are collected for and is its own region.
    fn region_of(&self, note: &Note) -> Option<String> {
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
    fn placement(&self, region: &str) -> Option<Placement> {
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
    fn bin(&self, region: &str, series: char) -> String {
        let index = self.kept.iter().position(|r| r == region).unwrap_or(0);
        format!("{series}{index}")
    }

    /// A region's bins, in channel order.
    fn bins_of(&self, region: &str) -> Vec<String> {
        let Some(index) = self.kept.iter().position(|r| r == region) else {
            return Vec::new();
        };
        self.letters()
            .filter(|l| self.bins.contains(&(index, *l)))
            .map(|l| format!("{l}{index}"))
            .collect()
    }

    fn find_bins(&mut self, flow: &Flow) {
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

    fn find_bins_in(&mut self, inlines: &[Inline]) {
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
fn collects(p: Placement) -> bool {
    matches!(
        p,
        Placement::SectionEnd | Placement::DocumentEnd | Placement::File
    )
}

/// A title option, in either spelling.
fn title(options: &[Opt]) -> Option<&Flow> {
    options.iter().find_map(|o| match (&*o.name, &o.value) {
        ("כותרת" | "title", Value::Content(flow)) => Some(flow),
        _ => None,
    })
}

fn declarations(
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

fn preamble(setup: &DocConfig, channels: &Channels, refused: Refused) -> String {
    let mut p = String::new();
    let _ = writeln!(p, "\\documentclass{{article}}");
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
    let omit = match refused {
        Refused::Stop => "",
        Refused::Omit => "refused=omit,",
    };
    let _ = writeln!(
        p,
        "\\usepackage[{omit}series={{{}}}]{{ksav}}",
        letters.join(",")
    );
    let _ = writeln!(
        p,
        "\\ksavsetup{{lang={},font={{{}}},size={}pt,leading={}em,parskip={}em,indent={}em,justify={},hebrewnumbering={},numbering={},columns={}}}",
        setup.lang,
        setup.font,
        setup.size_pt,
        setup.line_spacing_em,
        setup.para_spacing_em,
        setup.first_line_indent_em,
        setup.justify,
        setup.hebrew_numbering,
        setup.numbering,
        setup.columns.max(1),
    );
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
        let _ = writeln!(p, "{{{placement}}}");
    }
    p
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

struct Writer<'a> {
    out: String,
    channels: &'a Channels,
    /// How many notes deep the writer is.
    depth: usize,
    /// The texts of notes written inside the outermost note, in order, to be
    /// written after it.
    hoisted: Vec<String>,
}

impl Writer<'_> {
    fn push(&mut self, s: &str) {
        self.out.push_str(s);
    }

    fn gap(&mut self, gap: Gap) {
        match gap {
            Gap::None => {}
            Gap::Space => self.push("\n"),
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

    fn flow(&mut self, flow: &Flow) {
        for block in &flow.blocks {
            self.gap(block.gap);
            self.block(block);
        }
        self.gap(flow.tail);
    }

    fn block(&mut self, block: &Block) {
        match &block.kind {
            BlockKind::Paragraph(inlines) => self.inlines(inlines),
            BlockKind::Heading(h) => {
                let command = match h.level {
                    1 => "section",
                    2 => "subsection",
                    3 => "subsubsection",
                    4 => "paragraph",
                    _ => "subparagraph",
                };
                let _ = write!(self.out, "\\{command}{{");
                self.inlines(&h.body);
                self.push("}");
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
            // The preamble declared it.
            BlockKind::Channel(d) => {
                let letter = self.channels.series(Some(&d.name));
                let _ = writeln!(self.out, "% ערוץ {} = series {letter}", d.name);
            }
            // A declaration: what it says is read in `Channels::of`.
            BlockKind::Region(_) => {}
            BlockKind::ShowRegion(show) => {
                let asked = title(&show.options);
                self.show(&show.name, asked);
            }
            BlockKind::Raw(_) => self.refused(Feature::TypstSource),
        }
    }

    fn inlines(&mut self, inlines: &[Inline]) {
        for (i, inline) in inlines.iter().enumerate() {
            match inline {
                Inline::Text(t) => self.push(&text(t)),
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
                    let _ = write!(self.out, "\\{command}{{");
                    self.inlines(&m.body);
                    self.push("}");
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
                    let _ = write!(self.out, "\\ksavimage{{{}}}", image_file(&image.asset));
                }
                Inline::Foreign(f) if f.engine == Engine::Latex => self.push(&f.source),
                Inline::Foreign(f) => self.refused(Feature::Foreign(f.engine)),
                Inline::Call(c) => self.refused(Feature::Command(c.command)),
                Inline::Raw(_) => self.refused(Feature::TypstSource),
            }
        }
    }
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
            '\'' => out.push_str("\\textquotesingle{}"),
            '`' => out.push_str("\\textasciigrave{}"),
            '"' => out.push_str("\\textquotedbl{}"),
            '<' | '>' if prev == Some(c) => {
                out.push_str("{}");
                out.push(c);
            }
            '-' if prev == Some('-') => out.push_str("{}-"),
            '\u{a0}' => out.push('~'),
            _ => out.push(c),
        }
        prev = Some(c);
    }
    out
}

/// A name as a `\label` key: `ksav:` and the name, which LuaLaTeX takes in
/// any script. Only the characters a key cannot hold are replaced.
fn label(name: &str) -> String {
    let mut key = String::from("ksav:");
    for c in name.chars() {
        key.push(if matches!(c, '{' | '}' | '\\' | '#' | '%' | ',') {
            '_'
        } else {
            c
        });
    }
    key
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
        if family.contains(['\\', '{', '}', '%', '#']) {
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
pub fn source_files<'a>(
    doc: &Document,
    assets: &'a Assets,
    refused: Refused,
) -> Vec<(String, Cow<'a, [u8]>)> {
    let fonts = font_files(assets);
    let mut files: Vec<(String, Cow<'a, [u8]>)> = vec![
        (
            "document.tex".to_owned(),
            Cow::Owned(emit(doc, refused).into_bytes()),
        ),
        ("ksav.sty".to_owned(), Cow::Borrowed(KSAV_STY.as_bytes())),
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

/// The name a document's image is handed to LaTeX under: its last component,
/// and an SVG (which graphicx cannot include) as the PDF `source_files` makes of it.
#[must_use]
pub fn image_file(asset: &str) -> String {
    let Some(name) = Path::new(asset).file_name().and_then(|n| n.to_str()) else {
        return String::new();
    };
    if is_svg(name) {
        Path::new(name)
            .with_extension("pdf")
            .to_string_lossy()
            .into_owned()
    } else {
        name.to_owned()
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
