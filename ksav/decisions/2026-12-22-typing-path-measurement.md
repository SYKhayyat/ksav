# The typing path measured: a request in the engine, or the engine in the tab

**2026-12-22.** A measurement, not a migration (#238, #443). The owner's lean is
*"as much rust as possible"*; what was missing was the number that says which
of the two shapes of "the engine answers" is worth paying for, at the size a
sefer actually is. The harness is committed beside this record:
`ksav/app/tools/measure-typing-path.mjs`, `ksav/app/tools/measure-browser.mjs`
and `ksav/engine/examples/measure-typing-path.rs`. Nothing in the product's
behaviour changes here; the owner decides.

## The question, in three shapes

| shape | what it is | where it applies |
|---|---|---|
| **baseline** | today's TypeScript path: `spans.ts::scan` (incremental when it can be) and `notes.ts::notesIn` over the changed text | every build |
| **(a) request, only what changed** | the engine keeps the open document; the client sends the edit range each keystroke, the engine re-reads only the stretch that changed and answers with changed facts | browser worker, desktop IPC, plain server HTTP |
| **(b) in-process wasm, synchronously** | the wasm engine is instantiated on the page's main thread and called synchronously, `JSON.stringify` in and `JSON.parse` out, in the same turn as the keystroke | the browser build (and a desktop webview, if the shell gave up its native engine) |

The question is the one #443 states: `spans.ts` and `notes.ts` answer two
document questions synchronously on the typing path, and the wire is
asynchronous. An answer with one owner has to choose a shape: keep the core
behind a request and have the view apply changed facts (a), or put the core in
the same thread and call it like a parser (b).

## The corpus measured

Not the synthetic sefer fixture: the real documents in
`ksav/app/test/rules/corpus/`, imported to Ksav markup by `org.fromOrg` — the
same call the File ▸ Import from Org route makes.

| row | document | size | characters | notes | scan calls | sha256-12 |
|---|---|---|---|---|---|---|
| **sefer** | `biurim-tos` (587 KB Org file; the real sefer the corpus keeps as its sefer-size row) | 593,166 B | 341,403 | 358 | 1,021 | `6513c6fbdcef` |
| **larger** | `corpus-large`: every file in `test/rules/corpus` imported and joined | 1,294,255 B | 862,482 | 879 | 6,953 | `314111188323` |

The keystroke script is the same for every build and every design: twenty
printable Hebrew letters typed one after another into one line of top-level
prose near the middle of the document (the caret is chosen off the scan so no
frame, comment, raw or string covers it), starting from the original text each
round, after one warm-up round. `--steps 20 --rounds 3` was used for the run
reported below; each cell is the **median of the three round medians**, with the
range of those three medians in parentheses. **The box was not quiet while this
run was taken**: the five agents shared it, other `cargo test` / `cargo clippy`
builds were running throughout (load average 7–13 on 8 cores, measured by
`uptime`), despite the plan to wait for a quiet window. The spread columns are
there for that reason; the absolute times are inflated and a rerun on a quiet
box is owed. The comparison is still like-for-like: every row was taken in the
same window, on the same documents and edit script, with the one build exception
noted under *The engine example* below.

**The engine example** was linked with `CARGO_PROFILE_RELEASE_LTO=false` so a
recompile took four minutes instead of an hour on the shared box; the shipped
`ksav/engine` release profile is LTO `thin`, so the engine's own milliseconds
are, if anything, an upper bound. The wasm module was produced by `wasm-bindgen`
from the existing release target without `wasm-opt -O` (the production
`wasm-pack` step adds it); its 35.4 MB and its startup are therefore an upper
bound too. Desktop Tauri's IPC and WebKitGTK were not measured — the desktop row
below is the native engine's own dispatch path (the same `services::call` the
Tauri `ksav_call` command reaches), not the IPC hop.

## The numbers

### Per keystroke — today's TypeScript path

Milliseconds, median (range of the three round medians). `scan` is
`spans.ts::scan` on the new text; `notes` is `notes.ts::notesIn` on it; `both` is
the two in sequence. `incremental` is whether `spans.ts::rescan` engaged at all.

