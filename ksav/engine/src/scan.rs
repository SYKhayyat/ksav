//! The Rust/WASM lexical scan service.
//!
//! The lexical rules themselves live in `ksav-lex`, a crate with no typst, no
//! server and no services, so the same source compiles both into this engine
//! and into the small in-editor wasm lexer (`ksav/lexwasm`). This file is the
//! `scan` service around it: request parsing, the stateless answer, and the
//! stateful document scan in `scandoc.rs`.

/// The wire-unit pass: positions in UTF-16 code units. Only the scan services
/// (`scan_text` here and `scandoc.rs`) describe positions this way; every
/// reader that slices the document imports [`scan_bytes`] instead.
pub(crate) use ksav_lex::scan_pass as scan_utf16;
pub use ksav_lex::scan_text;
pub(crate) use ksav_lex::{
    context_name, delimiter_char, scan_bytes, Context, Delimiter, Facts, Frame, Head, Range,
};

use serde_json::Value;

/// JSON-in / JSON-out scan for the bracket-lint seam.
///
/// Input: `{ "text": string }`. Invalid JSON and a missing/non-string `text`
/// are refusals in the same error shape as every other engine service.
pub fn scan_request(input_json: &str) -> crate::services::Reply {
    // A request naming a document is the stateful, incremental scan (#238):
    // `scandoc.rs` keeps the document and rescans only the window an edit
    // touched. A request carrying only `text` is the whole-document scan this
    // service has always answered, and still does.
    if let Some(reply) = crate::scandoc::request(input_json) {
        return reply;
    }
    let value: Value = match serde_json::from_str(input_json) {
        Ok(value) => value,
        Err(error) => {
            return crate::services::Reply::fail(format!("malformed scan request: {error}"));
        }
    };
    let Some(text) = value.get("text").and_then(Value::as_str) else {
        return crate::services::Reply::fail("malformed scan request: text must be a string");
    };
    crate::services::Reply::ok(scan_text(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn response(text: &str) -> Value {
        serde_json::from_str(&scan_request(&json!({ "text": text }).to_string()).json()).unwrap()
    }

    #[test]
    fn version_one_wire_fields_are_present() {
        let value = response("");
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "closes",
                "comments",
                "contentGroups",
                "delims",
                "frames",
                "heads",
                // The envelope's, added by `Reply::json` (#215): the scan's
                // answer says `ok` like every other service's, and this list is
                // exact so that a key arriving unannounced is a red test.
                "ok",
                "raws",
                "strictComments",
                "strings",
                "text_length",
                "version",
            ]
        );
    }

    /// A stray `]` ends the prose `(` it skips, and only that far.
    #[test]
    fn a_skipped_prose_paren_ends_at_the_closer_that_skipped_it() {
        let value = response("(א].\n\nב");
        assert_eq!(value["frames"][0]["open"], 0);
        assert_eq!(value["frames"][0]["close"], 2);
    }

    /// #384: on an unbalanced document the openers come from the strict pass
    /// and the closers from the recovery one — the split `spans.ts` reports and
    /// `scan-oracle.json` pins. Taking both halves from recovery let a
    /// mis-tracked recovery pass swallow a stretch as a string and then deny
    /// brackets that the `frames` in the same answer still had.
    #[test]
    fn openers_are_strict_and_closers_are_recovery() {
        // `#` `(` `(` `]` `)` `"` `(` — the `]` answers no `[`, so recovery pops
        // one frame and, left to itself, ends up in code, where the `"` opens a
        // string over the last `(`. The strict pass, with the brackets still
        // open, is in code there too — the two passes disagree, and the answer
        // has to say which one the openers come from.
        let value = response("#((])\"(");
        let delims: Vec<(u64, &str, bool)> = value["delims"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                (
                    d["pos"].as_u64().unwrap(),
                    d["ch"].as_str().unwrap(),
                    d["opener"].as_bool().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            delims,
            vec![
                (1, "(", true),
                (2, "(", true),
                (3, "]", false),
                (4, ")", false),
            ],
            "no opener may be reported for a bracket the recovery pass never saw"
        );
        // The strict pass's own reading of that `"`, so the test shows the two
        // fields agree on where the text stopped being code.
        assert_eq!(value["strings"][0]["from"], 6);
    }

    #[test]
    fn utf16_offsets_cover_hebrew_astral_text_and_lengths() {
        let value = response("אב😀#f[ג]");
        assert_eq!(value["text_length"], 9);
        assert_eq!(value["delims"][0]["pos"], 6);
        assert_eq!(value["delims"][1]["pos"], 8);
        assert_eq!(value["heads"][0]["from"], 4);
        assert_eq!(value["frames"][0]["open"], 6);
    }

    #[test]
    fn comments_strings_raws_and_escaped_content_suppress_structure() {
        let value = response("// [ignored]\n#f(\"a)b\")[x\\]y] `#g[z]` /* {ignored} */");
        let delims = value["delims"].as_array().unwrap();
        assert_eq!(value["comments"].as_array().unwrap().len(), 2);
        assert_eq!(value["strictComments"], value["comments"]);
        assert_eq!(value["strings"][0], json!({ "from": 17, "to": 20 }));
        assert_eq!(value["raws"][0], json!({ "from": 29, "to": 36 }));
        assert_eq!(delims.iter().filter(|d| d["ch"] == "(").count(), 1);
        assert!(delims.iter().all(|d| d["name"] != "g"));
    }

    #[test]
    fn nested_calls_have_heads_frames_groups_and_close_pairs() {
        let value = response("#f(g[x])");
        assert_eq!(
            value["heads"],
            json!([
                { "from": 0, "nameFrom": 1, "nameTo": 2, "hash": true, "ctx": "content" },
                { "from": 3, "nameFrom": 3, "nameTo": 4, "hash": false, "ctx": "code" }
            ])
        );
        assert_eq!(value["contentGroups"], json!([{ "from": 5, "to": 6 }]));
        assert_eq!(value["closes"], json!([[4, 6], [2, 7]]));
        assert_eq!(
            value["frames"],
            json!([
                { "open": 2, "close": 7, "ctx": "code", "name": "f" },
                { "open": 4, "close": 6, "ctx": "content", "name": "g" }
            ])
        );
    }

    #[test]
    fn keyword_frames_close_at_newline_and_numeric_names_are_rejected() {
        let value = response("#let ר = [רבי]\n#1[x] #g[x]");
        assert_eq!(
            value["frames"][0],
            json!({ "open": 0, "close": 14, "ctx": "code", "name": "" })
        );
        assert_eq!(value["heads"].as_array().unwrap().len(), 2);
        assert_eq!(value["heads"][1]["from"], 21);
    }

    #[test]
    // The name says the split exactly as #384 settled it: a malformed closer is
    // the recovery pass's to report, the frames and openers beside it are the
    // strict pass's, and the two halves are merged into one ascending list.
    fn malformed_closer_keeps_recovery_closers_and_strict_frames() {
        let value = response("#f(] #g[x]");
        let rows = value["delims"].as_array().unwrap();
        assert_eq!(rows[1]["ch"], "]");
        assert_eq!(rows[2]["name"], "g");
        assert_eq!(value["strictComments"], value["comments"]);
        assert_eq!(value["frames"][0]["close"], 10);
        assert_eq!(value["closes"], json!([[7, 9]]));
    }

    #[test]
    fn malformed_and_unterminated_requests_are_clear() {
        for input in ["not json", "{}", r#"{"text": 7}"#] {
            let error: Value = serde_json::from_str(&scan_request(input).json()).unwrap();
            assert_eq!(error["ok"], false);
            assert!(error["error"].is_string());
        }
        let value = response("/* open `unterminated");
        assert_eq!(value["comments"][0]["unterminated"], true);
    }

    #[test]
    fn scan_bytes_converts_the_wire_utf16_offsets_to_bytes() {
        let text = "אָב😀#f[ג]";
        let wire = crate::scan::scan_utf16(text, false);
        let bytes = crate::scan::scan_bytes(text, false);
        assert_eq!(wire.heads[0].from, 5);
        assert_eq!(bytes.heads[0].from, text.find('#').unwrap());
        assert_eq!(bytes.frames[0].open, text.find('[').unwrap());
    }
}
