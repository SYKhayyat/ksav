//! Linked commentary: ordering a peirush by its base text's references (#64),
//! mirroring that base text's headings into it (#68), and the note flow when
//! the two are laid side by side.
//!
//! `app/src/linked.ts` held all of this in TypeScript. It is the engine's now:
//! the same answers, computed over `docnodes.rs`'s call tree — the engine's own
//! port of `spans.ts`'s scan — with the plain words of a title taken from
//! `words.rs`'s one answer about markup. No second parser, and no second
//! plain-text rule.
//!
//! # The model
//!
//! A **base text** (A) is the sefer a peirush comments on. A **commentary** (B)
//! is a document written in units, each keyed to a place in A through a
//! **linker**. Sorting B means permuting its units into the rank their linkers
//! have in A — never into an order guessed from the page.
//!
//!   · **The key is a title that is set, not a header that happens to be there.**
//!     A unit's key may be set on the unit itself (`linkers`), or by an invisible
//!     `#עוגן("…")` anchor. Only when neither is present does a heading supply it
//!     automatically. A commentary keyed to "where Rashi and the Tosafot differ"
//!     has no header to derive from; a model that read headers alone could not
//!     order it at all, so an explicit key always wins.
//!   · **Auto/explicit base order.** A's reference order is read from its anchors
//!     and headings (`base_order`), or supplied outright (`explicit_order`).
//!   · **Scoped and stable.** Only whole units inside `scope` are sorted and ties
//!     keep the order they were written in. A unit with no resolvable key — a
//!     titleless orphan, or a dangling linker pointing nowhere in A — is never
//!     guessed at: it sorts last keyed `Infinity`, exactly the rule
//!     `deferred.ts::sortBodies` already uses for an orphan body, and is still
//!     reported in `unlinked`.
//!   · **The sort generalises `sortBodies`.** Like the deferred-body tidy it
//!     permutes whole blocks between the slots they already occupy, leaving the
//!     whitespace between them exactly where the writer put it.
//!   · **Deferred-footnote references rank at their marker's position.** A base
//!     reference written inside a `#גוף_הערה("א")[…]` definition at the end of
//!     the file is the footnote the writer marked with `#הערה_בשם("א")` in the
//!     middle of the sefer, so it ranks where that marker stands — and the
//!     heading path copied into the commentary is the one active at the marker.
//!     Its `from`/`to` stay the anchor's own source range; `rankFrom` is the
//!     place it ranks at.
//!
//! # Notes, when B is laid beside A
//!
//! A unit of B can carry its own notes, and can be anchored inside a footnote of
//! A. There are two documents, not two formatting choices:
//!
//!   · **`reserve`** — the commentary's notes live in a channel of their own at
//!     the page foot, hanging off the base's foot sequence. The base text's own
//!     notes keep the numbers the writer already saw.
//!   · **`append`** — the commentary's notes are collected at the end of the
//!     document in their own channel.
//!
//! **Never by reserving numbers inside the base text's own series.** That is the
//! alternative which renumbers notes the writer has already seen numbered; a
//! separate channel is how a sequence is reserved without moving one of them.
//!
//! # Headings, mirrored (#68)
//!
//! `transfer_headings` copies A's headings into the sorted commentary, at the
//! boundaries where its units enter A's sections. Levels, source range and a
//! level shift are configurable; the copy is a draft the writer regenerates, not
//! a live link. A copied heading carries `// ksav:from-source` on the line above
//! it: the next sort skips it as a linker, so a heading this module injected is
//! never promoted to the unit's title. The marker is also what regenerate strips.
//!
//! # The service
//!
//! One service, `linked` (`POST /linked`), with an `op`:
//!
//!   · `base-order` — `{op, base}` → `{references, notes, headings}`
//!   · `explicit-order` — `{op, titles}` → the same shape
//!   · `sort` — `{op, commentary, base, options?}` → `{text, moved, units, unlinked, order}`
//!   · `note-plan` — `{op, base, commentary, options?}` → `{interweave, channel, base, commentary, declarations}`
//!   · `write-declaration` — `{op, text, channel, declaration?}` → `{text, declared}`
//!   · `transfer-headings` — `{op, commentary, base, options?}` → `{text, inserted, skipped}`
//!
//! `base` is the base text, or a list of titles for an explicit order. `options`
//! carries `scope: {from, to}`, `level`, `linkers`, `levels`, `shift`,
//! `interweave`, `channel` and `lang` where the operation takes them. Offsets in
//! and out are UTF-16, as in every other document service; the ranges inside
//! this module are bytes.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::commands::COMMANDS;
#[cfg(test)]
use crate::docnodes::byte_to_utf16;
use crate::docnodes::{
    canonical_name, lang_of, nodes, utf16_to_byte, ArgSplitter, Node, Role, Utf16Table,
};
use crate::noteindex::Rules;
use crate::scan::scan_bytes;
use crate::services::Reply;
use crate::words;

/// The line a generated heading is marked with, on the line above it.
const TRANSFER_MARKER: &str = "// ksav:from-source";

/// The channel `#הערה[…]` writes into when nothing says otherwise.
const DEFAULT_CHANNEL: &str = "הערה";

/// The channel name a commentary's own notes are given when the writer names none.
const DEFAULT_PLAN_CHANNEL: &str = "פירוש";

/// Levels 1–6 are written `#כותרתN`; deeper ones generically.
const MAX_NAMED_LEVEL: u32 = 6;

// ---------------------------------------------------------------- words

/// JavaScript's `\s`: what `plainTextIn` collapses and trims.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000d}'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Trim JavaScript whitespace off both ends of `from..to`.
fn trim_bounds(text: &str, from: usize, to: usize) -> (usize, usize) {
    let mut a = from;
    let mut b = to;
    while a < b {
        let ch = text[a..].chars().next().unwrap();
        if is_js_space(ch) {
            a += ch.len_utf8();
        } else {
            break;
        }
    }
    while b > a {
        let ch = text[..b].chars().next_back().unwrap();
        if is_js_space(ch) {
            b -= ch.len_utf8();
        } else {
            break;
        }
    }
    (a, b)
}

fn js_trim(text: &str) -> &str {
    let (a, b) = trim_bounds(text, 0, text.len());
    &text[a..b]
}

/// Normalise a title for matching: markup has already been removed; spacing is a
/// fact about typing, not meaning.
fn norm_key(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if is_js_space(ch) {
            if !out.ends_with(' ') {
                out.push(' ');
            }
        } else {
            out.push(ch);
        }
    }
    out.trim_matches(' ').to_owned()
}

/// `"א"` → `א`; `[א]` → `א`; anything else → itself, trimmed.
fn unquote(raw: &str) -> String {
    let s = js_trim(raw);
    let b = s.as_bytes();
    if b.len() >= 2 && b[0] == b'"' && b[b.len() - 1] == b'"' {
        return s[1..s.len() - 1].to_owned();
    }
    if b.len() >= 2 && b[0] == b'[' && b[b.len() - 1] == b']' {
        return js_trim(&s[1..s.len() - 1]).to_owned();
    }
    s.to_owned()
}

