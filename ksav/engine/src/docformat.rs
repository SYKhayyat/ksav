//! What the document is in another format, in and out (#442).
//!
//! `app/src/interchange.ts`, `org.ts` and `markdown.ts` held the whole of this
//! in TypeScript: what each construct *is* and the walk over the document, plus
//! the two dialects that spell them. The engine answers it now: `ksav` out to
//! Markdown, plain text or Org, and back in from Org or Word. Offsets in the
//! answer's `ImportResult` are the client's UTF-16, as everywhere else.
//!
//! Word in is the `docx` module beside this one: a `.docx` is a zip of binary,
//! so for `from: "docx"` the request's `text` is the file's bytes in base64 and
//! the answer is the same `{body, text, dir, dropped}` shape Org gives.
//!
//! The direction every answer carries is `docmodel::mostly_hebrew`, the one
//! rule the `direction` service uses: the two copies this module and `docmodel`
//! held disagreed on English documents made mostly of structure.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::docnodes::{nodes, ArgSplitter, Node, Role};
use crate::noteindex::Rules;
use crate::scan::scan_bytes;
use crate::services::Reply;

/// The command a document wrote, in the Hebrew name the tables below use.
///
/// Read through the prelude's own alias table (`model::vocab`) rather than a
/// second hand-written list: every English spelling the prelude defines —
/// `#vspace`, `#pbreak`, `#deflist`, `#verse`, `#xref`, `#mono` and the rest —
/// used to miss the tables in this file and fall into the generic container
/// branch, which wrote their arguments into the text as prose.
fn canonical_name(name: &str) -> &str {
    crate::model::vocab::spelled(name).map_or(name, |s| s.hebrew)
}

// ---------------------------------------------------------------- names

/// The mark classes' meanings, as `interchange.ts::EMPHASIS` states them.
///
/// Underline, superscript, subscript and small caps were missing from this table,
/// so `#קו_תחתון[…]` and the other three fell through to the generic container
/// branch and exported as bare words — the writer's emphasis silently gone in
/// every plain-text format. The English spellings (`#uline`, `#sup`, `#sub_`,
/// `#scaps`) come through the prelude alias table; `strong` and `emph`, which
/// are Typst's own names for the same two marks, are named here as well.
fn emphasis_of(name: &str) -> Option<&'static str> {
    let canon = canonical_name(name);
    Some(match canon {
        "הדגשה" | "דיבור_המתחיל" | "אות" | "strong" => "bold",
        "נטוי" | "פסוק" | "גמרא" | "emph" => "italic",
        "קו_חוצה" => "strike",
        "קוד" => "code",
        "סימון" => "mark",
        "קו_תחתון" => "underline",
        "עילי" => "superscript",
        "תחתי" => "subscript",
        "רברבתי" => "smallcaps",
        _ => return None,
    })
}

/// The pair constructs, whose two bodies mean different things (#200).
fn pair_of(name: &str) -> Option<&'static str> {
    match canonical_name(name) {
        "הגדרה" => Some("definition"),
        "פסוק" => Some("verse"),
        _ => None,
    }
}

/// The layout atoms, in the vocabulary the dialects write.
fn atom_of(name: &str) -> Option<&'static str> {
    Some(match canonical_name(name) {
        "חסר" => "gap",
        "קו_מפריד" => "rule",
        "מרווח" => "vspace",
        "רווח_אופקי" => "hspace",
        "מעבר_עמוד" => "pagebreak",
        "מעבר_שורה" => "linebreak",
        "מעבר_פסקה" => "parabreak",
        "מעבר_טור" => "colbreak",
        _ => return None,
    })
}

/// A document's own title, which every dialect writes as a heading but Org has
/// a spelling of its own for.
fn title_level(name: &str) -> Option<u32> {
    match canonical_name(name) {
        "שער" => Some(1),
        "תת_שער" => Some(2),
        _ => None,
    }
}

const DROPPED: &[&str] = &[
    "הערות_בסוף",
    "הערות_בסוף_צד",
    "הערות_מדורגות",
    "תוכן",
    "סמן",
    "הגדרות_הערות",
    "הגדרות_מדורגות",
    "הגדרות_מדפים",
    "הגדרות_זרמים",
    "הגדרות_כותרות",
    "הגדרות_רשימות",
    "הגדרות_טבלאות",
    "הגדרות_הערות_צד",
    "הגדרות_סקירה",
    "מחיקה",
    "הערת_עורך",
];

fn is_dropped(name: &str) -> bool {
    let canon = canonical_name(name);
    if DROPPED.contains(&canon) {
        return true;
    }
    // Every `#הגדרות_…` command and its English `…_config` alias is a setting:
    // it prints nothing, and its named arguments are not prose. The table above
    // named twelve of them and the prelude defines sixty-odd: the rest fell
    // through to the generic branch and exported their arguments literally —
    // `#הגדרות_כותרת2(גודל: 14)` arrived in a Markdown file as ``גודל: 14``.
    if name.starts_with("הגדרות_") || name.ends_with("_config") {
        return true;
    }
    // Declarations and markers that print nothing in the compiled document.
    // Their names and options are not text: exporting `#ערוץ("צד", מיקום: "צד")`
    // wrote the quoted channel name and its option into the file. The English
    // spellings of every one of these arrive here as the Hebrew name through
    // `canonical_name`, so `#endnotes`, `#toc`, `#anchor`, `#comment_` and the
    // rest of the paired entries are covered by the same two tests — there is no
    // second, English-only list to drift from the prelude.
    matches!(
        canon,
        "ערוץ" | "אזור" | "הצג_אזור" | "עוגן" | "התחל_מספור" | "המשך_מספור"
    )
}

fn list_kind_of(name: &str) -> Option<&'static str> {
    Some(match canonical_name(name) {
        "רשימה" => "bullet",
        "ממוספרת" | "ממוספרת_עברית" => "number",
        _ => return None,
    })
}

// ---------------------------------------------------------------- dialects

#[derive(Clone, Copy, PartialEq, Eq)]
enum Dialect {
    Markdown,
    Plain,
    Org,
}

impl Dialect {
    fn name(self) -> &'static str {
        match self {
            Dialect::Markdown => "Markdown",
            Dialect::Plain => "plain text",
            Dialect::Org => "Org",
        }
    }

    /// Whether this format has a spelling for the mark class. A format without
    /// one keeps the words and the caller says so; plain text is *by contract*
    /// the words alone, so it loses nothing it claimed to carry.
    fn carries(self, kind: &str) -> bool {
        match (self, kind) {
            (Dialect::Plain, _) => true,
            (Dialect::Markdown, "underline" | "smallcaps") => false,
            (Dialect::Org, "smallcaps") => false,
            _ => true,
        }
    }

    fn atom(self, kind: &str) -> &'static str {
        match (self, kind) {
            (Dialect::Markdown, "rule" | "pagebreak") => "\n\n---\n\n",
            (Dialect::Markdown, "linebreak") => "\\\n",
            (Dialect::Markdown, "colbreak" | "gap" | "vspace" | "parabreak") => "\n\n",
            (Dialect::Markdown, "hspace") => " ",
            (Dialect::Org, "rule" | "pagebreak") => "\n\n-----\n\n",
            (Dialect::Org, "linebreak") => "\\\\\n",
            (Dialect::Org, "colbreak" | "gap" | "vspace" | "parabreak") => "\n\n",
            (Dialect::Org, "hspace") => " ",
            (Dialect::Plain, "rule" | "pagebreak" | "colbreak" | "vspace" | "parabreak") => "\n\n",
            (Dialect::Plain, "linebreak") => "\n",
            (Dialect::Plain, "gap") => "",
            (Dialect::Plain, "hspace") => " ",
            _ => "",
        }
    }

    fn heading(self, level: u32, text: &str) -> String {
        match self {
            Dialect::Markdown => {
                // Markdown reads at most six hashes as a heading. A deeper
                // level was written with its full count and stayed prose full
                // of hashes; six is the deepest heading the format has.
                let level = level.clamp(1, 6);
                format!("\n\n{} {}\n\n", "#".repeat(level as usize), text)
            }
            Dialect::Org => format!("\n\n{} {}\n\n", "*".repeat(level.max(1) as usize), text),
            Dialect::Plain => format!("\n\n{text}\n\n"),
        }
    }

    fn title(self, level: u32, text: &str) -> String {
        match self {
            Dialect::Org => {
                if level <= 1 {
                    format!("\n\n#+TITLE: {text}\n\n")
                } else {
                    format!("\n\n#+SUBTITLE: {text}\n\n")
                }
            }
            _ => self.heading(level, text),
        }
    }

    fn emphasis(self, kind: &str, text: &str) -> String {
        // The pairs that are not a symmetric wrap: Org's `_` underline collides
        // with its subscript `_{…}`, and Markdown has no underline at all — so
        // an unsupported class returns the words unchanged and the walker warns.
        let pair = match (self, kind) {
            (Dialect::Markdown, "bold") => ("**", "**"),
            (Dialect::Markdown, "italic") => ("*", "*"),
            (Dialect::Markdown, "strike") => ("~~", "~~"),
            (Dialect::Markdown, "code") => ("`", "`"),
            (Dialect::Markdown, "mark") => ("==", "=="),
            (Dialect::Markdown, "superscript") => ("<sup>", "</sup>"),
            (Dialect::Markdown, "subscript") => ("<sub>", "</sub>"),
            (Dialect::Org, "bold") => ("*", "*"),
            (Dialect::Org, "italic") => ("/", "/"),
            (Dialect::Org, "strike") => ("+", "+"),
            (Dialect::Org, "code") => ("~", "~"),
            (Dialect::Org, "mark" | "underline") => ("_", "_"),
            (Dialect::Org, "superscript") => ("^{", "}"),
            (Dialect::Org, "subscript") => ("_{", "}"),
            _ => return text.to_string(),
        };
        format!("{}{text}{}", pair.0, pair.1)
    }

    fn list_item(self, index: usize, kind: &str, text: &str) -> String {
        // A nested list arrives as the item's own text with a leading newline;
        // writing it out untouched made every nested item a sibling at the top
        // level. Continuation lines are indented to the marker's own width,
        // which is what both Markdown and Org read as nesting.
        let marker = match (self, kind) {
            (Dialect::Plain, "number") => format!("{index}. "),
            (Dialect::Plain, _) => "• ".to_string(),
            (_, "number") => format!("{index}. "),
            _ => "- ".to_string(),
        };
        let pad = " ".repeat(marker.chars().count());
        let body = text
            .split('\n')
            .map(|line| line.trim())
            .collect::<Vec<_>>()
            .join(&format!("\n{pad}"));
        format!("{marker}{body}\n")
    }

    fn note(self, text: &str, number: usize, at_line_start: bool) -> String {
        match self {
            Dialect::Markdown => format!("[^{number}]"),
            Dialect::Plain => format!(" ({text})"),
            Dialect::Org => {
                // Org's inline note is one line. A note whose body has a
                // paragraph break is a numbered reference and a definition
                // like any other; writing it as `[fn::…]` as well duplicated
                // its text, once inline and once in the definitions.
                if at_line_start && !text.contains('\n') {
                    format!("[fn::{text}]")
                } else {
                    format!("[fn:{number}]")
                }
            }
        }
    }

    fn notes(self, collected: &[String]) -> String {
        // A note body can be several lines: a list, a table or a paragraph
        // inside a note. Continuation lines are indented so they stay inside
        // the definition instead of escaping to the top of the document.
        let indent = match self {
            Dialect::Markdown => "    ",
            Dialect::Org => "  ",
            Dialect::Plain => "",
        };
        let rows: Vec<String> = collected
            .iter()
            .enumerate()
            .map(|(k, n)| {
                let body = n.replace('\n', &format!("\n{indent}"));
                match self {
                    Dialect::Markdown => format!("[^{}]: {body}", k + 1),
                    _ => format!("[fn:{}] {body}", k + 1),
                }
            })
            .collect();
        match self {
            Dialect::Markdown | Dialect::Org => format!("\n\n{}\n", rows.join("\n")),
            Dialect::Plain => String::new(),
        }
    }

    fn table(self, rows: &[Vec<String>], cols: usize, header: bool) -> String {
        let line = |r: &[String]| {
            let mut cells: Vec<String> = r.to_vec();
            while cells.len() < cols {
                cells.push(String::new());
            }
            cells.truncate(cols);
            format!("| {} |", cells.join(" | "))
        };
        match self {
            Dialect::Markdown => {
                let Some(head) = rows.first() else {
                    return String::new();
                };
                let mut out = vec![line(head), format!("|{}", " --- |".repeat(cols))];
                for r in &rows[1..] {
                    out.push(line(r));
                }
                out.join("\n")
            }
            Dialect::Org => {
                let mut out: Vec<String> = rows.iter().map(|r| line(r)).collect();
                if header && out.len() > 1 {
                    out.insert(1, format!("|{}---|", "---+".repeat(cols.saturating_sub(1))));
                }
                out.join("\n")
            }
            Dialect::Plain => rows
                .iter()
                .map(|r| r.join("\t"))
                .collect::<Vec<_>>()
                .join("\n"),
        }
    }

    fn quote(self, text: &str) -> String {
        match self {
            Dialect::Markdown => {
                let body: Vec<String> = text.split('\n').map(|l| format!("> {l}")).collect();
                format!("\n\n{}\n\n", body.join("\n"))
            }
            Dialect::Org => format!("\n\n#+begin_quote\n{text}\n#+end_quote\n\n"),
            Dialect::Plain => format!("\n\n{text}\n\n"),
        }
    }

    fn pair(self, kind: &str, first: &str, second: &str) -> String {
        match (self, kind) {
            (Dialect::Markdown, "definition") => format!("\n\n**{first}** — {second}\n\n"),
            (Dialect::Markdown, _) => {
                let body: Vec<String> = second.split('\n').map(|l| format!("> {l}")).collect();
                format!("\n\n{}\n>\n> — {first}\n\n", body.join("\n"))
            }
            (Dialect::Org, "definition") => format!("- {first} :: {second}\n"),
            (Dialect::Org, _) => format!("\n\n#+begin_quote\n{second}\n#+end_quote\n\n{first}\n"),
            (Dialect::Plain, "definition") => format!("\n{first} — {second}\n"),
            (Dialect::Plain, _) => format!("\n{second}\n    — {first}\n"),
        }
    }

    fn formula(self, math: &str, display: bool) -> String {
        match self {
            Dialect::Markdown => {
                if display {
                    format!("\n\n$${math}$$\n\n")
                } else {
                    format!("${math}$")
                }
            }
            Dialect::Org => {
                if display {
                    format!("\\[{math}\\]")
                } else {
                    format!("${math}$")
                }
            }
            Dialect::Plain => math.to_string(),
        }
    }

    fn image(self, name: &str) -> String {
        match self {
            Dialect::Markdown => format!("![]({name})"),
            Dialect::Org => format!("[[file:{name}]]"),
            Dialect::Plain => name.to_string(),
        }
    }

    /// A cross-reference, keeping the target's name beside the sign: the number
    /// it prints is resolved at layout and cannot be recovered here, but the
    /// writer's own label can, and dropping it lost which note was meant.
    fn xref(self, name: &str) -> String {
        let name = name.trim();
        if name.is_empty() {
            "(§)".to_string()
        } else {
            format!("(§ {name})")
        }
    }
}

// ---------------------------------------------------------------- deferred

// ------------------------------------------------ what the Org reader drops

/// The reason the Org reader records for a footnote that cites itself or
/// another footnote in a cycle, and the ten others like it below.
///
/// Each is one string the client maps to a translated label — `fileui.ts`'s
/// `DROPPED_KEYS` — and a reason that arrives with no label is shown to the
/// writer in English, which is not a sentence this product writes. So the list
/// is **stated here, once**, used at every `drop_` call, and crossed to the app
/// as a value in `facts.gen.json`; `i18nkeys.test.mjs` holds the labels to it.
pub const DROPPED_FOOTNOTE_CYCLE: &str = "footnote references that cite each other";
pub const DROPPED_FOOTNOTE_UNRESOLVED: &str = "footnote references with no definition";
pub const DROPPED_LINKS: &str = "links";
pub const DROPPED_PROPERTY_DRAWERS: &str = "property drawers";
pub const DROPPED_KEYWORD_LINES: &str = "#+keyword lines";
pub const DROPPED_TODO_KEYWORDS: &str = "TODO keywords";
pub const DROPPED_HEADING_PRIORITIES: &str = "heading priorities";
pub const DROPPED_HEADING_TAGS: &str = "heading tags";
pub const DROPPED_TABLE_HEADER_RULES: &str = "table header rules";
pub const DROPPED_NESTED_LIST_LEVELS: &str = "nested list levels";
pub const DROPPED_DEFINITION_LISTS: &str = "definition lists";

/// Every fixed reason the Org reader records. The `#+begin_… blocks` reason is
/// composed per block and is not in this list.
pub const DROPPED_REASONS: &[&str] = &[
    DROPPED_FOOTNOTE_CYCLE,
    DROPPED_FOOTNOTE_UNRESOLVED,
    DROPPED_LINKS,
    DROPPED_PROPERTY_DRAWERS,
    DROPPED_KEYWORD_LINES,
    DROPPED_TODO_KEYWORDS,
    DROPPED_HEADING_PRIORITIES,
    DROPPED_HEADING_TAGS,
    DROPPED_TABLE_HEADER_RULES,
    DROPPED_NESTED_LIST_LEVELS,
    DROPPED_DEFINITION_LISTS,
];

fn unquote_arg(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        return s[1..s.len() - 1].to_string();
    }
    if s.len() >= 2 && s.starts_with('[') && s.ends_with(']') {
        return s[1..s.len() - 1].trim().to_string();
    }
    s.to_string()
}

fn arg_name_of(arg: &str) -> Option<&str> {
    let colon = arg.find(':')?;
    let key = arg[..colon].trim();
    if key.chars().all(|c| c.is_alphanumeric() || c == '_') && !key.is_empty() {
        Some(key)
    } else {
        None
    }
}

/// A deferred note whose body refers back to itself, refused by name.
///
/// This is an export warning rather than a dropped feature: the note is left
/// out of the exported file because following it would never end, and the
/// writer is told which note it was (#484).
pub const DEFERRED_CYCLE: &str = "deferred note cycle";

/// A deferred note resolved into the inline one it stands for, so an export is
/// the whole document rather than a marker with loose prose after it.
/// The deferred definitions that are not written inside another one, in source
/// order. One pass: the nodes are in source order and the outermost end decides
/// what is nested.
fn outermost_defs<'a>(ns: &'a [Node], rules: &Rules) -> Vec<&'a Node> {
    let mut sorted: Vec<&Node> = ns
        .iter()
        .filter(|n| rules.defs.contains(&n.name) && !n.bodies.is_empty())
        .collect();
    sorted.sort_by(|a, b| a.from.cmp(&b.from).then(b.to.cmp(&a.to)));
    let mut out: Vec<&Node> = Vec::new();
    let mut end = 0usize;
    for d in sorted {
        if !out.is_empty() && d.from < end {
            continue;
        }
        end = d.to;
        out.push(d);
    }
    out
}

