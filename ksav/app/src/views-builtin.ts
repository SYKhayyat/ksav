// Ksav's own parts, modes and link modes, registered the way anybody's would be.
//
// Nothing here is reachable except through `views.register*`: there is no
// second table a built-in can read that a contribution cannot. That is the
// whole of the registry's promise (`views.ts`), and it is kept by writing the
// built-ins against it from the first commit rather than migrating them later.
//
// # What is refused, and why the refusals say "not yet"
//
// Some combinations are right in the design and not yet drawn: a note edited in
// a box of its own, the writer, an aligned link. They are refused with
// `view.notYet` rather than left out of the pickers, so the picker already
// shows the whole grid and the refusal is lifted where the work lands, in one
// place, instead of an entry appearing from nowhere.

import { shippedKeyKeys, userKeyLayer } from "./bindings";
import { shippedPlacePatches } from "./placement";
import { layers, modeOf, notesList, onePinned, registerLayer, registerLinkMode, registerMode, registerPart, type Refusal, type Scope } from "./views";

const NOT_YET: Refusal = { key: "view.notYet" };

const USER_KEYS_LAYER = "ksav.yourKeys";
let userKeys: { sig: string; undo: () => void } | null = null;

/**
 * Keep the writer's rebindings as a global layer over the shipped keys.
 *
 * The shipped table is the `ksav.keys` layer; the writer's changes are a
 * contribution of their own, re-registered when the settings change, so a box's
 * resolution shows both and a higher layer can still override them.
 */
export function syncUserKeys(changed: Record<string, string> | undefined): void {
  const sig = JSON.stringify(changed ?? {});
  const present = layers().some((l) => l.id === USER_KEYS_LAYER);
  if (userKeys?.sig === sig && (present || sig === "{}")) return;
  userKeys?.undo();
  userKeys = null;
  const keys = userKeyLayer(changed);
  if (Object.keys(keys).length) {
    const undo = registerLayer({ id: USER_KEYS_LAYER, level: "global", keys });
    userKeys = { sig, undo };
  } else {
    userKeys = { sig, undo: () => {} };
  }
}

/** A notes scope narrowed beyond "all of them", which the lists cannot draw yet. */
const filtered = (s: Scope) =>
  s.series !== undefined || s.depth !== undefined || (s.under !== undefined && s.under !== "all") || s.within !== undefined;

/**
 * Register the built-ins. Idempotent, so every module that needs them may ask —
 * and asked of the registry rather than of a flag here, so a test that resets
 * the registry gets them back by asking again.
 */
export function registerBuiltins(): void {
  if (modeOf("source")) return;

  registerPart({ id: "body", name: "scope.body", filters: ["within"] });
  registerPart({ id: "notes", name: "scope.notes", filters: ["series", "depth", "under", "within"] });
  registerPart({ id: "file", name: "scope.file", filters: [] });

  registerMode({
    id: "writer",
    name: "viewMode.writer",
    edits: true,
    // Pageless rich prose over the body, or over notes: one pinned note's
    // body, or every note a scope takes (a source pane narrowed to them).
    refuses: (s) =>
      (s.part === "body" && !s.within) || onePinned(s) || notesList(s)
        ? null
        : s.part === "file"
          ? { key: "view.writerIsTheBodys" }
          : NOT_YET,
  });
  registerMode({
    id: "source",
    name: "viewMode.source",
    edits: true,
    // The raw text of the whole file is what a source box has always been; a
    // pinned note, or a list of notes, is the same box narrowed to their
    // bodies. The body without its notes is a projection, not built yet.
    refuses: (s) => (s.part === "file" || onePinned(s) || notesList(s) ? null : NOT_YET),
  });
  registerMode({
    id: "preview",
    name: "viewMode.preview",
    edits: false,
    refuses: (s) => {
      if (s.part !== "notes") return null;
      // The example the design was written around: a note prints on the body's
      // pages and has none of its own.
      if (s.under && s.under !== "all") return { key: "view.noteHasNoPages" };
      return { key: "view.notesHaveNoPages" };
    },
  });
  registerMode({
    id: "outline",
    name: "viewMode.outline",
    edits: false,
    refuses: (s) => (s.part === "notes" && filtered(s) ? NOT_YET : s.within ? NOT_YET : null),
  });
  registerMode({
    id: "marks",
    name: "viewMode.marks",
    edits: false,
    refuses: (s) => (s.part === "notes" ? { key: "view.marksAreTheBodys" } : s.within ? NOT_YET : null),
  });

  registerMode({
    id: "emitted",
    name: "viewMode.emitted",
    edits: false,
    // What the document's engine is handed (`document.tex`, or the Typst source):
    // read-only, of the whole body, since a build is of the whole body.
    refuses: (s) => (s.part === "body" && !s.within ? null : NOT_YET),
  });
  registerMode({
    id: "printed",
    name: "viewMode.printed",
    edits: false,
    // The document's own engine's PDF, page for page (#273): read-only, of the
    // whole body, since a build is of the whole body.
    refuses: (s) => (s.part === "body" && !s.within ? null : NOT_YET),
  });

  registerLinkMode({ id: "unlinked", name: "link.unlinked" });
  registerLinkMode({ id: "scroll", name: "link.scroll" });
  registerLinkMode({
    id: "aligned",
    name: "link.aligned",
    // A list of notes in an editor, padded level with the markers of a box that
    // is text: a printed page has no line for a note to stand beside, and an
    // outline's rows are not the notes' bodies.
    refuses: (follower, leader) =>
      follower.scope.part !== "notes"
        ? { key: "view.alignedNeedsNotes" }
        : leader.mode !== "source" && leader.mode !== "writer"
          ? { key: "view.alignedNeedsText" }
          : (follower.mode !== "source" && follower.mode !== "writer") || !notesList(follower.scope)
            ? NOT_YET
            : null,
  });

  // The shipped keyboard and ribbon are the global layers every box starts
  // from (Q8): layers sit on top of them, and a box's resolution shows them.
  registerLayer({ id: "ksav.keys", level: "global", keys: shippedKeyKeys() });
  registerLayer({ id: "ksav.ribbon", level: "global", places: shippedPlacePatches() });

  // A box of notes is already narrowed — to the notes — so narrowing it again,
  // or widening it, would take the box apart rather than change what it
  // shows; and a table of contents is the document's, not a note's.
  registerLayer({
    id: "ksav.notes",
    level: "scope",
    when: (c) => c.view.scope.part === "notes",
    commands: { narrow: null, widen: null, toc: null },
  });
}
