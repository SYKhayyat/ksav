// ---------------------------------------------------------------- notes chooser
//
// One pick: where should the note print. `channels.ts` holds the six
// destinations and what each writes; `panelviews.notesPanel` asks the question;
// this connects the two and performs the answer.
//
// This file refuses to answer for: what one pick *writes* (`channels.ts` —
// `applyPick` is the one string in / one string out seam), and where a note's
// prose is *filed* when a pick sends it to a companion document — the errand
// runs here, but the library read and write behind it is `docs.ts`'s.

import * as panelviews from "./panelviews";
import * as runtime from "./runtime";
import { editDoc, setStatus, closeMenus } from "./runtime";
import { openPanel, closePanel } from "./panels";
import { t, tf } from "./i18n";
import { dirLang } from "./insertion";
import { applyPick, noteDepthAt, noteMarker, preparePick } from "./notes";
import { headings } from "./headings";
import { docTextOf, scan as scanSpans } from "./spans";
import { wordsOf } from "./words";
import { setSafeSvg } from "./svgsafe";
import { docConfig } from "./settings";
import { settings } from "./settings";
import {
  DEFAULT_CHANNEL,
  PRESETS,
  caveatsFor,
  presetOf,
  regionsIn,
  samePick,
  seriesOf,
  setDeclaredArgs,
  type NotePick,
} from "./channels";
import { BODY_HOMES, defersBody, type BodyHome, type Errand } from "./deferred";
import * as docs from "./docs";
import { el } from "./dom";
import { scheduleCompile } from "./compile";
import { contextOf } from "./boxlayers";
import { followIntoNote, setNoteBack } from "./notenav";
import * as panes from "./panes";
import * as panestate from "./panestate";
import { voidAction } from "./asyncaction";
export function openNotesChooser() {
  closeMenus();
  openPanel("notes-chooser");
}

function closeNotesChooser() {
  closePanel("notes-chooser");
}

/**
 * Where the prose of a new note is written in the *file*.
 *
 * A separate question from where it prints, and deliberately not asked in the
 * chooser: the page is byte-identical whichever answer it gets, so it is a
 * preference about reading the source and it lives with the other document
 * preferences. See `deferred.BODY_HOMES`.
 *
 * Persisted, not session-scoped: somebody who writes their note bodies at the
 * end of the file writes *every* note that way, and having to re-answer after
 * each reload is how an answer stops being believed.
 */
export function bodyHome(): BodyHome {
  const held = settings.noteBodyHome;
  if (held && (BODY_HOMES as readonly string[]).includes(held)) return held;
  // The old boolean, still honoured. `deferNoteBodies` was this preference when
  // it had two answers, and a writer who set it does not have to set it again.
  return settings.deferNoteBodies === true ? "file" : "inline";
}

/**
 * Where *this* note's prose goes — the per-destination override, falling back to
 * the document-wide answer.
 *
 * This is what lets footnotes stay in the sentence while the haaros at the back
 * collect into a block at the end of the source: each kind reads the way the
 * writer thinks of it.
 */
function bodyHomeFor(pick: NotePick): BodyHome {
  const per = settings.noteBodyPlacement?.[pick.dest];
  if (per && (BODY_HOMES as readonly string[]).includes(per)) return per;
  return bodyHome();
}

/**
 * The box whose scope takes notes at this depth (1 for notes on the body).
 *
 * A box below level 2 is a caret-anchored one (`under: "caret"`, depth 1):
 * the derived window makes one box per nesting level and every level past the
 * second follows the caret of the box above it. Before #484 this search only
 * compared the absolute `depth` number, so it never saw those boxes and a note
 * added inside a level-3 note opened a duplicate box — every new note past
 * level 2 added another box for the same level. The box the note was written
 * from is the leader of the one that takes the new note, so that is the match.
 */
