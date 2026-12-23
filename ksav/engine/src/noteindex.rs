//! The note index service (#238): every note in a document, kept per document
//! and updated edit by edit.
//!
//! # Why Typst's tree and not the model
//!
//! The model types a note only when every part of it lowers, and anything else
//! is a `Raw` node. The editor needs every note, half-typed ones included, so
//! the index reads Typst's syntax tree, the same tree [`crate::model::lower`]
//! reads. `Source::edit` reparses only the part of the tree an edit touched,
//! which is the incremental half of the plan for free.
//!
//! # Which commands are notes
//!
//! The app owns that list (`note-commands.ts`, fenced against the prelude and
//! the registry). `app/tools/emit-note-oracle.mjs` writes its rules into
//! `assets/note-rules.json`, which `npm test` keeps fresh, and that is what a
//! document is read by unless the request that opens it sends rules of its own.
//! So there is still one list, and a client with no copy of it — Emacs, the
//! CLI — can ask for notes all the same. Nothing here names a Hebrew or English
//! command.
//!
//! # Offsets
//!
//! In and out, offsets are UTF-16, as in `scan.rs`: the editor's.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};
use typst::syntax::{ast, LinkedNode, Source, SyntaxKind};

use crate::services::Reply;

/// What makes a call a note, as the app's `note-commands.ts` says.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Rules {
    /// Commands whose last positional `[…]` is note prose: `הערה`, `fnote`, …
    pub body: HashSet<String>,
    /// Deferred markers, `הערה_בשם`, mapped to the layout command a marker
    /// with no `סוג:` prints as.
    pub refs: HashMap<String, String>,
    /// Deferred bodies, `גוף_הערה`.
    pub defs: HashSet<String>,
    /// Named arguments that hold a marker's name: `שם`, `name`.
    pub name_params: Vec<String>,
    /// Named arguments that hold a marker's layout command: `סוג`, `kind`.
    pub kind_params: Vec<String>,
    /// Named arguments that name a channel: `ערוץ`, `channel`.
    pub channel_params: Vec<String>,
    /// Commands whose first positional string is their channel: `הערה_זרם`.
    pub stream: HashSet<String>,
    /// Commands whose own name says their channel: `הערת_מקור` → `מקורות`,
    /// and the tiers.
    pub fixed: HashMap<String, String>,
    /// Every other note's channel.
    pub default_series: String,
}

/// The app's rules, as `emit-note-oracle.mjs` last wrote them.
const APP_RULES: &str = include_str!("../assets/note-rules.json");

impl Rules {
    /// The rules the app sends, for a client that sends none.
    pub fn app() -> Rules {
        serde_json::from_str(APP_RULES).expect("assets/note-rules.json is the app's rules")
    }
}

/// One note, the fields of the app's `NoteSpan`, in bytes until written out.
#[derive(Debug, Clone, PartialEq)]
pub struct NoteRow {
    pub from: usize,
    pub to: usize,
    pub body_from: usize,
    pub body_to: usize,
    pub has_body: bool,
    pub command: String,
    pub depth: usize,
    pub series: String,
    pub deferred: Option<Deferred>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Deferred {
    pub name: String,
    /// The whole `#גוף_הערה(…)[…]` call; `None` until the body is written.
    pub def: Option<Range<usize>>,
}

/// One open document.
pub struct Doc {
    source: Source,
    rules: Rules,
    cache: Option<Cache>,
    /// Edits applied to `source` since the cache was last brought up to date.
    pending: Vec<Change>,
    /// The rows the last answer described, in the bytes of the text it
    /// described: what an edit's answer is a delta against (#238, #443).
    sent: Option<(usize, Vec<NoteRow>)>,
}

/// One change applied to the source, in the bytes the cache speaks.
#[derive(Debug, Clone)]
struct Change {
    /// The replaced range in the old text.
    from: usize,
    to: usize,
    /// Length in bytes of what was inserted.
    inserted: usize,
    /// The range in the new text that Typst reparsed.
    reparsed: Range<usize>,
}

/// What the index keeps between answers: what the walk found (before pairing
/// and depth are resolved) and the rows the last answer sent.
struct Cache {
    found: Vec<Found>,
    defs: Vec<Def>,
    rows: Vec<NoteRow>,
    /// Syntax nodes walked to make or update this cache. The fence on "an edit
    /// re-walks the block it touched, not the document" (#320).
    walked: usize,
    /// Whether the walk met a syntax error. Typst's edit-by-edit tree can
    /// differ from a fresh parse of the same text when the document is malformed,
    /// so an error sends the next answer to a fresh parse.
    errors: bool,
    /// Byte length of the text this cache describes.
    len: usize,
}

impl Doc {
    pub fn new(text: &str, rules: Rules) -> Self {
        Self {
            source: Source::detached(text.to_owned()),
            rules,
            cache: None,
            pending: Vec::new(),
            sent: None,
        }
    }

    /// The rules the document is read by. Changing them starts the index over.
    pub fn set_rules(&mut self, rules: Rules) {
        if self.rules != rules {
            self.rules = rules;
            self.cache = None;
            self.pending.clear();
        }
    }

    /// Replaces `from..to` (UTF-16) with `insert`, and returns the reparsed
    /// range in bytes of the new text.
    pub fn edit(&mut self, from: usize, to: usize, insert: &str) -> Result<Range<usize>, String> {
        let lines = self.source.lines();
        let byte = |at: usize| {
            lines
                .utf16_to_byte(at)
                .ok_or_else(|| format!("offset {at} is past the end of the document"))
        };
        let (from, to) = (byte(from)?, byte(to)?);
        if from > to {
            return Err("an edit must not end before it starts".to_owned());
        }
        let reparsed = self.source.edit(from..to, insert);
        self.pending.push(Change {
            from,
            to,
            inserted: insert.len(),
            reparsed: reparsed.clone(),
        });
        Ok(reparsed)
    }

    pub fn notes(&self) -> Vec<NoteRow> {
        notes(&self.source, &self.rules)
    }

    /// The syntax nodes the last answer walked (#320's fence).
    pub fn walked(&self) -> usize {
        self.cache.as_ref().map_or(0, |c| c.walked)
    }

    /// Bring the index up to date with the edits made since the last answer:
    /// one edit is spliced from the range Typst reparsed, anything else is a
    /// whole collection. Either way the answer is the one a new document gives.
    fn refresh(&mut self) {
        if self.cache.is_some() && self.pending.is_empty() {
            return;
        }
        let had_edits = !self.pending.is_empty();
        if self.cache.is_some() && self.pending.len() == 1 {
            let edit = self.pending.pop().expect("one pending edit");
            self.pending.clear();
            if let Some(cache) = self.cache.take() {
                if let Ok(next) = apply_incremental(cache, &self.source, &self.rules, &edit) {
                    self.cache = Some(next);
                    return;
                }
            }
        }
        self.pending.clear();
        if had_edits {
            // A whole collection after an edit parses the new text from scratch:
            // Typst's edit-by-edit tree can differ from a fresh parse of an
            // invalid document, and the answer must be the answer of a new one.
            self.source = Source::detached(self.source.text().to_owned());
        }
        self.cache = Some(fresh_cache(&self.source, &self.rules));
    }