fn resolve_deferred(text: &str) -> (String, Vec<Warning>) {
    let facts = scan_bytes(text, false);
    let ns = nodes(text, &facts);
    let rules = Rules::app();
    let mut bodies: HashMap<String, &str> = HashMap::new();
    for n in &ns {
        if !rules.defs.contains(&n.name) {
            continue;
        }
        let Some((a2, b2)) = n.args else { continue };
        let raw = text[a2..b2].trim();
        let bare = raw.split(',').next().unwrap_or("").trim();
        let name = unquote_arg(bare);
        if let Some(&(bf, bt)) = n.bodies.first() {
            bodies.entry(name).or_insert(&text[bf..bt]);
        }
    }
    // A deferred marker written inside a deferred body is expanded by
    // `expand` when its body is substituted; it is not a top-level ref, and
    // its offsets lie inside the definition line that is edited away below.
    //
    // The definitions are sorted once and a running maximum of their ends says
    // whether a marker lies in one — asking every marker against every body
    // was quadratic in the note count, and a sefer of a few thousand deferred
    // notes paid seconds for its own export.
    let mut def_ranges: Vec<(usize, usize)> = ns
        .iter()
        .filter(|n| rules.defs.contains(&n.name) && !n.bodies.is_empty())
        .map(|n| (n.from, n.to))
        .collect();
    def_ranges.sort_by_key(|&(from, _)| from);
    let mut reach: Vec<usize> = Vec::with_capacity(def_ranges.len());
    let mut farthest = 0usize;
    for &(_, to) in &def_ranges {
        farthest = farthest.max(to);
        reach.push(farthest);
    }
    let buried = |n: &Node| -> bool {
        let i = def_ranges.partition_point(|&(from, _)| from <= n.from);
        i > 0 && reach[i - 1] >= n.to
    };
    let refs: Vec<&Node> = ns
        .iter()
        .filter(|n| rules.refs.contains_key(&n.name))
        .filter(|n| !buried(n))
        .collect();
    if refs.is_empty() && bodies.is_empty() {
        return (text.to_string(), Vec::new());
    }
    let splitter = ArgSplitter::new(text, &facts);
    let mut warnings: Vec<Warning> = Vec::new();
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for r in refs {
        let (_, name, rest) = ref_parts(text, &splitter, r);
        let Some(body) = bodies.get(&name).copied() else {
            continue;
        };
        let mut stack = vec![name.clone()];
        let expanded = expand(body, &bodies, &rules, &mut stack, &mut warnings);
        let kind = ref_kind(text, r, &rules);
        let call = if rest.is_empty() {
            format!("#{kind}[{expanded}]")
        } else {
            format!("#{kind}({rest})[{expanded}]")
        };
        edits.push((r.from, r.to, call));
    }
    // The definitions go with their own line. Outermost only, in one pass over
    // the definitions in source order: a body nested in another is written away
    // with its parent.
    let top: Vec<&Node> = outermost_defs(&ns, &rules);
    let newlines: Vec<usize> = text
        .bytes()
        .enumerate()
        .filter(|(_, b)| *b == b'\n')
        .map(|(i, _)| i)
        .collect();
    for d in &top {
        let from = line_start_if_alone(text, &newlines, d.from, d.to);
        let to = line_end_if_alone(text, &newlines, d.from, d.to);
        edits.push((from, to, String::new()));
    }
    // Written into pieces and joined once. `replace_range` per edit moved the
    // whole tail of the text, so a sefer with a body for every note copied
    // itself a few thousand times.
    edits.sort_by_key(|b| std::cmp::Reverse(b.0));
    let mut parts: Vec<String> = Vec::new();
    let mut cursor = text.len();
    for (from, to, insert) in edits {
        if to > cursor {
            continue;
        }
        parts.push(text[to..cursor].to_string());
        parts.push(insert);
        cursor = from;
    }
    parts.push(text[..cursor].to_string());
    parts.reverse();
    let mut out = parts.concat();
    if !top.is_empty() {
        let trimmed = out.trim_end().len();
        out.truncate(trimmed);
        out.push('\n');
    }
    (out, warnings)
}

fn ref_parts(text: &str, splitter: &ArgSplitter, n: &Node) -> (Vec<String>, String, String) {
    let Some((a, b)) = n.args else {
        // `#הערה_בשם[א]` — brackets carry the name.
        let name = n
            .bodies
            .first()
            .map_or_else(String::new, |&(f, t)| unquote_arg(&text[f..t]));
        return (Vec::new(), name, String::new());
    };
    let mut name = String::new();
    let mut rest: Vec<String> = Vec::new();
    for (ga, gb) in splitter.split(text, a, b) {
        let arg = &text[ga..gb];
        match arg_name_of(arg) {
            Some("שם") | Some("name") => {
                if let Some(colon) = arg.find(':') {
                    name = unquote_arg(arg[colon + 1..].trim());
                }
            }
            // `סוג:` / `kind:` names the command the marker stands for, so it
            // is carried by `ref_kind` and is not repeated as an argument.
            Some("סוג") | Some("kind") => {}
            Some(_) => rest.push(arg.trim().to_string()),
            None if name.is_empty() => name = unquote_arg(arg),
            None => rest.push(arg.trim().to_string()),
        }
    }
    (Vec::new(), name, rest.join(", "))
}

/// The command a deferred marker stands for: its own `סוג:` / `kind:` argument
/// when it names one, and otherwise the plain note of its spelling.
fn ref_kind(text: &str, n: &Node, rules: &Rules) -> String {
    n.args
        .and_then(|(a, b)| {
            text[a..b].split(',').find_map(|part| {
                let part = part.trim();
                let name = arg_name_of(part)?;
                if name == "סוג" || name == "kind" {
                    Some(unquote_arg(part[name.len() + 1..].trim()))
                } else {
                    None
                }
            })
        })
        .or_else(|| rules.refs.get(&n.name).cloned())
        .unwrap_or_else(|| "הערה".to_string())
}

/// Substitute every deferred marker in `body` with the note it stands for.
///
/// **No depth cap** (#484): a deferred note inside a deferred note nests as
/// deep as the writer nests it. What is refused is a **cycle** — a body that
/// leads back to itself — named once in the export's warnings rather than
/// silently cut at depth 8.
fn expand<'a>(
    body: &'a str,
    bodies: &HashMap<String, &'a str>,
    rules: &Rules,
    stack: &mut [String],
    warnings: &mut Vec<Warning>,
) -> String {
    // An explicit frame stack rather than recursion: a deferred note may name
    // another without limit, and a few thousand links in a row overflowed the
    // worker stack before the export could start. A frame is one body being
    // scanned; its \`tail\` closes the marker wrapper the parent opened.
    struct Frame<'a> {
        body: &'a str,
        splitter: ArgSplitter,
        refs: Vec<Node>,
        next: usize,
        cursor: usize,
        out: String,
        tail: &'static str,
        name: Option<String>,
    }

    impl<'a> Frame<'a> {
        fn new(body: &'a str, tail: &'static str, name: Option<String>, rules: &Rules) -> Self {
            let facts = scan_bytes(body, false);
            let refs = nodes(body, &facts)
                .into_iter()
                .filter(|n| rules.refs.contains_key(&n.name))
                .collect();
            let splitter = ArgSplitter::new(body, &facts);
            Self {
                body,
                splitter,
                refs,
                next: 0,
                cursor: 0,
                out: String::new(),
                tail,
                name,
            }
        }
    }

    let mut frames: Vec<Frame<'a>> = vec![Frame::new(body, "", None, rules)];
    let mut active = stack.to_vec();

    while let Some(top) = frames.last_mut() {
        let Some(r) = top.refs.get(top.next).cloned() else {
            let mut finished = frames.pop().expect("a frame was just seen");
            finished.out.push_str(&finished.body[finished.cursor..]);
            finished.out.push_str(finished.tail);
            if finished.name.is_some() {
                active.pop();
            }
            if let Some(parent) = frames.last_mut() {
                parent.out.push_str(&finished.out);
            } else {
                return finished.out;
            }
            continue;
        };
        top.next += 1;
        if r.from < top.cursor {
            continue;
        }
        let (_, name, rest) = ref_parts(top.body, &top.splitter, &r);
        let Some(b) = bodies.get(&name).copied() else {
            continue;
        };
        let kind = ref_kind(top.body, &r, rules);
        if active.iter().any(|n| n == &name) {
            if !warnings
                .iter()
                .any(|w| w.feature == DEFERRED_CYCLE && w.detail == name)
            {
                warnings.push(Warning {
                    feature: DEFERRED_CYCLE.to_string(),
                    detail: name.clone(),
                });
            }
            let top = frames.last_mut().expect("the top frame");
            top.out.push_str(&top.body[top.cursor..r.from]);
            top.cursor = r.to;
            continue;
        }
        let top = frames.last_mut().expect("the top frame");
        top.out.push_str(&top.body[top.cursor..r.from]);
        if rest.is_empty() {
            top.out.push_str(&format!("#{kind}["));
        } else {
            top.out.push_str(&format!("#{kind}({rest})["));
        }
        top.cursor = r.to;
        active.push(name.clone());
        frames.push(Frame::new(b, "]", Some(name), rules));
    }
    String::new()
}
/// Whether the text written so far ends in a blank line start: every byte
/// since its last newline is a space or a tab. Reads back from the end and
/// stops at the first other byte, so a character after ordinary prose costs
/// one byte and not the length of the line. The bytes it reads are counted,
/// so the export's scaling test can tell a long line's linear cost from the
/// quadratic one of rescanning the whole line per character.
fn line_is_blank(out: &str) -> bool {
    let mut read = 0usize;
    let mut blank = true;
    for b in out.bytes().rev() {
        read += 1;
        if b == b'\n' {
            break;
        }
        if b != b' ' && b != b'\t' {
            blank = false;
            break;
        }
    }
    crate::work::add_line_bytes(read);
    blank
}

/// The text of the line written so far, read back to its last newline, and
/// the bytes that read cost.
fn line_head_of(out: &str) -> &str {
    let head = out.rsplit('\n').next().unwrap_or("");
    crate::work::add_line_bytes(head.len());
    head
}

fn line_start_of(newlines: &[usize], from: usize) -> usize {
    let i = newlines.partition_point(|&n| n < from);
    if i == 0 {
        0
    } else {
        newlines[i - 1] + 1
    }
}

fn line_end_of(text: &str, newlines: &[usize], to: usize) -> usize {
    let i = newlines.partition_point(|&n| n < to);
    newlines.get(i).map_or(text.len(), |&n| n + 1)
}

fn line_start_if_alone(text: &str, newlines: &[usize], from: usize, to: usize) -> usize {
    let start = line_start_of(newlines, from);
    if text[start..from].trim().is_empty()
        && text[to..]
            .split('\n')
            .next()
            .unwrap_or("")
            .trim()
            .is_empty()
    {
        start
    } else {
        from
    }
}

fn line_end_if_alone(text: &str, newlines: &[usize], from: usize, to: usize) -> usize {
    let start = line_start_of(newlines, from);
    if text[start..from].trim().is_empty() {
        line_end_of(text, newlines, to)
    } else {
        to
    }
}

// ---------------------------------------------------------------- render

/// A construct the export dialect cannot carry, and what became of its text.
///
/// The same shape `/docx`, `/odt` and `/epub` answer with, so one surface in
/// the app can report the gaps of every export (#482). Nothing in the app reads
/// this yet; the format answer carries it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Warning {
    pub feature: String,
    pub detail: String,
}

/// How deep a command may nest before the walker switches to its iterative
/// text collector. Deep enough for any real sefer, shallow enough that the
/// process stack cannot be exhausted.
const MAX_WALK_DEPTH: usize = 256;

struct Walk<'a> {
    text: &'a str,
    ns: &'a [Node],
    splitter: ArgSplitter,
    by_start: HashMap<usize, usize>,
    dialect: Dialect,
    notes_in_doc: HashSet<String>,
    collected: Vec<String>,
    warnings: Vec<Warning>,
    depth: usize,
    /// The emphasis classes open around the current call. A mark of the same
    /// class nested inside itself is flattened instead of closing the outer
    /// delimiter early (`**a **b****` was not bold, it was asterisks).
    active_marks: Vec<&'static str>,
}

impl<'a> Walk<'a> {
    fn collect(&mut self, prose: String) -> usize {
        self.collected.push(prose);
        self.collected.len()
    }

    fn warn(&mut self, feature: &str, detail: String) {
        if self
            .warnings
            .iter()
            .any(|w| w.feature == feature && w.detail == detail)
        {
            return;
        }
        self.warnings.push(Warning {
            feature: feature.to_string(),
            detail,
        });
    }

    /// The content blocks written straight in an argument list — `[א]` in
    /// `#טבלה(עמודות: 2, [א], [ב])` or `#מקביל([צד][צד])`. They are not calls, so
    /// the call tree has no node for them and the walk has to reach their bytes.
    fn content_args(&self, node: &Node) -> Vec<(usize, usize)> {
        let Some((a, b)) = node.args else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for (ga, gb) in self.splitter.split(self.text, a, b) {
            let slice = &self.text[ga..gb];
            let trimmed = slice.trim();
            if trimmed.len() >= 2 && trimmed.starts_with('[') && trimmed.ends_with(']') {
                let lead = slice.len() - slice.trim_start().len();
                out.push((ga + lead + 1, ga + lead + trimmed.len() - 1));
            }
        }
        out
    }

    fn table_of(&mut self, node: &Node) -> String {
        let cols = node.cols.max(1);
        // Prose escapes its own bars; something a construct wrote raw — a
        // formula's body, a reference's name — still cannot hold an unescaped
        // bar inside a cell, so any bar that arrived without one gets it here.
        let cell_text = |raw: &str| -> String {
            let mut out = String::with_capacity(raw.len());
            let mut slashes = 0usize;
            for ch in raw.chars() {
                if ch == '|' && slashes.is_multiple_of(2) {
                    out.push('\\');
                }
                if ch == '\\' {
                    slashes += 1;
                } else {
                    slashes = 0;
                }
                out.push(ch);
            }
            out
        };
        // The text, whether the cell is a header, and how many columns it
        // occupies. A merged cell is written into its own column and leaves the
        // columns it spans empty: chunking the flat list by `cols` ignored the
        // span, so every cell after a merge slid into the wrong row.
        let mut cells: Vec<(String, bool, usize)> = Vec::new();
        for &ci in &node.children {
            let c = &self.ns[ci];
            if let Role::Cell {
                header,
                merge,
                span,
            } = c.role
            {
                if let Some(&(bf, bt)) = c.bodies.first() {
                    let mut text = self.walk(bf, bt, None, false).trim().replace('\n', " ");
                    if self.dialect != Dialect::Plain {
                        text = cell_text(&text);
                    }
                    let mut cleaned = String::new();
                    let mut blank = false;
                    for ch in text.chars() {
                        if ch == '\n' {
                            if !blank {
                                cleaned.push(' ');
                                blank = true;
                            }
                        } else {
                            cleaned.push(ch);
                            blank = false;
                        }
                    }
                    if span > 1 || merge {
                        self.warn(
                            "merged cell",
                            format!(
                                "{} has no merged cells — the cell's text is kept in its own column",
                                self.dialect.name()
                            ),
                        );
                    }
                    cells.push((cleaned, header, span.max(1) as usize));
                }
            }
        }
        if cells.is_empty() {
            // Cells written as bare content blocks inside the argument list —
            // `#טבלה(עמודות: 2, [א], [ב])`, which the engine lays out and which
            // neither branch here used to find: the whole table exported as
            // nothing.
            let mut ranges: Vec<(usize, usize)> = node.bodies.clone();
            ranges.extend(self.content_args(node));
            for (bf, bt) in ranges {
                // A cell is one line in a table. A line break inside a bare
                // content cell broke the exported row in two.
                let mut text = self.walk(bf, bt, None, false).trim().replace('\n', " ");
                if self.dialect != Dialect::Plain {
                    text = cell_text(&text);
                }
                if !text.is_empty() {
                    cells.push((text, false, 1));
                }
            }
        }
        if cells.is_empty() {
            return String::new();
        }
        let header = cells.iter().any(|(_, h, _)| *h);
        let mut rows: Vec<Vec<String>> = Vec::new();
        let mut row: Vec<String> = Vec::new();
        for (text, _, span) in &cells {
            if row.len() >= cols {
                rows.push(std::mem::take(&mut row));
            }
            row.push(text.clone());
            let room = cols.saturating_sub(row.len());
            for _ in 0..span.saturating_sub(1).min(room) {
                row.push(String::new());
            }
            if row.len() >= cols {
                rows.push(std::mem::take(&mut row));
            }
        }
        if !row.is_empty() {
            rows.push(row);
        }
        self.dialect.table(&rows, cols, header)
    }
    /// One literal character of prose, escaped where the target dialect's
    /// reader would otherwise take it for syntax.
    fn prose(&self, out: &str, at: usize, ch: char) -> String {
        if self.dialect == Dialect::Plain {
            return ch.to_string();
        }
        // `|` is table syntax in both dialects. Markdown reads a row only
        // beside a delimiter row and Org splits a row on every unescaped
        // bar, so a cell or a sentence holding a literal bar has to carry it
        // escaped everywhere rather than only at the start of a line.
        // Read the line's start without rescanning the whole line on every
        // character: a single long line (a pasted chapter, a sefer written
        // without paragraph breaks) made the export quadratic in its own
        // length. The first non-blank byte from the end answers `line_start`.
        let line_start = line_is_blank(out);
        // A numbered list is recognised by the `.` or `)` after the digits;
        // escaping the digits instead would put a backslash before an ordinary
        // number in both Markdown and Org. Only those two characters need the
        // whole line head.
        let numbered = (ch == '.' || ch == ')') && {
            let head = line_head_of(out).trim_start_matches([' ', '\t']);
            !head.is_empty()
                && head.chars().all(|c| c.is_ascii_digit())
                && self.text[at + ch.len_utf8()..]
                    .chars()
                    .next()
                    .is_none_or(char::is_whitespace)
        };
        let (inline, begins) = match self.dialect {
            Dialect::Markdown => (
                matches!(
                    ch,
                    '\\' | '*' | '_' | '`' | '[' | ']' | '<' | '>' | '~' | '$' | '=' | '|'
                ),
                line_start && matches!(ch, '#' | '-' | '+' | '>') || numbered,
            ),
            Dialect::Org => (
                matches!(
                    ch,
                    '\\' | '*' | '/' | '+' | '=' | '~' | '_' | '$' | '[' | ']' | '|'
                ),
                line_start && matches!(ch, '#' | '-' | ':') || numbered,
            ),
            Dialect::Plain => (false, false),
        };
        if inline || begins {
            format!("\\{ch}")
        } else {
            ch.to_string()
        }
    }

    /// Render a range. Recursion is bounded so hostile or odd nesting cannot
    /// overflow the process stack; past the bound the inner text is collected
    /// iteratively and the wrappers are flattened.
    fn walk(&mut self, from: usize, to: usize, list_kind: Option<&str>, between: bool) -> String {
        if self.depth >= MAX_WALK_DEPTH {
            self.warn(
                "nesting",
                format!(
                    "commands nested more than {MAX_WALK_DEPTH} levels deep were flattened to their text"
                ),
            );
            return self.flat(from, to);
        }
        self.depth += 1;
        let out = self.walk_impl(from, to, list_kind, between);
        self.depth -= 1;
        out
    }

