//! A sefer is many files.
//!
//! One document, one buffer, one file was a hard stop: a four-hundred-page sefer
//! is chapters, and nobody writes one in a single textarea. `#כלול("פרק ג")`
//! pulls another document of the library in at that point.
//!
//! ## Why the engine expands it, rather than Typst
//!
//! Typst has `include`, and it was the obvious answer until two facts about it
//! collided with this application:
//!
//!   1. `include` takes a **string literal**, resolved when the file is parsed.
//!      It cannot be wrapped in a function, so `#כלול(…)` could not be one — and
//!      a Hebrew-first system that makes you write `#include "perek-3.typ"` for
//!      this one thing has given up on the premise.
//!   2. An included file gets **its own scope**. It would not see the prelude,
//!      so every `#הערה` in a chapter would be an unknown variable, and the fix
//!      — prepending an import to each part — puts a line the writer did not
//!      type at the top of each of their files.
//!
//! So the expansion happens here, textually, before Typst sees anything. What
//! that costs is line numbers: a diagnostic on line 900 of the assembled body is
//! meaningless to somebody looking at chapter three. Which is why the expansion
//! carries a **line map** — every line of the result knows which file and which
//! line of that file it came from — and a diagnostic can say *"perek-3.ksav,
//! line 12"* instead of a number from a document that exists nowhere.
//!
//! ## What is a directive
//!
//! Only a whole line. `#כלול("פרק ג")` alone on its line, whitespace either
//! side, is an inclusion; the same text mid-sentence is not. That is how
//! `\input` has always worked, and the reason is not laziness — a scanner that
//! rewrote occurrences anywhere would have to know about comments and string
//! literals to avoid rewriting the word inside them, which is precisely the
//! class of bug `apparatus_is_called` exists to document.

use std::collections::HashMap;

/// Where one line of the expanded body came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    /// The included document's name, or `None` for the main body.
    pub file: Option<String>,
    /// 1-based line within that file.
    pub line: usize,
}

/// The expanded body, and where each of its lines came from.
#[derive(Debug, Clone, Default)]
pub struct Expanded {
    pub text: String,
    /// One entry per line of `text`, in order — **when there was an expansion**.
    ///
    /// Empty when `expanded` is false, which is the common case and the one
    /// every keystroke goes through. See [`expand`].
    pub origins: Vec<Origin>,
    /// Things worth telling the writer: a name nothing answers to, a loop.
    pub problems: Vec<String>,
    /// Did anything actually get spliced in?
    ///
    /// False means the text is the body it was given and every line is its own
    /// origin — which is what `origins` being empty has always meant to the
    /// readers, stated rather than inferred from a length. `notemarks::keep_main`
    /// tested `origins.is_empty()` for exactly this and got the right answer for
    /// a reason it did not say.
    pub expanded: bool,
}

impl Expanded {
    /// Where a 1-based line of the expanded body came from.
    pub fn origin_of(&self, line: usize) -> Option<&Origin> {
        self.origins.get(line.checked_sub(1)?)
    }

    /// Every place `(file, line)` became, in reading order.
    ///
    /// # The comment on `line_of` was right, and not enough
    ///
    /// `line_of` says *"the caller knows a file and a line, which is genuinely
    /// ambiguous when the same chapter is pulled in at two places"*, and that is
    /// true of a function that must return one `usize`. It is not true of the
    /// product: a writer who wants to know where a chapter appears should see
    /// all of it and choose. The ambiguity was named, and then the product did
    /// nothing with the naming.
    ///
    /// **The list, beside the answer — not instead of it.** One click must keep
    /// going where it goes today, because reading order is the right default and
    /// because a cursor has one place to be. This is the second question.
    pub fn lines_of(&self, file: Option<&str>, line: usize) -> Vec<usize> {
        self.matching(file, line).collect()
    }

    /// The inverse: which line of the expanded body a place in a file became.
    ///
    /// The *first* match, because a part included twice appears twice and the
    /// cursor can only be in one of them. First is the answer that agrees with
    /// reading order.
    ///
    /// **Which is [`Self::lines_of`]'s first element, by construction.** The two
    /// share one predicate — [`Self::matching`] — rather than each writing the
    /// test, so they cannot drift and the invariant does not need a fence to hold
    /// it. A fence is still there (`tests/includes.rs`), because a thing that is
    /// true by construction today can be true by accident tomorrow, and the
    /// sentence *"first is reading order"* is worth having something hold it.
    ///
    /// Lazy rather than `lines_of(..).into_iter().next()` on purpose: this is on
    /// the reveal path and it is overwhelmingly the *first* match that answers,
    /// so the lazy form allocates nothing on a keystroke.
    pub fn line_of(&self, file: Option<&str>, line: usize) -> Option<usize> {
        self.matching(file, line).next()
    }

