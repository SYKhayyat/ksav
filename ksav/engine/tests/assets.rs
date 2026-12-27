//! Images and user fonts arriving with the compile request.
//!
//! Ksav has no file system, so before the asset channel existed `#תמונה(...)`
//! could not work at all: the compiler was built with no file resolver, and every
//! `image()` call failed "file not found" no matter what path you gave it.

use ksav_engine::assets::{asset_digest, Asset, Assets};
use ksav_engine::{compile, compile_with, DocConfig};

/// A 1×1 PNG — enough to prove the bytes reached the compiler and decoded.
const PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn png() -> Asset {
    use base64::Engine as _;
    Asset {
        name: "logo.png".to_string(),
        bytes: std::sync::Arc::new(
            base64::engine::general_purpose::STANDARD
                .decode(PNG_B64)
                .expect("decode test png"),
        ),
    }
}

fn png_named(name: &str) -> Asset {
    let mut asset = png();
    asset.name = name.to_string();
    asset
}

fn file_asset(name: &str, bytes: &[u8]) -> Asset {
    Asset {
        name: name.to_string(),
        bytes: std::sync::Arc::new(bytes.to_vec()),
    }
}

/// The text that actually landed on the page, for the file-loading tests.
fn rendered_text(body: &str, assets: &Assets) -> String {
    let doc = ksav_engine::compile_doc_with(body, &DocConfig::default(), assets)
        .unwrap_or_else(|d| panic!("layout failed: {d:?}"));
    ksav_engine::probe::text_runs(&doc)
        .iter()
        .map(|r| r.text.as_str())
        .collect()
}

/// Compile a whole `.typ` the way a writer's own Typst would: no Ksav
/// assembly, no engine resolvers — only the sibling sources and the files
/// beside the document it was exported with.
fn layout_typed(
    source: &str,
    files: &[(&str, &[u8])],
    siblings: &[(&str, &str)],
) -> Result<typst_layout::PagedDocument, String> {
    let font = std::fs::read("assets/fonts/DavidLibre-Regular.ttf").expect("read test font");
    let engine = typst_as_lib::TypstEngine::builder()
        .main_file(source.to_string())
        .fonts([font.as_slice()])
        .with_static_source_file_resolver(siblings.iter().map(|(n, t)| (*n, *t)))
        .with_static_file_resolver(files.iter().copied())
        .build();
    let typst::diag::Warned { output, .. } = engine.compile::<typst_layout::PagedDocument>();
    output.map_err(|e| format!("{e:?}"))
}

#[test]
fn an_image_sent_with_the_request_renders() {
    let assets = Assets {
        files: vec![png()],
        fonts: vec![],
    };
    let out = compile_with(
        "#תמונה(\"logo.png\", רוחב: 2cm)",
        &DocConfig::default(),
        &assets,
    );
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
}

#[test]
fn an_image_with_a_caption_and_alignment_renders() {
    let assets = Assets {
        files: vec![png()],
        fonts: vec![],
    };
    let body = "#תמונה(\"logo.png\", רוחב: 2cm, יישור: center, כיתוב: [תמונה ראשונה])";
    let out = compile_with(body, &DocConfig::default(), &assets);
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);

    // The caption must actually be printed, not merely accepted as an argument.
    let doc = ksav_engine::compile_doc_with(body, &DocConfig::default(), &assets)
        .unwrap_or_else(|d| panic!("layout failed: {d:?}"));
    let runs = ksav_engine::probe::text_runs(&doc);
    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
    assert!(
        text.contains("תמונה ראשונה"),
        "the caption was not rendered; page text was {text:?}"
    );
}

#[test]
fn a_missing_image_fails_with_a_useful_diagnostic_not_a_panic() {
    let out = compile("#תמונה(\"nope.png\")", &DocConfig::default());
    assert!(!out.ok(), "a missing image should not compile");
    assert!(
        !out.diagnostics.is_empty(),
        "a missing image produced no diagnostic at all"
    );
}

// ── every path family, against the writer's document (#306) ───────────────

/// An asset in a subfolder, reached through the prelude command.
#[test]
fn a_prelude_image_path_resolves_against_the_writers_document() {
    let assets = Assets {
        files: vec![png_named("images/logo.png")],
        fonts: vec![],
    };
    let out = compile_with(
        "#תמונה(\"images/logo.png\", רוחב: 2cm)",
        &DocConfig::default(),
        &assets,
    );
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
}

/// A `path(…)` the writer resolved at their own call site passes through the
/// prelude unchanged — the Typst spelling for a path handed to a package.
#[test]
fn an_image_given_a_writer_resolved_path_renders() {
    let assets = Assets {
        files: vec![png()],
        fonts: vec![],
    };
    let out = compile_with(
        "#תמונה(path(\"logo.png\"), רוחב: 2cm)",
        &DocConfig::default(),
        &assets,
    );
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
}

#[test]
fn a_read_path_resolves_against_the_writers_document() {
    let assets = Assets {
        files: vec![file_asset("notes/hello.txt", b"hello from the document")],
        fonts: vec![],
    };
    let body = "#read(\"notes/hello.txt\")";
    let out = compile_with(body, &DocConfig::default(), &assets);
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
    assert!(
        rendered_text(body, &assets).contains("hello from the document"),
        "the read text did not reach the page"
    );
}