function boxForDepth(depth: number, series: string, origin: string | null = null): panes.Leaf | undefined {
  return panes.leaves(panestate.paneTree).find((l) => {
    const s = l.view.scope;
    if (s.part !== "notes") return false;
    if (l.view.mode === "preview") return false;
    if (s.series && !s.series.includes(series)) return false;
    if ((s.under ?? "all") === "caret") {
      return origin !== null && l.link.mode !== "unlinked" && l.link.leader === origin;
    }
    if ((s.under ?? "all") !== "all") return false;
    const [lo, hi] =
      s.depth === undefined ? [1, Infinity] : typeof s.depth === "number" ? [s.depth, s.depth] : s.depth;
    return depth >= lo && depth <= hi;
  });
}

/** The series a note's own marker names, read from the pure command rules. */
function seriesOfMarker(marker: string): string {
  const node = scanSpans(marker).nodes.find((n) => n.hash && n.from === 0);
  if (!node) return DEFAULT_CHANNEL;
  const args = node.args ? marker.slice(node.args.from, node.args.to) : "";
  return seriesOf(node.name, args);
}

/** Open the box a new note needs when the window has none for it yet. */
function openBoxFor(depth: number, series: string): panes.Leaf {
  const tree = panestate.paneTree;
  const leaves = panes.leaves(tree);
  const body = leaves.find((l) => l.view.scope.part === "body" && l.view.mode !== "preview");
  const at = body ?? leaves[0];
  const scope =
    depth > 1 ? { part: "notes" as const, depth } : { part: "notes" as const, series: [series], depth: 1 };
  const fresh = panes.leaf({ scope, mode: "writer" }, null, body ? { link: { leader: body.id, mode: "scroll" } } : {});
  panestate.setTree(panes.split(tree, at.id, "row", fresh));
  return fresh;
}

/**
 * Write a note into the document. The only place that does.
 *
 * Reached from the chooser, from `insertSnippet` (and therefore from the
 * toolbar, the palette, the Insert menu and every key binding), and from the
 * right-click menu on an existing note. One producer means the scaffolding and
 * the source-position preference cannot be honoured in one surface and forgotten
 * in three — which is exactly what happened, and what `channels.test.mjs` and
 * `notecommands.test.mjs` now hold between them.
 */