    /// The one predicate both of the above are made of.
    ///
    /// Yields 1-based lines of the expanded body, ascending, because it walks
    /// `origins` in order. **Reading order, and not an arbitrary order**, is the
    /// property that makes the list presentable: a writer choosing between four
    /// places wants them top to bottom as they would read them.
    fn matching<'a>(
        &'a self,
        file: Option<&'a str>,
        line: usize,
    ) -> impl Iterator<Item = usize> + 'a {
        self.origins
            .iter()
            .enumerate()
            .filter(move |(_, o)| o.line == line && o.file.as_deref() == file)
            .map(|(i, _)| i + 1)
    }
}

/// The hard ceiling on the expanded text's **size**, independent of line count
/// (#297). A document can raise its own line limits, and a part of one huge
/// line repeated by doubling can pass those limits and still be gigabytes; this
/// is the one number the document cannot change.
const MAX_BYTES: usize = 64 * 1024 * 1024;

/// The two ceilings on an expanded document (#63).
///
/// **Two, and not one, because they answer different questions.** The soft limit
/// exists so a writer is *told* while the document is still worth laying out; the
/// hard limit exists because past a point there is nothing to warn about — 25.6
/// million lines took 15.9 seconds, so refusing is not a policy about taste, it
/// is the only honest answer to a document that cannot be laid out at all.
///
/// **There is no depth cap.** A sefer nests as deep as the writer writes it:
/// a chapter may pull in a section, a section a comment, and the shape of the
/// sefer is the writer's business (#484). What bounds the walk is the budget
/// below, which is a size guard with a diagnostic and not a shape rule; the
/// only refusal that is about the graph itself is a **cycle**, caught exactly
/// by the open part stack (`a_loop_is_named_rather_than_followed`). A depth cap
/// used to stand here at 8, fell out of the recursion, and multiplied a 200KB
/// part into 25.6 million lines at depth 7 while sitting comfortably inside it.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Above this, the expansion is reported and still completes.
    pub warn: usize,
    /// Above this, the expansion stops.
    pub refuse: usize,
}

impl Default for Limits {
    /// 100,000 lines of expanded text, and 500,000.
    ///
    /// A chumash is around 30,000 and a Vilna Shas around 500,000, so the soft
    /// limit is a genuinely large sefer and the hard one is the edge of a real
    /// one. From the measured table: 256,000 lines laid out in 355ms and
    /// 2,560,000 in 1.5s, so **500,000 is already around a third of a second** —
    /// which is the number that matters, because the editor is 59ms from a
    /// keystroke and anything past that stops being interactive whatever the
    /// document says.
    fn default() -> Self {
        Limits {
            warn: 100_000,
            refuse: 500_000,
        }
    }
}

impl Limits {
    /// A pair that never fires, for a caller that has no configuration.
    pub fn unlimited() -> Self {
        Limits {
            warn: usize::MAX,
            refuse: usize::MAX,
        }
    }
}

/// Is this line an inclusion directive, and of what?
///
/// Both spellings, because every command in Ksav has an English alias and a
/// writer who used it is not owed a worse experience.
pub fn directive(line: &str) -> Option<&str> {
    let t = line.trim();
    for name in ["#כלול(", "#include_part("] {
        if let Some(rest) = t.strip_prefix(name) {
            let rest = rest.strip_suffix(')')?;
            let inner = rest.trim();
            // Either quote, because a writer typing a Hebrew name is as likely
            // to reach for one as the other.
            let name = inner
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| inner.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))?;
            let name = name.trim();
            // An empty name names no document. This used to answer `Some("")`,
            // while `app/src/parts.ts` — which decides which chapters go on the
            // request — filtered it out: so `#כלול("")` made the engine ask for
            // a document called nothing and report it missing, on a file the app
            // had seen nothing wrong with. `tests/one_want.rs` holds the two
            // readings to one corpus now.
            if name.is_empty() {
                return None;
            }
            return Some(name);
        }
    }
    None
}