#[test]
fn a_json_path_resolves_against_the_writers_document() {
    let assets = Assets {
        files: vec![file_asset("data/meta.json", br#"{"message":"hello json"}"#)],
        fonts: vec![],
    };
    let body = "#json(\"data/meta.json\").message";
    let out = compile_with(body, &DocConfig::default(), &assets);
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
    assert!(
        rendered_text(body, &assets).contains("hello json"),
        "the JSON value did not reach the page"
    );
}

#[test]
fn a_bibliography_path_resolves_against_the_writers_document() {
    let bib = br"@article{knuth1984,
  author = {Knuth, Donald},
  title = {The Art of Computer Programming},
  year = {1984}
}
";
    let assets = Assets {
        files: vec![file_asset("refs/works.bib", bib)],
        fonts: vec![],
    };
    let body = "@knuth1984\n\n#bibliography(\"refs/works.bib\")";
    let out = compile_with(body, &DocConfig::default(), &assets);
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
    let text = rendered_text(body, &assets);
    assert!(
        text.contains("Knuth") || text.contains("Art"),
        "the bibliography entries did not reach the page: {text:?}"
    );
}

#[test]
fn an_include_path_resolves_against_the_writers_document() {
    let assets = Assets {
        files: vec![file_asset("chapters/one.typ", b"included words")],
        fonts: vec![],
    };
    let body = "#include \"chapters/one.typ\"";
    let out = compile_with(body, &DocConfig::default(), &assets);
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
    assert!(
        rendered_text(body, &assets).contains("included words"),
        "the included text did not reach the page"
    );
}

/// The same image path, in the two files an export hands the writer's own
/// Typst: the self-contained one (prelude inlined) and the compact pair
/// (`ksav.typ` beside the document).
#[test]
fn an_image_path_resolves_beside_the_exported_typ() {
    let cfg = DocConfig::default();
    let bytes = png().bytes.as_ref().clone();
    let whole = ksav_engine::assemble_source("#תמונה(\"logo.png\", רוחב: 2cm)", &cfg);
    assert!(
        layout_typed(&whole, &[("logo.png", bytes.as_slice())], &[]).is_ok(),
        "the self-contained export did not resolve the picture beside it"
    );

    let request = serde_json::json!({
        "body": "#תמונה(\"logo.png\", רוחב: 2cm)",
        "compact": true,
    });
    let answer: serde_json::Value =
        serde_json::from_str(&ksav_engine::assemble_request(&request.to_string()).json()).unwrap();
    assert_eq!(answer["ok"], true, "{answer:?}");
    let document = answer["typst_source"].as_str().expect("compact source");
    let prelude = answer["prelude"].as_str().expect("compact prelude");
    let name = answer["prelude_name"].as_str().expect("prelude name");
    assert!(
        layout_typed(
            document,
            &[("logo.png", bytes.as_slice())],
            &[(name, prelude)]
        )
        .is_ok(),
        "the compact export did not resolve the picture beside the pair"
    );
}

#[test]
fn a_hashed_asset_is_cached_and_then_resolves_without_its_bytes() {
    // First request carries the bytes under their **real** hash; the second
    // sends only the hash and must resolve from the cache with nothing missing.
    let hash = asset_digest(PNG_B64).expect("the fixture is valid base64");
    let with_bytes = serde_json::json!({
        "assets": [{ "name": "logo.png", "hash": hash, "data": PNG_B64 }]
    });
    let (a1, missing1, _) = Assets::from_request(&with_bytes);
    assert_eq!(a1.files.len(), 1, "the bytes should decode");
    assert!(
        missing1.is_empty(),
        "nothing is missing when bytes are sent"
    );

    let hash_only = serde_json::json!({
        "assets": [{ "name": "logo.png", "hash": hash }]
    });
    let (a2, missing2, _) = Assets::from_request(&hash_only);
    assert_eq!(
        a2.files.len(),
        1,
        "the cached bytes resolve the hash-only entry"
    );
    assert_eq!(a2.files[0].bytes, a1.files[0].bytes, "…to the same bytes");
    assert!(missing2.is_empty(), "a cached hash is not missing");
}

#[test]
fn compile_responses_advertise_the_sha_asset_cache_capability() {
    let request = serde_json::json!({ "body": "שלום" });
    let response: serde_json::Value =
        serde_json::from_str(&ksav_engine::compile_request(&request.to_string()).json()).unwrap();
    assert_eq!(response["asset_cache"], "sha256");
}

#[test]
fn a_headerless_asset_is_cached_only_under_the_digest_it_earns() {
    let supplied = serde_json::json!({
        "assets": [{ "name": "local.png", "data": PNG_B64 }]
    });
    let (used, missing, _) = Assets::from_request(&supplied);
    assert_eq!(
        used.files.len(),
        1,
        "bytes without a claim are still usable"
    );
    assert!(missing.is_empty());

    let digest = asset_digest(PNG_B64).unwrap();
    let by_digest = serde_json::json!({
        "assets": [{ "name": "same-image.png", "hash": digest }]
    });
    let (resolved, missing, _) = Assets::from_request(&by_digest);
    assert_eq!(resolved.files.len(), 1, "the earned digest resolves");
    assert!(missing.is_empty());

    let legacy_key = serde_json::json!({
        "assets": [{ "name": "wrong-image.png", "hash": "1-1r9wi7g-d2eron" }]
    });
    let (wrong, missing, _) = Assets::from_request(&legacy_key);
    assert!(
        wrong.files.is_empty(),
        "a legacy short key cannot hit the new cache"
    );
    assert_eq!(missing, vec!["1-1r9wi7g-d2eron"]);
}

/// Rust and TypeScript must produce one digest for one image, regardless of how
/// that image was written on the wire. These vectors are shared with
/// `app/src/docs.ts::assetHash`: SHA-256 is over decoded bytes, not the base64
/// spelling or a data-URL prefix.
#[test]
fn the_content_digest_matches_the_client() {
    assert_eq!(
        asset_digest("YQ==").as_deref(),
        Some("ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb")
    );
    assert_eq!(
        asset_digest("YQ").as_deref(),
        asset_digest("YQ==").as_deref()
    );
    assert_eq!(
        asset_digest("data:text/plain;base64,YQ==").as_deref(),
        asset_digest("YQ==").as_deref()
    );
    assert_eq!(
        asset_digest("_w==").as_deref(),
        Some("a8100ae6aa1940d0b663bb31cd466142ebbdbd5187131b92d93818987832eb89")
    );
    assert_eq!(
        asset_digest(PNG_B64).as_deref(),
        Some("c414cd0e204de974f73753c7e28d7638e7b3691bb8b1a2bab6b25bb7fed7ce77")
    );
    assert!(
        asset_digest("not base64").is_none(),
        "malformed input has no digest"
    );
}

/// The table is consumed by this suite and by `app/test/docs.test.mjs`. Keeping
/// the accepted and rejected spellings in one file prevents the two language
/// tests from quietly growing different notions of valid base64.
#[test]
fn the_shared_base64_vectors_have_one_acceptance_boundary() {
    let vectors: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../asset-digest-vectors.json"))
            .expect("shared asset vectors are valid JSON");
    assert!(
        vectors.len() >= 16,
        "the boundary corpus must stay meaningful"
    );
    for vector in vectors {
        let data = vector["data"].as_str().expect("vector data");
        let valid = vector["valid"].as_bool().expect("vector validity");
        let digest = asset_digest(data);
        assert_eq!(digest.is_some(), valid, "{}: {data:?}", vector["name"]);
        if valid {
            assert_eq!(
                digest.as_deref(),
                vector["digest"].as_str(),
                "{}: digest",
                vector["name"]
            );
        }
    }
}

/// A hash the engine did not compute cannot be installed in the cache.
///
/// The cache used to store bytes under whatever string arrived in `hash` and
/// later hand them to **any** request naming that string — under a name the
/// engine had never seen, carrying no bytes of its own. The map is process-wide
/// and shared across every document and every window talking to one `ksav
/// serve`, so a caller could seed hash `H` with an image of their choosing
/// before the writer's client asked for `H`, and the writer's sefer printed
/// somebody else's picture. Combined with the `Origin` rule that lets a
/// header-less caller through, that was any process on the machine.
///
/// The bytes on the request are still used — they are right here, and the writer
/// wants their image. What must not happen is the *key* being taken on trust.
#[test]
fn bytes_sent_under_a_hash_that_is_not_theirs_do_not_poison_the_cache() {
    let claimed = asset_digest("aGVsbG8=").expect("the claimed payload is valid");
    let seeded = serde_json::json!({
        "assets": [{ "name": "attacker.png", "hash": claimed, "data": PNG_B64 }]
    });
    let (used, missing, _) = Assets::from_request(&seeded);
    assert_eq!(
        used.files.len(),
        1,
        "the bytes on the request are still used — this is not about refusing the image"
    );
    assert!(
        missing.is_empty(),
        "a request carrying its bytes is missing nothing"
    );

    // And now the half that was the finding: a *different* name, no bytes, the
    // same claimed key. It must come back as missing rather than as somebody
    // else's picture.
    let asking = serde_json::json!({
        "assets": [{ "name": "the-writers-sefer.png", "hash": claimed }]
    });
    let (got, missing, _) = Assets::from_request(&asking);
    assert!(
        got.files.is_empty(),
        "a hash the engine never computed resolved to bytes anyway"
    );
    assert_eq!(missing, vec![claimed.to_string()]);
}

#[test]
fn an_unknown_hash_with_no_bytes_is_reported_missing() {
    // The client believed this was cached; the engine does not hold it. It must be
    // reported so the client re-sends, not silently dropped into a broken image.
    let v = serde_json::json!({
        "assets": [{ "name": "gone.png", "hash": "test-never-sent-xyz" }]
    });
    let (assets, missing, _) = Assets::from_request(&v);
    assert!(
        assets.files.is_empty(),
        "an unresolved asset is not conjured"
    );
    assert_eq!(missing, vec!["test-never-sent-xyz".to_string()]);
}

#[test]
fn assets_are_read_from_a_request_with_or_without_a_data_url_prefix() {
    let v = serde_json::json!({
        "assets": [
            { "name": "bare.png", "data": PNG_B64 },
            { "name": "prefixed.png", "data": format!("data:image/png;base64,{PNG_B64}") },
            { "name": "broken.png", "data": "!!!not base64!!!" },
            { "name": "", "data": PNG_B64 },
        ]
    });
    let (assets, refused) = Assets::from_json(&v);
    let names: Vec<&str> = assets.files.iter().map(|a| a.name.as_str()).collect();
    // Both encodings are accepted; the undecodable and the unnamed are dropped
    // rather than failing the whole compile — one bad image must not cost the
    // writer their preview.
    assert_eq!(names, vec!["bare.png", "prefixed.png"]);
    assert_eq!(assets.files[0].bytes, assets.files[1].bytes);
    // …and **both drops are now said out loud.** The last half of this test used
    // to be `(assets, _)`, which is the shape a test has when the second thing is
    // not asserted because there was nothing to assert: `broken.png` and the
    // unnamed entry were dropped into a `Refused` nobody read. See #60.
    let said: Vec<&str> = refused.names.iter().map(String::as_str).collect();
    assert_eq!(
        said.len(),
        2,
        "two entries refused, two sentences: {said:?}"
    );
    ok_name(said[0], "broken.png", "base64");
    ok_name(said[1], "", "name");
}

/// Whether a refusal sentence names what it is about.
fn ok_name(said: &str, name: &str, word: &str) {
    // An empty `name` is contained by every string, so it cannot be evidence of
    // anything. The unnamed entry is held to its own sentence instead.
    if name.is_empty() {
        assert!(said.contains(word), "“{said}” does not say {word:?}");
        return;
    }
    assert!(
        said.contains(name) && said.contains(word),
        "“{said}” does not name {name:?} or say {word:?}",
    );
}

// ── #60: four base64 spellings, and a corrupt one is named ────────────────────
//
// `decode_payload` took `STANDARD` only, which is one of four ways to write the
// same bytes: `-`/`_` instead of `+`/`/`, and padding present or absent. And the
// call site was `decode_payload(data)?` in a function returning `Option<Asset>` —
// so a payload in any other spelling, or one corrupted byte in a megabyte,
// produced **nothing at all**. The image did not exist and nothing said so.

/// A payload whose encoding **uses both alphabets' distinguishing characters**.
///
/// # Why this cannot be the 1×1 PNG
///
/// Measured, and it is the whole reason a mutation survived. That PNG's base64 is
/// `iVBOR…Jggg==` and it **contains no `+` and no `/`**, so its URL-safe encoding is
/// byte-for-byte its standard one — the two differ only in whether the `==` is there.
/// Four "spellings" of it are therefore **two distinct strings**, and a decoder that had
/// forgotten `URL_SAFE` entirely would still decode all four. The test passed for a
/// reason that had nothing to do with the property.
///
/// A payload of `0xFF` bytes encodes to `////////////////` under `STANDARD` and
/// `________________` under `URL_SAFE`, so the alphabets cannot be confused — and
/// `four_spellings_can_differ` below fails the build if that ever stops being true.
fn discriminating_payload() -> Vec<u8> {
    (0u8..=255).collect()
}

/// The four spellings, as four **strings** — and the assertion that they are four
/// different strings.
///
/// **This is the fence that was missing**, and it is the reason the mutation "drop
/// `URL_SAFE`" stayed green. A fixture that cannot distinguish the cases under test is
/// not a fixture, and nothing else in the file would have noticed.
///
/// It is also the general shape of the mistake this repository keeps finding: #81's
/// stale `dist/`, #82's unreachable half, `wire.test.mjs` checking declarations rather
/// than reads, and now a payload whose URL-safe spelling was its standard spelling.
fn four_spellings_can_differ() -> bool {
    let spellings = [
        spelled("std", true),
        spelled("url", true),
        spelled("std", false),
        spelled("url", false),
    ];
    let unique: std::collections::HashSet<&String> = spellings.iter().collect();
    unique.len() == 4
}

/// The discriminating payload, in one of the four spellings.
fn spelled(alphabet: &str, pad: bool) -> String {
    encode(&discriminating_payload(), alphabet, pad)
}

/// The **real 1×1 PNG**, spelled.
///
/// For the tests that lay a document out: those need bytes Typst will decode as an
/// image, and a 256-byte `0x00..=0xFF` run is not one. It is spelled rather than
/// pasted so that the `data:`-prefix and padding paths are exercised on the same
/// string the other tests corrupt.
fn png_spelled() -> String {
    encode(png().bytes.as_ref(), "std", true)
}

/// Encode `bytes` as base64, by hand rather than by asking a decoder — a helper
/// that encodes with the crate would agree with the crate's own idea of what is
/// valid, which is the thing under test.
fn encode(bytes: &[u8], alphabet: &str, pad: bool) -> String {
    let std = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    // The 62-and-63 pair is what `-`/`_` exist for; every other position is
    // shared, so this is the whole alphabet difference rather than a table of
    // sixty-four.
    let c = |six: u32| -> char {
        let i = six as usize;
        if alphabet == "url" {
            match std[i] {
                b'+' => '-',
                b'/' => '_',
                other => other as char,
            }
        } else {
            std[i] as char
        }
    };
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        // 4 sextets per 3 bytes, minus the ones that carry no data at the end.
        let keep = match chunk.len() {
            1 => 2,
            2 => 3,
            _ => 4,
        };
        for i in 0..4 {
            if i < keep {
                out.push(c((n >> (18 - 6 * i)) & 0x3f));
            }
        }
    }
    if pad && !out.len().is_multiple_of(4) {
        out.push_str(&"=".repeat(4 - out.len() % 4));
    }
    out
}