export async function applyNotePick(
  pick: NotePick,
  sel: { to?: number; text?: string; marker?: string } = {},
  preset: string | null = null,
) {
  const home = bodyHomeFor(pick);
  // The marker is written now, not after a round trip. The writer presses the
  // footnote key and types: an answer awaited before the marker went in let the
  // first keystrokes land in the prose (and the insertion be dropped when they
  // changed the text it was asked about). `applyPick` builds the marker from
  // the pure rule and the shelf, both of which answer synchronously.
  const from = runtime.view.state.selection.main.from;
  const doc = docTextOf(runtime.view.state.doc);
  // How deep this note sits, read before the edit from the enclosing notes the
  // index knows: it is what picks the box whose scope takes the new note.
  const depth = noteDepthAt(doc, from);
  const markerText = noteMarker(doc, from, pick, sel, defersBody(home));
  const series = seriesOfMarker(markerText);
  // The filing has to know about the blocks, or the option is true only until
  // the writer adds a note. See `neighbours` in `deferred.ts`.
  const grouped = settings.deferGrouped === true;
  const chosen = preset ? presetOf(preset) : null;
  // Filing at the end of the section is the engine's `headingedit headings`
  // answer (#444), and it is asked about the text with the marker already in
  // it — the same shelf key `headings()` reads, so the synchronous filing sees
  // the answer rather than its conservative "no headings" fallback.
  let heads: ReturnType<typeof headings> | null = null;
  if (home === "section") {
    const prepared = preparePick(doc, from, pick, defersBody(home), sel, dirLang(), chosen);
    heads = headings(prepared.text);
  }
  const { text, caret, errand } = applyPick(
    doc,
    from,
    pick,
    defersBody(home),
    sel,
    dirLang(),
    grouped,
    chosen,
    home,
    heads,
  );
  const origin = runtime.view;
  const originBox = contextOf(origin).box;
  editDoc(text, caret);
  // A body filed in a companion document. `applyPick` is one string in and one
  // string out by design, so it hands the write back rather than reaching into
  // the library itself — and this is the only place that runs it.
  if (errand) void runErrand(errand);
  scheduleCompile();
  // The caret lands inside the note's brackets, but a note reached from the
  // toolbar (†) or the chooser modal leaves focus on the button that was
  // clicked, so the writer's next keystroke goes nowhere until they click back
  // in. Return the focus to where the caret already is.
  runtime.view.focus();
  // And then to the box that shows it — now, not after the engine says which
  // note it is. A writer's next keystroke arrives before that answer does, and
  // in the body box a caret inside a marker types *after* the marker, outside
  // the note. The box is picked by the scope the new note belongs to (its
  // depth); the pending list lets the caret stand at the position the edit
  // left until the note index catches up.
  // The box the note was written from, read before focus moves: Esc returns
  // to the marker there, and `followIntoNote` only records that return when it
  // is told the origin is the other box. Passing the notes box it had just
  // focused made `origin === into` and left Esc with nowhere to go.
  // A plain source box shows the note as the source text it is: there is
  // nothing hidden there, and routing to a notes box would open a box nobody
  // asked for and take the caret out of the sefer being edited. Only a box
  // that draws notes as markers (a writer body or preview) needs the note's
  // own box.
  const originLeaf = originBox ? panes.find(panestate.paneTree, originBox) : undefined;
  const sourceShows = !!originLeaf && originLeaf.view.mode !== "preview" &&
    (originLeaf.view.scope.part === "file" || originLeaf.view.mode === "source");
  const box = sourceShows
    ? originLeaf
    : (boxForDepth(depth + 1, series, originBox) ?? openBoxFor(depth + 1, series));
  // A caret-anchored box shows the children of the note its leader's caret is
  // in. The edit left that leader's caret inside the new note, which would make
  // its own box ask for the level below it; put the leader back in the parent
  // note (just before the marker) so the box that takes the new note shows it.
  if ((box.view.scope.under ?? "all") === "caret" && box.link.mode !== "unlinked" && box.link.leader) {
    const leader = panestate.paneViewOf(box.link.leader);
    if (leader) leader.dispatch({ selection: { anchor: Math.min(from, leader.state.doc.length) } });
  }
  const target = panestate.paneViewOf(box.id);
  if (target) {
    target.dispatch({ selection: { anchor: Math.min(caret, target.state.doc.length) }, scrollIntoView: true });
    target.focus();
    panestate.setActivePane(box.id);
  }
  // The way back for Esc, recorded now: the engine's `noteFlow` answer that
  // `followIntoNote` waits for can arrive after the writer has already pressed
  // Esc. A deferred note's marker is not at the selection, so it keeps the
  // follow-up's own answer.
  if (!defersBody(home) && box.id !== originBox) setNoteBack(originBox, box.id, from, from + markerText.length);
  // …and then the follow-up, when the one it was typed in does not show it.
  void followIntoNote(originBox, origin);
}

/**
 * Append a note body to the document it was filed in, making that document if
 * the sefer has not got one yet.
 *
 * The fourth of thing one's homes, and the half that could not live in
 * `deferred.ts`: writing into another document is a library operation and that
 * module is pure. The marker and the `#כלול` line went into this file already;
 * this is the prose arriving where the line points.
 *
 * Reported either way. A body that quietly failed to be written is the marker
 * with no note behind it that this whole home was held back to avoid.
 */
