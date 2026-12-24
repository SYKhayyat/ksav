//! Which commands the model types, and how a document may spell them.
//!
//! One table, keyed by the prelude's Hebrew name. The English spellings and
//! the English parameter and value names are not repeated here: they are read
//! out of the prelude's own tables, so a rename there cannot leave this file
//! describing a command that no longer exists. `tests/model.rs` checks every
//! name below against the prelude.

use std::collections::HashMap;
use std::sync::OnceLock;

use typst::syntax::ast;

use super::{Engine, ListKind, Mark, Placement};

/// What a command lowers to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entry {
    Mark(Mark),
    /// A heading at a fixed level, or `None` for the command that takes it as
    /// an argument.
    Heading(Option<u32>),
    List(ListKind),
    Table,
    Note,
    /// A note in a fixed channel of the prelude's own: `#הערה_א`…`#הערה_ז`,
    /// `#הערת_תוכן`, `#הערת_מקור`.
    NoteIn(&'static str),
    /// A note at a fixed tier of the layered apparatus: `#הערה_על_הערה`.
    NoteTier(u32),
    /// `#הערה_בדרגה(דרגה, body)`: a note at the tier its first argument names.
    TierNote,
    /// `#הערה_זרם(זרם, body)`: a note in the channel its first argument names.
    StreamNote,
    Contents,
    /// `#מפתח_ענינים` — the topic index.
    TopicsIndex,
    /// `#מפתח_מקורות` — the source index.
    SourcesIndex,
    /// `#רשימת_סימונים(class)` — every mark of one class.
    MarkList,
    /// `#מראה_מקומות` — the list of cited places.
    PlacesIndex,
    Channel,
    Region,
    ShowRegion,
    Anchor,
    /// A block-level chunk anchor for a parallel text (#277).
    ChunkAnchor,
    /// Two flows printed side by side (#277).
    Parallel,
    Reference,
    Image,
    /// An escape block: that engine's source, verbatim.
    Foreign(Engine),
    /// Any other function the prelude defines for documents (the palette's
    /// `crate::commands::COMMANDS` and the rest, such as `#הגדרה` or
    /// `#מראה_מקומות`): a [`super::Call`].
    Call,
}

/// Every command the model types, by its Hebrew name.
pub const COMMANDS: &[(&str, Entry)] = &[
    ("הדגשה", Entry::Mark(Mark::Bold)),
    ("נטוי", Entry::Mark(Mark::Italic)),
    ("קו_תחתון", Entry::Mark(Mark::Underline)),
    ("קו_חוצה", Entry::Mark(Mark::Strike)),
    ("סימון", Entry::Mark(Mark::Highlight)),
    ("עילי", Entry::Mark(Mark::Superscript)),
    ("תחתי", Entry::Mark(Mark::Subscript)),
    ("רברבתי", Entry::Mark(Mark::SmallCaps)),
    (HEADING, Entry::Heading(None)),
    ("כותרת1", Entry::Heading(Some(1))),
    ("כותרת2", Entry::Heading(Some(2))),
    ("כותרת3", Entry::Heading(Some(3))),
    ("כותרת4", Entry::Heading(Some(4))),
    ("כותרת5", Entry::Heading(Some(5))),
    ("כותרת6", Entry::Heading(Some(6))),
    ("רשימה", Entry::List(ListKind::Bullet)),
    ("ממוספרת", Entry::List(ListKind::Numbered)),
    ("ממוספרת_עברית", Entry::List(ListKind::HebrewNumbered)),
    ("טבלה", Entry::Table),
    ("תוכן", Entry::Contents),
    ("מפתח_ענינים", Entry::TopicsIndex),
    ("מפתח_מקורות", Entry::SourcesIndex),
    ("רשימת_סימונים", Entry::MarkList),
    ("מראה_מקומות", Entry::PlacesIndex),
    ("הערה", Entry::Note),
    ("הערה_א", Entry::NoteIn("הערה")),
    ("הערה_ב", Entry::NoteIn("הערה_ב")),
    ("הערה_ג", Entry::NoteIn("הערה_ג")),
    ("הערה_ד", Entry::NoteIn("הערה_ד")),
    ("הערה_ה", Entry::NoteIn("הערה_ה")),
    ("הערה_ו", Entry::NoteIn("הערה_ו")),
    ("הערה_ז", Entry::NoteIn("הערה_ז")),
    ("הערה_על_הערה", Entry::NoteTier(2)),
    ("הערה_בדרגה", Entry::TierNote),
    ("הערה_זרם", Entry::StreamNote),
    ("הערת_תוכן", Entry::NoteIn("תוכן")),
    ("הערת_מקור", Entry::NoteIn("מקורות")),
    ("ערוץ", Entry::Channel),
    ("אזור", Entry::Region),
    ("הצג_אזור", Entry::ShowRegion),
    ("סמן", Entry::Anchor),
    ("עוגן", Entry::ChunkAnchor),
    ("מקביל", Entry::Parallel),
    ("הפניה", Entry::Reference),
    ("תמונה", Entry::Image),
    ("לטך", Entry::Foreign(Engine::Latex)),
    ("קונטקסט", Entry::Foreign(Engine::Context)),
];