#[test]
fn every_spelling_of_the_same_bytes_is_the_same_image() {
    // **Before the property, the fixture.** If the four encodings were not four
    // different strings then every assertion below would pass whatever the decoder
    // did, because there was nothing to distinguish. This one line is the difference
    // between a fence and a tautology.
    assert!(
        four_spellings_can_differ(),
        "the four spellings are not four different strings, so this test cannot fail"
    );
    let spellings: Vec<serde_json::Value> = [("std", true), ("url", true), ("std", false), ("url", false)]
        .iter()
        .enumerate()
        .map(|(i, (alphabet, pad))| {
            serde_json::json!({ "name": format!("a{i}.png"), "data": spelled(alphabet, *pad) })
        })
        .collect();
    let v = serde_json::json!({ "assets": spellings });
    let (assets, refused) = Assets::from_json(&v);
    assert!(
        refused.is_empty(),
        "four spellings of one payload and three of them were refused: {:?}",
        refused.names
    );
    assert_eq!(
        assets.files.len(),
        4,
        "all four are accepted: {:?}",
        assets.files
    );
    // And they are the **same bytes**, which is the claim: an encoding is a
    // convention about transport, so four encodings of one image must not be
    // four different images.
    for a in &assets.files[1..] {
        assert_eq!(a.bytes, assets.files[0].bytes, "{} differs", a.name);
    }
}

