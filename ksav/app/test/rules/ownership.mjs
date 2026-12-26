// The two tables the ownership fences share, so that they check each other.
//
// `readers.mjs` asks which modules read the document, and `owners.mjs` asks which
// decisions the client still makes. Both tables are written by hand — that is
// unavoidable, because a decision's owner is a judgement — and a hand-written table
// that nothing contradicts drifts: a module classified `model` here can be missing
// from every question there, or a question can name a module nobody classifies.
//
// So the tables live in one place and each fence checks the other's half:
//
//   - every module whose classification is `model` is named by some question
//     (`owners`), because a module that holds part of the model must have a
//     decision that moves it;
//   - every module a question names is classified `model` or `render`, because a
//     question about a decision cannot be answered by plumbing.
//
// # Why the classification has categories and not reasons alone
//
// `model` — answers a document question. `render` — draws, through CodeMirror's
// decoration API rather than the DOM, which is why the population rule in
// `readers.mjs` does not catch it. `cache` — keeps an answer for the view's pace.
// `transport` — moves text or answers between the wire and the app. `plumbing` —
// offsets, focus and layout arithmetic. `linter` — a parse finding as a
// diagnostic range.

export const KINDS = ["model", "render", "cache", "transport", "plumbing", "linter"];

export const CLASSIFIED = {
  // ---- the model, in the view: each names the issue that moves it ----
  // The lexer is the engine's: `ksav/src/lex` compiled to the in-editor wasm
  // module. `spans.ts` assembles that answer into the view's `Scan` and splices
  // an edit's changed window; it decides no markup of its own (#443).
  spans: { kind: "transport", issue: null, why: "the client half of the engine's lexer: assembles its facts into Scan and splices edits" },
  // The jump, the anchor and the body preview are the engine's `deferred`
  // service (#442). What is left here reads the scan for the *edits* —
  // deferring, inlining and filing bodies — which are #444's rules.
  // Deferring and inlining a body are the engine's `noteflow` service now
  // (#444): what stays here is the file/region rewrite for a body being filed
  // in a home, and the lint's report.
  deferred: { kind: "plumbing", issue: null, why: "rewrites a body's home and reports the pairing's lint; whether a note moves is `noteflow`'s" },
  insertion: { kind: "transport", issue: null, why: "the client half of the engine's insertedit: the one insertion path and the writer's snippet settings" },
  notenav: { kind: "transport", issue: null, why: "the client half of the engine's noteflow: which box shows a note, and the two keys" },
  // `BUILT_IN` is the command vocabulary — what the palette lists, what a key can
  // be bound to. The engine has that table (`/commands`), so this one is a second
  // answer rather than a move (#443).
  // The command doors in `BUILT_IN` are named from the engine's command pairing
  // (`COMMAND_EN`, generated from the registry) rather than a hand-written
  // second vocabulary (#443). What is left is the dispatcher.
  actionsurface: { kind: "transport", issue: null, why: "the action table and dispatcher; command names come from the engine's registry" },
  tagselect: { kind: "plumbing", issue: null, why: "tag selection over the engine's tags answer: the ranges are asked, the selection is the view's" },
  // `styles.ts` is the client half of the engine's `styles` service now (#442,
  // #443): what a style class means and which paragraph style a line has are
  // `customs`/`at` on the shelf; what keeps reading here is rewriting a call's
  // arguments.
  styles: { kind: "plumbing", issue: null, why: "rewrites a style call's arguments; what a style is and which one a caret is in are the engine's" },
  editoracts: { kind: "transport", issue: null, why: "the client half of the engine's commandedit: claim the command, ask, dispatch the answer" },

  // ---- the wiring, which reads the text and decides nothing ----
  // ---- renderers that draw through decorations, not DOM ----
  paneview: { kind: "render", issue: null, why: "the lines of a source box, as CodeMirror decorations" },
  wordcount: { kind: "render", issue: null, why: "the engine's words, counted into the status bar" },
  reviewpanel: { kind: "render", issue: null, why: "the review panel's rows" },

  // ---- and the rest of the wiring ----
  panescroll: { kind: "plumbing", issue: null, why: "a source offset as a scroll place" },
  panestate: { kind: "plumbing", issue: null, why: "the pane tree, its zoom and its focus" },
  scrollmap: { kind: "plumbing", issue: null, why: "the mapping between a caret and a scroll place" },
  templates: { kind: "plumbing", issue: null, why: "the template catalogue, read off the engine" },
  compile: { kind: "plumbing", issue: null, why: "schedules a compile and hands it the text; what it hands over is the writer's settings" },
  scanmemo: { kind: "cache", issue: null, why: "keeps a scan for the typing path" },
  runtime: { kind: "transport", issue: null, why: "holds the view and the backend for its callers" },
  indexmirror: { kind: "transport", issue: null, why: "the client half of the engine's note index: opens the document, sends edits" },
  scanmirror: { kind: "transport", issue: null, why: "the client half of the engine's stateful scan: opens the document, sends edits, applies the splice" },
  transports: { kind: "transport", issue: null, why: "HTTP, the desktop command and the wasm worker" },
  api: { kind: "transport", issue: null, why: "the types of the wire" },
  channels: { kind: "transport", issue: null, why: "the wire's channels and their queues" },
  compartments: { kind: "plumbing", issue: null, why: "editor state slots, and what the two pairing switches mean (pairedDelimiters, which is all that is left of brackets.ts)" },
  citation: { kind: "plumbing", issue: null, why: "a citation's reference and its place" },
  review: { kind: "plumbing", issue: null, why: "an excerpt for the review panel" },
  editorstate: { kind: "plumbing", issue: null, why: "the editor's extensions and its key handlers" },
  // `insertionAt`, `legalAt` and `docLang` are the engine's `insertedit` now
  // (#444). What is left is the vocabulary half: which command name is which
  // in either language, a snippet translated into the document's language, and
  // the orphan-child finding the bracket lint draws.
  mode: { kind: "plumbing", issue: null, why: "mode and command vocabulary: nameIn, translated, the orphan-child lint finding" },
  lintkit: { kind: "linter", issue: null, why: "a parse finding as a diagnostic" },
  // The lint is the engine's `brackets analyze` answer drawn as diagnostics
  // (#442, #443, #444): `brackets.ts` is deleted and `bracket-lint.ts` decides
  // nothing — the problems, the orphan children and the bracket lists are all
  // in that one answer.
  "bracket-lint": { kind: "linter", issue: null, why: "maps the engine's brackets answer into gutter marks and dispatches its edits" },
  "apparatus-lint": { kind: "linter", issue: 443, why: "apparatus findings, from the client's own parse" },
  "numbering-lint": { kind: "linter", issue: null, why: "maps the engine's numbering answer into a warning and dispatches its repair" },
  "sourcenote-lint": { kind: "linter", issue: 443, why: "source notes, from the client's own parse" },
};

