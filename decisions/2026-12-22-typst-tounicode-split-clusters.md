# Upstream draft — Typst PDF: a pointed cluster split into two text objects copies twice

**Status 2026-12-22: already reported** in our comment on typst/typst#4225 (2026-12-15). Nothing more to file. Still fails on 0.15.1.

*Not filed. A draft bug report for upstream Typst, written while fixing #425 on
2026-12-22.*

**Title:** PDF text layer: pointed Hebrew copies with doubled/tripled letters when a mark glyph starts its own text object

**Summary.** Copying, searching or text-to-speech on a pointed Hebrew PDF from
Typst gives doubled or tripled letters. The drawn page is correct; the
`/ToUnicode` text layer under it is not.

**Environment.** Typst 0.15.0 (`typst-pdf` 0.15.0 / `krilla` 0.8.2), also
reproduced with the plain Typst CLI 0.14.2. Linux. Extractor: poppler
`pdftotext`; the same doubling appears in any reader that uses `/ToUnicode`
without honouring `/ActualText` (`krilla`'s own comment in
`src/text/group.rs` says Acrobat and Chrome support `ActualText`, others do
not).

**Minimal reproduction.**

```typ
#set text(font: "Frank Ruhl Hofshi", lang: "he", dir: rtl)
בְּרֵאשִׁית בָּרָא אֱלֹהִים
#strong[בְּרֵאשִׁית בָּרָא אֱלֹהִים]
```

Compile with `typst compile repro.typ repro.pdf` and run
`pdftotext repro.pdf -`.

**Actual.** The regular line contains `ֱא ֹלֹלִה ים` (`לֹ` twice); the bold
line contains `ְּבְּבְּב` (three copies of `בְּ`, because FrankRuhlHofshi-Bold
positions the dagesh and the vowel apart and the cluster becomes three text
objects). `#strong[בֶּן]` copies as `ֶּבֶּב ֶּבן`, so Ctrl+F for `בן` does not
find it.

**Expected.** Each pointed cluster is present once in the text layer, as in the
drawn text.

**Mechanism, from `qpdf --qdf`.** For `לֹ` the cluster is two glyphs:
`<0005>` the holam, `<0006>` the lamed. GPOS sets the holam 0.044pt off the
baseline, so Typst starts a separate text object for it (`/Span <</MCID 1>>`
and `/Span <</MCID 2>>`). A cluster that stays in one text object is wrapped in
`/Span <</ActualText …>>` (for example `הִ` is `<feff05d405b4>`); a cluster
split across two objects gets no ActualText. The ToUnicode CMap maps both
glyphs to the whole cluster (`<0005> <05DC05B9>` and `<0006> <05DC05B9>`), so
an extractor reads `לֹ` once per glyph.

In `krilla`'s `GlyphSpanner::next` (`src/text/group.rs`) the code explicitly
tries to assign the codepoint only to the first glyph of a cluster:

```rust
if !incompatible_codepoint
    && (previous_range != Some(range.clone()) || forbid_invalid_codepoints)
    && codepoints != Some(text)
{
    pdf_font.set_codepoints(pdf_glyph, text.to_string(), g.location());
}
```

That works inside one text object. When Typst lays the mark out in a new text
object, each object's first glyph sees `previous_range == None` and gets the
whole cluster again. In PDF/UA mode `forbid_invalid_codepoints` is true, so the
same assignment happens even inside one object.

**Suggested fixes, in order.**

1. When a glyph cluster is split across text objects, emit one `/ActualText`
   across all its objects, or map only the cluster's base glyph in `/ToUnicode`
   and leave the other glyphs unmapped.
2. In `GlyphSpanner`, track the previous glyph's text range across text-object
   boundaries, not only within one run, so a split cluster gets the codepoint
   on its first glyph only.

**Ksav-side workaround (for readers of this report).** Ksav rewrites each
output PDF's ToUnicode CMaps in a post-pass: when several glyphs of one font
map to the same multi-codepoint cluster, a zero-advance glyph (a mark) loses its
mapping if a positive-advance glyph (its base) already maps that cluster. This
changes only `/ToUnicode`, never the drawn page.
