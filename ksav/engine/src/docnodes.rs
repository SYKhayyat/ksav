//! The call tree the document services read (#442, #444).
//!
//! `docmodel.rs` reads the flat list of calls it needs for a heading or a tag.
//! The services here need the same tree `app/src/spans.ts` builds — which calls
//! stand inside which, what each one is, its argument list and its bodies — so
//! the second reader of that shape lives in one place rather than once per
//! service. Offsets are bytes; a request converts at its own edge, as the other
//! document services do.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::scan::Facts;

pub(crate) fn utf16_to_byte(text: &str, at: usize) -> Option<usize> {
    if text.is_ascii() {
        return (at <= text.len()).then_some(at);
    }
    let mut seen = 0;
    for (byte, ch) in text.char_indices() {
        if seen == at {
            return Some(byte);
        }
        let next = seen + ch.len_utf16();
        if next > at {
            return None;
        }
        seen = next;
    }
    (seen == at).then_some(text.len())
}

pub(crate) fn byte_to_utf16(text: &str, byte: usize) -> usize {
    let mut at = byte.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    if text.is_ascii() {
        return at;
    }
    crate::work::add_offset_bytes(at);
    text[..at].chars().map(char::len_utf16).sum()
}

/// The byte → UTF-16 offset conversion, amortised over many lookups of one
/// text.
///
/// `byte_to_utf16` walks the whole prefix for every question, so a service
/// that answers a list — one call per row — is quadratic in the document: a
/// commentary of ten thousand Hebrew paragraphs took over ten seconds just
/// converting its own offsets. This records the UTF-16 count every 256 bytes,
/// so each lookup walks at most one short window and the whole table is built
/// in one linear pass.
pub(crate) struct Utf16Table<'a> {
    text: &'a str,
    ascii: bool,
    marks: Vec<(usize, usize)>,
}

impl<'a> Utf16Table<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        let ascii = text.is_ascii();
        let mut marks = Vec::new();
        if !ascii {
            crate::work::add_offset_bytes(text.len());
            let mut units = 0usize;
            let mut next = 0usize;
            for (i, ch) in text.char_indices() {
                if i >= next {
                    marks.push((i, units));
                    next = i + 256;
                }
                units += ch.len_utf16();
            }
            marks.push((text.len(), units));
        }
        Self { text, ascii, marks }
    }

    pub(crate) fn at(&self, byte: usize) -> usize {
        let mut at = byte.min(self.text.len());
        if self.ascii {
            return at;
        }
        while at > 0 && !self.text.is_char_boundary(at) {
            at -= 1;
        }
        let idx = self
            .marks
            .partition_point(|&(start, _)| start <= at)
            .saturating_sub(1);
        let (mut b, mut units) = self.marks[idx];
        let from = b;
        while b < at {
            let ch = self.text[b..].chars().next().unwrap();
            b += ch.len_utf8();
            units += ch.len_utf16();
        }
        crate::work::add_offset_bytes(b - from);
        units
    }
}

/// What a call is, as far as the document model's questions go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Role {
    Heading {
        level: u32,
        fixed: bool,
    },
    List(&'static str),
    Item,
    Table,
    Cell {
        header: bool,
        merge: bool,
        span: u32,
    },
    Other,
}

#[derive(Debug, Clone)]
pub(crate) struct Node {
    pub from: usize,
    pub to: usize,
    pub name: String,
    pub hash: bool,
    pub name_from: usize,
    pub name_to: usize,
    pub args: Option<(usize, usize)>,
    pub bodies: Vec<(usize, usize)>,
    pub parent: Option<usize>,
    pub depth: usize,
    pub children: Vec<usize>,
    pub role: Role,
    /// A table's declared column count.
    pub cols: usize,
}

pub(crate) fn lang_of(name: &str) -> &'static str {
    match name.chars().next() {
        Some(c) if c.is_ascii_alphabetic() => "en",
        _ => "he",
    }
}