export const QUESTIONS = [
  // ---- what the document is ----
  {
    id: "markup",
    question: "what the document's markup is",
    engine: "scan",
    // The second lexer is gone (#443): `ksav-lex` is the scanner, compiled to
    // the in-editor wasm module and asked synchronously through `lexwasm.ts`.
    view: [],
    issue: 443,
  },
  {
    id: "notes",
    question: "which notes it has, and where each one stands",
    engine: "notes",
    // The TypeScript walk is deleted (#443): the engine's `notes` service owns
    // the index, `indexmirror.ts` installs its rows, and `notes.ts` only reads
    // them (note edits, depths, markers). `note_oracle.rs` holds the answers.
    view: [],
    issue: 443,
  },
  {
    id: "words",
    question: "the words a range holds",
    engine: "words",
    // `plaintext.ts` is deleted (#373): every reader asks the engine's `words`.
    view: [],
    issue: 373,
  },
  {
    id: "headings",
    question: "where the headings are, in order",
    engine: "outline",
    // The engine's `outline` service answers the rows (#442); `renderOutline`
    // asks it. `ksav-lang.ts` keeps the row type and its fold machinery.
    view: [],
    issue: 442,
  },
  {
    id: "marks",
    question: "which ranges are notes, headings, emphasis — and of which kind",
    engine: "marks",
    // The walk moved to the engine's `marks` service (#442). What is left in
    // `marks.ts` is the class register, held to the prelude by enginefacts.
    view: [],
    issue: 442,
  },
  {
    id: "narrowing",
    question: "which note the caret is inside",
    engine: "narrowing",
    // The lists and the pinned note are the engine's `narrowing` service,
    // read off the shelf (#442, #443).
    view: [],
    issue: 442,
  },
  {
    id: "direction",
    question: "which way the prose runs",
    engine: "direction",
    view: [],
    issue: 442,
  },
  {
    id: "numbering",
    question: "how a numbered list counts",
    engine: "numbering",
    // The engine's `numbering` service answers the sequence, the continued
    // snippet and the resequenced document (#442, `docmodel::numbering_request`).
    // `numbering.ts` is the client half of that wire.
    view: [],
    issue: 442,
  },
  {
    id: "deferred",
    question: "which page a deferred note prints on",
    engine: "deferred",
    // The engine answers `jump`, `anchor`, `body` and `scan` (#442,
    // `docmodel::deferred_request`); the key, the hover and the reveal ask it.
    // What `deferred.ts` keeps is the scan it reads to *edit* a note, under #444.
    view: [],
    issue: 442,
  },
  {
    id: "pages",
    question: "the pages it prints, and the text on them",
    engine: "compile",
    view: [],
    issue: null,
  },
  {
    id: "places",
    question: "where in the pages a source position lands",
    engine: "places",
    // #443 named preview.ts for a caret-to-page computation beside the layout.
    // The engine answers both directions now — `reveal` for forward search and
    // `places` for every place a line printed — and `reveal.ts`/`panescroll.ts`
    // ask them. preview.ts keeps the renderer's page boxes and the source-line
    // window a narrowed preview shows over the engine's `pages_lines`.
    view: [],
    issue: 443,
  },
  {
    id: "formats",
    question: "what the document is in another format, in and out",
    engine: "format",
    // The whole row is the engine's since #442: Markdown, plain text and Org
    // both ways were first, and Word in is `engine/src/docx.rs` now, with
    // `docx.ts` deleted. Nothing in the view answers this.
    view: [],
    issue: 442,
  },

  // ---- what an edit means ----
  //
  // These are already pure functions — `(text, pos) → Edit` — which is a service
  // signature written in TypeScript. A second GUI would have to write every one
  // of them again tomorrow, and then the two would disagree about what Enter does
  // in a note.
  {
    id: "edit-list",
    question: "what Enter, Tab and Backspace do in a list",
    engine: "listedit",
    // `lists.ts` is deleted (#444): the list around a caret, what each operation
    // does to it and whether one applies are the engine's `listedit`. The
    // registry reads its answers off the shelf and `LIST_DEPTHS` is presentation.
    view: [],
    issue: 444,
  },
  {
    id: "edit-insert",
    question: "what a command or snippet becomes at the caret",
    engine: "insertedit",
    // `insert.ts` is deleted (#444): `insertion.ts` is the insertion path and
    // the rules are the engine's `insertedit`.
    view: [],
    issue: 444,
  },
  {
    id: "edit-brackets",
    question: "which bracket closes which, and when a closer is refused",
    engine: "brackets",
    // `brackets.ts` is deleted (#444): which delimiter is unclosed, where its
    // closer belongs, what repairs each problem and where moving out of a group
    // lands are the engine's `brackets` service. `bracket-lint.ts` asks it and
    // draws the answer; the compile path awaits the same ask for its plan.
    view: [],
    issue: 444,
  },
  {
    id: "edit-headings",
    question: "what promoting or demoting a heading does to its subtree",
    engine: "headingedit",
    // `headings.ts` is the client half of `headingedit` now (#444): the rules
    // are the engine's and what is left here is the shelf reads, two lookups
    // over the answer (which heading holds an offset, where its section ends,
    // which sections fold to a level) and `MAX_LEVEL`.
    view: [],
    issue: 444,
  },
  {
    id: "structure",
    question: "which operation is available at this caret",
    engine: "structure",
    // Which structure holds the caret — innermost wins, and a heading last —
    // and where the caret stands in it are the engine's `structure` service
    // (#444). `structure.ts` keeps the registry (the ids, the glyphs, the
    // labels, the `why`) and asks the engine which of them apply here.
    view: [],
    issue: 444,
  },
  {
    id: "edit-table",
    question: "what a table cell edit means, and what a row is",
    engine: "tableedit",
    // `table.ts` is deleted (#444): the table around a caret, its grid, what
    // each structural edit does and whether one applies are the engine's
    // `tableedit`. The registry reads its answers off the shelf.
    view: [],
    issue: 444,
  },
  {
    id: "edit-commands",
    question: "which document commands a key may run over a range",
    engine: "commandedit",
    // `editorcommands.ts` and `entity.ts` are deleted (#444): the commands are
    // `editoracts.ts` and the rules are the engine's `commandedit`.
    view: [],
    issue: 444,
  },
  {
    id: "edit-note-flow",
    question: "where a note goes when it is hung, moved or split, and what deleting one takes with it",
    engine: "noteflow",
    // `noteflow.ts` and `notedelete.ts` are deleted (#444): the rule is the
    // engine's `noteflow`, and `notenav.ts` routes the boxes and the keys.
    view: [],
    issue: 444,
  },
  {
    id: "edit-tags",
    question: "which tag a selection may be marked with",
    engine: "tags",
    // Which tag an opener or a caret belongs to is the engine's `tags` service
    // (#442); `tagselect.ts` asks it and keeps the selection rule.
    view: [],
    issue: 442,
  },
  {
    id: "style-classes",
    question: "what a style class means, and which paragraph style a line has",
    engine: "styles",
    // The TypeScript walk is deleted (#442, #443): `customs`, `at` and
    // `name-error` are the engine's `styles` service, read off the shelf.
    view: [],
    issue: 442,
  },

  // ---- what is valid ----
  {
    id: "validity",
    question: "whether a parameter, a height or a page-setup value is acceptable",
    engine: "validity",
    // #442 named settings.ts and styles.ts here, for refusals beside the
    // compile. The refusals are the engine's `validity` service (`DocConfig`
    // and `spec_refusals_of`); what those files keep is the field schema and
    // the controls, which is a settings form rather than a value judgment.
    view: [],
    issue: 442,
  },
  {
    id: "diagnostics",
    question: "what is wrong, where, and in which words",
    engine: "compile",
    // The pre-compile findings — unbalanced delimiters, orphan structural
    // children and bracket lists — are the engine's `brackets analyze` answer
    // now; `bracket-lint.ts` maps that answer into gutter marks and dispatches
    // the edits it names (#442, #443, #444).
    view: [],
    issue: 443,
  },

  // ---- the vocabulary and the lexicons ----
  {
    id: "vocabulary",
    question: "what a command is called, in both languages",
    engine: "commands",
    // The second vocabulary is deleted (#443): the command doors are derived
    // from the engine's own pairing, and `/commands` serves both names.
    view: [],
    issue: 443,
  },
  {
    id: "spelling",
    question: "whether a word is one the lexicon knows",
    engine: "spell",
    view: [],
    issue: null,
  },
  {
    id: "templates",
    question: "what a template's document says",
    engine: "templates",
    view: [],
    issue: null,
  },
];
