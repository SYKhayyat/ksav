//! The words a range of a document prints, with its markup taken out (#373).
//!
//! The one answer `app/src/plaintext.ts` used to give in TypeScript, over the
//! wire: every comment, call, argument list and content-group bracket becomes a
//! single space, runs of whitespace collapse, and Typst's native heading
//! markers (`= `) go. The offsets in and out are UTF-16, as in `scan.rs` and
//! `noteindex.rs`: the editor's. The TypeScript module is deleted (#373); this is
//! the only implementation now, and the view asks it through `words`.
//!
//! The long-way definition that held the answer still (`wordsTheLongWay` in
//! `app/test/plaintextcost.test.mjs`) lives here as `tests::long_way` and is
//! held against the fast path over the corpus.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::scan::{scan_bytes, Facts};

/// `words`: `{text, from?, to?}` → `{words}`.
///
/// `from` and `to` are UTF-16 offsets into `text`; the whole document when
/// absent. The engine scans the whole text and answers for the range, so a
/// range that cuts through a call sees the call's markup as the document does.
///
/// `{text, ranges: [[from, to], …]}` → `{words: [ … ]}`: many ranges of one
/// document, scanned once. The notes pane asks for the words of every note in
/// the sefer — a few thousand — and doing that as one request per note was a
/// few thousand round trips per redraw of the pane. The answer for a range is
/// the same as asking `words` about it on its own.
pub fn words_request(input_json: &str) -> crate::services::Reply {
    let value: Value = match serde_json::from_str(input_json) {
        Ok(value) => value,
        Err(error) => {
            return crate::services::Reply::fail(format!("malformed words request: {error}"));
        }
    };
    let Some(text) = value.get("text").and_then(Value::as_str) else {
        return crate::services::Reply::fail("malformed words request: text must be a string");
    };
    if let Some(ranges) = value.get("ranges") {
        return words_many_request(text, ranges);
    }
    let length = text.encode_utf16().count();
    let from = value.get("from").and_then(Value::as_u64).unwrap_or(0) as usize;
    let to = value
        .get("to")
        .and_then(Value::as_u64)
        .map_or(length, |v| v as usize);
    match words(text, from, to) {
        Ok(words) => crate::services::Reply::ok(json!({ "words": words })),
        Err(why) => crate::services::Reply::fail(format!("words: {why}")),
    }
}

/// Every markup range of `text`, from one scan.
///
/// As `spans.ts::scanUncached`: the comments a scan carries are the recovery
/// pass's when the strict pass says the document is unbalanced.
fn markup_for(text: &str) -> Vec<(usize, usize)> {
    let mut strict = scan_bytes(text, false);
    let recovery = strict.needs_recovery.then(|| scan_bytes(text, true));
    let comments = match recovery {
        Some(rec) => rec.comments,
        None => std::mem::take(&mut strict.comments),
    };
    markup_of(text, &strict, &comments)
}

/// The words of several ranges of one text, with the scan done once.
fn words_many_request(text: &str, ranges: &Value) -> crate::services::Reply {
    let Some(list) = ranges.as_array() else {
        return crate::services::Reply::fail("words: ranges must be an array of [from, to] pairs");
    };
    let markup = markup_for(text);
    let mut out: Vec<String> = Vec::with_capacity(list.len());
    for pair in list {
        let Some(ends) = pair.as_array() else {
            return crate::services::Reply::fail(
                "words: ranges must be an array of [from, to] pairs",
            );
        };
        if ends.len() != 2 {
            return crate::services::Reply::fail("words: a range must be a [from, to] pair");
        }
        let (Some(from), Some(to)) = (ends[0].as_u64(), ends[1].as_u64()) else {
            return crate::services::Reply::fail("words: a range must be two whole numbers");
        };
        let (from, to) = (from as usize, to as usize);
        if from > to {
            return crate::services::Reply::fail("words: a range must not end before it starts");
        }
        let (Some(from_b), Some(to_b)) = (utf16_to_byte(text, from), utf16_to_byte(text, to))
        else {
            return crate::services::Reply::fail("words: a range is not a character boundary");
        };
        out.push(plain_text_in(text, &markup, from_b, to_b));
    }
    crate::services::Reply::ok(json!({ "words": out }))
}

/// The words of `text` between UTF-16 offsets `from` and `to`.
pub fn words(text: &str, from: usize, to: usize) -> Result<String, String> {
    if from > to {
        return Err("a range must not end before it starts".to_owned());
    }
    let from_b = utf16_to_byte(text, from)
        .ok_or_else(|| format!("offset {from} is not a character boundary"))?;
    let to_b = utf16_to_byte(text, to)
        .ok_or_else(|| format!("offset {to} is not a character boundary"))?;
    let markup = markup_for(text);
    Ok(plain_text_in(text, &markup, from_b, to_b))
}