| build | document | cold scan (ms) | cold notes (ms) | scan (ms) | notes (ms) | both (ms) | incremental |
|---|---|---|---|---|---|---|---|
| Node 22 (frontend/plain-server client) | `biurim-tos` | 305 | 23 | 22.3 (21.9–24.3) | 0.90 (0.85–0.93) | 23.2 (22.7–25.4) | **no** |
| Node 22 | `corpus-large` | 153 | 7 | 74.4 (71.2–80.3) | 3.9 (3.7–4.0) | 78.5 (75.5–84.6) | **no** |
| Chromium 151 (browser / desktop webview JS) | `biurim-tos` | 84.8 | 27.8 | 28.4 (23.7–44.9) | 1.0 (1.0–1.1) | 29.1 (25.0–45.9) | **no** |
| Chromium 151 | `corpus-large` | 484.5 | 60.2 | 80.7 (77.7–164.2) | 2.8 (2.6–3.4) | 83.2 (80.5–167.6) | **no** |

The two corpus documents are the real sefer and the whole corpus joined; both
take the scanner's recovery path (`spans.ts:1877` does not store `LEX_OF` on
it, `spans.ts:2088` requires it), so `rescan` returns null and **every keystroke
is a whole-document scan**. That is the #238 shape the issue names, still
present on the real corpus after the synthetic sefer fixture stopped showing
it: the sefer fixture is balanced and resumes; `biurim-tos` is not.

### Design (a) — engine behind a request, re-reading only what changed

**The engine's own time (native Rust, `examples/measure-typing-path`):**

| document | open scan (ms) | open notes (ms) | scan edit, changed line (ms) | whole `scan` service (ms) | notes edit service (ms) |
|---|---|---|---|---|---|
| `biurim-tos` | 44.6 (33.2–64.0) | 24.7 (23.0–34.2) | **0.055 (0.047–0.058)** | 38.0 (35.7–49.1) | 6.6 (6.2–8.6) |
| `corpus-large` | 168.0 (154.0–224.6) | 74.7 (63.4–77.5) | **0.049 (0.037–0.051)** | 189.1 (173.6–192.1) | 16.2 (15.0–16.5) |

The scan prototype opened with the real `scan` service on the whole text, then
for each edit sent only the changed line to the real `scan` service and returned
the changed window's facts (164 bytes). The `--check` run compared every spliced
answer with a whole scan from scratch on every edit: **0 fallbacks and 0
mismatches on both documents**. The prototype's own splice (a JSON `Value` tree
walk) is 25 ms / 125 ms and is *not* a product cost; it exists only to hold the
check run's state, and the timed scan rows above exclude it. A real service
would hold typed scan state and return changed nodes; the client-side apply (the
analogue of `spans.ts`'s splice, measured at 0.7 ms at 634 KB in
`NOTES-PERF-FINDINGS.md` O1) is **not implemented for scan in this prototype**
and belongs in the adoption cost.

**The same engine behind the plain server's HTTP wire (loopback, keep-alive,
`tiny_http` prototype serving the same engine calls):**

| document | server boot (ms) | open scan (ms) | open notes (ms) | scan edit (ms) | notes edit (ms) |
|---|---|---|---|---|---|
| `biurim-tos` | 18.8 | 153.2 | 82.8 | **2.2 (1.8–2.2)** | 51.0 (50.0–51.3) |
| `corpus-large` | 18.8 | 365.1 | 103.7 | **2.4 (2.3–2.5)** | 27.4 (26.5–28.1) |

The HTTP scan row is the whole round trip including the client's `JSON.parse`;
the server does no splice on this path. The HTTP notes row sends the whole note
list and the Node client parses it; `biurim-tos`'s 51 ms against
`corpus-large`'s 27 ms is load and parse noise between documents, not a size
effect (its response is 2.5× smaller).

**The same thing in the browser build, through the existing worker boundary
(`postMessage`, real wasm `scan` on the changed line, real `notes` service):**

| document | worker + wasm boot (ms) | open scan (ms) | open notes (ms) | scan edit (ms) | notes edit (ms) |
|---|---|---|---|---|---|
| `biurim-tos` | 1280.2 | 325.2 | 240.4 | **2.8 (2.4–2.9)** | 17.5 (17.5–19.3) |
| `corpus-large` | 1066.0 | 479.5 | 294.5 | **3.6 (3.5–4.9)** | 45.8 (45.0–50.7) |

