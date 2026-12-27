//! Every `tests/*.rs` file is listed in exactly one of the two test binaries.
//!
//! `autotests = false` in `Cargo.toml` (see "merge engine integration tests
//! into shared binaries") means Cargo no longer discovers test files by itself:
//! `tests/main.rs` and `tests/isolated.rs` each name their modules by hand. A
//! new file added to `tests/` and left out of both lists compiles, sits there,
//! and never runs — a silent gap rather than a failure. This test turns that
//! silence into a red run, and also catches a listed module whose file is gone.

use std::collections::BTreeSet;
use std::path::Path;

/// The `.rs` files named by `mod ...;` and `#[path = "..."]` in one test root.
fn listed(source: &str, dir: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut explicit: Option<String> = None;
    for line in source.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("#[path") {
            if let Some(start) = rest.find('"') {
                let rest = &rest[start + 1..];
                if let Some(end) = rest.find('"') {
                    explicit = Some(rest[..end].to_string());
                }
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("mod ") {
            if let Some(name) = rest.strip_suffix(';') {
                let name = name.trim();
                let file = explicit.take().unwrap_or_else(|| format!("{name}.rs"));
                // `mod common;` is a directory, not an integration test file.
                let candidate = dir.join(&file);
                if candidate.is_file() {
                    out.insert(file);
                }
            }
        }
    }
    out
}

#[test]
fn every_test_file_is_listed_in_one_binary() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let mut names_in_dir = BTreeSet::new();
    for entry in std::fs::read_dir(&dir).expect("tests directory") {
        let entry = entry.expect("tests entry");
        let path = entry.path();
        if path.is_file() && path.extension().is_some_and(|e| e == "rs") {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            names_in_dir.insert(name);
        }
    }

    let roots = ["main.rs", "isolated.rs"];
    let mut listed_in = std::collections::BTreeMap::new();
    for root in roots {
        let source = std::fs::read_to_string(dir.join(root)).expect("test root");
        let modules = listed(&source, &dir);
        assert!(
            !modules.is_empty(),
            "{root} lists no test modules — did the parser stop matching?"
        );
        for name in &modules {
            if let Some(other) = listed_in.insert(name.clone(), root) {
                panic!("{name} is listed in both {other} and {root}; keep each test file in one binary");
            }
        }
    }

    // The roots themselves are binaries, not modules.
    let mut unlisted: Vec<&String> = names_in_dir
        .iter()
        .filter(|name| !roots.contains(&name.as_str()))
        .filter(|name| !listed_in.contains_key(*name))
        .collect();
    unlisted.sort();
    assert!(
        unlisted.is_empty(),
        "these tests/*.rs files are in neither main.rs nor isolated.rs, so Cargo never runs them:\n  {}",
        unlisted
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join("\n  ")
    );

    // And a listed module whose file was deleted or renamed should not linger.
    let mut missing: Vec<(&String, &str)> = listed_in
        .iter()
        .filter(|(name, _)| !names_in_dir.contains(*name))
        .map(|(name, root)| (name, *root))
        .collect();
    missing.sort();
    assert!(
        missing.is_empty(),
        "these modules are listed but their files do not exist:\n  {}",
        missing
            .iter()
            .map(|(s, root)| format!("{s} (in {root})"))
            .collect::<Vec<_>>()
            .join("\n  ")
    );
}
