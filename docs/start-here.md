# Start here

Ksav is a word processor for writing in Hebrew — a sefer, a shiur, a letter, a
kuntres. It compiles to PDF through Typst, it spell-checks Hebrew and English, and
it has one feature nothing else has: **a citation that opens the source it names.**

If you have five minutes, read
[Girsa's own start-here](https://github.com/SYKhayyat/girsa/blob/main/docs/start-here.md) instead. That page
walks the loop across both applications and it is the actual argument for either of
them. This page is Ksav on its own.

---

In a hurry? [Your first document](first-document.md) is one page: open it, type,
save, export a PDF. This page is the whole product.

## Getting it in front of you

Three doors, and they are the same Ksav: one engine, one command vocabulary, one
set of documents.

| | |
|---|---|
| **The desktop app** | An installer from the [latest release](https://github.com/SYKhayyat/ksav/releases) — Windows, macOS, Linux. Nothing else to install. It is unsigned, so the first launch is blocked; the [README](../README.md#download) has the four sentences that get past it. |
| **A browser** | The same release attaches the engine on its own — one file, `ksav-engine-<platform>`. Run `ksav serve` and open the address it prints: the editor is *inside* the binary, so there is nothing to build and nothing to host. |
| **Emacs** | `ksav-<version>.tar` on the same release. `M-x package-install-file`, then `M-x ksav-install-engine`, and `.ksav` files open in `ksav-mode`. See [the package's README](../ksav/editors/emacs/README.md). |

A shell will also write a PDF without opening anything: `ksav sefer.ksav`.

Building it from source is [`CONTRIBUTING.md`](../CONTRIBUTING.md), and is only
for changing Ksav rather than using it.

## When something goes wrong

[`troubleshooting.md`](troubleshooting.md), organised by what you are looking
at rather than by what is broken.

## The first document

It opens with one. Type into it.

You are in the **writer**: what you type looks roughly like what you get, and the
markup never shows. If you prefer the markup — and some people do — click the
box's mode in its header (**Writer**) and choose **Source**; the box shows the
same text as markup, and any box can be either.

The toolbar inserts everything. You do not have to learn the markup to use the
application, which is the whole reason the writer is the default: a Word
replacement that opens in raw syntax is asking you to learn a language before you
can write a sentence.

## The markup, if you want it

Every command takes brackets, and every command has an English name as well as a
Hebrew one:

```
#כותרת1[פרק ראשון]
#הדגשה[מודגש] and #נטוי[italic]
#הערה[a footnote, which lands at the bottom of the page]
#רשימה(
  פריט[first],
  פריט[second],
)
#נוסחה[x^2 + y^2 = z^2]
```

The registry declares 171<!--=commands--> commands and `#` in the editor offers all 168<!--=offered--> of them
that are still current, with what each one does, so none is worth memorising.
The rest still compile, so an older document keeps working; they are not offered.

## Where a note goes is a setting, not a command

A **channel** is a note stream. It owns its numbering — only notes in the same
channel number together — and two things describe one: what it is a note *on*
(the text itself, or another channel) and where it is *printed* (the foot of the
page, the end of the section, the end of the document).

```
#ערוץ("ביאור", מיקום: "רגל", גובה: 3cm)

בראשית ברא#הערה(ערוץ: "ביאור")[עיין רש״י] אלקים.
```

Change `"רגל"` to `"סוף"` and the whole peirush moves to the back of the sefer.
Not one note is retyped, because none of them says where it goes. **Styles ▸ Note
channels** is the same thing without typing: pick a channel, change where it
prints.

Give a channel a `גובה` and it gets a fixed region of its own at the foot of the
page; point two channels at one `#אזור` and they share it, stacked or side by
side. That is the Mikraos-Gedolos arrangement, and it is two lines.

## Notes whose text lives at the end

A note's prose does not have to sit in the middle of your sentence. Write a short
marker where the note belongs and the words at the end of the file:

```
בראשית ברא#הערה_בשם("1") אלקים
…
#גוף_הערה("1")[עיין רש״י שם, ובמה שכתב הרמב״ן.]
```

This is the org-mode arrangement, and it exists because a sefer whose notes
outweigh its text becomes unreadable *as a source* long before it becomes
unreadable as a page. It changes nothing about the printed result — the page
comes out identical, in any of the thirteen note layouts — so it is a choice about
your file, not about your sefer.

**`Ctrl+Alt+J`** is the whole workflow: on a marker it takes you to the words, on
the words it takes you back to the marker, and on a marker whose words you have
not written yet it writes the line and puts you in it. You never type a name.
**`Ctrl+Alt+Shift+F`** takes a note you already wrote inline and sends its prose
to the end; **`Ctrl+Alt+R`** brings it back. The notes chooser has both, and a button
that moves every note in the document at once.

Nothing else in the editor treats these as second-class. The notes pane lists
them where they print and takes you to their words; `⁑` inside one writes a note
*on* it, not beside it; right-click converts one to another layout or deletes
both halves at once; and the warning about notes that were collected and never
printed sees them too. In an English document the pair is written
`#note_named` / `#note_body`.

Hovering a marker shows its text without going anywhere. A marker whose words
were never written is marked in the editor and prints a red `?` — the one thing
worse than an unwritten note is an invisible one.

The list at the foot of the file is kept in **reading order** — a note added to
the first paragraph of a finished chapter has its prose filed at the top, not
under the note from the last page. If your sefer uses more than one apparatus,
*Keep the bodies at the foot of the file in one block per apparatus* in the
settings gives each its own block with a comment naming it, and keeps reading
order inside each block. The filing follows the setting too, so a note written
afterwards lands in the right block rather than at the end.

## Starting a count again

A count normally runs unbroken through the sefer. Per-chapter numbering — the
usual convention for an endnote section — is one line:

```
#הגדרות_מספור(אפס_לפי: 1)
```

which says *start again at every level-1 heading*. Any level works, and `none`
is never, which is the default.

Where the rule is wrong, override it in place: `#התחל_מספור()` starts the count
again from that point whether or not a rule says so, and `#המשך_מספור()` carries
it on through the restart just above — under a chapter heading whose numbering
should run on. Continuing means carrying on from where the previous run left
off, not going back to the beginning of the sefer.

The same three commands govern the numbers a `#סימן` carries, which are written
into your source by hand rather than counted by the engine. Those are put back
in order for you when a deletion or a move leaves them wrong, and the status
line says when it happened; both halves are settings if you would rather they
did not.

## Whitespace you can see and the page cannot

Typst has an opinion about the whitespace you type. A newline sets a **space**; a
blank line starts a **paragraph**. So laying the source out to be read — breaking
a long line, standing a nested command on its own — costs you something on the
page.

Most of it costs nothing, in fact: runs of spaces, tabs and indentation all
collapse to one space before they reach the paper, so indent freely. The line
break is the only one that misbehaves, and **`Ctrl+Alt+/`** is the escape from
it: it breaks the line in the editor and prints nothing at all. What it writes is
a comment across the break —

```
ואמר הרב/*
*/בשם רבו
```

— which sets as one unbroken run, because whitespace inside a comment is eaten. A
`//` comment will not do it: that one ends *at* the newline, so the newline is
still there and still prints.

In the writer a hidden break is invisible, as it should be; switch the box to
**Source** and it is there to delete. One caveat: splitting a word
across a hidden break splits it for the spell-checker too, which will then
underline both halves. Between words, which is the usual case, nothing notices.

The other direction — a **paragraph** break where a blank line will not do — is
**`Ctrl+Alt+Enter`**, which writes `#מעבר_פסקה`. Inside a list item a blank line
is read as the end of the *item*, and inside a note body the block swallows it;
the command goes anywhere content goes and shows as a `¶` in the writer.

## Three ways to mark off a span, and which one prints

Hiding a line or a passage is the same idea one storey up, and the only
thing worth remembering about all three is **what reaches the page**:

| | Keys | In the file | On the page |
|---|---|---|---|
| **Hide line** | `Ctrl+Shift+H` | `// …` | nothing |
| **Hide passage** | `Ctrl+Shift+/` | `/* … */` | nothing |
| **Fold** | `Ctrl+Shift+G` | `//{ … //}` | **all of it** |

The first two are how you keep a note to yourself, or take a paragraph out of the
sefer without losing it — press the same key again on the same lines and it comes
back. Nothing inside them runs at all: a footnote hidden this way does not quietly
take a number.

A **fold** is the opposite, and it is the one people ask us to build without
noticing it is already there. It marks a span so you can collapse it while
writing — a whole perek out of the way while you work on the next one — and every
word of it still prints. Give it a name on the opening line and that name is what
the collapsed line shows:

```
//{ פרק ג — דיני שהייה
… שלושים עמודים …
//}
```

Type `//{` and the editor writes the closing mark and puts the cursor between
them, so the three characters are typed once. The marks are comments, which is
why they can never reach the paper — and why they are three characters rather
than one: a bare brace is Typst code and would print.

Folding is not only by hand. A heading folds its whole section from the arrow in
the gutter, `Ctrl+Alt+[` takes everything down and `Ctrl+Alt+]` puts it back, and
**Format ▸ Fold by heading level** — `Ctrl+Alt+1`, `2`, `3` — collapses the sefer
to chapters, or to chapters and simanim, which is the view you want at 300 pages.

## Compiling

It compiles as you pause, into the preview beside the editor. A page takes
50–120 ms; a whole document of 13–43 pages takes 0.4–2.9 seconds, and that happens
off the UI thread so the window never freezes while it works.

If something does not compile, the message says **which line** and offers what to
do about it — and if it can be repaired mechanically, there is a button that
repairs it.

**The preview only draws the pages you are near**, and only draws a page once —
scrolling back over something you have already read costs nothing. A page you
have not reached yet holds its space rather than collapsing, so the scrollbar
means what it says on a three-hundred-page sefer, and reaching a fresh page draws
it between frames instead of on one.

## Finding your place, both ways

**Click a word in the preview and the cursor goes to that word.** Not near it —
on it. The editor asks the compiler which piece of your source produced the ink
under your finger, so a page with four stacked note bands answers as exactly as
a page of plain text. A click on a margin, a running head or a band rule moves
nothing, because you did not type those.

**`Ctrl+Alt+P` does the reverse**: it finds where the text under your cursor
printed, scrolls the preview there and rings it. Useful when the note you are
writing is one of several on the page and you want to see which. If your words
printed in more than one place — a note set in both a band and an endnote list —
it says so and marks the first.

Both directions lay the document out to answer, so they take about as long as a
compile. That is why the second one is a key you press rather than something
that follows your cursor around.

## Searching what printed, not only what you typed

`Ctrl+F` is find, and it finds in the source — which is where you type and is
what it has always done. It is not always the question you have: the page holds
words nobody typed
— a note's marker, a running head, an auto-numbered siman, a whole chapter
pulled in with `#כלול` — and your source holds words that never print, like
command names and comments.

*Where to search* in the settings has a third answer for that. Set it to the
page, or to both, and `Ctrl+F` finds in a drawer instead, listing every place the
phrase appears: the source hits by line, the printed hits by page. Clicking a printed
hit scrolls the preview to it, and puts your cursor on it as well when the words
are yours to edit — a running head is not, and the row says so rather than
guessing at a nearby line.

The printed half reads the page the compiler actually laid out, so a phrase that
breaks across a line break is still found, and the drawer says plainly when the
sefer has not been laid out yet rather than reporting no matches.

## One siman at a time

The window is a tree of panes, and each one shows a document in a role — its
source or its printed page. Split them, size them, and unlink a pane's scroll
from its neighbour's when you want to look somewhere other than where you are
typing. The shipped arrangements are offered as a list rather than as a chip you
press repeatedly until the right one comes round.

**The strip at the top of a pane is its controls.** Reading along it: the pane's
**number**, a **split across** and a **split down** — both, always, so a single
pane can become two side by side or one above the other without your having to
find which button is which — a **`⋯`** menu, and an **`×`** that closes the pane.

**Any two panes can trade places.** **Ctrl+Alt+Shift+←** swaps the pane you are
in with the one to its left, and the other three arrows do the other three
directions — so putting the page on the side you want it is one keystroke, not a
different arrangement. The direction is the direction on your screen: the pane
visibly to the left is the one `←` picks, and pressing the same key again puts
everything back. Sizes stay with the *place*, not with the pane, which is what
makes that true — swap a wide pane with a narrow one and the wide slot is still
wide, now holding the other pane.

**The mouse does two different things, and the difference is where you let go.**
Pick a pane up by its strip and drop it **in the middle** of another pane: they
trade places, exactly as the arrow keys do. Drop it **on one of that pane's
edges** — the outer quarter, which lights up as a band while you hover it — and
the pane *moves* there, splitting along the edge you chose. Trading places
rearranges a shape you already have; moving changes the shape. Four panes is
where you start needing the second one.

**And when the window is too full to aim at,** the `⋯` menu says all of it in
words. *Swap with pane 3.* *Move to the left edge.* *Move to another tab* —
including one that does not exist yet, which makes it. *Save this arrangement*,
under a name, after which it is a row in that same menu for every document you
open afterwards.

A tab here is **an arrangement, not a document.** Every document you have open is
open in all of them; a tab is one way of looking at them, so *research* can be
three sources beside each other and *writing* can be one source and its page, and
switching between the two is switching desks rather than switching files. That is
why moving a pane to another tab moves a view and never a file — and why nothing
is closed by it.

**Opening a document never takes the arrangement away.** A sefer arrives *here,
over what is open* — Emacs's `C-x b`: the window you are in shows the new
document, and the split, its sizes, its panes and their carets stay exactly as
you left them, because those belong to the arrangement and not to the document.
Two other answers are in *Settings → Where a document opens*: go to the
arrangement already showing that sefer rather than opening it twice, or always
make a new arrangement (`C-x 4 f`), which is how you get two views of one sefer
with independent scroll and caret.

**`Ctrl+Alt+,` locks the pane you are in to the section your cursor is in**, and
`Ctrl+Alt+.` gives the rest of the sefer back. The strip at the top of the pane
names the siman it is holding, so a pane showing four paragraphs is never
mistakable for a short document; click the name to widen it again.

**The preview beside it follows.** A preview pane whose scroll is linked to a
narrowed source pane shows the pages that siman printed on and hides the rest;
its strip says which siman and how many pages, so a short preview is a stated
short preview. Unlink the scroll and it goes back to the whole sefer. A siman
that has not printed anything yet — a document mid-keystroke, a section holding
only commands — says so rather than going quietly blank.

Two things it deliberately does not do. It does not change what compiles: the
pages you are shown are the sefer's own pages, with the sefer's page numbers,
note numbers and running heads, and the first of them still carries the tail of
the siman before it. A preview that said *page 1* about your fourth siman would
be wrong in the one place that ends up on paper. And a narrowed pane **cannot be
edited outside its section**: select everything and type, and the edit is refused
and says so. That is the difference between narrowing and merely hiding, and it
is the reason to use it on a sefer you cannot afford to damage from the wrong
end.

The panes you did not narrow are unaffected. That is the whole point: one siman
under your hands, the sefer entire next to it.

## Hebrew and English on one line

**Every line reads its own way.** A paragraph of English inside a Hebrew sefer is
laid out left-to-right, with its full stop on the correct side. A line with no
letters in it — a blank one, or a line holding only `]` — takes the direction of
whatever it sits inside, rather than the direction of your operating system, so
the caret stays where you expect it between two Hebrew paragraphs.

**The commands are held apart from your prose.** `#צבע(rgb("#b91c1c"))` in the
middle of a Hebrew sentence stays in one piece instead of scattering its brackets
through the words around it.

When that is not enough — and on a line of one Hebrew word, one English word and
a bracket, eventually it will not be — select the run and press **`Ctrl+Alt+X`**.
Press it again to undo. And any directional control character already in your
file is now drawn as a small labelled tag (`RLM`, `LRI`, …), so a stray one is
something you can see rather than something you find by deleting characters until
the line settles.

## Saving

`Ctrl+S` saves the file. It also saves itself as you type, into the browser's own
store, and closing the tab asks first if there is anything unsaved.

**What `Ctrl+S` saves depends on what your browser can do**, and it says which
every time rather than leaving you to work it out:

- **The desktop app, Chrome or Edge** — it writes the file. There is a real file
  on disk, Ksav holds onto it, and every save after the first goes to the same
  one. The status line names it.
- **Firefox or Safari** — there is no way for a web page to write a file you
  chose, so `Ctrl+S` keeps your text where it already is: Ksav's own library in
  this browser, which is also where the save-as-you-type goes. The status line
  says *saved in this browser*. It does **not** download anything. When you want
  a file, ask for one: **File → Download a copy**.

That last line used to be the other way round, and it was the wrong way round:
`Ctrl+S` fell back to a download, so a morning's work left a row of
`sefer.ksav`, `sefer(1).ksav`, `sefer(2).ksav` in the downloads folder with no
way to tell which was current. A save that produces a new file every time is not
a save.

If Firefox is where you work and you want a file that stays up to date, the
desktop app is the answer — it binds a document to a real path and saves back to
it, on `Ctrl+S` and on its own every thirty seconds.

A `.ksav` is **text**: your words, your markup, and this document's page setup, in
one readable file. It diffs, it goes in git, and somebody can read it with `cat` in
ten years. Export to PDF for reading and `.docx` for somebody who needs Word — the
`.docx` is a real Word package written from the document model, with the caveat
that the footnote apparatus flattens, which the app tells you when you do it.

**Every export asks where the file should go**, in the desktop app: the same save
dialog a document gets, with the right extension and a name taken from the sefer.
Cancelling writes nothing and says nothing — no file, no "exported" line, and your
document stays exactly as it was. Until recently the exports went straight to the
browser's downloads folder, which on the desktop is the one place you cannot choose.
In a browser without the file-picker API there is nothing to ask with, so it
downloads, which is the honest fallback rather than a button that does nothing.

## Page setup belongs to the document

Font, paper, margins, direction, columns, spacing, header, footer — all of it is a
property of *this sefer*, not of the application. So opening an English document and
then a Hebrew one does not mean changing the direction by hand.

Theme, zoom, which side the preview sits on and whether spell-check is running are
about **you**, and stay put across documents. The settings drawer says which is
which, with a heading between them.

When you have one looking right: **set as default for new documents**.

The setup goes into the `.ksav`, so the sefer opens laid out the same way on
somebody else's machine — and only what you actually changed goes in, which is why
a document you have not restyled is still a plain text file rather than JSON.
*Set as default* applies to the next document you start, not to one you open: a
file that says nothing about its layout is laid out the shipped way, on every
machine, rather than the way the person opening it likes new documents.

## Spell-check

Hebrew and English, both at once, in one document. It knows which script a word is
in and checks it against the right lexicon — 262,648<!--=hebrewEntries--> Hebrew entries and 96,184<!--=englishEntries--> English
ones.

The Hebrew dictionary is two vocabularies, and each is a switch in the settings
panel. The **Torah** half holds the Mishnah, the Shulchan Arukh, the Mishnah
Berurah and Rashi's Hebrew, plus a hand-kept list of Talmudic words and the
citation apparatus; the **modern** half holds the ordinary literary Hebrew of
Project Ben-Yehuda's twenty-six thousand public-domain books. Both are on unless
you turn one off. Turn the modern half off and a word in a Rashi stops being
offered a newspaper word as its correction; turn the Torah half off and a letter
stops being offered `ודו"ק`. Either half alone is a complete dictionary — the
words both of them know are in both — and a third list of words *this program
itself writes* is always on, so the interface and the templates are never
underlined whatever you choose.

It will underline your rebbe's name. Right-click → add, and it is in your
dictionary — which on the desktop app is **a file you own**, so it survives a
reinstall and you can put it in Dropbox. `KSAV_DICTIONARY` points it wherever you
like.

Suggestions are ordered by how close a word is, then by whether the mistake looks
like a transposition, then by how common the word is. `teh` gives you `the`.

## What this does not do

- **Nobody has written a whole sefer in it.** Three separate audits call that the
  most important line in any of them, and it is still true. What has happened is
  two deliberate sittings — 7 and 16 August 2026 — of writing a kuntres in the
  assembled application rather than testing it. Between them they found four
  bugs the whole suite was green over, which is roughly the rate you should
  expect until somebody writes something long in it.
- **No real-time collaboration**, and none is planned. Review comments are per
  reviewer and a document travels as a file.
- **`.docx` is an exit, not a workflow.** See above.
- **Track changes is thinner than Word's.** Insertions, deletions and comments,
  attributed — not Word's full apparatus.

## Next

- [`shortcuts.md`](shortcuts.md) — all 110<!--=bindings--> bindings, both languages, generated from
  the source so it cannot drift.
- [`from-word.md`](from-word.md) — what is better and what is worse, in a table.
- [Girsa's own start-here](https://github.com/SYKhayyat/girsa/blob/main/docs/start-here.md) — the loop, which is
  the point.
