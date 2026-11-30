# Accepted debts — the one ledger

The split's decisions records each said "recorded, not laundered" about the
items its carve chose not to do. This file is the single ledger those records
point at, so no item lives in three places that must be kept in sync by hand
(the audit's #144 finding).

Each entry names its origin, its cost, and the condition under which it should
be paid. An entry with no such condition is not a debt, it is a complaint —
and does not belong here.

## On the ledger

1. **`openKeys` (the keys drawer's door) lives in `commandsdrawer.ts`** — a
   file named for a different drawer.
   From: wave 7 (§ the keys-drawer bucket decision). Cost: a reader looking
   for the keys drawer's open door finds a commands file. Pay when: the keys
   drawer gets its own module (it is currently three: panelviews' view,
   settingsdrawer's capture, commandsdrawer's door).
   **filed as #160** (2026-10-25); **paid 2026-10-26**: the door is
   keysdrawer.ts's now, with a header mapping all three pieces of the
   drawer and a test holding the door's two failure modes. The view and
   the capture stay where they are, as the finding's scope said.

2. **`syncGlobals`/`setEditingMode` stayed in main.ts against the plan's wave-10
   move list** — they are compartment composition, and moving them would wire
   main to docswitch for main's own assembly.
   From: wave 10. Cost: main.ts holds two functions the plan named for
   docswitch. Pay when: the compartment machinery itself moves (the plan's
   wave-10 stay-list would have to be amended first).
   **filed as #161** (2026-10-25); **paid 2026-10-26**: the stay-circuit
   is answered rather than argued. "Toward docswitch" was the plan's
   mistake — docswitch is downstream of the machinery — so the machinery
   moved to compartments.ts (418: the compartments, editorTheme,
   syncGlobals/setEditingMode, the keymap builders, the completers, the
   prose view) and main kept the recipe (makeState, runAction, the
   structure dispatch) behind one wiring. The plan's wave-10 record is
   amended in place with the reasoning, dated.

3. **§4 item 1's line number (main.ts ≤ ~1,500) is not met** — 3,980 lines
   after wave 12 part 1 (as measured on this date). The contents test is met (boot + assembly + wirings +
   the header map, no feature region); the remainder is the notebook assembly
   the plan's wave 10 explicitly retains.
   From: wave 10, re-counted in wave 11. Pay when: the plan is amended to
   move the assembly itself — a decision, not a cleanup.
   **Paid 2026-10-26** (#161's move, amended plan): the assembly's
   machinery moved out (compartments.ts), the recipe stays, and main.ts is
   3,439 — the count the entry asked for, no longer against the amendment
   the pay named. The ≤1,500 aspiration stays unmet on purpose: the
   remaining 3,439 is boot, the action table and the switch machine's
   wirings, and the plan says so.
   **filed as #162** (2026-10-25).

4. **The Girsa handoff poll and onboarding are still main.ts's** — wave 12
   part 1 moved the reveal feature; these two tangled their extractions and
   were reverted rather than shipped.
   From: wave 12 part 1 (#147). Cost: ~270 lines of feature code under an
   assembly name. Pay when: a session can run the app in a browser — the
   onboarding overlay and the poll's visibility behaviour are not
   verifiable from text fences alone.
   **Paid 2026-10-25** (#147): both moved and driven in Chromium against
   the live engine — the overlay's whole lifecycle and a
   visibility/focus flurry over the poll, zero page errors.

5. **The noteStyleRows/tierStyleRows merge and the default-rows migration to
   `fieldControl`** — the two have drifted beyond a safe parameterisation
   (different knobs, engine defaults, option lists), and the skip-on-default
   magic is per-knob judgement.
   From: #152. Cost: ~130 duplicated lines in stylespanel.ts and two
   vocabularies for one knob at the default scope. Pay when: a UI-verification
   session (the styles panel open in a browser).
   **filed as #158** (2026-10-25); **paid 2026-10-25**: one `tierInkRows`
   builder serves both sections, the knob tables carry what differed, and
   the ink knobs went through the shared family — driven in Chromium
   against the live engine (structure, writes, and the single-tier clear
   the old selects could not do).

6. **The 2-preview desync** — `followCaretInPreview`, `settleExactly` and
   `previewWindowOf` are single-preview; a 2-source/2-preview arrangement
   builds and silently stops syncing.
   From: #153. Cost: a latent behaviour gap behind a feature nobody has built.
   Pay when: someone builds a multi-preview arrangement.
   **filed as #163** (2026-10-25).

7. **The `e.code`/`e.key` split between the window resolver and CodeMirror** —
   decided by record (#148), with its boundary stated at the derivation site:
   character-key bindings resolve in the editor and not outside it.
   From: #148. Pay when: a binding table entry actually needs a character key
   outside the editor.
   **filed as #164** (2026-10-25).
   **Paid in part 2026-11-30**: the record was wrong for one class and is a
   mechanism for it now. Read by position, a Latin layout that moves letters
   (German, French, Dvorak) ran a different action outside the editor than in
   it — Ctrl+Z on a German keyboard was `undo` in the editor and `redo`
   outside. `bindings.eventToKey` reads a key that types a Latin letter or a
   digit as that character and every other key by position, and
   `keylayout.test.mjs` puts the same keydowns through CodeMirror and through
   it, per layout. Still by record, because what the keyboard sends is not
   knowable without one: punctuation chords on a layout that moves them, and
   Alt chords off a US layout — both named at `eventToKey`.
   **One punctuation chord settled the same day**, because the mechanism
   found it: on a QWERTZ layout `/` is typed with Shift+7, so `Mod-/`
   (`hideLine`) and `Mod-Shift-7` (`numbered`) were one press. In the editor on
   Windows and Linux it hid the line; outside the editor, and on a Mac, it was
   the numbered list. The question was whether the keycaps should be drawn per
   layout or the table was wrong, and the table was wrong: drawn per layout,
   both actions show Ctrl+Shift+7, and no drawing gives one press two
   meanings. `hideLine` moved to `Mod-Shift-h`; moving `numbered` instead
   would have left the same press hiding a line in the editor and doing
   nothing outside it. The rule this leaves for the table: a chord on a
   character that some layout types with Shift is the same press as the
   shifted key under it, so it may not share the table with that key's chord.
   `hideBlock` and `hiddenBreak` are still on `/` and still open.

8. **The download-tier binding persisted in HANDLES** duplicates a fact
   `LibraryEntry.fileName` holds — the right artifact is `kind` on the library
   entry.
   From: #154. Cost: one redundant store row per download-bound document.
   Pay when: the binding store is next touched.
   **filed as #165** (2026-10-25); **paid 2026-10-26**: `rememberBinding`
   writes no download-tier row (and drops a stale one on sight), and
   `files.bindingFor` reads the tier's name back off the library entry —
   the artifact the audit named. Verified in Chromium: a
   download-tier open shows its name in the title bar with the handles
   store empty.

9. **api.ts is four things in one file** — the jump/reveal/places triplication
   is fixed (#149); the wire-vocabulary / cache / transports / scan-memo file
   split is not.
   From: #149. Cost: adding an engine service touches one file that could be
   four. Pay when: the next engine service lands.
   **filed as #166** (2026-10-25); **paid 2026-10-26**: api.ts is the
   wire vocabulary and the two contracts (1,028 lines) with
   `transports.ts` (822), `compilecache.ts` (179) and `scanmemo.ts` (44)
   beside it. Call sites and every text fence that watched the moved code
   were rekeyed in the same commit.

10. **The perf items below the measured line** — spans' linear positional
    queries, rowlists' JSON.stringify row equality, the notes index's rescan
    cascade, the scan-cache full-string probes.
    From: #157. Cost: unmeasured at 1,000-page scale. Pay when: the profiling
    fixture (a 1,000-page sefer through `tools/bench-structure.mjs`) exists.
   **filed as #159** (2026-10-25); **paid 2026-10-26** (#159's measurements,
   then the fixes they named): the linear positional queries got a per-depth
   index over the scan's node list (#168 — a caret move at ~1,000 pages is
   1.78 ms, where it was 6.27 ms, and grows with the document rather than
   faster than it); the rescan cascade got the memo (#167). The row equality
   (0.30 ms) and the scan-cache probe (0.166 ms) were measured and
   acquitted. What remains is the scan itself — 21 ms per keystroke at this
   size, profiled as living in the assembly rather than the lex
   (`scanWire` 3.3 ms against `scan` 21.4 ms) — and it is #169's, with the
   profile result in the issue so the next session starts from evidence.

11. **Two garbled commit messages** (`0bbabc0` "Buffy", `2a6a767` a stray
    Cyrillic word) — left in pushed history deliberately; rewriting pushed
    history costs more than the typo. The same sentences are clean in the
    decisions records and SESSION_LOG.
    From: #144. No pay condition; recorded so nobody "fixes" it with a force-push.

## Not on the ledger

Anything a fence holds. A fence is a debt that cannot quietly grow.