The worker holds the text and receives only the edit; the engine scans only the
changed line in wasm. The client's apply of changed facts is again not in the
measured path (only `JSON.parse` of the 164-byte answer is). The notes row is
again the whole-list answer plus `JSON.parse`.

**Desktop (Tauri)** is the native engine in the same process behind Tauri's
`ksav_call` IPC. The engine-side numbers are the native table above (open scan
44.6 / 168.0 ms, scan edit 0.055 / 0.049 ms, notes edit 6.6 / 16.2 ms), and its
frontend bundle is the plain dist (1.91 MB, no wasm). Tauri IPC and the
WebKitGTK webview were not measured; the IPC carries the same JSON bytes the
plain-server table lists.

### Design (b) — wasm in-process, answering synchronously

Chromium 151, main thread, `ksav_call` called synchronously with the client's
`JSON.stringify` and `JSON.parse` inside the timed region. The wasm `scan`
service as it stands is whole-document; `scanWindow` is the same real service
called on the changed line alone, i.e. the compute an incremental engine would
make available synchronously.

| document | wasm init (ms) | open scan (ms) | open notes (ms) | scan whole (ms) | scan whole, call only (ms) | scan window (ms) | notes edit (ms) |
|---|---|---|---|---|---|---|---|
| `biurim-tos` | 1510.1 | 242.2 | 157.2 | 70.3 (67.1–71.1) | 56.3 | 0.30 (0.30–0.30) | 14.2 (13.6–14.4) |
| `corpus-large` | 1288.3 | 428.5 | 404.2 | 294.4 (283.8–295.0) | 234.9 | 0.30 (0.30–0.30) | 43.4 (43.2–43.5) |

`scan whole, call only` is the wasm call alone, without the client's
`JSON.stringify`/`JSON.parse`; the difference is the serialization cost on the
main thread (14 ms / 59 ms at the two sizes). The init time is a *blocking*
main-thread initialization of the 35.4 MB module, paid on every page load; the
worker build already pays a wasm boot of ~1.1–1.3 s but off the main thread.

### Bytes moved per keystroke

| path | request bytes | response bytes | note |
|---|---:|---:|---|
| baseline TS (Node/browser) | 0 | 0 | JS heap only |
| (a) native engine scan edit | 41 | 164 | changed window facts; line window was 500 / ~340 chars |
| (a) native engine notes edit | 68 | 50,994 / 125,146 | whole note list every edit; a changed-rows answer would be **65** bytes on these prose edits |
| (a) plain server HTTP scan edit | 67 / 69 | 164 | plus HTTP headers |
| (a) plain server HTTP notes edit | 68 / 70 | 50,994 / 125,146 | plus HTTP headers |
| (a) browser worker scan edit | 41 | 164 | `postMessage` structured clone of edit + changed facts |
| (a) browser worker notes edit | 82 / 84 | 50,994 / 125,146 | whole note list through `postMessage` |
| (b) wasm sync scan whole | 597,802 / 1,312,271 | 518,436 / 2,731,904 | UTF-8 bytes across the wasm boundary, per keystroke |
| (b) wasm sync scan window | 920 / 339 | 164 | client builds window text and sends it each call |
| (b) wasm sync notes edit | 82 / 84 | 50,994 / 125,146 | whole note list |

Open/startup bytes, the same two documents: a scan open is 597,780 →
518,436 bytes (native), 597,819 → 518,436 (HTTP), 1,116,216 bytes across the
wasm boundary (browser, biurim) and 1,312,290 → 2,731,904 / 4,044,153 bytes for
`corpus-large`; a notes open is 597,798 → 50,955 (native), 597,805 → 50,955
(HTTP), 648,767 bytes across the worker boundary for `biurim-tos`. The whole
scan answer is the expensive open: 0.5 MB at 576 KiB and 2.7 MB at 1.3 MB, JSON.

### Startup cost and bundle size