/// The index of the `:` that makes an argument a named one, at top level of
/// `from..to` — inside a string literal or a nested group it names nothing.
fn top_level_colon(text: &str, from: usize, to: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = from;
    let mut depth = 0i32;
    while i < to {
        match bytes[i] {
            b'"' => {
                i += 1;
                while i < to {
                    if bytes[i] == b'\\' {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            b'/' if i + 1 < to && bytes[i + 1] == b'/' => {
                while i < to && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'[' | b'(' | b'{' => depth += 1,
            b']' | b')' | b'}' => depth -= 1,
            b':' if depth == 0 => return Some(i),
            _ => {}
        }
        i += 1;
    }
    None
}

// ---------------------------------------------------------------- the scan

/// One document scanned once: its lexical facts, its call tree and its markup
/// ranges, so the questions below read one scan rather than making their own.
struct Scan<'a> {
    text: &'a str,
    splitter: ArgSplitter,
    nodes: Vec<Node>,
    markup: Vec<(usize, usize)>,
}

impl<'a> Scan<'a> {
    fn new(text: &'a str) -> Self {
        // The lexer records UTF-16 offsets (#443); every range this module reads
        // is a byte range — it slices the text by byte. `scan_bytes` is the
        // byte-offset pass, the one every engine reader uses.
        let facts = scan_bytes(text, false);
        let markup = if facts.needs_recovery {
            let recovery = scan_bytes(text, true);
            words::markup_of(text, &facts, &recovery.comments)
        } else {
            words::markup_of(text, &facts, &facts.comments)
        };
        let nodes = nodes(text, &facts);
        let splitter = ArgSplitter::new(text, &facts);
        Scan {
            text,
            splitter,
            nodes,
            markup,
        }
    }

    /// The words of a byte range, with the markup taken out (`words.rs`'s rule).
    fn plain(&self, from: usize, to: usize) -> String {
        words::plain_text_in(self.text, &self.markup, from, to)
    }
}

/// `#עוגן` / `#chunk_anchor` — the two spellings the command registry pairs.
fn is_anchor(name: &str) -> bool {
    name == "עוגן" || COMMANDS.iter().any(|c| c.he == "עוגן" && c.en == name)
}

fn heading_level(n: &Node) -> u32 {
    match &n.role {
        Role::Heading { level, .. } => *level,
        _ => 1,
    }
}

/// The range of a heading's title markup: the content arguments of a fixed
/// heading (`#סימן("א", [דיני תפילה])`), else its first body.
fn title_group(scan: &Scan, n: &Node) -> Option<(usize, usize)> {
    match &n.role {
        Role::Heading { fixed: true, .. } => {
            let mut groups: Vec<(usize, usize)> = Vec::new();
            if let Some((a, b)) = n.args {
                for (ga, gb) in scan.splitter.split(scan.text, a, b) {
                    let (ta, tb) = trim_bounds(scan.text, ga, gb);
                    if ta < tb && scan.text.as_bytes()[ta] == b'[' {
                        groups.push((ta + 1, tb - 1));
                    }
                }
            }
            if groups.is_empty() {
                groups = n.bodies.clone();
            }
            groups.first().copied()
        }
        Role::Heading { .. } => n.bodies.first().copied(),
        _ => None,
    }
}

/// The words of a heading, as a key.
fn heading_title(scan: &Scan, n: &Node) -> String {
    let Some((a, b)) = title_group(scan, n) else {
        return String::new();
    };
    norm_key(&scan.plain(a, b))
}

/// The title an `#עוגן("…")` sets, or none when this is not one (or its argument
/// is not a positional literal).
fn anchor_key_of(text: &str, splitter: &ArgSplitter, n: &Node) -> Option<String> {
    if !is_anchor(&n.name) {
        return None;
    }
    let (a, b) = n.args?;
    let args = splitter.split(text, a, b);
    let first = *args.first()?;
    if top_level_colon(text, first.0, first.1).is_some() {
        return None;
    }
    let key = norm_key(&unquote(&text[first.0..first.1]));
    if key.is_empty() {
        None
    } else {
        Some(key)
    }
}

// ---------------------------------------------------------------- references

/// One heading as a reference may record it.
#[derive(Debug, Clone, PartialEq)]
pub struct HeadingRef {
    pub level: u32,
    /// The printed title, normalised.
    pub title: String,
    /// The matching key, which is the same title.
    pub key: String,
    /// The heading call in the base text (bytes).
    pub from: usize,
    pub to: usize,
    /// The title markup inside the call, which is copied verbatim.
    pub title_from: usize,
    pub title_to: usize,
    /// A level the prelude pins (`#סימן`), which no shift can move.
    pub level_fixed: bool,
}

fn heading_ref_of(scan: &Scan, n: &Node) -> Option<HeadingRef> {
    let Role::Heading { level, fixed } = &n.role else {
        return None;
    };
    let key = heading_title(scan, n);
    if key.is_empty() {
        return None;
    }
    let g = title_group(scan, n)?;
    Some(HeadingRef {
        level: *level,
        title: key.clone(),
        key,
        from: n.from,
        to: n.to,
        title_from: g.0,
        title_to: g.1,
        level_fixed: *fixed,
    })
}

/// Where a reference came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefKind {
    Anchor,
    Heading,
    Explicit,
}

impl RefKind {
    fn as_str(self) -> &'static str {
        match self {
            RefKind::Anchor => "anchor",
            RefKind::Heading => "heading",
            RefKind::Explicit => "explicit",
        }
    }
}

/// One place in the base text a commentary unit can be ordered by.
#[derive(Debug, Clone, PartialEq)]
pub struct BaseReference {
    /// The normalised title a linker matches.
    pub key: String,
    /// The title as shown.
    pub title: String,
    /// 0-based rank in the base text's reference order.
    pub rank: usize,
    /// Source range in the base text (bytes); -1 for an explicit order with no
    /// source.
    pub from: i64,
    pub to: i64,
    /// The place it ranks at, in bytes — its marker's `from` when it stands in a
    /// deferred footnote's body, else `from`; -1 for an explicit order.
    pub rank_from: i64,
    pub kind: RefKind,
    /// Heading level, when the reference is a heading.
    pub level: Option<u32>,
    /// Index of the base note this reference stands inside, or none.
    pub in_note: Option<usize>,
    /// The headings active at this reference point, outermost first.
    pub path: Vec<HeadingRef>,
}

/// A note of the base text, in source order.
#[derive(Debug, Clone, PartialEq)]
pub struct BaseNote {
    pub index: usize,
    pub from: usize,
    pub to: usize,
    pub command: String,
    pub channel: String,
    pub depth: usize,
    pub parent: Option<usize>,
}

/// The base text's reference order and its notes.
#[derive(Debug, Clone, Default)]
pub struct BaseOrder {
    /// Unique references, in rank order.
    pub references: Vec<BaseReference>,
    by_key: HashMap<String, usize>,
    pub notes: Vec<BaseNote>,
    pub headings: Vec<HeadingRef>,
}

impl BaseOrder {
    fn index_of(&self, key: &str) -> Option<&BaseReference> {
        self.by_key.get(key).map(|&i| &self.references[i])
    }
}

fn is_note_body(name: &str, rules: &Rules) -> bool {
    rules.body.contains(name) || rules.defs.contains(name)
}

/// The series a note is numbered in (`channels.ts::seriesOf`), from the app's
/// own note rules — one list, the one `noteindex.rs` reads too.
fn series_of(
    rules: &Rules,
    text: &str,
    splitter: &ArgSplitter,
    command: &str,
    args: Option<(usize, usize)>,
) -> String {
    if let Some((a, b)) = args {
        for (ga, gb) in splitter.split(text, a, b) {
            let (ta, tb) = trim_bounds(text, ga, gb);
            if ta >= tb {
                continue;
            }
            let Some(colon) = top_level_colon(text, ta, tb) else {
                continue;
            };
            let (ka, kb) = trim_bounds(text, ta, colon);
            let key = &text[ka..kb];
            if !rules.channel_params.iter().any(|p| p == key) {
                continue;
            }
            let value = js_trim(&text[colon + 1..tb]);
            if let Some(rest) = value.strip_prefix('"') {
                if let Some(end) = rest.find('"') {
                    let name = &rest[..end];
                    if !name.is_empty() {
                        return name.to_owned();
                    }
                }
            }
        }
    }
    // `#הערה_זרם("מקורות")` — the stream is the first positional argument.
    if rules.stream.contains(command) {
        if let Some((a, b)) = args {
            let s = text[a..b].trim_start_matches(is_js_space);
            if let Some(rest) = s.strip_prefix('"') {
                if let Some(end) = rest.find('"') {
                    let name = &rest[..end];
                    if !name.is_empty() {
                        return name.to_owned();
                    }
                }
            }
        }
    }
    rules
        .fixed
        .get(command)
        .cloned()
        .unwrap_or_else(|| rules.default_series.clone())
}

/// Every note body in a scan, in source order, with the one enclosing it.
fn notes_of(scan: &Scan, rules: &Rules) -> Vec<BaseNote> {
    let mut out: Vec<BaseNote> = Vec::new();
    let mut seen: HashMap<usize, usize> = HashMap::new();
    for (idx, n) in scan.nodes.iter().enumerate() {
        if !is_note_body(&n.name, rules) {
            continue;
        }
        let mut parent: Option<usize> = None;
        let mut cur = n.parent;
        while let Some(p) = cur {
            if let Some(&held) = seen.get(&p) {
                parent = Some(held);
                break;
            }
            cur = scan.nodes[p].parent;
        }
        let depth = parent.map(|p| out[p].depth + 1).unwrap_or(0);
        let channel = series_of(rules, scan.text, &scan.splitter, &n.name, n.args);
        let index = out.len();
        seen.insert(idx, index);
        out.push(BaseNote {
            index,
            from: n.from,
            to: n.to,
            command: n.name.clone(),
            channel,
            depth,
            parent,
        });
    }
    out
}

/// The innermost note whose body contains the whole range, if any.
fn enclosing_note(notes: &[BaseNote], from: usize, to: usize) -> Option<usize> {
    let mut best: Option<&BaseNote> = None;
    for n in notes {
        if n.from <= from && to <= n.to && best.is_none_or(|b| n.to - n.from < b.to - b.from) {
            best = Some(n);
        }
    }
    best.map(|n| n.index)
}

// ---------------------------------------------- deferred footnotes' markers

/// The first marker position of each deferred note, and where its body is.
struct DeferredMaps {
    /// Note name → the `from` of the first `#הערה_בשם("…")` naming it.
    markers: HashMap<String, usize>,
    /// `(from, to, name)` of every `#גוף_הערה(…)` call.
    bodies: Vec<(usize, usize, String)>,
}

/// The note name a marker's argument list carries: a named `שם:`/`name:`
/// argument, else the first positional one, else the whole of a lone body.
fn marker_name(text: &str, splitter: &ArgSplitter, n: &Node, rules: &Rules) -> Option<String> {
    if let Some((a, b)) = n.args {
        let mut name_arg: Option<String> = None;
        for (ga, gb) in splitter.split(text, a, b) {
            let (ta, tb) = trim_bounds(text, ga, gb);
            if ta >= tb {
                continue;
            }
            if let Some(colon) = top_level_colon(text, ta, tb) {
                let (ka, kb) = trim_bounds(text, ta, colon);
                let key = &text[ka..kb];
                if rules.name_params.iter().any(|p| p == key) && name_arg.is_none() {
                    name_arg = Some(text[colon + 1..tb].to_owned());
                }
                continue;
            }
            if name_arg.is_none() {
                name_arg = Some(text[ta..tb].to_owned());
            }
        }
        if let Some(raw) = name_arg {
            let name = unquote(&raw);
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    // `#הערה_בשם[א]`: the whole group is the name.
    if n.args.is_none() {
        if let Some(&(a, b)) = n.bodies.first() {
            let name = unquote(&text[a..b]);
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

/// The note name a `#גוף_הערה(…)` body carries.
fn body_name(text: &str, splitter: &ArgSplitter, n: &Node, rules: &Rules) -> Option<String> {
    if let Some((a, b)) = n.args {
        let mut named: Option<String> = None;
        let mut positional: Option<String> = None;
        for (ga, gb) in splitter.split(text, a, b) {
            let (ta, tb) = trim_bounds(text, ga, gb);
            if ta >= tb {
                continue;
            }
            if let Some(colon) = top_level_colon(text, ta, tb) {
                let (ka, kb) = trim_bounds(text, ta, colon);
                let key = &text[ka..kb];
                if rules.name_params.iter().any(|p| p == key) && named.is_none() {
                    named = Some(unquote(&text[colon + 1..tb]));
                }
                continue;
            }
            if positional.is_none() {
                let raw = &text[ta..tb];
                let inner = if raw.starts_with('[') && raw.ends_with(']') {
                    &raw[1..raw.len() - 1]
                } else {
                    raw
                };
                positional = Some(unquote(inner));
            }
        }
        if let Some(name) = named.or(positional) {
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    // `#גוף_הערה[א][…]`: the name in a group of its own, before the prose.
    if n.bodies.len() >= 2 {
        let name = unquote(&text[n.bodies[0].0..n.bodies[0].1]);
        if !name.is_empty() {
            return Some(name);
        }
    }
    None
}

fn deferred_maps(scan: &Scan, rules: &Rules) -> DeferredMaps {
    let mut markers: HashMap<String, usize> = HashMap::new();
    let mut bodies: Vec<(usize, usize, String)> = Vec::new();
    for n in &scan.nodes {
        if rules.refs.contains_key(&n.name) {
            if let Some(name) = marker_name(scan.text, &scan.splitter, n, rules) {
                markers.entry(name).or_insert(n.from);
            }
        } else if rules.defs.contains(&n.name) {
            if let Some(name) = body_name(scan.text, &scan.splitter, n, rules) {
                bodies.push((n.from, n.to, name));
            }
        }
    }
    DeferredMaps { markers, bodies }
}

/// Where a base event ranks: its marker's position when it stands inside a
/// deferred body whose marker exists, else its own.
fn rank_at(maps: &DeferredMaps, from: usize, to: usize) -> usize {
    let mut best: Option<(usize, usize)> = None;
    for (bfrom, bto, name) in &maps.bodies {
        if *bfrom <= from && to <= *bto {
            if let Some(&marker) = maps.markers.get(name) {
                let span = bto - bfrom;
                if best.is_none_or(|(s, _)| span < s) {
                    best = Some((span, marker));
                }
            }
        }
    }
    best.map_or(from, |(_, marker)| marker)
}

// ---------------------------------------------------------------- base order

struct Event {
    from: usize,
    to: usize,
    rank_from: usize,
    kind: RefKind,
    key: String,
    heading: Option<HeadingRef>,
}

/// The base text's reference order, read from its anchors and headings.
///
/// Both count, in source position: an `#עוגן("…")` names a place outright, and a
/// heading's title is a place a commentary may name without one. A key repeated
/// in the base is ranked at its first occurrence; duplicates add no second rank.
/// A reference inside a deferred footnote's body ranks at its marker.
pub fn base_order(base: &str) -> BaseOrder {
    base_order_with(base, &Rules::app())
}

fn base_order_with(base: &str, rules: &Rules) -> BaseOrder {
    let scan = Scan::new(base);
    let notes = notes_of(&scan, rules);
    let maps = deferred_maps(&scan, rules);
    let mut events: Vec<Event> = Vec::new();
    for n in &scan.nodes {
        if is_anchor(&n.name) {
            if let Some(key) = anchor_key_of(scan.text, &scan.splitter, n) {
                events.push(Event {
                    from: n.from,
                    to: n.to,
                    rank_from: rank_at(&maps, n.from, n.to),
                    kind: RefKind::Anchor,
                    key,
                    heading: None,
                });
            }
        } else if matches!(n.role, Role::Heading { .. }) {
            if let Some(h) = heading_ref_of(&scan, n) {
                events.push(Event {
                    from: n.from,
                    to: n.to,
                    rank_from: rank_at(&maps, n.from, n.to),
                    kind: RefKind::Heading,
                    key: h.key.clone(),
                    heading: Some(h),
                });
            }
        }
    }
    events.sort_by(|a, b| {
        a.rank_from
            .cmp(&b.rank_from)
            .then(a.from.cmp(&b.from))
            .then(b.to.cmp(&a.to))
    });

    let mut stack: Vec<HeadingRef> = Vec::new();
    let mut references: Vec<BaseReference> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut headings: Vec<HeadingRef> = Vec::new();
    for ev in events {
        if let Some(h) = &ev.heading {
            headings.push(h.clone());
            while let Some(last) = stack.last() {
                if last.level >= h.level {
                    stack.pop();
                } else {
                    break;
                }
            }
            stack.push(h.clone());
        }
        if by_key.contains_key(&ev.key) {
            continue;
        }
        let rank = references.len();
        by_key.insert(ev.key.clone(), rank);
        references.push(BaseReference {
            key: ev.key.clone(),
            title: ev.key,
            rank,
            from: ev.from as i64,
            to: ev.to as i64,
            rank_from: ev.rank_from as i64,
            kind: ev.kind,
            level: ev.heading.as_ref().map(|h| h.level),
            in_note: enclosing_note(&notes, ev.from, ev.to),
            path: stack.clone(),
        });
    }
    BaseOrder {
        references,
        by_key,
        notes,
        headings,
    }
}

/// An explicit reference order, for a base text that is not in hand or for the
/// writer who wants an order the page does not spell out.
pub fn explicit_order(titles: &[String]) -> BaseOrder {
    let mut references: Vec<BaseReference> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    for raw in titles {
        let key = norm_key(raw);
        if key.is_empty() || by_key.contains_key(&key) {
            continue;
        }
        let rank = references.len();
        by_key.insert(key.clone(), rank);
        references.push(BaseReference {
            key: key.clone(),
            title: js_trim(raw).to_owned(),
            rank,
            from: -1,
            to: -1,
            rank_from: -1,
            kind: RefKind::Explicit,
            level: None,
            in_note: None,
            path: Vec::new(),
        });
    }
    BaseOrder {
        references,
        by_key,
        notes: Vec::new(),
        headings: Vec::new(),
    }
}

// ---------------------------------------------------------------- the marker line

/// One boundary heading in the base text, and the marker line above it.
fn line_start_of(text: &str, at: usize) -> usize {
    text[..at.min(text.len())].rfind('\n').map_or(0, |i| i + 1)
}

fn marker_above(text: &str, n: &Node) -> Option<usize> {
    if !matches!(n.role, Role::Heading { .. }) {
        return None;
    }
    let start = line_start_of(text, n.from);
    if !js_trim(&text[start..n.from]).is_empty() {
        return None;
    }
    if start == 0 {
        return None;
    }
    let prev_end = start - 1;
    let prev_start = text[..prev_end].rfind('\n').map_or(0, |i| i + 1);
    let line = text[prev_start..prev_end]
        .strip_suffix('\r')
        .unwrap_or(&text[prev_start..prev_end]);
    if js_trim(line) == TRANSFER_MARKER {
        Some(prev_start)
    } else {
        None
    }
}

// ---------------------------------------------------------------- units

/// One unit of a commentary, before an explicit title is put on it.
///
/// A unit opens at an invisible anchor or at a heading no deeper than the unit
/// level, and runs to just before the next boundary; the whitespace between two
/// units is not part of either and stays in its slot when they move.
#[derive(Debug, Clone)]
struct RawUnit {
    index: usize,
    from: usize,
    to: usize,
    /// The first heading that belongs to the writer, not a transferred copy.
    own_heading: Option<usize>,
    /// The title an anchor in the unit sets, if any.
    anchor_key: Option<String>,
    /// The title the unit's own heading prints, if any.
    heading_key: Option<String>,
}

struct Candidate {
    start: usize,
    end: usize,
    node: usize,
    generated: bool,
}

struct Cluster {
    start: usize,
    end: usize,
    nodes: Vec<(usize, bool)>,
}

/// Split a text with no structural boundaries into its blank-line paragraphs.
fn paragraph_spans(text: &str) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    let mut pos = 0usize;
    let mut start: Option<usize> = None;
    let mut end = 0usize;
    loop {
        let line_start = pos;
        let nl = text[pos..].find('\n').map(|i| pos + i);
        let line_end = nl.unwrap_or(text.len());
        if js_trim(&text[line_start..line_end]).is_empty() {
            if let Some(s) = start {
                out.push((s, end));
            }
            start = None;
        } else {
            if start.is_none() {
                start = Some(line_start);
            }
            let mut e = line_end;
            while e > line_start {
                let ch = text[..e].chars().next_back().unwrap();
                if is_js_space(ch) {
                    e -= ch.len_utf8();
                } else {
                    break;
                }
            }
            end = e;
        }
        match nl {
            Some(i) => pos = i + 1,
            None => break,
        }
    }
    if let Some(s) = start {
        out.push((s, end));
    }
    out
}

/// The commentary's units, in document order.
///
/// The unit level defaults to the shallowest heading in the text — a document of
/// `#כותרת1` chapters sorts by chapter. A document with no anchor and no heading
/// at that level has no structural unit boundary at all, so its blank-line
/// paragraphs are the units; that is the shape a commentary keyed wholly by
/// titles the writer set (and never displayed) arrives in.
fn parse_units(text: &str, scan: &Scan, level: Option<u32>) -> Vec<RawUnit> {
    let headings: Vec<usize> = scan
        .nodes
        .iter()
        .enumerate()
        .filter(|(_, n)| matches!(n.role, Role::Heading { .. }))
        .map(|(i, _)| i)
        .collect();
    let unit_level = level.unwrap_or_else(|| {
        headings
            .iter()
            .map(|&i| heading_level(&scan.nodes[i]))
            .min()
            .unwrap_or(1)
    });

    let mut real: Vec<Candidate> = Vec::new();
    let mut generated: Vec<Candidate> = Vec::new();
    for &i in &headings {
        let n = &scan.nodes[i];
        if heading_level(n) > unit_level {
            continue;
        }
        let mark = marker_above(text, n);
        let c = Candidate {
            start: mark.unwrap_or(n.from),
            end: n.to,
            node: i,
            generated: mark.is_some(),
        };
        if c.generated {
            generated.push(c);
        } else {
            real.push(c);
        }
    }
    let mut anchor_nodes: Vec<usize> = scan
        .nodes
        .iter()
        .enumerate()
        .filter(|(_, n)| is_anchor(&n.name) && n.depth == 0)
        .map(|(i, _)| i)
        .collect();
    anchor_nodes.sort_by_key(|&i| scan.nodes[i].from);
    for &i in &anchor_nodes {
        let n = &scan.nodes[i];
        real.push(Candidate {
            start: n.from,
            end: n.to,
            node: i,
            generated: false,
        });
    }

    // A document whose only boundaries would be headings this module transferred
    // has no structural boundaries of its own: its paragraphs are the units, and
    // a transferred heading rides along inside the paragraph it was placed in.
    if real.is_empty() {
        return paragraph_spans(text)
            .into_iter()
            .enumerate()
            .map(|(index, (from, to))| RawUnit {
                index,
                from,
                to,
                own_heading: None,
                anchor_key: None,
                heading_key: None,
            })
            .collect();
    }

    let mut candidates = real;
    candidates.extend(generated);
    candidates.sort_by(|a, b| a.start.cmp(&b.start).then(b.end.cmp(&a.end)));

    let mut clusters: Vec<Cluster> = Vec::new();
    for c in candidates {
        let join = match clusters.last() {
            Some(last) => c.start <= last.end || js_trim(&text[last.end..c.start]).is_empty(),
            None => false,
        };
        if join {
            let last = clusters.last_mut().unwrap();
            last.end = last.end.max(c.end);
            last.nodes.push((c.node, c.generated));
        } else {
            clusters.push(Cluster {
                start: c.start,
                end: c.end,
                nodes: vec![(c.node, c.generated)],
            });
        }
    }

    let mut units: Vec<RawUnit> = Vec::new();
    for i in 0..clusters.len() {
        let cl = &clusters[i];
        let next_start = if i + 1 < clusters.len() {
            clusters[i + 1].start
        } else {
            text.len()
        };
        let mut to = next_start;
        while to > cl.start {
            let ch = text[..to].chars().next_back().unwrap();
            if is_js_space(ch) {
                to -= ch.len_utf8();
            } else {
                break;
            }
        }
        if to <= cl.start {
            continue;
        }
        let own_heading = cl
            .nodes
            .iter()
            .filter(|x| matches!(scan.nodes[x.0].role, Role::Heading { .. }))
            .find(|x| !x.1)
            .map(|x| x.0);
        let anchor = anchor_in(&anchor_nodes, scan, cl.start, to);
        let anchor_key = anchor.and_then(|ai| anchor_key_of(text, &scan.splitter, &scan.nodes[ai]));
        let heading_key = own_heading.and_then(|hi| {
            let title = heading_title(scan, &scan.nodes[hi]);
            if title.is_empty() {
                None
            } else {
                Some(title)
            }
        });
        units.push(RawUnit {
            index: units.len(),
            from: cl.start,
            to,
            own_heading,
            anchor_key,
            heading_key,
        });
    }
    units
}

#[cfg(test)]
std::thread_local! {
    static LINK_STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn count_link_step() {
    LINK_STEPS.with(|c| c.set(c.get() + 1));
}

/// The first anchor at or after `start`, if it lies before `to`.
///
/// `anchor_nodes` is in document order, so the search is a bisection rather
/// than a walk over every anchor for every unit of the commentary.
fn anchor_in(anchor_nodes: &[usize], scan: &Scan, start: usize, to: usize) -> Option<usize> {
    let mut lo = 0usize;
    let mut hi = anchor_nodes.len();
    while lo < hi {
        #[cfg(test)]
        count_link_step();
        let mid = usize::midpoint(lo, hi);
        if scan.nodes[anchor_nodes[mid]].from < start {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    anchor_nodes
        .get(lo)
        .copied()
        .filter(|&ai| scan.nodes[ai].from < to)
}

/// The unit holding `from`, by bisection over the sorted commentary units.
///
/// The walk that asked every unit in turn for every note was the square of the
/// note count on a sefer of commentary.
fn unit_at(keyed: &[KeyedUnit], from: usize) -> Option<usize> {
    let mut lo = 0usize;
    let mut hi = keyed.len();
    while lo < hi {
        #[cfg(test)]
        count_link_step();
        let mid = usize::midpoint(lo, hi);
        if keyed[mid].raw.from <= from {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo.checked_sub(1).filter(|&i| from < keyed[i].raw.to)
}

/// A unit with the key it is ordered by, and where the key came from: `set`,
/// `anchor`, `heading` or `none`.
struct KeyedUnit {
    raw: RawUnit,
    key: Option<String>,
    source: &'static str,
}

/// Put a key on every unit. The precedence is the decision the clarification
/// asks for: a title the writer set, then an invisible anchor's title, then the
/// unit's own heading — and never a heading this module transferred.
fn key_units(units: Vec<RawUnit>, linkers: &[Option<String>]) -> Vec<KeyedUnit> {
    units
        .into_iter()
        .enumerate()
        .map(|(i, u)| {
            let set = linkers
                .get(i)
                .and_then(|raw| raw.as_deref())
                .map(norm_key)
                .unwrap_or_default();
            if !set.is_empty() {
                return KeyedUnit {
                    raw: u,
                    key: Some(set),
                    source: "set",
                };
            }
            if let Some(k) = u.anchor_key.clone() {
                return KeyedUnit {
                    raw: u,
                    key: Some(k),
                    source: "anchor",
                };
            }
            if let Some(k) = u.heading_key.clone() {
                return KeyedUnit {
                    raw: u,
                    key: Some(k),
                    source: "heading",
                };
            }
            KeyedUnit {
                raw: u,
                key: None,
                source: "none",
            }
        })
        .collect()
}

/// One unit as a sort reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct UnitResult {
    pub index: usize,
    pub from: usize,
    pub to: usize,
    pub key: Option<String>,
    pub source: String,
    pub rank: Option<usize>,
    pub in_scope: bool,
    /// The slot this unit ended in, in the original numbering of units.
    pub placed: usize,
    pub moved: bool,
}

/// What a sort may be asked for.
#[derive(Debug, Clone, Default)]
pub struct SortOptions {
    /// Sort only whole units inside this source range of the commentary (bytes).
    pub scope_from: Option<usize>,
    pub scope_to: Option<usize>,
    /// The heading level whose headings open a unit; default the shallowest.
    pub level: Option<u32>,
    /// Titles the writer set on units, in document order; none falls through to
    /// the unit itself.
    pub linkers: Vec<Option<String>>,
}

/// The answer to one sort.
#[derive(Debug, Clone)]
pub struct SortResult {
    pub text: String,
    /// How many slots received a different unit than the one that occupied them.
    pub moved: usize,
    pub units: Vec<UnitResult>,
    /// Units with no rank in the base text: a dangling linker whose key
    /// matched nothing, or a titleless orphan with no key at all.
    pub unlinked: Vec<UnitResult>,
    pub base: BaseOrder,
}

/// Sort the commentary's units into the base text's reference order.
///
/// Every unit inside the scope is stably sorted by rank; a unit that is outside
/// the scope stays where it is, and an unresolved unit (a titleless orphan or a
/// dangling linker) sorts last keyed `Infinity`, keeping its written order among
/// the other unresolved units. The whitespace between units stays in its slot, so
/// a sort that moves nothing returns the text unchanged, byte for byte.
pub fn sort_commentary(commentary: &str, order: &BaseOrder, options: &SortOptions) -> SortResult {
    let scan = Scan::new(commentary);
    let units = parse_units(commentary, &scan, options.level);
    let keyed = key_units(units, &options.linkers);
    let lo = options.scope_from.unwrap_or(0);
    let hi = options.scope_to.unwrap_or(commentary.len());
    let in_scope = |u: &RawUnit| u.from >= lo && u.to <= hi;
    let ranks: Vec<Option<usize>> = keyed
        .iter()
        .map(|u| {
            u.key
                .as_ref()
                .and_then(|k| order.index_of(k))
                .map(|r| r.rank)
        })
        .collect();

    let mut slots: Vec<usize> = (0..keyed.len()).collect();
    // Resolved units first, in base order; unresolved ones (rank `None` — a
    // titleless orphan or a dangling linker) last, keyed `Infinity` and stable
    // in the order they were written, as `sortBodies` files an orphan body.
    let inside: Vec<usize> = (0..keyed.len())
        .filter(|&i| in_scope(&keyed[i].raw))
        .collect();
    let mut sorted = inside.clone();
    sorted.sort_by_key(|&a| (ranks[a].is_none(), ranks[a].unwrap_or(0), a));
    for (slot, target) in inside.into_iter().zip(sorted) {
        slots[slot] = target;
    }

    let mut out = String::with_capacity(commentary.len());
    let mut cursor = 0usize;
    let mut moved = 0usize;
    let mut placed_of: Vec<Option<usize>> = vec![None; keyed.len()];
    for slot in 0..keyed.len() {
        let target = slots[slot];
        if target != slot {
            moved += 1;
        }
        placed_of[target] = Some(slot);
        out.push_str(&commentary[cursor..keyed[slot].raw.from]);
        out.push_str(&commentary[keyed[target].raw.from..keyed[target].raw.to]);
        cursor = keyed[slot].raw.to;
    }
    out.push_str(&commentary[cursor..]);

    let results: Vec<UnitResult> = keyed
        .iter()
        .enumerate()
        .map(|(idx, u)| {
            let placed = placed_of[idx].unwrap_or(idx);
            UnitResult {
                index: idx,
                from: u.raw.from,
                to: u.raw.to,
                key: u.key.clone(),
                source: u.source.to_owned(),
                rank: ranks[idx],
                in_scope: in_scope(&u.raw),
                placed,
                moved: placed != idx,
            }
        })
        .collect();
    let unlinked: Vec<UnitResult> = results
        .iter()
        .filter(|u| u.rank.is_none())
        .cloned()
        .collect();
    SortResult {
        text: out,
        moved,
        units: results,
        unlinked,
        base: order.clone(),
    }
}

// ---------------------------------------------------------------- notes

/// How the commentary's own notes meet the base text's footnote flow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interweave {
    Reserve,
    Append,
}

impl Interweave {
    fn as_str(self) -> &'static str {
        match self {
            Interweave::Reserve => "reserve",
            Interweave::Append => "append",
        }
    }
}

/// What a note plan may be asked for.
#[derive(Debug, Clone, Default)]
pub struct NotePlanOptions {
    /// `reserve` (default): own channel at the foot; `append`: own channel at
    /// the end.
    pub interweave: Option<Interweave>,
    /// The channel name the commentary's notes are given.
    pub channel: Option<String>,
    pub lang: Option<String>,
    /// Keys for the sorted commentary's units, when they are not on anchors or
    /// headings.
    pub linkers: Vec<Option<String>>,
    pub level: Option<u32>,
}

/// One note as the combined document places and numbers it.
#[derive(Debug, Clone, PartialEq)]
pub struct PlannedNote {
    pub side: String,
    /// The commentary unit the note is written in, or none for a base note.
    pub unit: Option<usize>,
    pub from: usize,
    pub to: usize,
    pub command: String,
    /// The series that numbers the note.
    pub series: String,
    /// 1-based number within its series.
    pub number: usize,
    /// The note this one is nested under: a base note for a commentary note, or
    /// its parent note.
    pub under: Option<usize>,
    pub placement: String,
}

/// The note flow of a base text and its sorted commentary, as one plan.
#[derive(Debug, Clone)]
pub struct NotePlan {
    pub interweave: Interweave,
    pub channel: String,
    pub base: Vec<PlannedNote>,
    pub commentary: Vec<PlannedNote>,
    /// The `#ערוץ(…)` lines the combined document needs, in its language.
    pub declarations: Vec<String>,
}

fn detect_lang(scan: &Scan) -> &'static str {
    let mut he = 0usize;
    let mut en = 0usize;
    for n in &scan.nodes {
        if lang_of(&n.name) == "en" {
            en += 1;
        } else {
            he += 1;
        }
    }
    if en > he {
        "en"
    } else {
        "he"
    }
}

fn numbered(notes: &[BaseNote]) -> HashMap<usize, usize> {
    let mut count: HashMap<String, usize> = HashMap::new();
    let mut out: HashMap<usize, usize> = HashMap::new();
    for n in notes {
        let next = count.entry(n.channel.clone()).or_insert(0);
        *next += 1;
        out.insert(n.index, *next);
    }
    out
}

fn command_en(he: &str) -> Option<&'static str> {
    COMMANDS.iter().find(|c| c.he == he).map(|c| c.en)
}

fn say_command(name: &str, lang: &str) -> String {
    if lang == "en" {
        command_en(name).unwrap_or(name).to_owned()
    } else {
        name.to_owned()
    }
}

fn say_arg(key: &str, lang: &str) -> String {
    if lang != "en" {
        return key.to_owned();
    }
    match key {
        "ערוץ" => "channel",
        "מקור" => "source",
        "מיקום" => "placement",
        "אזור" => "region",
        "גובה" => "height",
        other => other,
    }
    .to_owned()
}

fn say_value(value: &str, lang: &str) -> String {
    if lang != "en" {
        return value.to_owned();
    }
    match value {
        "רגל" => "foot",
        "למעלה" => "top",
        "חוץ" => "outside",
        "פנים" => "inside",
        "ימין" => "right",
        "שמאל" => "left",
        "צד" => "side",
        "סוף_מדור" => "section",
        "סוף" => "document",
        "קובץ" => "file",
        "גוף" => "body",
        other => other,
    }
    .to_owned()
}

/// A `#ערוץ(…)` line for a channel's source and placement, in the document's
/// language (`channels.ts::channelLine`).
fn channel_line(name: &str, source: Option<&str>, placement: Option<&str>, lang: &str) -> String {
    let mut parts: Vec<String> = vec![format!("\"{name}\"")];
    if let Some(s) = source {
        parts.push(format!("{}: \"{}\"", say_arg("מקור", lang), s));
    }
    if let Some(p) = placement {
        parts.push(format!(
            "{}: \"{}\"",
            say_arg("מיקום", lang),
            say_value(p, lang)
        ));
    }
    format!("#{}({})", say_command("ערוץ", lang), parts.join(", "))
}

/// Plan the note flow when the commentary is laid beside its base text.
///
/// The two answers differ in the document, not in typography: `reserve` gives the
/// commentary's notes a reserved sequence of their own at the page foot, hanging
/// off the base's foot notes; `append` collects that same sequence at the end.
/// In both, the base text's notes keep the numbers they have in the base text
/// alone — no base note is ever renumbered to make room.
pub fn note_plan(order: &BaseOrder, commentary: &str, options: &NotePlanOptions) -> NotePlan {
    note_plan_with(&Rules::app(), order, commentary, options)
}

fn note_plan_with(
    rules: &Rules,
    order: &BaseOrder,
    commentary: &str,
    options: &NotePlanOptions,
) -> NotePlan {
    let interweave = options.interweave.unwrap_or(Interweave::Reserve);
    let channel = options
        .channel
        .clone()
        .unwrap_or_else(|| DEFAULT_PLAN_CHANNEL.to_owned());
    let base_numbers = numbered(&order.notes);
    let base: Vec<PlannedNote> = order
        .notes
        .iter()
        .map(|n| PlannedNote {
            side: "base".to_owned(),
            unit: None,
            from: n.from,
            to: n.to,
            command: n.command.clone(),
            series: n.channel.clone(),
            number: base_numbers.get(&n.index).copied().unwrap_or(1),
            under: n.parent,
            placement: "unchanged".to_owned(),
        })
        .collect();

    let scan = Scan::new(commentary);
    let units = parse_units(commentary, &scan, options.level);
    let keyed = key_units(units, &options.linkers);
    let lang = options
        .lang
        .clone()
        .unwrap_or_else(|| detect_lang(&scan).to_owned());
    let notes = notes_of(&scan, rules);
    let placement = match interweave {
        Interweave::Reserve => "foot",
        Interweave::Append => "end",
    };

    let mut next = 0usize;
    let mut commentary_notes: Vec<PlannedNote> = Vec::new();
    #[allow(clippy::explicit_counter_loop)]
    for n in &notes {
        let unit_index = unit_at(&keyed, n.from);
        let under = unit_index
            .and_then(|i| keyed[i].key.as_ref())
            .and_then(|k| order.index_of(k))
            .and_then(|r| r.in_note);
        next += 1;
        commentary_notes.push(PlannedNote {
            side: "commentary".to_owned(),
            unit: unit_index,
            from: n.from,
            to: n.to,
            command: n.command.clone(),
            series: channel.clone(),
            number: next,
            under,
            placement: placement.to_owned(),
        });
    }

    let declaration = match interweave {
        Interweave::Reserve => channel_line(&channel, Some(DEFAULT_CHANNEL), Some("רגל"), &lang),
        Interweave::Append => channel_line(&channel, None, Some("סוף"), &lang),
    };
    NotePlan {
        interweave,
        channel,
        base,
        commentary: commentary_notes,
        declarations: vec![declaration],
    }
}

/// A declaration's first positional argument, unquoted, as `channels.ts` reads it.
fn declaration_channel(text: &str, splitter: &ArgSplitter, n: &Node) -> Option<String> {
    let (a, b) = n.args?;
    for (ga, gb) in splitter.split(text, a, b) {
        if top_level_colon(text, ga, gb).is_some() {
            continue;
        }
        let raw = &text[ga..gb];
        let s = js_trim(raw);
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"' {
            let inner = &s[1..s.len() - 1];
            let mut out = String::with_capacity(inner.len());
            let mut chars = inner.chars();
            while let Some(c) = chars.next() {
                if c == '\\' {
                    match chars.next() {
                        Some(next) if next != '\n' => out.push(next),
                        Some(next) => {
                            out.push('\\');
                            out.push(next);
                        }
                        None => out.push('\\'),
                    }
                } else {
                    out.push(c);
                }
            }
            return (!out.is_empty()).then_some(out);
        }
        return (!s.is_empty()).then(|| s.to_owned());
    }
    None
}

/// Write a channel's `#ערוץ(…)` declaration into `text`, replacing the one it
/// replaces.
///
/// The line goes at the top when there was none — a channel is declared once,
/// above the text it names. When the document already stood under the channel,
/// that line is rewritten rather than a second one added. Only a declaration
/// that has a line to itself is the document's own; one inside a sentence is
/// somebody's prose and is left exactly where it is. `declaration` is written
/// verbatim; `None` (or an empty channel) leaves the text untouched.
///
/// This was `linked.ts`'s `withDeclaration`, reading the declarations through
/// `channels.ts` in the view; it reads them off the engine's own call tree now.
pub fn write_declaration(text: &str, channel: &str, declaration: Option<&str>) -> (String, bool) {
    let Some(declaration) = declaration else {
        return (text.to_owned(), false);
    };
    if declaration.is_empty() || channel.is_empty() {
        return (text.to_owned(), false);
    }
    let scan = Scan::new(text);
    let mut lines: Vec<(usize, usize)> = Vec::new();
    for n in &scan.nodes {
        if !n.hash || canonical_name(&n.name) != "ערוץ" {
            continue;
        }
        if declaration_channel(text, &scan.splitter, n).as_deref() != Some(channel) {
            continue;
        }
        let from = text[..n.from].rfind('\n').map_or(0, |i| i + 1);
        let to = text[n.to..].find('\n').map_or(text.len(), |i| n.to + i);
        if !js_trim(&text[from..n.from]).is_empty() || !js_trim(&text[n.to..to]).is_empty() {
            continue;
        }
        lines.push((from, to));
    }
    if lines.is_empty() {
        let mut out = String::with_capacity(declaration.len() + 1 + text.len());
        out.push_str(declaration);
        out.push('\n');
        out.push_str(text);
        return (out, true);
    }
    let mut out = text.to_owned();
    let mut changed = false;
    for (i, &(from, to)) in lines.iter().enumerate().rev() {
        let keep = if i == 0 { declaration } else { "" };
        if &out[from..to] == keep {
            continue;
        }
        out.replace_range(from..to, keep);
        changed = true;
    }
    (out, changed)
}

// ---------------------------------------------------------------- headings (#68)

/// What heading transfer may be asked for.
#[derive(Debug, Clone, Default)]
pub struct TransferOptions {
    /// Which base heading levels are copied; none means every level.
    pub levels: Option<Vec<u32>>,
    /// Only reference points inside this base source range (bytes) mirror
    /// headings.
    pub scope_from: Option<usize>,
    pub scope_to: Option<usize>,
    /// Added to each copied heading's level; a level below 1 becomes 1.
    pub shift: i64,
    /// The level whose headings open a commentary unit; default the shallowest.
    pub level: Option<u32>,
    /// The titles the sort was given for units, in the sorted text's order.
    pub linkers: Vec<Option<String>>,
    /// Language of the copied heading calls; default the commentary's own.
    pub lang: Option<String>,
}

/// One heading `transfer_headings` placed, with where it landed.
#[derive(Debug, Clone, PartialEq)]
pub struct PlacedHeading {
    /// Range of the generated block (marker, heading and its newline) in the
    /// result, in bytes.
    pub from: usize,
    pub to: usize,
    /// The level the heading is written at.
    pub level: u32,
    /// The base heading's normalised title.
    pub title: String,
    /// The base heading's source range.
    pub base_from: usize,
    pub base_to: usize,
    /// The commentary unit the heading stands before.
    pub unit: usize,
}

/// The answer to one heading transfer.
#[derive(Debug, Clone)]
pub struct TransferResult {
    pub text: String,
    pub inserted: Vec<PlacedHeading>,
    /// Units whose reference had no heading to copy, or stood outside the scope.
    pub skipped: usize,
}

fn clamp_level(level: i64) -> u32 {
    level.max(1) as u32
}

/// The heading call for a level, in the language the commentary is written in.
fn heading_call(level: u32, title_markup: &str, lang: &str) -> String {
    let lvl = level.max(1);
    if lvl <= MAX_NAMED_LEVEL {
        let prefix = if lang == "en" { "h" } else { "כותרת" };
        format!("#{prefix}{lvl}[{title_markup}]")
    } else if lang == "en" {
        format!("#hlevel(level: {lvl})[{title_markup}]")
    } else {
        format!("#כותרת(רמה: {lvl})[{title_markup}]")
    }
}

/// The commentary without the headings a previous transfer placed, marker lines
/// and the newline after each removed too — the exact block `transfer_headings`
/// writes, so a regenerate puts back the same text it removed.
fn strip_transferred(text: &str) -> String {
    let scan = Scan::new(text);
    let mut blocks: Vec<(usize, usize)> = Vec::new();
    for n in &scan.nodes {
        if !matches!(n.role, Role::Heading { .. }) {
            continue;
        }
        let Some(mark) = marker_above(text, n) else {
            continue;
        };
        let to = if text.as_bytes().get(n.to) == Some(&b'\n') {
            n.to + 1
        } else {
            n.to
        };
        blocks.push((mark, to));
    }
    if blocks.is_empty() {
        return text.to_owned();
    }
    blocks.sort_by_key(|b| std::cmp::Reverse(b.0));
    let mut out = text.to_owned();
    for (from, to) in blocks {
        out.replace_range(from..to, "");
    }
    out
}

/// Mirror the base text's headings into the sorted commentary (#68).
///
/// At each sort boundary the base heading path active at that unit's reference
/// is copied in — filtered by `levels` and `scope`, shifted by `shift` — and only
/// the part that changed since the previous unit is written. An existing heading
/// of the writer's that already says the same thing is left alone rather than
/// duplicated.
///
/// The copy is version 1 of a draft, not a live link: running this again strips
/// the previous copies first and writes the headings the current sorted text
/// needs. A copied heading carries [`TRANSFER_MARKER`] above it, and the sort
/// reads that marker: a transferred heading is never promoted to a unit's
/// ordering key, so a second sort cannot re-order against its own furniture.
pub fn transfer_headings(
    commentary: &str,
    base: &str,
    options: &TransferOptions,
) -> TransferResult {
    transfer_headings_with(&Rules::app(), commentary, base, options)
}

fn transfer_headings_with(
    rules: &Rules,
    commentary: &str,
    base: &str,
    options: &TransferOptions,
) -> TransferResult {
    let order = base_order_with(base, rules);
    let stripped = strip_transferred(commentary);
    let scan = Scan::new(&stripped);
    let units = parse_units(&stripped, &scan, options.level);
    let keyed = key_units(units, &options.linkers);
    let lang = options
        .lang
        .clone()
        .unwrap_or_else(|| detect_lang(&scan).to_owned());
    let shift = options.shift;
    let levels: Option<HashSet<u32>> = options.levels.as_ref().map(|v| v.iter().copied().collect());
    let lo = options.scope_from.unwrap_or(0) as i64;
    let hi = options.scope_to.unwrap_or(base.len()) as i64;

    let mut skipped = 0usize;
    let mut last_path: Vec<usize> = Vec::new();
    struct Insertion {
        at: usize,
        block: String,
        heading: HeadingRef,
        level: u32,
        unit: usize,
    }
    let mut inserts: Vec<Insertion> = Vec::new();

    for u in &keyed {
        let r = u.key.as_ref().and_then(|k| order.index_of(k));
        let Some(r) = r else {
            skipped += 1;
            continue;
        };
        if r.rank_from < lo || r.rank_from > hi {
            skipped += 1;
            continue;
        }
        let desired: Vec<&HeadingRef> = r
            .path
            .iter()
            .filter(|h| {
                (h.from as i64) >= lo
                    && (h.from as i64) <= hi
                    && levels.as_ref().is_none_or(|s| s.contains(&h.level))
            })
            .collect();
        if desired.is_empty() {
            skipped += 1;
            last_path.clear();
            continue;
        }
        let mut common = 0usize;
        while common < last_path.len()
            && common < desired.len()
            && last_path[common] == desired[common].from
        {
            common += 1;
        }
        let own = u
            .raw
            .own_heading
            .map(|hi| heading_title(&scan, &scan.nodes[hi]))
            .unwrap_or_default();
        let own_level = u.raw.own_heading.map(|hi| heading_level(&scan.nodes[hi]));
        #[allow(clippy::needless_range_loop)]
        for i in common..desired.len() {
            let h = desired[i];
            let level = if h.level_fixed {
                h.level
            } else {
                clamp_level(h.level as i64 + shift)
            };
            // The writer already has this heading at the boundary; do not print
            // it twice. It is skipped only when it says the same words at the
            // same level.
            if i == common
                && u.raw.own_heading.is_some()
                && own == h.title
                && own_level == Some(level)
            {
                continue;
            }
            let markup = if level == h.level {
                base[h.from..h.to].to_owned()
            } else {
                heading_call(level, &base[h.title_from..h.title_to], &lang)
            };
            let block = format!("{TRANSFER_MARKER}\n{markup}\n");
            inserts.push(Insertion {
                at: u.raw.from,
                block,
                heading: h.clone(),
                level,
                unit: u.raw.index,
            });
        }
        last_path = desired.iter().map(|h| h.from).collect();
    }

    let mut out = String::new();
    let mut cursor = 0usize;
    let mut inserted: Vec<PlacedHeading> = Vec::new();
    for ins in inserts {
        out.push_str(&stripped[cursor..ins.at]);
        let from = out.len();
        out.push_str(&ins.block);
        inserted.push(PlacedHeading {
            from,
            to: out.len(),
            level: ins.level,
            title: ins.heading.title.clone(),
            base_from: ins.heading.from,
            base_to: ins.heading.to,
            unit: ins.unit,
        });
        cursor = ins.at;
    }
    out.push_str(&stripped[cursor..]);
    TransferResult {
        text: out,
        inserted,
        skipped,
    }
}

// ---------------------------------------------------------------- the service

fn offset_json(v: i64, base: Option<&Utf16Table>) -> Value {
    if v < 0 {
        json!(-1)
    } else {
        match base {
            Some(t) => json!(t.at(v as usize) as i64),
            None => json!(v),
        }
    }
}

fn heading_json(h: &HeadingRef, base: Option<&Utf16Table>) -> Value {
    let conv = |b: usize| -> usize { base.map_or(b, |t| t.at(b)) };
    json!({
        "level": h.level,
        "title": &h.title,
        "key": &h.key,
        "from": conv(h.from),
        "to": conv(h.to),
        "titleFrom": conv(h.title_from),
        "titleTo": conv(h.title_to),
        "levelFixed": h.level_fixed,
    })
}

fn reference_json(r: &BaseReference, base: Option<&Utf16Table>) -> Value {
    json!({
        "key": &r.key,
        "title": &r.title,
        "rank": r.rank,
        "from": offset_json(r.from, base),
        "to": offset_json(r.to, base),
        "rankFrom": offset_json(r.rank_from, base),
        "kind": r.kind.as_str(),
        "level": r.level,
        "inNote": r.in_note,
        "path": r.path.iter().map(|h| heading_json(h, base)).collect::<Vec<_>>(),
    })
}

fn note_json(n: &BaseNote, base: Option<&Utf16Table>) -> Value {
    json!({
        "index": n.index,
        "from": base.map_or(n.from, |t| t.at(n.from)),
        "to": base.map_or(n.to, |t| t.at(n.to)),
        "command": &n.command,
        "channel": &n.channel,
        "depth": n.depth,
        "parent": n.parent,
    })
}

fn base_order_json(order: &BaseOrder, base: Option<&Utf16Table>) -> Value {
    json!({
        "references": order.references.iter().map(|r| reference_json(r, base)).collect::<Vec<_>>(),
        "notes": order.notes.iter().map(|n| note_json(n, base)).collect::<Vec<_>>(),
        "headings": order.headings.iter().map(|h| heading_json(h, base)).collect::<Vec<_>>(),
    })
}

fn unit_json(u: &UnitResult, commentary: &Utf16Table) -> Value {
    json!({
        "index": u.index,
        "from": commentary.at(u.from),
        "to": commentary.at(u.to),
        "key": &u.key,
        "source": &u.source,
        "rank": u.rank,
        "inScope": u.in_scope,
        "placed": u.placed,
        "moved": u.moved,
    })
}

fn planned_json(n: &PlannedNote, text: Option<&Utf16Table>) -> Value {
    json!({
        "side": &n.side,
        "unit": n.unit,
        "from": text.map_or(n.from, |t| t.at(n.from)),
        "to": text.map_or(n.to, |t| t.at(n.to)),
        "command": &n.command,
        "series": &n.series,
        "number": n.number,
        "under": n.under,
        "placement": &n.placement,
    })
}

fn transfer_json(result: &TransferResult, base: &Utf16Table) -> Value {
    let text_table = Utf16Table::new(&result.text);
    let inserted: Vec<Value> = result
        .inserted
        .iter()
        .map(|h| {
            json!({
                "from": text_table.at(h.from),
                "to": text_table.at(h.to),
                "level": h.level,
                "title": &h.title,
                "baseFrom": base.at(h.base_from),
                "baseTo": base.at(h.base_to),
                "unit": h.unit,
            })
        })
        .collect();
    json!({
        "text": &result.text,
        "inserted": inserted,
        "skipped": result.skipped,
    })
}

/// The base of a request: the base text, or a list of titles for an explicit
/// order. The text travels beside the order so offsets can be converted.
fn base_of<'a>(v: &'a Value, rules: &Rules) -> Result<(BaseOrder, Option<&'a str>), Reply> {
    match v.get("base") {
        Some(Value::String(text)) => Ok((base_order_with(text, rules), Some(text.as_str()))),
        Some(Value::Array(items)) => {
            let mut titles: Vec<String> = Vec::with_capacity(items.len());
            for item in items {
                match item.as_str() {
                    Some(s) => titles.push(s.to_owned()),
                    None => {
                        return Err(Reply::fail("linked: every title in base must be a string"))
                    }
                }
            }
            Ok((explicit_order(&titles), None))
        }
        Some(_) => Err(Reply::fail(
            "linked: base is the base text or a list of titles",
        )),
        None => Err(Reply::fail("malformed linked request: base is required")),
    }
}

fn linkers_of(options: &Value) -> Result<Vec<Option<String>>, Reply> {
    let Some(list) = options.get("linkers") else {
        return Ok(Vec::new());
    };
    if list.is_null() {
        return Ok(Vec::new());
    }
    let Some(items) = list.as_array() else {
        return Err(Reply::fail("linked: linkers is a list of titles"));
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.is_null() {
            out.push(None);
        } else if let Some(s) = item.as_str() {
            out.push(Some(s.to_owned()));
        } else {
            return Err(Reply::fail("linked: a linker is a title or null"));
        }
    }
    Ok(out)
}

fn level_of(options: &Value) -> Result<Option<u32>, Reply> {
    match options.get("level") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_u64() {
            Some(n) if n >= 1 => Ok(Some(n as u32)),
            _ => Err(Reply::fail("linked: level is a heading level from 1")),
        },
    }
}

fn scope_of(options: &Value, base: Option<&str>) -> Result<(Option<usize>, Option<usize>), Reply> {
    let Some(scope) = options.get("scope") else {
        return Ok((None, None));
    };
    if scope.is_null() {
        return Ok((None, None));
    }
    let Some(obj) = scope.as_object() else {
        return Err(Reply::fail("linked: scope is an object of from and to"));
    };
    let convert = |key: &str| -> Result<Option<usize>, Reply> {
        let Some(v) = obj.get(key) else {
            return Ok(None);
        };
        if v.is_null() {
            return Ok(None);
        }
        let Some(raw) = v.as_u64() else {
            return Err(Reply::fail(format!(
                "linked: scope.{key} is an offset in the text"
            )));
        };
        let text =
            base.ok_or_else(|| Reply::fail("linked: a scope needs the text it measures against"))?;
        match utf16_to_byte(text, raw as usize) {
            Some(byte) => Ok(Some(byte)),
            None => Err(Reply::fail(format!(
                "linked: scope.{key} is not a character boundary"
            ))),
        }
    };
    let from = convert("from")?;
    let to = convert("to")?;
    Ok((from, to))
}

fn lang_of_option(options: &Value) -> Result<Option<String>, Reply> {
    match options.get("lang") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s == "he" || s == "en" => Ok(Some(s.clone())),
        Some(_) => Err(Reply::fail("linked: lang is \"he\" or \"en\"")),
    }
}

fn interweave_of(options: &Value) -> Result<Option<Interweave>, Reply> {
    match options.get("interweave") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s == "reserve" => Ok(Some(Interweave::Reserve)),
        Some(Value::String(s)) if s == "append" => Ok(Some(Interweave::Append)),
        Some(_) => Err(Reply::fail(
            "linked: interweave is \"reserve\" or \"append\"",
        )),
    }
}

fn levels_of(options: &Value) -> Result<Option<Vec<u32>>, Reply> {
    match options.get("levels") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                match item.as_u64() {
                    Some(n) if n >= 1 => out.push(n as u32),
                    _ => return Err(Reply::fail("linked: levels is a list of heading levels")),
                }
            }
            Ok(Some(out))
        }
        Some(_) => Err(Reply::fail("linked: levels is a list of heading levels")),
    }
}

