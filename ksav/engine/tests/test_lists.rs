//! Every `tests/*.rs` file is listed in exactly one test binary.
//!
//! `autotests = false` in `Cargo.toml` (see "merge engine integration tests
//! into shared binaries") means Cargo no longer discovers test files by itself:
//! `tests/main.rs` and `tests/isolated.rs` each name their modules by hand, and
//! a file that needs a process of its own gets its own `[[test]]` target in
//! `Cargo.toml` instead. A new file added to `tests/` and left out of all of
//! them compiles, sits there, and never runs — a silent gap rather than a
//! failure. This test turns that silence into a red run, and also catches a
//! listed module or target whose file is gone.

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

/// The `tests/*.rs` files that `Cargo.toml` gives a `[[test]]` target of their
/// own, as file names.
fn own_targets(manifest: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut in_test_target = false;
    // A `[[test]]` with a `name` and no `path` means `tests/<name>.rs`.
    let mut named: Option<String> = None;
    let quoted = |line: &str| -> Option<String> {
        let start = line.find('"')?;
        let rest = &line[start + 1..];
        let end = rest.find('"')?;
        Some(rest[..end].to_string())
    };
    for line in manifest.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            if in_test_target {
                if let Some(name) = named.take() {
                    out.insert(format!("{name}.rs"));
                }
            }
            in_test_target = line == "[[test]]";
            continue;
        }
        if !in_test_target {
            continue;
        }
        if line.starts_with("path") {
            if let Some(path) = quoted(line) {
                if let Some(name) = Path::new(&path).file_name() {
                    out.insert(name.to_string_lossy().into_owned());
                    named = None;
                }
            }
        } else if line.starts_with("name") {
            named = quoted(line);
        }
    }
    if in_test_target {
        if let Some(name) = named {
            out.insert(format!("{name}.rs"));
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

    let roots = ["main.rs", "isolated.rs", "timing.rs"];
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

    // The roots themselves are binaries, not modules. A file with a `[[test]]`
    // target of its own is a binary too, and counts as listed.
    let manifest =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
            .expect("engine manifest");
    let own = own_targets(&manifest);
    assert!(
        !own.is_empty(),
        "Cargo.toml names no [[test]] targets — did the parser stop matching?"
    );
    for name in &own {
        if roots.contains(&name.as_str()) {
            continue;
        }
        if let Some(other) = listed_in.insert(name.clone(), "Cargo.toml") {
            panic!(
                "{name} is listed in both {other} and Cargo.toml; keep each test file in one binary"
            );
        }
    }

    let mut unlisted: Vec<&String> = names_in_dir
        .iter()
        .filter(|name| !roots.contains(&name.as_str()))
        .filter(|name| !listed_in.contains_key(*name))
        .collect();
    unlisted.sort();
    assert!(
        unlisted.is_empty(),
        "these tests/*.rs files are in no test binary — not main.rs, not isolated.rs, and no [[test]] target in Cargo.toml — so Cargo never runs them:\n  {}",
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
        "these modules or targets are listed but their files do not exist:\n  {}",
        missing
            .iter()
            .map(|(s, root)| format!("{s} (in {root})"))
            .collect::<Vec<_>>()
            .join("\n  ")
    );
}