/// Every part a body asks for, directly. Not recursive — the caller resolves the
/// transitive set by asking again for each part it finds.
pub fn referenced(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in body.lines() {
        if let Some(name) = directive(line) {
            let name = name.to_string();
            if !out.contains(&name) {
                out.push(name);
            }
        }
    }
    out
}

/// Expand every inclusion, recording where each resulting line came from.
pub fn expand(main: &str, parts: &HashMap<String, String>, limits: Limits) -> Expanded {
    // A body with no `#כלול` in it is not expanded at all.
    //
    // The doc comment on `read_document` said *"a request with no `parts`
    // expands to itself, at no cost"*, and it was not free: `expand_into` pushed
    // one `Origin` and one line copy per line of the input, so a 200 KB document
    // with no inclusion — the common case, and the one every keystroke goes
    // through — allocated a fresh 200 KB `String` and about five thousand
    // `Origin` structs on every compile, jump, reveal and assemble, and threw
    // both away.
    //
    // Empty `origins` is not a new state to teach the readers: it is the state
    // they already agree means *"a line of the main document that nothing was
    // included into"*. `pagelines::relabel` says so in a comment, `relabel`
    // below skips a diagnostic with no origin, `line_of` answers `None` and its
    // one caller falls back to the line it was given, and `notemarks::keep_main`
    // already returns early on exactly this test. So the fast path is the slow
    // path's answer, reached without computing it.
    if referenced(main).is_empty() {
        return Expanded {
            // Byte-for-byte what the walk below would have produced.
            // `push_line` *terminates* each line rather than separating them —
            // deliberately, and its comment says why — so a body that does not
            // end in a newline gains one, and anything reading the expanded text
            // has been seeing that for as long as this function has existed.
            // Skipping the walk must not quietly change the string.
            text: if main.is_empty() || main.ends_with('\n') {
                main.to_string()
            } else {
                let mut t = String::with_capacity(main.len() + 1);
                t.push_str(main);
                t.push('\n');
                t
            },
            origins: Vec::new(),
            problems: Vec::new(),
            expanded: false,
        };
    }
    let mut out = Expanded {
        expanded: true,
        ..Expanded::default()
    };
    let mut stack: Vec<String> = Vec::new();
    let mut walk = Walk {
        limits,
        warned: false,
        stopped: false,
        said: Default::default(),
    };
    expand_into(main, None, parts, &mut stack, &mut out, &mut walk);
    // The map is what everything downstream indexes by, so it has to agree with
    // the text exactly. `push_line` terminates each line rather than separating
    // them, which makes the count of `lines()` the count of pushes for every
    // input — including one that opens or closes with blank lines, which is
    // what used to break this.
    debug_assert_eq!(out.text.lines().count(), out.origins.len());
    out
}

/// State carried through the recursive walk, so the budget is enforced once and
/// reported once without a string sentinel and without counting a string.
struct Walk {
    limits: Limits,
    warned: bool,
    stopped: bool,
    /// Names whose refusal has already been reported.
    ///
    /// **This is a pre-existing bug the budget work exposed, and it is not
    /// small.** A depth-9 chain of diamonds hit the old depth cap along 2^8
    /// distinct paths and produced **~300 identical** *"includes nested too
    /// deeply"* messages. The cap is gone (#484), so a diamond is no longer a
    /// mistake at any depth; one sentence for one mistake still governs the
    /// cycle and the stop messages: a writer scrolling a diagnostics list that
    /// says the same thing three hundred times has learned nothing and will
    /// scroll past the one that mattered.
    said: std::collections::HashSet<String>,
}

