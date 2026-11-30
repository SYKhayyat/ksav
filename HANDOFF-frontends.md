# Handoff: frontends (views in boxes)

> **State at 2026-11-30.** Steps 1–9 are on `main`; they merged in PR #256,
> which was `consolidate/all`. `main` is the only branch and the only worktree.
> Work on a branch off `main` in `/home/shaul/ksav`, and merge through a PR when
> CI is green. Only Claude works the repo now, so nothing needs claiming. The
> plan is `decisions/2026-11-23-frontends-are-views-in-boxes.md`; read §1, §2,
> §4 and §5 before writing anything.

### What is done (commit by commit)

| Commit | What |
|---|---|
| `e17fe4e` | Step 1: the decision record. |
| `52c17eb` | Step 2: `views.ts`, the registry (parts, modes, link modes, layers, the scope query). `views-builtin.ts` registers the built-ins through it. |
| `42a10e1` | Step 3: `Leaf.view` / `Leaf.link`, the mode line (`modeline.ts`) and the open-box picker. |
| `9263a9f` | #238 option 1: `spans.scan` is incremental (`rescan`). `scanFromScratch` is the oracle, and `test/scanincremental.test.mjs` holds the two equal. |
| `a553897` | Step 4: writer mode. `proseOrRaw("writer")` in `compartments.ts` installs `writerFacet` (never reveal) and `writerAtomic` (`EditorView.atomicRanges`). Test: `test/writer.test.mjs`. |
| `29a3b3e` | §2 `noteDelete` setting (`twoStep` default, or `immediate`), in `notedelete.ts`. It is bound only in the writer. |
| `94db938` | Step 5, **core only**: `subrange.ts`. `follow` maps a range through the primary's changes and returns `gone` if the range was deleted; `forward` sends a box's edit to the primary. Pins: `pinNote`, `pinnedNote`, `freshId`, which write `מזהה: "n…"` into the note's head. `engine/typst/ksav.typ` now accepts `מזהה:` on `#הערה` and `#הערה_בדרגה`. Test: `test/subrange.test.mjs`. |
| `239f0fe` | Writer fix: Backspace/Delete on a hidden formatting edge unwraps the command instead of deleting one bracket (`notedelete.unwrapRange`). |

### What is left, in order. Do one at a time, and commit each.

Steps 5–9 are done. Their commits are on `main` under the names `step 5`
through `step 9e`. Step 9 deleted prose mode, the shipped arrangements and the
source-motions setting. A document now opens in a window derived from it: a
body box in writer mode, plus one box per notes series.

1. **#238 option 2:** move the scan and the note index to Rust, async and
   incremental. **Bench first.** Option 1, the incremental JS `rescan`, is on
   `main`. Note that every cost fence in `app/test/*cost*.test.mjs` measures
   against `scanFromScratch`. Since `rescan`, a perturbed `scan(text + " ")`
   rescans only the tail and is no yardstick (#258).
2. **Step 10:** independent flows as linked documents. This waits on #43.

### How to work here

- **Gate per commit:** from `ksav/app`, run `npx tsc --noEmit && npm run lint && npm test`.
  `browserlang` and `importui` "asserted nothing" because there is no browser
  here. That is environmental, not yours.
- **Before calling anything green,** run `cd ksav && node tools/gate.mjs`, the
  whole gate. It also checks import cycles and the Hebrew product lexicon,
  which `npm test` does not.
- **Repo rules the tests enforce:**
  - every `src` module must be imported by some test;
  - an export that only its own file reads fails `modulesurface`, so unexport it;
  - only `spans.ts`/`plaintext.ts` may strip markup with a regex, so use `plaintext.plainText`;
  - every new UI string needs keys in **both** `i18n-en.ts` and `i18n-he.ts`.
- **Tests** import compiled modules from `../.tmp-test/<module>.mjs`, using
  `check(name, got, want)`, `ok` and `notOk` from `ksav/app/test/harness.mjs`. Copy
  `test/writer.test.mjs` for shape.
- **Commits** end with the `Co-Authored-By:` trailer. Branch off `main`, open
  a PR, and merge it when CI is green. Do not force-push.

### Known gaps / risks

- The writer's atomic ranges were checked against CodeMirror commands using a
  fake view (no DOM here). Nobody has typed in the writer in a real browser
  yet. Do that first if you have one (`npm run build`, then the desktop
  shell).
- `noteDelete`'s first-step hint uses `runtime.setStatus`; it was not seen on
  screen.
- `tools/gate.mjs` at handoff: 10 of 13 green. The editor suite passed
  14982 checks with 0 failures. Its ✗ comes only from `browserlang` and
  `importui` asserting nothing, because there is no browser in this shell.
  The engine `product_words` test failed: there were 30 new Hebrew UI words.
  This was fixed by regenerating the lexicon. **Any new Hebrew string needs
  `cd ksav/engine && cargo run --example emit-product-words`.** Not measured
  here: the 3 desktop-shell checks. Run them with
  `nix develop .#desktop --command bash -c "cd ksav && node tools/gate.mjs shell"`.