    /// The service's answer to an edit: **changed rows only** (#443).
    ///
    /// A whole answer (`{length, notes}`) is the opening answer and the
    /// fallback. After one edit it is `{length, from, removed, inserted}`: the
    /// client keeps its rows before `from`, replaces `removed` of them with
    /// `inserted`, and shifts every row after that by the text's length change
    /// — rows wholly after the edit are not resent. Rows the edit tore through
    /// (an endpoint inside the replaced range, or a marker on one side and its
    /// deferred body on the other) are in the replaced stretch, not in the
    /// kept tail.
    pub fn answer(&mut self, reparsed: Option<Range<usize>>) -> Value {
        let changes = self.pending.clone();
        let sent = self.sent.clone();
        self.refresh();
        let rows = self.cache.as_ref().expect("refreshed").rows.clone();
        let new_len = self.source.text().len();
        let lines = self.source.lines();
        let utf16 = |byte: usize| lines.byte_to_utf16(byte).unwrap_or(0);
        let to_json = |n: &NoteRow| -> Value {
            json!({
                "from": utf16(n.from),
                "to": utf16(n.to),
                "bodyFrom": utf16(n.body_from),
                "bodyTo": utf16(n.body_to),
                "hasBody": n.has_body,
                "command": n.command,
                "depth": n.depth,
                "series": n.series,
                "deferred": n.deferred.as_ref().map(|d| {
                    let (from, to) = d
                        .def
                        .as_ref()
                        .map_or((-1, -1), |r| (utf16(r.start) as i64, utf16(r.end) as i64));
                    json!({ "name": d.name, "defFrom": from, "defTo": to })
                }),
            })
        };
        let mut delta: Option<Value> = None;
        if let (Some((old_len, old_rows)), [change]) = (&sent, changes.as_slice()) {
            if new_len as i64
                == *old_len as i64 - (change.to as i64 - change.from as i64)
                    + change.inserted as i64
                && change.to <= *old_len
            {
                let shift = new_len as i64 - *old_len as i64;
                let before = |r: &NoteRow| row_ends_before(r, change.from);
                let after = |r: &NoteRow| row_starts_after(r, change.to);
                let mut prefix = 0;
                while prefix < old_rows.len()
                    && prefix < rows.len()
                    && before(&old_rows[prefix])
                    && old_rows[prefix] == rows[prefix]
                {
                    prefix += 1;
                }
                let mut suffix = 0;
                while suffix < old_rows.len() - prefix
                    && suffix < rows.len() - prefix
                    && after(&old_rows[old_rows.len() - 1 - suffix])
                    && shifted_row(&old_rows[old_rows.len() - 1 - suffix], shift)
                        == rows[rows.len() - 1 - suffix]
                {
                    suffix += 1;
                }
                let removed = old_rows.len() - prefix - suffix;
                let inserted: Vec<Value> = rows[prefix..rows.len() - suffix]
                    .iter()
                    .map(|n| to_json(n))
                    .collect();
                let mut out = json!({
                    "length": utf16(new_len),
                    "from": prefix,
                    "removed": removed,
                    "inserted": inserted,
                });
                if let Some(r) = &reparsed {
                    out["reparsed"] = json!({ "from": utf16(r.start), "to": utf16(r.end) });
                }
                delta = Some(out);
            }
        }
        if let Some(out) = delta {
            self.sent = Some((new_len, rows));
            return out;
        }
        let whole = self.whole_value(&rows, reparsed);
        self.sent = Some((new_len, rows));
        whole
    }

    /// Every note, in UTF-16 — the opening answer and the fallback after an
    /// edit that cannot be answered as changed rows. A note's prose is not
    /// sent: it is the caller's own text between `bodyFrom` and `bodyTo` (#325).
    pub fn answer_whole(&mut self, reparsed: Option<Range<usize>>) -> Value {
        self.refresh();
        let rows = self.cache.as_ref().expect("refreshed").rows.clone();
        let new_len = self.source.text().len();
        let whole = self.whole_value(&rows, reparsed);
        self.sent = Some((new_len, rows));
        whole
    }

