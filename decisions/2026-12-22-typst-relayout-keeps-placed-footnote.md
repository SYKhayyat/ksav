# Upstream draft — Typst: a line with several notes moves overleaf and leaves its first note behind

**Status 2026-12-22: not to be filed.** typst/typst#5314 (open) covers it. Still fails on 0.15.1. The elided repro and heights below did not reproduce as written; this file does (first note on page 1, its anchor on page 2):

```typ
#set page(height: 842pt, width: 595pt, margin: 72pt)
#v(600pt)
Anchorword#footnote[Firstnote word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word.] then#footnote[Second word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word.] more#footnote[Third word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word.] and#footnote[Fourth word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word.] text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text text
```

*Not filed. A draft bug report for upstream Typst, written while fixing #387 on
2026-12-22.*

**Title:** A relayout moves a multi-note line to the next page but keeps a footnote entry already placed on the previous page

**Summary.** Under Typst, a line carrying several footnotes can be moved to
the next page while the entry for its first note stays printed on the page
before. No heading is involved. Each note prints once; the first note's entry
is on a page its marker is not on.

**Environment.** Typst 0.15.0 (`typst-layout` 0.15.0), reproduced with the
plain Typst CLI 0.14.2 as well. No Ksav prelude is involved.

**Minimal reproduction (plain Typst CLI).**

```typ
#set page(height: 842pt, width: 595pt, margin: 72pt)
#v(584pt)
Anchorword#footnote[Firstnote word …] then#footnote[Second …] more#footnote[Third …] and#footnote[Fourth …] text text text …
```

Use four footnotes of 30–60 words each and enough trailing body text to fill
the line. Compile with `typst compile repro.typ repro.pdf`.

**Actual.**

- Page 1 prints footnote entries 1–3 and no body text.
- Page 2 prints the whole paragraph with markers 1–4, and only entry 4.

The heights `#v(616pt)`, `#v(648pt)` and `#v(656pt)` behave the same on this
page geometry; heights in between are fine.

**Expected.** The line's first note entry starts on the page of its marker (or
the next page if it does not fit there); an entry is never printed a page
before its marker.

**Analysis (read in `typst-layout-0.15.0`, not patched and tested).**

1. The line is not sticky, so `Distributor::frame` (`flow/distribute.rs:381`)
   calls `Composer::footnotes` before pushing the line.
2. `footnotes` (`flow/compose.rs:357`) lays out the first note's entry into
   `column_insertions`. That note is the only one that may migrate its origin,
   and it fits, so it is placed and marked skipped.
3. The later notes are queued or placed, and the call returns `Stop::Relayout`
   so the column is laid out again with the entries' height taken off.
4. On the relayout, `Distributor::line` (`flow/distribute.rs:277–292`) finds
   that the line no longer fits in what is left, so it returns `Stop::Finish`.
   The line goes to the next region.
5. The entries placed in step 2 are kept, because relayout keeps insertions by
   design. The note is now in `skips`, so it is not laid out again next to its
   marker.

**Suggested fix.** When a relayout ends with the origin frame of an
already-placed footnote not placed in this region, drop that footnote's
insertion and its skip so it follows its line. `Composer` has the origin frame
of each placed note; the finish path can compare it with the region that
receives the line.

**Observed in the wild.** Ksav's `avodah-zarah-mishnayos` (Typst build) has the
same fault on p6→p7 and p12→p13: e.g. the line
`מִתְרַפְּאִין מֵהֶן רִפּוּי מָמוֹן,¹²³ אֲבָל לֹא רִפּוּי נַפְשׁוֹת¹²⁴ …`
is the first line of p7 while entry 123
(`רצה לומר, ממון (בהמה) של ישראל מתרפאים מהם`) is the last entry on p6 and
entries 124–129 are on p7. The line before it is a `#ממוספרת` item, not a
heading; `grep sticky` over the prelude is empty.
