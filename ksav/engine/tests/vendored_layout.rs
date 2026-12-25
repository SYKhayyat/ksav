//! The vendored typst-layout: the same copy in every lock file, and the patch
//! that is in the sources is the patch that is written down.
//!
//! # The finding
//!
//! This repository carries a patched `typst-layout` (#386, #387 — upstream
//! typst/typst#5314) as a `[patch.crates-io]` path dependency, under
//! `ksav/engine/vendor/typst-layout`, with the changes kept as a patch file
//! beside it. Three Cargo roots compile Typst — `ksav/engine`, `ksav/wasm` and
//! `ksav/app/src-tauri` — and each has its own `Cargo.lock`.
//!
//! Two things can silently undo the fix, and neither is a compile error:
//!
//! 1. **A lock file that resolves the registry crate.** A Typst bump, a
//!    `cargo update`, or a regenerated lock file while one of the three
//!    manifests lacks its `[patch.crates-io]` block puts `source = "registry+…"`
//!    back on `typst-layout` and the engine builds on the pristine 0.15.0
//!    again. Tests about footnotes keep passing everywhere except the two that
//!    were written for this — and those live in one crate, on one platform.
//! 2. **A re-vendored crate without the patch.** The vendor directory replaced
//!    by a fresh copy of the new upstream release, with the patch file still
//!    sitting next to it, un-applied and unread.
//!
//! # What this reads
//!
//! Line scanning, not a TOML parser: the engine has no toml dependency and
//! adding one to assert a handful of lines would cost more than the parse. The
//! patch file is read as unified diff and every line it adds must appear in the
//! vendored source file it names — which is what makes "the patch is the one in
//! use" a fact rather than a filename.
//!
//! # Bumping typst-layout
//!
//! `ksav/engine/vendor/README.md` has the steps. A new base version fails
//! `every_lock_file_resolves_the_vendored_base_version` until all three lock
//! files, all three manifests and the vendored copy agree again, and fails
//! `every_hunk_of_the_patch_is_in_the_vendored_source` until the patch is
//! re-applied to the new crate.

mod common;

use common::repo::{field, normalise, root, shown, uncommented};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Every Cargo root that compiles Typst, as the manifest and the lock beside it.
const ROOTS: [&str; 3] = ["ksav/engine", "ksav/wasm", "ksav/app/src-tauri"];

/// Where the one vendored copy lives, relative to the repository root.
const VENDOR: &str = "ksav/engine/vendor/typst-layout";

/// The patch against the pristine crate, relative to the repository root.
const PATCH: &str = "ksav/engine/vendor/typst-layout.patch";

fn read(root: &Path, rel: &str) -> String {
    let path = root.join(rel);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("{} is readable: {e}", path.display()))
}

/// The base version the vendored copy carries: upstream's, unchanged.
///
/// Read rather than written down twice, because a constant here and a version
/// in `Cargo.toml` are the two copies that drift apart on the day of a bump.
fn base_version(root: &Path) -> String {
    let manifest = read(root, &format!("{VENDOR}/Cargo.toml"));
    // The `[package]` table's own `name`/`version`, which come before any of the
    // dependency tables that have `version` keys of their own.
    let head = manifest
        .split("[package]")
        .nth(1)
        .map(|rest| rest.split("\n[").next().unwrap_or(rest))
        .unwrap_or("");
    let name = head
        .lines()
        .find_map(|l| l.trim().strip_prefix("name = \""))
        .map(|v| v.trim_end_matches('"').to_string());
    if name.as_deref() == Some("typst-layout") {
        if let Some(version) = head
            .lines()
            .find_map(|l| l.trim().strip_prefix("version = \""))
        {
            return version.trim_end_matches('"').to_string();
        }
    }
    panic!(
        "{} declares no `name = \"typst-layout\"` + `version` pair — the vendored \
         crate is either not there or not the crate this file is about",
        shown(root, &root.join(VENDOR).join("Cargo.toml")),
    );
}

