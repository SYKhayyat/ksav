// Smart navigation: one box that reads any sefer's place, fetches the text
// from the library, and shows it before anything goes into the document (#66).
//
// Owns: `openSmartNav` — the box, the preview, and `chosenMarkup` (which of the
// three amounts of a source the writer picked this time).
// Defers: what the reference means to the engine's `nav` parser, the words to
// Girsa over the loopback (`quote`), and the insertion itself to `insertion.ts`.
// Refuses: building Ksav markup here — the engine renders all three amounts in
// Rust, so a quote looked up here and a quote handed over by Girsa are the same
// markup.

import { el } from "./dom";
import { t, tf } from "./i18n";
import { openModal } from "./formmodal";
import { sourcesOf, type QuoteAnswer } from "./api";
import * as runtime from "./runtime";
import { closeMenus, setStatus } from "./runtime";
import { troubleSaid } from "./diagnostics";
import { insertSnippet } from "./insertion";
import { scheduleCompile } from "./compile";

/** How much of a source the writer chose to put in, this time. */
export type Amount = "both" | "words" | "citation";

/** Every amount, in the order the box offers them. */
export const AMOUNTS: readonly Amount[] = ["both", "words", "citation"];

/** How much of a long quote the preview shows. What is inserted is whole. */
export const PREVIEW_CHARS = 1200;

/** How long after a keystroke the box asks the library. */
export const DEBOUNCE_MS = 180;

const LABEL: Record<Amount, string> = {
  both: "smartNavBoth",
  words: "smartNavWords",
  citation: "smartNavCitation",
};

/** The markup for the amount the writer chose, or empty when there is none. */
export function chosenMarkup(answer: QuoteAnswer | null, amount: Amount): string {
  return answer ? (answer.forms[amount] ?? "") : "";
}

/** The preview's own text: the whole of a short quote, the start of a long one. */
export function previewOf(text: string): string {
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

/**
 * Open the smart-navigation box.
 *
 * The box says so plainly when this build has no Girsa (a browser tab) or when
 * Girsa does not answer: there is no silent failure in either direction.
 */
export function openSmartNav(): void {
  closeMenus();
  const girsa = sourcesOf(runtime.backend);
  const input = el("input", {
    class: "set-input",
    type: "text",
    "aria-label": t("smartNavPrompt"),
    "data-i18n-label": "smartNavPrompt",
  });
  const preview = el("div", { class: "smartnav-preview" }, [
    girsa ? t("smartNavEmpty") : t("girsaNeedsApp"),
  ]);
  if (!girsa) input.disabled = true;

  let amount: Amount = "both";
  const choice = el(
    "div",
    { class: "smartnav-amount" },
    AMOUNTS.map((a) => {
      const radio = el("input", { type: "radio", name: "smartnav-amount", value: a });
      if (a === "both") radio.checked = true;
      radio.addEventListener("change", () => {
        if (radio.checked) amount = a;
      });
      return el("label", { class: "smartnav-option" }, [radio, el("span", {}, [t(LABEL[a])])]);
    }),
  );

  let answer: QuoteAnswer | null = null;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const show = (nodes: (Node | string)[]) => preview.replaceChildren(...nodes);

  const render = (got: QuoteAnswer) => {
    const rows: (Node | string)[] = [];
    if (got.ask) {
      rows.push(el("p", { class: "smartnav-question" }, [tf("smartNavWhichDaf", got.ask.daf)]));
    }
    for (const place of got.places) {
      if (place.trouble) {
        const bad = troubleSaid(new Error(place.trouble), "reach_girsa");
        rows.push(el("p", { class: "smartnav-trouble", title: bad.detail }, [bad.said]));
      } else {
        rows.push(
          el("div", { class: "smartnav-place" }, [
            el("div", { class: "smartnav-ref" }, [place.display ?? place.ref]),
            el("div", { class: "smartnav-text" }, [previewOf(place.text ?? "")]),
          ]),
        );
      }
    }
    for (const piece of got.unread) {
      const said =
        piece.why === "notOnShelf"
          ? tf("smartNavNotOnShelf", piece.text)
          : piece.why === "whichSefer"
            ? tf("smartNavWhichDaf", piece.text)
            : tf("smartNavUnknown", piece.text);
      rows.push(el("p", { class: "smartnav-trouble" }, [said]));
    }
    if (!rows.length) rows.push(t("smartNavEmpty"));
    show(rows);
  };

  const lookup = async () => {
    const query = input.value.trim();
    const mine = ++seq;
    if (!query) {
      answer = null;
      show([girsa ? t("smartNavEmpty") : t("girsaNeedsApp")]);
      return;
    }
    if (!girsa) {
      answer = null;
      show([t("girsaNeedsApp")]);
      return;
    }
    show([t("smartNavAsking")]);
    try {
      const got = await girsa.quote(query);
      if (mine !== seq) return;
      answer = got;
      render(got);
    } catch (e) {
      if (mine !== seq) return;
      answer = null;
      const bad = troubleSaid(e, "reach_girsa");
      show([el("p", { class: "smartnav-trouble", title: bad.detail }, [bad.said])]);
    }
  };

  input.addEventListener("input", () => {
    // The last answer belongs to the last query: Insert must not take it.
    answer = null;
    seq++;
    clearTimeout(timer);
    timer = setTimeout(() => void lookup(), DEBOUNCE_MS);
  });

  openModal(
    t("smartNav"),
    t("smartNavLede"),
    [input, preview, choice],
    () => {
      const markup = chosenMarkup(answer, amount);
      if (!markup) {
        setStatus(t(answer?.ask ? "smartNavWhich" : "smartNavNothing"), "warn");
        return;
      }
      void insertSnippet(markup).then((went) => {
        if (!went) return;
        setStatus(t("smartNavInserted"), "ok");
        scheduleCompile();
      });
    },
    t("insertAction"),
  );
  input.focus();
}
