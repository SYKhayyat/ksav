//! Randomized differential test: the stateful scan's spliced answer must equal
//! a fresh whole scan of the edited text, on documents built from the lexer's
//! hard cases — nested brackets, strings, comments, keyword lines, stray
//! closers, niqqud and mixed Hebrew/English.

use ksav_engine::services;
use serde_json::{json, Value};

fn call(request: Value) -> Value {
    serde_json::from_str(&services::call("scan", &request.to_string())).expect("scan returns JSON")
}

fn stateless(text: &str) -> Value {
    let answer = call(json!({ "text": text }));
    assert_eq!(answer["ok"], true, "the stateless scan refused: {answer}");
    let mut object = answer.as_object().expect("an object").clone();
    object.remove("ok");
    Value::Object(object)
}

fn open(doc: &str, text: &str) -> Value {
    let answer = call(json!({ "doc": doc, "text": text }));
    assert_eq!(answer["ok"], true, "opening refused: {answer}");
    let mut object = answer.as_object().expect("an object").clone();
    object.remove("ok");
    Value::Object(object)
}

fn edit(doc: &str, from: usize, to: usize, insert: &str) -> Value {
    let answer = call(json!({
        "doc": doc,
        "edit": { "from": from, "to": to, "insert": insert },
    }));
    assert_eq!(answer["ok"], true, "edit refused: {answer}");
    answer
}

fn close(doc: &str) {
    let _ = call(json!({ "doc": doc, "close": true }));
}