    fn whole_value(&self, rows: &[NoteRow], reparsed: Option<Range<usize>>) -> Value {
        let lines = self.source.lines();
        let utf16 = |byte: usize| lines.byte_to_utf16(byte).unwrap_or(0);
        let rows: Vec<Value> = rows
            .iter()
            .map(|n| {
                json!({
                    "from": utf16(n.from),
                    "to": utf16(n.to),
                    "bodyFrom": utf16(n.body_from),
                    "bodyTo": utf16(n.body_to),
                    "hasBody": n.has_body,
                    "command": n.command,
                    "depth": n.depth,
                    "series": n.series,
                    "deferred": n.deferred.as_ref().map(|d| {
                        let (from, to) = d
                            .def
                            .as_ref()
                            .map_or((-1, -1), |r| (utf16(r.start) as i64, utf16(r.end) as i64));
                        json!({ "name": d.name, "defFrom": from, "defTo": to })
                    }),
                })
            })
            .collect();
        let mut out = json!({
            "length": utf16(self.source.text().len()),
            "notes": rows,
        });
        if let Some(r) = reparsed {
            out["reparsed"] = json!({ "from": utf16(r.start), "to": utf16(r.end) });
        }
        out
    }
}

/// Every endpoint of the row, present ones only: `(from, to, bodyFrom, bodyTo,
/// defFrom, defTo, hasDef)`.
fn row_endpoints(r: &NoteRow) -> Vec<usize> {
    let mut ends = vec![r.from, r.to, r.body_from, r.body_to];
    if let Some(d) = &r.deferred {
        if let Some(def) = &d.def {
            ends.push(def.start);
            ends.push(def.end);
        }
    }
    ends
}

/// No endpoint of the row is at or after `at`: the edit lies wholly after it.
fn row_ends_before(r: &NoteRow, at: usize) -> bool {
    row_endpoints(r).into_iter().all(|p| p < at)
}

/// No endpoint of the row is at or before `at`: the edit lies wholly before it.
fn row_starts_after(r: &NoteRow, at: usize) -> bool {
    row_endpoints(r).into_iter().all(|p| p > at)
}

/// The row moved by `delta` everywhere — an edit wholly before it.
fn shifted_row(r: &NoteRow, delta: i64) -> NoteRow {
    let shift = |p: usize| (p as i64 + delta).max(0) as usize;
    NoteRow {
        from: shift(r.from),
        to: shift(r.to),
        body_from: shift(r.body_from),
        body_to: shift(r.body_to),
        has_body: r.has_body,
        command: r.command.clone(),
        depth: r.depth,
        series: r.series.clone(),
        deferred: r.deferred.as_ref().map(|d| Deferred {
            name: d.name.clone(),
            def: d.def.as_ref().map(|def| shift(def.start)..shift(def.end)),
        }),
    }
}

/// A note found on the walk, before deferred bodies are paired with markers.
struct Found {
    row: NoteRow,
    /// The note whose prose this one is written in, by index into the found
    /// list, or the deferred body it is written in, by name.
    parent: Parent,
}

#[derive(Clone)]
enum Parent {
    None,
    Note(usize),
    Def(String),
}

struct Def {
    name: String,
    call: Range<usize>,
    body: Range<usize>,
}

/// What one walk gathers: the notes found, the deferred bodies found, how many
/// syntax nodes it stepped through, and whether any of them was an error.
struct Walk {
    found: Vec<Found>,
    defs: Vec<Def>,
    walked: usize,
    errors: bool,
}

/// The whole document collected and resolved — the answer of a document that
/// has no cache yet, and the fallback when one edit cannot be spliced.
fn fresh_cache(source: &Source, rules: &Rules) -> Cache {
    let mut walked = Walk {
        found: Vec::new(),
        defs: Vec::new(),
        walked: 0,
        errors: false,
    };
    let offsets = crate::diagnostics::Offsets::of(source);
    walk(
        &LinkedNode::new(source.root()),
        source.text(),
        rules,
        &Parent::None,
        &mut walked,
        &offsets,
    );
    let rows = resolve(&walked.found, &walked.defs);
    Cache {
        found: walked.found,
        defs: walked.defs,
        rows,
        walked: walked.walked,
        errors: walked.errors,
        len: source.text().len(),
    }
}

/// Every note in reading order: markers in document order, and a note written
/// inside another note's prose directly beneath it, wherever its bytes are.
/// The rules are `notesOf`'s in `app/src/notes.ts`.
pub fn notes(source: &Source, rules: &Rules) -> Vec<NoteRow> {
    fresh_cache(source, rules).rows
}

/// The same rows, from a syntax tree the caller already parsed.
///
/// `compile` parses the body once for its own warnings; a placement audit
/// (#386/#387) asked for notes on every compile with a note in it, and paying
/// a second parse of the whole sefer for words already in hand is waste.
pub(crate) fn notes_in_tree(root: &LinkedNode, text: &str, rules: &Rules) -> Vec<NoteRow> {
    let mut walked = Walk {
        found: Vec::new(),
        defs: Vec::new(),
        walked: 0,
        errors: false,
    };
    let offsets = crate::diagnostics::Offsets::of_node(root.get(), text);
    walk(root, text, rules, &Parent::None, &mut walked, &offsets);
    resolve(&walked.found, &walked.defs)
}

/// Pair each deferred marker with its body, put each note beneath its parent
/// and number the depths. Pure in what the walk collected, so a spliced
/// collection is resolved exactly as a whole one.
fn resolve(found: &[Found], defs: &[Def]) -> Vec<NoteRow> {
    // The first definition of a name wins, which is the prelude's `_nb_find`.
    let mut body_for: HashMap<&str, &Def> = HashMap::new();
    for d in defs {
        body_for.entry(d.name.as_str()).or_insert(d);
    }
    let mut rows: Vec<NoteRow> = found.iter().map(|f| f.row.clone()).collect();
    // The first marker for a name is the one whose place the prose takes.
    let mut marker_for: HashMap<String, usize> = HashMap::new();
    for (i, f) in found.iter().enumerate() {
        if let Some(deferred) = &f.row.deferred {
            if let Some(d) = body_for.get(deferred.name.as_str()) {
                rows[i].deferred.as_mut().expect("a marker").def = Some(d.call.clone());
                rows[i].body_from = d.body.start;
                rows[i].body_to = d.body.end;
                rows[i].has_body = true;
            }
            marker_for.entry(deferred.name.clone()).or_insert(i);
        }
    }

    // Children by parent, then a depth-first walk from the roots.
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); found.len()];
    let mut roots = Vec::new();
    for (i, f) in found.iter().enumerate() {
        let parent = match &f.parent {
            Parent::None => None,
            Parent::Note(p) => Some(*p),
            // Prose in a body no marker names belongs to no note.
            Parent::Def(name) => marker_for.get(name).copied().filter(|&p| p != i),
        };
        match parent {
            Some(p) => children[p].push(i),
            None => roots.push(i),
        }
    }
    // Siblings in document order. The walk is nearly that already, but a
    // named argument is walked after the positional ones.
    let at = |i: &usize| found[*i].row.from;
    roots.sort_by_key(at);
    for c in &mut children {
        c.sort_by_key(at);
    }
    let mut out = Vec::with_capacity(found.len());
    let mut seen = vec![false; found.len()];
    let mut stack: Vec<(usize, usize)> = roots.iter().rev().map(|&r| (r, 0)).collect();
    while let Some((i, depth)) = stack.pop() {
        // A body that names its own marker's ancestor would loop.
        if std::mem::replace(&mut seen[i], true) {
            continue;
        }
        let mut row = rows[i].clone();
        row.depth = depth;
        out.push(row);
        stack.extend(children[i].iter().rev().map(|&c| (c, depth + 1)));
    }
    // A note only a cycle reaches keeps its place at the end, at depth 0,
    // rather than leaving the list.
    let mut lost: Vec<usize> = (0..found.len()).filter(|&i| !seen[i]).collect();
    lost.sort_by_key(|&i| found[i].row.from);
    out.extend(lost.into_iter().map(|i| rows[i].clone()));
    out
}

/// The root children the reparsed range touches, and the byte range they cover
/// in the new text. `None` when there is no useful window.
fn select_window<'a>(
    root: &LinkedNode<'a>,
    reparsed: Range<usize>,
    offsets: &crate::diagnostics::Offsets,
) -> Option<(Vec<LinkedNode<'a>>, Range<usize>)> {
    let children: Vec<LinkedNode<'a>> = root.children().collect();
    if children.is_empty() {
        return None;
    }
    let mut first = None;
    let mut last = None;
    if reparsed.start < reparsed.end {
        for (i, c) in children.iter().enumerate() {
            let r = offsets.span(c.range());
            if r.end > reparsed.start && r.start < reparsed.end {
                if first.is_none() {
                    first = Some(i);
                }
                last = Some(i);
            }
        }
    } else {
        // A deletion that left no reparsed text: the children touching the
        // point are the ones that can have joined or split.
        let p = reparsed.start;
        for (i, c) in children.iter().enumerate() {
            let r = offsets.span(c.range());
            if r.start <= p && p <= r.end {
                if first.is_none() {
                    first = Some(i);
                }
                last = Some(i);
            }
        }
    }
    let (mut first, mut last) = (first?, last?);
    // A call's `#` is its own node before the call, and `call_start` reads it
    // from the sibling before. Keep the two in the same window.
    if first > 0
        && children[first].kind() == SyntaxKind::FuncCall
        && children[first - 1].kind() == SyntaxKind::Hash
    {
        first -= 1;
    }
    if last + 1 < children.len()
        && children[last].kind() == SyntaxKind::Hash
        && children[last + 1].kind() == SyntaxKind::FuncCall
    {
        last += 1;
    }
    let start = offsets.at(children[first].offset());
    let end = offsets.at(children[last].offset() + children[last].len());
    Some((children[first..=last].to_vec(), start..end))
}