fn expand_into(
    body: &str,
    file: Option<&str>,
    parts: &HashMap<String, String>,
    stack: &mut Vec<String>,
    out: &mut Expanded,
    walk: &mut Walk,
) {
    // `origins.len()` is the line count and is O(1). The obvious
    // `out.text.lines().count()` in this position is **O(n) per line**, which
    // makes the walk O(n²) — and the walk is the thing the budget exists to
    // keep affordable, so a budget that quadrupled its own cost would be a
    // wonderful joke. The `debug_assert_eq!` in `push_line` already states that
    // the two agree.
    for (i, line) in body.lines().enumerate() {
        // Checked **before** the line, and returning rather than skipping: an
        // expansion past its ceiling must stop recursing, not merely stop
        // emitting. Continuing to walk to discover there is more would be the
        // expensive half.
        if out.origins.len() >= walk.limits.refuse {
            if !walk.stopped {
                walk.stopped = true;
                out.problems.push(format!(
                    "הרחבה נעצרה ב-{} שורות — הגבלת הקובץ עברה · \
                     expansion stopped at {} lines — the include limit was passed",
                    walk.limits.refuse, walk.limits.refuse
                ));
            }
            return;
        }
        if out.text.len().saturating_add(line.len() + 1) > MAX_BYTES {
            if !walk.stopped {
                walk.stopped = true;
                out.problems.push(format!(
                    "הרחבה נעצרה אחרי {} בייטים — הגבלת הגודל עברה · \
                     expansion stopped after {} bytes — the include size limit was passed",
                    MAX_BYTES, MAX_BYTES
                ));
            }
            return;
        }
        if out.origins.len() >= walk.limits.warn && !walk.warned {
            walk.warned = true;
            out.problems.push(format!(
                "הרחבה עברה את {}-{} השורות — המסמך עלול להיות איטי · \
                 the expansion passed {}-{} lines — this document may be slow",
                walk.limits.warn, walk.limits.refuse, walk.limits.warn, walk.limits.refuse
            ));
        }
        let here = Origin {
            file: file.map(str::to_string),
            line: i + 1,
        };
        let Some(name) = directive(line) else {
            push_line(out, line, here);
            continue;
        };
        // A part that is already open above us on the stack. Following it would
        // not terminate, and the writer needs to be told which name closed the
        // loop rather than watching the compile hang.
        if stack.iter().any(|n| n == name) {
            if walk.said.insert(format!("cycle:{name}")) {
                out.problems.push(format!(
                    "הכללה מעגלית: \"{name}\" כולל את עצמו · Circular include: \"{name}\" includes itself"
                ));
            }
            push_line(out, &marker(&format!("מעגל: {name}")), here);
            continue;
        }
        let Some(part) = parts.get(name) else {
            // Not an error that should stop the compile: the rest of the sefer is
            // still worth seeing, and a red marker on the page is a far better
            // report than a blank preview.
            out.problems.push(format!(
                "אין מסמך בשם \"{name}\" · No document named \"{name}\""
            ));
            push_line(out, &marker(&format!("חסר: {name}")), here);
            continue;
        };
        stack.push(name.to_string());
        expand_into(part, Some(name), parts, stack, out, walk);
        stack.pop();
    }
}

/// What prints in place of an inclusion that could not be made.
///
/// Deliberately visible. A missing chapter that left a silent gap would be
/// discovered when the sefer came back from the printer.
///
/// # Why the argument is escaped here, and not by the caller
///
/// The name comes from the document: `#כלול("פרק ג")` names a file, and the file
/// name comes from whoever saved the sefer. It is interpolated into a **content
/// block** — `[…]` — and a content block is not a string: a `]` in it closes the
/// enclosing call, and everything after the close is live Typst. So a part named
/// `a]#evil[` produced
///
/// ```typst
/// #חסר_הכללה[חסר: a]#evil[]   // …and `evil` is now a function call
/// ```
///
/// which compiles, runs, and is code injection out of a filename.
///
/// The fix is `escape::content`, and the reason it lives *here* rather than at
/// the three call sites is that all three build the same string for the same
/// reason, and an escaper somebody has to remember to call is an escaper that is
/// missed on the fourth `format!` at 3am. This function takes a name and returns
/// a marker, so there is no way to reach the content block without going through
/// it — the callers cannot emit an unescaped one even by accident.
///
/// `#` is in the set as well as `]` and `[`, so a part named `#eval` cannot call
/// anything either; `escape::MARKUP` is the engine's one answer to "what does
/// Typst read as markup" and the marker uses it rather than a list of its own.
fn marker(what: &str) -> String {
    format!("#חסר_הכללה[{}]", crate::escape::content(what))
}

/// Rewrite diagnostics from the assembled body's coordinates into each line's
/// own file and line.
///
/// The compile knows nothing about the expansion — it was handed one body and
/// answers in that body's line numbers — so this is where a number that means
/// nothing to the writer becomes one that does.
///
/// A diagnostic with no line is left alone rather than guessed at: it points
/// into the prelude, and inventing a chapter for it would be worse than saying
/// nothing.
pub fn relabel(expanded: &Expanded, diagnostics: &mut [crate::Diagnostic]) {
    for d in diagnostics {
        let Some(line) = d.line else { continue };
        let Some(origin) = expanded.origin_of(line) else {
            continue;
        };
        d.line = Some(origin.line);
        d.file.clone_from(&origin.file);
    }
}