async function runErrand(errand: Errand): Promise<void> {
  try {
    const found = docs.library().find((e) => e.title === errand.file);
    if (found) {
      // In the store, in one transaction, so a save of the companion landing at
      // the same moment cannot overwrite the paragraph with the older body it
      // read before the append — nor the append be written over it.
      const appended = await docs.appendToBody(found.id, errand.entry);
      if (!appended) {
        // A companion whose text is its file (or a record that is not there any
        // more): read it, append, write it the way that document is written.
        const doc = await docs.getDoc(found.id);
        if (!doc) throw new Error("the companion is in the index and not in the store");
        const body = doc.body.replace(/\s*$/u, "") + "\n" + errand.entry + "\n";
        await docs.putDoc({ ...doc, body });
      }
    } else {
      await docs.createDoc(errand.file, errand.entry + "\n");
    }
    setStatus(tf("noteBodyFiledIn", errand.file), "ok");
  } catch (e) {
    setStatus(tf("noteBodyNotFiled", errand.file, String(e)), "warn");
  }
}

/**
 * A real page, set from the writer's own text, in place of an ASCII sketch.
 *
 * Four rows of `▤` cannot say whether the block lands at the foot of the page or
 * where the prose happens to stop — which is precisely the distinction the
 * writer is being asked to make. So the pick compiles: the opening of the
 * document in hand, with two notes sent to that destination, and the first page
 * shown at thumbnail size. Only the picked one, because six compiles to open a
 * modal is not a preview, it is a stall.
 */
async function fillNotePreview(host: HTMLElement, pick: NotePick) {
  const backend = runtime.backend;
  if (!backend) return;
  // The writer's own words, with the markup taken out. Slicing raw source at 700
  // characters lands in the middle of a bracket about as often as not, and a
  // preview that silently never appears because the excerpt would not compile is
  // worse than an honest sketch. So: the engine's words of the document, kept to
  // the opening. Asked on opening the chooser, not on a keystroke.
  const own = (await wordsOf(docTextOf(runtime.view.state.doc))).slice(0, 700);
  const filler = Array.from({ length: 18 }, (_, i) => t("notePreviewLine") + " " + (i + 1)).join(
    "\n\n",
  );
  const base = own.length > 120 ? own : filler;
  let src = base;
  // Two notes, back to front so that an earlier insertion cannot move a later
  // one's offset — enough to show the block growing rather than a single entry.
  const bodies = [t("notePreviewNoteA"), t("notePreviewNoteB")];
  for (let i = bodies.length - 1; i >= 0; i--) {
    const at = Math.floor((base.length * (i + 1)) / (bodies.length + 1));
    const r = applyPick(src, at, pick, false, {}, dirLang(), false, presetOf(notesPreset ?? ""));
    src = r.text.slice(0, r.caret) + bodies[i] + r.text.slice(r.caret);
  }
  const res = await backend.compile(src, { ...docConfig(), paper: "a5" }).catch(() => null);
  const svg = res?.pages_svg?.[0];
  if (!svg) return;
  // Through the allow-list, not `innerHTML`: this panel renders engine output in
  // the serve origin, and a string assigned to `innerHTML` is parsed as markup
  // there. See `svgsafe.ts` — and the measurement in it, which is why this is
  // hardening rather than the close of a live hole.
  setSafeSvg(host, svg);
  host.classList.add("ready");
}

/**
 * The pick in hand, held here because the panel is redrawn whole.
 *
 * One object and not two answers, because there is one question now: a
 * destination, and for one of the six the region under it. `pickAfterDestination`
 * decides what a change of destination does to the region, so the panel and the
 * state cannot disagree about it.
 */
let notesPick: NotePick = { dest: "foot", region: null };
/** The preset the pick came from, until the writer takes it apart. */
let notesPreset: string | null = null;

/** The presets whose pick this is — a preset is a value, so this is equality. */
function presetForPick(pick: NotePick): string | null {
  return PRESETS.find((p) => samePick(p.pick, pick))?.id ?? null;
}

/**
 * The answer that had the keyboard before the panel was rebuilt.
 *
 * Redrawing the chooser replaces every button in it, and a browser drops focus
 * to `<body>` when the focused node is removed. A writer who pressed a
 * destination or preset with Enter is still in the dialog and their next Tab
 * should be the next answer beside them, not a jump back to its first control.
 * Only the three answer attributes are remembered: buttons that do not redraw
 * the panel keep their own node and focus.
 */