    /// The text of a deeply nested range, without recursing: bodies are pushed
    /// on an explicit stack in reading order and the commands themselves drop.
    fn flat(&self, from: usize, to: usize) -> String {
        let mut out = String::new();
        let mut stack: Vec<(usize, usize)> = vec![(from, to)];
        while let Some((mut i, end)) = stack.pop() {
            while i < end {
                let rest = &self.text[i..end];
                if rest.starts_with("//") && !self.text[..i].ends_with(':') {
                    let nl = self.text[i..].find('\n').map_or(end, |k| i + k);
                    i = nl.min(end);
                    continue;
                }
                if rest.starts_with("/*") {
                    let close = self.text[i..].find("*/").map_or(end, |k| i + k + 2);
                    i = close.min(end);
                    continue;
                }
                let ni = self
                    .by_start
                    .get(&i)
                    .copied()
                    .filter(|&ni| self.ns[ni].to <= end);
                if let Some(ni) = ni {
                    let node = &self.ns[ni];
                    if node.bodies.is_empty() {
                        i = node.to;
                        continue;
                    }
                    stack.push((node.to, end));
                    for &(a, b) in node.bodies.iter().rev() {
                        stack.push((a, b));
                    }
                    break;
                }
                let ch = self.text[i..].chars().next().unwrap();
                let len = ch.len_utf8();
                if ch == '\\' && i + 1 < end {
                    let next = self.text[i + 1..].chars().next().unwrap();
                    if crate::escape::MARKUP.contains(&next) || next == '(' {
                        out.push_str(&self.prose(&out, i + 1, next));
                        i += 1 + next.len_utf8();
                        continue;
                    }
                }
                out.push_str(&self.prose(&out, i, ch));
                i += len;
            }
        }
        out
    }

    fn walk_impl(
        &mut self,
        from: usize,
        to: usize,
        list_kind: Option<&str>,
        between: bool,
    ) -> String {
        let mut out = String::new();
        let mut i = from;
        let mut item_index = 0usize;
        while i < to {
            let rest = &self.text[i..to];
            if rest.starts_with("//") && !self.text[..i].ends_with(':') {
                let nl = self.text[i..].find('\n').map_or(to, |k| i + k);
                i = if nl > to { to } else { nl };
                continue;
            }
            if rest.starts_with("/*") {
                let end = self.text[i..].find("*/").map_or(to, |k| i + k + 2);
                i = if end > to { to } else { end };
                continue;
            }
            let ni = self
                .by_start
                .get(&i)
                .copied()
                .filter(|&ni| self.ns[ni].to <= to);
            let Some(ni) = ni else {
                let ch = self.text[i..].chars().next().unwrap();
                let len = ch.len_utf8();
                if list_kind.is_none() && !between {
                    if ch == '\\' {
                        // A backslash at the end of a line is Typst's own line break.
                        let mut nl = i + 1;
                        let bytes = self.text.as_bytes();
                        while nl < to && (bytes[nl] == b' ' || bytes[nl] == b'\t') {
                            nl += 1;
                        }
                        if nl < to && bytes[nl] == b'\n' {
                            out.push_str(self.dialect.atom("linebreak"));
                            i = nl + 1;
                            continue;
                        }
                        // An escape of markup is the character alone; a parenthesis
                        // escape is the Org reader's own (#378).
                        if i + 1 < to {
                            let next = self.text[i + 1..].chars().next().unwrap();
                            if crate::escape::MARKUP.contains(&next) || next == '(' {
                                let text = self.prose(&out, i + 1, next);
                                out.push_str(&text);
                                i += 1 + next.len_utf8();
                                continue;
                            }
                        }
                    }
                    let text = self.prose(&out, i, ch);
                    out.push_str(&text);
                }
                i += len;
                continue;
            };
            let node = self.ns[ni].clone();
            let mut end = node.to;
            let has_body = !node.bodies.is_empty();
            let canon = canonical_name(&node.name);
            if is_dropped(&node.name) {
                // drop the whole call
            } else if atom_of(&node.name).is_some() && !has_body {
                let kind = atom_of(&node.name).unwrap();
                out.push_str(self.dialect.atom(kind));
                if kind == "linebreak" && end < to && self.text.as_bytes().get(end) == Some(&b'\n')
                {
                    end += 1;
                }
            } else if canon == "הפניה" {
                let args = node.args.map_or("", |(a, b)| &self.text[a..b]);
                let name = first_string_arg(args).unwrap_or_default();
                out.push_str(&self.dialect.xref(&name));
            } else if matches!(canon, "מונה" | "הפניה_להערה") {
                // The number is resolved at layout and cannot be recovered
                // here. What reached the file before was the call's own
                // arguments, quotes and all, printed as prose.
                let args = node.args.map_or("", |(a, b)| &self.text[a..b]);
                let name = first_string_arg(args).unwrap_or_default();
                let feature = if canon == "מונה" {
                    "counter"
                } else {
                    "note reference"
                };
                self.warn(
                    feature,
                    format!(
                        "{} has no {} equivalent — the name \"{name}\" is kept without its number",
                        feature,
                        self.dialect.name()
                    ),
                );
                out.push_str(&name);
            } else if matches!(canon, "לטך" | "קונטקסט") {
                // The block is already another engine's source. Printing its
                // quoted string argument put the quotes and the escapes of the
                // call into the exported file; its words are the source alone.
                let args = node.args.map_or("", |(a, b)| &self.text[a..b]);
                out.push_str(&first_string_arg(args).unwrap_or_default());
            } else if canon == "ציון_מקור" || canon == "ציון" {
                // A source citation and an inline reference print their words,
                // not the quotes and named arguments of the call. The source's
                // canonical name and place are what the page shows.
                let text = if node.bodies.is_empty() {
                    self.mark_text(&node, canon)
                } else {
                    self.inner(&node, false)
                };
                out.push_str(&text);
            } else if matches!(
                canon,
                "מפתח_ענינים" | "מפתח_מקורות" | "מראה_מקומות" | "רשימת_סימונים"
            ) {
                // A collected index is built from the document's own marks at
                // layout. The text writers have no index to build; writing the
                // call's options as prose showed `כותרת: "..."` to the reader.
                self.warn(
                    "index",
                    format!(
                        "#{} has no {} equivalent — the collected index is left out",
                        canon,
                        self.dialect.name()
                    ),
                );
            } else if matches!(canon, "נוסחה" | "נוסחה_בשורה") {
                let args = node.args.map_or("", |(a, b)| &self.text[a..b]);
                let math = first_string_arg(args).unwrap_or_default();
                out.push_str(&self.dialect.formula(&math, canon == "נוסחה"));
            } else if canon == "תמונה" {
                let args = node.args.map_or("", |(a, b)| &self.text[a..b]);
                let name = first_string_arg(args).unwrap_or_default();
                out.push_str(&self.dialect.image(&name));
                // The caption is the only text a picture prints. The text
                // writers used to drop every `כיתוב:` argument silently while
                // writing the picture, so a sefer exported to Markdown lost
                // all its captions with no warning.
                if let Some((a, b)) = node.args {
                    let mut caption = None;
                    for (ga, gb) in self.splitter.split(self.text, a, b) {
                        let slice = &self.text[ga..gb];
                        let lead = slice.len() - slice.trim_start().len();
                        let trimmed = slice.trim();
                        let key = ["כיתוב", "caption"]
                            .into_iter()
                            .find_map(|k| trimmed.strip_prefix(k).map(|rest| (k, rest)));
                        let Some((k, rest)) = key else { continue };
                        if !rest.trim_start().starts_with(':') {
                            continue;
                        }
                        let colon = ga + lead + k.len() + rest.find(':').unwrap_or(0);
                        let mut vs = colon + 1;
                        while vs < gb && self.text.as_bytes()[vs].is_ascii_whitespace() {
                            vs += 1;
                        }
                        let mut ve = gb;
                        while ve > vs && self.text.as_bytes()[ve - 1].is_ascii_whitespace() {
                            ve -= 1;
                        }
                        if vs < ve && self.text.as_bytes()[vs] == b'[' {
                            if let Some(close) = self.splitter.close_of(vs) {
                                caption = Some(self.walk(vs + 1, close, None, false));
                                break;
                            }
                        }
                        if vs < ve
                            && self.text.as_bytes()[vs] == b'"'
                            && self.text.as_bytes()[ve - 1] == b'"'
                            && ve - vs >= 2
                        {
                            caption = Some(self.text[vs + 1..ve - 1].to_string());
                            break;
                        }
                    }
                    if let Some(text) = caption {
                        let text = text.trim();
                        if !text.is_empty() {
                            out.push_str("\n\n");
                            out.push_str(text);
                        }
                    }
                }
            } else if matches!(node.role, Role::Heading { .. }) || title_level(&node.name).is_some()
            {
                let (level, text) = if let Role::Heading { level, .. } = node.role {
                    (level, self.inner(&node, false).trim().to_string())
                } else {
                    (
                        title_level(&node.name).unwrap(),
                        self.inner(&node, false).trim().to_string(),
                    )
                };
                // A heading is one line in every dialect. A source heading
                // broken over several lines (`#כותרת1[שני\nשורות]`) written
                // with its newline left the second line as a paragraph, and
                // the exported heading was cut in half on the way back in.
                let text = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                if title_level(&node.name).is_some() && self.dialect == Dialect::Org {
                    out.push_str(&self.dialect.title(level, &text));
                } else {
                    out.push_str(&self.dialect.heading(level, &text));
                }
            } else if node.role == Role::Table {
                // An empty table (a table command named in prose) has nothing to
                // print; its own newlines would break the sentence around it.
                let t = self.table_of(&node);
                if !t.is_empty() {
                    out.push_str("\n\n");
                    out.push_str(&t);
                    out.push_str("\n\n");
                }
            } else if let Some(kind) = list_kind_of(&node.name) {
                let groups: Vec<(usize, usize)> = if has_body {
                    node.bodies.clone()
                } else {
                    // A list without `פריט[…]` children is a list of bare
                    // content arguments — `#רשימה([א], [ב])`. Passing the
                    // whole argument list as one group made one item out of
                    // every argument, brackets and commas included.
                    node.args
                        .map(|(a, b)| {
                            self.splitter
                                .split(self.text, a, b)
                                .into_iter()
                                .filter(|(ga, gb)| {
                                    let s = self.text[*ga..*gb].trim();
                                    !s.is_empty() && arg_name_of(s).is_none()
                                })
                                .collect()
                        })
                        .unwrap_or_default()
                };
                let mut items: Vec<String> = Vec::new();
                for (ga, gb) in groups {
                    let kids: Vec<Node> = node
                        .children
                        .iter()
                        .map(|&ci| self.ns[ci].clone())
                        .filter(|c| c.role == Role::Item && c.from >= ga && c.to <= gb)
                        .collect();
                    if !kids.is_empty() {
                        // The Typst renderer carries prose written beside a
                        // `פריט` call into the item it follows; walking only the
                        // item's own body dropped those words from the export.
                        let mut local: Vec<String> = Vec::new();
                        let mut cursor = ga;
                        for k in kids {
                            if k.from > cursor {
                                let loose =
                                    self.walk(cursor, k.from, None, false).trim().to_string();
                                if !loose.is_empty() {
                                    if let Some(last) = local.last_mut() {
                                        last.push(' ');
                                        last.push_str(&loose);
                                    } else {
                                        local.push(loose);
                                    }
                                }
                            }
                            let text = k.bodies.first().map_or_else(String::new, |&(bf, bt)| {
                                self.walk(bf, bt, None, false).trim().to_string()
                            });
                            local.push(text);
                            cursor = k.to;
                        }
                        if cursor < gb {
                            let loose = self.walk(cursor, gb, None, false).trim().to_string();
                            if !loose.is_empty() {
                                if let Some(last) = local.last_mut() {
                                    last.push(' ');
                                    last.push_str(&loose);
                                } else {
                                    local.push(loose);
                                }
                            }
                        }
                        items.extend(local);
                    } else {
                        let slice = self.text[ga..gb].trim();
                        let lead = self.text[ga..gb].len() - self.text[ga..gb].trim_start().len();
                        let (mut ca, mut cb) = (ga, gb);
                        if slice.len() >= 2 && slice.starts_with('[') && slice.ends_with(']') {
                            ca = ga + lead + 1;
                            cb = gb
                                - (self.text[ga..gb].len() - self.text[ga..gb].trim_end().len())
                                - 1;
                        }
                        let text = self.walk(ca, cb, None, false).trim().to_string();
                        if !text.is_empty() {
                            items.push(text);
                        }
                    }
                }
                let start = if kind == "number" {
                    list_start(&node, self.text, &self.splitter).unwrap_or(1)
                } else {
                    1
                };
                // A list command named in running prose (the UAT workbook says
                // "using #bullets and #numbered") has no items. Wrapping that
                // empty block in its own newlines broke the sentence into three
                // paragraphs in every text export.
                if !items.is_empty() {
                    let mut block = String::from("\n");
                    for (n, text) in items.iter().enumerate() {
                        block.push_str(&self.dialect.list_item(start + n, kind, text));
                    }
                    block.push('\n');
                    out.push_str(&block);
                }
            } else if node.role == Role::Item && list_kind.is_some() {
                item_index += 1;
                let text = self.inner(&node, false).trim().to_string();
                if let Some(kind) = list_kind {
                    out.push_str(&self.dialect.list_item(item_index, kind, &text));
                }
            } else if self.notes_in_doc.contains(&node.name) && canon != "פריט" {
                if canon != "הערה" {
                    self.warn(
                        "note stream",
                        format!(
                            "a note written with #{} keeps its text as an ordinary footnote in {} — its stream and tier are not carried",
                            node.name,
                            self.dialect.name()
                        ),
                    );
                }
                let at_line_start = out.is_empty() || out.ends_with('\n');
                // A note is numbered **when it is met**, not when its body has
                // finished walking. Numbering it afterwards read the inner note
                // first, so a note with a note inside it was `[^2]` and the note
                // inside it `[^1]` — the numbers ran backwards against the order
                // the reader meets them.
                //
                // The plain-text dialect numbers nothing, and an Org note at the
                // start of a line may be written inline (`[fn::…]`) with no
                // number at all, so those two keep the old path.
                // An Org note at the start of a line is written inline
                // (`[fn::…]`) only when its body is one line. A note whose
                // source spans several lines is a definition and must reserve
                // its number before its body is walked, so a nested note is
                // numbered after it (#528).
                let org_inline = self.dialect == Dialect::Org
                    && at_line_start
                    && !node
                        .bodies
                        .iter()
                        .any(|&(a, b)| self.text[a..b].contains('\n'));
                let reserving = self.dialect != Dialect::Plain && !org_inline;
                let reserved = if reserving {
                    Some(self.collect(String::new()))
                } else {
                    None
                };
                let text = self.inner(&node, false).trim().to_string();
                // An Org note at the start of a line is written inline
                // (`[fn::…]`) and has no numbered reference for the foot. It
                // was collected anyway, so the same note also printed as a
                // `[fn:N] …` definition and appeared twice.
                // Org's inline form is one line only: a note whose body is
                // several lines is a definition, like any other note.
                let inline = self.dialect == Dialect::Plain
                    || (self.dialect == Dialect::Org && at_line_start && !text.contains('\n'));
                if let Some(number) = reserved {
                    self.collected[number - 1] = text.clone();
                    out.push_str(&self.dialect.note(&text, number, at_line_start));
                } else if inline {
                    out.push_str(&self.dialect.note(&text, 0, at_line_start));
                } else {
                    let number = self.collect_before(text);
                    let prose = self.collected[number - 1].clone();
                    out.push_str(&self.dialect.note(&prose, number, at_line_start));
                }
            } else if pair_of(&node.name).is_some() && node.bodies.len() >= 2 {
                let kind = pair_of(&node.name).unwrap();
                let halves: Vec<String> = node
                    .bodies
                    .iter()
                    .map(|&(a, b)| self.walk(a, b, None, false).trim().to_string())
                    .collect();
                let second = halves[1..].join(" ");
                out.push_str(&self.dialect.pair(kind, &halves[0], &second));
            } else if let Some(kind) = emphasis_of(&node.name) {
                // A mark of the same class nested inside itself is the outer
                // mark's own text: wrapping it again closes the outer delimiter
                // at the inner one, and what reached the file was literal
                // asterisks (or slashes). The stack is pushed before the body
                // is walked, so the inner mark sees its parent.
                let nested = self.active_marks.contains(&kind);
                if !nested {
                    self.active_marks.push(kind);
                }
                let text = if node.bodies.is_empty() && matches!(canon, "גמרא" | "דיבור_המתחיל")
                {
                    self.mark_text(&node, canon)
                } else {
                    self.inner(&node, false)
                };
                if !nested {
                    self.active_marks.pop();
                }
                if nested || text.trim().is_empty() {
                    out.push_str(&text);
                } else {
                    if !self.dialect.carries(kind) {
                        self.warn(
                            kind,
                            format!(
                                "{} has no {} — the words are kept without it",
                                self.dialect.name(),
                                kind.replace("smallcaps", "small caps")
                            ),
                        );
                    }
                    out.push_str(&self.dialect.emphasis(kind, &text));
                }
            } else if canon == "מקביל" {
                // Parallel texts: no plain-text format has facing columns or
                // pages. Both sides are kept, one after the other, and the
                // other document's name (a string argument, not prose) is not
                // written into the text. This used to fall through to the
                // generic branch and print the quoted file name as a paragraph.
                self.warn(
                    "parallel text",
                    format!(
                        "a parallel text has no {} equivalent — both sides are kept one after the other",
                        self.dialect.name()
                    ),
                );
                let mut sides: Vec<(usize, usize)> = self.content_args(&node);
                sides.extend(node.bodies.iter().copied());
                let halves: Vec<String> = sides
                    .into_iter()
                    .map(|(a, b)| self.walk(a, b, None, false).trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect();
                if !halves.is_empty() {
                    out.push_str("\n\n");
                    out.push_str(&halves.join("\n\n"));
                    out.push_str("\n\n");
                }
            } else if canon == "ציטוט" {
                let text = self.inner(&node, false).trim().to_string();
                out.push_str(&self.dialect.quote(&text));
            } else {
                let container = node.children.iter().any(|&ci| {
                    matches!(canonical_name(&self.ns[ci].name), "הגדרה") && canon == "רשימת_הגדרות"
                });
                out.push_str(&self.inner(&node, container));
            }
            i = end;
            let _ = &mut end;
        }
        out
    }

    fn collect_before(&mut self, text: String) -> usize {
        self.collect(text)
    }

    /// The positional and named arguments of a call, as plain text. A named
    /// argument's key is not prose.
    fn call_args(&self, node: &Node) -> (Vec<String>, HashMap<String, String>) {
        let mut positional = Vec::new();
        let mut named = HashMap::new();
        if let Some((a, b)) = node.args {
            for (ga, gb) in self.splitter.split(self.text, a, b) {
                let slice = self.text[ga..gb].trim();
                if slice.is_empty() {
                    continue;
                }
                if let Some(key) = arg_name_of(slice) {
                    if let Some(rest) = slice[key.len()..].strip_prefix(':') {
                        named.insert(key.to_string(), plain_arg(rest));
                        continue;
                    }
                }
                positional.push(plain_arg(slice));
            }
        }
        (positional, named)
    }

    /// What a collected-mark command prints, read from its arguments the way
    /// the prelude reads them. Its words are content, not command syntax.
    fn mark_text(&mut self, node: &Node, canon: &str) -> String {
        let (positional, named) = self.call_args(node);
        match canon {
            "ציון_מקור" => {
                let own = positional.get(1).cloned().unwrap_or_default();
                if !own.trim().is_empty() {
                    return own.trim().to_string();
                }
                let sefer = positional.first().cloned().unwrap_or_default();
                let canon_sefer = if sefer.trim().is_empty() {
                    String::new()
                } else {
                    crate::sefarim::canonical(sefer.trim())
                };
                let place = named
                    .get("מקום")
                    .or_else(|| named.get("place"))
                    .cloned()
                    .unwrap_or_default();
                if place.trim().is_empty() {
                    canon_sefer
                } else {
                    format!("{} {}", canon_sefer.trim(), place.trim())
                        .trim()
                        .to_string()
                }
            }
            "גמרא" => {
                let joined = positional
                    .iter()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                if joined.is_empty() {
                    self.inner(node, false).trim().to_string()
                } else {
                    joined
                }
            }
            _ => positional
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" "),
        }
    }

