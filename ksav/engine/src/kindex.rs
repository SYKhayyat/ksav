//! The one per-document scan and note index (#238).
//!
//! # Why this exists
//!
//! Two services already keep a document edit by edit, under a `doc` key the
//! editor's mirrors send: the note index (`noteindex.rs`, the `notes` service)
//! and the scan (`scandoc.rs`, the `scan` service). Every other reader of a
//! document's markup was still building it from the text it was handed, whole,
//! on every ask:
//!
//! - `structure` (#444) runs `scan_bytes` + `nodes` for the call tree, and
//!   `noteindex::Doc::new(text, Rules::app()).notes()` for the note list;
//! - `noteflow` does the same for the note pairing it answers from.
//!
//! `structure` is asked on every keystroke and every caret move (the context
//! strip), so a sefer paid a full lex and a full Typst parse per keystroke
//! (`kperf`, issue #238). Nothing is wrong with either answer — the cost is
//! that the *same* document was read again and again, and that a caret move
//! that changed no text read it again too.
//!
//! # What this owns
//!
//! One table of open documents, keyed by the same `doc` key the editor's
//! mirrors already send with `notes` and `scan`. For each held document:
//!
//! - the note index, as `noteindex::Doc` — the incremental Typst tree the
//!   `notes` service edits (`Doc::edit`) and reads (`Doc::rows`);
//! - the byte scan, `Scan` (`Facts` and the call tree `nodes`), built on the
//!   first reader's ask and **dropped on every edit**, because the byte scan
//!   has no incremental path: it is rebuilt from the text, which is the honest
//!   answer for a reader that needs one.
//!
//! # The rule that keeps it honest
//!
//! A held answer is only ever served for the exact text it was built from.
//! `with_whole` compares the held text with the text the caller passed — byte
//! for byte — and on any difference builds the answer from the caller's text
//! instead. There is no "close enough", no length-only check and no reuse
//! across an edit: a stale answer is worse than a slow one, so an edited
//! document never sees the index of the text before the edit.
//!
//! The read path never replaces a live entry either. A reader that asks about
//! some other text gets a fresh answer and, when the key has no entry at all,
//! opens one; an entry the mirrors are editing is theirs to edit, and a reader
//! that overwrote it would be handing the next edit offsets from a text that is
//! not the one the edit was measured against.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::docnodes::{nodes, Node};
use crate::noteindex::{Doc, NoteRow, Rules};
use crate::scan::{scan_bytes, Facts};

/// The byte scan of one text: its facts, and the call tree read off them.
pub(crate) struct Scan {
    pub(crate) facts: Facts,
    pub(crate) nodes: Vec<Node>,
}

// Byte scans built in this thread, so a test can count the work a reader
// costs instead of timing it (`kperf`'s rule: count steps, not milliseconds).
#[cfg(test)]
thread_local! {
    static SCAN_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl Scan {
    fn of(text: &str) -> Scan {
        let facts = scan_bytes(text, false);
        let nodes = nodes(text, &facts);
        Scan { facts, nodes }
    }
}

/// One held document: the note index the `notes` service edits, and the byte
/// scan of the text that note index holds.
pub(crate) struct Held {
    pub(crate) doc: Doc,
    /// The byte scan of `doc.text()`. `None` until a reader needs it and
    /// after every edit, so it can only ever describe the text the document
    /// holds now.
    scan: Option<Scan>,
}

impl Held {
    fn new(text: &str, rules: Rules) -> Held {
        Held {
            doc: Doc::new(text, rules),
            scan: None,
        }
    }

    /// The byte scan of the held text, building it if this is the first ask
    /// since the text last changed.
    fn scan(&mut self) -> &Scan {
        if self.scan.is_none() {
            #[cfg(test)]
            SCAN_BUILDS.with(|c| c.set(c.get() + 1));
            let built = Scan::of(self.doc.text());
            self.scan = Some(built);
        }
        self.scan.as_ref().expect("just built")
    }

    /// The text the document holds, which is what any answer here is about.
    fn text(&self) -> &str {
        self.doc.text()
    }

    /// Forget the byte scan: the text changed, and the scan describes the text
    /// before the change (#238). The note index is not dropped — it is updated
    /// from the edit by `Doc::edit`.
    pub(crate) fn edited(&mut self) {
        self.scan = None;
    }
}

/// One answer read off a held document: the scan and the note rows of one
/// text. Both are borrowed from the document's own state, so nothing is copied
/// to read them.
pub(crate) struct Answer<'a> {
    pub(crate) scan: &'a Scan,
    pub(crate) notes: &'a [NoteRow],
}

/// How many documents are held open, as in `noteindex.rs` and `scandoc.rs`: a
/// page that goes away never says so, so without a bound every text ever
/// opened stays until the process exits (#296).
const MAX_OPEN: usize = 64;

struct Slot {
    used: u64,
    held: Arc<Mutex<Held>>,
}