/// The heading command that takes its level as an argument.
pub const HEADING: &str = "כותרת";
/// The command a list's items are written with, inside its argument list.
pub const ITEM: &str = "פריט";
/// The table command and the cell commands inside its argument list.
pub const TABLE: &str = "טבלה";
pub const CELL: &str = "תא";
pub const HEAD_CELL: &str = "כותרת_תא";
pub const SPAN_CELL: &str = "מיזוג";

// The parameters the typed fields are read from.
pub const LEVEL: &str = "רמה";
pub const CHANNEL: &str = "ערוץ";
pub const REGION: &str = "אזור";
pub const NAME: &str = "שם";
pub const SOURCE: &str = "מקור";
pub const PLACEMENT: &str = "מיקום";
pub const HEIGHT: &str = "גובה";
pub const COLUMNS: &str = "עמודות";
pub const LAYOUT: &str = "פריסה";
pub const ANCHORING: &str = "עיגון";

impl Mark {
    /// The command that writes this mark.
    #[must_use]
    pub fn command(self) -> &'static str {
        match self {
            Mark::Strong => "strong",
            Mark::Emphasis => "emph",
            _ => COMMANDS
                .iter()
                .find(|(_, e)| *e == Entry::Mark(self))
                .map_or("", |(name, _)| name),
        }
    }

    /// The markup delimiter a mark is written with, for the two that Typst's
    /// own markup writes.
    #[must_use]
    pub fn delimiter(self) -> Option<char> {
        match self {
            Mark::Strong => Some('*'),
            Mark::Emphasis => Some('_'),
            _ => None,
        }
    }
}

impl Engine {
    /// The escape-block command for this engine's source, if it has one.
    /// Typst has none: Typst in a body is the body.
    #[must_use]
    pub fn command(self) -> Option<&'static str> {
        COMMANDS
            .iter()
            .find(|(_, e)| *e == Entry::Foreign(self))
            .map(|(name, _)| *name)
    }
}

impl ListKind {
    #[must_use]
    pub fn command(self) -> &'static str {
        COMMANDS
            .iter()
            .find(|(_, e)| *e == Entry::List(self))
            .map_or("", |(name, _)| name)
    }
}

impl Placement {
    pub const ALL: &'static [Placement] = &[
        Placement::Foot,
        Placement::Top,
        Placement::Side,
        Placement::Outside,
        Placement::Inside,
        Placement::Right,
        Placement::Left,
        Placement::SectionEnd,
        Placement::DocumentEnd,
        Placement::File,
        Placement::Body,
    ];

    /// The prelude's name for it, which is what a document writes.
    #[must_use]
    pub fn hebrew(self) -> &'static str {
        match self {
            Placement::Foot => "רגל",
            Placement::Top => "למעלה",
            Placement::Side => "צד",
            Placement::Outside => "חוץ",
            Placement::Inside => "פנים",
            Placement::Right => "ימין",
            Placement::Left => "שמאל",
            Placement::SectionEnd => "סוף_מדור",
            Placement::DocumentEnd => "סוף",
            Placement::File => "קובץ",
            Placement::Body => "גוף",
        }
    }

    /// Read a placement as a document wrote it, in either language.
    #[must_use]
    pub fn read(written: &str) -> Option<Placement> {
        let hebrew = tables().values.get(written).map_or(written, String::as_str);
        Placement::ALL
            .iter()
            .copied()
            .find(|p| p.hebrew() == hebrew)
    }
}

/// A command name a document wrote, read as the command it means.
#[derive(Debug, Clone, Copy)]
pub struct Spelled {
    pub hebrew: &'static str,
    pub entry: Entry,
    /// Written through an English wrapper, which renames its named arguments.
    renames: bool,
}

/// The typed command `name` spells, in Hebrew or in English.
#[must_use]
pub fn spelled(name: &str) -> Option<Spelled> {
    let (hebrew, renames) = match tables().aliases.get(name) {
        Some((hebrew, wrapped)) => (hebrew.as_str(), *wrapped),
        None => (name, false),
    };
    let typed = COMMANDS
        .iter()
        .find(|(known, _)| *known == hebrew)
        .map(|(known, entry)| (*known, *entry));
    let called = || {
        tables()
            .functions
            .get(hebrew)
            .map(|known| (known.as_str(), Entry::Call))
    };
    // Typst's own functions for its `*` and `_` markup.
    let builtin = || {
        [Mark::Strong, Mark::Emphasis]
            .into_iter()
            .find(|m| m.command() == hebrew)
            .map(|m| (m.command(), Entry::Mark(m)))
    };
    typed
        .or_else(called)
        .or_else(builtin)
        .map(|(hebrew, entry)| Spelled {
            hebrew,
            entry,
            renames,
        })
}