    fn inner(&mut self, node: &Node, between: bool) -> String {
        if !node.bodies.is_empty() {
            let bodies = node.bodies.clone();
            let mut parts: Vec<String> = Vec::new();
            for (a, b) in bodies {
                let t = self.walk(a, b, None, between).trim().to_string();
                if !t.is_empty() {
                    parts.push(t);
                }
            }
            parts.join(" ")
        } else if let Some((a, b)) = node.args {
            self.walk(a, b, None, between)
        } else {
            String::new()
        }
    }
}

/// Where a numbered list starts: `התחלה: 3` or `start: 3` in its own arguments.
///
/// The export numbered every list from 1, which quietly renumbered a list the
/// writer started at another value.
fn list_start(node: &Node, text: &str, splitter: &ArgSplitter) -> Option<usize> {
    let (a, b) = node.args?;
    for (ga, gb) in splitter.split(text, a, b) {
        let arg = text[ga..gb].trim();
        let rest = match arg
            .strip_prefix("התחלה")
            .or_else(|| arg.strip_prefix("start"))
        {
            Some(rest) => rest,
            None => continue,
        };
        let Some(value) = rest.trim_start().strip_prefix(':') else {
            continue;
        };
        if let Ok(n) = value.trim().parse::<usize>() {
            if n >= 1 {
                return Some(n);
            }
        }
    }
    None
}

fn first_string_arg(args: &str) -> Option<String> {
    let start = args.find('"')? + 1;
    let mut out = String::new();
    let mut chars = args[start..].chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else if c == '"' {
            return Some(out);
        } else {
            out.push(c);
        }
    }
    None
}

/// One argument as the text it stands for, without its quoting syntax.
///
/// A string literal is unescaped; a content block is its inner text; anything
/// else is itself. The mark commands below take their printed words as string
/// literals, and writing the raw slice put the quote marks and the named
/// argument (`מקום:`) into the exported prose.
fn plain_arg(raw: &str) -> String {
    let s = raw.trim();
    if s.starts_with('"') {
        first_string_arg(s).unwrap_or_default()
    } else {
        unquote_arg(s)
    }
}

fn tidy(text: &str) -> String {
    let mut lines: Vec<String> = text
        .split('\n')
        .map(|l| l.trim_end_matches([' ', '\t']).to_string())
        .collect();
    let mut collapsed: Vec<String> = Vec::new();
    for l in lines.drain(..) {
        if l.is_empty() && collapsed.last().is_some_and(String::is_empty) && collapsed.len() >= 2 {
            continue;
        }
        collapsed.push(l);
    }
    // Collapse runs of two or more blank lines (`\n{3,}`) to one.
    let mut out: Vec<String> = Vec::new();
    let mut blanks = 0usize;
    for l in collapsed {
        if l.is_empty() {
            blanks += 1;
            if blanks > 2 {
                continue;
            }
        } else {
            blanks = 0;
        }
        out.push(l);
    }
    format!("{}\n", out.join("\n").trim())
}

fn render(source: &str, dialect: Dialect) -> (String, Vec<Warning>) {
    let (src, deferred_warnings) = resolve_deferred(source);
    let facts = scan_bytes(&src, false);
    let ns = nodes(&src, &facts);
    let by_start: HashMap<usize, usize> = ns.iter().enumerate().map(|(i, n)| (n.from, i)).collect();
    let rules = Rules::app();
    let splitter = ArgSplitter::new(&src, &facts);
    let mut walk = Walk {
        text: &src,
        ns: &ns,
        splitter,
        by_start,
        dialect,
        notes_in_doc: rules.body,
        collected: Vec::new(),
        warnings: deferred_warnings,
        depth: 0,
        active_marks: Vec::new(),
    };
    let mut text = walk.walk(0, src.len(), None, false);
    if !walk.collected.is_empty() {
        text.push_str(&dialect.notes(&walk.collected));
    }
    let tidy = tidy(&text);
    let out = if dialect == Dialect::Org {
        // A forced break at the end of a source line must not become a blank line.
        tidy.replace("\\\\\n\n", "\\\\\n")
    } else {
        tidy
    };
    (out, walk.warnings)
}

// ---------------------------------------------------------------- Org in

fn content(s: &str) -> String {
    crate::escape::content(s)
}

fn escape_marked(raw: &str) -> String {
    let parts: Vec<&str> = raw.split('\u{0}').collect();
    let mut out = String::new();
    for (i, part) in parts.iter().enumerate() {
        let mut piece = if i % 2 == 1 {
            (*part).to_string()
        } else {
            content(part)
        };
        if i % 2 == 0 && i > 1 && piece.starts_with('(') {
            piece = format!("\\{piece}");
        }
        out.push_str(&piece);
    }
    out
}

fn marked(s: &str) -> String {
    format!("\u{0}{s}\u{0}")
}

/// The characters an Org export escapes with a backslash, and the Org import
/// reads back as the literal character.
const ORG_ESCAPABLE: &str = "\\*/+=~_$[]#-|:.()0123456789";

/// Hide the writer's backslash-escaped Org punctuation behind private-use
/// characters, so the reader's emphasis, link, math and note passes cannot
/// mistake a literal character for markup.
fn protect_org_escapes(line: &str) -> String {
    if !line.contains('\\') {
        return line.to_string();
    }
    let table: Vec<char> = ORG_ESCAPABLE.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&next) = chars.peek() {
                if let Some(index) = table.iter().position(|&t| t == next) {
                    chars.next();
                    out.push(char::from_u32(0xE000 + index as u32).unwrap_or(next));
                    continue;
                }
            }
        }
        out.push(c);
    }
    out
}

/// Put the escaped characters back after the reader's markup passes have run.
fn restore_org_escapes(s: String) -> String {
    let table: Vec<char> = ORG_ESCAPABLE.chars().collect();
    s.chars()
        .map(|c| {
            let code = c as u32;
            if (0xE000..0xE000 + table.len() as u32).contains(&code) {
                table[(code - 0xE000) as usize]
            } else {
                c
            }
        })
        .collect()
}