/// Which entries of a per-root-child list a re-walked stretch replaces. The
/// walk visits root children in order, so those entries are one contiguous run;
/// `None` if the list does not have that shape.
fn splice_bounds<T>(
    items: &[T],
    overlaps: impl Fn(&T) -> bool,
    span: impl Fn(&T) -> (usize, usize),
    old_a: usize,
    old_b: usize,
) -> Option<(usize, usize)> {
    let (start, end) = match items.iter().position(&overlaps) {
        Some(start) => {
            let end = items.iter().rposition(&overlaps)? + 1;
            (start, end)
        }
        None => {
            // Nothing in the stretch: insert after everything wholly before it.
            let mut at = 0;
            while at < items.len() {
                let (_, b) = span(&items[at]);
                if b > old_a {
                    break;
                }
                at += 1;
            }
            (at, at)
        }
    };
    for (i, item) in items.iter().enumerate() {
        if i >= start && i < end {
            if !overlaps(item) {
                return None;
            }
            continue;
        }
        let (a, b) = span(item);
        let ok = if i < start { b <= old_a } else { a >= old_b };
        if !ok {
            return None;
        }
    }
    Some((start, end))
}

fn shifted(v: usize, delta: isize) -> usize {
    (v as isize + delta) as usize
}

fn shift_row(row: &mut NoteRow, delta: isize) {
    if delta == 0 {
        return;
    }
    row.from = shifted(row.from, delta);
    row.to = shifted(row.to, delta);
    row.body_from = shifted(row.body_from, delta);
    row.body_to = shifted(row.body_to, delta);
    if let Some(d) = &mut row.deferred {
        if let Some(r) = &mut d.def {
            r.start = shifted(r.start, delta);
            r.end = shifted(r.end, delta);
        }
    }
}

/// An edit's answer from the cache before it: re-walk only the root children
/// the range Typst reparsed touches, keep the rest of the walk's findings
/// (moved by the edit's length), and resolve the whole as a new document is
/// resolved. `Err` falls back to a whole collection.
fn apply_incremental(
    cache: Cache,
    source: &Source,
    rules: &Rules,
    edit: &Change,
) -> Result<Cache, ()> {
    let text = source.text();
    let new_len = text.len();
    let delta = edit.inserted as isize - (edit.to as isize - edit.from as isize);
    if cache.len as isize + delta != new_len as isize || cache.errors {
        return Err(());
    }
    if edit.reparsed.start == 0 && edit.reparsed.end == new_len {
        return Err(());
    }
    let root = LinkedNode::new(source.root());
    let offsets = crate::diagnostics::Offsets::of(source);
    let (children, new_win) = select_window(&root, edit.reparsed.clone(), &offsets).ok_or(())?;
    let ins_end = edit.from + edit.inserted;
    let map_start = |x: usize| -> usize {
        if x <= edit.from {
            x
        } else if x >= ins_end {
            shifted(x, -delta)
        } else {
            edit.from
        }
    };
    let map_end = |x: usize| -> usize {
        if x <= edit.from {
            x
        } else if x >= ins_end {
            shifted(x, -delta)
        } else {
            edit.to
        }
    };
    let old_a = map_start(new_win.start);
    let old_b = map_end(new_win.end);
    if old_a > old_b || old_b > cache.len {
        return Err(());
    }

    let mut walked = Walk {
        found: Vec::new(),
        defs: Vec::new(),
        walked: 0,
        errors: false,
    };
    for child in &children {
        walk(child, text, rules, &Parent::None, &mut walked, &offsets);
    }
    if walked.errors {
        return Err(());
    }
    let new_found = walked.found;
    let new_defs = walked.defs;

    let Cache {
        found: old_found,
        defs: old_defs,
        rows: _,
        walked: _,
        errors: _,
        len: _,
    } = cache;

    // ---- the notes found ----
    let (cut_start, cut_end) = splice_bounds(
        &old_found,
        |f| f.row.to > old_a && f.row.from < old_b,
        |f| (f.row.from, f.row.to),
        old_a,
        old_b,
    )
    .ok_or(())?;
    let old_count = cut_end - cut_start;
    let old_len = old_found.len();
    let mut it = old_found.into_iter();
    let prefix: Vec<Found> = it.by_ref().take(cut_start).collect();
    let _dropped: Vec<Found> = it.by_ref().take(old_count).collect();
    let tail: Vec<Found> = it.collect();
    if tail.len() != old_len - cut_end {
        return Err(());
    }
    let count_delta = new_found.len() as isize - old_count as isize;
    let mut found = Vec::with_capacity(prefix.len() + new_found.len() + tail.len());
    found.extend(prefix);
    for mut f in new_found {
        if let Parent::Note(p) = &mut f.parent {
            *p += cut_start;
        }
        found.push(f);
    }
    for mut f in tail {
        shift_row(&mut f.row, delta);
        if let Parent::Note(p) = &mut f.parent {
            if *p >= cut_end {
                *p = (*p as isize + count_delta) as usize;
            } else if *p >= cut_start {
                return Err(());
            }
        }
        found.push(f);
    }

    // ---- the deferred bodies found ----
    let (dstart, dend) = splice_bounds(
        &old_defs,
        |d| d.call.end > old_a && d.call.start < old_b,
        |d| (d.call.start, d.call.end),
        old_a,
        old_b,
    )
    .ok_or(())?;
    let dcount = dend - dstart;
    let old_defs_len = old_defs.len();
    let mut dit = old_defs.into_iter();
    let dprefix: Vec<Def> = dit.by_ref().take(dstart).collect();
    let _ddropped: Vec<Def> = dit.by_ref().take(dcount).collect();
    let dtail: Vec<Def> = dit.collect();
    if dtail.len() != old_defs_len - dend {
        return Err(());
    }
    let mut defs = Vec::with_capacity(dprefix.len() + new_defs.len() + dtail.len());
    defs.extend(dprefix);
    defs.extend(new_defs);
    for mut d in dtail {
        if delta != 0 {
            d.call.start = shifted(d.call.start, delta);
            d.call.end = shifted(d.call.end, delta);
            d.body.start = shifted(d.body.start, delta);
            d.body.end = shifted(d.body.end, delta);
        }
        defs.push(d);
    }

    let rows = resolve(&found, &defs);
    Ok(Cache {
        found,
        defs,
        rows,
        walked: walked.walked,
        errors: false,
        len: new_len,
    })
}

