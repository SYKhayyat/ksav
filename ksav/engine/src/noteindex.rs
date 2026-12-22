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
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};
use typst::syntax::{ast, LinkedNode, Source, SyntaxKind};

use crate::services::Reply;

/// What makes a call a note, as the app's `note-commands.ts` says.
#[derive(Debug, Clone, Default, Deserialize)]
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
    pub source: Source,
    pub rules: Rules,
}

impl Doc {
    pub fn new(text: &str, rules: Rules) -> Self {
        Self {
            source: Source::detached(text.to_owned()),
            rules,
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
        Ok(self.source.edit(from..to, insert))
    }

    pub fn notes(&self) -> Vec<NoteRow> {
        notes(&self.source, &self.rules)
    }

    fn utf16(&self, byte: usize) -> usize {
        self.source.lines().byte_to_utf16(byte).unwrap_or(0)
    }

    /// The service's answer: every note, in UTF-16. A note's prose is not sent:
    /// it is the caller's own text between `bodyFrom` and `bodyTo` (#325).
    pub fn answer(&self, reparsed: Option<Range<usize>>) -> Value {
        let text = self.source.text();
        let rows: Vec<Value> = self
            .notes()
            .into_iter()
            .map(|n| {
                json!({
                    "from": self.utf16(n.from),
                    "to": self.utf16(n.to),
                    "bodyFrom": self.utf16(n.body_from),
                    "bodyTo": self.utf16(n.body_to),
                    "hasBody": n.has_body,
                    "command": n.command,
                    "depth": n.depth,
                    "series": n.series,
                    "deferred": n.deferred.map(|d| {
                        let (from, to) = d
                            .def
                            .map_or((-1, -1), |r| (self.utf16(r.start) as i64, self.utf16(r.end) as i64));
                        json!({ "name": d.name, "defFrom": from, "defTo": to })
                    }),
                })
            })
            .collect();
        let mut out = json!({
            "length": self.utf16(text.len()),
            "notes": rows,
        });
        if let Some(r) = reparsed {
            out["reparsed"] = json!({ "from": self.utf16(r.start), "to": self.utf16(r.end) });
        }
        out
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

/// Every note in reading order: markers in document order, and a note written
/// inside another note's prose directly beneath it, wherever its bytes are.
/// The rules are `notesOf`'s in `app/src/notes.ts`.
pub fn notes(source: &Source, rules: &Rules) -> Vec<NoteRow> {
    let mut found = Vec::new();
    let mut defs = Vec::new();
    walk(
        &LinkedNode::new(source.root()),
        source.text(),
        rules,
        &Parent::None,
        &mut found,
        &mut defs,
    );

    // The first definition of a name wins, which is the prelude's `_nb_find`.
    let mut body_for: HashMap<&str, &Def> = HashMap::new();
    for d in &defs {
        body_for.entry(d.name.as_str()).or_insert(d);
    }
    // The first marker for a name is the one whose place the prose takes.
    let mut marker_for: HashMap<String, usize> = HashMap::new();
    for (i, f) in found.iter_mut().enumerate() {
        if let Some(deferred) = &mut f.row.deferred {
            if let Some(d) = body_for.get(deferred.name.as_str()) {
                deferred.def = Some(d.call.clone());
                f.row.body_from = d.body.start;
                f.row.body_to = d.body.end;
                f.row.has_body = true;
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
        let mut row = found[i].row.clone();
        row.depth = depth;
        out.push(row);
        stack.extend(children[i].iter().rev().map(|&c| (c, depth + 1)));
    }
    // A note only a cycle reaches keeps its place at the end, at depth 0,
    // rather than leaving the list.
    let mut lost: Vec<usize> = (0..found.len()).filter(|&i| !seen[i]).collect();
    lost.sort_by_key(|&i| found[i].row.from);
    out.extend(lost.into_iter().map(|i| found[i].row.clone()));
    out
}

fn walk(
    node: &LinkedNode,
    text: &str,
    rules: &Rules,
    parent: &Parent,
    found: &mut Vec<Found>,
    defs: &mut Vec<Def>,
) {
    // A note, marker or body walks its own arguments, each with its parent.
    if node.kind() == SyntaxKind::FuncCall && call(node, text, rules, parent, found, defs).is_some()
    {
        return;
    }
    for child in node.children() {
        walk(&child, text, rules, parent, found, defs);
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
fn inside(block: &LinkedNode) -> Range<usize> {
    let range = block.range();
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
    found: &mut Vec<Found>,
    defs: &mut Vec<Def>,
) -> Option<()> {
    let callee = node.children().find(|c| !c.kind().is_trivia())?;
    if callee.kind() != SyntaxKind::Ident {
        return None;
    }
    let name = callee.leaf_text().to_string();
    let from = call_start(node);
    let to = node.range().end;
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
        let body = inside(block);
        let index = found.len();
        found.push(Found {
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
            walk(p, text, rules, &inner, found, defs);
        }
        for (_, v) in &args.named {
            walk(v, text, rules, parent, found, defs);
        }
        return Some(());
    }

    if let Some(default_kind) = rules.refs.get(&name) {
        let args = args_of(node)?;
        let (marker, kind, series) = match args.positional.first() {
            // `#הערה_בשם[א]`: the whole group is the name.
            Some(p) if p.kind() == SyntaxKind::ContentBlock && args.named.is_empty() => {
                let marker = unquote(&text[inside(p)]);
                (marker, default_kind.clone(), None)
            }
            _ => {
                let marker = named(&args, &rules.name_params)
                    .or_else(|| args.positional.first())
                    .and_then(string)?;
                let kind = named(&args, &rules.kind_params)
                    .map(|k| match k.cast::<ast::Str>() {
                        Some(s) => s.get().to_string(),
                        None => text[k.range()].trim().to_owned(),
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
        found.push(Found {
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
                unquote(&text[inside(p)])
            }
            p => p.and_then(string)?,
        };
        let body = inside(block);
        defs.push(Def {
            name: marker.clone(),
            call: from..to,
            body,
        });
        walk(block, text, rules, &Parent::Def(marker), found, defs);
        return Some(());
    }
    None
}

/// How many documents are held open. A page that goes away never says so, so
/// without a bound every text ever opened stays until the process exits (#296).
const MAX_OPEN: usize = 64;

/// The open documents, each with when it was last asked about.
#[derive(Default)]
struct Open {
    docs: HashMap<String, (u64, Doc)>,
    clock: u64,
}

impl Open {
    fn get_mut(&mut self, name: &str) -> Option<&mut Doc> {
        self.clock += 1;
        let now = self.clock;
        self.docs.get_mut(name).map(|(used, doc)| {
            *used = now;
            doc
        })
    }

    /// Hold `doc`, dropping the one asked about longest ago if there is no
    /// room. An edit to a dropped name is refused, and the app's mirror answers
    /// a refusal by sending the whole text again.
    fn insert(&mut self, name: String, doc: Doc) {
        if !self.docs.contains_key(&name) && self.docs.len() >= MAX_OPEN {
            let oldest = self.docs.iter().min_by_key(|(_, (used, _))| *used);
            if let Some(oldest) = oldest.map(|(name, _)| name.clone()) {
                self.docs.remove(&oldest);
            }
        }
        self.clock += 1;
        self.docs.insert(name, (self.clock, doc));
    }

    fn remove(&mut self, name: &str) {
        self.docs.remove(name);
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
/// insert}}` changes it, `{doc, close: true}` forgets it. Each answer is the
/// whole note list and the text's `length`, which a caller compares with its
/// own to know it is in step.
pub fn notes_request(input_json: &str) -> Reply {
    let request: Request = match serde_json::from_str(input_json) {
        Ok(r) => r,
        Err(e) => return Reply::Refused(format!("notes: {e}")),
    };
    let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
    let docs = docs.get_or_insert_with(Open::default);
    if request.close {
        docs.remove(&request.doc);
        return Reply::Answer(json!({}));
    }
    if let Some(text) = &request.text {
        let rules = match request.rules {
            Some(rules) => rules,
            None => match docs.get_mut(&request.doc) {
                Some(open) => open.rules.clone(),
                None => Rules::app(),
            },
        };
        let doc = Doc::new(text, rules);
        let answer = doc.answer(None);
        docs.insert(request.doc, doc);
        return Reply::Answer(answer);
    }
    let Some(doc) = docs.get_mut(&request.doc) else {
        return Reply::Refused(format!("notes: no document is open as {:?}", request.doc));
    };
    if let Some(rules) = request.rules {
        doc.rules = rules;
    }
    let reparsed = match request.edit {
        Some(e) => match doc.edit(e.from, e.to, &e.insert) {
            Ok(r) => Some(r),
            Err(why) => return Reply::Refused(format!("notes: {why}")),
        },
        None => None,
    };
    Reply::Answer(doc.answer(reparsed))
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
        assert_eq!(a["notes"][0]["from"], 0);
        assert_eq!(a["length"], 8);
        notes_request(&json!({ "doc": "t", "close": true }).to_string());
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
}