/// Org's braced scripts, as the writer in `Dialect::emphasis` writes them:
/// `_{…}` and `^{…}`. The paired-delimiter reader cannot see them (`_{` is
/// not the `_…_` underline it looks for), so Ksav's own exported subscript
/// and superscript came back as the literal characters. Only a braced form
/// converts; a bare `_` still goes through the underline reader above.
fn org_scripts(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::new();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if (c == '_' || c == '^') && chars.get(i + 1) == Some(&'{') {
            let mut depth = 1usize;
            let mut j = i + 2;
            while j < chars.len() && depth > 0 {
                match chars[j] {
                    '{' => depth += 1,
                    '}' => depth -= 1,
                    _ => {}
                }
                if depth > 0 {
                    j += 1;
                }
            }
            if depth == 0 {
                let inner: String = chars[i + 2..j].iter().collect();
                let command = if c == '_' { "תחתי" } else { "עילי" };
                out.push_str(&marked(&format!("#{command}[{inner}]")));
                i = j + 1;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn is_hebrew_letter(c: char) -> bool {
    ('\u{05d0}'..='\u{05ea}').contains(&c)
}

/// Org's paired inline markup, with the border rules `org.ts` writes down: the
/// delimiters hug their content, and stand on a border (start/whitespace/open
/// bracket before, end/whitespace/punctuation after; `/` also takes a Hebrew
/// letter before it, because a prefix letter glued to an italic word is ordinary
/// in a sefer).
fn inline_emphasis(line: &str, delim: char, hebrew_border: bool, command: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let n = chars.len();
    let mut out = String::new();
    let mut i = 0usize;
    let border_before = |idx: usize| -> bool {
        if idx == 0 {
            return true;
        }
        let c = chars[idx - 1];
        c.is_whitespace()
            || matches!(c, '-' | '(' | '{' | '\'' | '"')
            || (hebrew_border && is_hebrew_letter(c))
    };
    let border_after = |idx: usize| -> bool {
        if idx >= n {
            return true;
        }
        let c = chars[idx];
        c.is_whitespace()
            || matches!(
                c,
                '-' | '.' | ',' | ';' | ':' | '!' | '?' | '\'' | '"' | ')' | ']' | '}'
            )
            || (hebrew_border && is_hebrew_letter(c))
    };
    while i < n {
        if chars[i] == delim && border_before(i) {
            // content starts at i+1, must not be whitespace or the delimiter
            if i + 1 < n && chars[i + 1] != delim && !chars[i + 1].is_whitespace() {
                let mut j = i + 2;
                let mut close: Option<usize> = None;
                while j < n {
                    if chars[j] == delim {
                        // The first delimiter ends the span, whether or not it is
                        // a legal close. Skipping one that fails `border_after`
                        // and pairing with a later one read `/foo/bar/` as one
                        // italic run and `*a*b*` as bold — the original Org
                        // pattern's content class could hold no delimiter at
                        // all.
                        if !chars[j - 1].is_whitespace() && border_after(j + 1) {
                            close = Some(j);
                        }
                        break;
                    }
                    j += 1;
                }
                if let Some(close) = close {
                    let inner: String = chars[i + 1..close].iter().collect();
                    out.push_str(&marked(&format!("#{command}[")));
                    out.push_str(&inner);
                    out.push_str(&marked("]"));
                    i = close + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

struct OrgCtx {
    footnotes: HashMap<String, Vec<String>>,
    dropped: Vec<String>,
    cited: HashSet<String>,
    resolving: Vec<String>,
}

impl OrgCtx {
    fn drop_(&mut self, what: &str) {
        if !self.dropped.iter().any(|d| d == what) {
            self.dropped.push(what.to_string());
        }
    }

    fn referenced(&mut self, label: &str) -> String {
        if self.resolving.iter().any(|l| l == label) {
            self.drop_(DROPPED_FOOTNOTE_CYCLE);
            return String::new();
        }
        let lines = self.footnotes.get(label).cloned();
        let Some(lines) = lines else {
            self.drop_(DROPPED_FOOTNOTE_UNRESOLVED);
            return String::new();
        };
        self.cited.insert(label.to_string());
        self.resolving.push(label.to_string());
        let body = self.definition_body(&lines);
        self.resolving.pop();
        format!("\u{0}#הערה[\u{0}{}\u{0}]\u{0}", body)
    }

    fn definition_body(&mut self, lines: &[String]) -> String {
        let mut blocks: Vec<String> = Vec::new();
        let mut para: Vec<String> = Vec::new();
        let mut items: Vec<String> = Vec::new();
        let mut ordered = false;
        let mut start: Option<usize> = None;
        let flush_para = |para: &mut Vec<String>, blocks: &mut Vec<String>, ctx: &mut Self| {
            if para.is_empty() {
                return;
            }
            blocks.push(ctx.paragraph_to_ksav(para));
            para.clear();
        };
        let flush_list = |items: &mut Vec<String>,
                          blocks: &mut Vec<String>,
                          ordered: &mut bool,
                          start: &mut Option<usize>| {
            if items.is_empty() {
                return;
            }
            let command = if *ordered {
                "ממוספרת"
            } else {
                "רשימה"
            };
            let start_line = match (*ordered, *start) {
                (true, Some(n)) if n > 1 => format!("  התחלה: {n},\n"),
                _ => String::new(),
            };
            let mut s = marked(&format!("#{command}(\n{start_line}"));
            // The list's own markup has to stay marked: this body is later
            // wrapped in a note and passed through `escape_marked`, which
            // escapes every unmarked stretch. An unmarked `פריט[` therefore
            // came out as `פריט\[`, a literal instead of an item.
            let rows: Vec<String> = items
                .iter()
                .map(|i| format!("{}{}{}", marked("  פריט["), i, marked("],")))
                .collect();
            for (k, row) in rows.iter().enumerate() {
                if k > 0 {
                    s.push('\n');
                }
                s.push_str(row);
            }
            s.push('\n');
            s.push_str(&marked(")"));
            blocks.push(s);
            items.clear();
            *ordered = false;
            *start = None;
        };
        for raw in lines {
            let line = raw.trim_end();
            if line.trim().is_empty() {
                flush_para(&mut para, &mut blocks, self);
                flush_list(&mut items, &mut blocks, &mut ordered, &mut start);
                continue;
            }
            if let Some((indent, ord, text, number)) = list_item_of(line) {
                let _ = indent;
                flush_para(&mut para, &mut blocks, self);
                if !items.is_empty() && ordered != ord {
                    flush_list(&mut items, &mut blocks, &mut ordered, &mut start);
                }
                if items.is_empty() {
                    start = number;
                }
                ordered = ord;
                let converted = self.raw_ksav(&text);
                items.push(converted);
                continue;
            }
            flush_list(&mut items, &mut blocks, &mut ordered, &mut start);
            para.push(line.to_string());
        }
        flush_para(&mut para, &mut blocks, self);
        flush_list(&mut items, &mut blocks, &mut ordered, &mut start);
        blocks.join("\n\n")
    }

    fn paragraph_to_ksav(&mut self, lines: &[String]) -> String {
        let mut out = String::new();
        let mut after_break = false;
        for raw in lines {
            let line = raw.trim_end();
            let forced = line.ends_with("\\\\");
            let text = if forced {
                &line[..line.len() - 2]
            } else {
                line
            };
            let piece = format!(
                "{}{}",
                self.raw_ksav(text),
                if forced {
                    marked("#מעבר_שורה")
                } else {
                    String::new()
                }
            );
            if out.is_empty() {
                out = piece;
            } else if after_break {
                out.push('\n');
                out.push_str(&piece);
            } else {
                out.push(' ');
                out.push_str(&piece);
            }
            after_break = forced;
        }
        out
    }

    fn raw_ksav(&mut self, line: &str) -> String {
        let mut out = protect_org_escapes(line);
        out = self.resolve_footnotes(&out);
        out = self.links(&out);
        out = self.math(&out);
        // Inline emphasis, in the order `org.ts` fixes: verbatim and code first.
        out = inline_emphasis(&out, '=', false, "קוד");
        out = inline_emphasis(&out, '~', false, "קוד");
        out = inline_emphasis(&out, '*', false, "הדגשה");
        out = inline_emphasis(&out, '/', true, "נטוי");
        out = inline_emphasis(&out, '+', false, "קו_חוצה");
        out = inline_emphasis(&out, '_', false, "קו_תחתון");
        out = org_scripts(&out);
        restore_org_escapes(out)
    }

    fn resolve_footnotes(&mut self, line: &str) -> String {
        let mut out = String::new();
        let mut i = 0usize;
        while let Some(at) = line[i..].find("[fn:") {
            let abs = i + at;
            out.push_str(&line[i..abs]);
            let rest = &line[abs..];
            // `[fn::…]` — an inline note.
            if let Some(body) = rest.strip_prefix("[fn::") {
                if let Some(end) = find_fn_close(body) {
                    let inner = body[..end].trim().to_string();
                    let converted = self.raw_ksav(&inner);
                    out.push_str(&format!("\u{0}#הערה[\u{0}{}\u{0}]\u{0}", converted));
                    i = abs + 5 + end + 1;
                    continue;
                }
            }
            // `[fn:label: …]` — a named inline note.
            if let Some(after) = rest.strip_prefix("[fn:") {
                // The label is the run up to the first colon: it cannot hold a
                // `]` or a colon of its own, and it may not open with
                // whitespace (the view's `NAMED_INLINE` said the same).
                if let Some(colon) = after.find(':') {
                    let label = &after[..colon];
                    let label_ok = !label.is_empty()
                        && !label.starts_with(|c: char| c == ']' || c.is_whitespace())
                        && !label.contains(']');
                    if label_ok {
                        let tail = &after[colon + 1..];
                        let ws = tail.len() - tail.trim_start().len();
                        let body_start = colon + 1 + ws;
                        let body = &after[body_start..];
                        if let Some(end) = find_fn_close(body) {
                            let inner = body[..end].trim().to_string();
                            let converted = self.raw_ksav(&inner);
                            out.push_str(&format!("\u{0}#הערה[\u{0}{}\u{0}]\u{0}", converted));
                            // `[fn:` is four characters, not five: five
                            // skipped the character after the note.
                            i = abs + 4 + body_start + end + 1;
                            continue;
                        }
                    }
                }
                // `[fn:label]` — a citation of a definition.
                if let Some(close) = after.find(']') {
                    let label = after[..close].trim().to_string();
                    if !label.contains(':') {
                        out.push_str(&self.referenced(&label));
                        // `[fn:` is four characters: `abs + 5` here ate the
                        // character after the citation, and on a line ending
                        // in one it indexed past the end.
                        i = abs + 4 + close + 1;
                        continue;
                    }
                }
            }
            out.push_str("[fn:");
            i = abs + 4;
        }
        out.push_str(&line[i..]);
        out
    }

    fn links(&mut self, line: &str) -> String {
        let mut out = String::new();
        let mut i = 0usize;
        while let Some(at) = line[i..].find("[[") {
            let abs = i + at;
            out.push_str(&line[i..abs]);
            let rest = &line[abs + 2..];
            let Some(close) = rest.find(']') else {
                out.push_str("[[");
                i = abs + 2;
                continue;
            };
            let target = &rest[..close];
            // `consumed` counts through the link's own final `]`, not just
            // the `]` that closes the target (or its description). Leaving
            // that outer bracket behind put a stray `]` into every paragraph
            // an Org file imported.
            //
            // Only a **complete** link is consumed. A truncated Org link
            // (`[[a]` or `[[a][b]` at the end of a file) used to be treated as
            // if its closing bracket were there: `consumed` ran past the end
            // of the line and the next slice panicked, or ate the character
            // that followed the missing bracket. An incomplete link is plain
            // text; keeping it loses nothing.
            let mut consumed = 0usize;
            let mut label = None;
            if rest.as_bytes().get(close + 1) == Some(&b']') {
                consumed = close + 2;
            } else if rest.as_bytes().get(close + 1) == Some(&b'[') {
                let l = &rest[close + 2..];
                if let Some(lc) = l.find(']') {
                    if l.as_bytes().get(lc + 1) == Some(&b']') {
                        consumed = close + 2 + lc + 2;
                        label = Some(l[..lc].to_string());
                    }
                }
            }
            if consumed == 0 {
                out.push_str("[[");
                i = abs + 2;
                continue;
            }
            let lower = target.to_lowercase();
            let image = lower.starts_with("file:")
                && [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"]
                    .iter()
                    .any(|e| lower.ends_with(e));
            if image {
                let name = &target["file:".len()..];
                // The file name goes inside a Typst string literal, so a
                // quote or backslash in it must be escaped or it closes the
                // literal and the rest becomes markup.
                out.push_str(&marked(&format!(
                    "#תמונה({})",
                    crate::escape::string_literal(name)
                )));
            } else {
                self.drop_(DROPPED_LINKS);
                out.push_str(&label.unwrap_or_else(|| target.to_string()));
            }
            i = abs + 2 + consumed;
        }
        out.push_str(&line[i..]);
        out
    }

    fn math(&mut self, line: &str) -> String {
        let mut out = String::new();
        let chars: Vec<char> = line.chars().collect();
        let n = chars.len();
        let mut i = 0usize;
        // A math formula becomes the inside of a Typst string literal, and
        // `escape::in_a_string` is the one escaper that knows the order —
        // doubling the backslash after the quote turns `\"` into `\\"`.
        while i < n {
            if chars[i] == '\\' && i + 1 < n && chars[i + 1] == '[' {
                if let Some(end) =
                    (i + 2..n.saturating_sub(1)).find(|&j| chars[j] == '\\' && chars[j + 1] == ']')
                {
                    let math: String = chars[i + 2..end].iter().collect();
                    out.push_str(&marked(&format!(
                        "#נוסחה(\"{}\")",
                        crate::escape::in_a_string(math.trim())
                    )));
                    i = end + 2;
                    continue;
                }
            }
            if chars[i] == '$' {
                if i + 1 < n && chars[i + 1] == '$' {
                    if let Some(end) = (i + 2..n.saturating_sub(1))
                        .find(|&j| chars[j] == '$' && chars[j + 1] == '$')
                    {
                        let math: String = chars[i + 2..end].iter().collect();
                        out.push_str(&marked(&format!(
                            "#נוסחה(\"{}\")",
                            crate::escape::in_a_string(math.trim())
                        )));
                        i = end + 2;
                        continue;
                    }
                } else if let Some(end) = (i + 1..n).find(|&j| {
                    chars[j] == '$' && chars[j - 1] != ' ' && !chars[j - 1].is_whitespace()
                }) {
                    let math: String = chars[i + 1..end].iter().collect();
                    if !math.contains('\n') && !math.is_empty() {
                        out.push_str(&marked(&format!(
                            "#נוסחה_בשורה(\"{}\")",
                            crate::escape::in_a_string(math.trim())
                        )));
                        i = end + 1;
                        continue;
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }
}

fn find_fn_close(s: &str) -> Option<usize> {
    let chars: Vec<char> = s.chars().collect();
    let mut depth = 0i32;
    for (i, &c) in chars.iter().enumerate() {
        match c {
            '[' => depth += 1,
            ']' => {
                if depth == 0 {
                    return Some(s.char_indices().nth(i).map_or(s.len(), |(b, _)| b));
                }
                depth -= 1;
            }
            _ => {}
        }
    }
    None
}

/// One list line: its indent, whether it is numbered, the text after the
/// marker, and — for a numbered one — the number the writer wrote.
fn list_item_of(line: &str) -> Option<(usize, bool, String, Option<usize>)> {
    let indent = line.len() - line.trim_start().len();
    let t = line.trim_start();
    for bullet in ['-', '+', '*'] {
        if let Some(rest) = t.strip_prefix(bullet) {
            if rest.starts_with(char::is_whitespace) {
                if bullet == '*' && indent == 0 {
                    return None;
                }
                return Some((indent, false, rest.trim_start().to_string(), None));
            }
        }
    }
    let digits: String = t.chars().take_while(char::is_ascii_digit).collect();
    if !digits.is_empty() {
        let after = &t[digits.len()..];
        if let Some(rest) = after.strip_prefix('.').or_else(|| after.strip_prefix(')')) {
            if rest.starts_with(char::is_whitespace) {
                let number = digits.parse::<usize>().ok().filter(|&n| n >= 1);
                return Some((indent, true, rest.trim_start().to_string(), number));
            }
        }
    }
    None
}

fn from_org(text: &str) -> Value {
    // A UTF-8 byte-order mark is what many Windows editors write at the front
    // of an Org file. Left in, it stood before the first heading or keyword
    // line and made both of them ordinary prose.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = normalized.split('\n').map(str::to_string).collect();
    let mut footnotes: HashMap<String, Vec<String>> = HashMap::new();
    let mut definition_end: HashMap<usize, usize> = HashMap::new();
    let mut ctx = OrgCtx {
        footnotes: HashMap::new(),
        dropped: Vec::new(),
        cited: HashSet::new(),
        resolving: Vec::new(),
    };
    // First pass: footnote definitions.
    let def_line = |l: &str| -> Option<(String, String)> {
        let rest = l.strip_prefix("[fn:")?;
        let close = rest.find(']')?;
        let label = &rest[..close];
        if label.contains(':') {
            return None;
        }
        Some((
            label.to_string(),
            rest[close + 1..].trim_start().to_string(),
        ))
    };
    let is_heading = |l: &str| -> bool {
        let stars = l.chars().take_while(|&c| c == '*').count();
        stars > 0 && l[stars..].starts_with(char::is_whitespace)
    };
    let mut i = 0usize;
    while i < lines.len() {
        if let Some((label, first)) = def_line(&lines[i]) {
            // A bare `[fn:1]` line with nothing after the marker and no
            // indented continuation is a reference, not an empty definition.
            // The Org writer emits this shape for a multi-line note that
            // stands at the start of a line (the definition follows at the
            // foot); reading it as a definition swallowed the paragraph that
            // followed and discarded the real definition below.
            let continuation = lines
                .get(i + 1)
                .is_some_and(|l| l.starts_with("  ") && !l.trim().is_empty());
            if first.is_empty() && !continuation {
                i += 1;
                continue;
            }
            let mut body = vec![first];
            let mut blanks = 0usize;
            let mut j = i + 1;
            while j < lines.len() {
                let l = &lines[j];
                if def_line(l).is_some() || is_heading(l) {
                    break;
                }
                if l.trim().is_empty() {
                    if non_blank_cites(&lines, j, &label) {
                        break;
                    }
                    blanks += 1;
                    if blanks == 2 {
                        break;
                    }
                    body.push(String::new());
                    j += 1;
                    continue;
                }
                blanks = 0;
                // The Org writer indents a note's continuation lines by two
                // spaces so they stay inside its definition. Keeping that
                // prefix on the way back made every round trip add two more.
                body.push(l.strip_prefix("  ").unwrap_or(l).to_string());
                j += 1;
            }
            footnotes.insert(label, body);
            definition_end.insert(i, j);
            i = j;
            continue;
        }
        i += 1;
    }
    ctx.footnotes = footnotes;

    let mut out: Vec<String> = Vec::new();
    let mut list: (Vec<String>, bool, usize, Option<usize>) = (Vec::new(), false, 0, None);
    let flush_list = |list: &mut (Vec<String>, bool, usize, Option<usize>),
                      out: &mut Vec<String>| {
        if list.0.is_empty() {
            return;
        }
        let command = if list.1 {
            "ממוספרת"
        } else {
            "רשימה"
        };
        // A numbered list keeps the number it started at: exporting `3.`, then
        // reading the file back as a fresh list starting at 1 was a silent
        // renumber.
        let start = match (list.1, list.3) {
            (true, Some(n)) if n > 1 => format!("  התחלה: {n},\n"),
            _ => String::new(),
        };
        let body: Vec<String> = list.0.iter().map(|it| format!("  פריט[{it}],")).collect();
        out.push(format!("#{command}(\n{start}{}\n)", body.join("\n")));
        *list = (Vec::new(), false, 0, None);
    };
    let mut table: (Vec<Vec<String>>, bool) = (Vec::new(), false);
    let flush_table = |table: &mut (Vec<Vec<String>>, bool), out: &mut Vec<String>| {
        if table.0.is_empty() {
            return;
        }
        let cols = table.0.iter().map(Vec::len).max().unwrap_or(0);
        let mut cells: Vec<String> = Vec::new();
        for (r, row) in table.0.iter().enumerate() {
            for c in 0..cols {
                let command = if table.1 && r == 0 {
                    "כותרת_תא"
                } else {
                    "תא"
                };
                cells.push(format!(
                    "{command}[{}]",
                    row.get(c).cloned().unwrap_or_default()
                ));
            }
        }
        let mut grid: Vec<String> = Vec::new();
        let mut k = 0;
        while k < cells.len() {
            let end = (k + cols).min(cells.len());
            grid.push(format!("  {},", cells[k..end].join(", ")));
            k = end;
        }
        out.push(format!("#טבלה(עמודות: {cols},\n{}\n)", grid.join("\n")));
        *table = (Vec::new(), false);
    };
    let mut para: Vec<String> = Vec::new();
    let flush_para = |para: &mut Vec<String>, out: &mut Vec<String>, ctx: &mut OrgCtx| {
        if para.is_empty() {
            return;
        }
        let text = ctx.paragraph_to_ksav(para);
        out.push(escape_marked(&text));
        para.clear();
    };
    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i].trim_end().to_string();
        // `#+begin_x` … `#+end_x`
        if let Some(begin) = begin_block(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            let mut body: Vec<String> = Vec::new();
            let end_pat = format!("#+end_{begin}");
            let mut j = i + 1;
            while j < lines.len() && !lines[j].to_lowercase().trim_start().starts_with(&end_pat) {
                body.push(lines[j].clone());
                j += 1;
            }
            let block = match begin.as_str() {
                "src" | "example" => format!(
                    "#קוד[{}]",
                    body.iter()
                        .map(|l| content(l))
                        .collect::<Vec<_>>()
                        .join("#מעבר_שורה\n")
                ),
                _ => {
                    // Only blocks whose text is prose get the inline reader.
                    // Running it over code or an unknown block resolved and
                    // marked footnotes that only appeared as code, so a real
                    // definition elsewhere was treated as already cited and
                    // vanished from the document.
                    let converted: Vec<String> = body
                        .iter()
                        .map(|l| {
                            let raw = ctx.raw_ksav(l);
                            escape_marked(&raw)
                        })
                        .collect();
                    match begin.as_str() {
                        "quote" => format!("#ציטוט[\n{}\n]", converted.join("\n")),
                        "center" => format!("#מרכז[{}]", converted.join("#מעבר_שורה\n")),
                        "verse" => converted.join("#מעבר_שורה\n"),
                        other => {
                            ctx.drop_(&format!("#+begin_{other} blocks"));
                            converted.join("\n")
                        }
                    }
                }
            };
            out.push(block);
            i = j + 1;
            continue;
        }
        if line.to_lowercase().trim().starts_with(":properties:") {
            // Only a drawer that actually ends at `:END:` is a drawer. Without
            // the end line the old loop ran to the end of the file and dropped
            // every word after the opening line with no way to notice.
            let closing =
                (i + 1..lines.len()).find(|&k| lines[k].to_lowercase().trim().starts_with(":end:"));
            if let Some(end) = closing {
                flush_para(&mut para, &mut out, &mut ctx);
                flush_list(&mut list, &mut out);
                flush_table(&mut table, &mut out);
                ctx.drop_(DROPPED_PROPERTY_DRAWERS);
                i = end + 1;
                continue;
            }
        }
        if let Some(&stop) = definition_end.get(&i) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            i = stop;
            continue;
        }
        if let Some((key, value)) = keyword_line(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            let key = key.to_uppercase();
            if key == "TITLE" && !value.trim().is_empty() {
                let body = {
                    let raw = ctx.raw_ksav(value.trim());
                    escape_marked(&raw)
                };
                out.push(format!("#שער[{body}]"));
            } else if key == "SUBTITLE" && !value.trim().is_empty() {
                let body = {
                    let raw = ctx.raw_ksav(value.trim());
                    escape_marked(&raw)
                };
                out.push(format!("#תת_שער[{body}]"));
            } else {
                ctx.drop_(DROPPED_KEYWORD_LINES);
            }
            i += 1;
            continue;
        }
        let trimmed = line.trim_start();
        if trimmed.starts_with('#')
            && (trimmed.len() == 1 || trimmed[1..].starts_with(char::is_whitespace))
        {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            i += 1;
            continue;
        }
        if is_rule(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            out.push("#קו_מפריד".to_string());
            i += 1;
            continue;
        }
        if let Some((level, text)) = heading_line(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            let mut text = text;
            if let Some(rest) = strip_todo(&text) {
                ctx.drop_(DROPPED_TODO_KEYWORDS);
                text = rest;
            }
            if let Some(rest) = strip_priority(&text) {
                ctx.drop_(DROPPED_HEADING_PRIORITIES);
                text = rest;
            }
            if let Some((rest, _tags)) = strip_tags(&text) {
                ctx.drop_(DROPPED_HEADING_TAGS);
                text = rest;
            }
            let raw = ctx.raw_ksav(text.trim());
            let body = escape_marked(&raw);
            if level <= 6 {
                out.push(format!("#כותרת{level}[{body}]"));
            } else {
                out.push(format!("#כותרת(רמה: {level})[{body}]"));
            }
            i += 1;
            continue;
        }
        if let Some(row) = table_row(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            if row
                .chars()
                .all(|c| c.is_whitespace() || c == '|' || c == '+' || c == '-')
            {
                table.1 = true;
                ctx.drop_(DROPPED_TABLE_HEADER_RULES);
                i += 1;
                continue;
            }
            let cells: Vec<String> = table_cells(&row)
                .into_iter()
                .map(|c| {
                    let raw = ctx.raw_ksav(c.trim());
                    escape_marked(&raw)
                })
                .collect();
            table.0.push(cells);
            i += 1;
            continue;
        }
        if let Some((indent, ordered, text, number)) = list_item_of(&line) {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_table(&mut table, &mut out);
            if !list.0.is_empty() && list.1 != ordered {
                flush_list(&mut list, &mut out);
            }
            if !list.0.is_empty() && indent > list.2 {
                ctx.drop_(DROPPED_NESTED_LIST_LEVELS);
            }
            if list.0.is_empty() {
                list.2 = indent;
                list.3 = number;
            }
            list.1 = ordered;
            if text.contains(" :: ") {
                ctx.drop_(DROPPED_DEFINITION_LISTS);
            }
            let raw = ctx.raw_ksav(&text);
            list.0.push(escape_marked(&raw));
            i += 1;
            continue;
        }
        if trimmed.starts_with("#+") {
            flush_para(&mut para, &mut out, &mut ctx);
            ctx.drop_(DROPPED_KEYWORD_LINES);
            i += 1;
            continue;
        }
        if line.trim().is_empty() {
            flush_para(&mut para, &mut out, &mut ctx);
            flush_list(&mut list, &mut out);
            flush_table(&mut table, &mut out);
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            i += 1;
            continue;
        }
        flush_list(&mut list, &mut out);
        flush_table(&mut table, &mut out);
        para.push(line);
        i += 1;
    }
    flush_para(&mut para, &mut out, &mut ctx);
    flush_list(&mut list, &mut out);
    flush_table(&mut table, &mut out);

    // An uncited definition is still the writer's prose, and stays.
    let mut labels: Vec<String> = ctx.footnotes.keys().cloned().collect();
    labels.sort();
    for label in labels {
        if ctx.cited.contains(&label) {
            continue;
        }
        ctx.resolving.push(label.clone());
        let body = ctx
            .footnotes
            .get(&label)
            .cloned()
            .map(|lines| ctx.definition_body(&lines))
            .unwrap_or_default();
        ctx.resolving.pop();
        out.push(escape_marked(&format!("\u{0}#הערה[\u{0}{body}\u{0}]\u{0}")));
    }

    let body = out.join("\n\n");
    let collapsed = collapse_blank_runs(&body);
    let body = collapsed.trim().to_string();
    let body = format!("{body}\n");
    let dir = if crate::docmodel::mostly_hebrew(&body) {
        "rtl"
    } else {
        "ltr"
    };
    json!({ "body": body, "dir": dir, "dropped": ctx.dropped })
}

fn collapse_blank_runs(s: &str) -> String {
    let mut out = String::new();
    let mut newlines = 0usize;
    for c in s.chars() {
        if c == '\n' {
            newlines += 1;
            if newlines >= 3 {
                continue;
            }
        } else {
            newlines = 0;
        }
        out.push(c);
    }
    out
}

fn non_blank_cites(lines: &[String], at: usize, label: &str) -> bool {
    let cite = format!("[fn:{label}");
    let mut k = at;
    while k < lines.len() && lines[k].trim().is_empty() {
        k += 1;
    }
    while k < lines.len() {
        let l = &lines[k];
        if l.trim().is_empty() {
            return false;
        }
        // The label has to end after `[fn:` (then `]` or `:`), not continue:
        // `contains("[fn:1")` matched `[fn:10]` and ended note 1 at a block that
        // only cited note 10.
        let bytes = l.as_bytes();
        let mut from = 0usize;
        while let Some(off) = l[from..].find(&cite) {
            let end = from + off + cite.len();
            if matches!(bytes.get(end), Some(b']') | Some(b':')) {
                return true;
            }
            from = end;
        }
        k += 1;
    }
    false
}

fn begin_block(line: &str) -> Option<String> {
    let t = line.trim_start();
    let rest = t.strip_prefix("#+begin_")?;
    let kind: String = rest
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    if kind.is_empty() {
        None
    } else {
        Some(kind.to_lowercase())
    }
}

fn keyword_line(line: &str) -> Option<(String, String)> {
    let t = line.trim_start();
    let rest = t.strip_prefix("#+")?;
    let end = rest.find(':')?;
    let key = &rest[..end];
    if key.is_empty() || key.contains(char::is_whitespace) {
        return None;
    }
    Some((key.to_string(), rest[end + 1..].trim_start().to_string()))
}

fn is_rule(line: &str) -> bool {
    let t = line.trim();
    t.len() >= 5 && t.chars().all(|c| c == '-')
}

fn heading_line(line: &str) -> Option<(usize, String)> {
    let stars = line.chars().take_while(|&c| c == '*').count();
    if stars == 0 {
        return None;
    }
    let rest = &line[stars..];
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    Some((stars, rest.trim_start().to_string()))
}

fn strip_todo(text: &str) -> Option<String> {
    for key in ["TODO", "DONE", "NEXT", "WAITING", "CANCELLED"] {
        if let Some(rest) = text.strip_prefix(key) {
            if rest.starts_with(char::is_whitespace) {
                return Some(rest.trim_start().to_string());
            }
        }
    }
    None
}

fn strip_priority(text: &str) -> Option<String> {
    let rest = text.strip_prefix("[#")?;
    let mut chars = rest.chars();
    let c = chars.next()?;
    if !c.is_ascii_alphanumeric() {
        return None;
    }
    let rest = &rest[1..];
    let rest = rest.strip_prefix(']')?;
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    Some(rest.trim_start().to_string())
}

fn strip_tags(text: &str) -> Option<(String, String)> {
    let t = text.trim_end();
    // The tags are the trailing word after the last whitespace: `כותרת :tag:`.
    // `rfind(':')` used to find the last colon of the tag group itself, so the
    // group began with that one colon and could never both start and end with
    // one — every heading's tags stayed in its text and none was reported.
    let sep = t.rfind(char::is_whitespace)?;
    let tag_body = t[sep..].trim_start();
    let before = t[..sep].trim_end();
    if before.is_empty() || tag_body.len() < 3 {
        return None;
    }
    if !tag_body.starts_with(':') || !tag_body.ends_with(':') {
        return None;
    }
    let inner = &tag_body[1..tag_body.len() - 1];
    if inner.is_empty()
        || !inner
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '@' | '#' | '%' | '_' | ':'))
    {
        return None;
    }
    Some((before.to_string(), tag_body.to_string()))
}

fn table_row(line: &str) -> Option<String> {
    let t = line.trim();
    if t.len() < 2 || !t.starts_with('|') || !t.ends_with('|') {
        return None;
    }
    Some(t[1..t.len() - 1].to_string())
}

/// A table row's cells, split on the bars Org does not escape. The Org export
/// writes a literal bar inside a cell as `\|`; splitting on every `|` cut that
/// cell in two and dropped the bar on every round trip.
fn table_cells(row: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut chars = row.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('|') => cell.push('|'),
                Some(other) => {
                    cell.push('\\');
                    cell.push(other);
                }
                None => cell.push('\\'),
            }
        } else if c == '|' {
            cells.push(std::mem::take(&mut cell));
        } else {
            cell.push(c);
        }
    }
    cells.push(cell);
    cells
}

// ---------------------------------------------------------------- request

/// `format`: `{from, to, text, markup?}` — a document converted to or from
/// another dialect.
///
/// `text` is the document as text for every pair but `docx` in, where it is
/// the `.docx` file's bytes in base64: the service is JSON and text, and a Word
/// document is a zip of binary.
pub fn format_request(input: &str) -> Reply {
    let v: Value = match serde_json::from_str(input) {
        Ok(v) => v,
        Err(e) => return Reply::fail(format!("malformed format request: {e}")),
    };
    let from = v.get("from").and_then(Value::as_str).unwrap_or("ksav");
    let to = v.get("to").and_then(Value::as_str).unwrap_or("ksav");
    let text = match v.get("text").and_then(Value::as_str) {
        Some(t) => t,
        None => return Reply::fail("malformed format request: text must be a string"),
    };
    // `#כלול` is expanded before any text writer walks the document, exactly as
    // it is before a layout and before the office writers read the model. The
    // parts travel on the request beside `text`; without this the command name
    // and its argument came out as prose while the chapter was dropped.
    let parts = crate::include::from_request(&v);
    let expand_text = |text: &str| -> (String, Vec<Warning>) {
        let expanded = crate::include::expand(text, &parts, crate::include::Limits::default());
        let warnings = expanded
            .problems
            .into_iter()
            .map(|detail| Warning {
                feature: "include".to_string(),
                detail,
            })
            .collect();
        (expanded.text, warnings)
    };
    match (from, to) {
        ("ksav", "markdown") => {
            let markup = v.get("markup").and_then(Value::as_bool).unwrap_or(true);
            let (source, mut warnings) = expand_text(text);
            let (out, more) = render(
                &source,
                if markup {
                    Dialect::Markdown
                } else {
                    Dialect::Plain
                },
            );
            warnings.extend(more);
            Reply::ok(json!({ "text": out, "warnings": warnings }))
        }
        ("ksav", "plaintext" | "plain") => {
            let (source, mut warnings) = expand_text(text);
            let (out, more) = render(&source, Dialect::Plain);
            warnings.extend(more);
            Reply::ok(json!({ "text": out, "warnings": warnings }))
        }
        ("ksav", "org") => {
            let (source, mut warnings) = expand_text(text);
            let (out, more) = render(&source, Dialect::Org);
            warnings.extend(more);
            Reply::ok(json!({ "text": out, "warnings": warnings }))
        }
        ("org", "ksav") => {
            let answer = from_org(text);
            let mut obj = answer.as_object().cloned().unwrap_or_default();
            let body = obj
                .remove("body")
                .and_then(|b| b.as_str().map(str::to_string))
                .unwrap_or_default();
            Reply::ok(json!({
                "body": body,
                "text": body,
                "dir": obj.remove("dir"),
                "dropped": obj.remove("dropped"),
            }))
        }
        ("docx", "ksav") => {
            let Some(bytes) = crate::assets::decode_payload(text) else {
                return Reply::fail(
                    "format: the Word document's bytes are not base64 this build can read",
                );
            };
            match crate::docx::import_docx(&bytes) {
                Ok(word) => {
                    let body = word.body;
                    let dir = if crate::docmodel::mostly_hebrew(&body) {
                        "rtl"
                    } else {
                        "ltr"
                    };
                    Reply::ok(json!({
                        "body": body.as_str(),
                        "text": body.as_str(),
                        "dir": dir,
                        "dropped": word.dropped,
                    }))
                }
                Err(why) => Reply::fail(format!("format: {why}")),
            }
        }
        (f, t) if f == t => Reply::ok(json!({ "text": text })),
        (f, t) => Reply::fail(format!("format: there is no conversion from {f} to {t}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(reply: Reply) -> Value {
        serde_json::from_str(&reply.json()).unwrap()
    }

    fn convert(from: &str, to: &str, text: &str) -> Value {
        value(format_request(
            &json!({"from": from, "to": to, "text": text}).to_string(),
        ))
    }

    #[test]
    fn markdown_writes_headings_emphasis_lists_and_notes() {
        let text =
            "#כותרת1[ראשון]\n\nטקסט #הדגשה[חשוב] ועוד #הערה[הערה].\n\n#רשימה(פריט[א], פריט[ב],)\n";
        let answer = convert("ksav", "markdown", text);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("# ראשון"), "{out}");
        assert!(out.contains("**חשוב**"), "{out}");
        assert!(out.contains("[^1]"), "{out}");
        assert!(out.contains("- א\n- ב\n"), "{out}");
        assert!(out.contains("[^1]: הערה"), "{out}");
    }

    /// Text sitting beside an item command in the same list argument is
    /// printed as part of that item. The export walked only the item's own
    /// body and dropped the words after it.
    #[test]
    fn list_export_keeps_words_beside_an_item_command() {
        let out = convert("ksav", "markdown", "#רשימה(פריט[א] ועוד)\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("ועוד"), "{out}");
        assert!(out.contains("א ועוד"), "{out}");
    }

    /// `#כלול` is a directive in the engine's text writers too, not a word the
    /// writer dropped into a sentence: the part was expanded, not printed as
    /// the command's own name and argument.
    #[test]
    fn an_included_part_is_expanded_in_every_text_export() {
        let text = "לפני\n\n#כלול(\"chapter\")\n\nאחרי";
        for to in ["markdown", "org", "plaintext"] {
            let answer = value(format_request(
                &json!({
                    "from": "ksav",
                    "to": to,
                    "text": text,
                    "parts": { "chapter": "תוכן הפרק" }
                })
                .to_string(),
            ));
            let out = answer["text"].as_str().unwrap();
            assert!(out.contains("תוכן הפרק"), "{to}: {out}");
            assert!(!out.contains("\"chapter\""), "{to}: {out}");
        }
        // The app sends the parts as `[{name, body}]`; the same expansion.
        let answer = value(format_request(
            &json!({
                "from": "ksav",
                "to": "markdown",
                "text": text,
                "parts": [{ "name": "chapter", "body": "תוכן הפרק" }]
            })
            .to_string(),
        ));
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("תוכן הפרק"), "{out}");
    }

    /// The Markdown/Org/plain export has to read a command by its role in
    /// *either* spelling. Every helper in this module asks `canonical_name`, and
    /// that resolver is the prelude's own pairing — the hand-written table it
    /// replaced named `#code_`, `#linebreak_` and `#hline` and knew nothing of
    /// the atoms, the definition pair, the verse pair or `#mono`, so an English
    /// document's atoms and definitions exported as raw prose (#486, swept).
    #[test]
    fn english_spellings_reach_the_same_export_roles_as_the_hebrew_ones() {
        // Emphasis through the English aliases, including `#mono`, which the
        // old table did not know at all.
        let text = "#bold[x] #italic[y] #mono[z]";
        let out = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("**x**"), "{out}");
        assert!(out.contains("*y*"), "{out}");
        assert!(out.contains("`z`"), "{out}");

        // Layout atoms: each keeps its dialect rather than falling through to
        // the generic branch and printing nothing.
        let atoms = "#hrule\n\n#blank()\n\n#pbreak #lbreak #cbreak #hspace #vspace(1em)";
        let out = convert("ksav", "markdown", atoms)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("---"), "{out}");
        assert!(out.contains("\\\n"), "{out}");

        // The definition pair and the verse pair are the two `pair_of` kinds:
        // both sides must be joined by the pair's own dialect, not by a space.
        let pairs = "#defitem[מונח][הסבר]\n\n#verse[פסוק][מקור]";
        let out = convert("ksav", "markdown", pairs)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("**מונח** — הסבר"), "{out}");
        assert!(out.contains("> מקור"), "{out}");
    }

    /// The dropped list is keyed by the Hebrew name and reached through the same
    /// resolver, so no second English-only list is needed.
    #[test]
    fn english_names_of_dropped_commands_drop_too() {
        let text = "לפני\n\n#endnotes()\n\n#toc()\n\n#anchor(\"a\")\n\nאחרי";
        let out = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(!out.contains("endnotes"), "{out}");
        assert!(!out.contains("toc"), "{out}");
        assert!(!out.contains("anchor"), "{out}");
        assert!(out.contains("לפני") && out.contains("אחרי"), "{out}");
    }

    /// A literal character that Markdown reads as markup must not become
    /// markup in the exported `.md`: `*b*` became italics, `[ ]` links and a
    /// line starting `- ` a list.
    #[test]
    fn markdown_export_escapes_markdown_syntax_in_prose() {
        let text = r#"טקסט \*כוכב\* \_קו\_ \[סוגר\] \$מטבע\$

\# לא כותרת

- פריט

1. ממוספר

> ציטוט
"#;
        let md = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        for needle in [
            r"\*כוכב\*",
            r"\_קו\_",
            r"\[סוגר\]",
            r"\$מטבע\$",
            r"\# לא כותרת",
            r"\- פריט",
            r"1\. ממוספר",
            r"\> ציטוט",
        ] {
            assert!(md.contains(needle), "{needle} was not escaped in: {md}");
        }
    }

    #[test]
    fn plaintext_keeps_the_words_and_drops_the_markup() {
        let text = "#כותרת1[ראשון]\n\nטקסט #הדגשה[חשוב] #הערה[הערה].\n";
        let answer = convert("ksav", "plaintext", text);
        let out = answer["text"].as_str().unwrap();
        assert!(!out.contains('#'), "{out}");
        assert!(!out.contains('*'), "{out}");
        assert!(out.contains("חשוב"), "{out}");
        assert!(out.contains("(הערה)"), "{out}");
    }

    #[test]
    fn org_round_trips_a_heading_emphasis_and_a_note() {
        let text = "#כותרת1[ראשון]\n\nטקסט #הדגשה[חשוב] #הערה[הערה].\n";
        let org = convert("ksav", "org", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("* ראשון"), "{org}");
        assert!(org.contains("*חשוב*"), "{org}");
        assert!(org.contains("[fn:1]"), "{org}");
        let back = convert("org", "ksav", &org);
        assert_eq!(back["ok"], true);
        let body = back["body"].as_str().unwrap();
        assert!(body.contains("#כותרת1[ראשון]"), "{body}");
        assert!(body.contains("#הדגשה[חשוב]"), "{body}");
        assert!(body.contains("#הערה[הערה]"), "{body}");
        assert_eq!(back["dir"], "rtl");
    }

    /// A note written at the start of a line becomes Org's inline form
    /// (`[fn::…]`), which needs no foot definition. Collecting it anyway wrote
    /// the note's prose twice: once inline and once as `[fn:1] …` below.
    #[test]
    fn an_org_note_at_the_start_of_a_line_is_not_also_a_definition() {
        let text = "#הערה[הערה אחת]\n\nטקסט #הערה[הערה שתיים]\n";
        let out = convert("ksav", "org", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("[fn::הערה אחת]"), "{out}");
        assert_eq!(out.matches("הערה אחת").count(), 1, "{out}");
        assert!(!out.contains("[fn:1] הערה אחת"), "{out}");
        assert!(out.contains("[fn:1]"), "{out}");
        assert!(out.contains("[fn:1] הערה שתיים"), "{out}");
    }

    /// Deeply nested commands must not recurse until the process stack is
    /// gone: a few thousand nested bold commands overflow the stack in every
    /// text export.
    #[test]
    fn deeply_nested_emphasis_exports_without_overflowing_the_stack() {
        let depth = 5000usize;
        let text = format!("{}טקסט{}", "#הדגשה[".repeat(depth), "]".repeat(depth));
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, &text);
            assert!(
                out["text"].as_str().unwrap_or("").contains("טקסט"),
                "{to}: {out}"
            );
        }
    }

    /// Ksav prose that happens to look like Org syntax has to come back as
    /// prose, not become a heading, comment, list, table or emphasis on the
    /// way through an Org file: the export escapes it and the reader reads it
    /// back.
    #[test]
    fn org_round_trip_keeps_prose_that_looks_like_org_syntax() {
        let cases: &[(&str, &str, &str)] = &[
            (r"\# comment line", "comment line", "#כותרת"),
            (r"\* heading line", "heading line", "#כותרת"),
            (r"\- item line", "item line", "#רשימה"),
            ("1. numbered line", "numbered line", "#ממוספרת"),
            ("| a | b |", "a", "#טבלה"),
            ("-----", "-----", "#קו_מפריד"),
            (r"\#+KEY: v", "KEY", "TITLE"),
            (r"a \*b\* c", "b", "#הדגשה"),
            ("a /b/ c", "b", "#נטוי"),
            (r"a \+b\+ c", "b", "#קו_חוצה"),
            ("a =b= c", "b", "#קוד"),
            ("a ~b~ c", "b", "#קוד"),
            (r"a \_b\_ c", "b", "#קו_חתון"),
            (r"\[fn:1\]", "fn:1", "#הערה"),
        ];
        for (source, word, forbidden) in cases {
            let org = convert("ksav", "org", source)["text"]
                .as_str()
                .unwrap()
                .to_string();
            let back = convert("org", "ksav", &org)["body"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(back.contains(word), "{source:?} -> {org:?} -> {back:?}");
            assert!(
                !back.contains(forbidden),
                "{source:?} turned into {forbidden}: {org:?} -> {back:?}"
            );
            let again = convert("ksav", "org", &back)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert_eq!(
                org, again,
                "the Org export grew on a second pass for {source:?}"
            );
        }
    }

    /// The review's characters — `*`, `_`, `[`, `]`, a leading `#`, `- `,
    /// `1.` and `|` — inside Hebrew prose must survive an Org round trip as
    /// prose rather than becoming a heading, a list, a table or emphasis, and
    /// the export has to settle on a second pass (the escaped `.` of `1.` used
    /// to come back as a literal backslash and grow on every trip).
    #[test]
    fn org_round_trip_keeps_every_listed_character_as_hebrew_prose() {
        let cases: &[(&str, &str, &str)] = &[
            (r"טקסט \*כוכב\* כאן", r"\*כוכב\*", "כוכב"),
            (r"קו \_תחתון\_ כאן", r"\_תחתון\_", "תחתון"),
            (r"סוגר \[כאן\] ועוד", r"\[כאן\]", "כאן"),
            ("# שלום לא כותרת", r"\# שלום לא כותרת", "שלום לא כותרת"),
            ("- שלום לא פריט", r"\- שלום לא פריט", "שלום לא פריט"),
            ("1. שלום לא רשימה", r"1\. שלום לא רשימה", "שלום לא רשימה"),
            ("1) שלום לא רשימה", r"1\) שלום לא רשימה", "שלום לא רשימה"),
            ("| שלום | לא | טבלה |", r"\| שלום \| לא \| טבלה \|", "שלום"),
        ];
        for (source, escaped, word) in cases {
            let org = convert("ksav", "org", source)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(
                org.contains(escaped),
                "{source:?} wrote {org:?}, which is missing {escaped:?}"
            );
            let back = convert("org", "ksav", &org)["body"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(back.contains(word), "{source:?} -> {org:?} -> {back:?}");
            for command in ["#כותרת", "#רשימה", "#ממוספרת", "#טבלה"] {
                assert!(
                    !back.contains(command),
                    "{source:?} turned into {command}: {org:?} -> {back:?}"
                );
            }
            let again = convert("ksav", "org", &back)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert_eq!(org, again, "the Org export did not settle for {source:?}");
        }
    }

    /// A literal `|` in Markdown prose must not be written raw: a table row
    /// beside a delimiter row or a cell bar in the file would become structure.
    /// Equals is escaped too because the Markdown writer spells its mark
    /// emphasis with `==`.
    #[test]
    fn markdown_export_escapes_bars_and_equals_in_hebrew_prose() {
        let md = convert("ksav", "markdown", "עברית | עמודה | ושווה = סימן =\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.contains(r"\|"), "{md}");
        assert!(md.contains(r"\="), "{md}");
        let table = convert("ksav", "markdown", "#טבלה(עמודות: 2, [א | ב], [ג],)")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(table.contains(r"א \| ב"), "{table}");
        assert!(!table.contains(r"א \\|"), "{table}");
    }

    /// Code and example blocks are literal text. Running the prose reader over
    /// them resolved a `[fn:1]` that was only source code and marked the real
    /// definition as cited, so the note disappeared from the imported document.
    #[test]
    fn a_footnote_marker_inside_a_code_block_is_not_a_citation() {
        let org = "#+begin_src\n[fn:1]\n#+end_src\n\nbody[fn:1]\n\n[fn:1] note\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains(r"#קוד[\[fn:1\]]"), "{body}");
        assert!(body.contains("#הערה[note]"), "{body}");
        assert!(body.contains("body#הערה[note]"), "{body}");
    }

    /// An unterminated property drawer is malformed, but the words after it
    /// are still the writer's. The old skip ran to end of file and deleted all
    /// of them.
    #[test]
    fn an_unterminated_property_drawer_does_not_swallow_the_rest_of_the_file() {
        let answer = convert("org", "ksav", ":PROPERTIES:\n:x: 1\ntext after\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("text after"), "{body}");
        let valid = convert("org", "ksav", ":PROPERTIES:\n:x: 1\n:END:\n\n* ראשון\n");
        let kept = valid["body"].as_str().unwrap();
        assert!(kept.contains("#כותרת1[ראשון]"), "{kept}");
        assert!(!kept.contains(":x:"), "{kept}");
        let dropped = valid["dropped"].as_array().unwrap();
        assert!(
            dropped.iter().any(|d| d == "property drawers"),
            "{dropped:?}"
        );
    }

    #[test]
    fn org_import_ignores_a_byte_order_mark() {
        let heading = convert("org", "ksav", "\u{feff}* ראשון\n\nטקסט\n");
        let body = heading["body"].as_str().unwrap();
        assert!(body.contains("#כותרת1[ראשון]"), "{body}");
        assert!(!body.contains('\u{feff}'), "{body}");
        let title = convert("org", "ksav", "\u{feff}#+TITLE: שער\n\nטקסט\n");
        let body = title["body"].as_str().unwrap();
        assert!(body.contains("#שער[שער]"), "{body}");
        assert!(!body.contains("TITLE"), "{body}");
    }

    #[test]
    fn org_import_reads_a_footnote_definition_and_citation() {
        let org = "* Siman\n\nText[fn:1] more.\n\n[fn:1] The note.\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("#כותרת1[Siman]"), "{body}");
        assert!(body.contains("#הערה[The note.]"), "{body}");
        assert_eq!(answer["dir"], "ltr");
    }

    #[test]
    fn a_deferred_note_exports_as_the_note_it_stands_for() {
        let text = "לפני #הערה_בשם(\"א\") ואחרי\n\n#גוף_הערה(\"א\")[הערה שלי]";
        let out = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("[^1]"), "{out}");
        assert!(out.contains("[^1]: הערה שלי"), "{out}");
        assert!(!out.contains("גוף_הערה"), "{out}");
    }

    /// Deferred notes nest without a cap (#484). Twelve deep — past the old
    /// silent cut at 8 — and the innermost word is in the exported file.
    #[test]
    fn deferred_notes_export_twelve_deep() {
        let mut text = String::from("לפני #הערה_בשם(\"1\") ואחרי\n\n");
        for i in 1..=12 {
            let inner = if i == 12 {
                "עומק".to_string()
            } else {
                format!("פנים#הערה_בשם(\"{}\")", i + 1)
            };
            text.push_str(&format!("#גוף_הערה(\"{i}\")[{inner}]\n"));
        }
        let answer = convert("ksav", "markdown", &text);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("עומק"), "{out}");
        assert!(
            !out.contains("גוף_הערה") && !out.contains("בשם"),
            "a deferred marker survived the export: {out}"
        );
        let warnings = answer["warnings"].as_array().unwrap();
        assert!(
            !warnings.iter().any(|w| w["feature"] == DEFERRED_CYCLE),
            "{warnings:?}"
        );
    }

    /// A deferred body that refers back to itself is refused by name: the
    /// export says which note was dropped rather than cutting it silently at a
    /// depth nobody can see (#484).
    #[test]
    fn a_deferred_note_cycle_is_reported_by_name() {
        let text = "לפני #הערה_בשם(\"א\") ואחרי\n\n#גוף_הערה(\"א\")[עצמי#הערה_בשם(\"א\")]";
        let answer = convert("ksav", "markdown", text);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("לפני"), "{out}");
        assert!(out.contains("ואחרי"), "{out}");
        let warnings = answer["warnings"].as_array().unwrap();
        assert!(
            warnings
                .iter()
                .any(|w| w["feature"] == DEFERRED_CYCLE && w["detail"] == "א"),
            "the cycle was not named: {warnings:?}"
        );
    }

    /// A deferred marker inside a deferred body keeps its own layout kind when
    /// the export expands it (`#485`'s class: a rebuild from the default note).
    #[test]
    fn a_nested_deferred_marker_keeps_its_layout_kind() {
        let text = "לפני #הערה_בשם(\"א\")\n\n#גוף_הערה(\"א\")[ראשית #הערה_בשם(\"ב\", סוג: הערה_ב)]\n\n#גוף_הערה(\"ב\")[גוף ב]";
        let (out, _) = resolve_deferred(text);
        assert!(out.contains("#הערה_ב[גוף ב]"), "{out}");
        assert!(!out.contains("#הערה[גוף ב]"), "{out}");
    }

    /// A block that cites `[fn:10]` does not cite `[fn:1]`, so it stays part of
    /// note 1's definition. `contains("[fn:1")` read the prefix as a citation.
    /// Org's paired delimiters hug their content and the content holds no
    /// delimiter of its own, so an internal slash or star that is not a legal
    /// close does not pair with a later one.
    #[test]
    fn org_import_does_not_pair_emphasis_across_an_inner_delimiter() {
        let answer = convert("org", "ksav", " path /foo/bar/ and *a*b*\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("/foo/bar/"), "{body}");
        assert!(!body.contains("#נטוי["), "{body}");
        assert!(!body.contains("#הדגשה["), "{body}");
        // Ordinary emphasis is unchanged.
        let good = convert("org", "ksav", "טקסט /נטוי/ ו-*חזק*\n");
        let good = good["body"].as_str().unwrap();
        assert!(good.contains("#נטוי[נטוי]"), "{good}");
        assert!(good.contains("#הדגשה[חזק]"), "{good}");
    }

    #[test]
    fn a_citation_of_a_longer_label_does_not_end_another_note() {
        let org = "* Siman\n\nText[fn:1]\n\n[fn:1] first line\n\nOther[fn:10]\n\n[fn:10] tenth\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        assert!(
            body.contains("#הערה[first line\n\nOther#הערה[tenth]]"),
            "{body}"
        );
    }

    /// Org's heading tags (`* כותרת :tag:other:`) are Emacs bookkeeping, not
    /// part of the heading. `strip_tags` searched backwards for the last colon,
    /// which is the tag group's own closing one, so it never matched and every
    /// tag was imported as prose in the heading.
    #[test]
    fn org_import_strips_heading_tags_and_says_so() {
        let answer = convert("org", "ksav", "* Siman :torah:chiddush:\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("#כותרת1[Siman]"), "{body}");
        assert!(!body.contains(":torah"), "{body}");
        let dropped = answer["dropped"].as_array().unwrap();
        assert!(dropped.iter().any(|d| d == "heading tags"), "{dropped:?}");
        // A colon inside the heading is prose, not a tag.
        let plain = convert("org", "ksav", "* פרק א: מבוא\n");
        assert!(
            plain["body"]
                .as_str()
                .unwrap()
                .contains("#כותרת1[פרק א: מבוא]"),
            "{plain}"
        );
    }

    /// What follows a footnote marker stays in the sentence.
    ///
    /// `[fn:` is four characters and the port counted it as five, so the
    /// character after every `[fn:1]` citation — a space, usually — was eaten,
    /// and a line that ended in one indexed past the end of the line.
    #[test]
    fn org_import_keeps_the_character_after_a_footnote_marker() {
        let org = "* Siman\n\nText[fn:1] more.\n\n[fn:1] The note.\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("#הערה[The note.] more."), "{body}");
        let inline = convert("org", "ksav", "א[fn:x: note]ב");
        let body = inline["body"].as_str().unwrap();
        assert!(body.contains("#הערה[note]ב"), "{body}");
        // The whitespace after the label's colon is optional, as it was in the
        // view's `NAMED_INLINE` (`:\s*`).
        let tight = convert("org", "ksav", "א[fn:y:tight]ב");
        let body = tight["body"].as_str().unwrap();
        assert!(body.contains("#הערה[tight]ב"), "{body}");
    }

    /// Org marks a table's header row with a rule after it. The rule is
    /// reported as dropped, but the header cells it marked are still header
    /// cells and have to keep their command.
    #[test]
    fn an_org_table_header_row_keeps_its_header_cells() {
        let org = "| a | b |\n|---+---|\n| c | d |\n";
        let body = convert("org", "ksav", org)["body"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(body.contains("כותרת_תא[a]"), "{body}");
        assert!(body.contains("כותרת_תא[b]"), "{body}");
        assert!(body.contains("תא[c]") && body.contains("תא[d]"), "{body}");
        assert!(!body.contains("כותרת_תא[c]"), "{body}");
    }

    /// A multi-line note that stands at the start of a line is written as a
    /// numbered `[fn:1]` reference there with its definition at the foot. The
    /// reader took that bare reference line for an empty definition and ate
    /// the paragraph after it, losing the body and the real definition.
    #[test]
    fn a_multiline_note_at_line_start_round_trips_through_org() {
        let source = "#הערה[ערה\nממשיכה]\n\nגוף\n";
        let org = convert("ksav", "org", source)["text"]
            .as_str()
            .unwrap()
            .to_string();
        let back = convert("org", "ksav", &org);
        let body = back["body"].as_str().unwrap();
        assert!(body.contains("ערה"), "{body}");
        assert!(body.contains("ממשיכה"), "{body}");
        assert!(body.contains("גוף"), "{body}");
        assert_eq!(body.matches("#הערה[ערה ממשיכה]").count(), 1, "{body}");
    }

    /// A value out of the Org file never becomes live markup on the way in.
    ///
    /// The importer wraps converted text in `#שער[…]`, `#הערה[…]`,
    /// `#ציטוט[…]` and the rest (prohibition: issue 50), and every one of those
    /// bodies is `escape::content`'s output — this is the test that claim
    /// rests on, and the fence's exemption for this file rests on the test.
    #[test]
    fn org_import_escapes_the_markup_a_document_contains() {
        let org = "#+TITLE: a]#evil[\n\n#+begin_quote\nb]#evil[\n#+end_quote\n\nText[fn:1]\n\n[fn:1] c]#evil[\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        assert!(!body.contains("]#evil["), "{body}");
        assert!(body.contains(r"a\]\#evil\["), "{body}");
        assert!(body.contains(r"b\]\#evil\["), "{body}");
        assert!(body.contains(r"c\]\#evil\["), "{body}");
    }

    #[test]
    fn docx_is_read_here_and_unknown_pairs_are_refused() {
        use base64::Engine as _;
        let xml = "<w:document><w:body><w:p><w:r><w:t>שלום</w:t></w:r></w:p></w:body></w:document>";
        let zip = crate::docx::tests::stored_zip(&[("word/document.xml", xml)]);
        let text = base64::engine::general_purpose::STANDARD.encode(zip);
        let answer = convert("docx", "ksav", &text);
        assert_eq!(answer["ok"], true, "{answer}");
        assert_eq!(answer["body"], "שלום\n");
        assert_eq!(answer["dir"], "rtl");
        // Not a zip at all, and not base64 at all: both refusals have a sentence.
        assert_eq!(
            convert("docx", "ksav", "").get("ok"),
            Some(&Value::Bool(false))
        );
        let bad = convert("docx", "ksav", "not base64!");
        assert_eq!(bad["ok"], false);
        assert!(
            bad["error"].as_str().unwrap_or("").contains("base64"),
            "{bad}"
        );
        let answer = convert("markdown", "org", "x");
        assert_eq!(answer["ok"], false);
    }

    /// A setting, a channel declaration, a region and a chunk anchor print
    /// nothing. The export dropped the twelve settings it named and let the
    /// rest fall through to the generic branch, which walked their arguments —
    /// so `#הגדרות_אות(גודל: 12)` became ``גודל: 12`` in the .md file, and a
    /// channel declaration wrote its quoted name and options into the text.
    #[test]
    fn settings_and_declarations_do_not_write_their_arguments_as_prose() {
        let text = "#הגדרות_אות(גודל: 12)\n\n#הגדרות_כותרת2(גודל: 14)\n\n#image_config(רוחב: 5)\n\n#ערוץ(\"צד\", מיקום: \"צד\")\n\n#אזור(\"תחתית\")\n\n#עוגן(\"א\")\n\nטקסט #הדגשה[חשוב].\n";
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("טקסט"), "{to}: {out}");
            assert!(out.contains("חשוב"), "{to}: {out}");
            assert!(!out.contains("גודל"), "{to}: {out}");
            assert!(!out.contains("רוחב"), "{to}: {out}");
            assert!(!out.contains("מיקום"), "{to}: {out}");
            assert!(!out.contains("תחתית"), "{to}: {out}");
            assert!(!out.contains("#ערוץ"), "{to}: {out}");
        }
    }

    /// A parallel text is two sides no plain-text format can set side by side.
    /// The generic branch walked the call's arguments and wrote the other
    /// document's quoted name into the text as a paragraph of its own; the two
    /// bodies joined with a space carried no sign one was a separate side.
    #[test]
    fn a_parallel_text_keeps_both_sides_and_never_prints_the_file_name() {
        let two = "#מקביל([צד שמאל], [צד ימין])\n";
        let answer = convert("ksav", "markdown", two);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("צד שמאל"), "{out}");
        assert!(out.contains("צד ימין"), "{out}");
        assert!(out.find("צד שמאל") < out.find("צד ימין"), "{out}");
        let warnings = answer["warnings"].as_array().unwrap();
        assert!(
            warnings.iter().any(|w| w["feature"] == "parallel text"),
            "{warnings:?}"
        );
        let named = convert("ksav", "markdown", "#מקביל(\"other.ksav\")\n\nשלום\n");
        let out = named["text"].as_str().unwrap();
        assert!(out.contains("שלום"), "{out}");
        assert!(!out.contains("other.ksav"), "{out}");
    }

    /// `#קו_תחתון`, `#עילי`, `#תחתי` and `#רברבתי` had no entry in the mark
    /// table, so they fell through to the generic container branch and their
    /// words came out unmarked in every plain-text format. Markdown has no
    /// underline, so it keeps the words and says so.
    #[test]
    fn underline_and_the_other_marks_reach_the_dialects_that_have_them() {
        let org = convert("ksav", "org", "טקסט #קו_תחתון[חשוב] #עילי[א] #תחתי[ב]\n");
        let out = org["text"].as_str().unwrap();
        assert!(out.contains("_חשוב_"), "{out}");
        assert!(out.contains("^{א}"), "{out}");
        assert!(out.contains("_{ב}"), "{out}");

        let md = convert("ksav", "markdown", "טקסט #קו_תחתון[חשוב]\n");
        let out = md["text"].as_str().unwrap();
        assert!(out.contains("חשוב"), "{out}");
        let warnings = md["warnings"].as_array().unwrap();
        assert!(
            warnings.iter().any(|w| w["feature"] == "underline"),
            "{warnings:?}"
        );
        // The English spelling of the command reaches the same table.
        let en = convert("ksav", "org", "#uline[ג]\n");
        assert!(en["text"].as_str().unwrap().contains("_ג_"), "{en}");
    }

    /// A nested list arrived as its parent item's text with a newline in it,
    /// and was written out flush left: every nested item became a sibling.
    #[test]
    fn a_nested_list_keeps_its_indentation() {
        let text = "#רשימה(פריט[חיצוני #רשימה(פריט[פנימי],)], פריט[שני],)\n";
        for to in ["markdown", "org"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(
                out.contains("  - פנימי") || out.contains("  * פנימי"),
                "{to}: {out}"
            );
            assert!(out.contains("שני"), "{to}: {out}");
        }
    }

    /// `#טבלה(עמודות: 2, [א], [ב])` writes its cells as bare content blocks.
    /// The export looked for `תא[…]` children and the table's trailing bodies,
    /// found neither, and returned nothing — the whole table was lost.
    #[test]
    fn a_table_of_bare_content_block_cells_is_exported() {
        let text = "#טבלה(עמודות: 2, [א], [ב], [ג], [ד])\n";
        let answer = convert("ksav", "markdown", text);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("| א | ב |"), "{out}");
        assert!(out.contains("| ג | ד |"), "{out}");
        let plain = convert("ksav", "plaintext", text);
        let out = plain["text"].as_str().unwrap();
        assert!(out.contains("א\tב"), "{out}");
        assert!(out.contains("ג\tד"), "{out}");
    }

    /// A merged cell occupies more than one column. Slicing the flat cell
    /// list by the column count ignored its span, so the cells after the merge
    /// slid into the wrong rows in the text exports.
    #[test]
    fn a_merged_table_cell_keeps_the_rest_of_the_grid_in_its_rows() {
        let text = "#טבלה(עמודות: 3, תא[א], מיזוג(2)[ב], תא[ג], תא[ד], תא[ה],)
";
        let answer = convert("ksav", "markdown", text);
        let out = answer["text"].as_str().unwrap();
        let rows: Vec<&str> = out
            .lines()
            .filter(|l| l.starts_with("| ") && !l.starts_with("| ---"))
            .collect();
        assert_eq!(rows.len(), 2, "{out}");
        assert!(rows[0].contains("א") && rows[0].contains("ב"), "{out}");
        assert!(!rows[0].contains("ג"), "{out}");
        assert!(
            rows[1].contains("ג") && rows[1].contains("ד") && rows[1].contains("ה"),
            "{out}"
        );
    }

    /// The caption is the only text a picture prints, and the text writers
    /// used to write the picture and drop its `כיתוב:` silently.
    #[test]
    fn a_captioned_picture_keeps_its_caption_in_text_exports() {
        let text = "#תמונה(\"diagram.png\", כיתוב: [תרשים של הכל])\n";
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("diagram.png"), "{to}: {out}");
            assert!(
                out.contains("תרשים של הכל"),
                "{to}: the caption was lost: {out}"
            );
        }
    }

    /// A table's track list was counted with the whole document's scan facts
    /// applied to the slice offsets; a comment at the start of the document
    /// covering those small offsets swallowed the list and a three-column
    /// table exported as one column.
    #[test]
    fn a_track_list_after_a_leading_comment_keeps_its_columns() {
        let comment = format!(
            "// {}
",
            "א".repeat(40)
        );
        let text = format!(
            "{comment}#טבלה(עמודות: (1fr, 1fr, 1fr), תא[א], תא[ב], תא[ג], תא[ד], תא[ה], תא[ו])
"
        );
        let out = convert("ksav", "markdown", &text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("| --- | --- | --- |"), "{out}");
        let rows: Vec<&str> = out.lines().filter(|l| l.starts_with("| ")).collect();
        assert_eq!(rows.len(), 3, "{out}");
    }

    /// A numbered list that starts at 3 was renumbered from 1 on export.
    #[test]
    fn a_numbered_list_keeps_its_start() {
        let text = "#ממוספרת(התחלה: 3, פריט[א], פריט[ב])\n";
        let out = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("3. א"), "{out}");
        assert!(out.contains("4. ב"), "{out}");
    }

    /// The cross-reference's target name was dropped with the number it prints:
    /// `#הפניה("א")` exported as bare `(§)`, with nothing to say which note it
    /// pointed at.
    #[test]
    fn a_reference_keeps_the_name_it_points_at() {
        let out = convert("ksav", "markdown", "ראו #הפניה(\"הערה א\")\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("(§ הערה א)"), "{out}");
    }

    #[test]
    fn the_formats_direction_is_the_direction_services_answer() {
        // Decision 2 of #442's view report: the two mostly-Hebrew rules were
        // collapsed into one, so an English document made of structure cannot
        // open LTR by one service and RTL by the other any more.
        let org = "* Eggs\n** Milk\n** Tea\n| A | B |\n|---+---|\n| C | D |\n";
        let answer = convert("org", "ksav", org);
        let body = answer["body"].as_str().unwrap();
        let asked = value(crate::docmodel::direction_request(
            &json!({ "text": body }).to_string(),
        ));
        assert_eq!(asked["dir"], "ltr", "{body}");
        assert_eq!(answer["dir"], asked["dir"], "{body}");
    }

    /// A list inside a footnote definition is wrapped with the note and then
    /// escaped; its own item markup was not marked as markup, so `פריט[` came
    /// back as `פריט\[` and the list was lost.
    #[test]
    fn a_list_inside_an_org_footnote_keeps_its_item_markup() {
        let org = "* ראשון\n\nטקסט[fn:1]\n\n[fn:1] פסקה ראשונה\n\n- אחד\n- שניים\n";
        let body = convert("org", "ksav", org)["body"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(body.contains("#הערה["), "{body}");
        assert!(body.contains("#רשימה("), "{body}");
        assert!(body.contains("פריט[אחד]"), "{body}");
        assert!(body.contains("פריט[שניים]"), "{body}");
        assert!(!body.contains("פריט\\["), "{body}");
    }

    /// A list inside an Org footnote mixes bullets and numbers like any
    /// other. The footnote reader kept one kind per run and let the last item
    /// decide it, so a bulleted list that was followed by a numbered one
    /// came back entirely numbered, and a numbered list lost its start.
    #[test]
    fn an_org_footnote_keeps_mixed_list_kinds_and_a_starting_number() {
        let org =
            "* ראשון\n\nטקסט[fn:1]\n\n[fn:1] פסקה ראשונה\n\n- אחד\n- שניים\n3. שלישי\n4. רביעי\n";
        let body = convert("org", "ksav", org)["body"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            body.contains("#רשימה(\n  פריט[אחד],\n  פריט[שניים],\n)"),
            "{body}"
        );
        assert!(
            body.contains("#ממוספרת(\n  התחלה: 3,\n  פריט[שלישי],\n  פריט[רביעי],\n)"),
            "{body}"
        );
    }

    /// The Org export writes a bar inside a table cell as `\|`. The reader
    /// split on every bar, so the cell broke in two and the bar vanished.
    #[test]
    fn a_table_cell_holding_a_pipe_survives_the_org_round_trip() {
        let text = "#טבלה(עמודות: 2, תא[א | ב], תא[ג])\n";
        let org = convert("ksav", "org", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("א \\| ב"), "{org}");
        let body = convert("org", "ksav", &org)["body"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(body.contains("א | ב"), "{body}");
        assert!(body.contains("ג"), "{body}");
        // Plain text has no markup to escape, so the bar needs no backslash.
        let plain = convert("ksav", "plaintext", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(plain.contains("א | ב"), "{plain}");
        assert!(!plain.contains("\\|"), "{plain}");
    }

    /// A paragraph break was a call with no body and no table entry, so it
    /// vanished from every text export. A counter and a named note reference
    /// printed their quoted arguments as prose.
    #[test]
    fn a_paragraph_break_survives_and_a_named_number_never_prints_its_quotes() {
        let text = "פסקה א#מעבר_פסקה\n\nפסקה ב\n\n#מונה(\"א\") #הפניה_להערה(\"הערה\")\n";
        for to in ["markdown", "org", "plaintext"] {
            let answer = convert("ksav", to, text);
            let out = answer["text"].as_str().unwrap();
            assert!(out.contains("פסקה א"), "{to}: {out}");
            assert!(out.contains("פסקה ב"), "{to}: {out}");
            assert!(out.contains("א"), "{to}: {out}");
            assert!(out.contains("הערה"), "{to}: {out}");
            assert!(!out.contains("\"א\""), "{to}: {out}");
            assert!(!out.contains("\"הערה\""), "{to}: {out}");
            let warnings = answer["warnings"].as_array().unwrap();
            assert!(
                warnings.iter().any(|w| w["feature"] == "counter"),
                "{to}: {warnings:?}"
            );
            assert!(
                warnings.iter().any(|w| w["feature"] == "note reference"),
                "{to}: {warnings:?}"
            );
        }
    }

    /// Every English spelling the prelude defines is a command in the model's
    /// own alias table, and the text exports used a shorter hand-written one.
    /// `#vspace(מידה: 1em)` wrote `מידה: 1em` as prose, `#deflist` printed its
    /// commas, `#verse` lost its two halves and `#xref` lost the name it
    /// points at. Nothing here may leave an argument or a command behind.
    #[test]
    fn english_command_spellings_export_as_the_commands_they_name() {
        let text = "\
#pbreak

#hrule

טקסט #mono[קוד] #strong[חזק] #emph[נטוי] #uline[קו] #sup[עילי] #sub_[תחתי] #scaps[רבתי] #xref(\"הערה א\")

#vspace(מידה: 1em)

#hspace(מידה: 1em)

#blockquote[ציטוט באנגלית]

#deflist(
  הגדרה[מונח][הסבר],
)

#verse[מקור][פסוק]
";
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            for word in [
                "קוד",
                "חזק",
                "נטוי",
                "קו",
                "עילי",
                "תחתי",
                "רבתי",
                "הערה א",
                "ציטוט באנגלית",
                "מונח",
                "הסבר",
                "פסוק",
                "מקור",
            ] {
                assert!(out.contains(word), "{to}: {word} missing in {out}");
            }
            assert!(!out.contains("מידה"), "{to}: {out}");
            for command in ["#vspace", "#hspace", "#deflist", "#verse", "#xref", "#mono"] {
                assert!(!out.contains(command), "{to}: {command} left in {out}");
            }
        }
        let md = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.contains("**מונח** — הסבר"), "{md}");
        let org = convert("ksav", "org", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("- מונח :: הסבר"), "{org}");
    }

    /// The export path reads the scan in bytes while the document carries
    /// Hebrew+nikud and an astral character (#443): a range read as bytes
    /// would slice the emoji in half or land on the wrong markup.
    #[test]
    fn hebrew_nikud_and_astral_text_renders_its_markup_whole() {
        let text = "😀 לִפְנֵי #הדגשה[חָשׁוּב] וְ#הערה_בשם(\"א\") אַחַר\n\n#גוף_הערה(\"א\")[הֶעָרָה 😀]";
        let answer = convert("ksav", "markdown", text);
        let out = answer["text"].as_str().unwrap();
        assert!(out.contains("**חָשׁוּב**"), "{out}");
        assert!(out.contains("הֶעָרָה 😀"), "{out}");
        assert!(!out.contains("גוף_הערה"), "{out}");
    }
    /// Notes on notes on notes export to depth four in every text dialect:
    /// Markdown and Org each keep a footnote for every level, plain text
    /// keeps every word.
    #[test]
    fn notes_four_deep_keep_every_level_in_markdown_org_and_plain() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2 #הערה[רמה3 #הערה[רמה4]]]] סוף.\n";
        for to in ["markdown", "org", "plaintext"] {
            let answer = convert("ksav", to, body);
            let out = answer["text"].as_str().unwrap();
            for word in ["רמה1", "רמה2", "רמה3", "רמה4"] {
                assert!(out.contains(word), "{to}: {word} missing: {out}");
            }
            if to == "markdown" {
                for marker in ["[^1]", "[^2]", "[^3]", "[^4]"] {
                    assert!(out.contains(marker), "markdown: {marker} missing: {out}");
                }
            }
            if to == "org" {
                // Org writes each level as a footnote definition at the end,
                // and each definition cites the one inside it, so the chain
                // from the body reaches every level.
                let mut defs: std::collections::HashMap<&str, &str> =
                    std::collections::HashMap::new();
                for line in out.lines() {
                    if let Some(rest) = line.strip_prefix("[fn:") {
                        if let Some((num, body)) = rest.split_once("] ") {
                            defs.insert(num, body);
                        }
                    }
                }
                let first = out
                    .split("[fn:")
                    .nth(1)
                    .and_then(|rest| rest.split(']').next())
                    .expect("the body must cite its note");
                let mut seen = String::new();
                let mut cur = first;
                while let Some(body) = defs.get(cur) {
                    seen.push_str(body);
                    match body
                        .split("[fn:")
                        .nth(1)
                        .and_then(|rest| rest.split(']').next())
                    {
                        Some(next) => cur = next,
                        None => break,
                    }
                }
                for word in ["רמה1", "רמה2", "רמה3", "רמה4"] {
                    assert!(
                        seen.contains(word),
                        "org: {word} is not reached from the body's note: {out}"
                    );
                }
            }
        }
    }

    /// A note is numbered in the order the reader meets it, not after its body
    /// has been walked. The old collection numbered the innermost note first,
    /// so the note in the prose was `[^4]` and the note inside it `[^1]`.
    #[test]
    fn nested_notes_number_from_the_outside_in() {
        let body = "טקסט#הערה[רמה1 #הערה[רמה2]] סוף.\n";
        let md = convert("ksav", "markdown", body)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.contains("טקסט[^1] סוף."), "{md}");
        assert!(md.contains("[^1]: רמה1 [^2]"), "{md}");
        assert!(md.contains("[^2]: רמה2"), "{md}");
        let org = convert("ksav", "org", body)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("טקסט[fn:1] סוף."), "{org}");
        assert!(org.contains("[fn:1] רמה1 [fn:2]"), "{org}");
        assert!(org.contains("[fn:2] רמה2"), "{org}");
    }

    /// A list inside a note stays inside the note's definition: its
    /// continuation lines are indented rather than escaping to the document.
    #[test]
    fn a_list_inside_a_note_stays_inside_the_definition() {
        let body = "לפני#הערה[פסקה\n\n#רשימה(פריט[אחד], פריט[שניים])] אחרי\n";
        let md = convert("ksav", "markdown", body)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.contains("[^1]: "), "{md}");
        for line in md.lines() {
            if line.trim_start().starts_with("- ") {
                assert!(
                    line.starts_with("    "),
                    "a list item escaped the footnote: {md}"
                );
            }
        }
        let org = convert("ksav", "org", body)["text"]
            .as_str()
            .unwrap()
            .to_string();
        for line in org.lines() {
            if line.trim_start().starts_with("- ") {
                assert!(
                    line.starts_with("  "),
                    "a list item escaped the footnote: {org}"
                );
            }
        }
    }

    /// Org's `[[target][description]]` closes with **two** brackets, and the
    /// reader consumed only one of them. Every imported link therefore left a
    /// stray `]` in the sentence after its text.
    #[test]
    fn org_import_consumes_the_whole_link() {
        let with_label = convert("org", "ksav", "ראו [[https://example.com][אתר]] כאן.\n");
        let body = with_label["body"].as_str().unwrap();
        assert!(body.contains("ראו אתר כאן."), "{body}");
        assert!(!body.contains("אתר\\]"), "{body}");

        let bare = convert("org", "ksav", "[[https://example.com]]\n");
        let body = bare["body"].as_str().unwrap();
        assert_eq!(body, "https://example.com\n");
    }

    /// A truncated Org link is text, not a reason to panic or to eat the
    /// characters after it. `[[a]` and `[[a][b]` used to run `consumed` past
    /// the closing `]` the reader assumed was present.
    #[test]
    fn org_import_does_not_panic_or_lose_text_on_a_truncated_link() {
        for text in ["[[a]", "[[a][b]", "[[a]x", "[[a][b]cd"] {
            let answer = convert("org", "ksav", text);
            let body = answer["body"].as_str().unwrap();
            let plain = body.replace('\\', "");
            assert!(
                plain.contains(text),
                "an incomplete link is text and all of it survives: {text:?} -> {body:?}"
            );
        }
    }

    /// A note whose body has a paragraph break cannot be Org's one-line
    /// inline form. At the start of the document the export wrote it both as
    /// `[fn::…]` and as a collected definition, so the note's text appeared
    /// twice.
    #[test]
    fn a_multiline_note_at_the_start_of_an_org_line_is_not_written_twice() {
        let out = convert("ksav", "org", "#הערה[שורה ראשונה\n\nשורה שנייה]\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(!out.contains("[fn::"), "{out}");
        assert_eq!(out.matches("שורה ראשונה").count(), 1, "{out}");
        assert!(out.contains("[fn:1] שורה ראשונה"), "{out}");
    }

    /// A multi-line Org note at the start of a line is still a definition, so
    /// it takes its number before its body is walked: a note nested inside it
    /// is numbered after it (#528).
    #[test]
    fn a_multiline_org_note_at_line_start_numbers_its_nested_note_after_itself() {
        let out = convert(
            "ksav",
            "org",
            "#הערה[שורה ראשונה\n\nשורה שנייה #הערה[פנימית]]\n",
        )["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(out.contains("[fn:1] שורה ראשונה"), "{out}");
        assert!(out.contains("[fn:2] פנימית"), "{out}");
        assert!(!out.contains("[fn:1] פנימית"), "{out}");
    }

    /// The Org writer spells Ksav's subscript and superscript `_{…}` and
    /// `^{…}`. The reader only knew the bare `_…_` underline, so a round trip
    /// turned both back into literal characters.
    #[test]
    fn org_scripts_round_trip_as_their_marks() {
        let source = "#תחתי[ח] #עילי[ז]\n";
        let org = convert("ksav", "org", source)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("_{ח}"), "{org}");
        assert!(org.contains("^{ז}"), "{org}");
        let back = convert("org", "ksav", &org);
        let body = back["body"].as_str().unwrap();
        assert!(body.contains("#תחתי[ח]"), "{body}");
        assert!(body.contains("#עילי[ז]"), "{body}");
    }

    /// A numbered list's first number is part of the list. Org writes it as
    /// `3.`, and reading the file back started the list at 1 again.
    #[test]
    fn org_import_keeps_the_start_of_a_numbered_list() {
        let answer = convert("org", "ksav", "3. א\n4. ב\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("התחלה: 3"), "{body}");
        assert!(body.contains("פריט[א]"), "{body}");
        assert!(body.contains("פריט[ב]"), "{body}");
    }

    /// An Org image link's file name is a Typst string literal after import.
    /// It was written raw, so a quote in the name closed the literal and what
    /// followed was live markup.
    #[test]
    fn org_import_escapes_an_image_file_name() {
        let answer = convert("org", "ksav", "[[file:pic\"name.png]]\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("#תמונה(\"pic\\\"name.png\")"), "{body}");
        assert!(!body.contains("]\\]"), "{body}");
    }

    /// A heading whose source spans lines is still one heading line in every
    /// text export; a bare newline cut it in two.
    #[test]
    fn a_heading_spanning_source_lines_is_exported_as_one_line() {
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, "#כותרת1[שני\nשורות]\n\nטקסט\n")["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("שני שורות"), "{to}: {out}");
            assert!(!out.contains("שני\nשורות"), "{to}: {out}");
        }
    }

    /// An Org line ending in `\\` is a live forced break after import, not
    /// escaped prose that exports the command name into every text file.
    #[test]
    fn an_org_forced_break_imports_as_a_live_linebreak() {
        let answer = convert("org", "ksav", "א\\\\\nב\n");
        let body = answer["body"].as_str().unwrap();
        assert!(body.contains("#מעבר_שורה"), "{body}");
        assert!(!body.contains("\\#מעבר"), "{body}");
        for to in ["plaintext", "markdown", "org"] {
            let answer = convert("ksav", to, body);
            let out = answer["text"].as_str().unwrap();
            assert!(!out.contains("#מעבר"), "{to}: {out}");
        }
    }

    /// A multiline note settles: the writer indents its continuation lines in
    /// Org, and the reader has to take that indentation back off so the next
    /// save does not add two more spaces.
    #[test]
    fn a_multiline_note_stops_growing_on_the_third_round_trip() {
        let org = "[fn:3] *הקדמה:*\n\nלהקדים למשנה זו\n";
        let first = convert("org", "ksav", org)
            .get("body")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let org2 = convert("ksav", "org", &first)["text"]
            .as_str()
            .unwrap()
            .to_string();
        let second = convert("org", "ksav", &org2)["body"]
            .as_str()
            .unwrap()
            .to_string();
        let org3 = convert("ksav", "org", &second)["text"]
            .as_str()
            .unwrap()
            .to_string();
        let third = convert("org", "ksav", &org3)["body"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(second, third);
    }

    /// A table cell written as a bare content block can hold a line break;
    /// the exported row must stay one row per line.
    #[test]
    fn a_bare_table_cell_with_a_line_break_stays_in_its_row() {
        let text = "#טבלה(עמודות: 2, [א\nב], [ג], [ד], [ה])\n";
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("א ב"), "{to}: {out}");
            if to != "plaintext" {
                assert!(
                    out.lines().all(|l| l.starts_with('|') && l.ends_with('|')),
                    "{to}: {out}"
                );
            }
        }
    }

    /// A source citation and the other collected marks print their words, not
    /// the call's quoting syntax: the exported sentence used to read
    /// `"ברכות", מקום: "ל״ה ע״א"`, named argument and all.
    #[test]
    fn a_source_citation_exports_its_printed_words_without_its_argument_syntax() {
        let text = "ראו #ציון_מקור(\"ברכות\", מקום: \"ל״ה ע״א\") וכן #גמרא(\"שבת\", \"ג.\").\n";
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, text)["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("ברכות ל״ה ע״א"), "{to}: {out}");
            assert!(out.contains("שבת ג."), "{to}: {out}");
            assert!(
                !out.contains("מקום"),
                "{to}: the argument name leaked: {out}"
            );
            assert!(!out.contains('"'), "{to}: the quotes leaked: {out}");
        }
    }

    /// A collected index cannot be built by a text writer, but its options
    /// are not prose either. They used to be written out literally.
    #[test]
    fn an_index_command_does_not_write_its_options_as_prose() {
        let text = "לפני\n\n#מפתח_ענינים(כותרת: \"ענינים\")\n\n#רשימת_סימונים(\"ערך\", כותרת: \"רשימה\")\n\nאחרי\n";
        for to in ["markdown", "org", "plaintext"] {
            let answer = convert("ksav", to, text);
            let out = answer["text"].as_str().unwrap();
            assert!(out.contains("לפני") && out.contains("אחרי"), "{to}: {out}");
            assert!(!out.contains("כותרת"), "{to}: {out}");
            assert!(!out.contains("רשימה"), "{to}: {out}");
            let warnings = answer["warnings"].as_array().unwrap();
            assert!(
                warnings.iter().any(|w| w["feature"] == "index"),
                "{to}: {warnings:?}"
            );
        }
    }

    /// A list of bare content arguments is a list of items, not one item
    /// carrying the whole argument list's brackets and commas. Plain text keeps
    /// a numbered list's numbers too.
    #[test]
    fn a_list_of_bare_content_arguments_is_one_item_per_argument() {
        for to in ["markdown", "org"] {
            let out = convert("ksav", to, "#רשימה([א], [ב])\n")["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains("א") && out.contains("ב"), "{to}: {out}");
            assert!(!out.contains('[') && !out.contains(']'), "{to}: {out}");
            assert_eq!(out.matches("- ").count(), 2, "{to}: {out}");
        }
        let plain = convert("ksav", "plaintext", "#ממוספרת([א], [ב])\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(plain.contains("1. א"), "{plain}");
        assert!(plain.contains("2. ב"), "{plain}");
        assert!(!plain.contains('•'), "{plain}");
    }

    /// A list or table command named in running prose — the UAT workbook's own
    /// "using #bullets and #numbered with Hebrew items" — is not an empty
    /// block. It must not break the sentence into three paragraphs in the text
    /// exports.
    #[test]
    fn a_list_command_named_in_prose_does_not_break_the_paragraph() {
        for to in ["plaintext", "markdown", "org"] {
            for text in [
                "משתמשים #רשימה ו#ממוספרת כאן.\n",
                "רואים #טבלה(עמודות: 2) כאן.\n",
            ] {
                let out = convert("ksav", to, text)["text"]
                    .as_str()
                    .unwrap()
                    .to_string();
                assert!(out.contains("כאן."), "{to}: {out}");
                assert!(!out.contains("\n\n"), "{to}: {out}");
            }
        }
    }

    /// Markdown has six heading levels. A deeper heading written as eight
    /// hashes was not a heading at all in any Markdown reader.
    #[test]
    fn a_markdown_heading_deeper_than_six_is_still_a_heading() {
        let md = convert("ksav", "markdown", "#כותרת(רמה: 8)[עמוק]\n")["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.starts_with("###### עמוק"), "{md}");
        assert!(!md.contains("#######"), "{md}");
    }

    /// A foreign engine's source is kept as its source, not as the quoted
    /// string literal of the call.
    #[test]
    fn a_foreign_source_export_keeps_the_source_without_its_quotes() {
        for to in ["markdown", "org", "plaintext"] {
            let out = convert("ksav", to, "#לטך(\"\\\\textbf{שלום}\")\n")["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(out.contains(r"\textbf{שלום}"), "{to}: {out}");
            assert!(!out.contains('"'), "{to}: {out}");
        }
    }

    /// A mark of the same class inside itself must not close the outer
    /// delimiter early: `**a **b****` is not bold, it is asterisks.
    #[test]
    fn nested_same_kind_emphasis_stays_one_mark_in_each_dialect() {
        let text = "טקסט #הדגשה[א #הדגשה[ב]] #נטוי[ג #נטוי[ד]]\n";
        let md = convert("ksav", "markdown", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(md.contains("**א ב**"), "{md}");
        assert!(md.contains("*ג ד*"), "{md}");
        assert!(!md.contains("**ב**"), "{md}");
        let org = convert("ksav", "org", text)["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(org.contains("*א ב*"), "{org}");
        assert!(org.contains("/ג ד/"), "{org}");
    }
}