const ANSWER_ATTRS = ["data-dest", "data-note-preset", "data-region"] as const;

function heldAnswer(box: HTMLElement): { attr: string; value: string } | null {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !box.contains(active)) return null;
  for (const attr of ANSWER_ATTRS) {
    const value = active.getAttribute(attr);
    if (value !== null) return { attr, value };
  }
  return null;
}

function restoreAnswerFocus(box: HTMLElement, held: { attr: string; value: string } | null): void {
  if (!held) return;
  const same = [...box.querySelectorAll<HTMLElement>(`[${held.attr}]`)].find(
    (e) => e.getAttribute(held.attr) === held.value,
  );
  same?.focus();
}

export function renderNotesChooser() {
  const box = document.getElementById("notes-chooser-body")!;
  const held = heldAnswer(box);
  const doc = docTextOf(runtime.view.state.doc);
  const regions = regionsIn(doc).map((r) => r.name);
  // A pick naming a region the document has since lost is a stale answer, and
  // showing it would be the panel describing a document that is not there.
  if (notesPick.dest === "region" && notesPick.region && !regions.includes(notesPick.region)) {
    notesPick = panelviews.pickAfterDestination("region", regions, null);
    notesPreset = presetForPick(notesPick);
  }
  box.replaceChildren(
    ...panelviews.notesPanel(
      {
        pick: notesPick,
        regions,
        caveats: caveatsFor(doc, notesPick),
        preset: notesPreset,
      },
      {
        pick: (pick) => {
          notesPick = pick;
          // Taking a preset apart stops it being that preset — which is the
          // whole property decision 11 asks for, said in one line.
          notesPreset = presetForPick(pick);
          renderNotesChooser();
        },
        usePreset: (id) => {
          const p = presetOf(id);
          if (!p) return;
          notesPick = { ...p.pick };
          notesPreset = id;
          renderNotesChooser();
        },
        use: () => {
          voidAction("general", () => applyNotePick(notesPick, {}, notesPreset));
          closeNotesChooser();
        },
        preview: (host, pick) => void fillNotePreview(host, pick),
      },
    ),
  );
  // Per-region heights, under the chooser: one row per declared region, each
  // writing its גובה back into the declaration itself — the same real edit
  // dragging the strip would make, and absent stays absent (the engine
  // decides).
  const declared = regionsIn(doc);
  if (declared.length > 0) {
    const rows = declared.map((d) => {
      const input = el("input", {
        type: "text",
        value: d.args["גובה"] ?? "",
        onchange: () => {
          const v = (input).value.trim();
          const next = setDeclaredArgs(docTextOf(runtime.view.state.doc), d, {
            "גובה": v === "" ? null : v,
          });
          if (next === doc) return;
          editDoc(next);
          scheduleCompile();
        },
      });
      return el("label", { class: "set-row" }, [el("span", {}, [d.name]), input]);
    });
    box.append(
      el("h3", { style: "margin-top:14px" }, [t("regionHeightsTitle")]),
      el("div", { class: "set-note" }, [t("regionHeightsNote")]),
      ...rows,
    );
  }

  // The answer, brought to where the question was asked.
  //
  // Measured in the assembled run, which is the only place a viewport exists: at
  // 1280×720 the picked card and the button that writes it landed at y=835 —
  // below the bottom of the screen — so a writer who had just answered was
  // looking at the space where their answer was not. The run clicked it anyway,
  // because a driver scrolls and a person does not know there is anything to
  // scroll to.
  //
  // `nearest` rather than `center`: a card that is already on screen must not
  // jump, and the bottom edge is the one that carries the button.
  box.querySelector<HTMLElement>("[data-note-card]")?.scrollIntoView?.({ block: "nearest" });
  // The rebuilt answer takes the keyboard back from `<body>` (see `heldAnswer`).
  restoreAnswerFocus(box, held);
}