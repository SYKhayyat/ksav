# כְּתָב · Ksav

A Hebrew-first writing system built on **real Typst compilation**. The goal:
there should be no reason for a bochur — or any Hebrew writer — not to use this.
It should be the standard for Hebrew writing.

This is a ground-up rewrite. Two earlier prototypes (a React web app and a
Flutter + Rust app) both *mocked* the renderer — neither ever invoked Typst.
This engine runs the genuine Typst compiler.

This page is long because it is the reference. You do not read it front to back.

| | |
|---|---|
| **Writing in it** | [Using Ksav](#using-ksav) — the first five minutes, the menus, notes, styles, the keyboard |
| **Why it is built like this** | [Core idea](#core-idea), [Features](#features-engine), [The editor](#the-editor-spa) |
| **Building it** | [Develop](#develop), [The shared crates](#the-shared-crates), [Test](#test), [Use it](#use-it) |
| **Shipping it** | [a single binary](#ship-a-single-self-contained-binary-server--desktop), [the browser build](#ship-an-offline-no-server-web-build-wasm), [the desktop app](#desktop-app-tauri) |
| **Talking to the engine** | [The engine's services](#the-engines-services), [Library API](#library-api), [Storage](#storage) |
| **Making a change** | [`../CONTRIBUTING.md`](../CONTRIBUTING.md) |
| **The other half of the product** | [`../docs/girsa.md`](../docs/girsa.md) |

## Using Ksav

**Press `F1`.** The help panel is *generated* from the application — every
shortcut, every operation, every command, in whichever language the interface is
set to, and showing your own key bindings rather than the shipped ones. This
section is the orientation; `F1` is the reference, and it is the one that cannot
go out of date.

### The first five minutes

Open it and type. Each box says on its mode line what it shows and how: a
**writer** box shows the document rather than the markup, with the commands'
scaffolding atomic, so the caret steps over it as a word processor's would; a
**source** box is the raw source. Pick either from the mode line. The page on the left is real Typst
output, recompiled as you type.

Everything structural works the way a word processor works:

| You want to | Do this |
|---|---|
| a bullet list | the `•` button, then **Enter** for the next bullet |
| a list out of paragraphs you already typed | select them and press `•` — or **Format ▸ Make this a real list**, which reads the `1.` or `א.` you typed and takes it off |
| a line *inside* a bullet | **Shift+Enter** |
| a second *paragraph* under one number | **Ctrl+Enter** |
| a sub-bullet | **Tab** (and **Shift+Tab** to come back out) |
| a heading | the paragraph-style dropdown in the toolbar — nine<!--=headingLevels--> levels, or type the number in the box beside it |
| a style of your own | the same dropdown ▸ **New style…** |
| a highlight in a particular colour | the swatch beside the 🖍 button |
| a paragraph break with no blank line | **Ctrl+Alt+Enter** |
| to move a whole section | **Alt+Shift+↑/↓**, subsections and all |
| a table | the Table menu, then the ribbon that appears |
| a footnote | the Notes button, or `Ctrl+Shift+F` |
| a table of contents | **Insert ▸ Table of contents**, or `Ctrl+Shift+O` — it goes at the top, once |
| to find out what else there is | the `#` chip, or `Ctrl+Shift+K`: every command there is, grouped and searchable |

### The context ribbon

Put the caret inside a list, a table or a section and a strip appears **under the
toolbar** with everything you can do to it — add a row, merge cells, widen a
column, promote a heading, move an item. Controls that cannot act here are
greyed rather than hidden, so the strip is the same shape every time.

In plain prose there is no structure to act on, so the strip stays away. It can
say so instead — *"Prose — no structure here to act on"*, with the one thing you
can do from there, which is turn what you have written into a real list — and
that is a setting, off by default: **Settings ▸ Show the context strip in plain
prose too**. It is off because a strip that appears while you are typing a
paragraph, to tell you that nothing is available, is a notification about the
absence of a feature. Make-a-list is in the Insert menu and on `Ctrl+Shift+9`
either way.

The same operations are in the **Format** and **Table** menus, each showing its
keyboard shortcut, for when you are looking for a feature rather than already
standing in one.

### Which menu holds what

One rule, and everything follows from it: **Insert puts something new on the
page, Format changes text that is already there.** So notes, images, formulas,
breaks, lists and the table of contents are under Insert; bold, colour,
alignment and the rest of the ways to dress existing text are under Format,
alongside the heading and list operations; and a table has its own menu because
it brings twenty operations with it. Every row that has a keyboard shortcut
prints it, as you have it bound — not as it shipped, and not as a chord a
keyboard mode has taken.

**Sources** is the fourth, and it follows from the same rule by not fitting
either half of it: looking a phrase up in the library, making the citations in
a selection live, and asking the library for every citation in the document
again are all questions *about* words already written. None of them puts
something on the page and none of them changes how text looks.

If you would rather not think about which menu, press `Ctrl+Shift+K` or the `#`
chip: that drawer holds every command the registry offers, grouped, searchable,
with nothing cut off at the bottom. (The two commands that have been superseded
are the exception — they still compile, so nobody's sefer breaks, and they are
no longer pointed at.)

### Notes

`Ctrl+Shift+F` — or `Ctrl+Alt+F`, which is Word's — opens the footnote dialog,
where you type the note's prose and add it; the marker lands where the caret
was. An endnote is `Ctrl+Alt+D`, Word's again, and flows the same way. Both are
on the toolbar (`†`, `⁋`) and in **Insert**, where a Word user looks first.

A note *on* a note is `Ctrl+Shift+N`, and it reads the caret: in prose it makes
an ordinary note, inside a note a second-tier one, inside two a third. **You
never convert the note you already wrote** — `#הערה` *is* the first tier, one
function in the prelude, so a sub-note simply hangs off it. (The band layouts,
`#מדור_` and `#מדף_`, are the exception: those are a different apparatus, not
footnotes, and the outer note has to be one of them. Right-click converts.) It
lives in **Insert** and the Notes chooser rather than on the toolbar — it is a
real sefer apparatus and a rare one, and the toolbar is expensive.

The `†☰` chip opens a **notes pane**
listing every note in the document — click one to jump to it, right-click it (in
the pane or in the text) to convert it, delete it with its marker, or hang
another note off it.

Underneath, writing a note is **one pick: where should it print.** The **Notes**
button asks that and nothing else, and it offers all six<!--=noteDestinations--> destinations — the foot
of the page, the back of the sefer, the end of the section, the side column, a
companion volume, and a named region you made in the page layout. The
destination *is* the stream, so its numbering, its size and the rest belong to it
and can be changed afterwards without touching a single note; two
separately-numbered apparatuses in one place are two named regions. Ready-made
arrangements — a footnote, an endnote, the Mishna Berura page — are picks like
any other, so you can press one and then take it apart. A pick that costs
something says so in a sentence rather than greying itself out, and the one you
land on renders a real page, set from your own text, instead of a diagram.

**Side notes** take three settings worth knowing. Their width is
`#הגדרות_הערות_צד(יחס: …)`. Their marker follows the document: a Hebrew sefer
numbers them א, ב, ג and an English one 1, 2, 3, read off the document's own
language rather than set a second time. And `#עם_הערות_דו_צד(צדדים: "ימין")`
reserves **one** margin instead of two, so the text can sit beside a peirush
rather than only between a pair of them.

The chooser also writes each layout's *scaffolding*: the dump call that prints
collected notes, the wrapper the margin layouts need, the configuration line that
has to sit at the top of the file. Forgetting it is the commonest way one of
these looks broken — the notes are collected and then never printed.

You can mix them freely: footnotes at the foot of the page and endnotes at the
back, in the same document, exactly as in Word. The back matter takes a
numbering of its own, so the two series do not both print `¹`.

### Channels

Those fourteen layouts are a cross product of three arrangements by three tiers.
Eighteen commands spell out its cells — `#מדף_ב` is *tier two, printed at the
foot of the page*, which is two settings wearing a command's clothes — and one
concept sits underneath them all.

A **channel** is a note stream: it owns
its numbering, and **only notes in the same channel number together** — that is
what makes it a channel rather than a style. Two things describe one:

- a **source** — the body text, or *another channel*, which is what makes it a
  note on a note;
- a **placement** — the foot of the page, the end of the section or the end of
  the document, optionally into a named **region**: a fixed area with a size of
  its own that any number of channels can be pointed into.

```typst
#ערוץ("ביאור", מיקום: "רגל", גובה: 3cm)   // a peirush in a fixed band
#ערוץ("שער", מקור: "ביאור", מיקום: "סוף")  // notes on it, collected at the back

בראשית ברא#הערה(ערוץ: "ביאור")[עיין רש״י#הערה(ערוץ: "שער")[ובמה שכתב הרמב״ן]].

#הצג_אזור("שער")
```

The whole point is the line you do not have to touch. Move that peirush from the
foot of the page to the back of the sefer and one word changes — `מיקום: "סוף"` —
and not one of three hundred notes is retyped. That is what separating the
arrangement from the command buys, and it is why *where a note prints* can be
changed after the notes exist.

**Styles ▸ Note channels** is that model as controls: pick a channel, see what it
hangs off and where it prints, change either. The eighteen commands still work
and still mean what they meant — a document that has them keeps compiling — and
`#הערה_א` and `#הערה_על_הערה`, which were second names for `#הערה` and
`#הערה_ב`, are no longer offered anywhere.

There is a second, independent choice in the Notes panel: whether a note's
**text** lives inline or at the end of the file (the org-mode arrangement). The
page comes out identical either way; only the source changes — and every way of
inserting a note honours it, because the toolbar, the menu, the keyboard and the
panel all go through one producer. It is changeable **after** the notes exist,
in both directions: send every note's prose to the end, bring every one back,
and sort the list at the foot of the file into the order of the text.

The rest of the editor cannot tell the difference either: the notes pane lists a
deferred note under the marker where it
prints and jumps to its prose at the end of the file, `⁑` inside a deferred body
writes the next tier down, right-click converts it by rewriting where it prints
and deletes both halves at once, and the "collected and never rendered" warning
sees a deferred `#הערות_בסוף` note as readily as an inline one. In an English
document the pair is written `#note_named` / `#note_body`, because a generated
command follows the document's language rather than the interface's.

**Styles ▸ Notes** exposes what the apparatus can actually do: per-tier size,
slant, colour, indent and numbering scheme. It writes the same `#הגדרות_הערות`
line you would type by hand, which is what keeps the panel and the markup from
drifting apart.

**Styles ▸ Fixed regions** does the same for the band heights, and that one moves
the page rather than the ink: the engine reserves exactly the declared total at
the foot of every page, so the text area shortens to match and the page number
stays where a document with no apparatus puts it. Add and remove as many regions
as you like — there is no limit — and give each one a height in centimetres or as
a **percentage of the page**, which is the one that survives the sefer moving
from A4 to A5.

**Styles ▸ Parallel streams** is the same panel for the other page-foot
apparatus. A stream is an independent apparatus with its own numbering — a
peirush, a mareh mekomos, a nuschaos band — and any number of them can sit at the
foot of one page, stacked or side by side, each pinned to a region of its own
height. They reserve that page foot exactly as the bands do, and a document that
carries both pays for both.

Writing note bodies at the end of the file keeps them **in the order of the
text** — a new note is filed where its marker belongs, not appended — and
*Sort the bodies into the order of the text* repairs a document written before
that was true, renumbering as it goes and leaving any name you chose yourself
alone.

The tiers are numbered א,ב,ג over 1,2,3 — the שער־הציון arrangement, the
commentary lettered and the he'aros on it numbered.

### Lists

A list numbers itself, so the numbering is a setting rather than something you
type. **Styles ▸ Lists** sets it **per level** — digits for the simanim, letters
for the se'ifim under them, roman numerals under those — which is how Typst reads
a nested list's pattern. The same section says which number a list starts at, for
the people who want 0.

Paragraphs you have already typed become a list by selecting them and pressing
the bullet or number button. **Format ▸ Make this a real list** is the one that
reads what is there: `1.` makes a numbered list, `א.` a Hebrew-lettered one, `-`
bullets — and whichever it picks, the numbering you typed by hand comes off,
because that is the job the list is taking over.

### Styles of your own

The paragraph-style dropdown lists body text, nine<!--=headingLevels--> heading levels, and — once
you have made any — **your own styles**. **New style…** asks for a name and what
it looks like, makes it, and puts it on the paragraph in one act. The pencil
beside the dropdown opens whatever is applied here for editing: for a heading
that is the Headings section at *this* level, for one of your own it is that
style's own knobs, and a change there shows everywhere the style is used.

A style is kept **in the document**, as one line:

```typst
#let שאלה(תוכן) = עיצוב(תוכן, גודל: 1.15em, משקל: "bold")
```

so it travels with the sefer, it is visible in the source, and somebody you send
the file to gets your styles rather than their own. `#עיצוב` takes the same
knobs a heading has — size, weight, colour, slant, tracking, underline, small
caps, alignment, the space before and after — which is why the editor can read
the line back and rewrite it. A `#let` of any other shape is your own code: it
is never offered as a style and never rewritten.

### Comments, hidden text and folds

Three ways to mark off a span of source, and the only thing worth remembering
about them is what reaches the page:

| | Keys | In the file | On the page |
|---|---|---|---|
| **Hide line** | `Ctrl+Shift+H` | `// …` | nothing |
| **Hide passage** | `Ctrl+Shift+/` | `/* … */` | nothing |
| **Fold** | `Ctrl+Shift+G` | `//{ … //}` | **all of it** |

The first two are a toggle — press the same key on the same lines and the text
comes back — and nothing inside them runs, so a footnote hidden this way does
not quietly take a number. The third is the opposite: a **fold** marks a span so
it can be collapsed while writing, and every word of it prints. Name it on the
opening line and the name is what the collapsed line shows. Type `//{` and the
editor writes the closing mark, so it costs three keystrokes once; the marks are
comments, which is why they can never reach the paper.

Folding is not only by hand: a heading folds its section from the gutter,
`Ctrl+Alt+[` and `Ctrl+Alt+]` take everything down and put it back, and
**Format ▸ Fold by heading level** — `Ctrl+Alt+1`, `Ctrl+Alt+2`, `Ctrl+Alt+3` —
collapses the sefer to chapters, or to chapters and simanim.

### Going faster

- **`Ctrl+Alt+K`** — a *hydra*: a panel listing every operation available where
  the caret is, one letter each, staying open so five rows is `r r r r r`.
  `Esc` or `q` to leave. While it is open it owns the keyboard, including in Vim
  and Emacs modes — modified keys still pass through, so `Ctrl+S` saves from
  inside it.
- **`F3` / `F4`** — record a macro and replay it. Macros record *actions*, not
  keystrokes and not cursor positions, so they replay correctly from anywhere.
  Save one and it becomes bindable to a key like anything else.
- **`Ctrl+K`** — the command palette, for everything by name, when you know what
  you are after.
- **`Ctrl+Shift+K`** — every command there is, grouped by what it is for, when
  you do not. It stays open while you use it, and each row shows the shortcut it
  answers to.
- **`F1`** — help, and every line of it is a button: the entry that tells you
  `Ctrl+Shift+F` opens the footnote dialog makes one.
- **`Ctrl+=` / `Ctrl+-` / `Ctrl+0`** — bigger, smaller, back to 100%. They resize
  whichever of the two you are standing in: the text when the caret is in it, the
  page otherwise. Both sizes are also rows in Settings, named for what they zoom.
- **Ctrl+Alt+Shift+←/→/↑/↓** — swap the pane you are in with the one on that
  side of it, the way a tiling window manager moves a window. The direction is
  the one on screen, so `←` takes the pane visibly to the left and pressing it
  again puts things back. The mouse does both halves of that: drag a pane by the
  strip at its top and drop it **in the middle** of another pane to trade places,
  or **on one of its edges** to move the pane there, which changes the shape
  rather than exchanging two panes. The strip also carries the pane's number, a
  split across, a split down, a `⋯` menu — swap with pane *N*, move to an edge,
  move to another tab, save this arrangement — and an `×` that closes it.
- **`Ctrl+Alt+S`** — keep this version. Automatic snapshots are on by default and
  switchable off in Settings, which is the point of a key for the manual one: a
  history of *the points you chose* is only useful if you can choose them.

Every key above is rebindable in Settings, and Settings lists every operation in
the product because that list is generated too.

### Version control

The `⑂` chip opens a drawer over **the git you already have**. Ksav does not
bring its own: it drives the `git` on your machine, so the history in this
drawer and the history in a terminal are the same history, your credentials are
the ones you already set up, and nothing about a sefer under version control
stops working outside Ksav.

Everything is there — what has changed, a commit with a message, the history of
this sefer with compare, restore and revert, branches with switch and merge,
remotes with fetch, pull and push. A merge that stops on conflicts is reported
as what it is, with the choice to take one side or walk away, because the
markers are in your document at that point and being told nothing happened
would be worse than useless.

Three things it will tell you rather than sit there greyed:

- **the document has not been saved to a file yet** — there is no folder for a
  repository to be in, so save it and the drawer works;
- **you are in a browser** — a tab is handed a file *handle* and never a path,
  and git needs a path. The installed application has one;
- **git is not installed** — which is the one case Ksav genuinely cannot do
  anything about, and says so instead of doing nothing quietly.

Comparing with an old version marks the change gutter, exactly as comparing with
a snapshot does. That is deliberate: one set of marks in the margin, one thing
to read, whether the version you are comparing against came from `Ctrl+Alt+S` or
from a commit last Tuesday.

The snapshots are not going anywhere and are not the same feature. A snapshot is
*this point, kept, automatically*; a commit is *this much is finished, and here
is what changed and why.* Most writing wants the first and never the second.

### Where your settings live

Two different things, deliberately kept apart:

- **The document** — font, paper, margins, direction, headers, two-sided setup.
  These travel with the file, so a sefer opens the same way on someone else's
  machine.
- **You** — theme, layout, spell-check, shortcuts, macros, editing mode. These
  stay on this machine and follow you between documents.

The Settings drawer says which is which, at the line where they divide.

Two of those switches are worth knowing about before they surprise you.
**Brackets close themselves** as you type and quotes do not — separately
switchable, and quotes ship off because in Hebrew `"` is the gershayim of רש״י
and `'` the geresh of ר', both standing *inside* words several times a line.
And **spell-check skips comments and folds**, on the rule that it never
underlines what does not print; turn it on if you park paragraphs in a comment
while you rework them. Markup inside a comment stays unchecked either way.
There is a third: **menus reopen at the top** rather than wherever you left
them, which is what you want unless you are working through one long stretch of
Insert — in which case turn it off.

**Vim and Emacs are real**, and while one is on it takes the *whole* keyboard:
Ksav's own shortcuts are not installed at all, so there is no contest to lose —
two keymaps at equal precedence resolve by a tie-break that differs between the
dev server and a production build, which is not a thing to leave to chance.

A full takeover is only affordable because nothing is lost with it: **every
command is a `:` command in Vim and an `M-x` command in Emacs**, generated from
the same registry the palette and the menus read, so a command added to the
registry is reachable from both modes without anyone wiring it up. `M-x` opens
Ksav's own command palette rather than a second minibuffer — it is a prompt over
that same list, with fuzzy matching and a description beside each row. `:w` and
`C-x C-s` save.

And **every surface that shows a key shows that instead**, while a mode is on:
the key list, the menus, the toolbar tooltips, the help page, the command
palette's rows. A key that now does something else is worse than no key at all,
so `bindings.keyHint` is the only way to spell a key anywhere in `app/src`, and
`prohibitions.test.mjs` holds that.

## Core idea

Every Ksav command is a **real Typst function**, defined in
[`engine/typst/ksav.typ`](engine/typst/ksav.typ). Each has a Hebrew name *and* a
collision-free English alias, so the same document can be written in either
language:

```typst
#let הדגשה(body) = strong(body)     ;  #let bold = הדגשה
#let טבלה(עמודות: 2, ..תאים) = table(columns: עמודות, ..תאים)
#let mktable = _en(טבלה)            ;  #mktable(columns: 2, ...)
```

The alias is a wrapper, not a plain binding, because an English name over Hebrew
*parameters* is only half a translation: `#mktable(עמודות: 3)` is not English and
is not something anyone would type. `_en` renames named arguments through one
table in the prelude and still accepts the Hebrew ones, so a document can be
converted a command at a time without hitting a cliff halfway through.

The engine hands Typst a two-line document — `#import "@ksav/he:1.0.0": *`, then a
`#show: מסמך.with(...)` wrapper driven by editor settings (font / size / margins /
direction / numbering / columns / line-spacing) — with the writer's text after
it, and compiles with real Typst. **The prelude is a Typst package**, `@ksav/he`,
served from the engine's own virtual file system (see
[`engine/src/lang/prelude.rs`](engine/src/lang/prelude.rs)) — not a prefix
concatenated onto the front of every compile, and not a file the document has to
find beside itself. That buys three things: Typst does not re-parse ten thousand
lines of unchanged Hebrew on every keystroke (measurable with `cargo run --release
--example bench-prelude`), a diagnostic's line number is a line number rather
than a prefix length subtracted from a byte offset, because a span carries which
file it came from, and the language has a name and a version of its own rather
than existing only inside a Ksav compile.

"Export .typ" comes in two arrangements, and the menu names which is which
(#130). **Self-contained** inlines the prelude, because a file that compiles
anywhere — on a machine with no Ksav on it — is the whole point of a file that is
going to somebody else; the status line says so and puts the size on the end,
since a five-word note leaves as roughly 550 KB and a writer deserves to know
that is the price rather than a bug. **Compact** writes the arrangement a compile
already uses, minus the engine: a `.typ` that `#import`s `ksav.typ`, plus
`ksav.typ` itself, both handed over in one response so the pair cannot come
apart. Its import names the file and not the package, because the writer's own
Typst has no `@ksav/he` installed; the pair in one folder compiles anywhere. All
three arrangements — compiled, self-contained, compact — come off the same
`prelude_text` and the same `show_rule`; `tests/assemble.rs` compiles the
self-contained one through an engine with no file resolver on it to prove it
stands alone, and the compact pair through an engine whose only sibling file is
the prelude the response carried.

Because **Typst itself parses the document**, we never reimplement a parser — and
arbitrary cross-nesting (a table inside a footnote inside a heading inside a list
item) works for free.

The editor still has to find things in the source — where this heading's section
ends, which cells belong to this table, which run is a comment — and it cannot
ask the engine, because the answer has to be synchronous, pure and available
mid-keystroke. That is **`app/src/spans.ts`**, and the point is that there is
exactly one of it. It is a scanner, not a parser: it locates calls and hands back
ranges, and every structural edit remains a textual splice, so a writer's
whitespace, comments and argument order survive editing untouched.

It tracks Typst's two contexts, because that is the one thing ten separate
matchers could not do and it is the whole reason they disagreed. Inside `[…]`
Typst is in *content* mode, where `"` is an ordinary character — which is how
Hebrew writes gershayim (רש״י, שו״ע) — and `\` escapes. Inside `(…)` and `{…}` it
is in *code* mode, where `"` opens a string literal in which brackets are inert.
Both halves were checked against the compiler rather than assumed; see the head
of the file.

"It cannot ask the engine" is true of the **compiler** and false of the
**parser**, and the difference is worth a test. A compile is 14–30 ms for one
page and 5.6 s at 170; `typst::syntax::Source::detached` parses with no world,
no fonts and no layout. So the scanner stays exactly as it is at runtime — and
offline, **`engine/tests/scan_oracle.rs`** sweeps every document in the
repository and asks Typst's own parser whether the scanner was right about it:
the twelve<!--=templates--> templates, both starter documents, every note layout and structural
edit the app produces, and the whole insertion grid, in both languages.

It is the only check here that does not depend on somebody thinking of the case,
which is the whole point of the grid — nobody chose those documents. A scanner's
own unit tests are all written by whoever holds the rule, so they agree with each
other whether or not the rule is right. `app/tools/emit-scan-oracle.mjs` writes
what the scanner believes and `npm test` fails if it is stale, which is what
makes changing the scanner force the comparison.

The rule about what the scanner is, stated so a new consumer does not have to
guess: **`app/src/spans.ts` is the one lexer on the TypeScript side, and
`engine/src/scan.rs` is its oracle-checked mirror for the engine's own
consumers.** No third lexer is written — a new consumer reads one of the two.
And a command name is read through `app/src/spans.ts` (`commandAt`, `nameEnd`,
`isNameCh`), never through a character class spelled in the caller: a regex
there is a second opinion about what a name is, and `app/test/spans.test.mjs`
sweeps for one (#304).

The second oracle is about the **file format**. A `.ksav` is plain text when it
can be and JSON when it cannot — the wrapper appears the moment a document
carries an image, its own page setup, or its own `#let` commands. That rule had
one implementation, in the browser, and nothing else was told: the CLI read every
`.ksav` with `read_to_string`, so a document with a picture in it compiled **its
own JSON wrapper as prose** and printed a success line over sixteen pages of
`{"format": "ksav-document", …}`. The Emacs package had the same hole from the
other end, and even the plain-text case dropped the document's page setup,
because the CLI laid every file out with `DocConfig::default()`.

So `engine/src/docfile.rs` reads the format, both clients go through it, and
**`engine/tests/docfile_oracle.rs`** holds it to `app/src/docs.ts` over a corpus
that is mostly `serializeDoc`'s own output — the two functions that have to agree
are the two the fixture is made of — plus what no serialiser writes: truncated
wrappers, wrong magic, prose that merely opens with a brace.

### Why it is built this way

One registry per surface, one authority per fact, a documentation fence that
sweeps in both directions, and a commit pin on the shared crates — with the
defects that produced each of them — are in **[DESIGN.md](DESIGN.md)**. They are
the reasoning, not the reference, and this file is long enough.

## Features (engine)

- **171<!--=commands--> commands**, each bilingual (Hebrew + English), across styles, headings,
  alignment, direction (RTL/LTR runs), lists, definition lists, tables, the whole
  note apparatus, blocks (quote / callout / warning / success / framed box),
  layout, images, cross-references, **review** (`הוספה`, `מחיקה`, `הערת_עורך`),
  **mathematics** (`נוסחה`), per-section page setup (`מקטע_עמוד`), and a
  dedicated **Torah/yeshiva layer**: `סימן`, `סעיף`, `פסוק`, `מראה_מקום`
  (mekoros footnotes), `ציון`, `גמרא`, `דיבור_המתחיל`.
- **12<!--=templates--> document templates**: letter, article, sefer, divrei-torah, gemara, peirush, siddur,
  bentcher, kesubah, get — real Hebrew content with nikud and authentic mekoros —
  plus an English letter and an English article, written as documents of their
  own rather than translations. Each carries its `lang`, so loading one puts the
  document in the direction it was written for. The Torah templates stay Hebrew:
  a siddur, a bentcher, a kesubah and a get are Hebrew because of what they are.
- **Command registry** exposed as JSON (`/commands`) — drives the palette,
  toolbar, and docs. **Template registry** at `/templates`.
- **Bundled fonts** (Frank Ruhl Hofshi, David Libre, Cascadia Mono, and NewCM
  Math for equations) — output is self-contained, with full nikud support. The
  math font is there because Typst's math layout needs an OpenType MATH table and
  no Hebrew text font carries one.
- **Exports**: PDF, per-page SVG (live preview), and plain Typst source. Real
  compiler diagnostics (errors + hints) surfaced back.
- Compiles a page in ~20-30ms.

## The editor (SPA)

`ksav/app/` is a Vite + TypeScript single-page app (CodeMirror 6):

- **Ksav syntax highlighting** for `#command[...]` in the editor.
- **Writer boxes** — hide the command syntax and render content with the real
  style (bold looks bold, headings look like headings). The scaffolding is
  atomic, so the caret steps over it; to edit the markup itself, open a source
  box beside it on the same document.
- **Live preview** — real Typst SVG, ~20-90ms round-trip.
- **Word-like toolbar**, **command palette** (Ctrl+K, searches all 168<!--=offered--> commands
  in Hebrew or English), **templates** menu, **export** menu (PDF / **Word** /
  ODT / EPUB / HTML / Markdown / text / Typst / print).
- **Bracket healing** (`app/src/bracket-lint.ts`) — Typst can only report an unclosed
  `[` once it reaches end of file, thousands of characters from the mistake, and
  the preview goes blank. Instead: a live lint marks the opener that never closes
  and names its command, a one-click fix inserts the closer where it belongs, and
  the preview compiles a *healed* copy so a half-typed command never blanks the
  page. One pure scan feeds all three, so they cannot disagree. Held by
  `app/test/brackets.test.mjs` (`npm test`), including the invariant that healed
  text is always balanced and healing is idempotent.
- **Word export** — `Word (.docx)` writes a real OOXML package from the document
  model through `/docx` (#482): paragraphs, headings, marks, lists, tables, real
  Word footnotes, images, and RTL/Hebrew properties (`w:bidi`, `w:rtl`,
  complex-script fonts). A construct Word has no equivalent for keeps its text
  and the service names it in `warnings`; the status line counts them and its
  tooltip lists each with its source line.
  The menu item is `Word (.docx)`, the file is `.docx`, and the MIME type is
  `application/vnd.openxmlformats-officedocument.wordprocessingml.document`.
  **Copy for Word** is the remaining HTML route: it pastes Typst's reflowable
  HTML into an open Word document and says that is what it copied.
- **ODT and EPUB export** — the same document model written as an OpenDocument
  text (`.odt`) and an EPUB 3 book (`.epub`) through `/odt` and `/epub`, with the
  same warnings list for constructs their format has no equivalent for. The ODT
  package keeps real footnotes, tables, lists, images and RTL direction; the
  EPUB splits chapters at top-level headings and writes footnotes as linked
  `aside` elements.
- **Review panel** — every tracked change and editorial comment in the document,
  accepted or rejected one at a time (which rewrites the source, so the decision
  is in the file), plus a switch between reading the markup, the document as if
  every change were accepted, and the document before any of them.
- **Bilingual UI** (Hebrew ⇄ English) with full RTL/LTR flip of the chrome —
  independent of the document's own direction. Persisted.
- **Settings**: font, size, margins, direction, page numbers, text alignment,
  line spacing, columns, two zooms. **Light/dark theme.** One/two-panel layout.
  - **The font list** is grouped by where each face comes from — bundled with
    Ksav, attached to this document, or installed on this machine — because that
    is the same question as *will it still resolve when somebody else opens
    this*. Each name is drawn in its own face, and a family none of the three
    knows can still be named by hand.
  - **Text alignment** is one control with four answers: justified, right,
    centred, left. Four and not a `justify` tick box, which can say *justified
    or not* and has no word for *which edge*.
  - **Running heads** can stay in Settings as plain text, or move into the
    document as `#כותרת_עליונה[…]` / `#כותרת_תחתונה[…]`. In the document they
    take content, so a bold word or a mixed run works — and a document may set
    them more than once, which is how a sefer names the current masechta across
    the top of each chapter. The settings drawer has the button that moves one
    across, text and all.
  - **The table of contents** takes a depth (Insert ▸ the levels box beside it),
    and any single heading can be kept out of it with `בתוכן: false` — offered
    wherever the heading operations are, so a title page's own heading does not
    have to appear in its own contents.
  - **Snapshots** are automatic by default, at a cadence you set, or switched
    off entirely and taken by hand with `Ctrl+Alt+S`.
  - **Exports** share one page range, at the head of the Export menu. Every route
    either reads it or says why it cannot: Word and web HTML reflow, so the
    reader decides the pages; Markdown, Org, plain text and `.typ` are the
    source, which was never laid out. The PDF and the printer read it.
  - **What a layout atom becomes** is decided once per format, not at each call
    site (#129): a rule is `---` in Markdown and `-----` in Org, a forced line
    break is Markdown's trailing spaces and Org's `\\`, and **plain text gets
    neither** — a rule, a page break and a fill are all just the paragraph break,
    because those three spellings are other formats' syntax and a text file is
    meant to be only the words. The table is in the engine's `format` dialect (`engine/src/docformat.rs`), where the conversion lives.
  - **Org mode, both directions** (Export ▸ Org mode, File ▸ Import from Org).
    Of the interchange formats this is the one whose structure is closest to a
    sefer's — a tree of headings with footnotes hanging off it — and it has no
    six-level ceiling, so an outline that Markdown flattens to `######` survives
    as nine stars. Coming back in it reads headings, both list kinds, tables,
    both footnote forms (including a reference that appears pages above its
    definition), quote and source blocks, links and LaTeX fragments. What Ksav
    has no word for — property drawers, TODO keywords, tags, `#+` keywords
    nobody reads — is dropped and **named** in the sentence that follows the
    import, because an import that quietly loses the drawers is the kind of
    thing somebody finds a month later. See the engine's `format` service (`engine/src/docformat.rs`).

## Runs in the browser (WASM)

The whole engine compiles to WebAssembly (`ksav/wasm/`), so the app can run the
**real Typst compiler entirely in the browser with no server** — deploy the
built files to any static host. The app picks its backend automatically: it uses
the local server when one is reachable (fast, tiny download), and falls back to
the in-browser wasm engine otherwise. A badge in the status bar shows which is
active (`⬢ server` / `⬡ wasm`).

The wasm is a lazily-loaded ~28 MB chunk (~11 MB gzipped) and is only bundled in
an explicit offline build, so the server/desktop build stays lean.

## Cross-platform

Runs on **Linux, macOS, and Windows**. The engine is pure Rust with **the fonts
embedded in the binary** (`include_bytes!`) — no dependency on system fonts or
any OS-specific code — so a build behaves identically everywhere. The editor is
web tech (browser or Tauri webview), and the wasm build runs in any modern
browser on any OS.

## In Emacs

[`editors/emacs`](editors/emacs) is an elisp package that opens `.ksav` files in
`ksav-mode` and drives this engine: `C-c C-c` typesets and shows the page,
`C-c C-i` inserts a command by name in either language, `C-c C-e` writes a PDF,
`C-c C-s` runs the Hebrew and English spellers. It starts an engine for you and
stops it when Emacs exits.

Those four are the daily keys and not the extent of it. **Every service this
engine answers has a door in Emacs** — the assembled Typst source, click-to-jump
on the drawn page and its inverse, the speller's suggestions, the templates, the
sefarim catalogue as a `completion-at-point`, all eighteen git operations, and
the six errands to Girsa. `app/test/emacs.test.mjs` holds that claim against the
service registry with an exemption list that is **empty**: a client missing a
service cannot tell its reader *Ksav cannot do that* from *something went
wrong*, and reports the first as the second every time.

A `.ksav` carrying pictures, page setup or its own `#let` commands is JSON on
disk, and `ksav-mode` unwraps it on the way in and wraps it on the way out, so
you edit the sefer and not its container. The container travels through whole —
including any field a later version of the format adds — because a writer must
not be able to strip a document by opening and saving it in Emacs.

It is a client: no elisp here decides what a command means, parses the `.ksav`
container, or renders anything. The wrapper, the names a document's `#let` lines
bind, and every other question go to the engine through the same services the
desktop application and the browser build ask; the one thing it reads for itself
is a regex pass for font-lock. Asking the engine for everything else is the only
arrangement in which an Emacs user gets *Ksav* rather than a mode that
approximates it and drifts, and
it is why the service table there is generated from the same registry the other
four builds are generated from.

This is separate from the Emacs *mode* inside the application, which is the real
`@replit/codemirror-emacs` with the whole keyboard and every command on `M-x`.
One is Emacs inside Ksav; this is Ksav inside Emacs.

## Status

- [x] Real Typst 0.15 compilation (embedded via `typst-as-lib`)
- [x] Bilingual command layer + Torah/yeshiva commands
- [x] 12<!--=templates--> templates (all compile)
- [x] Command + template registries (JSON)
- [x] PDF / SVG / Typst-source export, live diagnostics
- [x] **Full SPA** — CodeMirror 6, command palette, writer boxes, bilingual UI,
      settings, themes, templates, exports (M2)
- [x] **WASM** — real Typst in the browser, no server; auto backend selection (M3)
- [x] Cross-platform (Linux / macOS / Windows), fonts embedded
- [x] **Tauri desktop app** — native window, engine in-process via `invoke` (M4)
- [x] **The full note apparatus** — the chooser offers all six<!--=noteDestinations--> destinations and
      each one renders (footnotes, endnotes, per-section endnotes, fixed
      page-foot regions in centimetres or in percent of the page, any number of
      parallel streams each in its own region, true sidenotes down either
      margin, and notes on notes). See
      [`engine/README-notes.md`](engine/README-notes.md).
- [x] **Rendered-output tests** — `engine/src/probe.rs` reads the laid-out
      document and `engine/tests/apparatus.rs` asserts where things landed on the
      page, rather than only that the document compiled.
- [x] **A document library and real files** — many named documents, each with its
      own images and fonts; Save writes back to a genuine file (native dialog in
      Tauri, File System Access in the browser). Where neither exists — Firefox,
      Safari — `Ctrl+S` keeps the text in the library and says so, and a file is
      an explicit **File ▸ Download a copy** rather than something a save does to
      you. `save.saveRoute` is the whole rule and `save.test.mjs` states the
      table.
- [x] **Images and user fonts** — carried with the compile request, since the
      engine has no file system to read from.
- [x] **Spell-check in both languages, dispatched per word.** Hebrew runs on a
      lexicon Ksav owns, built from public-domain corpora so it knows Torah
      Hebrew and the citation apparatus general dictionaries reject. English runs
      on the English Speller Database plus public-domain Judaic English plus a
      hand-written list of transliterated Hebrew, Aramaic and Yiddish — because a
      general dictionary rejects five words in nine of an ordinary sentence about
      a sugya. Each token goes to the lexicon for its own script, so a bilingual
      document is checked in both halves without anyone setting anything.
      Squiggles, suggestions, and a one-click user dictionary.
- [x] **Exports** — PDF, real reflowable HTML (Typst's own HTML backend),
      Markdown, plain text, Typst source.
- [x] **Responsive** down to a phone, and on a laptop — the page fits the pane by
      default rather than overflowing it, and the pane scrolls in the document's
      own direction. See `app/src/preview.ts`.
- [x] **Review tools** — tracked insertions and deletions, editorial margin
      comments, accept/reject per change, and three ways to read the document
      (markup / as-if-accepted / original).
- [x] **Page geometry, per document and fully custom** — every page field
      belongs to the sefer and travels with the file (B26): the size, the four
      per-edge margins, the binding gutter, two-sided mirroring. The size is a
      named paper *or* a width and a height in centimetres, because a sefer is
      routinely printed at 17×24 or 20×27 and no standard names those. Measured
      off the laid-out page by `engine/tests/page_geometry.rs`, not asserted on
      the request.
- [x] **Section-level page setup** — `מקטע_עמוד` gives one section its own
      header, footer, columns, margins, paper, orientation, page numbering,
      border and watermark.
- [x] **Mathematics** — `נוסחה` / `נוסחה_בשורה` evaluate Typst's maths notation,
      laid out left-to-right inside Hebrew text, with a keypad for the notation.
- [x] **Durable storage** — documents, assets and per-document history in
      IndexedDB; saving decoupled from rendering, with a visible, blocking error
      when the store refuses. See [Storage](#storage).
- [x] **Off the UI thread** — the desktop commands are `async` + `spawn_blocking`,
      the wasm engine runs in a Web Worker, and the server serves on a thread
      pool. A 0.4–2.9 s compile no longer freezes the window or the tab.
- [x] **Scrolling a long document, measured** — a nineteen-page sefer with
      comments used to stutter in both panes at once. Three separate causes, all
      fixed and all measured: the linked-scroll mirror fed itself (scroll events
      arrive at frame time, so a synchronous guard never guarded), a page was
      hydrated *inside* the IntersectionObserver callback, and Typst's glyph
      tables reach the browser as `<use>` elements whose shadow trees cost more
      to instantiate than the paths they point at. See
      [17 August](../decisions/2026-08-17-the-scroll-that-fought-itself.md).
- [x] **Accessible chrome** — every control has a name, the toolbar is seven
      labelled ribbon groups, the page has landmarks, and the status bar is a
      live region.
- [x] **Licensed** — MIT OR Apache-2.0, with the bundled fonts' OFL/GUST notices
      shipped in the installers *and* rendered in the app. See [Licence](#licence).
- [x] **CI, running and green** — `ci.yml` runs on every push and is green across
      all twelve<!--=ciJobs--> jobs: the typechecker and more than 16,000<!--=appAssertions--> editor assertions across
      more than 200<!--=appTestFiles--> files, more than 1,300<!--=engineTests--> tests in the engine, formatting and
      `clippy -D warnings`, the engine
      again on macOS **and on Windows**, a build-and-run check of the browser (wasm)
      engine, the assembled application in a real browser, the Emacs package
      against a live engine on the Emacs version it declares, the same package on
      a current Emacs, the desktop shell, and the LaTeX engine's builds through LuaLaTeX. See [Test](#test) and [Use it](#use-it).
- [x] **Installers, produced by a runner on every platform.** `release.yml`
      builds `windows-latest`, `ubuntu-22.04` and *both* macOS architectures, so
      the `.msi`, `.exe`, `.deb`, `.AppImage` and both `.dmg`s are real files on
      a published release rather than a configuration that has never run.

Not done:

- [ ] **Code signing.** Unsigned, Windows SmartScreen says "unrecognized app" and
      macOS says "unidentified developer". The fix is a certificate ($99/yr Apple,
      ~$200–400/yr Windows OV), not a workaround; `release.yml` names the secrets.
- [ ] **Nobody has written a real *sefer* in it yet.** The most important line
      here, and nothing above substitutes for it. Two kuntres-length sittings —
      three simanim, an apparatus, a table, an import and a PDF each — have
      found four bugs the whole suite was green over, of a class no other check
      in this repository has ever produced: a toolbar that numbered three
      simanim **סימן א׳**, a gershayim that reached Typst as an unclosed string,
      a Mekoros panel that dropped the ref the Girsa pairing exists for, and a
      status bar left reading *rendering…* after the PDF was written. All four
      are fixed; the records are
      [7 August](../decisions/2026-08-07-writing-a-kuntres.md) and
      [16 August](../decisions/2026-08-16-writing-a-kuntres-in-it.md).

      Two sittings are not a sefer, so the box stays open, and the next one
      should be long enough for the apparatus to break across pages.

## Checking how something renders

`compile(..).ok()` only says the document compiled — it cannot see a note in the
wrong column or a number orphaned onto its own line. To see the actual layout:

```sh
cargo run --manifest-path engine/Cargo.toml --example probe -- mydoc.ksav
```

Each output line is one visual line of the document: its y, the x of its leftmost
run, the font sizes on it, and its text.

## Develop

```sh
# 1. Run the engine (HTTP API on :7878)
cargo run --manifest-path engine/Cargo.toml -- serve

# 2. Run the SPA dev server (proxies every engine service to the engine)
cd app && npm install && npm run dev        # http://localhost:5173
```

The dev proxy is built from the engine's service registry, so every route the
engine answers is forwarded — a hand-written list here 404s against Vite for
whichever routes it forgets, which looks like a broken feature in the one place
the feature is developed.

## The shared crates

Ksav compiles `girsa-post`, `girsa-source` and `girsa-ksav` from the
[sefer-crates](https://github.com/SYKhayyat/sefer-crates) repository, pinned by
commit in `engine/Cargo.toml`. Working on both at once, what the pin costs the
other repository, and how to bump it are in [DESIGN.md](DESIGN.md#the-shared-crates).

## Test

```sh
node tools/gate.mjs                         # the whole gate
node tools/gate.mjs engine                  # or one part of it
cd app && npm test -- panels spans          # the inner loop: those files, by substring
```

The gate runs 79<!--=gateChecks--> checks. A name selects them on either of two axes — the
**kind** of check, which is what CI splits jobs on, or the **tree** the check is
about:

| name | kind | what it runs |
|---|---|---|
| `fmt` | kind | `rustfmt`, over all three Rust trees |
| `editor` | both | the typechecker, the linter, then more than 16,000<!--=appAssertions--> assertions across more than 200<!--=appTestFiles--> files |
| `browser` | both | the same suite where the engine is inside the bundle, so its five browser halves run |
| `browser-slow` | kind | the longest browser rules (showing, keeping, covered, explore), in a second CI job |
| `engine` | both | formatting, lints, then more than 1,300<!--=engineTests--> tests across more than 100<!--=engineBinaries--> binaries |
| `shell` | both | the desktop shell: formatting, lints, the path allowlist and the Girsa desk |
| `emacs` | both | the Emacs package: a byte-compile, then its own ERT suite offline and live |
| `latex` | kind | the engine's TeX builds, through LuaLaTeX and through ConTeXt, which is the `tex` dev shell |
| `wasm` | tree | formatting; the browser engine is built and run in CI, not here |

Two axes because a name that reads as "check the engine" has to check the engine:
with kind as the only axis, `fmt` and `engine` are siblings, and asking for
`engine` runs clippy and the engine tests while skipping a one-second
`cargo fmt -- --check` **on the same crate**.

**A partial run says so.** Selecting a name is normal — that is how CI runs it —
but the run ends by naming every check it did not run, because "the gate is green
— 2 checks" is a two-check answer wearing the sentence for the whole gate.

**A check that cannot run here is not a failure here.** The `shell` group links
WebKitGTK, which lives in the `desktop` dev shell and nowhere else, so in the
default shell those three checks report **not measured here** and print the
command that would measure them:

```sh
nix develop .#desktop --command bash -c "cd ksav && node tools/gate.mjs shell"
```

`--require` turns those into failures, and CI passes it: a runner with no
WebKitGTK is a broken runner, while a desk where the same commit is green under
`.#desktop` is not (#181). It holds a run to the kinds it names: `engine` also
reaches the two TeX builds through their tree, and runs them where TeX is, but
the engine jobs have none, so the `latex` job is the one that requires them.

**One command, deliberately.** `tools/gate.mjs` is the one place a check command
is written; the workflow selects by name rather than spelling the steps out a
second time. `app/test/gate.test.mjs` fails if a check command reappears as a
literal in the workflow or in any living page, if a check the runner declares is
run by no job in the workflow, or if naming a tree leaves a check on that tree
unrun. Six commands in a README and nine steps beside them in `ci.yml` is how
`formatting` stays the only red job on `main` for four consecutive pushes while
everything else goes green.

A filtered run is the exception, and it is not an oversight: `npm test -- panels`
is what a developer runs forty times an hour, and it says so and skips the two
checks that describe the whole suite — the assertion tally above and the
documentation fence over it. A partial tally checked against the documentation
would fail every single-file run, which is the fastest way to teach everybody to
ignore the one fence that catches a stale count.

The workflow runs the gate on every push and pull request, plus two jobs that
need more than a plain checkout and are therefore not part of it: it builds the
wasm engine and then *runs* it (`.github/scripts/wasm-smoke.mjs` — every template
compiled, both lexicons answered), and it builds the app, embeds it in the
server, and [uses it](#use-it).

The Emacs package is *in* the gate — that is the difference a suite outside the
runner makes. `node tools/gate.mjs emacs` is byte-compile, then the same ERT suite
twice: once offline, which must hold with nothing installed and nothing running,
and once against a real engine, with `KSAV_EMACS_LIVE` set so fifteen skips become
an error rather than a green tick over tests that did not run. CI builds the
engine for the second of those and calls the same group; the newer-Emacs job
deliberately has none, so it says which check it cannot measure and the offline
half runs there instead.

The editor's runner (`app/test/run.mjs`) builds **every module in `app/src`** and
executes every `app/test/*.test.mjs`, so **adding a test is adding a file** — that
friction is how a suite ends up with one file in it, which is where this one
started.

The module list is read off the directory rather than hand-written, because a
hand-written array is not compared to `src/` by anything and stops growing
without saying so. `app/test/runner.test.mjs` keeps it honest: every module is
built or declared unbuildable in `app/test/modules.mjs` *with a reason that file
executes*, every module is imported by at least one test, and no test may bundle
its own private copy of a module. A module added to `src/` with no test turns the
suite red, by name.

`app/test/harness.mjs` installs `localStorage` and IndexedDB shims — its
`localStorage.quota` is settable, because the bug most of these tests exist to
prevent is what happens *at* the quota and waiting for a real 4.5 MB to fill is
not a test, it is a delay — plus `fakeView`, a real `EditorState` behind a fake
screen, and `installChrome`, which is how a test reads the status bar. The status
bar is where most of this product's bugs are visible.

## Use it

Everything above this line reads. It reads extremely well — an insertion grid
that compiles every legal insertion the UI can produce, an oracle that checks the
editor's scanner against Typst's own parser over **4,503**<!--=oracleDocuments--> documents, a fence that
fails when a number in this file stops being true. All of it is *about parts*.

The bugs a reader meets are the ones in the seams — a button wired to nothing, a
menu item that throws, a template that loads into an editor that cannot compile
it — and a seam is only observable when both sides are present. So the product
gets booted and used:

```sh
cd app && npm run build                     # dist/, which the server embeds
cd engine && cargo build --release --features embed-ui
cd app && npm run accept                    # boot it, use it, export a PDF
```

`.github/scripts/acceptance.mjs` starts `ksav serve`, drives a real Chrome
through the first ten minutes — a sefer from the ספר template, a heading, a
bulleted list, a table and a row inside it, a footnote containing `(רש"י)`, an
endnote, Export → PDF — and holds every step to three things: the compile
finished without an error, pages are on screen, and the page said nothing to the
console. `--headed` watches it; `--keep` leaves the browser open on a failure;
`--url` drives a server you started yourself.

It asserts on **status transitions, never on pixels**. A browser test that
compares rendering cries wolf on a font update, and the tolerance here for that
is zero. But the weaker version — "`#status` says ok afterwards" — is nearly
worthless, because it said ok before too, so a button doing nothing at all would
pass. A recorder installed on boot watches `#status` blank itself at the start of
every compile, and each step insists on a compile that began after it did.

**And it looks at the screen**, which is a different question from the one the
paragraph above declines. Every other guard in this repository reads source, and
a panel at `opacity: 0` or a title measured at 0px is a fact about a layout with
every file saying exactly what it should say. So every declared surface is opened
the way a reader opens it and measured for a non-zero box, an effective opacity
above zero computed **through its ancestors**, no `display: none` or
`visibility: hidden` anywhere in that chain, and a box that intersects the
viewport. Nothing is compared against an expected colour, position or size, so a
font update still changes nothing.

Which surfaces comes from `app/src/panels.ts` rather than from a list here, and
`app/tools/surfaces.mjs` says how each one is opened — a chip, a keystroke, or a
written reason why neither. A twenty-third panel fails `app/test/visibility.test.mjs`
by name until somebody classifies it, and no click in the run may skip the
measurement: Playwright's own visibility check passes an element at `opacity: 0`,
so a bare click proves nothing about the screen and the fence rejects one.

The dependency is `playwright-core`, not `playwright`: the full package downloads
a ~150 MB browser on every install, and this drives the Chrome already on the
machine. 14 MB, no postinstall.

**And the rule, which is the other half and the half no script enforces: a
feature is not done until it has been used once, by a person, in the assembled
application.** The seven paths above are the ones that cannot rot; every other
one is on the honour system.

## Measure it

```sh
cd app && npm run bench
```

`tools/bench-structure.mjs` types into seforim of 9, 37, 148 and 634 KB and reports
what one keystroke costs: the scan, everything the editor asks after it, the memo
probe, one caret move, and a fold query at the *last* heading in the document.

Three rules if you change it, each of which makes the numbers meaningless when
broken. The documents have to be sefer-sized: 18 KB is one twenty-eighth of a
real one. The document has to *change* between iterations, or `scan()` is a memo
hit every time after the first and the benchmark never measures typing at all.
And there has to be a warm-up, because the first measured loop pays for V8
compiling everything under it and reports a keystroke at three times its cost.

One more, which is a fact about the string rather than about the harness:
`a + ch + b` on a long string builds a cons string, flattened later by whoever
walks it, so a benchmark that concatenates charges the flattening to the scan and
overstates a keystroke by 40%. CodeMirror hands the scanner a flat string.

Read down a column, not across a row: the shape to watch for is a number growing
faster than the document does.

A **compile** has its own instrument, because it is the other half of the same
promise:

```sh
cd engine && cargo run --release --example bench-compile-curve
```

It prints, at 60, 160 and 260 pages: the layout alone; the SVG of every page
written on one thread and on the box's cores; the same with every page handed
back by the caller; and the export, which adds a PDF. The reading that matters is
the ratio between those columns, because at sefer size the layout is *not* what
a compile spends its time on — it is about a tenth of a millisecond a page and it
stays there across a document four times the size, while writing the pages costs
ten times that in total. A superlinear layout, the shape `#218` was filed about,
would show in the first column and nowhere else.

`engine/tests/compile_curve.rs` holds the shape: the layout cost per page must
not grow from the smallest size to the largest, page writing must stay the
dominant half, and holding every page must be cheaper than writing every page —
or the client's page cache is decoration. Every number is printed on each run, so
whoever reads a failing log sees the milliseconds beside the ratio, and every
assertion compares two numbers measured in the same process, on the same machine,
in the same run, so a loaded box is slow in both terms.

The page writing itself runs on every core the box has, two pages a thread and one
thread for a one-page preview (`engine/src/pagesvg.rs`), because it is a pure
function of the page and the options: the frames are laid out before it and
nothing in it touches Typst. `engine/tests/pagesvg.rs` proves the parallel writer
hands back byte-identical pages in the same order as the serial one.

The notes block below the table measures the pane refresh, which is a different
question: what the side panes cost *per keystroke* at 634 KB, ~993 pages. A
refresh with the scan already in hand — the index and the rows — costs about a
third of a full walk of the same document, and it is the only part the writer's
thread pays: the panes ask `scanForBackend` for the scan (a worker round trip in
the browser build) rather than walking the document themselves, which is what
they used to do at ~55 ms a refresh (#219). `test/paneRefresh.test.mjs` holds
both halves — no scan of its own, and one refresh under three quarters of a
walk — so the cost cannot come back without a red run.

## Rebuild the lexicons

Both generated word lists are committed, so no build ever fetches a corpus —
cargo's own dependency fetch, [the shared crates](#the-shared-crates) among
them, is the only network a build wants, and only until the cache is warm.
Rebuild the lexicons only to change a source or a size:

```sh
cd engine
python tools/build_lexicon.py               # Hebrew: Sefaria + Project Ben-Yehuda
python tools/build_english_lexicon.py       # English: ESDB + Public Domain Judaic English
cargo run --example spellrate -- some.txt   # miss rate, per language
cargo run --example checkdocs               # what the templates trip on
```

The hand-curated supplements (`assets/lexicon-he-supplement.txt`,
`assets/lexicon-en-supplement.txt`) are edited by hand and never regenerated;
`cargo test` fails on any English supplement entry the generated list already
accepts, so it cannot fill up with words carrying no weight.

## Ship a single self-contained binary (server / desktop)

```sh
cd app && npm run build                     # lean -> app/dist (no wasm)
cargo build --release --features embed-ui --manifest-path engine/Cargo.toml
./engine/target/release/ksav serve          # serves the whole SPA + API
```

## Ship an offline, no-server web build (WASM)

```sh
cd ../.. && node tools/wasmbuild.mjs        # wasm-pack, in the one place it is spelled
cd ksav/wasm
cp pkg/ksav_wasm.js pkg/ksav_wasm.d.ts pkg/ksav_wasm_bg.wasm* ../app/src/wasmpkg/
cd ../app && npm run build:wasm              # app/dist runs with no server
# serve app/dist on any static host
```

### Where it is published

`.github/workflows/deploy.yml` builds exactly the bundle above and publishes it
to GitHub Pages, on a **tag** and on `workflow_dispatch`. Tags rather than every
push to `main`, because a share link carries a document and opens in whatever
app is at the far end: publishing on every push means a link sent on Tuesday
opens in Thursday's half-finished editor.

**Before the first deploy**, GitHub Pages has to be enabled for the repository
with *Source: GitHub Actions* (Settings → Pages). The job does not enable it for
you — turning a repository's contents into a public website is not a build
script's decision — so `actions/configure-pages` fails with a clear message
until somebody has made it.

`VITE_PUBLIC_BASE` is the URL being published to, and it reaches the app twice:

- as Vite's `base`, so the asset URLs in the built HTML carry the `/ksav/`
  prefix a *project* Pages site serves under, and
- as `__PUBLIC_BASE__`, which is the base a **share link** names.

One value for both, so a link can never point at a copy of the app that is not
there. Unset — which is every local build — the assets are rooted at `/` and
"copy a link" refuses in words rather than guessing a host — a guessed host is a
share link that resolves to somebody else's server or to nothing.

## Desktop app (Tauri)

A native window on **Windows, macOS, and Linux** that runs the engine in-process
(no HTTP server, no localhost) — the frontend calls Rust via `invoke`.

```sh
cd app
npm run tauri dev      # dev window + hot reload (starts Vite for you)
npm run tauri build    # standalone app + installers in src-tauri/target/release
```

- **`tauri dev`** connects the window to the Vite dev server — use it while
  developing. A bare `cargo build` debug binary also expects this server (that's
  why running it alone shows "could not connect to localhost").
- **`tauri build`** embeds the frontend, so the produced app is fully
  standalone. Linux needs `webkit2gtk` + `libayatana-appindicator`; macOS and
  Windows (WebView2) need no extra runtime.

### Installers

Not having one of these was the single biggest reason to keep using Word — no
missing feature came close. If installing Ksav requires cargo, npm or a dev
server on a port, then for almost everyone the software does not exist.

| Platform | Artifacts | How |
| --- | --- | --- |
| Windows | `.msi` (WiX), `.exe` (NSIS) | `cd app && npm run tauri build` |
| Linux | `.deb`, `.AppImage` | `release.yml` on Ubuntu 22.04, or `cd app && npm run tauri build` on Linux |
| macOS | `.dmg` (arm64 + x86_64) | CI only — see below |

**The Linux installers are built on Ubuntu 22.04 on purpose**: glibc is backward
but not forward compatible, so a binary linked there runs on 22.04 and everything
newer, where one built on 24.04 would silently exclude older distros. A `.deb`
cannot be cross-built from Windows, so the shipped ones come from the `ubuntu-22.04`
runner in `release.yml`.

**macOS cannot be cross-built at all** — a `.dmg` only comes from a macOS
machine, which is the whole reason `release.yml` exists. On a tag it builds all
four targets and attaches them to a **draft** release.

`releaseDraft: true` is deliberate, so a release is reviewed before it is public,
and it is also a step somebody has to take: a draft left unpublished makes
`/releases/latest` a 404 while every installer already exists, which is the same
as having no release at all. **Cutting a release means pressing the button as
well as pushing the tag.**

> **The installers are unsigned.** Windows SmartScreen will say "unrecognized
> app" and macOS will say "unidentified developer". That is a genuine adoption
> cost — a first-time user meeting that dialog is nearly as stuck as one with no
> installer — and there is no engineering workaround: it needs a certificate
> ($99/yr Apple, ~$200–400/yr Windows OV). The workflow has the signing secrets
> commented in place, so it becomes a signed build with no other change.

## Run

```sh
# Compile a document to PDF + SVG
cargo run --manifest-path engine/Cargo.toml -- engine/examples/sample.ksav out/

# Launch the web editor
cargo run --manifest-path engine/Cargo.toml -- serve      # http://127.0.0.1:7878
```

## The engine's services

Ksav ships four ways — `ksav serve`, the desktop app, the in-browser wasm build,
and the Vite dev server proxying to a running engine. All four reach **one
registry**, `engine/src/services.rs`, and none of them keeps a list of its own:

| Service | HTTP | In / out |
|---|---|---|
| `compile` | `POST /compile` | `{body, font, size_pt, margin_cm, dir, numbering, justify, line_spacing_em, columns}` → `{ok, pages_svg[], pdf_base64, diagnostics[], typst_source}` |
| `assemble` | `POST /assemble` | `{body, parts, …DocConfig}` → `{ok, typst_source, diagnostics[]}` — the same source a compile would carry, without the compile, so "Export .typ" does not pay for a full render and a PDF to read one field off |
| `build` | `POST /build` | `{body, parts, format?, …DocConfig}` → `{ok, engine, unprintable, report[], pdf_base64?, files[]?, errors[]?, install?, missing[]?, passes?, cancelled?}` — the document printed by **its own engine** (`engine`: Typst or LuaLaTeX), or with `format: "source"` the files that engine is handed. `report` is the capability gaps, there whether or not the build succeeded: under `unprintable: "stop"` it is why it stopped. `/build` answers Typst and every engine's source everywhere, but refuses to start TeX: that is `build-tex`'s door, loopback-only |
| `build-tex` | `POST /build-tex` | the same request and answer as `build`, and the only door that runs LuaLaTeX or ConTeXt. Native only, so only a loopback caller reaches it |
| `report` | `POST /report` | `{body, parts?, …DocConfig}` → `{portable[], engines}` — the compatibility report (`BACKENDS.md` §2): `portable` names the engines that refuse nothing, and `engines` (`typst`, `latex`, `context`) carries each one's gaps in the same row shape as `build`'s `report`. No engine runs and nothing is laid out, so every target answers it |
| `docx` | `POST /docx` | `{body \| text, parts?, …DocConfig, assets?, fonts?}` → `{ok, mime, docx_base64, warnings[]}` — the document as a real OOXML (`.docx`) package, written from the document model (#482): paragraphs, headings, marks, lists, tables, real Word footnotes, images, RTL/Hebrew properties (`w:bidi`, `w:rtl`, complex-script fonts). A construct Word has no equivalent for keeps its text and is named in `warnings` |
| `odt` | `POST /odt` | the same request → `{ok, mime, odt_base64, warnings[]}` — an OpenDocument text package (`.odt`) from the same model: `content.xml`, `styles.xml`, `meta.xml`, `META-INF/manifest.xml` and `Pictures/`, with headings, marks, lists, tables, real footnotes, images and RTL direction. Constructs ODF has no equivalent for keep their text and are named in `warnings` |
| `epub` | `POST /epub` | the same request → `{ok, mime, epub_base64, warnings[]}` — an EPUB 3 book (`.epub`) from the same model: `content.opf`, a navigation document, one XHTML chapter per top-level heading, the stylesheet and images, with footnotes as `aside epub:type="footnote"`. Constructs EPUB has no equivalent for keep their text and are named in `warnings` |
| `jump` | `POST /jump` | inverse search: `{body, page, x_pt, y_pt, …DocConfig}` → `{line, column}`, or `{}` for a point the writer did not type (a margin, a running head, a note-band rule) |
| `reveal` | `POST /reveal` | forward search: `{body, line, column, …DocConfig}` → `{points: [{page, x_pt, y_pt}]}`, empty when it printed nowhere and several when it printed more than once |
| `places` | `POST /places` | every place a line was printed, in reading order: `{body, line, column, …DocConfig}` → `{places: [line], first: line \| null}` — the list `reveal` uses only the first of, for a part included more than once. `first` is `reveal`'s own answer rather than `places[0]`, so a client does not reimplement *"first is reading order"* across the wire; `null` means the line is in no part, which is a different answer from one that is the main body |
| `spell` | `POST /spell` | `{text, user_words, suggest}` → `{misspellings[], lexicon_sizes}` |
| `suggest` | `POST /suggest` | `{word, user_words}` → `{suggestions[]}` |
| `scan` | `POST /scan` | `{text}` → `{version, text_length, delims[], comments[]}` with JavaScript UTF-16 offsets |
| `docfile` | `POST /docfile` | `{op: "read", text}` → `{wrapped, body, raw?, customCommands?, config?, assets?, preambleNames?, preambleLines?}`; `{op: "write", original, body}` → `{text}`. The engine's reader and writer for the `.ksav` container, so a client does not keep a copy of the format |
| `notes` | `POST /notes` | `{doc, text?, rules?, edit?: {from, to, insert}, close?}` → `{length, notes[], reparsed?}`: the notes in a document the engine keeps open, edit by edit, read off Typst's syntax tree, with JavaScript UTF-16 offsets; without `rules` it reads by the app's own (#238) |
| `words` | `POST /words` | `{text, from?, to?}` → `{words}`: the words the range prints, with the markup taken out — one space per comment, call, argument list and content-group bracket, whitespace collapsed, native heading markers gone; the range is UTF-16 and the whole text when absent (#373) |
| `direction` | `POST /direction` | `{text}` → `{dir}`: `rtl` when the writer's own letters are mostly Hebrew, `ltr` otherwise, ignoring ksav's own command names (#442) |
| `outline` | `POST /outline` | `{text}` → `{rows: [{level, title, from, section}]}`: the headings that open a line, in order (#442) |
| `marks` | `POST /marks` | `{text}` → `{marks: [{cls, command, from, to, text}]}`: the collected mark classes and each mark's own words (#442) |
| `numbering` | `POST /numbering` | `{text}` → `{sequence: [{name, from, to, written, wanted}]}`: how the siman and seif series count, with restarts and `#המשך_מספור` (#442) |
| `deferred` | `POST /deferred` | `{text, op, pos?, name?}` → the deferred note's marker and body halves: `jump`, `anchor`, `body` or `scan` (#442) |
| `tags` | `POST /tags` | `{text, pos, op}` → `{tag}`: the `[…]` tag at the opener or innermost around the caret (#442) |
| `validity` | `POST /validity` | `{setup}` → `{valid, refusals[], spec_refusals[]}`: which page-setup values the engine refuses and what it uses instead (#442) |
| `brackets` | `POST /brackets` | `{text, op, pos?, mode?}` → the groups around a caret, where move-out lands, or the unbalanced-delimiter analysis and its heal (#444) |
| `headingedit` | `POST /headingedit` | `{text, pos?, op, …}` → every heading rule: promote, demote, set the level, move or delete a section with its subsections, unwrap or make a heading, the level a new heading takes, the contents call's depth, whether a heading enters the contents, and which of these the caret can run (#444) |
| `narrowing` | `POST /narrowing` | `{text, op, scope?, caret?, id?}` → the span of the notes a scope takes, or the note pinned with an id (#442) |
| `styles` | `POST /styles` | `{text, op, pos?, name?, taken?}` → the custom styles a document defines, the one a caret is in, or whether a name may be used for one (#442) |
| `format` | `POST /format` | `{from, to, text}` → the document in another dialect — `ksav` out to `markdown`, `plaintext` or `org`, and `org` back in (#442) |
| `listedit` | `POST /listedit` | `{text, op, pos?, …}` → what Enter, Tab and Backspace mean in a list: add, split, break, indent, outdent, move, set the kind, delete, make a list (#444) |
| `tableedit` | `POST /tableedit` | `{text, op, pos?, …}` → the table around a caret, its grid, every structural row and column edit, and which of them the caret can run (#444) |
| `structure` | `POST /structure` | `{text, pos, op}` → which structure the caret is in and where it stands: `at` or `near` (#444) |
| `commandedit` | `POST /commandedit` | `{text, op, from?, to?}` → the document commands a key may run over a range: fold, hide, contents, entity select/unwrap/remove (#444) |
| `noteflow` | `POST /noteflow` | `{text, op, pos?, …}` → the note the caret is inside and where it goes, a paragraph break inside one, and what deleting one takes with it (#444) |
| `insertedit` | `POST /insertedit` | `{text, op, …}` → what a command or snippet becomes at the caret: `plan`, `command-of`, `tiered-note`, `doc-lang` (#444) |
| `linked` | `POST /linked` | linked commentary (#64, #68), one service carrying an `op`: `base-order` (`{base}`) and `explicit-order` (`{titles}`) answer `{references[], notes[], headings[]}`; `sort` (`{commentary, base, options?}`) answers `{text, moved, units[], unlinked[], order}`; `note-plan` (`{base, commentary, options?}`) answers `{interweave, channel, base[], commentary[], declarations[]}`; `write-declaration` (`{text, channel, declaration?}`) answers `{text, declared}`; `transfer-headings` (`{commentary, base, options?}`) answers `{text, inserted[], skipped}`. `base` is the base text or a list of titles; `options` takes `scope`, `level`, `linkers`, `levels`, `shift`, `interweave`, `channel` and `lang`. A reference inside a deferred footnote's body ranks at its `#הערה_בשם` marker. Offsets are UTF-16 throughout |
| `commands` | `GET /commands` | the command registry (JSON) |
| `templates` | `GET /templates` | the template registry (JSON, includes each body) |
| `sefarim` | `GET /sefarim` | the sefer catalogue, for citation autocomplete |
| `inbox` | `POST /inbox` | sources Girsa handed over, drained not read — a POST because draining is a *write*, and as a GET it was reachable from any open page by `<img src>` |
| `mekoros` | `POST /mekoros` | `{phrase, except, search}` → where the phrase is from, or `{opened:true}` when asked to open Girsa's search instead |
| `linkify` | `POST /linkify` | `{text}` → `{text}` with the certain citations made live |
| `refresh` | `POST /refresh` | `{markup, style, nikud}` → one row per citation in the document, as the library has it now |
| `quote` | `POST /quote` | `{query, style}` → the shelf's text for a free-form reference — `berachos 2a`, `ברכות ב א`, `rambam hilchos teshuva 3:4` — as `{form, places[], unread[], ask, forms}`. `places` is what the preview shows, `forms` is the markup for each amount the writer may insert (quote and citation, words only, citation only), `ask` is *which masechet?* for `2a` alone, and `unread` names the pieces that were not a place. Smart navigation, #66 |
| `clipboard-source` | `POST /clipboard-source` | `{}` → `{markup}`, the Source Packet Girsa put on the clipboard, already rendered — or `{markup: null}`, which is the ordinary answer and means *paste as text* |
| `saved-here` | `POST /saved-here` | `{path, name, forget}` → `{told}`, telling Girsa where a document is so *where did I use this* can find it. `told: false` means the library is not open, which is not an error |
| `git` | `POST /git` | `{path, op, …}` → version control for the document at `path`, on the git already installed. One service carrying an operation name; the operations are `engine/src/git.rs`'s `OPERATIONS`, generated into the client as `GitOp` |
| `tex` | `POST /tex` | `{do}`, one of `status`, `install`, `cancel`, `remove`, → `{found, source, missing[], fix, home, own, size_mb, source_url, install}` — the `lualatex` a LuaLaTeX build would run and where it came from, the packages it lacks and the one command that adds them, and Ksav's own TeX Live: `install` fetches it into Ksav's data folder on a thread of its own, `install.state` follows it (`running` with its log, `done`, `failed`, `cancelled`), `cancel` stops it and `remove` deletes it. Native only |

`GET /` and everything else is the built editor, served as static files.

`clipboard-source` is spec.md §10.2's Ctrl+C from this end, and it is a service
rather than a webview call for the same reason Girsa writes it from Rust: a
`paste` event exposes `text/plain`, `text/html` and files, and a **custom native
clipboard format is not among them** on any platform. Girsa takes eighty-six
lines of care to put the packet down as a real format precisely so a native
application can read it, and the read therefore has to happen in the process that
can open the real clipboard.

It answers with **markup**, not the packet — rendered by `ksav_engine::source`,
the same renderer the loopback arrivals go through — so a quote that arrives on
the clipboard and one that arrives over the loopback are the same document. A
second renderer on the client is what spec.md §10.3 rules out.

`saved-here` is spec.md §10.4's *"standing on a passage, see which of **your
own documents** cite it"*, from the sending end. Girsa holds the registry and the
query; only Ksav knows where a document was saved, and there is nowhere for Girsa
to walk instead, because a reader's documents live wherever they keep documents.
A path and a name, never
the text; only for a real file path, since a browser handle is not a place Girsa
can open; and on an autosave as much as on a Ctrl+S, because a registry that
only heard about hand-made saves would miss most documents.

`refresh` is spec.md §10.2's promise about a **document** rather than about a
place: *רענון המקורות* in the palette, or bound to a key like anything else.
Forty citations at once, in the order they appear, each re-read against the
corpus as it stands. A citation naming a sefer that shelf does not have
comes back as a row with a reason in it — the other thirty-nine still refresh,
and that decision is made once, in Girsa, rather than forty times here. What
comes back is rows and not a rewritten file: a correction somebody else made
silently changing the words in the sefer you are writing is the one surprise
this arrangement exists to avoid, so the writer sees what moved and says yes.

It is also the errand that pays for the loopback. Everything Girsa *hands* Ksav
could travel on the clipboard — push, one direction, Ctrl+V. A question sized by
the document, whose answer has to come back into the document, cannot.

The services that talk to Girsa need the loopback, so they exist in the browser
build as a stated refusal rather than as a hole — `nativeOnly` in the generated
table is why `WasmBackend` implements `Backend` and not `Sources`.

`quote` is smart navigation (#66): one box where a writer types what they mean
in any notation and the library's text comes back before anything goes in. The
parser and the names it reads live in the engine (`engine/src/nav.rs`); the
words are asked of Girsa's own `/quote` errand, and the three amounts the writer
chooses between are rendered there too, by the one renderer a source handed over
by Girsa goes through. Where the library has no such place, the box says so.

Both jump directions lay the document out to answer, so they cost what a compile
costs and go through the same deadline and concurrency cap — which is `Cost` on
the service, not a rule each build writes down again. Coordinates are in Typst
points, which is the unit each page's own SVG `viewBox` is written in — so a
client converts with the drawn element's width and nothing else, and no zoom
setting can put the two sides out of step. Lines are counted in the body that was
sent, exactly as `diagnostics[].line` is.

### Adding one

One line in `engine/src/services.rs`, then `node tools/emit-services.mjs` in
`app/`. That is the whole list. The HTTP route, the dev proxy entry, the wasm
dispatch, the desktop command and the TypeScript name union all come from that
table, and `npm test` fails if the generated copy is stale.

Spelled out by hand this is eleven sites across eight files, of which exactly one
is visible to a compiler — so a service reaches the HTTP router and never the
wasm worker's dispatch table, and the offline build simply does not answer it.
The Content-Security-Policy is the same shape and is handled the same way: it is
`policy/csp.txt` (see `policy/README.md`), one copy, and the desktop build fails
rather than delivering a different one.

## Library API

```rust
use ksav_engine::{compile, DocConfig};
let result = compile("#הדגשה[שלום עולם]", &DocConfig::default());
// result.pdf, result.pages_svg, result.diagnostics, result.typst_source
```

## Storage

Documents, their images and fonts, and the per-document version history live in
**IndexedDB** (`app/src/store.ts`). Only preferences and a small library index
live in `localStorage`.

That split is not a preference. `localStorage` gives a page roughly 4.5 MB in
total, is synchronous, and signals exhaustion by throwing from the middle of a
setter — and a sefer fills it routinely, since a 4 MB image is 5.3 MB once
base64-encoded and a version history is whole copies of the document. A throw
from inside the compile path is caught by nothing, which reads as "rendering…"
forever with every keystroke after it lost. IndexedDB is asynchronous, is
measured in hundreds of megabytes, and reports failure as a rejected promise the
writer can actually be shown.

**Asset bytes live in their own bucket, keyed by content hash.** IndexedDB
structured-clones a record whole on every write, and autosave runs 600 ms after
a pause in typing — so bytes held inline mean a sefer with one 4 MB photo in it
writes 5.5 MB of base64 per pause, for a change of one character. The document
record carries hashes;
the blobs are written once, shared between documents that use the same image,
and swept when nothing refers to them any more. Blobs are written *before* the
record that names them, so a failed write leaves the previous version intact.
Documents stored before this still carry their bytes inline and are read exactly
as they are — a schema change that has to rewrite everybody's documents to be
correct is a schema change that can lose them.

A write resolves on transaction *commit* rather than request success, so "saved"
means saved. The library index stays in `localStorage` because menus need it
synchronously; it is a cache, and `docs.init()` rebuilds it from the documents
whenever it disagrees, so it can never become the authority on what exists.

Saving is its own module (`app/src/save.ts`) on its own timer, and never depends
on rendering. A save that fails raises a banner that stays until the store works
again, with a **Download a backup** button on it.

## Licence

Dual-licensed **MIT OR Apache-2.0**, at your option — see
[`../COPYRIGHT`](../COPYRIGHT), [`../LICENSE-MIT`](../LICENSE-MIT) and
[`../LICENSE-APACHE`](../LICENSE-APACHE).

The six bundled fonts are **separately licensed** (SIL OFL 1.1 and the GUST Font
License) and their licences require the notice to accompany redistribution — which
includes every installer, the server binary, and the wasm module the browser build
downloads. See [`../THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md) and
[`../licenses/`](../licenses); the same notice is rendered in the app under
Settings → About & licences, because the web build has no installer to put a text
file beside.

The English lexicon is derived from the **English Speller Database**, whose
licence covers word lists created from it and requires its notice in all copies.
That notice travels three ways: `../licenses/ESDB.txt`, the header of
`engine/assets/lexicon-en.txt` itself, and Settings → About.

Nothing under the GNU AGPL is bundled. Hspell — the only other open Hebrew
spelling dictionary in existence — is deliberately not included;
`engine/src/spell/hebrew.rs` gives the licence reasoning and the measurements
that ruled it out on quality grounds as well.

## A note for the next machine: running `browserlang.test.mjs`

The test needs a Chromium (`playwright-core` plus a browser in `~/.cache/ms-playwright`) **and** the shared libraries Chromium links against. On a bare checkout the file skips loudly and says which of the two it lacked.

On this machine the libraries are not on the default search path — Nix keeps each one in its own store path — so they are collected from the store and exported:

```sh
LP=""
for pat in nspr nss dbus libdrm mesa libxkbcommon atk atspi cairo pango cups \
           libx11 libxcomposite libxdamage libxext libxfixes libxrandr \
           libgbm libxcb glib expat systemd alsa; do
  for d in /nix/store/*-${pat}-*/lib(N); do LP="$LP:$d"; done
done
export LD_LIBRARY_PATH="${LP#:}"
node tools/gate.mjs editor    # builds, then runs the suite
```

`browserlang.test.mjs` is part of the `editor` group, and the build step matters:
the test serves `dist/`, and without it the file skips and says so.

Two of the libraries are present in both a 32-bit and a 64-bit build, and picking the wrong one fails with `wrong ELF class: ELFCLASS32` rather than anything that names the problem. The resolver has to check `EI_CLASS` (byte 4 of the file) and keep the 64-bit one.