/// The client's half of the protocol.
fn apply(previous: &Value, answer: &Value) -> Value {
    if answer["changed"] == json!(false) {
        let mut whole = answer.clone();
        if let Value::Object(object) = &mut whole {
            object.remove("ok");
            object.remove("changed");
        }
        return whole;
    }
    assert_eq!(answer["changed"], json!(true), "{answer}");
    let window = &answer["window"];
    let length = answer["text_length"].as_u64().unwrap() as usize;
    let head = answer["head"].as_u64().unwrap() as usize;
    let tail = answer["tail"].as_u64().unwrap() as usize;
    let delta = answer["shift"].as_i64().unwrap();
    let old_len = previous["text_length"].as_u64().unwrap() as usize;

    let shift_keyed = |v: &Value, by: i64, keys: &[&str]| -> Value {
        let mut v = v.clone();
        if let Some(object) = v.as_object_mut() {
            for key in keys {
                if let Some(x) = object.get(*key).and_then(Value::as_u64) {
                    object.insert((*key).to_owned(), json!((x as i64 + by).max(0) as u64));
                }
            }
        }
        v
    };
    let ranges = |key: &str| -> Vec<Value> {
        let old = previous[key].as_array().cloned().unwrap_or_default();
        let win = window[key].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["from"].as_u64().unwrap() as usize) < head {
                out.push(v.clone());
            }
        }
        for v in &win {
            out.push(shift_keyed(
                v,
                head as i64,
                &["from", "to", "nameFrom", "nameTo"],
            ));
        }
        if tail < old_len {
            for v in &old {
                if (v["from"].as_u64().unwrap() as usize) >= tail {
                    out.push(shift_keyed(v, delta, &["from", "to", "nameFrom", "nameTo"]));
                }
            }
        }
        out
    };
    let delims: Vec<Value> = {
        let old = previous["delims"].as_array().cloned().unwrap_or_default();
        let win = window["delims"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["pos"].as_u64().unwrap() as usize) < head {
                out.push(v.clone());
            }
        }
        for v in &win {
            out.push(shift_keyed(v, head as i64, &["pos"]));
        }
        if tail < old_len {
            for v in &old {
                if (v["pos"].as_u64().unwrap() as usize) >= tail {
                    out.push(shift_keyed(v, delta, &["pos"]));
                }
            }
        }
        out
    };
    let closes: Vec<Value> = {
        let old = previous["closes"].as_array().cloned().unwrap_or_default();
        let win = window["closes"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for pair in &old {
            if (pair[0].as_u64().unwrap() as usize) < head {
                out.push(pair.clone());
            }
        }
        for pair in &win {
            let a = pair[0].as_u64().unwrap() as i64;
            let b = pair[1].as_u64().unwrap() as i64;
            out.push(json!([a + head as i64, b + head as i64]));
        }
        if tail < old_len {
            for pair in &old {
                let a = pair[0].as_u64().unwrap() as i64;
                if a >= tail as i64 {
                    let b = pair[1].as_u64().unwrap() as i64;
                    out.push(json!([a + delta, b + delta]));
                }
            }
        }
        out
    };
    let frames: Vec<Value> = {
        let old = previous["frames"].as_array().cloned().unwrap_or_default();
        let win = window["frames"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for v in &old {
            if (v["open"].as_u64().unwrap() as usize) < head {
                let mut v = v.clone();
                if v["close"].as_u64() == Some(old_len as u64) && old_len != length {
                    v["close"] = json!(length);
                }
                out.push(v);
            }
        }
        for v in &win {
            out.push(shift_keyed(v, head as i64, &["open", "close"]));
        }
        if tail < old_len {
            for v in &old {
                if (v["open"].as_u64().unwrap() as usize) >= tail {
                    out.push(shift_keyed(v, delta, &["open", "close"]));
                }
            }
        }
        out
    };
    json!({
        "version": 1,
        "text_length": length,
        "delims": delims,
        "comments": ranges("comments"),
        "strictComments": ranges("strictComments"),
        "raws": ranges("raws"),
        "strings": ranges("strings"),
        "contentGroups": ranges("contentGroups"),
        "closes": closes,
        "heads": ranges("heads"),
        "frames": frames,
    })
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn byte_of(text: &str, at: usize) -> usize {
    let mut seen = 0;
    for (i, ch) in text.char_indices() {
        if seen == at {
            return i;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

fn boundary_of(text: &str, at: usize) -> usize {
    let mut seen = 0;
    for ch in text.chars() {
        if seen >= at {
            return seen;
        }
        seen += ch.len_utf16();
    }
    seen
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) as usize
    }
    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[self.below(xs.len())]
    }
}

const DOC_PIECES: &[&str] = &[
    "א",
    "ב",
    "אבג",
    "word",
    " ",
    "\t",
    "\n",
    "\r\n",
    "\r",
    "\u{2028}",
    "\u{0085}",
    "(",
    ")",
    "[",
    "]",
    "{",
    "}",
    "#הדגשה[",
    "#הערה[",
    "#טבלה(",
    "פריט[",
    "#let x = 1",
    "#set text(size: 9pt)",
    "#f(",
    "g(",
    "\"",
    "ציטוט \"פנימי\" כאן",
    "`",
    "```",
    "// הערה\n",
    "/* הערה */",
    "/* חיצונית /* פנימית */ עוד */",
    "\\",
    "\\u{5B}",
    "#",
    ":",
    "רש\"י",
    "שָׁלוֹם",
    "בְּרֵאשִׁית",
    "http://example.com",
    "אב😀ג",
    "1. ",
    "- ",
    "@ref",
    "$x$",
];

const EDIT_PIECES: &[&str] = &[
    "א",
    "ב",
    "אבג",
    "word",
    " ",
    "\t",
    "12",
    ".",
    ",",
    ":",
    "שָׁלוֹם",
    "\n",
    "\r\n",
    "\r",
    "\u{2028}",
    "\u{0085}",
    "[",
    "]",
    "(",
    ")",
    "{",
    "}",
    "#",
    "#f[",
    "\"",
    "`",
    "```",
    "//",
    "/*",
    "*/",
    "\\",
    "\"",
    "😀",
];

fn random_doc(rng: &mut Rng) -> String {
    let n = 3 + rng.below(24);
    let mut text = String::new();
    for _ in 0..n {
        text.push_str(rng.pick(DOC_PIECES));
    }
    text
}

/// Whole lines, many of them well-formed, with occasional stray closers and
/// unbalanced lines: the documents a writer actually types, where a plain
/// edit inside a later line is the incremental path.
const LINE_PIECES: &[&str] = &[
    "פסקה רגילה עם שָׁלוֹם ו-word.",
    "עוד שורה בעברית עם niqqud: בְּרֵאשִׁית בָּרָא.",
    "#הדגשה[טקסט מודגש]",
    "#הערה[גוף ההערה עם #הדגשה[פנים] ועוד]",
    "#כותרת1[שער ראשון]",
    "#כותרת2[תת שער]",
    "#let x = 1",
    "#set text(size: 9pt)",
    "// הערה בשורה",
    "/* הערה חסומה */",
    "#f(\"a)b\", [x])",
    "ציטוט \"פנימי\" כאן",
    "#טבלה(עמודות: 2, תא[א], תא[ב])",
    "#רשימה(פריט[א], פריט[ב])",
    "סוגר יתום: )",
    "סוגרים יתומים: ] }",
    "#f(a]",
    "#הערה[לא נסגר",
    "#let y = (א)",
    "טקסט עם أن \\u{5B} escape",
    "קישור http://example.com כאן",
    "#הדגשה[שלום #הערה[פנים] עולם]",
];

const BALANCED_LINES: &[&str] = &[
    "פסקה רגילה עם שָׁלוֹם ו-word.",
    "עוד שורה בעברית עם niqqud: בְּרֵאשִׁית בָּרָא.",
    "#הדגשה[טקסט מודגש]",
    "#הערה[גוף ההערה עם #הדגשה[פנים] ועוד]",
    "#כותרת1[שער ראשון]",
    "#כותרת2[תת שער]",
    "#let x = 1",
    "#set text(size: 9pt)",
    "// הערה בשורה",
    "/* הערה חסומה */",
    "#f(\"a)b\", [x])",
    "ציטוט \"פנימי\" כאן",
    "#טבלה(עמודות: 2, תא[א], תא[ב])",
    "#רשימה(פריט[א], פריט[ב])",
    "סוגר יתום: )",
    "סוגרים יתומים: ] }",
    "#let y = (א)",
    "טקסט עם \\u{5B} escape",
    "קישור http://example.com כאן",
    "#הדגשה[שלום #הערה[פנים] עולם]",
];

fn line_doc(rng: &mut Rng, balanced: bool) -> String {
    let lines = 2 + rng.below(10);
    let mut out = String::new();
    for i in 0..lines {
        if i > 0 {
            out.push_str(match rng.below(12) {
                0 => "\r\n",
                1 => "\u{2028}",
                _ => "\n",
            });
        }
        out.push_str(if balanced {
            rng.pick(BALANCED_LINES)
        } else {
            rng.pick(LINE_PIECES)
        });
    }
    out
}

fn check_chain(seed: u64, start: &str, steps: usize, fail: &mut Option<String>) {
    let mut rng = Rng(seed);
    let name = format!("fuzz-{seed}");
    let mut text = start.to_owned();
    let mut held = open(&name, &text);
    for step in 0..steps {
        let len = utf16_len(&text);
        let from = boundary_of(&text, rng.below(len + 1));
        let cut = if rng.below(3) == 0 {
            0
        } else {
            let room = len - from;
            rng.below((6).min(room + 1))
        };
        let to = boundary_of(&text, (from + cut).min(len));
        let piece = if rng.below(3) == 0 {
            ""
        } else if rng.below(2) == 0 {
            // Mostly plain prose edits, so the incremental window path is
            // exercised instead of always falling back to a whole scan.
            rng.pick(&[
                "א",
                "ב",
                "אבג",
                "word",
                " ",
                "\t",
                "12",
                ".",
                ",",
                ":",
                "שָׁלוֹם",
            ])
        } else {
            rng.pick(EDIT_PIECES)
        };
        let answer = edit(&name, from, to, piece);
        let after = apply(&held, &answer);
        let byte_from = byte_of(&text, from);
        let byte_to = byte_of(&text, to);
        let new_text = format!("{}{}{}", &text[..byte_from], piece, &text[byte_to..]);
        let want = stateless(&new_text);
        if after != want {
            *fail = Some(format!(
                "seed {seed} step {step}: edit {from}..{to} {piece:?}\nold text: {start:?}\ncurrent text: {text:?}\nnew text: {new_text:?}\nanswer: {answer}\nheld: {after}\nwant: {want}"
            ));
            close(&name);
            return;
        }
        held = after;
        text = new_text;
    }
    close(&name);
}

fn env_number(name: &str, fallback: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(fallback)
}

#[test]
fn random_documents_and_edits_match_a_fresh_scan() {
    let seeds = env_number("FUZZ_SEEDS", 1000) as u64;
    let steps = env_number("FUZZ_STEPS", 25);
    let mut fail = None;
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9e3779b97f4a7c15) ^ 0x1234_5678);
        let start = match seed % 3 {
            0 => random_doc(&mut rng),
            1 => line_doc(&mut rng, true),
            _ => line_doc(&mut rng, false),
        };
        check_chain(seed, &start, steps, &mut fail);
        if fail.is_some() {
            break;
        }
    }
    if let Some(why) = fail {
        panic!("{why}");
    }
}