#[test]
fn a_corrupt_payload_is_reported_by_name_rather_than_dropped() {
    // **One corrupted byte** in an otherwise perfect payload — which is what a
    // truncated transfer looks like, and it is the case that used to vanish.
    let mut corrupt: Vec<char> = png_spelled().chars().collect();
    let mid = corrupt.len() / 2;
    corrupt[mid] = '!';
    let corrupt: String = corrupt.into_iter().collect();

    let v = serde_json::json!({
        "assets": [
            { "name": "logo.png", "data": png_spelled() },
            { "name": "torn.png", "data": corrupt },
        ]
    });
    let (assets, refused) = Assets::from_json(&v);
    // The good one is unaffected: one bad image must not cost the writer theirs.
    assert_eq!(assets.files.len(), 1);
    assert_eq!(assets.files[0].name, "logo.png");
    // And the bad one is **named**, which is the whole of #60.
    assert_eq!(refused.names.len(), 1, "one refusal, one sentence");
    ok_name(&refused.names[0], "torn.png", "base64");
    // …and it is a **warning**, not an error: the document still lays out.
    let diags = refused.diagnostics();
    assert_eq!(diags.len(), 1);
    assert_eq!(diags[0].severity, "warning", "not a failure of the compile");
}

#[test]
fn an_asset_with_no_bytes_at_all_is_reported_too() {
    // A different mistake with the same silence: a client that sent a name and
    // no content. Reported separately, because "unreadable" and "empty" are not
    // the same thing to go and fix.
    let v = serde_json::json!({
        "assets": [{ "name": "empty.png", "data": "" }]
    });
    let (assets, refused) = Assets::from_json(&v);
    assert!(assets.files.is_empty());
    assert_eq!(refused.names.len(), 1);
    ok_name(&refused.names[0], "empty.png", "no bytes");
}

