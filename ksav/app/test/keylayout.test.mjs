// One press, one action, wherever the focus is and whatever the layout (#164).
//
// Two things read a keydown against the bindings table. Inside the editor it is
// CodeMirror, which is handed the table's strings and matches them its own way:
// the character the layout produces, then the key's base name when a modifier is
// down and the character matched nothing. Outside the editor it is
// `bindings.eventToKey` followed by a lookup in the same table. Nothing held the
// two to one answer; the arrangement was a comment and a ledger entry.
//
// This is the mechanism: the same keydown is put through **CodeMirror itself**
// (`runScopeHandlers` over a keymap built from the table) and through the
// application's resolver, and they must name the same action. It is run per
// layout, because a layout is exactly the thing that makes `key` and `code`
// disagree, and a US keyboard hides every failure this file exists for.
//
// # What a layout is, here
//
// The three fields a real keydown carries: `key` (the character), `code` (the
// position) and `keyCode` (which CodeMirror's fallback reads). Only **letters
// and digits** are modelled, because those are the keys whose three fields are
// fixed by the layout standard and by the UI Events rule for `keyCode`: a key
// that types an ASCII letter or digit reports that letter's code, and a key
// that types no ASCII character reports the code of its US position. What the
// punctuation keys report on a layout that moves them is
// implementation-specific, and so is the character an Alt chord produces — so
// neither is asserted off a US keyboard, and `bindings.eventToKey` says which
// bindings that leaves open.

import { check } from "./harness.mjs";
import { DEFAULT_KEYS, KEY_ALIASES, actionOnChord, chordSpellings, codeToKey, eventToKey, fixAltLetter, fixShiftLetter } from "../.tmp-test/bindings.mjs";
import { keymap, runScopeHandlers } from "@codemirror/view";
import { EditorState } from "@codemirror/state";

// CodeMirror's own test for which modifier `Mod` is, so the events built here
// carry the one it will read on the machine running the suite.
const MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const identity = Object.fromEntries([...LETTERS].map((l) => ["Key" + l.toUpperCase(), l]));

/** Position -> the letter it types, for the positions that type one. */
const LATIN = {
  qwerty: identity,
  // Z and Y trade places, which is the whole of it for letters.
  qwertz: { ...identity, KeyY: "z", KeyZ: "y" },
  // A/Q and Z/W trade places and M moves to the right of L.
  azerty: (() => {
    const m = { ...identity, KeyQ: "a", KeyA: "q", KeyW: "z", KeyZ: "w", Semicolon: "m" };
    delete m.KeyM;
    return m;
  })(),
  dvorak: {
    KeyR: "p", KeyT: "y", KeyY: "f", KeyU: "g", KeyI: "c", KeyO: "r", KeyP: "l",
    KeyA: "a", KeyS: "o", KeyD: "e", KeyF: "u", KeyG: "i", KeyH: "d", KeyJ: "h", KeyK: "t", KeyL: "n", Semicolon: "s",
    KeyX: "q", KeyC: "j", KeyV: "k", KeyB: "x", KeyN: "b", KeyM: "m", Comma: "w", Period: "v", Slash: "z",
  },
};

// SI-1452, as Windows and Linux report it under a modifier: the Hebrew letter,
// on the US position, and Shift gives the capital Latin letter of the keycap.
// The two positions that type punctuation there (Q is `/`, W is `'`) are left
// out with the rest of the punctuation.
const HEBREW = {
  KeyE: "ק", KeyR: "ר", KeyT: "א", KeyY: "ט", KeyU: "ו", KeyI: "ן", KeyO: "ם", KeyP: "פ",
  KeyA: "ש", KeyS: "ד", KeyD: "ג", KeyF: "כ", KeyG: "ע", KeyH: "י", KeyJ: "ח", KeyK: "ל", KeyL: "ך",
  KeyZ: "ז", KeyX: "ס", KeyC: "ב", KeyV: "ה", KeyB: "נ", KeyN: "מ", KeyM: "צ",
};

/** What the digit row types, unshifted and shifted, indexed by the digit. */
const DIGITS = {
  qwerty: ["0123456789", ")!@#$%^&*("],
  dvorak: ["0123456789", ")!@#$%^&*("],
  hebrew: ["0123456789", ")!@#$%^&*("],
  qwertz: ["0123456789", '=!"§$%&/()'],
  // The French row is the other way up: the digit is the shifted character.
  azerty: ['à&é"\'(-è_ç', "0123456789"],
};

/**
 * The keydown for "the keycap printed `name`", on a layout, or null where the
 * layout has no such keycap among the keys modelled.
 */