fn skip_space_tab(text: &str, mut i: usize) -> usize {
    let bytes = text.as_bytes();
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    i
}

/// The prelude's own Hebrew/English pairing, read once: English spelling → the
/// Hebrew name the command is written under.
///
/// `canonical_name` used to keep a second, hand-written table beside this one
/// and it had drifted from the prelude: it named `#code_`, `#linebreak_` and
/// `#hline` where the prelude binds `#mono`, `#lbreak` and `#hrule`, and it had
/// no entry at all for the layout atoms, the definition and verse pairs, or the
/// three alignment commands. Every one of those fell through to the generic
/// container branch of the Markdown/Org/plain export and wrote its arguments as
/// prose (#486's lesson, swept). The pairing is now the only table.
fn aliases() -> &'static HashMap<String, String> {
    static TABLE: OnceLock<HashMap<String, String>> = OnceLock::new();
    TABLE.get_or_init(|| crate::facts::facts().command_en.into_iter().collect())
}

/// The Hebrew name a command is written under, in either spelling.
///
/// The one shared resolver for the document services: the Hebrew half of the
/// prelude's pairing is the canonical name, so a question about a command's role
/// — is this a table, an atom, a definition — is asked once here and never
/// against a literal in one language at the call site.
pub(crate) fn canonical_name(name: &str) -> &str {
    if name
        .chars()
        .next()
        .is_some_and(|c| !c.is_ascii_alphabetic())
    {
        return name;
    }
    aliases().get(name).map_or(name, String::as_str)
}

fn heading_role(name: &str) -> Option<Role> {
    let level = match name {
        "כותרת1" | "h1" => 1,
        "כותרת2" | "h2" => 2,
        "כותרת3" | "h3" => 3,
        "כותרת4" | "h4" => 4,
        "כותרת5" | "h5" => 5,
        "כותרת6" | "h6" => 6,
        "סימן" | "siman" => {
            return Some(Role::Heading {
                level: 1,
                fixed: true,
            })
        }
        "כותרת" | "hlevel" => {
            return Some(Role::Heading {
                level: 0,
                fixed: false,
            })
        }
        _ => return None,
    };
    Some(Role::Heading {
        level,
        fixed: false,
    })
}

