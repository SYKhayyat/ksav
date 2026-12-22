# Upstream draft — Typst: notes of a migrating run of headings print on the page before

**Status 2026-12-22: not to be filed.** typst/typst#5314 (open) has the same sticky-heading repro and the root cause. Still fails on 0.15.1.

*Not filed. A draft bug report for upstream Typst, written while fixing #386 on
2026-12-22.*

**Title:** A run of headings with footnotes migrates to the next page and leaves its footnote entries behind

**Summary.** When a run of headings (keep-with-next, sticky) crosses a page
break, the headings move to the next page together, but the notes anchored in
those headings stay on the earlier page at its foot. Each note is printed once,
on a page its marker is not on.

**Environment.** Typst 0.15.0 (`typst-layout` 0.15.0; Ksav engine built from
`typst` 0.15.0 / `krilla` 0.8.2). Also reproduced with the plain Typst CLI
0.14.2, which shows this is the layout engine and not Ksav's show rules.

**Minimal reproduction (plain Typst, no Ksav).**

```typ
#set page(height: 300pt)
#v(150pt)
Body before.

=== Head A#footnote[Note A.]
=== Head B#footnote[Note B.]
Body after.
```

Compile with `typst compile repro.typ repro.pdf` (CLI 0.14.2).

**Actual.** Page 1 contains `Note A` (and no headings or body text); page 2
contains both headings, the body and `Note B`. Under 0.14.2 one heading is
enough (`#v(170pt)` with only `Head A`).

In Ksav's `sikkum-basar-chalav` the opening 40-odd headings in a row put 26
notes on pages 1 and 2 and all 30 headings on page 3.

**Expected.** Each footnote entry starts on its marker's page or the next one;
a note's marker and entry are on the same page (or the entry is overleaf when
it does not fit).

**Analysis (read in `typst-layout-0.15.0`, not patched and tested).**

1. Placing a note's entry pushes it into the composer's `column_insertions` and
   records its location in `skips` (`flow/compose.rs` around line 500). It then
   asks for a relayout (`compose.rs:412`).
2. On the relayout the note is in `skips`, so it is not placed again.
3. The sticky group then runs out of page. `Distributor::restore`
   (`flow/distribute.rs:635`) rolls back `composer.work` and truncates `items`,
   which moves the headings to the next region. **It does not touch
   `column_insertions`**, so the entries of notes whose markers just moved stay
   in this region.
4. `finalize` merges the region's `skips` into the work (`compose.rs:209`), so
   the next page skips those notes too. Each note ends up printed once, on the
   earlier page.

This breaks the invariant stated at `compose.rs:~478` ("marker and entry are on
the same page").

A workaround in Ksav's show rule — `block(sticky: false, …)` on headings — makes
the repro disappear, which is how the sticky restore path was identified; it is
not a fix for upstream, because taking `sticky` off every heading brings
orphaned headings back.

**Suggested fix.** On a sticky restore, `restore` must also drop the insertions
(and `skips`) added after the snapshot. Because freeing that space changes the
column's contents, it must then relayout rather than merely truncate. The
snapshot would carry the insertion lengths and the skip count.