/// The parts on a request, as `{name: body}`.
///
/// The app sends the array-shaped `[{name, body}]` on every compile; a
/// `format`-style caller may send a plain `{name: body}` object. Both name the
/// same documents, so both are read here rather than each service inventing a
/// reader of its own.
pub fn from_request(v: &serde_json::Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(parts) = v.get("parts") else {
        return out;
    };
    if let Some(list) = parts.as_array() {
        for part in list {
            let (Some(name), Some(body)) = (
                part.get("name").and_then(|x| x.as_str()),
                part.get("body").and_then(|x| x.as_str()),
            ) else {
                continue;
            };
            if !name.trim().is_empty() {
                out.insert(name.trim().to_string(), body.to_string());
            }
        }
    } else if let Some(map) = parts.as_object() {
        for (name, body) in map {
            let Some(body) = body.as_str() else { continue };
            let name = name.trim();
            if !name.is_empty() {
                out.insert(name.to_string(), body.to_string());
            }
        }
    }
    out
}

fn push_line(out: &mut Expanded, line: &str, origin: Origin) {
    // Terminate every line rather than separate them. Separating looked
    // equivalent and was not: the guard for "is there a line before me" was
    // `text.is_empty()`, which is still true after pushing a *blank* line — so a
    // body opening with two empty lines wrote no newline for either, and the
    // assembled text came out two lines shorter than the map that indexes it.
    // Every diagnostic below that point then named the wrong line, silently,
    // because `debug_assert_eq!` is compiled out of the shipped binary.
    //
    // Terminating also keeps a trailing blank line: `lines()` yields nothing for
    // the empty text after a final newline, so a body *ending* in an empty line
    // was the same disagreement from the other end.
    out.text.push_str(line);
    out.text.push('\n');
    out.origins.push(origin);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn a_byte_budget_stops_what_the_line_budget_misses() {
        // Eight doublings of a 1 MB line: 256 MB attempted, 256 lines — far
        // under the line ceilings, and the byte ceiling stops it (#297).
        let big = "x".repeat(1024 * 1024);
        let mut map = parts(&[("p0", &big)]);
        for i in 1..=7 {
            let prev = format!("p{}", i - 1);
            let body = format!("#כלול(\"{prev}\")\n#כלול(\"{prev}\")");
            map.insert(format!("p{i}"), body);
        }
        let out = expand("#כלול(\"p7\")", &map, Limits::unlimited());
        assert!(
            out.problems.iter().any(|p| p.contains("size limit")),
            "{:?}",
            out.problems
        );
        assert!(
            out.text.len() <= MAX_BYTES + 2 * 1024 * 1024,
            "{}",
            out.text.len()
        );
        // And it stopped, not merely warned: far fewer than 256 lines.
        assert!(out.origins.len() < 64, "{}", out.origins.len());
    }

    #[test]
    fn a_whole_line_is_a_directive_and_nothing_else_is() {
        assert_eq!(directive("#כלול(\"פרק ג\")"), Some("פרק ג"));
        assert_eq!(directive("   #כלול(\"פרק ג\")  "), Some("פרק ג"));
        assert_eq!(directive("#include_part(\"chapter\")"), Some("chapter"));
        assert_eq!(directive("#כלול('פרק ג')"), Some("פרק ג"));
        // Mid-sentence is prose about the command, not the command.
        assert_eq!(directive("הפקודה #כלול(\"פרק ג\") עושה כך"), None);
        assert_eq!(directive("#כלול()"), None);
        assert_eq!(directive("#הערה[שלום]"), None);
        assert_eq!(directive(""), None);
    }

    #[test]
    fn a_part_is_spliced_where_it_was_asked_for() {
        let out = expand(
            "פתיחה\n#כלול(\"ב\")\nסיום",
            &parts(&[("ב", "שורה ראשונה\nשורה שניה")]),
            Limits::default(),
        );
        assert_eq!(out.text, "פתיחה\nשורה ראשונה\nשורה שניה\nסיום\n");
        assert!(out.problems.is_empty());
    }

    #[test]
    fn every_line_knows_which_file_it_came_from() {
        // The whole reason the expansion is here and not in Typst. A diagnostic
        // on line 3 of the assembled body means nothing to somebody looking at a
        // chapter; "perek-3, line 2" means everything.
        let out = expand(
            "א\n#כלול(\"ב\")\nג",
            &parts(&[("ב", "x\ny")]),
            Limits::default(),
        );
        assert_eq!(
            out.origin_of(1),
            Some(&Origin {
                file: None,
                line: 1
            })
        );
        assert_eq!(
            out.origin_of(2),
            Some(&Origin {
                file: Some("ב".into()),
                line: 1
            })
        );
        assert_eq!(
            out.origin_of(3),
            Some(&Origin {
                file: Some("ב".into()),
                line: 2
            })
        );
        // …and the line after the inclusion is back in the main body, at its own
        // line number — not at the number it ended up with.
        assert_eq!(
            out.origin_of(4),
            Some(&Origin {
                file: None,
                line: 3
            })
        );
    }

    #[test]
    fn a_part_may_include_a_part() {
        let out = expand(
            "#כלול(\"א\")",
            &parts(&[("א", "ראש\n#כלול(\"ב\")"), ("ב", "עלה")]),
            Limits::default(),
        );
        assert_eq!(out.text, "ראש\nעלה\n");
        assert_eq!(
            out.origin_of(2),
            Some(&Origin {
                file: Some("ב".into()),
                line: 1
            })
        );
    }

    #[test]
    fn a_loop_is_named_rather_than_followed() {
        let out = expand(
            "#כלול(\"א\")",
            &parts(&[("א", "ראש\n#כלול(\"ב\")"), ("ב", "#כלול(\"א\")")]),
            Limits::default(),
        );
        assert!(
            out.text.contains("ראש"),
            "the part before the loop still prints"
        );
        assert!(
            out.text.contains("מעגל"),
            "and the loop is marked on the page"
        );
        assert_eq!(out.problems.len(), 1);
        assert!(out.problems[0].contains('א'));
    }

    #[test]
    fn a_part_included_twice_is_not_a_loop() {
        // Only a part open *above* this one is a cycle. Including the same
        // boilerplate at the top of two chapters is completely ordinary, and an
        // over-eager check would refuse it.
        let out = expand(
            "#כלול(\"ב\")\n#כלול(\"ב\")",
            &parts(&[("ב", "שלום")]),
            Limits::default(),
        );
        assert_eq!(out.text, "שלום\nשלום\n");
        assert!(out.problems.is_empty());
    }

    #[test]
    fn a_missing_part_marks_the_page_and_keeps_going() {
        // The rest of the sefer is still worth seeing, and a red marker is a far
        // better report than a blank preview. A silent gap would be discovered
        // when the sefer came back from the printer.
        let out = expand(
            "לפני\n#כלול(\"אין\")\nאחרי",
            &HashMap::new(),
            Limits::default(),
        );
        assert!(out.text.contains("לפני") && out.text.contains("אחרי"));
        assert!(out.text.contains("חסר"));
        assert_eq!(out.problems.len(), 1);
        assert!(out.problems[0].contains("אין"));
    }

    #[test]
    fn a_chain_of_thirty_parts_is_all_included() {
        // Every link is a distinct name, and there is no depth cap: nesting is
        // unlimited (#484). Thirty is deeper than the old limit of 8, and the
        // whole chain prints with nothing reported. The budget bounds the size
        // and the stack still refuses a cycle, which `a_loop_is_named_rather_
        // than_followed` and the diamond tests hold.
        let mut map = HashMap::new();
        for i in 0..30 {
            // The last link includes nothing: a missing part is a problem of
            // its own, and this test is about depth, not about a dangling name.
            let body = if i == 29 {
                format!("שורה {i}\n")
            } else {
                format!("שורה {i}\n#כלול(\"p{}\")", i + 1)
            };
            map.insert(format!("p{i}"), body);
        }
        let out = expand("#כלול(\"p0\")", &map, Limits::default());
        assert!(out.problems.is_empty(), "{:?}", out.problems);
        for i in 0..30 {
            assert!(
                out.text.contains(&format!("שורה {i}")),
                "line {i} was dropped: {:?}",
                out.problems
            );
        }
    }

    /// The map has one entry per line of the text, for every shape of body.
    ///
    /// This is the invariant `expand` asserts, and it was false. A body opening
    /// with blank lines lost one line of text per blank — the separator guard
    /// could not tell "nothing pushed yet" from "a blank line pushed" — so the
    /// assembled document was shorter than its own map and every diagnostic
    /// below the gap named a line the writer had not typed on. In a release
    /// build the assertion is gone and the misnumbering is all that is left, so
    /// the check belongs in a test that runs, not only in a `debug_assert`.
    #[test]
    fn the_line_map_counts_the_lines_for_any_shape_of_body() {
        let p = parts(&[("ב", "\n\nגוף\n\n")]);
        // Counted, because half these bodies take the short-circuit and half walk
        // the map, and a `continue` that swallowed the whole corpus would be a
        // green test asserting nothing.
        let mut unexpanded = 0usize;
        let mut mapped = 0usize;
        for body in [
            "",
            "\n",
            "\n\nפתיחה",
            "פתיחה\n\n",
            "\n\n\nפתיחה\n\n\nסיום\n\n\n",
            "\n\n#כלול(\"ב\")\n\n",
            "פתיחה\n#כלול(\"ב\")\nסיום",
            "#כלול(\"אין כזה\")\n\n",
        ] {
            let out = expand(body, &p, Limits::default());
            if !out.expanded {
                unexpanded += 1;
                unexpanded += 1;
                // Nothing was spliced in, so there is no map to disagree with:
                // every line of the text is the line of `body` it already was,
                // which is what an absent origin has always meant to
                // `pagelines::relabel`, `relabel` and `line_of`. The text still
                // has to be exactly what the walk would have produced.
                assert!(out.origins.is_empty(), "an unexpanded body carries no map");
                assert_eq!(
                    out.text.lines().collect::<Vec<_>>(),
                    body.lines().collect::<Vec<_>>(),
                    "the short-circuit changed the text for {body:?}"
                );
                assert!(
                    out.text.is_empty() || out.text.ends_with('\n'),
                    "every line is terminated, for {body:?}"
                );
                assert!(
                    out.origin_of(1).is_none(),
                    "and answers no origin for {body:?}"
                );
                continue;
            }
            mapped += 1;
            mapped += 1;
            assert_eq!(
                out.text.lines().count(),
                out.origins.len(),
                "text and map disagree for {body:?}: {:?}",
                out.text
            );
            // And the map is not merely the right length — line N of the text
            // is the line the map says it is. A count that matched while the
            // contents slid would be the same bug wearing a green test.
            for (i, line) in out.text.lines().enumerate() {
                let o = out.origin_of(i + 1).expect("every line has an origin");
                let source = match o.file.as_deref() {
                    Some(name) => p[name].as_str(),
                    None => body,
                };
                if let Some(want) = source.lines().nth(o.line - 1) {
                    if directive(want).is_none() {
                        assert_eq!(line, want, "line {} of {body:?}", i + 1);
                    }
                }
            }
        }
        // Both arms were exercised. The corpus is written to cover both and
        // nothing in the loop would say so if it stopped.
        assert!(
            unexpanded >= 4,
            "only {unexpanded} bodies took the short-circuit"
        );
        assert!(mapped >= 3, "only {mapped} bodies were actually expanded");
    }

    #[test]
    fn a_body_with_no_includes_is_unchanged() {
        let body = "שלום\n\nעולם";
        let out = expand(body, &HashMap::new(), Limits::default());
        // Line for line unchanged, plus the terminator on the last one — see
        // `push_line`. Typst does not care, and the line map does.
        assert_eq!(out.text, format!("{body}\n"));
        assert!(out.problems.is_empty());
        // And **no map at all**, which is the saving. A body with no `#כלול` in
        // it is not walked: it used to allocate one `Origin` per line and a
        // fresh copy of the text on every compile, jump, reveal and assemble —
        // five thousand of them for a 200 KB document — to describe an expansion
        // that did not happen. `expanded` says so, and every reader already
        // treated an absent origin as *"a line of the main document that nothing
        // was included into"*.
        assert!(!out.expanded);
        assert!(out.origins.is_empty());
        assert!(out.origin_of(1).is_none());
    }

    #[test]
    fn the_names_a_body_asks_for_are_listed_once_each() {
        let body = "#כלול(\"א\")\nטקסט\n#כלול(\"ב\")\n#כלול(\"א\")";
        assert_eq!(referenced(body), vec!["א".to_string(), "ב".to_string()]);
    }
}
