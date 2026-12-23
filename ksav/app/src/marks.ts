// The mark register, from the editor's side.
//
// A semantic mark is a command that says what a piece of text *is* rather than
// only how it looks: `#ציון` is a reference, `#דיבור_המתחיל` a lemma, `#גמרא` a
// place in Shas. The complaint that produced the whole mechanism was made about
// the second of those: *"these should be able to be collected. If not, it is just
// bold. You should be able to apply styles to the collection (and maybe exempt
// some), as well as see just these in some list somewhere."*
//
// `engine/typst/ksav.typ` answers the first two — `#רשימת_סימונים` prints a class
// with its page numbers, `#הגדרות_סימונים` styles one. Which marks a document
// has is the engine's `marks` service (#442): the view asked its own scan for
// them until that walk was deleted, and `rowlists.ts` asks the engine now. What
// is left here is the register — the classes, their parts, their knobs — which
// `test/enginefacts.test.mjs` holds to the prelude.

import { bothSpellings } from "./engine.gen";

/**
 * The classes whose look a control may set.
 *
 * These are the class names the document itself uses — a class is named by its
 * own command — which is why they are Hebrew here and translated only for
 * display. The prelude's `_mk_defaults` is the authority and
 * `test/enginefacts.test.mjs` reads it.
 *
 * `#סימן` and `#מראה_מקום` used not to be among them, on the grounds that both
 * take their look from what they already are — a heading and a footnote — so a
 * second styling channel over the same text would be two authorities for one
 * fact. That is right about the *rule* and was the wrong conclusion, twice: the
 * complaints it dismissed were *a source note looks exactly like a footnote* and
 * a siman that cannot be set apart from the other headings in its own sefer, and
 * *style all your footnotes* is not an answer to either.
 *
 * The rule the product holds now is the general one: **anything that is a
 * separate command has a look of its own, and the writer can set it.** There is
 * still exactly one authority per class — this register, with a per-instance
 * override and `כפה` over the top — and a command that draws something belongs
 * *in* it rather than beside it. `_mk_defaults` in the prelude is that
 * authority; `test/enginefacts.test.mjs` holds this list to it.
 *
 * Styled and *collected* are two different registers now. A `#סעיף` has a look
 * and is in no index; a `#סימן` has both. See `MARK_CLASSES`.
 */
export const STYLED_CLASSES = [
  "ציון",
  "גמרא",
  "דיבור_המתחיל",
  "פסוק",
  "ציון_מקור",
  "ערך",
  "מראה_מקום",
  "סימן",
  "סעיף",
  "אות",
  "ציטוט",
  "הערת_צד",
  "אזהרה",
  "הצלחה",
  "תיבה",
  "מקור",
  "שער",
  "תת_שער",
  "הוספה",
  "מחיקה",
  "הערת_עורך",
  "כותרת_בהערה",
  "הערתסיום",
  "נוסחה",
  "נוסחה_בשורה",
  "קו_מפריד",
  "תמונה",
] as const;

/**
 * The pieces a command draws separately, each with a look of its own.
 *
 * *As granular as it goes.* A command's own look covers everything it prints,
 * and several of them print more than one thing: a siman prints the word, the
 * number, the separator and the title; a pasuk prints the quotation and then
 * its reference in parentheses; a gemara reference prints a masechta and a daf.
 * Making the siman larger should make all of it larger and bolding *the number*
 * should bold the number — two settings, where there was one.
 *
 * Two of these were looks with no way to reach them at all: a pasuk's reference
 * has always been `text(size: 0.82em, fill: luma(95))` written inline in the
 * prelude, and the place after a cited sefer was part of one string.
 *
 * `_mk_part_defaults` in the prelude is the authority and
 * `test/enginefacts.test.mjs` holds this to it. A part is set inside its
 * command's own door — `#הגדרות_פסוק(מקור: (גודל: 1.2em))` — and a part name
 * nothing declares stops the compile naming the ones that exist.
 */
export const CLASS_PARTS: Readonly<Record<string, readonly string[]>> = {
  סימן: ["קידומת", "מספר", "מפריד", "כותרת"],
  פסוק: ["מקור"],
  גמרא: ["מסכת", "דף"],
  ציון_מקור: ["מקום"],
  // The pencil an editorial comment leaves in the line. A comment rides the
  // side column, so the class's own look belongs to the body in the margin;
  // the marker stands in the middle of a sentence and is its own decision.
  הערת_עורך: ["סימן"],
};