#[test]
fn a_document_with_one_unreadable_image_still_renders() {
    // End to end, because the two halves of #60 are only worth anything together:
    // the engine must keep the picture the writer can read **and** say something
    // about the one it cannot. A refusal that failed the compile would be a
    // different bug, and this is what rules it out.
    let mut corrupt: Vec<char> = png_spelled().chars().collect();
    corrupt[3] = '!';
    let request = serde_json::json!({
        "body": "#image(\"logo.png\")",
        "assets": [
            { "name": "logo.png", "data": png_spelled() },
            { "name": "torn.png", "data": corrupt.into_iter().collect::<String>() },
        ]
    });
    // **Through the request path**, not through `compile_with`: the refusals
    // reach a writer through `compile_request`'s diagnostics, and a test that
    // built its `Assets` by hand would not be able to see whether they do.
    let out: serde_json::Value =
        serde_json::from_str(&ksav_engine::compile_request(&request.to_string()).json()).unwrap();
    assert_eq!(
        out["ok"], true,
        "one unreadable image costs the preview: {out:?}"
    );
    let said = out["diagnostics"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .any(|d| {
            d["severity"] == "warning" && d["message"].as_str().unwrap_or("").contains("torn.png")
        });
    assert!(said, "the writer was never told: {out:?}");
}

#[test]
fn a_font_sent_with_the_request_can_be_used_by_the_document() {
    // The bundled David Libre, sent as if it were a user upload under a document
    // that does not otherwise have it — proves the font channel reaches the font
    // book. (Its family name is what the document asks for, not the file name.)
    let bytes = std::fs::read("assets/fonts/DavidLibre-Regular.ttf").expect("read font");
    let assets = Assets {
        files: vec![],
        fonts: vec![Asset {
            name: "user.ttf".to_string(),
            bytes: std::sync::Arc::new(bytes),
        }],
    };
    let out = compile_with(
        "#גופן_שונה(\"David Libre\")[שלום]",
        &DocConfig::default(),
        &assets,
    );
    assert!(out.ok(), "diagnostics: {:?}", out.diagnostics);
    assert!(
        !out.diagnostics
            .iter()
            .any(|d| d.message.contains("unknown font")),
        "the uploaded font was not registered: {:?}",
        out.diagnostics
    );
}

// ── Library API surface ──────────────────────────────────────────────────────

#[test]
fn template_bodies_are_reachable_by_id() {
    for t in ksav_engine::templates::TEMPLATES {
        let body = ksav_engine::templates::template_body(t.id)
            .unwrap_or_else(|| panic!("template {:?} not reachable by id", t.id));
        assert_eq!(body, t.body);
    }
    assert!(ksav_engine::templates::template_body("no-such-template").is_none());
}

#[test]
fn every_command_category_is_listed_once() {
    let cats = ksav_engine::commands::categories();
    let mut seen = std::collections::HashSet::new();
    for c in &cats {
        assert!(seen.insert(*c), "category {c:?} listed twice");
    }
    // Every command's category must appear, or a UI grouping by `categories()`
    // would silently drop commands.
    for c in ksav_engine::commands::COMMANDS {
        assert!(
            cats.contains(&c.category),
            "category {:?} missing",
            c.category
        );
    }
}

// ── HTML export ─────────────────────────────────────────────────────────────

#[test]
fn html_export_is_real_web_content_not_page_pictures() {
    // "Export HTML" used to wrap the rendered SVG page images in a little HTML —
    // fixed-size pictures of pages, not something reflowable, copyable or
    // readable on a phone.
    let (html, _) = ksav_engine::compile_html(
        "#כותרת1[פרק ראשון]\n\nטקסט עם #הדגשה[הדגשה] ו#נטוי[הטיה].\n\n\
         #רשימה(פריט[אלף], פריט[בית])",
        &DocConfig::default(),
        &Assets::default(),
    )
    .unwrap_or_else(|d| panic!("html export failed: {d:?}"));

    // A heading must be a heading, not a styled <div> — the outline is most of
    // what makes an HTML export worth having.
    assert!(
        html.contains("<h1>פרק ראשון</h1>"),
        "no semantic heading in: {html}"
    );
    // …and it must not carry the counter number the paged wrapper keeps stepping.
    assert!(
        !html.contains("<h1>1."),
        "the heading counter leaked into the HTML"
    );
    assert!(html.contains("<strong>הדגשה</strong>"));
    assert!(html.contains("<em>הטיה</em>"));
    assert!(html.contains("<li>"), "the list did not become a real list");
    assert!(
        html.contains("lang=\"he\""),
        "the document language was not carried over"
    );
    assert!(
        !html.contains("<svg"),
        "the export still contains page pictures"
    );
}

/// Every body a document has reaches the Word/HTML export.
///
/// The two engine-authored text formats — the HTML export and the Word handoff
/// that is the same HTML under another extension — go through Typst's own HTML
/// backend, so "nothing is silently dropped" is not this repository's code only:
/// it is whatever the prelude's commands *become* in that backend. A command
/// that draws its second argument on the page but not in the HTML is a body lost
/// to Word, and the writer would find out after sending the file.
///
/// That is not hypothetical: `#כותרת_תא` was built inside a `context`, which
/// silently stopped it being a cell — the shipped header fill was invisible for
/// as long as the command existed. So each multi-body command is asked here for
/// its *last* body, the one a shape that only keeps the first would lose, and
/// every one of those words has to be in the text.
#[test]
fn every_body_of_a_multi_body_command_reaches_the_word_export() {
    let doc = "#כותרת1[פרק]\n\n\
        #פסוק[דברים כ״ד][שלושת השבועות]\n\n\
        #רשימת_הגדרות(\n  הגדרה[מונח][ההסבר המלא],\n)\n\n\
        #טבלה(עמודות: 2)[#כותרת_תא[ראש] #כותרת_תא[שני] #תא[גוף] #תא[סוף]]\n\n\
        טקסט עם הערה#הערה[גוף ההערה].\n";
    let (html, _) = ksav_engine::compile_html(doc, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    // The text, with tags off: a word split by markup is still the same word for
    // a reader, and an export that only carries it inside an attribute is not.
    let mut text = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    for word in [
        "שלושת", // a verse's second body
        "ההסבר", // a definition's second body
        "ראש",   // a header cell
        "שני",   // …and the second one
        "סוף",   // the last cell
        "גוף",   // a footnote's body
    ] {
        assert!(
            text.contains(word),
            "{word} did not reach the export; the text was:\n{text}"
        );
    }
    assert!(
        !html.contains("<svg"),
        "the Word handoff fell back to page pictures"
    );
}

/// The opening `<html …>` tag of an exported document, which is where its
/// direction belongs. A helper because the doctype ahead of it also ends in `>`.
fn root_element(html: &str) -> &str {
    let start = html.find("<html").expect("a root element");
    let end = start + html[start..].find('>').expect("the root element is closed");
    &html[start..=end]
}

#[test]
fn the_html_export_states_the_documents_direction_on_its_root_element() {
    // #132. Typst's HTML export writes `<html lang="he">` and no `dir`, and an
    // unmarked `dir` is `ltr`. So a Hebrew sefer exported to HTML and opened in a
    // browser read left to right — the full stop of a Hebrew sentence on the
    // wrong side of it, list markers ordered wrongly — on the one export whose
    // whole purpose is that somebody else can read the sefer.
    //
    // Three HTML producers had three contracts: `<html dir>` on the page-image
    // fallback, `<body dir>` on the Word envelope, and nothing here. This is the
    // one the engine owns, stated where the document's configuration already is,
    // so every caller of `format: "html"` gets it.
    let (hebrew, _) = ksav_engine::compile_html(
        "#כותרת1[פרק]\n\nטקסט עברית.",
        &DocConfig::default(),
        &Assets::default(),
    )
    .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    let root = root_element(&hebrew);
    assert!(
        root.contains("dir=\"rtl\""),
        "a Hebrew document's export should be rtl, and its root is: {root}"
    );

    // And an English one is `ltr`, which is the half that would be wrong if this
    // were hardcoded rather than read from the configuration.
    let english = DocConfig {
        dir: "ltr".to_string(),
        ..DocConfig::default()
    };
    let (html, _) = ksav_engine::compile_html("An English page.\n", &english, &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    let root = root_element(&html);
    assert!(
        root.contains("dir=\"ltr\""),
        "an English document's export should be ltr, and its root is: {root}"
    );
}

#[test]
fn the_direction_helper_leaves_a_document_it_does_not_understand_alone() {
    // Defensive, and not hypothetical: the day Typst emits a fragment instead of a
    // document, wrapping it in an envelope this function invented would be a
    // worse answer than handing it on unchanged.
    let cfg = DocConfig::default();
    assert_eq!(
        ksav_engine::with_document_direction("<p>no root element</p>", &cfg),
        "<p>no root element</p>"
    );
    // A root that already states a direction is not given a second one — a
    // future Typst that does this correctly must not end up with two.
    assert_eq!(
        ksav_engine::with_document_direction("<html dir=\"ltr\" lang=\"en\"></html>", &cfg),
        "<html dir=\"ltr\" lang=\"en\"></html>"
    );
}

#[test]
fn an_aligned_title_survives_html_export() {
    // #410: Typst's HTML backend ignores `align` and drops its content, so a
    // title, a subtitle and every centred passage left the export. The show
    // rule in the document wrapper turns the alignment into CSS instead.
    let (html, warnings) = ksav_engine::compile_html(
        "#שער[כותרת ראשית]\n\n#מרכז[שורה ממורכזת]\n\nסוף.",
        &DocConfig::default(),
        &Assets::default(),
    )
    .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(html.contains("כותרת ראשית"), "title lost: {html}");
    assert!(
        html.contains("שורה ממורכזת"),
        "centred passage lost: {html}"
    );
    assert!(
        html.contains("text-align: center"),
        "alignment became no CSS: {html}"
    );
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("align was ignored")),
        "the export still reports align as ignored: {warnings:?}"
    );
}

#[test]
fn html_export_keeps_grid_layouts_and_renders_the_contents() {
    // A parallel text and a side-note section were laid out with a grid, and
    // Typst's HTML backend ignores grid elements and drops their content. The
    // words must survive as selectable text.
    let parallel = "לפני\n\n#מקביל(פריסה: \"עמודים\", עיגון: \"בלוקים\")[צד א][צד ב]\n\nאחרי";
    let (html, warnings) =
        ksav_engine::compile_html(parallel, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(html.contains("צד א"), "first side lost: {html}");
    assert!(html.contains("צד ב"), "second side lost: {html}");
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("grid was ignored")),
        "the export still reports grid as ignored: {warnings:?}"
    );

    let side = "#עם_הערות_צד[טקסט עם #הערת_גיליון[הערת צד].]";
    let (html, warnings) =
        ksav_engine::compile_html(side, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(html.contains("טקסט"), "the section text was lost: {html}");
    assert!(html.contains("הערת צד"), "the side note was lost: {html}");
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("grid was ignored")),
        "the export still reports grid as ignored: {warnings:?}"
    );

    // A bare `#תוכן` is what the writer enters; it must be a list of headings,
    // not the function name as a code block.
    let contents = "#תוכן\n\n#כותרת1[פרק א]\n\nטקסט";
    let (html, _) = ksav_engine::compile_html(contents, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(
        !html.contains("<code data-lang=\"typc\">תוכן</code>"),
        "the contents came out as a code block: {html}"
    );
    assert!(
        html.contains("<ol") && html.contains("פרק א"),
        "no contents list in: {html}"
    );

    // Everything nests without limit: a parallel inside a note inside a table
    // cell still reaches the export.
    let nested = "#טבלה(עמודות: 1,\n  תא[#הערה[בהערה #מקביל[צד א][צד ב]]],\n)";
    let (html, _) = ksav_engine::compile_html(nested, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(html.contains("צד א"), "nested first side lost: {html}");
    assert!(html.contains("צד ב"), "nested second side lost: {html}");
    assert!(html.contains("בהערה"), "nested note body lost: {html}");
}

#[test]
fn a_columns_block_survives_html_export() {
    // `#טורים_בלוק` (and `#cols`) is Typst's `columns` element, and the HTML
    // backend ignores it and drops the element with its content — the same way
    // it ignored `grid` before the rule above. A columns block is a layout, so
    // the words belong in the reflowable export in document order.
    let block = "לפני\n\n#טורים_בלוק(2)[אלף בית גימל]\n\nאחרי";
    let (html, warnings) =
        ksav_engine::compile_html(block, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    for word in ["אלף", "בית", "גימל"] {
        assert!(
            html.contains(word),
            "{word} lost from the columns block: {html}"
        );
    }
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("columns was ignored")),
        "the export still reports columns as ignored: {warnings:?}"
    );

    let english = "#cols(2)[Aleph Beis Gimmel]";
    let (html, _) = ksav_engine::compile_html(english, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(
        html.contains("Aleph") && html.contains("Gimmel"),
        "the English spelling lost the block too: {html}"
    );
}

#[test]
fn an_indent_block_keeps_its_words_in_html_export() {
    // `#הזחה` is `pad(right: 1.5em, …)`, and Typst's HTML backend ignores `pad`
    // and drops the element with its content — so every word of an indented
    // block left the reflowable export. The shipped `letter.ksav` template wraps
    // its two paragraphs in `#הזחה`, and both were missing from its HTML.
    let block = "לפני\n\n#הזחה[אלף בית גימל]\n\nאחרי";
    let (html, warnings) =
        ksav_engine::compile_html(block, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    for word in ["אלף", "בית", "גימל"] {
        assert!(
            html.contains(word),
            "{word} lost from the indent block: {html}"
        );
    }
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("pad was ignored")),
        "the export still reports pad as ignored: {warnings:?}"
    );

    let english = "#indent_[Aleph Beis Gimmel]";
    let (html, _) = ksav_engine::compile_html(english, &DocConfig::default(), &Assets::default())
        .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(
        html.contains("Aleph") && html.contains("Gimmel"),
        "the English spelling lost the block too: {html}"
    );
}

