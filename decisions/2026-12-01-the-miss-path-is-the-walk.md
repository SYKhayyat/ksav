# The miss path is the walk, until the engine's answer is incremental

`#238`'s plan has one open question at the end of part 2b: when a keystroke
cannot be carried — it touches a `#`, a bracket, a note's head, a fence — should
`notesIn` keep walking the text in TypeScript, or ask the engine directly? The
plan said the bench decides. The bench has now decided.

## Decided

- **The miss path is the TypeScript walk, and it stays.** At 634 KB a walked
  `notesIn` (4,860 notes, memo defeated) costs **16.5 ms**, and the three
  readers of it total **16.6 ms** per keystroke: one dropped frame at 60 Hz, and
  only on the ~42% of edits that cannot be carried. The carried 58% cost
  ~0.2 ms.

- **A synchronous engine answer is worse than the thing it would replace.** The
  same document in the engine (6,480 notes) costs **79.6 ms** for one keystroke
  with its answer, and 75.6 ms to open. That is not the increment: `answer`
  calls `notes()`, which re-walks the document and serialises every row. Five
  times the walk it would replace.

- **Part 3 therefore starts in the engine, not in `spans.ts`.** Retiring the
  TypeScript scanner waits on an incremental `answer` that reuses the reparsed
  range `edit` already returns and shifts the rows it did not touch (#320).
  Until that exists, `spans.ts`'s `scan` and `notesIn` are the fast path and are
  not dead code.

- **`shiftIndex` stays in every outcome.** It walks nothing; it moves the
  engine's installed rows across a prose keystroke. Its correctness is held to
  the walk by `noteshift.test.mjs` (3,023,726 edits swept, 57.9% carried, none
  wrong), and when the walk is retired its oracle becomes the engine's answer
  for the same text.

## Evidence

`npm run bench` in `ksav/app`, and `cargo test --release --test note_oracle --
--ignored --nocapture` in `ksav/engine`, both on an otherwise idle machine,
1 December 2026. The app bench's note section was added for this question; the
engine timing existed since part 1 and had never run, because it is `#[ignore]`d
— it panicked on its first run (half of a Hebrew corpus is not a byte offset)
and now starts from the first character boundary past the middle.

| measure, 634 KB | cost |
|---|---|
| scan, one keystroke | 8.2 ms |
| scan + the asks after it | 22.2 ms |
| scan memo hit, editing set | 0.168 ms |
| `notesIn`, walked | 16.5 ms |
| three note readers, per keystroke | 16.6 ms |
| engine `edit` + `answer` | 79.6 ms |