/**
 * The knobs a mark class answers to, split the way the prelude splits them.
 *
 * Not decoration: `_mk_set` **stops the compile** on a knob its class has no
 * answer for, so a panel that offers a fill on a gemara reference writes a
 * document that does not compile. It used to write it into `#הגדרות_סימונים`,
 * which stored it and never read it — a control that reads back what was typed
 * and changes nothing, which is the same failure one layer quieter.
 *
 * `test/enginefacts.test.mjs` holds all three of these against `_mk_knobs`,
 * `_mk_block_knobs` and `_mk_block_classes` in the prelude.
 */
export const TEXT_KNOBS: readonly string[] = [
  "גודל",
  "סגנון",
  "משקל",
  "צבע",
  "קו_תחתון",
  "קו_חוצה",
  "סוגריים",
];

/** …and the ones only a command that draws a block can answer. */
export const BLOCK_KNOBS: readonly string[] = [
  "גוון",
  "קו",
  "מסגרת",
  "מרווח",
  "רדיוס",
  "רוחב",
  "יישור",
];

/** Which classes draw a block. */
export const BLOCK_CLASSES: readonly string[] = [
  "ציטוט",
  "הערת_צד",
  "אזהרה",
  "הצלחה",
  "תיבה",
  "שער",
  "תת_שער",
  // A figure is a block: how wide the picture is, where it sits, whether it
  // is framed. Its text knobs reach the caption, which is the only text a
  // figure prints — so there is no second name for a caption's size.
  "תמונה",
];

/**
 * …and the knobs a *line* has, which are none of the above.
 *
 * A rule prints no glyphs, so a weight or a slant on it is a control with
 * nothing behind it. Its width is how far the line runs rather than how wide
 * a block is, which is why this is its own list and not a subset.
 */
const RULE_KNOBS: readonly string[] = ["עובי", "צבע", "רוחב", "יישור"];

/** Which classes draw a line. */
export const RULE_CLASSES: readonly string[] = ["קו_מפריד"];

/**
 * Classes whose command takes no arguments, and so have no per-instance layer.
 *
 * Every other styled command can be overruled where it stands —
 * `#מחיקה(צבע: …)` — and `#קו_מפריד` cannot, because it takes no argument
 * list at all. It cannot be given one either: Typst prints a bare function
 * name as text, and the documents, the templates and both importers all write
 * the bare form, so making it a function would print the word across the page
 * in every one of them.
 *
 * A property of the command, not of the register. `test/enginefacts.test.mjs`
 * checks both halves against the prelude — that these take no named arguments
 * and that every other styled class does.
 */
export const NO_INSTANCE: readonly string[] = ["קו_מפריד"];

/** What this class answers to. */
export function knobsOf(cls: string): readonly string[] {
  if (RULE_CLASSES.includes(cls)) return RULE_KNOBS;
  return BLOCK_CLASSES.includes(cls) ? [...TEXT_KNOBS, ...BLOCK_KNOBS] : TEXT_KNOBS;
}

/**
 * The parts that print words the *command* invents rather than words the writer
 * typed, and may therefore be given different ones.
 *
 * A siman prints `סימן` and an em dash around what was typed; a sefer that opens
 * its simanim `סי׳ א׳` says so here, and `טקסט: ""` drops the word. Offering the
 * same key on the number or the title would be a control that changes nothing,
 * and the prelude refuses it by name.
 */
export const PART_TEXT: Readonly<Record<string, readonly string[]>> = {
  סימן: ["קידומת", "מפריד"],
  // The glyph itself, so a reviewer who wants a different mark — or none —
  // can say so instead of living with a pencil.
  הערת_עורך: ["סימן"],
};

/** Every class the register **collects**, in the order the marks list offers them.
 *
 * Not the same list as the styled one, and no longer a superset of it. They were
 * one list with two extras on the end for as long as *having a look* and *being
 * in an index* happened to coincide; they are two questions, and since the rule
 * that every separate command has its own look they visibly diverge:
 *
 *   - `#סעיף` and `#אות` have a look and are in no index — a sefer does not want
 *     a list of its own seifim, it wants them set the way it sets them.
 *   - every other styled class is also collected, and `#סימן` is the one that
 *     was collected first and styled later.
 *
 * The prelude's `_mk_titles` is the authority for this half, exactly as
 * `_mk_defaults` is for the other, and `test/enginefacts.test.mjs` reads both.
 */
export const MARK_CLASSES: readonly string[] = [
  "ציון",
  "גמרא",
  "דיבור_המתחיל",
  "פסוק",
  "ציון_מקור",
  "ערך",
  "סימן",
  "מראה_מקום",
];

/**
 * One mark in the document, as the engine's `marks` service answers it (#442).
 *
 * `marks.ts` used to walk the scan for these itself. That walk is deleted; the
 * marks pane asks the engine (`rowlists.ts`), and the type here is the wire's.
 */
export type { MarkSpan } from "./api";