/// Is `name` either spelling of the list-item command?
#[must_use]
pub fn is_item(name: &str) -> bool {
    name == ITEM || tables().aliases.get(name).is_some_and(|(he, _)| he == ITEM)
}

impl Spelled {
    /// A named argument's Hebrew name: translated exactly where the prelude's
    /// `_en` wrapper translates it, and as written everywhere else.
    #[must_use]
    pub fn parameter(&self, written: &str) -> String {
        if !self.renames {
            return written.to_string();
        }
        let t = tables();
        t.extra
            .get(self.hebrew)
            .and_then(|own| own.get(written))
            .or_else(|| t.params.get(written))
            .cloned()
            .unwrap_or_else(|| written.to_string())
    }
}

struct Tables {
    /// English command -> (Hebrew command, is an `_en` wrapper).
    aliases: HashMap<String, (String, bool)>,
    /// `_en_params`: English parameter -> Hebrew parameter.
    params: HashMap<String, String>,
    /// Each wrapper's own `extra:`, keyed by its Hebrew command.
    extra: HashMap<String, HashMap<String, String>>,
    /// `_en_values`: English value -> Hebrew value.
    values: HashMap<String, String>,
    /// Every function the prelude defines for documents to call: each
    /// top-level `#let name(…)` whose name does not start with `_`.
    functions: std::collections::HashSet<String>,
}

fn tables() -> &'static Tables {
    static IT: OnceLock<Tables> = OnceLock::new();
    IT.get_or_init(|| {
        let mut aliases = HashMap::new();
        for (english, hebrew, wrapped) in crate::diagnostics::command_alias_shapes(crate::PRELUDE) {
            // The first English spelling of a name wins, as it does for the
            // generated client tables.
            aliases.entry(english).or_insert((hebrew, wrapped));
        }
        let read = crate::diagnostics::param_tables(crate::PRELUDE);
        let mut params = HashMap::new();
        for (english, hebrew) in read.global {
            // `_en_params` is a Typst dictionary: a repeated key keeps its last
            // value.
            params.insert(english, hebrew);
        }
        let mut extra: HashMap<String, HashMap<String, String>> = HashMap::new();
        for (command, pairs) in read.by_command {
            extra.entry(command).or_default().extend(pairs);
        }
        Tables {
            aliases,
            params,
            extra,
            values: english_values(),
            functions: prelude_functions(),
        }
    })
}

/// The prelude's public commands, read off its own parse: every function,
/// and every value that is not plain data, such as `#let קו_מפריד = context
/// {…}`, which a document writes bare.
fn prelude_functions() -> std::collections::HashSet<String> {
    let root = crate::lang::prelude::prelude_source().root();
    let Some(markup) = root.cast::<ast::Markup>() else {
        return std::collections::HashSet::new();
    };
    markup
        .exprs()
        .filter_map(|expr| match expr {
            ast::Expr::LetBinding(binding) => match binding.kind() {
                ast::LetBindingKind::Closure(name) => Some(name.as_str().to_string()),
                ast::LetBindingKind::Normal(ast::Pattern::Normal(ast::Expr::Ident(name)))
                    if !binding.init().is_some_and(|init| {
                        matches!(
                            init,
                            ast::Expr::Dict(_)
                                | ast::Expr::Array(_)
                                | ast::Expr::Str(_)
                                | ast::Expr::Int(_)
                                | ast::Expr::Float(_)
                                | ast::Expr::Bool(_)
                                | ast::Expr::None(_)
                                | ast::Expr::Auto(_)
                                | ast::Expr::Numeric(_)
                        )
                    }) =>
                {
                    Some(name.as_str().to_string())
                }
                _ => None,
            },
            _ => None,
        })
        .filter(|name| !name.starts_with('_'))
        .collect()
}

/// `#let _en_values = (…)`, read off the prelude's own parse.
fn english_values() -> HashMap<String, String> {
    let mut out = HashMap::new();
    let root = crate::lang::prelude::prelude_source().root();
    let Some(markup) = root.cast::<ast::Markup>() else {
        return out;
    };
    for expr in markup.exprs() {
        let ast::Expr::LetBinding(binding) = expr else {
            continue;
        };
        let ast::LetBindingKind::Normal(ast::Pattern::Normal(ast::Expr::Ident(name))) =
            binding.kind()
        else {
            continue;
        };
        if name.as_str() != "_en_values" {
            continue;
        }
        if let Some(ast::Expr::Dict(dict)) = binding.init() {
            for item in dict.items() {
                if let ast::DictItem::Named(named) = item {
                    if let ast::Expr::Str(value) = named.expr() {
                        out.insert(named.name().as_str().to_string(), value.get().to_string());
                    }
                }
            }
        }
    }
    out
}