#[derive(Default)]
struct Open {
    docs: HashMap<String, Slot>,
    clock: u64,
}

impl Open {
    fn touch(&mut self, name: &str) -> Option<Arc<Mutex<Held>>> {
        self.clock += 1;
        let now = self.clock;
        self.docs.get_mut(name).map(|slot| {
            slot.used = now;
            Arc::clone(&slot.held)
        })
    }

    /// The document held under `name`, without touching its place in the LRU.
    fn find(&self, name: &str) -> Option<Arc<Mutex<Held>>> {
        self.docs.get(name).map(|slot| Arc::clone(&slot.held))
    }

    /// Hold `held` under `name`, dropping the document asked about longest ago
    /// if there is no room. An existing entry for `name` is replaced.
    fn insert(&mut self, name: String, held: Arc<Mutex<Held>>) {
        if !self.docs.contains_key(&name) && self.docs.len() >= MAX_OPEN {
            let oldest = self
                .docs
                .iter()
                .min_by_key(|(_, slot)| slot.used)
                .map(|(name, _)| name.clone());
            if let Some(oldest) = oldest {
                self.docs.remove(&oldest);
            }
        }
        self.clock += 1;
        self.docs.insert(
            name,
            Slot {
                used: self.clock,
                held,
            },
        );
    }

    fn remove(&mut self, name: &str) {
        self.docs.remove(name);
    }
}

static DOCS: Mutex<Option<Open>> = Mutex::new(None);

fn with_table<T>(f: impl FnOnce(&mut Open) -> T) -> T {
    let mut docs = DOCS.lock().unwrap_or_else(|e| e.into_inner());
    f(docs.get_or_insert_with(Open::default))
}

// ------------------------------------------------------------- the table's door
//
// The `notes` service asks these; nothing else writes to the table.

/// The held document under `name`, marked as just asked about.
pub(crate) fn get(name: &str) -> Result<Arc<Mutex<Held>>, String> {
    with_table(|open| open.touch(name))
        .ok_or_else(|| format!("notes: no document is open as {name:?}"))
}

/// The held document under `name`, if any, without touching the LRU.
pub(crate) fn find(name: &str) -> Option<Arc<Mutex<Held>>> {
    with_table(|open| open.find(name))
}

/// Hold a freshly built document under `name`, replacing any entry there.
///
/// The lock is taken and dropped with the document's own lock not held, as in
/// `noteindex.rs::notes_request`: a request that is busy answering from the
/// copy it holds is not made to wait for the table.
pub(crate) fn hold(name: &str, doc: Doc) {
    let held = Arc::new(Mutex::new(Held { doc, scan: None }));
    with_table(|open| open.insert(name.to_owned(), held));
}

/// Forget the document under `name`.
pub(crate) fn close(name: &str) {
    with_table(|open| open.remove(name));
}

// ------------------------------------------------------------- the readers