function press(layout, name, mods) {
  const base = {
    ctrlKey: mods.includes("Mod") && !MAC,
    metaKey: mods.includes("Mod") && MAC,
    altKey: mods.includes("Alt"),
    shiftKey: mods.includes("Shift"),
  };
  if (/^[0-9]$/.test(name)) {
    const [plain, shifted] = DIGITS[layout];
    return { ...base, key: (base.shiftKey ? shifted : plain)[+name], code: "Digit" + name, keyCode: 48 + +name };
  }
  const keyCode = name.toUpperCase().charCodeAt(0);
  if (layout === "hebrew") {
    const code = "Key" + name.toUpperCase();
    if (!HEBREW[code]) return null;
    return { ...base, key: base.shiftKey ? name.toUpperCase() : HEBREW[code], code, keyCode };
  }
  const code = Object.keys(LATIN[layout]).find((c) => LATIN[layout][c] === name);
  if (!code) return null;
  return { ...base, key: base.shiftKey ? name.toUpperCase() : name, code, keyCode };
}

/** A table string as its modifiers and its key: `Mod-Shift-k` -> [["Mod","Shift"], "k"]. */
function parts(chord) {
  const all = chord.split(/-(?!$)/);
  return [all.slice(0, -1), all[all.length - 1]];
}