fn args_ignored(text: &str, facts: &Facts) -> HashMap<usize, usize> {
    let mut ignored = HashMap::new();
    for r in &facts.comments {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.raws {
        ignored.insert(r.from, r.to);
    }
    for r in &facts.strings {
        ignored.insert(r.from.saturating_sub(1), (r.to + 1).min(text.len()));
    }
    ignored
}

/// The ignored ranges and closer map argument splitting reads, built once for
/// a text and reused across every call.
///
/// `split_args` built both maps for every call, so a loop over a list — one
/// call per heading, one per deferred marker — walked every closer, string and
/// comment in the document for each row and was quadratic in the document.
pub(crate) struct ArgSplitter {
    ignored: HashMap<usize, usize>,
    closes: HashMap<usize, usize>,
}

impl ArgSplitter {
    pub(crate) fn new(text: &str, facts: &Facts) -> Self {
        crate::work::add_splitter(text.len());
        Self {
            ignored: args_ignored(text, facts),
            closes: facts.closes.iter().copied().collect(),
        }
    }

    pub(crate) fn close_of(&self, open: usize) -> Option<usize> {
        self.closes.get(&open).copied()
    }

    pub(crate) fn split_raw(&self, text: &str, from: usize, to: usize) -> Vec<(usize, usize)> {
        let bytes = text.as_bytes();
        let mut out = Vec::new();
        let mut start = from;
        let mut depth: usize = 0;
        let mut i = from;
        while i < to {
            if let Some(&end) = self.ignored.get(&i) {
                i = end.min(to);
                continue;
            }
            if let Some(&close) = self.closes.get(&i) {
                if close < to {
                    i = close + 1;
                    continue;
                }
            }
            match bytes.get(i) {
                Some(b'[' | b'(' | b'{') => depth += 1,
                Some(b']' | b')' | b'}') => depth = depth.saturating_sub(1),
                Some(b',') if depth == 0 => {
                    out.push((start, i));
                    start = i + 1;
                }
                _ => {}
            }
            i += 1;
        }
        out.push((start, to));
        out
    }

    pub(crate) fn split(&self, text: &str, from: usize, to: usize) -> Vec<(usize, usize)> {
        self.split_raw(text, from, to)
            .into_iter()
            .filter(|&(a, b)| !text[a..b].trim().is_empty())
            .collect()
    }

    /// The first colon at bracket depth zero in `text[from..to]`, skipping
    /// comments, raw text and strings — the same rule `split_raw` uses.
    pub(crate) fn top_level_colon(&self, text: &str, from: usize, to: usize) -> Option<usize> {
        let bytes = text.as_bytes();
        let mut i = from;
        let mut depth: usize = 0;
        while i < to {
            if let Some(&end) = self.ignored.get(&i) {
                i = end.min(to);
                continue;
            }
            if let Some(&close) = self.closes.get(&i) {
                if close < to {
                    i = close + 1;
                    continue;
                }
            }
            match bytes.get(i) {
                Some(b'[' | b'(' | b'{') => depth += 1,
                Some(b']' | b')' | b'}') => depth = depth.saturating_sub(1),
                Some(b':') if depth == 0 => return Some(i),
                _ => {}
            }
            i += 1;
        }
        None
    }
}

pub(crate) fn split_args_raw(
    text: &str,
    facts: &Facts,
    from: usize,
    to: usize,
) -> Vec<(usize, usize)> {
    ArgSplitter::new(text, facts).split_raw(text, from, to)
}

pub(crate) fn split_args(text: &str, facts: &Facts, from: usize, to: usize) -> Vec<(usize, usize)> {
    ArgSplitter::new(text, facts).split(text, from, to)
}

fn level_arg(text: &str, from: usize, to: usize) -> Option<u32> {
    let s = &text[from..to];
    for part in s.split(',') {
        let part = part.trim_start();
        let rest = if let Some(r) = part.strip_prefix("רמה") {
            r
        } else if let Some(r) = part.strip_prefix("level") {
            r
        } else {
            continue;
        };
        let rest = rest.trim_start();
        let Some(rest) = rest.strip_prefix(':') else {
            continue;
        };
        let digits: String = rest
            .trim_start()
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        if !digits.is_empty() {
            return digits.parse().ok();
        }
    }
    None
}

fn cols_of(text: &str, splitter: &ArgSplitter, args: (usize, usize)) -> usize {
    for (a, b) in splitter.split(text, args.0, args.1) {
        let arg = &text[a..b];
        let bytes = arg.as_bytes();
        let mut k = arg.len() - arg.trim_start().len();
        if arg[k..].starts_with("עמודות") {
            k += "עמודות".len();
        } else if arg[k..].starts_with("columns") {
            k += "columns".len();
        } else {
            continue;
        }
        while k < bytes.len() && bytes[k].is_ascii_whitespace() {
            k += 1;
        }
        if bytes.get(k) != Some(&b':') {
            continue;
        }
        k += 1;
        while k < bytes.len() && bytes[k].is_ascii_whitespace() {
            k += 1;
        }
        if k >= bytes.len() {
            continue;
        }
        let vstart = a + k;
        // Work with absolute offsets in the whole document: the old code
        // split the value slice with the whole document's facts, so a leading
        // comment whose range covered the small offsets inside that slice
        // swallowed the whole track list and made a three-column table
        // export as one column.
        if text.as_bytes()[vstart] == b'(' {
            if let Some(close) = splitter.close_of(vstart) {
                if close < b {
                    let n = splitter.split(text, vstart + 1, close).len();
                    if n > 0 {
                        return n;
                    }
                }
            }
            continue;
        }
        let digits: String = text[vstart..b]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        if let Ok(n) = digits.parse::<usize>() {
            if n > 0 {
                return n;
            }
        }
    }
    2
}

/// The call tree, outermost first, in document order.
pub(crate) fn nodes(text: &str, facts: &Facts) -> Vec<Node> {
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    let mut arg_splitter: Option<ArgSplitter> = None;
    let mut out: Vec<Node> = Vec::new();
    for h in &facts.heads {
        let name = text[h.name_from..h.name_to].to_string();
        let mut at = skip_space_tab(text, h.name_to);
        let mut args = None;
        if text.as_bytes().get(at) == Some(&b'(') {
            if let Some(&close) = closes.get(&at) {
                args = Some((at + 1, close));
                at = skip_space_tab(text, close + 1);
            }
        }
        let mut bodies = Vec::new();
        while text.as_bytes().get(at) == Some(&b'[') {
            let Some(&close) = closes.get(&at) else { break };
            bodies.push((at + 1, close));
            at = skip_space_tab(text, close + 1);
        }
        let to = if let Some(&(_, b)) = bodies.last() {
            b + 1
        } else if let Some((_, close)) = args {
            close + 1
        } else {
            h.name_to
        };
        let role = match heading_role(&name) {
            Some(Role::Heading { level, fixed }) => {
                let level = if level == 0 {
                    args.and_then(|(a, b)| level_arg(text, a, b))
                        .map_or(1, |n| n.max(1))
                } else {
                    level
                };
                Role::Heading { level, fixed }
            }
            // The structural roles and their English aliases are a closed
            // list. Matching them directly keeps the bracket analysis off
            // `facts()`/`aliases()`: building the whole facts table parses
            // the 550 KB prelude five times, seconds of work in the browser
            // module, on the first edit of every worker.
            _ => match name.as_str() {
                "רשימה" | "bullets" => Role::List("bullets"),
                "ממוספרת" | "numbered" => Role::List("numbered"),
                "ממוספרת_עברית" | "henum" => Role::List("hebrew"),
                "פריט" | "item" => Role::Item,
                "טבלה" | "mktable" => Role::Table,
                "תא" | "cell" | "כותרת_תא" | "headcell" | "מיזוג" | "colspan_" => {
                    let header = matches!(name.as_str(), "כותרת_תא" | "headcell");
                    let merge = matches!(name.as_str(), "מיזוג" | "colspan_");
                    let mut span = 1;
                    if merge {
                        if let Some((a, b)) = args {
                            if let Ok(n) = text[a..b].trim().parse::<u32>() {
                                span = n.max(1);
                            }
                        }
                    }
                    Role::Cell {
                        header,
                        merge,
                        span,
                    }
                }
                _ => Role::Other,
            },
        };
        let cols = if role == Role::Table {
            args.map_or(2, |(a, b)| {
                let splitter = arg_splitter.get_or_insert_with(|| ArgSplitter::new(text, facts));
                cols_of(text, splitter, (a, b))
            })
        } else {
            2
        };
        out.push(Node {
            from: h.from,
            to,
            name,
            hash: h.hash,
            name_from: h.name_from,
            name_to: h.name_to,
            args,
            bodies,
            parent: None,
            depth: 0,
            children: Vec::new(),
            role,
            cols,
        });
    }
    // Containment from the flat list, the same stack walk `spans.ts` does.
    let mut open: Vec<usize> = Vec::new();
    for i in 0..out.len() {
        while let Some(&top) = open.last() {
            if out[top].to <= out[i].from {
                open.pop();
            } else {
                break;
            }
        }
        if let Some(&top) = open.last() {
            out[i].parent = Some(top);
            out[i].depth = out[top].depth + 1;
            out[top].children.push(i);
        }
        open.push(i);
    }
    out
}