/// Answer a question about `text`'s scan and note list.
///
/// `name` is the document key the editor's mirrors use for this document, when
/// the caller has one. The held answer is served only when the held text is
/// `text` **exactly**; anything else is built from `text` — a live entry is
/// never overwritten from here, and a key with no entry is opened so the next
/// ask for the same text is a hit.
///
/// The closure runs with the document's own lock held: an edit to that
/// document waits for the reader, which is the point — the answer and the text
/// it is about cannot come apart.
pub(crate) fn with_whole<R>(
    name: Option<&str>,
    text: &str,
    rules: Rules,
    f: impl FnOnce(&Answer<'_>) -> R,
) -> R {
    let held: Arc<Mutex<Held>> = match name {
        Some(name) => match find(name) {
            Some(held) => {
                let same = {
                    let held = held.lock().unwrap_or_else(|e| e.into_inner());
                    held.text() == text
                };
                if same {
                    held
                } else {
                    let fresh = Arc::new(Mutex::new(Held::new(text, rules)));
                    // The key is already held for another text: answer from the
                    // fresh copy and leave the entry alone. The mirrors are
                    // editing that entry, and their next edit is in the
                    // coordinates of *their* text, not this one.
                    return read(&fresh, f);
                }
            }
            None => {
                let fresh = Arc::new(Mutex::new(Held::new(text, rules)));
                with_table(|open| open.insert(name.to_owned(), Arc::clone(&fresh)));
                fresh
            }
        },
        None => Arc::new(Mutex::new(Held::new(text, rules))),
    };
    read(&held, f)
}

fn read<R>(held: &Arc<Mutex<Held>>, f: impl FnOnce(&Answer<'_>) -> R) -> R {
    let mut held = held.lock().unwrap_or_else(|e| e.into_inner());
    let notes = held.doc.rows();
    let scan = held.scan();
    f(&Answer {
        scan,
        notes: &notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(name: &str, text: &str) {
        hold(name, Doc::new(text, Rules::app()));
    }

    fn notes_of(name: Option<&str>, text: &str) -> Vec<(usize, usize)> {
        with_whole(name, text, Rules::app(), |answer| {
            answer.notes.iter().map(|n| (n.from, n.to)).collect()
        })
    }

    fn headings_of(name: Option<&str>, text: &str) -> usize {
        with_whole(name, text, Rules::app(), |answer| {
            answer
                .scan
                .nodes
                .iter()
                .filter(|n| matches!(&n.role, crate::docnodes::Role::Heading { .. }))
                .count()
        })
    }

    #[test]
    fn a_held_document_answers_its_own_text_without_reading_it_again() {
        let text = "א#הערה[ב]\n#כותרת1[ראשון]\nג";
        open("kindex-own", text);
        SCAN_BUILDS.with(|c| c.set(0));
        assert_eq!(notes_of(Some("kindex-own"), text).len(), 1);
        assert_eq!(headings_of(Some("kindex-own"), text), 1);
        let steps = SCAN_BUILDS.with(|c| c.get());
        assert_eq!(steps, 1, "the scan is built once, for two readers");
        // Asked twice: the scan is the one built on the first ask, not a new
        // one. (Counted by the scan being kept in the entry.)
        let kept = find("kindex-own").expect("held");
        assert!(
            kept.lock().unwrap().scan.is_some(),
            "the byte scan is kept once built"
        );
        close("kindex-own");
    }

    /// The rule the whole cache rests on: an edited document never gets the
    /// answer for the text before the edit — not the note list and not the
    /// scan.
    #[test]
    fn an_edited_document_never_gets_the_index_of_the_text_before_the_edit() {
        let before = "א#הערה[ב]\nג";
        let after = "א#הערה[ב]\n#כותרת1[ראשון]\nג";
        open("kindex-edit", before);
        let held = find("kindex-edit").expect("held");
        assert_eq!(
            with_whole(Some("kindex-edit"), before, Rules::app(), |a| {
                a.notes.len()
            }),
            1
        );
        assert_eq!(headings_of(Some("kindex-edit"), before), 0);

        // The writer types the heading. The mirror's edit lands in the held
        // document, exactly as the `notes` service applies it (UTF-16 offsets,
        // as everywhere on this wire).
        let at: usize = before[..before.find('ג').expect("the last line")]
            .chars()
            .map(char::len_utf16)
            .sum();
        {
            let mut held = held.lock().unwrap();
            held.doc
                .edit(at, at, "#כותרת1[ראשון]\n")
                .expect("an edit at the caret");
            held.edited();
        }
        // The whole-text reader of the new text: the heading is there, and the
        // note count is still one (the edit did not touch it).
        assert_eq!(headings_of(Some("kindex-edit"), after), 1);
        assert_eq!(notes_of(Some("kindex-edit"), after).len(), 1);

        // And the same question asked about the *old* text again — the stale
        // ask — is answered from the old text, not from the held new one.
        assert_eq!(headings_of(Some("kindex-edit"), before), 0);
        assert_eq!(notes_of(Some("kindex-edit"), before).len(), 1);
        close("kindex-edit");
    }

    #[test]
    fn a_stale_held_document_is_not_answered_for_a_changed_text() {
        let held_text = "א#הערה[ב]";
        let asked = "א#הערה[ב] ג#הערת_מקור[ד]";
        open("kindex-stale", held_text);
        // Two notes in the asked text, one in the held text: the answer is the
        // asked text's.
        assert_eq!(notes_of(Some("kindex-stale"), asked).len(), 2);
        // The held entry is the mirrors' to edit and is left as it was.
        let text_of_held = {
            let held = find("kindex-stale").expect("held");
            let held = held.lock().unwrap();
            held.text().to_owned()
        };
        assert_eq!(text_of_held, held_text);
        close("kindex-stale");
    }

    #[test]
    fn a_reader_of_an_unheld_key_opens_it_for_the_next_one() {
        let text = "#כותרת1[ראשון]";
        assert!(find("kindex-fresh").is_none());
        assert_eq!(headings_of(Some("kindex-fresh"), text), 1);
        assert!(
            find("kindex-fresh").is_some(),
            "the first reader opens the document"
        );
        assert_eq!(headings_of(Some("kindex-fresh"), text), 1);
        close("kindex-fresh");
    }

    #[test]
    fn the_document_asked_about_longest_ago_makes_room() {
        // One past the bound is what makes room: MAX_OPEN documents fit.
        for n in 0..=MAX_OPEN {
            open(&format!("kindex-lru-{n}"), "");
        }
        // "kindex-lru-0" is the oldest, so it is the one dropped.
        assert!(find("kindex-lru-0").is_none());
        assert!(find("kindex-lru-1").is_some());
        for n in 0..=MAX_OPEN {
            close(&format!("kindex-lru-{n}"));
        }
    }
}
