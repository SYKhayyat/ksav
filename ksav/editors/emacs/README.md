# Ksav in Emacs

Write a sefer in Emacs; Ksav's own engine typesets it.

## Install

Two steps, and neither needs a checkout of this repository or a Rust toolchain.

**1 · The package.** Download `ksav-<version>.tar` from the
[latest release](https://github.com/SYKhayyat/ksav/releases/latest) and:

```
M-x package-install-file RET ksav-0.1.1.tar RET
```

On Emacs 29 or newer you can install it from git instead, without downloading
anything:

```elisp
(package-vc-install '(ksav :url "https://github.com/SYKhayyat/ksav"
                           :lisp-dir "ksav/editors/emacs"))
```

<details>
<summary>straight.el, elpaca, or a plain <code>load-path</code></summary>

```elisp
;; straight.el
(straight-use-package
 '(ksav :host github :repo "SYKhayyat/ksav"
        :files ("ksav/editors/emacs/ksav*.el")))

;; elpaca
(elpaca (ksav :host github :repo "SYKhayyat/ksav"
              :files ("ksav/editors/emacs/ksav*.el")))

;; from a checkout
(add-to-list 'load-path "/path/to/ksav/ksav/editors/emacs")
(require 'ksav)
```

`melpa-recipe` in this directory is the same thing in MELPA's format.
</details>

**2 · The engine.**

```
M-x ksav-install-engine
```

That downloads the engine for your machine from the same release and puts it
under your Emacs directory. Nothing is written to a system path and nothing is
put on `exec-path`; if you already have a `ksav` binary of your own, it wins.

That is the whole install. `.ksav` files now open in `ksav-mode`:

**The document**

| | |
|---|---|
| `C-c C-c` | typeset, and show the page |
| `C-c C-e` | export a PDF |
| `C-c C-t` | write the assembled Typst source |
| `C-c C-b` | print with the document's own engine (LuaLaTeX…) and write the PDF; with `C-u`, the source it is handed |
| `C-c C-l` | the TeX a LuaLaTeX build would run and what it lacks; with `C-u`, install, cancel or remove Ksav's own TeX Live |
| `C-c C-n` | start a new document from one of the engine's templates |
| `C-c C-r` | show where the line at point printed on the page |
| `C-c C-k` | stop the engine |

**Writing**

| | |
|---|---|
| `C-c C-i` | insert a command, by name, in Hebrew or English |
| `C-c C-f` | insert the name of a sefer, from the engine's catalogue |
| `C-c C-s` | spell-check against Ksav's Hebrew and English lexicons |
| `C-c C-w` | replace the word at point with one the engine suggests |

Sefer names are also offered by `completion-at-point` inside any string, so
`M-TAB` — and company, corfu, or whatever else you use — completes a citation
as you type it. An abbreviation completes to the name the source index files it
under.

**Girsa, the library beside Ksav**

| | |
|---|---|
| `C-c C-g i` | insert the sources Girsa has handed over |
| `C-c C-g y` | paste a Source Packet from the clipboard as markup |
| `C-c C-g m` | where is this phrase from? |
| `C-c C-g s` | put the phrase in Girsa's own search |
| `C-c C-g l` | turn the mareh mekomos in the region into live refs |
| `C-c C-g r` | every citation in this document, as the library has it now |
| `C-c C-g q` | smart navigation: type a reference, see the text, choose how much to insert |

Saving a `.ksav` file also tells Girsa where it lives, so that standing on a
passage in the library and asking *which of my sefarim cite this* has an answer.
It does nothing when no engine is running, and `ksav-tell-girsa-on-save` turns
it off.

**Version control**

| | |
|---|---|
| `C-c C-v v` | where this document stands with git |
| `C-c C-v c` | commit it (`C-u` to commit everything that changed) |
| `C-c C-v l` | its history |
| `C-c C-v p` | push |
| `C-c C-v u` | pull |
| `C-c C-v !` | any of the engine's other git operations |

This is the sefer's own history rather than a porcelain: the engine runs the git
you already have, in the folder the document is in, and answers about *this
file* — whether it is in a repository, whether it has ever been committed, and
who git will record as the author.

In the page (`*ksav page*`), clicking on a word puts the cursor on the text that
produced it. That is the mouse only, and deliberately: a jump needs a place
*within* a page, and the whole document occupies one character with an image
hung on it, so there is nowhere between its corners for a keyboard to be.

The engine starts the first time you need it and stops when Emacs exits. Point
it at one you are already running — a desktop Ksav, or another Emacs — with
`ksav-server-url`.

### Every service, and where it is

The engine answers forty-seven services and this package reaches all forty-seven. That
is a claim `ksav/app/test/emacs.test.mjs` holds, with an exemption list that is
**empty** — because the version before this one reached three of them, and a
client that quietly cannot do thirteen of the things the product does cannot
tell its reader *Ksav cannot do that* from *something went wrong*. It reported
the first as the second, every time.

| service | where |
|---|---|
| `compile` | `C-c C-c`, and `C-c C-e` |
| `assemble` | `C-c C-t` |
| `build` | `C-c C-b` (Typst, and the source of any engine) |
| `build-tex` | `C-c C-b` for a LuaLaTeX or ConTeXt PDF |
| `report` | the compatibility report: what each engine prints of the document as written (a library call, no key yet) |
| `docx` | `ksav-docx` — the document as a real Word package (a library call, no key yet) |
| `odt` | `ksav-odt` — the document as an OpenDocument text package (a library call, no key yet) |
| `epub` | `ksav-epub` — the document as an EPUB 3 book (a library call, no key yet) |
| `tex` | `C-c C-l` |
| `jump` | clicking a word in `*ksav page*` |
| `reveal` | `C-c C-r` |
| `places` | `M-x ksav-places` — every place a line printed, for a part included more than once |
| `spell` | `C-c C-s` |
| `suggest` | `C-c C-w` |
| `scan` | `M-x ksav-scan` |
| `words` | `M-x ksav-count-words` — the words the buffer prints, with the markup taken out |
| `docfile` | opening and saving a wrapped `.ksav` |
| `direction` | `M-x ksav-direction` — which way the engine reads this document's prose |
| `outline` | `M-x ksav-outline` — the headings, the title and a numbered siman, each a button to it |
| `marks` | `M-x ksav-marks` — the inline marks an export collects, with the words each contributes |
| `numbering` | `M-x ksav-numbering` — every numbered item and the numeral its series wants |
| `deferred` | `M-x ksav-deferred` — the deferred-note markers and the bodies they name |
| `tags` | `M-x ksav-tags` — the command the caret is inside, and where its body runs |
| `validity` | `M-x ksav-validity` — whether the page setup this document carries is one the engine accepts |
| `brackets` | `M-x ksav-heal-brackets` — close what this buffer left open |
| `headingedit` | `M-x ksav-promote-heading`, `M-x ksav-demote-heading` |
| `narrowing` | `M-x ksav-narrow-to-notes` — narrow the buffer to the notes it holds |
| `styles` | `M-x ksav-styles` — the paragraph styles this document defines |
| `format` | `M-x ksav-format-to` — this document as Org, Markdown or plain text |
| `listedit` | `M-x ksav-list-edit` — what adding, splitting, indenting or deleting a list item does |
| `tableedit` | `M-x ksav-table-edit` — a row or a column inserted, deleted, or the header row |
| `structure` | `M-x ksav-structure-at-point` — the list, table, note or heading the caret is in |
| `commandedit` | `M-x ksav-command-edit` — unwrap, remove, hide, fold or add a table of contents |
| `noteflow` | `M-x ksav-noteflow` — which note the caret is in, its depth and series |
| `insertedit` | `M-x ksav-insert-snippet` — put a command at the caret as the engine plans it |
| `notes` | `M-x ksav-notes` — every note in the buffer, nested under its parent, each a button to it |
| `linked` | `ksav-linked` — linked commentary: a base text's reference order, a commentary sorted into it, its note plan, and the base's headings mirrored into it |
| `commands` | `C-c C-i` |
| `templates` | `C-c C-n` |
| `sefarim` | `C-c C-f`, and `completion-at-point` |
| `inbox` | `C-c C-g i` |
| `clipboard-source` | `C-c C-g y` |
| `mekoros` | `C-c C-g m`, `C-c C-g s` |
| `linkify` | `C-c C-g l` |
| `refresh` | `C-c C-g r` |
| `quote` | `C-c C-g q` — smart navigation: type any reference, see the preview, choose how much to insert |
| `saved-here` | saving the file |
| `git` | `C-c C-v …` |

### Why there are two steps

This package is a client and the engine is the product; see *What this is*
below. So an Emacs with only this package installed has a door and no room.

Installing the desktop application does not help: the shell links the engine as
a **library**, so it puts no `ksav` program anywhere on your machine. A release
attaches the engine itself, per platform, and `M-x ksav-install-engine` is the
two words that fetch it — no Rust toolchain, no compile of the Typst compiler.

The downloaded binary is the whole of Ksav, not a cut-down piece of it: `ksav
serve` also opens the full editor in a browser, and `ksav document.ksav` writes
a PDF from a shell.

Set `ksav-executable` if you have an engine somewhere unusual, and
`ksav-install-directory` to put the downloaded one somewhere else.

## What this is

A **client**. Nothing here parses Ksav markup beyond a font-lock regex, decides
what a command means, or renders anything: every one of those questions is
answered by the engine over HTTP, by the same services the desktop application
and the browser build ask.

That is not modesty about the elisp. It is the one arrangement in which an
Emacs user gets *Ksav* — the real Typst compilation, the note apparatus, the
Hebrew speller, the whole command vocabulary — rather than a mode that
approximates it and drifts. The engine is the product; this is a door into it.

Which is why the service table in `ksav-services.el` is **generated** from
`engine/src/services.rs`, and why `ksav/app/test/emacs.test.mjs` fails when the
two disagree. `services.rs` opens with what a hand-written registry had already
cost this product: four copies of the list, drifted, and a service missing from
one of them so that citation autocomplete was simply dead in one build with
nothing anywhere reporting it. A fifth copy in elisp would drift the same way.

The **command vocabulary** is deliberately not generated. It is asked for at run
time from `/commands`, so `C-c C-i` offers whatever the engine you are actually
talking to knows about, including commands added after this package was written
— and it drops the deprecated ones, because the engine says which they are.

## Preview

`C-c C-c` draws the page as SVG in `*ksav page*`. That needs a graphical Emacs
built with librsvg; where it is not available the buffer says so and points at
`M-x ksav-export-pdf`, rather than being empty and looking like a compile that
produced nothing.

A document that does not compile keeps the last page that did. A writer types
through broken states continuously, and blanking the preview at every
half-finished keystroke makes it useless exactly when it is being used. The
diagnostics appear in `*ksav diagnostics*` and go away by themselves once the
document compiles again.

## Direction

`ksav-mode` sets `bidi-paragraph-direction` to `right-to-left`, because Ksav is
Hebrew-first and this is the honest default for it. Emacs' own default infers
direction from the first strong character of each paragraph, which is wrong
exactly when a Hebrew paragraph opens with a command. Set
`ksav-paragraph-direction` to `left-to-right` for an English document, or to
`nil` to get Emacs' inference back.

The syntax table also declares Hebrew letters to *be* letters, without which
`forward-word` and every `\w` regexp stop at the first one.

## Tests

```sh
cd ../.. && node tools/gate.mjs emacs
```

Two checks, in the runner every other check in this repository lives in: a
byte-compile with warnings as errors, and the ERT suite. Both are also what CI
runs; there is no second spelling of either.

Two halves. Everything up to `ksav-live-` runs with nothing installed and
nothing running: the service table, the mode, the syntax, the insertion
convention, how a refusal is read. The `ksav-live-` tests need a `ksav` binary
and drive a real engine — a real compile, a real PDF, the real Hebrew speller.

The gate puts `engine/target/release` in front of the search path for that, so
`cargo build --release` in `ksav/engine` is the one thing to do first; with no
binary built the check is reported as **not measured here** rather than as a
failure, and the live half is not silently skipped in a run that claims to be
green. When it is built, `KSAV_EMACS_LIVE=1` is set by the check, so the half of
the suite that proves this package talks to an engine cannot quietly stop
running on the machine whose job is to run it.