/// The words of the byte range `from_b..to_b` of `text`, given the scan's markup
/// ranges.
///
/// The half of [`words`] a caller that already holds a scan and its markup asks
/// — `linked.rs` reads the title words of every heading without rescanning the
/// document once per heading. Offsets here are bytes, as in the scan they came
/// from; [`words`] converts the client's UTF-16 at its own edge.
pub(crate) fn plain_text_in(
    text: &str,
    markup: &[(usize, usize)],
    from_b: usize,
    to_b: usize,
) -> String {
    let mut out = String::new();
    let first = markup.partition_point(|r| r.1 <= from_b);
    let mut at = from_b;
    for &(a, b) in &markup[first..] {
        if a >= to_b {
            break;
        }
        let end = a.max(from_b);
        if end > at {
            out.push_str(&text[at..end]);
        }
        out.push(' ');
        at = at.max(b.min(to_b));
    }
    if at < to_b {
        out.push_str(&text[at..to_b]);
    }
    let stripped = strip_headings(&out);
    collapse_space(&stripped)
}

/// Every range of the text that is markup rather than words, merged and sorted.
pub(crate) fn markup_of(
    text: &str,
    facts: &Facts,
    comments: &[crate::scan::Range],
) -> Vec<(usize, usize)> {
    let len = text.len();
    let mut out: Vec<(usize, usize)> = Vec::new();
    let mut add = |a: usize, b: usize| {
        let lo = a.min(len);
        let hi = b.min(len);
        if hi > lo {
            out.push((lo, hi));
        }
    };
    for c in comments {
        add(c.from, c.to);
    }
    let groups = &facts.content_groups;
    let closes: HashMap<usize, usize> = facts.closes.iter().copied().collect();
    for n in &facts.heads {
        // The `#` and the name.
        add(n.from, n.name_to);
        // The argument list from its opening paren up to each content group
        // inside it; a group nested in the one just passed is content already
        // kept, so masking to it would eat the words between the two.
        let at = skip_space_tab(text, n.name_to);
        if text.as_bytes().get(at) == Some(&b'(') {
            if let Some(&close) = closes.get(&at) {
                let args_from = at + 1;
                let args_to = close;
                let mut cursor = at;
                let start = groups.partition_point(|g| g.from <= args_from);
                for g in &groups[start..] {
                    if g.from > args_to {
                        break;
                    }
                    if g.to > args_to || g.from < cursor {
                        continue;
                    }
                    add(cursor, g.from);
                    cursor = g.to;
                }
                add(cursor, args_to + 1);
            }
        }
    }
    // The brackets around every content group, not what is inside them.
    for g in groups {
        add(g.from.saturating_sub(1), g.from);
        add(g.to, g.to + 1);
    }
    out.sort_by_key(|r| r.0);
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (a, b) in out {
        if let Some(last) = merged.last_mut() {
            if a <= last.1 {
                last.1 = last.1.max(b);
                continue;
            }
        }
        merged.push((a, b));
    }
    merged
}

fn skip_space_tab(text: &str, mut i: usize) -> usize {
    let bytes = text.as_bytes();
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
        i += 1;
    }
    i
}

fn utf16_to_byte(text: &str, at: usize) -> Option<usize> {
    let mut seen = 0;
    for (i, ch) in text.char_indices() {
        if seen == at {
            return Some(i);
        }
        seen += ch.len_utf16();
        if seen > at {
            return None;
        }
    }
    (seen == at).then_some(text.len())
}

