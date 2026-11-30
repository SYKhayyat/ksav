# The table was wrong, not the keycap

#164, second half. The first half made a key that types a Latin letter or a
digit read as that character outside the editor, as CodeMirror reads it inside,
and wrote `ksav/app/test/keylayout.test.mjs` to put the same keydowns through
both readers on five layouts. That file came back with 2 of its 31 assertions
failing, both on one chord on one layout:

- `qwertz: the keycap printed in the menu runs its action in the editor`
- `qwertz: and the same press runs the same action outside the editor`

The chord is `Mod-Shift-7`, which the menu prints beside `numbered`. A QWERTZ
keyboard types `/` with Shift+7, and `Mod-/` was `hideLine`. So the key the
menu promised a numbered list on hid the line instead.

Two things could have been wrong: the keycap the menu prints, or the binding
table. This record says which.

## Decided

- **The binding table was wrong. The keycap the menu prints was right.** On a
  QWERTZ keyboard the key with 7 on it, held with Ctrl and Shift, is exactly
  what the menu says it is. What was wrong is that the table gave that one
  physical press to two actions: once spelled `Mod-Shift-7` and once spelled
  `Mod-/`. The table's own rule is one combination, one action, and it was
  broken on every layout that types `/` with Shift+7, which is most keyboards
  outside the US: German, Swiss, Spanish, Italian and the Nordic layouts.

- **Keycaps are not drawn per layout.** Drawing them per layout would print
  Ctrl+Shift+7 beside `hideLine` on a QWERTZ machine, which is true, and it
  would then sit beside `numbered` showing the same keycap. A legend cannot
  give one press two meanings; it can only show that the table tried to. So a
  per-layout legend would have exposed the fault and repaired nothing. It also
  cannot be built everywhere the application runs: the layout map a page can
  read is a Chromium interface, absent from the WebKit views the desktop shell
  uses on macOS and Linux. That second reason is from knowledge of the
  platforms and was not tested here; the first reason is enough alone.

- **`hideLine` is the one that moves, to `Mod-Shift-h`.** One of the two had to
  leave, and the choice was measured, not argued. The QWERTZ Shift+7 press was
  put through CodeMirror itself with each candidate table:

  | Table | Editor, Windows and Linux | Editor, Mac | Outside the editor |
  |---|---|---|---|
  | as it shipped | `hideLine` | `numbered` | `numbered` |
  | `numbered` moved away | `hideLine` | nothing | nothing |
  | `hideLine` moved away | `numbered` | `numbered` | `numbered` |

  Only the last row is one answer. With `Mod-/` unbound, CodeMirror's match on
  the character finds nothing, falls back to the digit, and agrees with the
  window resolver. With `numbered` moved instead, the editor still hides a line
  on a press the resolver reads as nothing, and on a Mac the press does
  nothing at all, because there CodeMirror ignores the typed character under
  Cmd+Shift. `Mod-/` could never be pressed on a QWERTZ Mac in the first place.

  `Mod-Shift-h` because it is Word's key for hidden text, it was free in the
  table and in the CodeMirror keymaps that sit behind the table, and a letter
  is the one kind of key the first half already holds on every layout.

- **`Mod-/` does not come back as an alias.** An alias is matched exactly as a
  binding is, so it would bring the collision back under another name.

## The rule this leaves for the table

A chord on a character that some layout types with Shift is the same press as
the shifted key underneath it. It may not share the table with that key's own
chord. `/` and Shift+7 was the case found; the rule is the general one.

## What holds it

`keylayout.test.mjs`, at 31 assertions, all passing. Nothing in it was
weakened: `Mod-Shift-7` on QWERTZ is still pressed and still has to run
`numbered` in both places.

One thing was added inside an existing assertion, and it is the reason the
first half shipped red without knowing. CodeMirror decides whether it is on a
Mac when it is imported, from the machine running the suite. On a Mac it
ignores the character under Cmd+Shift, so the suite there read the press as
`numbered` and passed 31 of 31 with the collision in the table. The two
failures appear only on Windows and Linux. The check that the menu's keycap
runs its action now also asks the table alone: does this press type a
character that is bound as well? That question has no machine in it. Restoring
`hideLine` to `Mod-/` fails it on a Mac.

To see the other reading on a Mac:

```
NODE_OPTIONS=--no-experimental-global-navigator npm test -- keylayout
```

## What it cost

`Mod-/` hid a line on a US keyboard and no longer does. That is the line
toggle in every code editor, and the writers who knew it lose it. It was paid
knowingly: the alternative was a key that works on one layout and lies on the
rest.

## State

Settled: the pair. `hideLine` is `Mod-Shift-h`; `numbered` keeps
`Mod-Shift-7` and answers to it on all five layouts, in the editor and out.

Not settled, and of the same kind. These were seen with modelled key events,
not a real QWERTZ keyboard:

- `hideBlock` and `hiddenBreak` are still on `/`. On QWERTZ `hideBlock` runs
  outside the editor and not in it.
- Shift+0 types `=`, so it zooms in inside the editor and does nothing outside.
- The `-` key sits where a US keyboard has `/`, so it zooms out inside the
  editor and does nothing outside.

Not run: the acceptance script, the browser halves of the suite that need the
engine in the bundle, and `Mod-Shift-h` in a real browser, where Firefox has a
use of its own for that key.
