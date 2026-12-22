# The backends spike: both engines carry the apparatus, and both drop a note inside a note

`BACKENDS.md` §9 step 0. #184's five tests were written by hand in LuaLaTeX +
reledmac/reledpar and in ConTeXt LMTX, from the same vocalised Hebrew text and
the bundled Frank Ruhl Hofshi. The documents come from one generator,
`spike/backends/gen.py` (`gen.py latex|context N` prints N simanim), in the
TeX Live 2025 that nixpkgs ships (`spike/backends/shell.nix`: `texliveFull`,
reledmac v2.44.3, ConTeXt LMTX). Nothing here is Ksav code.

## Decided

- **Q4: ConTeXt goes ahead, after LaTeX (step 8 stays).** It passed every test
  LaTeX passed. Its note classes are independent with no patching, it has Hebrew
  numerals built in (`numberconversion=hebrewnumerals`) and bidi built in, and
  its column sets and page columns lay Hebrew out on a grid. Column sets are the
  second candidate for #43 and the gemara page (#65) that the plan hoped for. It
  is slower: about 1.5× LaTeX per pass at 500 pages, plus its own reruns. That
  is a preview cost, which Q6 already answers with the Typst draft.

- **A note inside a note is hoisted by the emitter, in both engines.** This is
  the finding the plan did not foresee. In TeX, an `\insert` made while a note's
  text is being set never reaches the page. reledmac's familiar notes go
  further and fail to compile (`\content already defined`, from the
  `\newcommand{\content}` inside `\footnote#1`). Patching that to `\def` makes
  the document compile, and then the inner note's text is silently missing:
  0 of 18 sub-notes were printed. ConTeXt prints the inner mark and loses the
  text the same way. Both engines split a note into mark and text, and that is
  the fix:

  | | mark, where it was written | text, after the outer note |
  |---|---|---|
  | LaTeX | `\footnoteBmark` | `\footnoteBtext{…}` |
  | ConTeXt | `\note[b1]` | `\setnotetext[B][b1]{…}` |

  The emitter writes a nested `Note` this way, recursively (a C inside a B
  inside an A goes three deep). The patch is **not** carried into `ksav.sty`:
  a hand-written nested note in a `Foreign` block should fail loudly, not
  print a page with a missing note.

- **reledmac, not bigfoot.** bigfoot nests notes natively (20 of 20 printed).
  In RTL, though:
  - `\DeclareNewFootnote` collides with polyglossia (`\Footnote already defined`);
  - its foot notes come out narrower than the text block, misaligned;
  - `fnsymbol` overflows past 9, as it does in reledmac;
  - it has no line numbers, lemmata or reledpar.

  With hoisting in the emitter, bigfoot's one advantage is gone.

- **Preview of a TeX engine renders only the visible pages, with mutool.** On
  page 300 of a 581-page PDF, `mutool draw` takes 44 ms for a PNG,
  `pdftocairo -png` 130 ms and `pdftocairo -svg` 33 ms. All 581 pages take
  8.4 s, so a whole-document render is never on the preview path. The pane asks
  for the pages it shows; SVG is the option for crisp zoom.

## Measured

Each line is one warm pass, timed with `hyperfine`. LaTeX needs 2 passes in
`latexmk` with reledmac (its `.1`/`.1R` line files). ConTeXt does its own
reruns inside `context`, and its total is given in brackets.

| pages (LaTeX / ConTeXt) | LuaLaTeX pass | ConTeXt pass (whole run) |
|---|---|---|
| 11 / 10 | 1.9 s | 1.3 s (2.5 s) |
| 107 / 100 | 5.7 s | 7.5 s (14.5 s) |
| 581 / 509 | 22.0 s | 33.8 s (67.9 s) |

Neither is a preview engine; Typst takes 20–90 ms. The `BACKENDS.md` §3 cost
table's "seconds, several passes" is confirmed for both. A 500-page book is a
job with a progress bar (§7), not a keystroke.

The LaTeX document loads 16 package directories (from `-recorder`):
etoolbox, fontspec, geometry, polyglossia (hebrewcal, luabidi), reledmac,
reledpar, ragged2e, xargs, xkeyval, xstring, suffix, xspace, iftex and the
expl3 core. A minimal TeX install for the Ksav button (§8) is
`luaotfload` + that list, not a scheme.

## The five tests

1. **Several series, balanced across a page break.** Three series:
   - A is commentary, numbered in Hebrew letters;
   - B is sub-notes, symbols, set as one paragraph;
   - C is sources, digits.

   They are independent counters and independent areas, stacked at the foot
   and carried across pages. Both engines pass.
   - ConTeXt: `\definenote[A][footnote]` *inherits footnote's counter and
     area*, and the three series came out interleaved as one. `\definenote[A]`,
     with no parent, is the form to use.
   - LaTeX: the arrangement command is `\arrangementX[B]{paragraph}`;
     `\footparagraph` does not exist.
2. **Hebrew numbering past 22.**
   - ConTeXt: native.
   - LaTeX: polyglossia's `\hebrewnumeral` (כד, כה…), with no geresh, which
     `ksav.sty` adds.
3. **A long note runs on.** Both engines pass: the note breaks at the foot and
   continues at the top of the next page's notes.
4. **Notes inside notes.** Both engines fail as written and pass hoisted
   (above).
5. **Original ‖ translation.**
   - reledpar: `\begin{pairs}` + `\Columns` *after* `\end{pairs}` (`pages` is
     for `\Pages`). Under a Hebrew main language the Hebrew side lands on the
     right with no wrapper.
   - ConTeXt: `\defineparagraphs[pair][n=2]` with `\startpair … \pair …
     \stoppair`.

## The §3 verify items

- **`\parshape` wrap (cutwin):** `\opencutcenter` cuts a window into a Hebrew
  paragraph and the lines flow around it. The window's own text needs tuning;
  the primitive works. It is the route to #65.
- **ConTeXt grid and column sets:** `\setuplayout[grid=yes]` with a
  three-column `\definecolumnset` and a span in the middle column puts
  commentary around a central block on the grid. The columns are numbered left
  to right even under `r2l`, so an RTL column set sets
  `direction=reverse` on the definition (`\definecolumnset[daf][n=3,direction=reverse]`,
  verified in `spike/backends/verify/grid.tex`); the columns then run right to
  left, span and all (#264). `\definepagecolumns` with notes works.
- **flowfram, microtype, Lua justification:** not tried; they matter to steps
  later than 3.

## What it costs

- Cosmetic: the note number sits flush against the note text in reledmac's
  familiar notes (`\footfootmarkX` needs a space), and ConTeXt's C notes need
  `r2l` alignment in the note area. Both belong to `ksav.sty` and the ConTeXt
  environment file, step 5.
- ConTeXt finds the bundled fonts only with `OSFONTDIR` set and a writable
  `TEXMFCACHE`. The job runner (§7) sets both.