| what | browser build | desktop (Tauri) bundle | plain server build |
|---|---|---|---|
| frontend dist | 37,371,613 B (JS 1,428,013 + wasm 35,454,748) | 1,910,087 B (JS 1,421,235) | 1,910,087 B (JS 1,421,235) |
| wasm module | 35,454,748 B raw / 12,478,193 B gzip | not shipped (native engine 65,003,120 B binary) | not shipped |
| cold start (first scan + notes) | 84.8 + 27.8 ms (`biurim-tos`) | same JS, plus Tauri boot (not measured) | 305 + 23 ms Node / 84.8 + 27.8 ms Chromium |
| design (a) startup | worker + wasm boot 1280 ms; open scan 325 ms, notes 240 ms | engine already in the binary; native open 44.6 / 24.7 ms | process boot 18.8 ms; open scan 153 ms, notes 83 ms |
| design (b) startup | main-thread wasm init 1,510 ms; open scan 242 ms, notes 157 ms | would require wasm in the webview (not current) | not applicable (server engine is native) |

The plain and wasm browser builds ship the same JS (~1.42 MB minified, 1.91 MB
including CSS/assets); the wasm build adds the engine module (35.4 MB raw,
12.5 MB gzip here before `wasm-opt`). Design (a) adds **zero bundle bytes** to
the plain server/desktop build and no new module to the browser build — the
worker and wasm are already there for `compile`.

## What each shape costs to adopt

### (a) engine behind a request, re-reading only what changed

