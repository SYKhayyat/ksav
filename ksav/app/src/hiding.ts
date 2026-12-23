// The three constructs that mark off a span of source, and the one question a
// writer has to be able to answer about each of them: **does this reach the
// page?**
//
//   - `// …`        — a line the page never sees.
//   - `/* … */`     — a passage the page never sees.
//   - `//{ … //}`   — a *fold*: the page sees all of it, and never sees the
//                     marks. It exists so a 300-page sefer can be navigated.
//
// # What is left here
//
// The marks, and nothing else. What hiding a block, hiding lines, folding a
// passage or completing a `//{` opener *does* to a document is the engine's
// `commandedit` service now (#444) — `hide-lines`, `hide-block`, `fold` and
// `fold-closer` — and the commands that run them are `editoracts.ts`. The view
// keeps the three spellings because it has to draw and fold by them: the fold
// service keys on a line starting with `//{`, and the writer reads these words
// in the menus.
//
// # Why the fold's marks are three characters and not one
//
// The ask was for something brace-like and short enough to type all day, and
// `//{` was named as not that. It is nevertheless the floor. A fold's marks must
// be invisible to the compiler, Typst's only invisibilities are `//` and
// `/* */`, and the shortest brace-like thing that can follow a two-character
// comment opener is one brace. There is no two-character form, and a bare `{`
// is a Typst code block — it would print, or fail to.

/** Typst's line comment. Everything after it on the line is not the document. */
export const LINE = "//";
/** Typst's block comment, which may span lines. */
export const BLOCK_OPEN = "/*";
export const BLOCK_CLOSE = "*/";
/**
 * The fold's marks — line comments, so they are invisible to the compiler, and
 * braces, so they are legible to a person.
 */
export const FOLD_OPEN = "//{";
export const FOLD_CLOSE = "//}";