export async function run() {
  // The editor's half, built the way `buildShortcutKeymap` builds it: the
  // table's string handed to CodeMirror untouched, the primary key and then the
  // aliases in force. What runs is recorded rather than done.
  let ran = null;
  const bound = { ...DEFAULT_KEYS };
  const editorKeys = [];
  for (const [id, key] of Object.entries(bound)) {
    for (const spelling of chordSpellings(key)) editorKeys.push({ key: spelling, run: () => ((ran = id), true) });
  }
  for (const [id, keys] of Object.entries(KEY_ALIASES)) {
    for (const key of keys) {
      for (const spelling of chordSpellings(key)) editorKeys.push({ key: spelling, run: () => ((ran = id), true) });
    }
  }
  const view = { state: EditorState.create({ extensions: [keymap.of(editorKeys)] }) };
  const inEditor = (e) => {
    ran = null;
    runScopeHandlers(view, e, "editor");
    return ran ?? "nothing";
  };
  const outside = (e) => {
    const key = eventToKey(e);
    return (key && actionOnChord(bound, key)) ?? "nothing";
  };

  // Every chord the table ships on a letter or a digit, aliases included.
  const chords = [...Object.values(bound), ...Object.values(KEY_ALIASES).flat()]
    .filter((c, i, all) => all.indexOf(c) === i)
    .map((c) => [c, ...parts(c)])
    .filter(([, mods, name]) => mods.includes("Mod") && /^[a-z0-9]$/.test(name));
  check("the table has letter and digit chords to hold", chords.length > 30, true);

  for (const layout of ["qwerty", "qwertz", "azerty", "dvorak", "hebrew"]) {
    // Alt chords are held on the US layout only: what character Alt puts on a
    // key elsewhere is the half that needs the keyboard itself.
    const held = chords.filter(([, mods]) => layout === "qwerty" || !mods.includes("Alt"));
    const misread = [];
    const split = [];
    const misnamed = [];
    for (const [chord, mods, name] of held) {
      const e = press(layout, name, mods);
      if (!e) continue;
      const want = actionOnChord(bound, chord);
      const inside = inEditor(e);
      const out = outside(e);
      if (inside !== want) misread.push(`${chord}: the editor runs ${inside}, the table says ${want}`);
      // The same question put to the table alone, because CodeMirror's answer
      // depends on the machine running this: on a Mac it ignores `key` under
      // Cmd+Shift, so a run there never reads a shifted press the way Windows
      // and Linux do. A press that types a character the table binds as well is
      // two chords on one of them, whichever machine this is.
      const typed = e.key.length === 1 && !/[a-z0-9]/i.test(e.key)
        ? actionOnChord(bound, [...mods.filter((m) => m !== "Shift"), e.key].join("-"))
        : undefined;
      if (typed && typed !== want) misread.push(`${chord}: the press types ${e.key}, and Mod-${e.key} is ${typed}`);
      if (out !== inside) split.push(`${chord}: ${inside} in the editor, ${out} outside it`);
      if (eventToKey(e) !== chord) misnamed.push(`${chord} is recorded as ${eventToKey(e)}`);
    }
    // The event shapes above are a claim about keyboards; this is CodeMirror
    // agreeing that a press built from them is the chord it was built for.
    check(`${layout}: the keycap printed in the menu runs its action in the editor`, misread, []);
    check(`${layout}: and the same press runs the same action outside the editor`, split, []);
    // Rebinding in Settings records a press through the same function, so the
    // name it stores has to be the one the press will answer to afterwards.
    check(`${layout}: and is recorded under the name the table spells`, misnamed, []);

    // The other direction: every letter position with the modifier down, bound
    // or not. A resolver that agrees only on the chords that exist would still
    // let the key *beside* one run something in one place and not the other.
    const stray = [];
    const positions = layout === "hebrew" ? HEBREW : LATIN[layout];
    for (const code of Object.keys(positions)) {
      for (const mods of [["Mod"], ["Mod", "Shift"]]) {
        const name = layout === "hebrew" ? code.slice(3).toLowerCase() : positions[code];
        const e = press(layout, name, mods);
        const inside = inEditor(e);
        const out = outside(e);
        if (inside !== out) stray.push(`${mods.join("+")}+${code}: ${inside} in the editor, ${out} outside it`);
      }
    }
    check(`${layout}: no letter position means one thing in the editor and another outside`, stray, []);
  }

  // The three a person would actually report, by name.
  const mod = { ctrlKey: !MAC, metaKey: MAC, altKey: false, shiftKey: false };
  // A German keyboard: the keycap Z is where a US keyboard has Y, and `redo`
  // is `Mod-y`. Read by position, Ctrl+Z outside the editor redid.
  const germanZ = { ...mod, key: "z", code: "KeyY", keyCode: 90 };
  check("Ctrl+Z on a German keyboard is undo in the editor", inEditor(germanZ), "undo");
  check("…and undo outside it, not redo", outside(germanZ), "undo");
  // Dvorak: the keycap K is where a US keyboard has V.
  const dvorakK = { ...mod, key: "k", code: "KeyV", keyCode: 75 };
  check("Ctrl+K on Dvorak opens the palette in the editor", inEditor(dvorakK), "palette");
  check("…and outside it", outside(dvorakK), "palette");
  check("…and rebinding with that press records the K it was", eventToKey(dvorakK), "Mod-k");
  // Hebrew: the keycap printed B types נ, and it is still Ctrl+B — the report
  // that put the position rule here in the first place (UAT 5), which holds.
  const hebrewB = { ...mod, key: "נ", code: "KeyB", keyCode: 66 };
  check("Ctrl+B on a Hebrew layout is bold in the editor", inEditor(hebrewB), "bold");
  check("…and outside it", outside(hebrewB), "bold");
  // Ctrl+Alt is AltGr on Windows, so CodeMirror refuses its position fallback
  // under it; the Hebrew letter the layout sends must be rewritten before the
  // keymap sees it, or every Mod-Alt shortcut is dead in the editor.
  const hebrewAltG = { ...mod, altKey: true, key: "ע", code: "KeyG", keyCode: 71 };
  check("the Hebrew letter is rewritten for the editor's keymap", fixAltLetter(hebrewAltG), "g");
  check("Ctrl+Alt+G on a Hebrew layout is the margin note in the editor", inEditor(hebrewAltG), "sidenote");
  check("…and outside it", outside(hebrewAltG), "sidenote");
  // AltGr's own symbol is a character someone is typing, not a chord name.
  const altGrEuro = { ...mod, altKey: true, key: "€", code: "KeyE", keyCode: 69 };
  check("an AltGr symbol is left alone", fixAltLetter(altGrEuro), null);
  check("…and its key is unchanged", altGrEuro.key, "€");

  // A shifted punctuation chord carries the character Shift produces as its
  // `key`. With Alt down CodeMirror does not fall back to the key position, so
  // the keymap needs a spelling for that character too.
  const altShiftBracket = { ctrlKey: !MAC, metaKey: MAC, altKey: true, shiftKey: true, key: "}", code: "BracketRight", keyCode: 221 };
  check("Ctrl+Alt+Shift+] runs its action in the editor", inEditor(altShiftBracket), "moveOutOfBracketToNextLine");
  check("…and outside it", outside(altShiftBracket), "moveOutOfBracketToNextLine");

  // What is not a letter or a digit is still named by where it is.
  check("a bracket position is the bracket", codeToKey("BracketLeft"), "[");
  check(
    "a shifted digit is the digit and Shift, not the symbol",
    eventToKey({ ...mod, shiftKey: true, key: "*", code: "Digit8" }),
    "Mod-Shift-8",
  );
  check("a modifier alone is not a chord", eventToKey({ ...mod, key: "Control", code: "ControlLeft" }), null);

  // The half of #164's split that is left by record is fenced here rather than
  // only written down: the two readers disagree exactly on a character key with
  // no Mod or Alt (a bare or Shift-only character, including shifted
  // punctuation). No shipped binding may be one — if a binding table entry ever
  // needs one outside the editor, the split needs a mechanism, not an entry.
  const shipped = [
    ...Object.entries(DEFAULT_KEYS),
    ...Object.entries(KEY_ALIASES).flatMap(([id, keys]) => keys.map((chord) => [`${id} (alias)`, chord])),
  ];
  const charKey = shipped.filter(([, chord]) => {
    const parts = chord.split(/-(?!$)/);
    const name = parts.pop();
    if (parts.includes("Mod") || parts.includes("Alt")) return false;
    return [...name].length === 1;
  });
  check(
    "no shipped binding is a bare or Shift-only character key (#164)",
    charKey.map(([id, chord]) => `${id}: ${chord}`),
    [],
  );
}


// Caps Lock with Shift sends a lowercase key with shiftKey set (#428). The
// editor must read the same chord the window resolver does.
{
  const ev = { key: "t", code: "KeyT", shiftKey: true, ctrlKey: true, altKey: true };
  check("Caps Lock + Shift normalises the letter", fixShiftLetter(ev), "T");
  check("and the event now carries the uppercase key", ev.key, "T");
  check("so the resolver names newDocTab", actionOnChord(DEFAULT_KEYS, eventToKey(ev)), "newDocTab");
}
