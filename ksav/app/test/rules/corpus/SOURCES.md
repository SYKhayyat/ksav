# The corpus — what each document is here for

Every rule check in `app/test/rules/` measures over these files. A document earns
a place here by the **shape** it carries, not by its size, because a shape is
what breaks something: one real perek carried a footnote cited inside another
footnote's definition, 93 continuation lines under 94 definitions and an RLM at
the start of every note, and it found five engine bugs that no hand-written
fixture had (#353, #355, #356, #357, #361).

The first eight rows are the owner's own files, unedited, and committing them was
his call (2026-12-13): they are his seforim and his drafts. The rows marked
*ours* were written here, for a shape the bale does not carry, and each says
which shape and which issue it reproduces.

Budget: the whole folder stays under 2 MB, asserted by
`app/test/rules/corpus.mjs`. With `KSAV_CORPUS_DIR` set, the same rules run over
every document in that directory instead — that is how the whole bale is used
without committing it.

| file | shape it carries | source |
|---|---|---|
| `siach-shai-shabbos-perek-1.org` | the original one: 95 notes on a perek, a footnote cited inside another (fn:35 → fn:36), every note beginning with U+200F | ours, since #358 |
| `chabura-aw.org` | the smallest real thing: 1 KB, 8 notes, two heading levels — where a small document breaks a rule a big one hides | Siach Shai, `c_chaburos/` |
| `avodah-zarah-mishnayos.org` | mishnayos density: 82 KB and 482 notes, one level of heading, almost no prose between notes | Siach Shai, `c_siach_shai_mishnayos/` |
| `gittin-perek-1.org` | 68 KB of iyun with 95 list items and 72 notes: lists and notes in the same stretch of text | Siach Shai, `a_siach_shai_shas/c_od/iyun/gittin/` |
| `sikkum-basar-chalav.org` | eight heading levels, 253 notes over 96 KB — the deepest tree in the bale | Siach Shai, `b_shiur/d_halacha/a_semicha/` |
| `biurim-tos.org` | sefer size: 587 KB and 716 notes with eight levels. The page-count and note-breaking rules (#356) are only meaningful at this size | Siach Shai, `a_siach_shai_shas/c_od/iyun/kesuvos/` |
| `shas-2-tables.org` | 40 tables in 5 KB, no notes: a document that is nearly all table | Siach Shai, `d_other/` |
| `photography2.org` | 276 KB, 286 tables and 815 list items at three heading levels, in English. The one large left-to-right table-and-list document | Thomas Taylor, `b_thomas_t_taylor/` |
| `UAT.org` | the owner's acceptance notes: English, left to right, prose only. It lives at the repository root, not in this folder | ours, since #358 |
| `synth-multiline-note.org` | a note with two paragraphs and a `+` list inside it — #364's minimal shape, and the one a real definition body has | ours |
| `synth-note-in-note.org` | `[fn:N]` cited inside another definition, and the same note cited twice — #353 | ours |
| `synth-nested-lists.org` | four levels of `+`, `-` and numbered lists, a list inside a note, and a note inside the fourth level | ours |
| `synth-deep-headings.org` | six heading levels with a note anchored **in** a heading, not in text — #343's shape — and one heading with bold and slanted words in it, which have to be the heading's size | ours |
| `synth-mixed-rtl-ltr.org` | Hebrew prose with embedded English, three kinds of parentheses, quotes, a phone number, a date and an address set with forced line breaks (`\\`) — the bidi and glyph cases | ours |
| `synth-tiny.org` | the smallest document that is one: a title and a line. Everything that divides by length has an answer here | ours |
| `synth-long-note.org` | two notes each longer than a page, so every engine must break a note across pages — the shape the break rule judges, which Typst never meets in a real document that it builds (biurim-tos does not, #378) | ours |

## Adding a document

Add the file, add its row here saying which shape it carries, and add it to
`CORPUS` in `engines.mjs` and to the tables the other rule checks read. If the
document is not the owner's, say whose it is and where it came from.

A hand-made fixture is allowed only where no real document carries the shape, and
the row says so — that is the difference between this folder and the fixtures
these checks replaced.
