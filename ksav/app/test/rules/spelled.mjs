// Commands whose Hebrew and English spellings must come out alike.
//
// Used by `drawn.mjs` (the writer, TEST-STAGES 3 B) and `printspellings.mjs`
// (the PDF, TEST-STAGES 5 B).
//
// - Each entry writes one block in either spelling: `t(name)` is the command's
//   name in that spelling, `p(command, param)` a parameter's.
// - `spellingBlocks(COMMAND_EN, paramsOf)` writes each block both ways. The
//   caller bundles `src/engine.gen.ts` for the two tables.
// - A name with no English spelling is listed in `missing`; the English block
//   would quietly be the Hebrew one, so the pair must not be compared.

const inline = (n, tail) => [n, (t) => `לפני #${t(n)}${tail} אחרי`];
const list = (n) => [n, (t) => `#${t(n)}(\n  ${t("פריט")}[אחד],\n  ${t("פריט")}[שתיים]\n)`];

export const SPELLED = [
  ...["הדגשה", "נטוי", "קו_תחתון", "קו_חוצה", "קוד", "ציטוט", "מרכז", "סימון", "גדול", "קטן", "עילי", "תחתי", "שער"].map((n) => inline(n, "[מילה אחת]")),
  ...["הערה", "הערה_על_הערה", "מראה_מקום", "הערתסיום", "הערת_גיליון", "הערת_עורך"].map((n) => inline(n, "[גוף ההערה]")),
  ...["מעבר_שורה", "קו_מפריד"].map((n) => inline(n, "")),
  // A function: written with its parentheses (engine commands.rs:285-291).
  inline("חסר", "()"),
  ...[1, 2, 3, 4, 5, 6].map((k) => [`כותרת${k}`, (t) => `#${t(`כותרת${k}`)}[כותרת קצרה]`]),
  ["כותרת", (t, p) => `#${t("כותרת")}(${p("כותרת", "רמה")}: 2)[כותרת קצרה]`],
  list("רשימה"),
  list("ממוספרת"),
  ["טבלה", (t, p) => `#${t("טבלה")}(${p("טבלה", "עמודות")}: 2, ${t("כותרת_תא")}[א], ${t("כותרת_תא")}[ב], ${t("תא")}[ג], ${t("תא")}[ד])`],
];

/** Each SPELLED block written in Hebrew and in English. */
export function spellingBlocks(COMMAND_EN, paramsOf) {
  return SPELLED.map(([he, write]) => {
    const missing = [];
    const t = (n) => COMMAND_EN[n] ?? (missing.push(n), n);
    const p = (c, n) => paramsOf(c)[n] ?? (missing.push(`${c}(${n})`), n);
    return { he, en: COMMAND_EN[he] ?? he, heText: write((n) => n, (_, n) => n), enText: write(t, p), missing };
  });
}
