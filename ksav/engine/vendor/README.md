# The vendored `typst-layout`

`typst-layout/` is a copy of the crates.io crate **`typst-layout` 0.15.0** with
a footnote fix applied on top, and `typst-layout.patch` is the diff between the
pristine crate and this copy. Nothing else in the directory is Ksav's: the
crate's own source, manifest and README are upstream's, unedited.

## Why

The fault is upstream's, it is in `typst-layout`'s column composition loop, and
it prints a footnote entry on a page its marker is not on:

| Ksav issue | What goes wrong | Upstream |
| --- | --- | --- |
| #386 | A run of sticky headings migrates to the next page and leaves its notes' entries behind on the page before. `Composer` only snapshots `work` and `items`, so the column insertions and skips added in the earlier relayout pass survive the restore. | typst/typst#5314 |

**Upstream issue: <https://github.com/typst/typst/issues/5314>.** The fix is not
in a released crate as of 0.15.0, so the patched copy is selected with
`[patch.crates-io]`.

## What the patch changes

Two files, both in the flow composer:

- `ksav/engine/vendor/typst-layout/src/flow/compose.rs`
  - `InsertionMark` and `Insertions::mark` / `Insertions::restore` (#386): a
    rollback point recording vector lengths, separator presence, heights, width
    and skip count.
  - `Composer::sticky_marks` / `sticky_insertion_mark` / `column_insertion_mark`
    / `restore_column_insertions` (#386): the insertion mark a sticky group is
    restored to is the one remembered from the **first** pass that reached it,
    because the note was already placed in an earlier relayout pass of the same
    column.
- `ksav/engine/vendor/typst-layout/src/flow/distribute.rs`
  - `DistributionSnapshot` carries the insertion mark and `restore` rolls the
    column insertions back to it (#386).

The patch is 173 lines, 10 hunks and no other file changes — the vendored copy is
**not** run through `cargo fmt`, so the diff stays readable and re-applies.

## Who uses it

All three Cargo roots compile the same copy, each with its own
`[patch.crates-io]` block (Cargo only reads `[patch]` from the root manifest):

- `ksav/engine/Cargo.toml` → `vendor/typst-layout`
- `ksav/wasm/Cargo.toml` → `../engine/vendor/typst-layout`
- `ksav/app/src-tauri/Cargo.toml` → `../engine/vendor/typst-layout`

and the three lock files (`ksav/engine/Cargo.lock`, `ksav/wasm/Cargo.lock`,
`ksav/app/src-tauri/Cargo.lock`) record `typst-layout 0.15.0` with **no**
`source` and no `checksum` line — that absence is what a lock file says when a
crate comes from a path.

## How this stays true

- **`ksav/engine/tests/vendored_layout.rs`** fails if any of the three lock files
  resolves `typst-layout` to anything but this copy's version, or from the
  registry; if a manifest lost its `[patch.crates-io]` entry or points somewhere
  else; or if any line `typst-layout.patch` adds is missing from the vendored
  source (the "re-vendored without re-patching" failure).
- **`.github/workflows/upstream-watch.yml`** runs weekly (and on demand). It
  opens one issue in this repository — not a second one while one is open —
  when crates.io has a `typst-layout` newer than the base version here, or when
  typst/typst#5314 is closed. The check is `.github/scripts/upstream-watch.mjs`;
  its test is `ksav/app/test/upstream-watch.test.mjs`.

## Re-applying the patch on a new version

When the watch job says there is a new `typst-layout` (or a Typst bump moves the
requirement in `ksav/engine/Cargo.toml`):

1. **Get the pristine crate** of the new version. Either from the registry cache
   cargo just filled —
   `~/.cargo/registry/src/index.crates.io-*/typst-layout-<version>/` — or with
   `cargo download` / `cargo vendor` in a scratch directory. Nothing is fetched
   from the network by this repository's own scripts.
2. **Replace the copy with it:**

```sh
rm -rf ksav/engine/vendor/typst-layout
cp -r ~/.cargo/registry/src/index.crates.io-*/typst-layout-<version> ksav/engine/vendor/typst-layout
rm -f ksav/engine/vendor/typst-layout/Cargo.lock
```

   (the crate's own `Cargo.lock` is not used by a path dependency and is not
   vendored).

3. **Apply the patch:**

```sh
cd ksav/engine/vendor/typst-layout && patch -p1 < ../typst-layout.patch
```

   `ksav/engine/vendor/typst-layout/src/flow/compose.rs` is where both fixes live
   and where upstream touches the same functions most often; a rejected hunk
   there is a conflict to resolve by hand — the invariant to keep is the one in
   the table above (a restored sticky group's insertions roll back with it).
   Delete any
   `.orig`/`.rej` files a reject leaves behind; vendored files carry no backup
   copies.

4. **Regenerate the patch** so it stays the diff of the copy and not a memory
   of the old one:

```sh
P=~/.cargo/registry/src/index.crates.io-*/typst-layout-<version>
V=ksav/engine/vendor/typst-layout
{ for f in src/flow/compose.rs src/flow/distribute.rs; do
    diff -u --label "a/$f" --label "b/$f" "$P/$f" "$V/$f"; done
} > ksav/engine/vendor/typst-layout.patch
```

   (extra files under `$V` that `$P` does not have — `FIX-*.md`, editor
   droppings — are not part of the patch and should not stay in the copy.)

5. **Move the version everywhere it is written down:** the vendored crate's
   `Cargo.toml` is the single source of truth the test reads, so the three lock
   files update with `cargo update -p typst-layout` (or any cargo command that
   resolves the workspace) in `ksav/engine`, `ksav/wasm` and
   `ksav/app/src-tauri`. If the requirement line (`typst-layout = "0.15"`) in
   `ksav/engine/Cargo.toml` no longer admits the new version, bump it there.
6. **Run the guard and the two regression tests:**
   `cargo test --test heading_notes` in `ksav/engine`, then the whole engine
   suite.

## When upstream ships the fix

Drop the `[patch.crates-io]` block from the three manifests, delete this
directory and `typst-layout.patch`, remove `ksav/engine/tests/vendored_layout.rs`
and `.github/workflows/upstream-watch.yml` with its script and test, and let the
lock files resolve the registry crate again. `heading_notes.rs` stays: it is the
test for #386 and it passes against the pristine crate once upstream has the fix
in.