#[test]
fn a_channel_note_body_reaches_the_html_export() {
    // A note routed to a declared channel goes through `_ap_note`, which keeps
    // its body in `box(place(hide(body)))` for the paged band. Typst's HTML
    // backend ignores `place`, so the marker printed and the note's words
    // left the export with nothing said.
    let doc = "#ערוץ(\"פירוש\", מיקום: \"רגל\")\n\nטקסט#הערה(ערוץ: \"פירוש\")[גוף הפירוש] סוף.";
    let (html, warnings) =
        ksav_engine::compile_html(doc, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(
        html.contains("גוף הפירוש"),
        "the channel note's body is lost: {html}"
    );
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("place was ignored")),
        "the export still reports place as ignored: {warnings:?}"
    );
}

#[test]
fn a_deferred_note_body_reaches_the_html_export() {
    // `#גופי_הערות[…]` holds the definitions of the notes whose bodies are
    // written at the end of the document, and it is `place(block(height: 0pt,
    // …))`. Typst's HTML backend ignores `place`, and with it the definitions —
    // so `#הערה_בשם("א")` found no body and printed a red `?`, and the note's
    // words left the export. The shipped `article.ksav` template writes its
    // closing note this way.
    let doc = "טקסט#הערה_בשם(\"א\") סוף.\n\n#גופי_הערות[#גוף_הערה(\"א\")[גוף ההערה]]";
    let (html, warnings) =
        ksav_engine::compile_html(doc, &DocConfig::default(), &Assets::default())
            .unwrap_or_else(|d| panic!("html export failed: {d:?}"));
    assert!(
        html.contains("גוף ההערה"),
        "the deferred note's body is lost: {html}"
    );
    assert!(
        !html.contains('?'),
        "the note still prints its dangling ? mark: {html}"
    );
    assert!(
        !warnings
            .iter()
            .any(|d| d.message.contains("place was ignored")),
        "the export still reports place as ignored: {warnings:?}"
    );
}

#[test]
fn an_html_request_returns_html_rather_than_pages() {
    let req = serde_json::json!({ "body": "#כותרת2[כותרת]", "format": "html" }).to_string();
    let out: serde_json::Value =
        serde_json::from_str(&ksav_engine::compile_request(&req).json()).expect("valid json");
    assert_eq!(out["ok"], true, "diagnostics: {:?}", out["diagnostics"]);
    assert!(out["html"].as_str().unwrap().contains("<h2>כותרת</h2>"));
}
