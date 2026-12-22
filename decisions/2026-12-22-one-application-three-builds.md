# One application, three builds — and semantic search across the whole search

Proposal, 22 December 2026. **Not a decision yet**: written to be argued with
and then answered, in the owner's words, the way the other records here were.
It reopens one sentence of Girsa's `spec.md` §12 (*"three repos … both apps
stay standalone"*) and borrows its frontend model from
[`2026-11-23-frontends-are-views-in-boxes.md`](2026-11-23-frontends-are-views-in-boxes.md).
Nothing in this tree changes because of it.

Two proposals in one, because the second is much cheaper if the first is yes:

1. **One application, three builds.** One workspace and one shell model, built
   three ways: **both** (the library and the pen in one window), **Girsa only**,
   and **Ksav only**. Not everyone who wants Ksav wants a Torah library, and not
   everyone who wants Girsa writes seforim — so none of the three builds may
   make the other side a requirement.
2. **Semantic search across the whole search, in both applications.** Today the
   semantic lane is one column in Girsa, off by default and bolted beside the
   literal results. If the two applications are one shell, one model, one vector
   store and one coverage sentence can serve every search box in all three
   builds — and the lane stops being a Girsa feature and becomes a way search
   works everywhere, still labelled adjacent and still stating what it cannot
   see.

---

## 1 · What is already one thing

The duplication is in the **shells**, not in the engines. Everything below is
true today, from the source:

| | where |
|---|---|
| **The format.** A Girsa writing buffer is a `.ksav` file in the reader's own layer (`personal/ksav/<name>.ksav`), written by `girsa_ksav` — the crate Ksav compiles — and Ksav opens `.ksav` files. | `crates/girsa-desk/src/buffer.rs`, `ksav/app/src/files.ts` |
| **The contracts.** The Source Packet, refs, Hebrew word boundaries, citation formatting, the markup writer and the loopback protocol live in the shared `sefer-crates` repo, pinned by rev in both manifests. | `ksav/engine/Cargo.toml`, `ksav/app/src-tauri/Cargo.toml`, `Girsa/Cargo.toml` |
| **The findings find each other.** Girsa's *where did I use this* already finds a document written in the real Ksav, not only its own drawer's buffers. | `crates/girsa-desk/src/citing.rs` |
| **The frontend model.** Ksav has decided that an editing surface is **views (scope × mode) in boxes**, linked and layered, all registered through one registry (Emacs's buffers / windows / modes). Girsa's tabs, split panes and docked panels are the same furniture under other names. | [`2026-11-23-frontends-are-views-in-boxes.md`](2026-11-23-frontends-are-views-in-boxes.md), [`../FRONTENDS.md`](../FRONTENDS.md) |
| **The sentence both READMEs repeat.** "Girsa is the library; Ksav is the pen. They are two applications and one product." | `../docs/girsa.md`, `../ksav/README.md` |

The engines are already fenced apart on purpose: Girsa's corpus, search, link,
note, fix and lane crates on one side; Ksav's Typst engine on the other; only
the contract crates in both. That is the shape a three-build tree wants, and it
exists already.

## 2 · What the split costs today

The price of two processes is a whole vocabulary that exists only to make two
programs find each other (`../docs/girsa.md`):

- **The loopback desk** — token, endpoint file, `/insert`, an inbox, `/inbox`
  that must be a POST because a GET can be drained by an `<img>` tag on any page
  the writer has open.
- **A native clipboard format**, written and read in Rust on both sides because
  a webview can only speak Chromium's web custom format.
- **`ksav://` deep links** — scheme claimed once, a running receiver, an NSIS
  uninstall hook, and the failure where a second Ksav starts, takes the
  pairing, and every later send goes to a window nobody is typing in.
- **Presence** — asked at boot and at send, because a timer was polling five
  seconds apart and nobody noticed the other direction never polled at all.
- **Six services over the wire** — `inbox`, `mekoros`, `linkify`, `refresh`,
  `clipboard-source`, `saved-here` — each with a client, a registry row, a query
  type, a response type and wire tests, and each with a documented history of
  being generated on both sides and called from neither.

Add the shell furniture written twice: tabs, split panes, docked panels, a
command palette, keymap tables, settings, Hebrew/English interface strings, file
dialogs, save and dirty handling, licence notices. Measured today:

| | Girsa | Ksav |
|---|---|---|
| Rust crates / engine | ~141,000 lines across the workspace | ~36,000 lines of engine |
| Tauri shell | ~11,000 lines, **161** commands | ~3,100 lines, one service registry |
| Frontend | ~27,000 lines, ~50 modules, no framework | ~77,000 lines, 190 modules, CodeMirror |
| Delivery | desktop | desktop, `serve`, wasm in the browser, `serve` embedding the UI |

The wasm build is real and stays: the whole engine compiles to WebAssembly, one
export `ksav_call`, no file system, about a 28 MB chunk (~11 MB gzipped) per
`../ksav/README.md`.

## 3 · The shape: one tree, three builds

**One workspace, one shell kernel, three front-door builds** — not three forks:

- **`both`** — one desktop window. Links both engines into one process. The
  library and the writing are buffers in the same shell: a **source buffer** is
  a view onto the corpus, a **text buffer** is a `.ksav` document. Sending a
  source into a document is a function call, not a loopback POST.
- **`girsa-only`** — the library as it ships today. Must not compile Typst, the
  bundled fonts, or the writing frontend. No shelf is downloaded with any build;
  the corpus is the separate download it already is.
- **`ksav-only`** — the pen as it ships today. Must not compile tantivy, candle,
  the corpus crates or any Girsa frontend. Its browser/wasm build is this build's
  web target and can never contain Girsa code.

### Buffers, in Ksav's own decided model

The frontends decision already says what a box shows is **scope × mode**. A
source buffer is not a second kind of window; it is one more scope:

```text
text buffer    scope = { doc: <document>, part: "body" | "notes" | "file", … }
source buffer  scope = { library: <ref or range> }      mode = reading
```

Boxes, links (`scroll` / `aligned`), layers and the one command and key registry
then apply to both without a second layout tree. That is what "you can open
different buffers — source ones or text ones" means in this codebase's own
vocabulary.

The two buffer kinds are not the same object underneath, and the shell should
say so rather than pretend:

| | source buffer | text buffer |
|---|---|---|
| what it is | a window onto a corpus that is gigabytes on disk (a sefer is rendered a few hundred lines at a time) | a `.ksav` file held in memory |
| state | place in the sefer, marks, overlays, corrections, links; **no** dirty flag, no save, no undo | dirty flag, undo history, compile cache, spell check, preview |
| identity | permanent segment ids | a file path |
| owner | Girsa's reading workspace | Ksav's document model |

That asymmetry is an editor beside a read-only preview, not an impossibility.

### What has to stay true — the fences

Each of these is a testable claim in the style this repository already writes:

- `girsa-only`'s dependency tree contains no `typst`/engine crate and no font
  asset; `ksav-only`'s contains no `girsa-corpus`, `girsa-search`, `girsa-lane`
  or `girsa-link`.
- The wasm build imports nothing that reads a file system or names Girsa.
- The combined window with no corpus installed opens, writes and compiles; the
  source buffer says there is no library yet and how to get one. (Girsa's
  installer already carries no library.)
- Absence is a named state, not a dead button — the discipline
  `ModelError::NotConfigured` and Ksav's browser refusals already keep.

### What the merge changes, and what it does not

- **In the `both` build:** the desk, the inbox, the token, the endpoint file, the
  native clipboard format, the deep link, the presence check and the six-service
  wire become ordinary calls inside one process. `refresh`, `linkify`,
  `mekoros`, `saved-here` and *where did I use this* stop being a contract
  between two repositories.
- **In the two single builds:** the loopback and the deep link still have to
  exist if someone installs `girsa-only` beside `ksav-only` and expects *send to
  Ksav* to work. That is a question for the owner (Q2 below), not something this
  proposal decides; deleting the seam outright would be a different proposal.
- **The standalone property survives as the builds.** A writer who installs
  Ksav alone gets Ksav alone; a learner who installs Girsa alone gets Girsa
  alone.
- **What the split is doing that a merge must not lose:** the crate boundary
  forced every shared type to be documented and tested as though a stranger would
  read it. That is worth keeping inside one tree — the crates and their tests do
  not need to dissolve into one blob just because the binaries share a parent.

### Cost, and what has to happen first

- **The merge is a frontend project, not a Rust project.** Linking both engines
  into one shell is additive; unifying two shells of ~27,000 and ~77,000 lines
  with opposite bets (Rust-owned layout and vanilla DOM vs CodeMirror and a
  data-driven word-processor ribbon) is not.
- **Girsa's shell migration comes first-ish.** Girsa's 161 Tauri commands and
  hand-mirrored TypeScript interfaces would need to reach a registry dispatch
  shape like Ksav's before one shell kernel can own both — the audit wave already
  wrote that down and deferred it for the reason stated there.
- **CI multiplies**: three desktop flavours on three systems, plus Ksav's wasm
  build, plus Girsa's CLI binaries. A matrix, not a new pipeline.

## 4 · Semantic search across the whole search

### Where it stands today

**Girsa has an embedding lane and has measured it** (`spec.md` §9.9,
`BUILDER.md` W30, `crates/girsa-lane`):

- A side-loaded BERT — measured against BEREL 3.0 (Apache-2.0, 738 MB), read
  from a folder the reader points at; nothing vendored; a fetch button that is
  off until turned on and pressed. No model is a named state, said out loud.
- Vectors in `personal/lane/<slug>/vectors.bin`, append-only, header records
  which model made them; 768 floats ≈ 3 KB each; above 4,000 vectors a query
  ranks a shortlist by a 32-byte signature instead of reading all ~15 GB, and
  the answer says it was a shortlist.
- Off by default; never a rung on the relaxation ladder; always a separate
  **adjacent** column, never blended with literal hits; always carries its
  coverage sentence; also exposed as the MCP `adjacent` tool.
- Measured: 4.5 segments/second on one CPU (about thirteen days for all
  5,000,545 segments — which is why the reader chooses what to embed). A
  half-remembered **statement** lands in the top 16 of 240 every time and first
  eight times in ten; a **question** about a passage lands one time in five,
  because BEREL is a masked-language model and not a sentence encoder.

**Ksav has no embeddings at all.** Its search today is:

- **find in the open document** (`ksav/app/src/find.ts`) with scope source /
  preview / both, where preview reads the printed text off the laid-out pages;
- a static catalogue of sefer names for citation autocomplete and the auto
  מפתח מקורות (`ksav/engine/src/sefarim.rs`);
- spelling lexicons;
- and across a library only what the loopback answers when Girsa is running
  (`mekoros`, `linkify`, `refresh`) — which in the wasm build refuses with a
  sentence.

There is **no search across the writer's own documents** today. That is the
plain gap and it does not need a model: `.ksav` files are text, and the writer's
document library is small compared with a corpus.

### What "semantic for the whole search" could mean

Three separable ideas, in the order they get cheaper to trust:

1. **Full-text search across your own documents** in Ksav — literal, offline,
   no model. Should exist regardless of everything else here.
2. **Semantic recall everywhere there is a search box**, not only as a Girsa
   search column. Same rules the lane already keeps — a distinct labelled
   result class, coverage always stated, off by default, side-loaded model — but
   available to Ksav's searches too: *find in my documents*, *find the mekor*,
   *where is this phrase from*. In Ksav, the query shape has to follow the
   measurement: ask for a line as you remember it, not a question, and say so in
   the placeholder.
3. **One index over corpus, personal layer and writing.** When the two
   applications are one shell, the writer's own documents are already `.ksav`
   files in the same personal root Girsa reads; one vector store can cover the
   shelf, the notes, and what the reader wrote, with one coverage sentence that
   says which of those is embedded and which is not. *"Does anything I wrote
   touch this sugya?"* becomes the same query as *"who quotes this Rishon?"* —
   which `spec.md` §11 already promised for notes, extended to documents.

### Why the merge decides how much of this is one thing

If there is one application, this is one lane: one model directory, one vector
store, one coverage composer (`girsa-nearby`'s `Unseen`), one wording for
*adjacent*, one `adjacent` surface for the CLI, MCP and both windows. The
`both` build embeds whatever the reader chose; Ksav's text buffers are a scope
over the same store; a Ksav-only build links no candle and no BERT, and the
search surfaces show the same named absence they show today for any Girsa
service.

If they stay two applications, the lane still can be shared — but as another
typed service over the loopback, which is the thing this proposal is arguing
costs more than it earns.

**Open questions, not answered here:** does a semantic result stay a separate
column in Ksav too, or may a single result list carry an explicitly labelled
adjacent group? Does the reader's own prose get embedded by default, by explicit
choice like the corpus, or never without asking (the corpus rule says *you
choose what is embedded* — a writer's private notes should inherit at least that
much caution)? Does the model stay side-loaded in the combined build, or does
one installer offer to carry it? And what does the wasm build say about
semantics — presumably the same sentence it says about Girsa today.

---

## 5 · The questions this needs answered

| | Question |
|---|---|
| **Q1** | Is the combined window the buffers model from §3 — source buffers and text buffers in one box/split/layer shell? Or something smaller first (one does not have to merge the ribbons to link the engines)? |
| **Q2** | Do `girsa-only` and `ksav-only` installed side by side keep talking over the loopback and the deep link? Keeping it preserves the current workflow; dropping it deletes the seam code and makes the combined build the only way to send a source. |
| **Q3** | Where does the tree live — Ksav absorbing Girsa, a new repo, or one of the existing ones growing a workspace? And what happens to `sefer-crates`: crates inside the merged tree (the 9 August audit argued this is the shape to move toward), or still a third repo? |
| **Q4** | One product identity for the combined build, and the two single builds keep their current names? |
| **Q5** | Semantic search: a mode of every search box, or a separate labelled class of result everywhere? (The lane's decisions today say *separate and adjacent*, never blended; is that still right when it is the whole search?) |
| **Q6** | Does Ksav's own writing get embedded — by explicit choice, or by default within the reader's personal layer? |
| **Q7** | Release trains: does one tree mean one version and one installer, or three builds with two cadences? |

## 6 · What this proposal does not do

- It does not touch code, crate lists, the two shell manifests or any CI job.
- It does not reopen any decision already made about the semantic lane's
  behaviour (off by default, side-loaded, adjacent always, coverage always,
  never a rung on the ladder, never a paskener). It asks whether the lane should
  be **everywhere search is**, not whether it should stop being honest.
- It does not decide that Ksav embeds its own documents; it says the question is
  worth asking because the documents already live where Girsa's own layer lives.
- It does not promise a date. The honest first step, if Q1 is yes, is the one
  the audit named: make Girsa's shell dispatch a mirror trustworthy enough to
  unify, and write the build-isolation fences before merging anything.

---

## 7 · Answers (owner, 22 December 2026)

- **Q1 — how far.** The full merge, on a separate branch, bit by bit. Claude is
  the gate: it verifies each step works before it goes in. Some UI will have to
  change; **ask the owner when we get there.** Why: a Girsa buffer and a Ksav
  buffer side by side are useful, and the same problems (window management,
  scrolling) keep being solved twice.
- **Q2 — the seam.** Scrap the loopback and the deep link between the single
  builds; whoever wants both installs the combined one. Delete it last, once
  sending works inside the combined app.
- **Q3 — where.** One new repo, taking all three in with their history;
  `sefer-crates` becomes folders inside it. The old repos stay until it works.
- **Q4 — name.** Decide later.
- **Q5 — semantic search.** Everywhere. Every search offers regular, semantic or
  hybrid; in hybrid the two kinds of result stay separate.
- **Q6 — the writer's own text.** Embedded only when chosen, with a setting that
  turns on doing it automatically for everything written.
- **Q7 — releases.** One version for all three builds.