fn walk(
    node: &LinkedNode,
    text: &str,
    rules: &Rules,
    parent: &Parent,
    gathered: &mut Walk,
    offsets: &crate::diagnostics::Offsets,
) {
    gathered.walked += 1;
    gathered.errors |= node.kind().is_error();
    // A note, marker or body walks its own arguments, each with its parent.
    if node.kind() == SyntaxKind::FuncCall
        && call(node, text, rules, parent, gathered, offsets).is_some()
    {
        return;
    }
    for child in node.children() {
        walk(&child, text, rules, parent, gathered, offsets);
    }
}

/// A call's start: its `#` in markup, the callee in code.
fn call_start(node: &LinkedNode) -> usize {
    match node.prev_sibling_with_trivia() {
        Some(hash) if hash.kind() == SyntaxKind::Hash => hash.offset(),
        _ => node.offset(),
    }
}

struct Args<'a> {
    positional: Vec<LinkedNode<'a>>,
    named: Vec<(String, LinkedNode<'a>)>,
}

fn args_of<'a>(call: &LinkedNode<'a>) -> Option<Args<'a>> {
    let args = call.children().find(|c| c.kind() == SyntaxKind::Args)?;
    let mut out = Args {
        positional: Vec::new(),
        named: Vec::new(),
    };
    for child in args.children() {
        match child.kind() {
            SyntaxKind::Named => {
                let mut parts = child.children().filter(|c| !c.kind().is_trivia());
                let name = parts.next().filter(|n| n.kind() == SyntaxKind::Ident);
                let value = parts.find(|c| c.kind() != SyntaxKind::Colon);
                if let (Some(name), Some(value)) = (name, value) {
                    out.named.push((name.leaf_text().to_string(), value));
                }
            }
            SyntaxKind::LeftParen
            | SyntaxKind::RightParen
            | SyntaxKind::Comma
            | SyntaxKind::Spread => {}
            kind if kind.is_trivia() || kind.is_error() => {}
            _ => out.positional.push(child),
        }
    }
    Some(out)
}

fn named<'a, 'b>(args: &'b Args<'a>, params: &[String]) -> Option<&'b LinkedNode<'a>> {
    args.named
        .iter()
        .find(|(n, _)| params.iter().any(|p| p == n))
        .map(|(_, v)| v)
}

fn string(node: &LinkedNode) -> Option<String> {
    node.cast::<ast::Str>().map(|s| s.get().to_string())
}

/// The inside of a `[…]`: past the bracket, and up to the closing one if it
/// was written.
fn inside(block: &LinkedNode, offsets: &crate::diagnostics::Offsets) -> Range<usize> {
    let range = offsets.span(block.range());
    let closed = block
        .children()
        .next_back()
        .is_some_and(|c| c.kind() == SyntaxKind::RightBracket);
    (range.start + 1)..(if closed { range.end - 1 } else { range.end })
}

/// A name written as a `[…]` group may still carry the quotes a string would
/// (`#note_named["scope"]`, which a shipped template has).
fn unquote(s: &str) -> String {
    let t = s.trim();
    t.strip_prefix('"')
        .and_then(|t| t.strip_suffix('"'))
        .unwrap_or(t)
        .to_owned()
}

/// Reads one call. `None` when it is not a note, a marker or a body, and the
/// walk goes on into it as into any node.
fn call(
    node: &LinkedNode,
    text: &str,
    rules: &Rules,
    parent: &Parent,
    gathered: &mut Walk,
    offsets: &crate::diagnostics::Offsets,
) -> Option<()> {
    let callee = node.children().find(|c| !c.kind().is_trivia())?;
    if callee.kind() != SyntaxKind::Ident {
        return None;
    }
    let name = callee.leaf_text().to_string();
    let from = offsets.at(call_start(node));
    let to = offsets.at(node.range().end);
    let series = |args: &Args, command: &str| -> String {
        if let Some(s) = named(args, &rules.channel_params)
            .and_then(string)
            .filter(|s| !s.is_empty())
        {
            return s;
        }
        if rules.stream.contains(command) {
            if let Some(s) = args
                .positional
                .first()
                .and_then(string)
                .filter(|s| !s.is_empty())
            {
                return s;
            }
        }
        rules
            .fixed
            .get(command)
            .cloned()
            .unwrap_or_else(|| rules.default_series.clone())
    };

    if rules.body.contains(&name) {
        let args = args_of(node)?;
        let block = args
            .positional
            .iter()
            .rev()
            .find(|p| p.kind() == SyntaxKind::ContentBlock)?;
        let body = inside(block, offsets);
        let index = gathered.found.len();
        gathered.found.push(Found {
            row: NoteRow {
                from,
                to,
                body_from: body.start,
                body_to: body.end,
                has_body: true,
                series: series(&args, &name),
                command: name,
                depth: 0,
                deferred: None,
            },
            parent: parent.clone(),
        });
        // Everything but the body is outside the note: a note in an argument
        // is the note's sibling, as `spans.ts` has it.
        let block_start = block.offset();
        for p in &args.positional {
            let inner = if p.offset() == block_start {
                Parent::Note(index)
            } else {
                parent.clone()
            };
            walk(p, text, rules, &inner, gathered, offsets);
        }
        for (_, v) in &args.named {
            walk(v, text, rules, parent, gathered, offsets);
        }
        return Some(());
    }

    if let Some(default_kind) = rules.refs.get(&name) {
        let args = args_of(node)?;
        let (marker, kind, series) = match args.positional.first() {
            // `#הערה_בשם[א]`: the whole group is the name.
            Some(p) if p.kind() == SyntaxKind::ContentBlock && args.named.is_empty() => {
                let marker = unquote(&text[inside(p, offsets)]);
                (marker, default_kind.clone(), None)
            }
            _ => {
                let marker = named(&args, &rules.name_params)
                    .or_else(|| args.positional.first())
                    .and_then(string)?;
                let kind = named(&args, &rules.kind_params)
                    .map(|k| match k.cast::<ast::Str>() {
                        Some(s) => s.get().to_string(),
                        None => text[offsets.span(k.range())].trim().to_owned(),
                    })
                    .unwrap_or_else(|| default_kind.clone());
                let series = series(&args, &kind);
                (marker, kind, Some(series))
            }
        };
        let series = series.unwrap_or_else(|| {
            rules
                .fixed
                .get(&kind)
                .cloned()
                .unwrap_or_else(|| rules.default_series.clone())
        });
        gathered.found.push(Found {
            row: NoteRow {
                from,
                to,
                body_from: to,
                body_to: to,
                has_body: false,
                command: kind,
                depth: 0,
                series,
                deferred: Some(Deferred {
                    name: marker,
                    def: None,
                }),
            },
            parent: parent.clone(),
        });
        return Some(());
    }

    if rules.defs.contains(&name) {
        let args = args_of(node)?;
        let block = args
            .positional
            .iter()
            .rev()
            .find(|p| p.kind() == SyntaxKind::ContentBlock)?;
        let marker = match named(&args, &rules.name_params).or_else(|| args.positional.first()) {
            // `#note_body["scope"][…]`: the name in a group of its own, as a
            // marker may have it.
            Some(p) if p.kind() == SyntaxKind::ContentBlock && p.offset() != block.offset() => {
                unquote(&text[inside(p, offsets)])
            }
            p => p.and_then(string)?,
        };
        let body = inside(block, offsets);
        gathered.defs.push(Def {
            name: marker.clone(),
            call: from..to,
            body,
        });
        walk(block, text, rules, &Parent::Def(marker), gathered, offsets);
        return Some(());
    }
    None
}

