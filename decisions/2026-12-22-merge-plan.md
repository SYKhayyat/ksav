# Merge plan: one repository, three builds

Follows [the proposal](2026-12-22-one-application-three-builds.md) and its §7 answers.
free-pi writes the code. Claude reviews it and gates each step. UI changes are asked about first.

Work happens in `~/sefer-merge` (local only, branch `merge`; pushing is disabled until the owner
approves creating the GitHub repository). Layout: Ksav's tree stays at the root, `girsa/` and
`sefer-crates/` are subdirectories, all three with full history. The old repositories stay the
live ones until the new one works; their later commits come over with
`git merge -X subtree=<dir>` (Ksav: a plain merge).

## 0 · Debt first (in the old repositories, so both benefit at once)

- Land the current Ksav batch and get its CI green.
- Girsa `main` is red on macOS: an archive that fails to unpack completely is accepted.
- sefer-crates #1–#4 (four small bugs).
- Girsa's startable defects, `docs/PLAN-2026-12-17.md` cluster B.

## 1 · One source tree (local)

- [x] Import the three histories.
- [ ] sefer-crates by path, not by pinned revision. Ksav pins 826ec5ad and Girsa 7d64cba
      (4 commits apart), and sefer-crates `main` is ahead of both.
- [ ] One CI workflow at the root running what the three ran. Delete the cross-repository
      checks it makes pointless (packet fixture, dependents check).
- Gate: both apps' own test suites pass from the new tree.

## 2 · Fences and three builds

- Feature/crate boundaries: girsa-only links no typst or fonts; ksav-only links no girsa
  corpus, search, lane or link; wasm names no file system and no Girsa; the combined app runs
  with no corpus and says so.
- Gate: a `cargo tree` check per build in CI, each shown to fail when its rule is broken.

## 3 · One command surface

- Girsa's 161 Tauri commands move to Ksav's service registry, a family at a time.
- Rust–TypeScript pairings are emitted from one source (Girsa #37 / Ksav #38).
- Gate: the surface test covers both sets; no behaviour change.

## 4 · One window (UI questions start here)

- One window, pane, scrolling and keymap layer. A library buffer and a writing buffer side by side.
- Fix the window-management and scrolling bugs once.
- Ksav #8, #9, #11 and #14 (the UAT) and Girsa #44 and #47 are designed against this window,
  not against either old shell.

## 5 · Features, then removal

- Quote and insert become direct calls (Ksav #66).
- Every search box offers regular, semantic or hybrid; hybrid shows separate groups
  (Girsa #19). Your own writing is embedded when chosen, with a setting for automatic.
- Linked commentary ordering (Ksav #64, #68).
- Last: delete the loopback, `girsa-post` and `ksav://` / deep links (part of Girsa #22 goes with them).

## Open issues

| Issues | What the merge does to them |
| --- | --- |
| Girsa #40 = Ksav #42 (native Rust UI) | One issue. Not started during the merge: one shell to rewrite instead of two, after step 4 |
| Girsa #36/#37/#38 = Ksav #37/#38/#39 | Pairs become single issues; #38's "two repos or one" question is answered |
| Girsa #64 | Its cross-repository semver break becomes one commit; still needs the owner's yes |
| Ksav #442, #443, #444, #238 | Current Ksav work; do them before step 4 |
| Ksav #43, #65, #184; Girsa #18, #21, #45, #46, #50, #52, #67 | Independent; after the merge, or in either old repo if wanted sooner (then merged over) |
| Girsa #66 | The owner's email to send; no code |

## Questions, asked when reached

Girsa's F16 and F17 rulings and #64 (step 0 and 5); the new repository's creation and name; every
UI change (from step 4).