fn shift_of(options: &Value) -> Result<i64, Reply> {
    match options.get("shift") {
        None | Some(Value::Null) => Ok(0),
        Some(v) => v
            .as_i64()
            .ok_or_else(|| Reply::fail("linked: shift is a whole number of levels")),
    }
}

fn sort_options(options: &Value, commentary: &str) -> Result<SortOptions, Reply> {
    let (scope_from, scope_to) = scope_of(options, Some(commentary))?;
    Ok(SortOptions {
        scope_from,
        scope_to,
        level: level_of(options)?,
        linkers: linkers_of(options)?,
    })
}

fn note_plan_options(options: &Value) -> Result<NotePlanOptions, Reply> {
    let channel = match options.get("channel") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return Err(Reply::fail("linked: channel is a channel name")),
    };
    Ok(NotePlanOptions {
        interweave: interweave_of(options)?,
        channel,
        lang: lang_of_option(options)?,
        linkers: linkers_of(options)?,
        level: level_of(options)?,
    })
}

fn transfer_options(options: &Value, base: &str) -> Result<TransferOptions, Reply> {
    let (scope_from, scope_to) = scope_of(options, Some(base))?;
    Ok(TransferOptions {
        levels: levels_of(options)?,
        scope_from,
        scope_to,
        shift: shift_of(options)?,
        level: level_of(options)?,
        linkers: linkers_of(options)?,
        lang: lang_of_option(options)?,
    })
}

