//! `POST /docx`: a Ksav document as a real Word package (#482).
//!
//! The request is the document request the other export services read —
//! `{body, parts?, …DocConfig, assets?, fonts?}` — with `text` accepted as
//! another spelling of `body`, so a `format`-style caller can send a document
//! as text without knowing the compile shape. The answer is the `.docx` bytes
//! in base64 and the warnings the model reported for constructs Word has no
//! equivalent for.
//!
//! The writer is [`crate::model::docx`], which reads the same document model as
//! the Typst, LaTeX and ConTeXt backends. Nothing here looks at HTML and
//! nothing lays a page out.

use base64::Engine as _;
use serde_json::{json, Value};

use crate::assets::Assets;
use crate::model::{docx, Document};
use crate::services::Reply;
use crate::wire;

/// The MIME type a `.docx` is served and saved as.
pub const MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/// `POST /docx` — a document as OOXML, base64, with its warnings.
pub fn docx_request(input: &str) -> Reply {
    let v: Value = match serde_json::from_str(input) {
        Ok(v) => v,
        Err(e) => return Reply::fail(format!("malformed docx request: {e}")),
    };
    if let Some(from) = v.get("from").and_then(Value::as_str) {
        if from != "ksav" {
            return Reply::fail(format!("docx: there is no conversion from {from} to docx"));
        }
    }
    if let Some(to) = v.get("to").and_then(Value::as_str) {
        if to != "docx" && to != "doc" {
            return Reply::fail(format!("docx: there is no conversion from ksav to {to}"));
        }
    }
    // A `format`-style request calls the document `text`; the compile-shaped
    // request calls it `body`. Both are the same document.
    let request = if v.get("body").is_none() {
        if let Some(text) = v.get("text").and_then(Value::as_str) {
            let mut with_body = v.clone();
            if let Some(object) = with_body.as_object_mut() {
                object.insert("body".to_string(), json!(text));
            }
            with_body
        } else {
            v.clone()
        }
    } else {
        v.clone()
    };
    let d = match wire::read_document(&request.to_string()) {
        Ok(d) => d,
        Err(why) => return Reply::fail(format!("{} · {}", why.he, why.en)),
    };
    let (assets, _missing, _refused) = Assets::from_request(&d.v);
    let doc = Document::read_with_parts(&d.expanded.text, &d.cfg, &assets, &d.parts);
    let exported = docx::export(&doc, &assets);
    Reply::ok(json!({
        "ok": true,
        "mime": MIME,
        "docx_base64": base64::engine::general_purpose::STANDARD.encode(&exported.bytes),
        "warnings": exported.warnings,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    fn answer(reply: Reply) -> Value {
        serde_json::from_str(&reply.json()).expect("a JSON answer")
    }

    #[test]
    fn a_document_comes_back_as_a_zip_with_its_warnings() {
        let reply = docx_request(
            &json!({
                "text": "#כותרת1[שלום]\n\nטקסט עם #הערה[הערה].\n",
                "dir": "rtl",
                "title": "בדיקה",
            })
            .to_string(),
        );
        let v = answer(reply);
        assert_eq!(v["ok"], true);
        assert_eq!(v["mime"], MIME);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(v["docx_base64"].as_str().expect("base64"))
            .expect("valid base64");
        assert!(bytes.starts_with(b"PK\x03\x04"), "not a zip");
        assert!(v["warnings"].is_array());
    }

    #[test]
    fn a_request_without_text_is_refused_in_both_languages() {
        let v = answer(docx_request("{}"));
        assert_eq!(v["ok"], false);
        let error = v["error"].as_str().expect("an error sentence");
        assert!(error.contains("אין במסמך שדה טקסט"));
        assert!(error.contains("carries no document body"));
    }

    #[test]
    fn malformed_json_and_a_wrong_conversion_are_refused() {
        let v = answer(docx_request("not json"));
        assert_eq!(v["ok"], false);
        let v = answer(docx_request(
            &json!({"text": "x", "from": "docx"}).to_string(),
        ));
        assert_eq!(v["ok"], false);
        assert!(v["error"]
            .as_str()
            .is_some_and(|e| e.contains("no conversion from docx to docx")));
    }
}
