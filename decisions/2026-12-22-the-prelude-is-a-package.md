# The prelude is a package

On 2026-12-01 the lamdan design audit of Ksav read `typst/ksav.typ` and saw
10.6k lines **concatenated** in front of every document, with no name, no
version, and no existence outside a Ksav compile (#306). Half of that reading
was already history by the time the issue was worked: #23 had turned the
concatenation into a file and an `#import` line, so a span carries which file it
came from and the offset arithmetic is gone. What was left was the name — and
the audit is right that a language with no name of its own cannot be imported,
versioned, or used from plain Typst.

## Decided

- **The prelude is the Typst package `@ksav/he`, at version 1.0.0**, served from
  the engine's virtual file system. `PreludePackage`
  (`engine/src/lang/prelude.rs`) answers the two files Typst asks for when it
  resolves `#import "@ksav/he:1.0.0"` — the manifest `typst.toml` and the
  entrypoint `ksav.typ` — from the one parse this process already made. A
  compiled document now opens with that import line and nothing else.

- **The version is the language's own, not the editor's.** It moves when a
  command's meaning or signature changes. The name, the version and the manifest
  are built from the same three constants, so the import line and the manifest
  cannot claim different versions.

- **The resolver serves only that spec, and only those two files.** Anything else
  is *not found*, so the chain falls through to the bundled `@preview` and
  `@local` roots as it did before and a package on disk can never shadow the
  language. `bundled_packages` lists `@ksav/he:1.0.0` with the others, because
  it is importable and a writer who mistypes it should be shown it.

- **The compact export keeps importing the sibling file.** `@ksav/he` is served
  by this engine; a writer's own Typst has no such package installed, and an
  exported document that imports it is a document that does not compile until
  they install one. The pair — a `.typ` with `#import "ksav.typ": *` and
  `ksav.typ` beside it — is whole in a folder on somebody else's machine, which
  is what #130 asked for. So there are two import lines on purpose: one for a
  compile, one for an export.

- **Both arrangements are served, and the corpus is compiled through both.**
  The issue asked for the package "next to the concatenation behind a flag,
  and the corpus through both". The concatenation is gone, so the two are the
  package (`@ksav/he:1.0.0`) and the sibling file (`ksav.typ`), both answered by
  the same engine; the fence is a corpus of documents — and of documents that
  break — compiled through each, asserting the same pages, the same words and
  the same diagnostics. Mutating `prelude_for` to recognise only the package's
  entrypoint turns it red on the first broken document.

## Not decided here

- Publishing `@ksav/he` to a package registry, or shipping it as a directory a
  writer installs, so plain Typst outside Ksav can import it. The engine serves
  it; nothing distributes it. That is a release decision for the owner.