- **Notes already have the engine half.** `noteindex.rs::Doc` holds the open
  document on Typst's `Source::edit` (only the reparsed root children are
  walked) and `notes` accepts `{doc, edit}`. The client half exists too:
  `indexmirror.ts` opens once, sends one edit per transaction and installs the
  engine's rows (`notes.installIndex`); `notes.ts::carryIndex` shifts the last
  answer across a keystroke until the answer lands. The note index was already
  incremental in the view too (`notes.ts::indexAfter`, P20), so moving its
  owner buys the single implementation (#443) and not a speed-up by itself.
- **The scan has no engine half yet.** `scan.rs::scan_text` re-reads the whole
  document, and `services::scan` takes only `{text}`. The prototype in
  `measure-typing-path.rs` is the smallest honest version of the missing half:
  open scans the whole text once; an edit is a line window around the caret
  scanned by the real `scan` service and spliced into the previous answer (or a
  whole scan when the window boundary is not safe). In `--check` mode every
  spliced answer is compared field for field with a whole scan from scratch, so
  its parity is asserted over the measured edits, not assumed. Making it a
  product service means either extending `scan` with the document table the
  `notes` service already has, or adding a stateful scan service beside it, and
  holding it to `scan_oracle` + an edit-independence property (a random edit
  sequence must equal a fresh scan, engine against engine).
- **The answer's shape is part of the cost.** The real `notes` service answers
  every edit with the **whole** note list (`{length, notes, reparsed}`), not
  changed rows. The measurement reports both that response and the bytes a
  changed-rows answer would send. The changed-rows shape is a protocol change in
  `noteindex.rs::Doc::answer` and `indexmirror.ts`, and it is the difference
  between paying for a note list per keystroke and paying for a note.
- **The view still holds the synchronous answer.** Going through a request
  (worker, IPC or HTTP) is asynchronous; the editor's same-frame callers
  (`structureNear`, the panes, lints, `notesIn`) need the engine's answer cached
  and shifted/spliced (the `indexmirror` pattern). That is the part design (a)
  needs from the view, and it is the reason #443 says a cache of the core's
  answer must not become a second implementation.

### (b) in-process wasm, answering synchronously

- **The module is already shipped to the browser build** (for `compile`), but
  it is instantiated in a worker today. Calling it on the main thread means the
  36 MB wasm module is fetched, compiled and instantiated on the main thread at
  startup, and every keystroke pays the synchronous call, the `JSON.stringify`
  of its request and the `JSON.parse` of its answer on that same thread. The
  measurement reports the init time and the per-keystroke total with that JSON
  work included.
- **The `scan` service is whole-document today.** Called synchronously as it
  stands, design (b) pays a whole-document scan per keystroke; the changed-line
  compute was also measured (the scan service on the changed line alone) to
  show what the incremental engine work would have to be before (b) is
  competitive. That incremental work is the same Rust work design (a) needs.
- **The plain server and desktop builds do not get this for free.** Their
  frontend bundles tree-shake the wasm module out today; design (b) there would
  either add the multi-megabyte wasm download to a server-served page (when the
  engine is already in the server process) or replace the desktop shell's
  native engine with wasm in its webview. The desktop shell's current shape is
  the engine in its own process behind Tauri's `ksav_call` IPC, which is
  design (a)'s transport.

## The owner's decision

**Recommendation: design (a), for the scan, and design (a) with a changed-rows
answer if the note index is to have one owner; not design (b) as the general
shape.**

1. **Move the scan into the engine as an incremental service behind the
   existing request boundary (worker / Tauri IPC / HTTP).** On the real corpus
   the TypeScript scanner does not resume at all — both documents take the
   recovery path and pay a whole-document scan every keystroke: 22–81 ms per
   keystroke. The engine scanning only the changed line is **0.05–0.06 ms** of
   engine time (native) and **0.2–0.3 ms** of wasm time; the measured worker
   round trip is **2.8–3.6 ms** off the main thread and the loopback HTTP round
   trip is **2.2–2.4 ms**. That is the one part of #238/#443 where moving the
   owner to Rust is also the performance fix, and it keeps the synchronous view
   fed by a cache of the core's answer (the `indexmirror` pattern) rather than
   by a second lexer. The adoption work is the stateful scan service (the
   prototype here: window scan + splice, 0 parity failures over the measured
   edits) and the client's changed-facts apply; the existing `spans.ts` splice
   is the size of that piece (0.7 ms at 634 KB by the prior measurement), still
   under the 2.8 ms round trip and 20× under the current whole scan.

2. **Keep the answer off the main thread; do not adopt design (b) as the
   general shape.** In-process wasm answering synchronously costs a 1.3–1.5 s
   main-thread initialization and blocks it on every call; the whole `scan`
   service synchronously is 70 / 294 ms per keystroke, and even the changed-line
   compute (0.3 ms) leaves the client's `JSON.stringify` / `JSON.parse` and the
   wasm boundary copy on the main thread. The worker already has the wasm module
   loaded off the main thread in the browser build; the desktop already has the
   native engine in process behind IPC. Design (b) only becomes interesting if
   a synchronous answer is required *and* the incremental scan exists, and even
   then it trades 2–3 ms of async worker latency for main-thread blocking and a
   module that must be instantiated on the UI thread.

3. **The notes service as it stands is not the shape to move the note index
   into.** `notes` is genuinely incremental in the engine (`noteindex.rs::Doc`
   holds the document; `edit` re-walks the reparsed root children), but its
   answer is the **whole** note list: 51 KB / 125 KB per keystroke, 14–46 ms in
   the browser worker and 27–51 ms over HTTP (with the client's `JSON.parse`),
   against **1.0–3.9 ms** for today's incremental TS index on the same
   documents. A changed-rows answer is 65 bytes on these prose edits (the
   prototype computes the diff; the engine still computes the whole list today).
   So if #443 is to give notes one owner, the engine's answer must become
   changed rows (and the client applies them as `indexmirror.ts` already installs
   whole answers), sent through (a); otherwise the engine half is slower than
   the view half it replaces.

4. **What it costs to adopt.** Scan: one stateful engine service or a `{doc,
   edit}` form of `scan`, the incremental splice held by parity tests (engine
   against a fresh scan after random edits, plus the existing `scan_oracle`),
   and a scan mirror in the view so same-frame callers keep reading a cache.
   Notes: change `noteindex.rs::Doc::answer`/`notes_request` and
   `indexmirror.ts` to changed rows. Nothing new in the bundle: plain
   server/desktop dist stays 1.91 MB, the browser dist already ships the 35.4 MB
   wasm module for `compile`, and the engine binary is 65 MB either way. The
   open answer is the remaining cost: a full scan answer is 0.5–2.7 MB of JSON
   and a full note list 51–125 KB; a real service should send a compact initial
   answer or let the client keep its own scan and ask for changed facts only.