/// The `[[package]]` block for `name = "typst-layout"` in a lock file.
fn lock_block(text: &str, manifest: &str) -> Vec<String> {
    let blocks: Vec<&str> = text.split("[[package]]").collect();
    let hits: Vec<&&str> = blocks
        .iter()
        .filter(|b| b.lines().any(|l| l.trim() == "name = \"typst-layout\""))
        .collect();
    assert_eq!(
        hits.len(),
        1,
        "{manifest} has {} `typst-layout` packages, expected exactly one",
        hits.len()
    );
    hits[0]
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

/// Every lock file resolves `typst-layout` to the vendored copy's version, from
/// the vendor directory and not from crates.io.
#[test]
fn every_lock_file_resolves_the_vendored_base_version() {
    let root = root();
    let base = base_version(&root);
    let mut seen = BTreeMap::new();

    for crate_dir in ROOTS {
        let manifest = format!("{crate_dir}/Cargo.lock");
        let text = read(&root, &manifest);
        let block = lock_block(&text, &manifest);

        let version = block
            .iter()
            .find_map(|l| l.strip_prefix("version = \""))
            .map(|v| v.trim_end_matches('"').to_string())
            .unwrap_or_default();
        assert_eq!(
            version, base,
            "{manifest} resolves typst-layout {version}, the vendored base is \
             {base} — the patch sits on the base version, so a lock that drifted \
             from it is building a crate this repository never read"
        );

        // A `source` or `checksum` line is how a lock says "the registry crate".
        // The vendored copy is a path dependency, so it has neither.
        let registry: Vec<&String> = block
            .iter()
            .filter(|l| l.starts_with("source = ") || l.starts_with("checksum = "))
            .collect();
        assert!(
            registry.is_empty(),
            "{manifest} resolves typst-layout from the registry ({registry:?}) — \
             the patched copy in {VENDOR} is not being used by this root"
        );

        seen.insert(manifest, version);
    }

    assert_eq!(
        seen.len(),
        ROOTS.len(),
        "every Cargo root was read: {seen:?}"
    );
}

/// Every manifest patches `typst-layout` to that one directory, and its version
/// requirement still admits the vendored version.
#[test]
fn every_cargo_root_patches_typst_layout_to_the_vendored_copy() {
    let root = root();
    let base = base_version(&root);
    let vendored = normalise(&root.join(VENDOR));

    let mut checked = 0;
    for crate_dir in ROOTS {
        let manifest_rel = format!("{crate_dir}/Cargo.toml");
        let text = uncommented(&root.join(&manifest_rel));

        // `[patch.crates-io]` runs until the next table header.
        let section = text
            .split("[patch.crates-io]")
            .nth(1)
            .map(|rest| rest.split("\n[").next().unwrap_or(rest))
            .unwrap_or("");
        let line = section
            .lines()
            .map(str::trim)
            .find(|l| l.starts_with("typst-layout"))
            .unwrap_or_else(|| {
                panic!(
                    "{manifest_rel} has no `typst-layout` entry under \
                     `[patch.crates-io]` — this root would compile the registry \
                     crate, without the #386 and #387 fixes"
                )
            });

        let path = field(line, "path").unwrap_or_else(|| {
            panic!("{manifest_rel}: `{line}` names no `path` — the patch is only a copy of this repository when it points into it")
        });
        let resolved = normalise(&root.join(crate_dir).join(path));
        assert_eq!(
            resolved,
            vendored,
            "{manifest_rel} patches typst-layout to {}, the vendored copy is {}",
            shown(&root, &resolved),
            shown(&root, &vendored)
        );

        // `typst-layout = "0.15"` in the engine is what the patch has to
        // satisfy: `[patch]` overrides the source, not the version requirement.
        for line in text.lines().map(str::trim) {
            let Some(rest) = line.strip_prefix("typst-layout = \"") else {
                continue;
            };
            let req = rest.trim_end_matches('"');
            assert!(
                base.starts_with(req.trim_end_matches('*')),
                "{manifest_rel} requires typst-layout {req}, the vendored copy is \
                 {base} — cargo refuses a patch whose version does not satisfy the \
                 requirement, and a bump of one without the other is that error"
            );
        }
        checked += 1;
    }
    assert_eq!(checked, 3, "every Cargo root was read");

    // The thing the three manifests point at is the crate they expect.
    let vendored_manifest = read(&root, &format!("{VENDOR}/Cargo.toml"));
    assert!(
        vendored_manifest.contains("name = \"typst-layout\""),
        "{VENDOR}/Cargo.toml is not the typst-layout crate"
    );
    assert!(
        Path::new(&vendored).join("src/flow/compose.rs").exists(),
        "{VENDOR} holds no src/flow/compose.rs — it is not the crate source"
    );
}

/// Every line the patch adds is in the vendored source file the patch names.
///
/// The failure this catches is the quiet one: a new upstream version copied
/// over the vendor directory, `[patch.crates-io]` and the patch file both still
/// there, and the fixes gone.
#[test]
fn every_hunk_of_the_patch_is_in_the_vendored_source() {
    let root = root();
    let patch = read(&root, PATCH);
    let mut file: Option<PathBuf> = None;
    let mut checked: BTreeMap<String, usize> = BTreeMap::new();
    let mut missing: Vec<String> = Vec::new();

    for line in patch.lines() {
        if let Some(rest) = line.strip_prefix("+++ b/") {
            file = Some(root.join(VENDOR).join(rest.trim()));
            continue;
        }
        // `--- a/…` names the pristine file, which is not in the tree.
        if line.starts_with("--- ") || line.starts_with("@@") {
            continue;
        }
        let Some(added) = line.strip_prefix('+') else {
            continue;
        };
        let Some(path) = &file else {
            panic!("{PATCH}: a `+` line before any `+++ b/` header: {line:?}");
        };
        let source = fs::read_to_string(path).unwrap_or_else(|e| {
            panic!(
                "{PATCH} names {}, which is not readable: {e}",
                path.display()
            )
        });
        // `/` on every platform: the patch file writes its paths that way and
        // the keys below are compared as text.
        let rel = shown(&root, path).replace('\\', "/");
        if !source.lines().any(|l| l.trim_end() == added.trim_end()) {
            missing.push(format!("{rel}: {added}"));
        }
        *checked.entry(rel).or_default() += 1;
    }

    assert!(
        !checked.is_empty(),
        "{PATCH} adds no lines at all — it was read and understood nothing, which \
         would make this test pass on an empty file"
    );
    // The two files the two fixes live in. If a patch is ever rebased onto a new
    // upstream and a hunk moves, this is the line that asks whether it moved on
    // purpose.
    for file in ["src/flow/compose.rs", "src/flow/distribute.rs"] {
        assert!(
            checked.contains_key(&format!("{VENDOR}/{file}")),
            "{PATCH} has no hunk in {file} (patched: {:?})",
            checked.keys().collect::<Vec<_>>()
        );
    }
    assert!(
        missing.is_empty(),
        "{} line(s) that {PATCH} adds are not in the vendored source — the patch \
         file and the crate have drifted apart:\n    {}",
        missing.len(),
        missing.join("\n    ")
    );
}