/// `linked`: ordering a peirush by its base text's references (#64), the note
/// flow when the two are laid side by side, and the base's headings mirrored
/// into the sorted commentary (#68). See the module header for the operations.
pub fn linked_request(input: &str) -> Reply {
    let v: Value = match serde_json::from_str(input) {
        Ok(v) => v,
        Err(e) => return Reply::fail(format!("malformed linked request: {e}")),
    };
    let empty = Value::Object(serde_json::Map::new());
    let options = v.get("options").unwrap_or(&empty);
    let rules = Rules::app();
    match v.get("op").and_then(Value::as_str).unwrap_or("base-order") {
        "base-order" => {
            let Some(base) = v.get("base").and_then(Value::as_str) else {
                return Reply::fail("linked: base-order needs base, the base text");
            };
            let order = base_order_with(base, &rules);
            let base_table = Utf16Table::new(base);
            Reply::ok(base_order_json(&order, Some(&base_table)))
        }
        "explicit-order" => {
            let Some(items) = v.get("titles").and_then(Value::as_array) else {
                return Reply::fail("linked: explicit-order needs titles, a list of strings");
            };
            let mut titles = Vec::with_capacity(items.len());
            for item in items {
                let Some(s) = item.as_str() else {
                    return Reply::fail("linked: every title must be a string");
                };
                titles.push(s.to_owned());
            }
            Reply::ok(base_order_json(&explicit_order(&titles), None))
        }
        "sort" => {
            let Some(commentary) = v.get("commentary").and_then(Value::as_str) else {
                return Reply::fail("linked: sort needs commentary, the text to sort");
            };
            let (order, base) = match base_of(&v, &rules) {
                Ok(x) => x,
                Err(r) => return r,
            };
            let options = match sort_options(options, commentary) {
                Ok(o) => o,
                Err(r) => return r,
            };
            let result = sort_commentary(commentary, &order, &options);
            let commentary_table = Utf16Table::new(commentary);
            let base_table = base.map(Utf16Table::new);
            Reply::ok(json!({
                "text": &result.text,
                "moved": result.moved,
                "units": result.units.iter().map(|u| unit_json(u, &commentary_table)).collect::<Vec<_>>(),
                "unlinked": result.unlinked.iter().map(|u| unit_json(u, &commentary_table)).collect::<Vec<_>>(),
                "order": base_order_json(&result.base, base_table.as_ref()),
            }))
        }
        "note-plan" => {
            let Some(commentary) = v.get("commentary").and_then(Value::as_str) else {
                return Reply::fail("linked: note-plan needs commentary, the sorted commentary");
            };
            let (order, base) = match base_of(&v, &rules) {
                Ok(x) => x,
                Err(r) => return r,
            };
            let options = match note_plan_options(options) {
                Ok(o) => o,
                Err(r) => return r,
            };
            let plan = note_plan_with(&rules, &order, commentary, &options);
            let base_table = base.map(Utf16Table::new);
            let commentary_table = Utf16Table::new(commentary);
            Reply::ok(json!({
                "interweave": plan.interweave.as_str(),
                "channel": &plan.channel,
                "base": plan.base.iter().map(|n| planned_json(n, base_table.as_ref())).collect::<Vec<_>>(),
                "commentary": plan.commentary.iter().map(|n| planned_json(n, Some(&commentary_table))).collect::<Vec<_>>(),
                "declarations": &plan.declarations,
            }))
        }
        "transfer-headings" => {
            let Some(commentary) = v.get("commentary").and_then(Value::as_str) else {
                return Reply::fail(
                    "linked: transfer-headings needs commentary, the sorted commentary",
                );
            };
            let Some(base) = v.get("base").and_then(Value::as_str) else {
                return Reply::fail("linked: transfer-headings needs base, the base text");
            };
            let options = match transfer_options(options, base) {
                Ok(o) => o,
                Err(r) => return r,
            };
            let result = transfer_headings_with(&rules, commentary, base, &options);
            let base_table = Utf16Table::new(base);
            Reply::ok(transfer_json(&result, &base_table))
        }
        "write-declaration" => {
            let Some(text) = v.get("text").and_then(Value::as_str) else {
                return Reply::fail("linked: write-declaration needs text, the document text");
            };
            let Some(channel) = v.get("channel").and_then(Value::as_str) else {
                return Reply::fail(
                    "linked: write-declaration needs channel, the channel to declare",
                );
            };
            let declaration = v.get("declaration").and_then(Value::as_str);
            let (text, declared) = write_declaration(text, channel, declaration);
            Reply::ok(json!({"text": text, "declared": declared}))
        }
        other => Reply::fail(format!("linked: unknown operation {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Join lines with real newlines.
    fn doc(lines: &[&str]) -> String {
        format!("{}\n", lines.join("\n"))
    }

    /// A base text with two chapters, one anchor inside a footnote and one at
    /// the end.
    fn base_text() -> String {
        doc(&[
            "#כותרת1[בראשית]",
            "#הערה[טקסט#עוגן(\"פנים\")]",
            "#כותרת1[נח]",
            "#עוגן(\"אחרית\")",
            "סוף.",
        ])
    }

    /// Three commentary units, written in an order that is not the base's.
    fn commentary_text() -> String {
        doc(&[
            "#עוגן(\"אחרית\")",
            "יחיד אחרית.",
            "",
            "#עוגן(\"בראשית\")",
            "יחיד בראשית.",
            "",
            "#עוגן(\"פנים\")",
            "יחיד פנים#הערה[הערת הפירוש].",
        ])
    }

    fn sorted_commentary_text() -> String {
        doc(&[
            "#עוגן(\"בראשית\")",
            "יחיד בראשית.",
            "",
            "#עוגן(\"פנים\")",
            "יחיד פנים#הערה[הערת הפירוש].",
            "",
            "#עוגן(\"אחרית\")",
            "יחיד אחרית.",
        ])
    }

    fn tree_base() -> String {
        doc(&[
            "#כותרת1[ספר א]",
            "טקסט.",
            "#כותרת2[פרק א]",
            "טקסט.",
            "#כותרת2[פרק ב]",
            "טקסט.",
            "#כותרת1[ספר ב]",
            "טקסט.",
        ])
    }

    fn tree_commentary() -> String {
        doc(&[
            "#עוגן(\"פרק ב\")",
            "תוכן פרק ב.",
            "",
            "#עוגן(\"ספר א\")",
            "תוכן ספר א.",
            "",
            "#עוגן(\"פרק א\")",
            "תוכן פרק א.",
        ])
    }

    fn sorted_tree() -> String {
        doc(&[
            "#עוגן(\"ספר א\")",
            "תוכן ספר א.",
            "",
            "#עוגן(\"פרק א\")",
            "תוכן פרק א.",
            "",
            "#עוגן(\"פרק ב\")",
            "תוכן פרק ב.",
        ])
    }

    // ------------------------------------------------- the reference order of A

    #[test]
    fn the_base_references_are_its_headings_and_anchors_in_source_order() {
        let text = base_text();
        let order = base_order(&text);
        let keys: Vec<&str> = order.references.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys, ["בראשית", "פנים", "נח", "אחרית"]);
        let ranks: Vec<usize> = order.references.iter().map(|r| r.rank).collect();
        assert_eq!(ranks, [0, 1, 2, 3]);
        let panim = order
            .index_of("פנים")
            .expect("an anchor inside a footnote is a reference of its own");
        assert_eq!(panim.kind, RefKind::Anchor);
        assert_eq!(panim.in_note, Some(0));
        let bereshit = order.index_of("בראשית").expect("a heading reference");
        assert_eq!(bereshit.in_note, None);
        assert_eq!(bereshit.kind, RefKind::Heading);
        assert_eq!(bereshit.level, Some(1));
        let channels: Vec<&str> = order.notes.iter().map(|n| n.channel.as_str()).collect();
        assert_eq!(channels, ["הערה"]);
    }

    #[test]
    fn an_explicit_order_keeps_one_rank_per_distinct_title() {
        let titles: Vec<String> = ["נח", "בראשית", "נח"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let order = explicit_order(&titles);
        let keys: Vec<&str> = order.references.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys, ["נח", "בראשית"]);
        let ranks: Vec<usize> = order.references.iter().map(|r| r.rank).collect();
        assert_eq!(ranks, [0, 1]);
        assert_eq!(order.references[0].from, -1);
        assert_eq!(order.references[0].to, -1);
        assert_eq!(order.references[0].kind, RefKind::Explicit);
    }

    // ------------------------------------------------------------- the sort

    #[test]
    fn the_units_are_sorted_into_the_base_texts_reference_order() {
        let order = base_order(&base_text());
        let result = sort_commentary(&commentary_text(), &order, &SortOptions::default());
        assert_eq!(result.text, sorted_commentary_text());
        assert_eq!(result.moved, 3);
        assert!(result.unlinked.is_empty());
        let units: Vec<(Option<&str>, Option<usize>, usize)> = result
            .units
            .iter()
            .map(|u| (u.key.as_deref(), u.rank, u.placed))
            .collect();
        assert_eq!(
            units,
            [
                (Some("אחרית"), Some(3), 2),
                (Some("בראשית"), Some(0), 0),
                (Some("פנים"), Some(1), 1),
            ]
        );
        assert!(result.units.iter().all(|u| u.source == "anchor"));
    }

    #[test]
    fn sorting_twice_is_one_sort() {
        let order = base_order(&base_text());
        let once = sort_commentary(&commentary_text(), &order, &SortOptions::default());
        let twice = sort_commentary(&once.text, &order, &SortOptions::default());
        assert_eq!(twice.text, once.text);
        assert_eq!(twice.moved, 0);

        let sorted = sort_commentary(&sorted_commentary_text(), &order, &SortOptions::default());
        assert_eq!(sorted.text, sorted_commentary_text());
        assert_eq!(sorted.moved, 0);
    }

    #[test]
    fn units_with_the_same_rank_keep_their_written_order() {
        let base = doc(&["#עוגן(\"ראשון\")", "#עוגן(\"שני\")"]);
        let b = doc(&[
            "#עוגן(\"שני\")",
            "אחר כך.",
            "",
            "#עוגן(\"ראשון\")",
            "ראשון א.",
            "",
            "#עוגן(\"ראשון\")",
            "ראשון ב.",
        ]);
        let order = base_order(&base);
        let out = sort_commentary(&b, &order, &SortOptions::default()).text;
        assert_eq!(
            out,
            doc(&[
                "#עוגן(\"ראשון\")",
                "ראשון א.",
                "",
                "#עוגן(\"ראשון\")",
                "ראשון ב.",
                "",
                "#עוגן(\"שני\")",
                "אחר כך.",
            ])
        );
    }

    // -------------------------- the key is a title that is set, not a header

    /// The lexer counts UTF-16 code units (#443); every range this module
    /// slices is a byte range. A character outside the BMP is where the two
    /// readings part by the most (two code units, four bytes), so it is put in
    /// front of the anchors and of the units: a missing conversion would slice
    /// mid-character and a wrong one would rank the wrong unit.
    #[test]
    fn astral_text_before_a_reference_does_not_shift_it_or_the_sort() {
        let base = doc(&["😀 הקדמה", "#עוגן(\"א\")", "😀 טקסט", "#עוגן(\"ב\")"]);
        let order = base_order(&base);
        let keys: Vec<&str> = order.references.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys, ["א", "ב"]);
        let second = base.find("#עוגן(\"ב\")").unwrap();
        assert_eq!(order.references[1].from, second as i64);
        assert_eq!(
            &base[order.references[1].from as usize..order.references[1].to as usize],
            "#עוגן(\"ב\")"
        );

        let commentary = doc(&["😀 פסקה שנייה.", "", "😀 פסקה ראשונה."]);
        let sorted = sort_commentary(
            &commentary,
            &order,
            &SortOptions {
                linkers: vec![Some("ב".to_string()), Some("א".to_string())],
                ..Default::default()
            },
        );
        assert_eq!(sorted.moved, 2);
        assert_eq!(sorted.text, doc(&["😀 פסקה ראשונה.", "", "😀 פסקה שנייה."]));
        assert_eq!(sorted.units[0].key.as_deref(), Some("ב"));
        assert_eq!(sorted.units[0].rank, Some(1));
        assert_eq!(sorted.units[1].key.as_deref(), Some("א"));
        assert_eq!(sorted.units[1].rank, Some(0));

        let again = sort_commentary(
            &sorted.text,
            &order,
            &SortOptions {
                linkers: vec![Some("א".to_string()), Some("ב".to_string())],
                ..Default::default()
            },
        );
        assert_eq!(again.moved, 0);
        assert_eq!(again.text, sorted.text);

        // The service still answers the anchor's place in UTF-16 units, which
        // after the astral character is shorter than its byte offset.
        let answer = answer(json!({"op": "base-order", "base": &base}));
        let from = answer["references"][1]["from"].as_i64().unwrap();
        assert_eq!(from, base[..second].encode_utf16().count() as i64);
        assert!(second > from as usize);
    }

    #[test]
    fn a_set_title_orders_a_unit_that_has_no_matching_header() {
        let base = doc(&[
            "#עוגן(\"where Rashi and the Tosafot differ\")",
            "#עוגן(\"לשון\")",
        ]);
        let b = doc(&[
            "#כותרת1[ויכוח]",
            "הפירוש הראשון.",
            "",
            "#כותרת1[לשון]",
            "הפירוש השני.",
        ]);
        let order = base_order(&base);
        let set = vec![
            Some("where Rashi and the Tosafot differ".to_string()),
            Some("לשון".to_string()),
        ];
        let result = sort_commentary(
            &b,
            &order,
            &SortOptions {
                linkers: set,
                ..Default::default()
            },
        );
        assert_eq!(result.text, b);
        let swapped = sort_commentary(
            &b,
            &order,
            &SortOptions {
                linkers: vec![
                    Some("לשון".to_string()),
                    Some("where Rashi and the Tosafot differ".to_string()),
                ],
                ..Default::default()
            },
        );
        assert_eq!(
            swapped.text,
            doc(&[
                "#כותרת1[לשון]",
                "הפירוש השני.",
                "",
                "#כותרת1[ויכוח]",
                "הפירוש הראשון.",
            ])
        );
        assert!(swapped.units.iter().all(|u| u.source == "set"));
        let ranks: Vec<Option<usize>> = swapped.units.iter().map(|u| u.rank).collect();
        assert_eq!(ranks, [Some(1), Some(0)]);
    }

    #[test]
    fn an_invisible_anchors_title_orders_the_unit_not_its_heading() {
        let base = doc(&["#עוגן(\"א\")", "#עוגן(\"ב\")"]);
        let b = doc(&[
            "#כותרת1[ב]",
            "שני.",
            "",
            "#עוגן(\"א\")",
            "#כותרת1[א]",
            "ראשון.",
        ]);
        let order = base_order(&base);
        let result = sort_commentary(&b, &order, &SortOptions::default());
        assert_eq!(
            result.text,
            doc(&[
                "#עוגן(\"א\")",
                "#כותרת1[א]",
                "ראשון.",
                "",
                "#כותרת1[ב]",
                "שני.",
            ])
        );
        let sources: Vec<&str> = result.units.iter().map(|u| u.source.as_str()).collect();
        assert_eq!(sources, ["heading", "anchor"]);
    }

    #[test]
    fn headings_are_the_automatic_linkers() {
        let base = doc(&["#כותרת1[#הדגשה[שבת]]", "#כותרת1[עירובין]"]);
        let b = doc(&["#כותרת1[עירובין]", "תוכן ב.", "", "#כותרת1[שבת]", "תוכן א."]);
        let order = base_order(&base);
        let result = sort_commentary(&b, &order, &SortOptions::default());
        assert_eq!(
            result.text,
            doc(&["#כותרת1[שבת]", "תוכן א.", "", "#כותרת1[עירובין]", "תוכן ב.",])
        );
        assert!(result.units.iter().all(|u| u.source == "heading"));
    }

    // ------------------------------------------------------ stable, scoped

    #[test]
    fn a_dangling_linker_sorts_last_and_is_reported_unlinked() {
        let base = doc(&[
            "#עוגן(\"א\")",
            "#עוגן(\"ב\")",
            "#עוגן(\"ג\")",
            "#עוגן(\"ד\")",
        ]);
        let b = doc(&[
            "#עוגן(\"ד\")",
            "ד.",
            "",
            "#עוגן(\"א\")",
            "א.",
            "",
            "#עוגן(\"לא קיים\")",
            "יתום.",
            "",
            "#עוגן(\"ג\")",
            "ג.",
            "",
            "#עוגן(\"ב\")",
            "ב.",
        ]);
        let order = base_order(&base);
        let result = sort_commentary(&b, &order, &SortOptions::default());
        assert_eq!(
            result.text,
            doc(&[
                "#עוגן(\"א\")",
                "א.",
                "",
                "#עוגן(\"ב\")",
                "ב.",
                "",
                "#עוגן(\"ג\")",
                "ג.",
                "",
                "#עוגן(\"ד\")",
                "ד.",
                "",
                "#עוגן(\"לא קיים\")",
                "יתום.",
            ])
        );
        let unlinked: Vec<Option<&str>> =
            result.unlinked.iter().map(|u| u.key.as_deref()).collect();
        assert_eq!(unlinked, [Some("לא קיים")]);
        assert_eq!(result.units[2].placed, 4);
        assert!(result.units[2].moved);
        assert_eq!(result.moved, 5);
        let twice = sort_commentary(&result.text, &order, &SortOptions::default());
        assert_eq!(twice.text, result.text);
        assert_eq!(twice.moved, 0);
    }

    #[test]
    fn a_unit_with_no_title_is_an_orphan_and_sorts_last() {
        let base = doc(&["#עוגן(\"א\")", "#עוגן(\"ב\")"]);
        let b = doc(&["פסקה א.", "", "פסקה יתומה.", "", "פסקה ב."]);
        let order = base_order(&base);
        let linkers = vec![Some("א".to_string()), None, Some("ב".to_string())];
        let result = sort_commentary(
            &b,
            &order,
            &SortOptions {
                linkers,
                ..Default::default()
            },
        );
        assert_eq!(
            result.text,
            doc(&["פסקה א.", "", "פסקה ב.", "", "פסקה יתומה."])
        );
        assert_eq!(result.moved, 2);
        assert_eq!(result.units[1].source, "none");
        assert_eq!(result.units[1].rank, None);
        assert_eq!(result.units[1].placed, 2);
        let unlinked: Vec<Option<&str>> =
            result.unlinked.iter().map(|u| u.key.as_deref()).collect();
        assert_eq!(unlinked, [None]);
        let twice = sort_commentary(
            &result.text,
            &order,
            &SortOptions {
                linkers: vec![Some("א".to_string()), Some("ב".to_string()), None],
                ..Default::default()
            },
        );
        assert_eq!(twice.text, result.text);
        assert_eq!(twice.moved, 0);
    }

    #[test]
    fn the_resolving_corpus_sorts_five_units_and_files_the_unresolved_last() {
        let base = doc(&[
            "#כותרת1[משנה א]",
            "#כותרת1[משנה ב]",
            "#כותרת1[משנה ג]",
            "#כותרת1[משנה ד]",
            "#כותרת1[משנה ה]",
        ]);
        let b = doc(&[
            "פירוש לה.",
            "",
            "פירוש לא.",
            "",
            "פירוש ראשון לב.",
            "",
            "פירוש יתום.",
            "",
            "פירוש שני לב.",
            "",
            "פירוש לג.",
            "",
            "פירוש בלי כותרת.",
            "",
            "פירוש לד.",
        ]);
        let order = base_order(&base);
        let linkers = vec![
            Some("משנה ה".to_string()),
            Some("משנה א".to_string()),
            Some("משנה ב".to_string()),
            Some("לא קיים".to_string()),
            Some("משנה ב".to_string()),
            Some("משנה ג".to_string()),
            None,
            Some("משנה ד".to_string()),
        ];
        let result = sort_commentary(
            &b,
            &order,
            &SortOptions {
                linkers,
                ..Default::default()
            },
        );
        assert_eq!(
            result.text,
            doc(&[
                "פירוש לא.",
                "",
                "פירוש ראשון לב.",
                "",
                "פירוש שני לב.",
                "",
                "פירוש לג.",
                "",
                "פירוש לד.",
                "",
                "פירוש לה.",
                "",
                "פירוש יתום.",
                "",
                "פירוש בלי כותרת.",
            ])
        );
        assert_eq!(result.moved, 8);
        let placed: Vec<usize> = result.units.iter().map(|u| u.placed).collect();
        assert_eq!(placed, [5, 0, 1, 6, 2, 3, 7, 4]);
        let unlinked: Vec<Option<&str>> =
            result.unlinked.iter().map(|u| u.key.as_deref()).collect();
        assert_eq!(unlinked, [Some("לא קיים"), None]);
        // The last unit is the titleless orphan, and nothing is guessed at it.
        assert_eq!(result.units[6].placed, 7);
        assert_eq!(result.units[6].source, "none");
        let twice_linkers = vec![
            Some("משנה א".to_string()),
            Some("משנה ב".to_string()),
            Some("משנה ב".to_string()),
            Some("משנה ג".to_string()),
            Some("משנה ד".to_string()),
            Some("משנה ה".to_string()),
            Some("לא קיים".to_string()),
            None,
        ];
        let twice = sort_commentary(
            &result.text,
            &order,
            &SortOptions {
                linkers: twice_linkers,
                ..Default::default()
            },
        );
        assert_eq!(twice.text, result.text);
        assert_eq!(twice.moved, 0);
    }

    #[test]
    fn a_scope_sorts_only_whole_units_inside_it() {
        let order = base_order(&base_text());
        let whole = sort_commentary(&commentary_text(), &order, &SortOptions::default());
        let from = whole.units[1].from;
        let to = whole.units[1].to;
        let scoped = sort_commentary(
            &commentary_text(),
            &order,
            &SortOptions {
                scope_from: Some(from),
                scope_to: Some(to),
                ..Default::default()
            },
        );
        assert_eq!(scoped.moved, 0);
        assert_eq!(scoped.text, commentary_text());
        let in_scope: Vec<bool> = scoped.units.iter().map(|u| u.in_scope).collect();
        assert_eq!(in_scope, [false, true, false]);

        let pair = sort_commentary(
            &commentary_text(),
            &order,
            &SortOptions {
                scope_from: Some(whole.units[0].from),
                scope_to: Some(whole.units[1].to),
                ..Default::default()
            },
        );
        assert_eq!(
            pair.text,
            doc(&[
                "#עוגן(\"בראשית\")",
                "יחיד בראשית.",
                "",
                "#עוגן(\"אחרית\")",
                "יחיד אחרית.",
                "",
                "#עוגן(\"פנים\")",
                "יחיד פנים#הערה[הערת הפירוש].",
            ])
        );
    }

    // ------------------------------------------- the footnote-interweave toggle

    #[test]
    fn the_note_flow_is_two_documents_and_neither_renumbers_the_base() {
        let base = doc(&[
            "#כותרת1[בראשית]",
            "טקסט#הערה[בסיס #עוגן(\"פנים\")] ועוד#הערה[שנייה].",
        ]);
        let commentary = doc(&["#עוגן(\"פנים\")", "פירוש#הערה[הערת הפירוש]."]);
        let order = base_order(&base);
        let sorted = sort_commentary(&commentary, &order, &SortOptions::default());
        assert_eq!(sorted.units[0].rank, Some(1));

        let reserve = note_plan(&order, &sorted.text, &NotePlanOptions::default());
        let append = note_plan(
            &order,
            &sorted.text,
            &NotePlanOptions {
                interweave: Some(Interweave::Append),
                ..Default::default()
            },
        );

        let base_rows: Vec<(usize, &str, &str)> = reserve
            .base
            .iter()
            .map(|n| (n.number, n.series.as_str(), n.placement.as_str()))
            .collect();
        assert_eq!(
            base_rows,
            [(1, "הערה", "unchanged"), (2, "הערה", "unchanged")]
        );
        let append_numbers: Vec<usize> = append.base.iter().map(|n| n.number).collect();
        assert_eq!(append_numbers, [1, 2]);
        assert_eq!(reserve.base, append.base);

        let reserve_note: Vec<(&str, usize, &str, Option<usize>)> = reserve
            .commentary
            .iter()
            .map(|n| (n.series.as_str(), n.number, n.placement.as_str(), n.under))
            .collect();
        assert_eq!(reserve_note, [("פירוש", 1, "foot", Some(0))]);
        let append_note: Vec<(&str, usize, &str, Option<usize>)> = append
            .commentary
            .iter()
            .map(|n| (n.series.as_str(), n.number, n.placement.as_str(), n.under))
            .collect();
        assert_eq!(append_note, [("פירוש", 1, "end", Some(0))]);

        let d = &reserve.declarations[0];
        assert!(
            d.contains("#ערוץ(\"פירוש\"")
                && d.contains("מיקום: \"רגל\"")
                && d.contains("מקור: \"הערה\""),
            "{d}"
        );
        let d = &append.declarations[0];
        assert!(d.contains("מיקום: \"סוף\""), "{d}");
        assert!(!d.contains("מקור:"), "{d}");

        let named = note_plan(
            &order,
            &sorted.text,
            &NotePlanOptions {
                interweave: Some(Interweave::Append),
                channel: Some("ביאורים".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(named.commentary[0].series, "ביאורים");
        assert!(named.declarations[0].contains("\"ביאורים\""));
    }

    // --------------------------------------- headings mirrored into the sorted text (#68)

    #[test]
    fn the_base_headings_are_copied_at_the_sort_boundaries() {
        let base = tree_base();
        let order = base_order(&base);
        let sorted = sort_commentary(&tree_commentary(), &order, &SortOptions::default());
        assert_eq!(sorted.text, sorted_tree());

        let transferred = transfer_headings(&sorted.text, &base, &TransferOptions::default());
        assert_eq!(
            transferred.text,
            doc(&[
                "// ksav:from-source",
                "#כותרת1[ספר א]",
                "#עוגן(\"ספר א\")",
                "תוכן ספר א.",
                "",
                "// ksav:from-source",
                "#כותרת2[פרק א]",
                "#עוגן(\"פרק א\")",
                "תוכן פרק א.",
                "",
                "// ksav:from-source",
                "#כותרת2[פרק ב]",
                "#עוגן(\"פרק ב\")",
                "תוכן פרק ב.",
            ])
        );
        let placed: Vec<(u32, &str)> = transferred
            .inserted
            .iter()
            .map(|h| (h.level, h.title.as_str()))
            .collect();
        assert_eq!(placed, [(1, "ספר א"), (2, "פרק א"), (2, "פרק ב")]);
        assert_eq!(transferred.skipped, 0);

        // Regenerate strips the old draft and writes the same one.
        let twice = transfer_headings(&transferred.text, &base, &TransferOptions::default());
        assert_eq!(twice.text, transferred.text);
        assert_eq!(twice.inserted.len(), 3);

        // Levels: only the level-1 headings are copied.
        let top = transfer_headings(
            &sorted.text,
            &base,
            &TransferOptions {
                levels: Some(vec![1]),
                ..Default::default()
            },
        );
        let top_titles: Vec<&str> = top.inserted.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(top_titles, ["ספר א"]);
        assert!(!top.text.contains("#כותרת2"), "{}", top.text);

        // Levels: level 2 only copies the chapters, not the book heading.
        let chapters = transfer_headings(
            &sorted.text,
            &base,
            &TransferOptions {
                levels: Some(vec![2]),
                ..Default::default()
            },
        );
        let chapter_titles: Vec<&str> =
            chapters.inserted.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(chapter_titles, ["פרק א", "פרק ב"]);
        assert_eq!(chapters.skipped, 1);
        assert!(
            !chapters.text.contains("#כותרת1[ספר א]"),
            "{}",
            chapters.text
        );

        // Shift: every copied heading moves down a level.
        let shifted = transfer_headings(
            &sorted.text,
            &base,
            &TransferOptions {
                shift: 1,
                ..Default::default()
            },
        );
        let levels: Vec<u32> = shifted.inserted.iter().map(|h| h.level).collect();
        assert_eq!(levels, [2, 3, 3]);
        assert!(
            shifted.text.contains("#כותרת2[ספר א]") && shifted.text.contains("#כותרת3[פרק א]"),
            "{}",
            shifted.text
        );

        // Scope: only references inside the base range mirror headings.
        let lo = base.find("#כותרת2[פרק א]").unwrap();
        let hi = base.find("#כותרת2[פרק ב]").unwrap() - 1;
        let scoped = transfer_headings(
            &sorted.text,
            &base,
            &TransferOptions {
                scope_from: Some(lo),
                scope_to: Some(hi),
                ..Default::default()
            },
        );
        let titles: Vec<&str> = scoped.inserted.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(titles, ["פרק א"]);
        assert_eq!(scoped.skipped, 2);
        assert!(!scoped.text.contains("#כותרת1"), "{}", scoped.text);
    }

    #[test]
    fn regenerating_after_editing_the_base_heading_replaces_the_copy() {
        let base_before = doc(&["#כותרת1[ספר א]", "#עוגן(\"u1\")", "טקסט."]);
        let base_after = doc(&["#כותרת1[ספר ב]", "#עוגן(\"u1\")", "טקסט."]);
        let commentary = doc(&["#עוגן(\"u1\")", "תוכן."]);
        let first = transfer_headings(&commentary, &base_before, &TransferOptions::default());
        assert_eq!(
            first.text,
            doc(&[
                "// ksav:from-source",
                "#כותרת1[ספר א]",
                "#עוגן(\"u1\")",
                "תוכן.",
            ])
        );
        let second = transfer_headings(&first.text, &base_after, &TransferOptions::default());
        assert_eq!(
            second.text,
            doc(&[
                "// ksav:from-source",
                "#כותרת1[ספר ב]",
                "#עוגן(\"u1\")",
                "תוכן.",
            ])
        );
        assert_eq!(second.inserted.len(), 1);
        assert_eq!(second.inserted[0].title, "ספר ב");
        assert!(!second.text.contains("ספר א"), "{}", second.text);
    }

    #[test]
    fn a_heading_the_writer_already_wrote_is_not_duplicated() {
        let base = doc(&["#כותרת1[ספר א]", "טקסט."]);
        let commentary = doc(&["#כותרת1[ספר א]", "תוכן."]);
        let transferred = transfer_headings(&commentary, &base, &TransferOptions::default());
        assert_eq!(transferred.text, commentary);
        assert!(transferred.inserted.is_empty());
        assert!(!transferred.text.contains(TRANSFER_MARKER));
    }

    #[test]
    fn an_explicit_title_overrides_the_units_heading_when_transferring() {
        let base = doc(&["#כותרת1[א]", "#עוגן(\"u1\")", "#כותרת1[ב]", "#עוגן(\"u2\")"]);
        let commentary = doc(&["#כותרת1[שגוי]", "תוכן."]);
        let transferred = transfer_headings(
            &commentary,
            &base,
            &TransferOptions {
                linkers: vec![Some("u1".to_string())],
                ..Default::default()
            },
        );
        let titles: Vec<&str> = transferred
            .inserted
            .iter()
            .map(|h| h.title.as_str())
            .collect();
        assert_eq!(titles, ["א"]);
        assert_eq!(transferred.inserted[0].level, 1);
        assert!(
            transferred
                .text
                .contains("// ksav:from-source\n#כותרת1[א]\n#כותרת1[שגוי]"),
            "{}",
            transferred.text
        );
    }

    #[test]
    fn a_duplicate_linker_shares_one_heading_and_unresolved_units_are_skipped() {
        let base = doc(&["#כותרת1[ספר א]", "טקסט."]);
        let commentary = doc(&[
            "פסקה ראשונה.",
            "",
            "פסקה שנייה.",
            "",
            "פסקה יתומה.",
            "",
            "פסקה בלי כותרת.",
        ]);
        let transferred = transfer_headings(
            &commentary,
            &base,
            &TransferOptions {
                linkers: vec![
                    Some("ספר א".to_string()),
                    Some("ספר א".to_string()),
                    Some("לא קיים".to_string()),
                    None,
                ],
                ..Default::default()
            },
        );
        assert_eq!(transferred.inserted.len(), 1);
        assert_eq!(transferred.inserted[0].unit, 0);
        assert_eq!(transferred.skipped, 2);
        assert_eq!(
            transferred.text,
            doc(&[
                "// ksav:from-source",
                "#כותרת1[ספר א]",
                "פסקה ראשונה.",
                "",
                "פסקה שנייה.",
                "",
                "פסקה יתומה.",
                "",
                "פסקה בלי כותרת.",
            ])
        );
    }

    #[test]
    fn a_transferred_heading_lands_in_its_unit_under_each_interweave_flag() {
        let base = doc(&[
            "#כותרת1[ספר]",
            "טקסט#הערה[בסיס #עוגן(\"u1\")].",
            "#עוגן(\"u2\")",
        ]);
        let commentary = doc(&[
            "#עוגן(\"u2\")",
            "תוכן שני.",
            "",
            "#עוגן(\"u1\")",
            "תוכן ראשון#הערה[הערת הפירוש].",
        ]);
        let order = base_order(&base);
        let sorted = sort_commentary(&commentary, &order, &SortOptions::default());
        assert_eq!(sorted.moved, 2);
        for interweave in [Interweave::Reserve, Interweave::Append] {
            let transferred = transfer_headings(&sorted.text, &base, &TransferOptions::default());
            assert_eq!(transferred.inserted.len(), 1, "{interweave:?}");
            assert_eq!(transferred.inserted[0].unit, 0, "{interweave:?}");
            assert_eq!(transferred.inserted[0].title, "ספר", "{interweave:?}");
            assert_eq!(transferred.inserted[0].level, 1, "{interweave:?}");
            let heading = &transferred.inserted[0];
            assert!(
                transferred.text[heading.from..heading.to].contains("#כותרת1[ספר]"),
                "{interweave:?}: {}",
                transferred.text
            );

            let plan = note_plan(
                &order,
                &transferred.text,
                &NotePlanOptions {
                    interweave: Some(interweave),
                    ..Default::default()
                },
            );
            assert_eq!(plan.interweave, interweave);
            let base_numbers: Vec<usize> = plan.base.iter().map(|n| n.number).collect();
            assert_eq!(base_numbers, [1], "{interweave:?}");
            assert_eq!(plan.commentary.len(), 1, "{interweave:?}");
            let note = &plan.commentary[0];
            assert_eq!(note.unit, Some(0), "{interweave:?}");
            assert_eq!(note.under, Some(0), "{interweave:?}");
            assert_eq!(note.number, 1, "{interweave:?}");
            assert_eq!(note.series, "פירוש", "{interweave:?}");
            let declaration = &plan.declarations[0];
            match interweave {
                Interweave::Reserve => {
                    assert_eq!(note.placement, "foot");
                    assert!(declaration.contains("מיקום: \"רגל\""), "{declaration}");
                }
                Interweave::Append => {
                    assert_eq!(note.placement, "end");
                    assert!(declaration.contains("מיקום: \"סוף\""), "{declaration}");
                }
            }

            // The injected heading is furniture: a second sort does not order
            // against it, and regenerating the transfer is a no-op, under both
            // interweave flags.
            let again = sort_commentary(&transferred.text, &order, &SortOptions::default());
            assert_eq!(again.moved, 0, "{interweave:?}");
            assert_eq!(again.text, transferred.text, "{interweave:?}");
            let regenerated =
                transfer_headings(&transferred.text, &base, &TransferOptions::default());
            assert_eq!(regenerated.inserted.len(), 1, "{interweave:?}");
            assert_eq!(regenerated.text, transferred.text, "{interweave:?}");
        }
    }

    #[test]
    fn a_transferred_heading_is_never_promoted_to_a_title() {
        let base = doc(&[
            "#כותרת1[כללי]",
            "טקסט.",
            "#עוגן(\"אחר\")",
            "#עוגן(\"מיוחד\")",
        ]);
        let commentary = doc(&[
            "#עוגן(\"מיוחד\")",
            "תוכן מיוחד.",
            "",
            "#עוגן(\"אחר\")",
            "תוכן אחר.",
        ]);
        let order = base_order(&base);
        let sorted = sort_commentary(&commentary, &order, &SortOptions::default());
        let transferred = transfer_headings(&sorted.text, &base, &TransferOptions::default());
        assert!(
            transferred.text.contains("#כותרת1[כללי]"),
            "{}",
            transferred.text
        );
        let again = sort_commentary(&transferred.text, &order, &SortOptions::default());
        assert_eq!(again.moved, 0);
        assert_eq!(again.text, transferred.text);
        assert_eq!(again.units[0].key.as_deref(), Some("אחר"));
        assert_eq!(again.units[0].source, "anchor");
    }

    #[test]
    fn a_set_title_on_paragraph_units_is_not_read_back_from_the_copied_heading() {
        let base = doc(&["#כותרת1[ספר]", "טקסט."]);
        let commentary = doc(&["פסקה ראשונה.", "", "פסקה שנייה."]);
        let transferred = transfer_headings(
            &commentary,
            &base,
            &TransferOptions {
                linkers: vec![Some("ספר".to_string()), Some("ספר".to_string())],
                ..Default::default()
            },
        );
        assert!(
            transferred
                .text
                .starts_with("// ksav:from-source\n#כותרת1[ספר]\nפסקה ראשונה."),
            "{}",
            transferred.text
        );
        let order = base_order(&base);
        let again = sort_commentary(&transferred.text, &order, &SortOptions::default());
        let keys: Vec<Option<&str>> = again.units.iter().map(|u| u.key.as_deref()).collect();
        assert_eq!(keys, [None, None]);
        assert_eq!(again.text, transferred.text);
    }

    // ---------------------------------- deferred footnotes rank at their marker

    /// Two deferred notes whose definitions are written in the opposite order to
    /// their markers, and whose anchors sit in different sections.
    fn deferred_base() -> String {
        doc(&[
            "#כותרת1[ספר]",
            "#הערה_בשם(\"מאוחר\")",
            "#כותרת2[סוף]",
            "#הערה_בשם(\"מוקדם\")",
            "טקסט.",
            "#גופי_הערות[",
            "#גוף_הערה(\"מוקדם\")[#עוגן(\"א\") בטקסט]",
            "#גוף_הערה(\"מאוחר\")[#עוגן(\"ב\") בטקסט]",
            "]",
        ])
    }

    #[test]
    fn a_reference_in_a_deferred_footnote_ranks_at_its_marker() {
        let base = deferred_base();
        let order = base_order(&base);
        let keys: Vec<&str> = order.references.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys, ["ספר", "ב", "סוף", "א"]);
        let a = order.index_of("א").unwrap();
        let b = order.index_of("ב").unwrap();
        assert!(b.rank < a.rank);
        // The heading path is the one active where the marker stands.
        let b_path: Vec<&str> = b.path.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(b_path, ["ספר"]);
        let a_path: Vec<&str> = a.path.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(a_path, ["ספר", "סוף"]);
        // The anchor still stands inside its own footnote body.
        assert_eq!(a.in_note, Some(0));
        assert_eq!(b.in_note, Some(1));
        assert_eq!(order.notes[a.in_note.unwrap()].command, "גוף_הערה");
        // and `rankFrom` is the marker's own position, ahead of its body.
        let marker = base.find("#הערה_בשם(\"מוקדם\")").unwrap() as i64;
        assert_eq!(a.rank_from, marker);
        assert!(a.from > a.rank_from);
    }

    #[test]
    fn a_heading_transferred_for_a_deferred_reference_is_the_one_at_its_marker() {
        let base = deferred_base();
        let commentary = doc(&["#עוגן(\"א\")", "תוכן א.", "", "#עוגן(\"ב\")", "תוכן ב."]);
        let order = base_order(&base);
        let sorted = sort_commentary(&commentary, &order, &SortOptions::default());
        assert_eq!(
            sorted.text,
            doc(&["#עוגן(\"ב\")", "תוכן ב.", "", "#עוגן(\"א\")", "תוכן א.",])
        );
        let transferred = transfer_headings(&sorted.text, &base, &TransferOptions::default());
        let titles: Vec<&str> = transferred
            .inserted
            .iter()
            .map(|h| h.title.as_str())
            .collect();
        assert_eq!(titles, ["ספר", "סוף"]);
        assert_eq!(transferred.skipped, 0);

        // A scope that begins at the second chapter keeps only the reference
        // whose marker is inside it, and only the heading inside it too.
        let lo = base.find("#כותרת2[סוף]").unwrap();
        let scoped = transfer_headings(
            &sorted.text,
            &base,
            &TransferOptions {
                scope_from: Some(lo),
                scope_to: Some(base.len()),
                ..Default::default()
            },
        );
        let titles: Vec<&str> = scoped.inserted.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(titles, ["סוף"]);
        assert_eq!(scoped.skipped, 1);
    }

    // ---------------------------------------------------------------- the declaration

    #[test]
    fn a_channel_declaration_is_written_on_a_line_of_its_own() {
        let reserve = "#ערוץ(\"פירוש\", מקור: \"הערה\", מיקום: \"רגל\")";
        let append = "#ערוץ(\"פירוש\", מקור: \"הערה\", מיקום: \"סוף\")";
        let doc = "טקסט הפירוש.\n";
        let (added, wrote) = write_declaration(doc, "פירוש", Some(reserve));
        assert!(wrote);
        assert_eq!(added.lines().next(), Some(reserve));
        assert!(added.ends_with(doc));

        let (again, wrote_again) = write_declaration(&added, "פירוש", Some(reserve));
        assert!(!wrote_again);
        assert_eq!(again, added);

        // Flipping the flag rewrites the line rather than adding a second one.
        let (flipped, wrote_flipped) = write_declaration(&added, "פירוש", Some(append));
        assert!(wrote_flipped);
        assert_eq!(flipped.lines().next(), Some(append));
        assert_eq!(flipped.matches(append).count(), 1);
        assert!(!flipped.contains(reserve));

        // A declaration inside a sentence is somebody's prose, not the
        // document's own line: it is left where it is and the line is added.
        let prose = "ראה #ערוץ(\"פירוש\", מקור: \"הערה\") בענין.\n";
        let (with_line, wrote_prose) = write_declaration(prose, "פירוש", Some(reserve));
        assert!(wrote_prose);
        assert!(with_line.starts_with(&format!("{reserve}\n")));
        assert!(with_line.ends_with(prose));

        // Nothing to write leaves the text untouched.
        assert_eq!(
            write_declaration(doc, "פירוש", None),
            (doc.to_owned(), false)
        );
    }

    #[test]
    fn the_service_writes_a_declaration_over_the_request_boundary() {
        let declaration = "#ערוץ(\"פירוש\", מקור: \"הערה\", מיקום: \"רגל\")";
        let written = answer(json!({
            "op": "write-declaration",
            "text": "טקסט.\n",
            "channel": "פירוש",
            "declaration": declaration,
        }));
        assert_eq!(written["ok"], json!(true));
        assert_eq!(written["declared"], json!(true));
        assert_eq!(written["text"], json!(format!("{declaration}\nטקסט.\n")));
        let again = answer(json!({
            "op": "write-declaration",
            "text": written["text"],
            "channel": "פירוש",
            "declaration": declaration,
        }));
        assert_eq!(again["declared"], json!(false));
        assert_eq!(again["text"], written["text"]);
    }

    // ---------------------------------------------------------------- the service

    fn answer(input: Value) -> Value {
        serde_json::from_str(&linked_request(&input.to_string()).json()).expect("valid JSON")
    }

    #[test]
    fn the_service_answers_each_operation_with_utf16_offsets() {
        let base = base_text();
        let order = answer(json!({"op": "base-order", "base": &base}));
        assert_eq!(order["ok"], json!(true));
        let references = order["references"].as_array().unwrap();
        assert_eq!(references.len(), 4);
        assert_eq!(references[0]["key"], json!("בראשית"));
        assert_eq!(references[0]["kind"], json!("heading"));
        assert_eq!(references[1]["key"], json!("פנים"));
        assert_eq!(references[1]["inNote"], json!(0));
        // Offsets in the answer are UTF-16: the anchor's `from` is its place in
        // the base text as the client counts it, not its byte offset.
        let byte_from = base.find("#עוגן(\"פנים\")").unwrap();
        let want = base[..byte_from].encode_utf16().count();
        assert_eq!(references[1]["from"], json!(want));

        let explicit = answer(json!({"op": "explicit-order", "titles": ["נח", "בראשית", "נח"]}));
        assert_eq!(explicit["ok"], json!(true));
        assert_eq!(explicit["references"][0]["key"], json!("נח"));
        assert_eq!(explicit["references"][0]["from"], json!(-1));

        let commentary = commentary_text();
        let sorted = answer(json!({"op": "sort", "commentary": &commentary, "base": &base}));
        assert_eq!(sorted["ok"], json!(true));
        assert_eq!(sorted["text"], json!(sorted_commentary_text()));
        assert_eq!(sorted["moved"], json!(3));
        assert_eq!(sorted["units"][0]["placed"], json!(2));
        assert_eq!(sorted["order"]["references"].as_array().unwrap().len(), 4);

        let plan = answer(json!({"op": "note-plan", "base": &base, "commentary": &sorted["text"]}));
        assert_eq!(plan["ok"], json!(true));
        assert_eq!(plan["interweave"], json!("reserve"));
        assert_eq!(plan["channel"], json!("פירוש"));
        assert_eq!(plan["base"][0]["series"], json!("הערה"));
        assert_eq!(
            plan["declarations"][0],
            json!("#ערוץ(\"פירוש\", מקור: \"הערה\", מיקום: \"רגל\")")
        );

        let base_tree = tree_base();
        let transferred = answer(json!({
            "op": "transfer-headings",
            "commentary": sorted_tree(),
            "base": &base_tree,
            "options": {"shift": 1, "levels": [1]},
        }));
        assert_eq!(transferred["ok"], json!(true));
        assert_eq!(transferred["inserted"][0]["level"], json!(2));
        assert_eq!(transferred["inserted"][0]["title"], json!("ספר א"));
        assert_eq!(transferred["skipped"], json!(0));
    }

    #[test]
    fn the_service_measures_a_scope_in_the_text_it_belongs_to() {
        // A sort's scope is commentary offsets; a transfer's scope is base
        // offsets. Both arrive as UTF-16 and are converted against their own
        // text.
        let commentary = commentary_text();
        let order = base_order(&base_text());
        let whole = sort_commentary(&commentary, &order, &SortOptions::default());
        let unit = &whole.units[1];
        let from = byte_to_utf16(&commentary, unit.from);
        let to = byte_to_utf16(&commentary, unit.to);
        let scoped = answer(json!({
            "op": "sort",
            "commentary": &commentary,
            "base": base_text(),
            "options": {"scope": {"from": from, "to": to}},
        }));
        assert_eq!(scoped["ok"], json!(true), "{scoped}");
        assert_eq!(scoped["moved"], json!(0));
        assert_eq!(scoped["text"], json!(commentary));
        let in_scope: Vec<bool> = scoped["units"]
            .as_array()
            .unwrap()
            .iter()
            .map(|u| u["inScope"].as_bool().unwrap())
            .collect();
        assert_eq!(in_scope, [false, true, false]);

        let base = tree_base();
        let lo = byte_to_utf16(&base, base.find("#כותרת2[פרק א]").unwrap());
        let hi = byte_to_utf16(&base, base.find("#כותרת2[פרק ב]").unwrap() - 1);
        let transferred = answer(json!({
            "op": "transfer-headings",
            "commentary": sorted_tree(),
            "base": &base,
            "options": {"scope": {"from": lo, "to": hi}},
        }));
        assert_eq!(transferred["ok"], json!(true), "{transferred}");
        assert_eq!(transferred["inserted"].as_array().unwrap().len(), 1);
        assert_eq!(transferred["inserted"][0]["title"], json!("פרק א"));
        assert_eq!(transferred["skipped"], json!(2));
    }

    #[test]
    fn an_english_channel_declaration_uses_the_english_names() {
        let base = doc(&["#כותרת1[בראשית]", "טקסט#הערה[בסיס #עוגן(\"פנים\")]."]);
        let commentary = doc(&["#עוגן(\"פנים\")", "פירוש#הערה[הערת הפירוש]."]);
        let order = base_order(&base);
        let plan = note_plan(
            &order,
            &commentary,
            &NotePlanOptions {
                interweave: Some(Interweave::Append),
                lang: Some("en".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(
            plan.declarations[0],
            "#channel(\"פירוש\", placement: \"document\")"
        );
    }

    #[test]
    fn a_transferred_heading_past_nine_keeps_its_level() {
        // A base heading at level 12, shifted one deeper, is written as level
        // 13 rather than clamped to nine (#484).
        let base = doc(&["#כותרת(רמה: 12)[עמוק]", "#עוגן(\"א\")", "טקסט."]);
        let commentary = doc(&["#עוגן(\"א\")", "תוכן."]);
        let transferred = transfer_headings(
            &commentary,
            &base,
            &TransferOptions {
                shift: 1,
                ..Default::default()
            },
        );
        assert_eq!(transferred.inserted.len(), 1, "{}", transferred.text);
        assert_eq!(transferred.inserted[0].level, 13);
        assert!(
            transferred.text.contains("#כותרת(רמה: 13)[עמוק]"),
            "{}",
            transferred.text
        );
        // And an unshifted level 30 is still 30.
        let base30 = doc(&["#כותרת(רמה: 30)[עמוק מאוד]", "#עוגן(\"ב\")", "טקסט."]);
        let commentary30 = doc(&["#עוגן(\"ב\")", "תוכן."]);
        let deep = transfer_headings(&commentary30, &base30, &TransferOptions::default());
        assert_eq!(deep.inserted[0].level, 30);
        assert!(
            deep.text.contains("#כותרת(רמה: 30)[עמוק מאוד]"),
            "{}",
            deep.text
        );
    }

    #[test]
    fn a_commentary_lookup_costs_a_bisection() {
        let base = doc(&["#כותרת1[ראשית]"]);
        let order = base_order(&base);
        let mut commentary = String::new();
        for i in 0..300 {
            commentary.push_str(&format!("#עוגן(\"a{i}\")\nטקסט {i} #הערה[הערה {i}]\n\n"));
        }
        LINK_STEPS.with(|c| c.set(0));
        let plan = note_plan(&order, &commentary, &NotePlanOptions::default());
        let steps = LINK_STEPS.with(|c| c.get());
        assert_eq!(plan.commentary.len(), 300);
        // The old walks asked every unit for every note and every anchor for
        // every unit: 180,000 steps. Two bisections per note and unit stay in
        // the low thousands.
        assert!(
            steps <= 600 * 12,
            "{steps} steps for 300 units and 300 notes"
        );
    }

    #[test]
    fn the_service_refuses_a_request_it_cannot_read() {
        for request in [
            json!({"op": "nonesuch"}),
            json!({}),
            json!({"op": "explicit-order"}),
            json!({"op": "transfer-headings", "commentary": "א"}),
            json!({"op": "sort", "commentary": "א"}),
            json!({"op": "sort", "base": "#כותרת1[א]"}),
            json!({"op": "note-plan", "base": [1], "commentary": "א"}),
            json!({"op": "write-declaration", "channel": "פירוש"}),
            json!({"op": "write-declaration", "text": "א"}),
        ] {
            let answer = answer(request);
            assert_eq!(answer["ok"], json!(false), "{answer}");
            assert!(
                answer["error"].as_str().is_some_and(|s| !s.is_empty()),
                "{answer}"
            );
        }
        let raw: Value = serde_json::from_str(&linked_request("not json").json()).unwrap();
        assert_eq!(raw["ok"], json!(false));
    }
}