/// How many documents are held open. A page that goes away never says so, so
/// without a bound every text ever opened stays until the process exits (#296).
const MAX_OPEN: usize = 64;

/// One held document: when it was last asked about, and the document behind
/// its own lock, so requests for it queue on one another and not on the table.
struct Held {
    used: u64,
    doc: Arc<Mutex<Doc>>,
}

/// The open documents, each with when it was last asked about.
#[derive(Default)]
struct Open {
    docs: HashMap<String, Held>,
    clock: u64,
}

impl Open {
    #[cfg(test)]
    fn get_mut(&mut self, name: &str) -> Option<Arc<Mutex<Doc>>> {
        self.clock += 1;
        let now = self.clock;
        self.docs.get_mut(name).map(|held| {
            held.used = now;
            Arc::clone(&held.doc)
        })
    }

    /// Hold `doc`, dropping the one asked about longest ago if there is no
    /// room. An edit to a dropped name is refused, and the app's mirror answers
    /// a refusal by sending the whole text again.
    fn insert(&mut self, name: String, doc: Doc) {
        if !self.docs.contains_key(&name) && self.docs.len() >= MAX_OPEN {
            let oldest = self
                .docs
                .iter()
                .min_by_key(|(_, held)| held.used)
                .map(|(name, _)| name.clone());
            if let Some(oldest) = oldest {
                self.docs.remove(&oldest);
            }
        }
        self.clock += 1;
        self.docs.insert(
            name,
            Held {
                used: self.clock,
                doc: Arc::new(Mutex::new(doc)),
            },
        );
    }

    fn remove(&mut self, name: &str) {
        self.docs.remove(name);
    }

    /// The document held under `name`, if any, marked as just asked about.
    /// The table lock is dropped before the document's is taken.
    fn get(&mut self, name: &str) -> Result<Arc<Mutex<Doc>>, String> {
        let held = self
            .docs
            .get_mut(name)
            .ok_or_else(|| format!("notes: no document is open as {name:?}"))?;
        self.clock += 1;
        held.used = self.clock;
        Ok(Arc::clone(&held.doc))
    }

    /// The document held under `name`, without touching its place in the LRU.
    fn doc(&self, name: &str) -> Option<Arc<Mutex<Doc>>> {
        self.docs.get(name).map(|held| Arc::clone(&held.doc))
    }
}

static DOCS: Mutex<Option<Open>> = Mutex::new(None);

#[derive(Deserialize)]
struct Edit {
    from: usize,
    to: usize,
    insert: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    doc: String,
    /// The whole text: opens the document, or starts it over.
    text: Option<String>,
    /// The rules: with `text`, else the app's (`Rules::app`); kept after.
    rules: Option<Rules>,
    /// One change to the text the service already holds.
    edit: Option<Edit>,
    /// Forget the document.
    #[serde(default)]
    close: bool,
}