/// JavaScript's `\s`: what `plainTextIn` collapses and trims.
fn is_space(c: char) -> bool {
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

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `text.replace(/^\s*=+\s/gm, " ")` — Typst's native heading markers.
fn strip_headings(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let line_start = i == 0 || is_line_terminator(chars[i - 1]);
        if line_start {
            let mut j = i;
            while j < chars.len() && is_space(chars[j]) {
                j += 1;
            }
            if j < chars.len() && chars[j] == '=' {
                let mut k = j;
                while k < chars.len() && chars[k] == '=' {
                    k += 1;
                }
                if k < chars.len() && is_space(chars[k]) {
                    out.push(' ');
                    i = k + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// `text.replace(/\s+/g, " ").trim()`.
fn collapse_space(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if is_space(ch) {
            if !out.ends_with(' ') {
                out.push(' ');
            }
        } else {
            out.push(ch);
        }
    }
    out.trim_matches(' ').to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(text: &str) -> String {
        words(text, 0, text.encode_utf16().count()).expect("valid range")
    }

    #[test]
    fn the_nested_argument_sentence_comes_back_whole() {
        assert_eq!(
            of("#סימן(\"א\", [דיני #הדגשה[תפילה] בבוקר])"),
            "דיני תפילה בבוקר"
        );
        assert_eq!(
            of("#סימן(\"א\", [דיני #הדגשה[תפילה #הדגשה[עמוקה] כאן] בבוקר])"),
            "דיני תפילה עמוקה כאן בבוקר"
        );
    }

    #[test]
    fn markup_comments_and_brackets_become_spaces() {
        assert_eq!(of("#הדגשה[חזק] ועוד"), "חזק ועוד");
        assert_eq!(of("// הערה\nטקסט"), "טקסט");
        assert_eq!(of("/* בלוק */ אחרי"), "אחרי");
        assert_eq!(of("#צבע(rgb(\"#b91c1c\"))[אדום]"), "אדום");
        assert_eq!(of("#סימן(\"א\", [דיני תפילה])"), "דיני תפילה");
        assert_eq!(of("#כלול(\"פרק ג\")"), "");
        assert_eq!(of("#הדגשה[א]#הדגשה[ב]"), "א ב");
        assert_eq!(of("= כותרת\nגוף"), "כותרת גוף");
        assert_eq!(
            of("שתי מילים // והערה\n\tועוד\u{a0}אחת"),
            "שתי מילים ועוד אחת"
        );
    }

    #[test]
    fn a_range_is_the_same_words_the_document_has_there() {
        let text = "פתיחה #הדגשה[חזק] וסוף";
        let whole = of(text);
        assert_eq!(whole, "פתיחה חזק וסוף");
        let at = |needle: &str| text[..text.find(needle).unwrap()].encode_utf16().count();
        let strong = at("חזק");
        assert_eq!(words(text, strong, strong + 4).unwrap(), "חזק");
        assert_eq!(
            words(text, at("וסוף"), text.encode_utf16().count()).unwrap(),
            "וסוף"
        );
        assert_eq!(words(text, 0, 0).unwrap(), "");
    }

    #[test]
    fn utf16_offsets_and_refusals() {
        let text = "𝔸 #הערה[ב]";
        // 𝔸 is two UTF-16 units; the body's words are after the call's head.
        assert_eq!(words(text, 0, text.encode_utf16().count()).unwrap(), "𝔸 ב");
        assert_eq!(words(text, 3, 3).unwrap(), "");
        assert!(
            words(text, 0, 1).is_err(),
            "a cut inside a surrogate pair is refused"
        );
        let refused: Value =
            serde_json::from_str(&words_request(&json!({ "text": 7 }).to_string()).json()).unwrap();
        assert_eq!(refused["ok"], false);
        let answer: Value = serde_json::from_str(
            &words_request(&json!({ "text": "#הדגשה[א]" }).to_string()).json(),
        )
        .unwrap();
        assert_eq!(answer["words"], "א");
    }

    /// The definition written out the long way: every markup range, clipped to
    /// the range asked about, sorted, merged, then cut out of the text. The
    /// fast answer above is held to this over the repository's own corpus.
    ///
    /// Moved here from `app/test/plaintextcost.test.mjs` with the deletion of
    /// `plaintext.ts` (#373): it was written to hold a refactor still, not to
    /// bless the broken nested-argument answer.
    fn long_way(text: &str, from: usize, to: usize) -> String {
        let from_b = utf16_to_byte(text, from).unwrap();
        let to_b = utf16_to_byte(text, to).unwrap();
        let mut strict = scan_bytes(text, false);
        let recovery = strict.needs_recovery.then(|| scan_bytes(text, true));
        let comments = match recovery {
            Some(rec) => rec.comments,
            None => std::mem::take(&mut strict.comments),
        };
        let groups = &strict.content_groups;
        let mut out: Vec<(usize, usize)> = Vec::new();
        let mut add = |a: usize, b: usize| {
            let lo = a.max(from_b).min(to_b);
            let hi = b.max(from_b).min(to_b);
            if hi > lo {
                out.push((lo, hi));
            }
        };
        for c in &comments {
            add(c.from, c.to);
        }
        let closes: std::collections::HashMap<usize, usize> =
            strict.closes.iter().copied().collect();
        for head in &strict.heads {
            add(head.from, head.name_to);
            let at = skip_space_tab(text, head.name_to);
            if text.as_bytes().get(at) == Some(&b'(') {
                if let Some(&close) = closes.get(&at) {
                    let args_from = at + 1;
                    let args_to = close;
                    let mut inner: Vec<_> = groups
                        .iter()
                        .filter(|g| g.from > args_from && g.to <= args_to)
                        .collect();
                    inner.sort_by_key(|g| g.from);
                    let mut cursor = at;
                    for g in inner {
                        if g.from < cursor {
                            continue;
                        }
                        add(cursor, g.from);
                        cursor = g.to;
                    }
                    add(cursor, args_to + 1);
                }
            }
        }
        for g in groups {
            add(g.from.saturating_sub(1), g.from);
            add(g.to, g.to + 1);
        }
        out.sort_by_key(|r| r.0);
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for (a, b) in out {
            if let Some(last) = merged.last_mut() {
                if a <= last.1 {
                    last.1 = last.1.max(b);
                    continue;
                }
            }
            merged.push((a, b));
        }
        let mut prose = String::new();
        let mut at = from_b;
        for (a, b) in merged {
            if a > at {
                prose.push_str(&text[at..a]);
            }
            prose.push(' ');
            at = at.max(b);
        }
        if at < to_b {
            prose.push_str(&text[at..to_b]);
        }
        collapse_space(&strip_headings(&prose))
    }

    #[test]
    fn the_words_are_the_long_ways_over_the_corpus() {
        let fixture: Value =
            serde_json::from_str(include_str!("../tests/fixtures/note-oracle.json"))
                .expect("note-oracle.json parses");
        let docs = fixture["docs"].as_array().expect("docs");
        let mut checked = 0usize;
        let mut seed: u64 = 0xa11ce;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        let mut bad = Vec::new();
        for doc in docs {
            let text = doc["text"].as_str().expect("text");
            let len = text.encode_utf16().count();
            let mut ranges = vec![(0usize, len)];
            for _ in 0..6 {
                let a = next() % (len + 1);
                let b = a + next() % (len - a + 1);
                if utf16_to_byte(text, a).is_some() && utf16_to_byte(text, b).is_some() {
                    ranges.push((a, b));
                }
            }
            for (from, to) in ranges {
                let got = words(text, from, to).expect("valid range");
                let want = long_way(text, from, to);
                checked += 1;
                if got != want && bad.len() < 10 {
                    bad.push(format!(
                        "{} {from}..{to}: {got:?} against {want:?}",
                        doc["id"].as_str().unwrap_or("?")
                    ));
                }
            }
        }
        assert!(checked > 5000, "only {checked} ranges checked");
        assert!(
            bad.is_empty(),
            "{} ranges disagree:\n{}",
            bad.len(),
            bad.join("\n")
        );
    }

    /// `words` takes and answers UTF-16 offsets, and its scan facts are bytes
    /// (#443). Hebrew+nikud and an emoji before the markup move the two apart.
    #[test]
    fn words_range_is_utf16_across_hebrew_nikud_and_an_astral_character() {
        let text = "😀 שָׁלוֹם #הדגשה[חָשׁוּב] סוֹף";
        let len = text.encode_utf16().count();
        assert_eq!(words(text, 0, len).unwrap(), "😀 שָׁלוֹם חָשׁוּב סוֹף");
        let from = text[..text.find("שָׁלוֹם").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum::<usize>();
        let to = text[..text.find("סוֹף").unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum::<usize>()
            + "סוֹף".chars().map(char::len_utf16).sum::<usize>();
        assert_eq!(words(text, from, to).unwrap(), "שָׁלוֹם חָשׁוּב סוֹף");
    }

    /// Many ranges of one text in one request: the answer for each is the
    /// answer a request for that range alone gives, and the scan is done once.
    #[test]
    fn many_ranges_answer_each_as_its_own_request_does() {
        let text = "פתיחה #הדגשה[חזק] וסוף #הערה[הערה כאן] ועוד";
        let at = |needle: &str| text[..text.find(needle).unwrap()].encode_utf16().count();
        let len = text.encode_utf16().count();
        let ranges = vec![
            (0usize, len),
            (at("חזק"), at("חזק") + 3),
            (at("הערה כאן"), at("הערה כאן") + 8),
            (at("ועוד"), len),
            (0, 0),
        ];
        let wanted: Vec<Value> = ranges.iter().map(|(a, b)| json!([a, b])).collect();
        let answer: Value = serde_json::from_str(
            &words_request(&json!({ "text": text, "ranges": wanted }).to_string()).json(),
        )
        .unwrap();
        assert_eq!(answer["ok"], true, "{answer}");
        let got = answer["words"].as_array().expect("an array of words");
        for (i, (from, to)) in ranges.iter().enumerate() {
            assert_eq!(
                got[i].as_str().unwrap(),
                words(text, *from, *to).unwrap(),
                "range {from}..{to}"
            );
        }
        let bad: Value = serde_json::from_str(
            &words_request(&json!({ "text": text, "ranges": [[9, 1]] }).to_string()).json(),
        )
        .unwrap();
        assert_eq!(bad["ok"], false);
        let bad: Value = serde_json::from_str(
            &words_request(&json!({ "text": text, "ranges": "nope" }).to_string()).json(),
        )
        .unwrap();
        assert_eq!(bad["ok"], false);
    }
}