/// `notes`: `{doc, text, rules}` opens a document, `{doc, edit: {from, to,
/// insert}}` changes it, `{doc, close: true}` forgets it. Opening (and a read
/// with no edit) answers the whole note list; an edit answers **changed rows
/// only** — `{length, from, removed, inserted}` — against the rows the last
/// answer described (#443). Either way `length` is the text's length, which a
/// caller compares with its own to know it is in step.
///
/// The table is one lock for every window's documents, so it is held only to
/// look a document up or put one in, and the document itself is behind its own
/// lock: the walk is the work (#320). Two requests for one document wait for
/// each other on that document's lock; two documents never wait for each
/// other. A request whose document is closed or re-opened meanwhile answers
/// from the copy it holds.
pub fn notes_request(input_json: &str) -> Reply {
    let request: Request = match serde_json::from_str(input_json) {
        Ok(r) => r,
        Err(e) => return Reply::Refused(format!("notes: {e}")),
    };
    if request.close {
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        docs.get_or_insert_with(Open::default).remove(&request.doc);
        return Reply::Answer(json!({}));
    }
    if let Some(text) = request.text {
        let held = {
            let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
            docs.get_or_insert_with(Open::default).doc(&request.doc)
        };
        let rules = match request.rules {
            Some(rules) => rules,
            None => match held {
                Some(doc) => doc.lock().unwrap_or_else(|e| e.into_inner()).rules.clone(),
                None => Rules::app(),
            },
        };
        // The parse and the walk, with every lock dropped.
        let mut doc = Doc::new(&text, rules);
        let answer = doc.answer_whole(None);
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        docs.get_or_insert_with(Open::default)
            .insert(request.doc, doc);
        return Reply::Answer(answer);
    }
    let doc = {
        let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
        let docs = docs.get_or_insert_with(Open::default);
        match docs.get(&request.doc) {
            Ok(doc) => doc,
            Err(why) => return Reply::Refused(why),
        }
    };
    // This document's own lock, so a second request for it waits its turn.
    let mut doc = doc.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(rules) = request.rules {
        doc.set_rules(rules);
    }
    match request.edit {
        Some(e) => {
            let reparsed = match doc.edit(e.from, e.to, &e.insert) {
                Ok(r) => r,
                Err(why) => return Reply::Refused(format!("notes: {why}")),
            };
            Reply::Answer(doc.answer(Some(reparsed)))
        }
        None => Reply::Answer(doc.answer_whole(None)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> Rules {
        Rules {
            body: ["הערה", "הערת_מקור", "הערה_זרם"].map(String::from).into(),
            refs: [("הערה_בשם".to_owned(), "הערה".to_owned())].into(),
            defs: ["גוף_הערה".to_owned()].into(),
            name_params: vec!["שם".into()],
            kind_params: vec!["סוג".into()],
            channel_params: vec!["ערוץ".into()],
            stream: ["הערה_זרם".to_owned()].into(),
            fixed: [("הערת_מקור".to_owned(), "מקורות".to_owned())].into(),
            default_series: "ראשי".into(),
        }
    }

    fn rows(text: &str) -> Vec<(String, usize, String, String)> {
        Doc::new(text, rules())
            .notes()
            .into_iter()
            .map(|n| {
                (
                    n.command,
                    n.depth,
                    text[n.body_from..n.body_to].to_owned(),
                    n.series,
                )
            })
            .collect()
    }

    #[test]
    fn a_note_inside_a_note_is_beneath_it() {
        assert_eq!(
            rows("א#הערה[ב#הערת_מקור[ג]ד] ה#הערה(ערוץ: \"צד\")[ו]"),
            vec![
                ("הערה".into(), 0, "ב#הערת_מקור[ג]ד".into(), "ראשי".into()),
                ("הערת_מקור".into(), 1, "ג".into(), "מקורות".into()),
                ("הערה".into(), 0, "ו".into(), "צד".into()),
            ]
        );
    }

    #[test]
    fn a_note_two_deep_is_counted_two_deep() {
        assert_eq!(
            rows("א#הערה[ב#הערה[ג#הערה[ד]ה]ו]")
                .iter()
                .map(|r| (r.1, r.2.clone()))
                .collect::<Vec<_>>(),
            vec![
                (0, "ב#הערה[ג#הערה[ד]ה]ו".to_string()),
                (1, "ג#הערה[ד]ה".to_string()),
                (2, "ד".to_string()),
            ]
        );
    }

    #[test]
    fn the_document_asked_about_longest_ago_makes_room() {
        let mut open = Open::default();
        for n in 0..MAX_OPEN {
            open.insert(n.to_string(), Doc::new("", rules()));
        }
        assert!(
            open.get_mut("0").is_some(),
            "asked about, so no longer oldest"
        );
        open.insert("one more".into(), Doc::new("", rules()));
        assert_eq!(open.docs.len(), MAX_OPEN);
        assert!(open.get_mut("1").is_none());
        assert!(open.get_mut("0").is_some() && open.get_mut("one more").is_some());
    }

    #[test]
    fn a_note_two_deep_is_three_levels() {
        // #332: the slot bookkeeping in both TeX writers is invisible at depth
        // 1, so the index is held at depth 2 as well.
        assert_eq!(
            rows("א#הערה[ב#הערה[ג#הערה[ד]]]"),
            vec![
                ("הערה".into(), 0, "ב#הערה[ג#הערה[ד]]".into(), "ראשי".into()),
                ("הערה".into(), 1, "ג#הערה[ד]".into(), "ראשי".into()),
                ("הערה".into(), 2, "ד".into(), "ראשי".into()),
            ]
        );
    }

    #[test]
    fn a_stream_names_its_channel_first() {
        assert_eq!(rows("#הערה_זרם(\"פירוש\")[א]")[0].3, "פירוש");
    }

    #[test]
    fn a_half_typed_note_runs_to_the_end() {
        let text = "א#הערה[ב";
        let n = &Doc::new(text, rules()).notes()[0];
        assert_eq!((&text[n.body_from..n.body_to], n.to), ("ב", text.len()));
    }

    #[test]
    fn a_deferred_body_hangs_its_notes_under_its_marker() {
        let text = "א#הערה_בשם(\"x\") ב#הערה[ג]\n\n#גוף_הערה(\"x\")[ד#הערה[ה]]\n";
        let notes = Doc::new(text, rules()).notes();
        let got: Vec<_> = notes
            .iter()
            .map(|n| (n.depth, &text[n.body_from..n.body_to], n.has_body))
            .collect();
        assert_eq!(
            got,
            vec![(0, "ד#הערה[ה]", true), (1, "ה", true), (0, "ג", true)]
        );
        let def = notes[0].deferred.as_ref().unwrap();
        assert_eq!(def.name, "x");
        assert!(text[def.def.clone().unwrap()].starts_with("#גוף_הערה"));
    }

    #[test]
    fn a_body_may_name_itself_in_brackets() {
        let text = "a#הערה_בשם[\"x\"] b\n#גוף_הערה[\"x\"][prose]";
        let n = &notes(&Source::detached(text), &rules());
        assert_eq!(n.len(), 1);
        assert!(n[0].has_body);
        assert_eq!(&text[n[0].body_from..n[0].body_to], "prose");
    }

    #[test]
    fn a_marker_with_no_body_yet_has_none() {
        let n = &Doc::new("#הערה_בשם[\"y\"]", rules()).notes()[0];
        assert!(!n.has_body);
        assert_eq!(n.deferred.as_ref().unwrap().name, "y");
        assert_eq!(n.deferred.as_ref().unwrap().def, None);
    }

    #[test]
    fn an_edit_is_the_same_as_starting_over() {
        let before = "א#הערה[ב] ג";
        let mut doc = Doc::new(before, rules());
        // UTF-16: every Hebrew letter here is one unit.
        let at = before.chars().count();
        doc.edit(at, at, " #הערה[ד]").unwrap();
        let after = format!("{before} #הערה[ד]");
        assert_eq!(doc.notes(), Doc::new(&after, rules()).notes());
        assert_eq!(doc.notes().len(), 2);
    }

    #[test]
    fn the_service_answers_in_utf16() {
        let open = json!({ "doc": "t", "text": "𝔸#הערה[ב]", "rules": {
            "body": ["הערה"], "defaultSeries": "ראשי" } });
        let Reply::Answer(a) = notes_request(&open.to_string()) else {
            panic!()
        };
        // 𝔸 is two UTF-16 units.
        assert_eq!(a["notes"][0]["from"], 2);
        assert_eq!(a["notes"][0]["bodyFrom"], 8);
        let edit = json!({ "doc": "t", "edit": { "from": 0, "to": 2, "insert": "" } });
        let Reply::Answer(a) = notes_request(&edit.to_string()) else {
            panic!()
        };
        // Changed rows only: the edit removed the astral character, which was
        // before the note, so the note is resent shifted rather than kept.
        assert_eq!(a["length"], 8);
        assert_eq!(a["from"], 0);
        assert_eq!(a["removed"], 1);
        assert_eq!(a["inserted"][0]["from"], 0);
        notes_request(&json!({ "doc": "t", "close": true }).to_string());
    }

    #[test]
    fn two_threads_editing_one_document_are_both_answered() {
        let open = json!({ "doc": "concurrent", "text": "א#הערה[ב] ג" });
        let Reply::Answer(before) = notes_request(&open.to_string()) else {
            panic!("opening the document was refused")
        };
        let at = before["length"].as_u64().unwrap() as usize;
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = ["#הערה[ד]", "#הערה[ה]"]
            .into_iter()
            .map(|insert| {
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    let edit = json!({ "doc": "concurrent", "edit": {
                        "from": at, "to": at, "insert": insert } });
                    barrier.wait();
                    notes_request(&edit.to_string())
                })
            })
            .collect();
        for handle in handles {
            match handle.join().expect("thread") {
                Reply::Answer(_) => {}
                Reply::Refused(why) => panic!("a concurrent edit was refused: {why}"),
            }
        }
        let Reply::Answer(after) = notes_request(&json!({ "doc": "concurrent" }).to_string())
        else {
            panic!("reading the document was refused")
        };
        // Both edits landed: each `#הערה[ד]` is 8 UTF-16 units.
        assert_eq!(after["length"], before["length"].as_u64().unwrap() + 16);
        notes_request(&json!({ "doc": "concurrent", "close": true }).to_string());
    }

    #[test]
    fn a_client_without_rules_reads_by_the_apps() {
        // Emacs sends no rules. A nested English footnote must still be a note,
        // in the main series, one level down.
        let open = json!({ "doc": "no-rules", "text": "#הערה[א #fnote[ב]]" });
        let Reply::Answer(a) = notes_request(&open.to_string()) else {
            panic!("a document opened without rules is refused")
        };
        notes_request(&json!({ "doc": "no-rules", "close": true }).to_string());
        let notes = a["notes"].as_array().expect("notes");
        assert_eq!(notes.len(), 2, "{a}");
        assert_eq!(notes[1]["command"], "fnote");
        assert_eq!(notes[1]["depth"], 1);
        assert_eq!(notes[0]["series"], Rules::app().default_series);
    }
    #[test]
    fn an_edit_walks_the_block_it_touched_not_the_document() {
        // #320: the answer after an edit re-walks the top-level block the
        // reparsed range touches, not the document.
        let mut text = String::new();
        for i in 0..120 {
            let n = i.to_string();
            text.push_str("פסקה ");
            text.push_str(&n);
            text.push_str(" עם #הערה[הערה מספר ");
            text.push_str(&n);
            text.push_str("] כאן.\n\n");
        }
        let mut doc = Doc::new(&text, rules());
        doc.answer(None);
        let whole = doc.walked();
        assert!(whole > 400, "the whole document was not walked: {whole}");
        let at = text.encode_utf16().count();
        doc.edit(at, at, "א").unwrap();
        text.push('א');
        let answer = doc.answer_whole(None);
        let after = doc.walked();
        assert!(
            after * 4 < whole,
            "one edit walked {after} syntax nodes of {whole}"
        );
        let mut fresh = Doc::new(&text, rules());
        assert_eq!(answer["notes"], fresh.answer_whole(None)["notes"]);
    }

    #[test]
    fn an_edited_body_updates_its_marker_elsewhere() {
        // A deferred marker and its body are in different blocks; editing the
        // body's block must still re-pair the marker's row.
        let mut text = "א#הערה_בשם[\"x\"] ב\n\n#גוף_הערה(\"x\")[ראשון]\n".to_owned();
        let mut doc = Doc::new(&text, rules());
        let before = doc.answer_whole(None);
        assert_eq!(before["notes"][0]["hasBody"], true);
        let at = before["notes"][0]["bodyTo"].as_u64().unwrap() as usize;
        doc.edit(at, at, " ועוד").unwrap();
        let mut seen = 0;
        let mut byte = text.len();
        for (i, ch) in text.char_indices() {
            if seen == at {
                byte = i;
                break;
            }
            seen += ch.len_utf16();
        }
        text.insert_str(byte, " ועוד");
        let mut fresh = Doc::new(&text, rules());
        assert_eq!(
            doc.answer_whole(None)["notes"],
            fresh.answer_whole(None)["notes"]
        );
    }

    #[test]
    fn edit_answers_are_changed_rows_and_rebuild_the_whole_list() {
        let mut text =
            "פתיחה#הערה_בשם(\"1\") סוף.\n\n#גוף_הערה(\"1\")[עיין שם]\n\nא#הערה[ב] ג\n".to_owned();
        let mut doc = Doc::new(&text, rules());
        let mut rows = doc.answer_whole(None)["notes"].as_array().unwrap().clone();
        let pieces = [
            "א",
            " ",
            "\n",
            "[",
            "]",
            "#הערה[ב]",
            "#הערה_בשם[\"1\"]",
            "#גוף_הערה(\"1\")[",
            "טקסט",
            "#הדגשה[",
        ];
        let mut seed: u64 = 0x5eed_2345;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        for step in 0..80 {
            let chars: Vec<char> = text.chars().collect();
            let at_char = next() % (chars.len() + 1);
            let cut = if next() % 3 == 0 {
                0
            } else {
                let room = chars.len() - at_char;
                (next() % 4).min(room)
            };
            let piece = if next() % 3 == 0 {
                ""
            } else {
                pieces[next() % pieces.len()]
            };
            // Every character in this document is one UTF-16 unit, so a char
            // index is its UTF-16 offset.
            let from = at_char;
            let to = at_char + cut;
            let old_len = chars.len();
            doc.edit(from, to, piece).unwrap();
            let answer = doc.answer(None);
            if answer["notes"].is_array() {
                rows = answer["notes"].as_array().unwrap().clone();
            } else {
                let from_row = answer["from"].as_u64().unwrap() as usize;
                let removed = answer["removed"].as_u64().unwrap() as usize;
                let inserted = answer["inserted"].as_array().unwrap().clone();
                let shift = answer["length"].as_u64().unwrap() as i64 - old_len as i64;
                let mut kept_tail = rows.split_off(from_row + removed);
                rows.truncate(from_row);
                rows.extend(inserted);
                for row in &mut kept_tail {
                    if let Some(o) = row.as_object_mut() {
                        for key in ["from", "to", "bodyFrom", "bodyTo"] {
                            let x = o[key].as_i64().unwrap();
                            o.insert(key.to_owned(), json!(x + shift));
                        }
                        if let Some(Value::Object(d)) = o.get_mut("deferred") {
                            for key in ["defFrom", "defTo"] {
                                let x = d[key].as_i64().unwrap();
                                if x >= 0 {
                                    d.insert(key.to_owned(), json!(x + shift));
                                }
                            }
                        }
                    }
                }
                rows.extend(kept_tail);
            }
            let mut next_chars: Vec<char> = chars[..at_char].to_vec();
            next_chars.extend(piece.chars());
            next_chars.extend_from_slice(&chars[at_char + cut..]);
            text = next_chars.into_iter().collect();
            let mut fresh = Doc::new(&text, rules());
            assert_eq!(
                rows,
                fresh.answer_whole(None)["notes"]
                    .as_array()
                    .unwrap()
                    .clone(),
                "step {step}"
            );
        }
    }
}
