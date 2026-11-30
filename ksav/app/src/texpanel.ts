// Settings ▸ Printing engine: the TeX this machine has, and Ksav's own TeX Live.
//
// Owns: the panel under the engine picker that says which `lualatex` a LuaLaTeX
// build would run and where it came from, what it lacks and the one command
// that adds it, and the buttons that install, cancel or remove Ksav's own TeX
// Live (BACKENDS.md §8). Everything it shows comes from the engine's `tex`
// service; the install itself runs in the engine, and this panel only follows
// it, polling while it runs and while the panel is on screen.
//
// A browser tab has no machine to install on: the wasm build says so and
// offers nothing.

import type { TexAction, TexStatus } from "./api";
import { el } from "./dom";
import { t, tf } from "./i18n";
import * as runtime from "./runtime";

const POLL_MS = 1000;

/** The panel's one element, so the engine chip can bring it into view. */
let panel: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** The panel, empty until the engine's first answer fills it. */
export function texPanel(): HTMLElement {
  panel = el("div", { class: "tex-panel", id: "tex-panel" });
  void refresh();
  return panel;
}

/** Ask the engine again and redraw; keep asking while an install runs. */
export async function refresh(action: TexAction = "status"): Promise<void> {
  const into = panel;
  if (!into) return;
  const backend = runtime.backend;
  if (!backend || backend.kind === "wasm") {
    into.replaceChildren(el("div", { class: "set-note" }, [t("texBrowser")]));
    return;
  }
  let status: TexStatus;
  try {
    status = await backend.tex(action);
  } catch (e) {
    into.replaceChildren(el("div", { class: "set-note tex-error" }, [String((e as Error)?.message ?? e)]));
    return;
  }
  into.replaceChildren(...render(status));
  if (timer) clearTimeout(timer);
  timer = null;
  if (status.install.state === "running" && into.isConnected) {
    timer = setTimeout(() => void refresh(), POLL_MS);
  }
}

/** The panel's lines for one answer. Exported for the tests. */
export function render(s: TexStatus): HTMLElement[] {
  const out: HTMLElement[] = [];
  out.push(
    el("div", { class: "tex-found" }, [
      s.found ? tf("texFound", s.found, t(`texSource.${s.source ?? "system"}`)) : t("texNone"),
    ]),
  );
  if (s.found && s.missing.length) {
    out.push(el("div", { class: "tex-missing" }, [tf("engineLacks", s.missing.join(", "))]));
    if (s.fix) out.push(commandLine(s.fix));
  }

  const job = s.install;
  if (job.state === "running") {
    out.push(el("div", { class: "tex-step" }, [tf("texRunning", job.step)]));
    out.push(logTail(job.log));
    out.push(button(t("texCancel"), "cancel"));
    return out;
  }
  if (job.state === "failed") {
    out.push(el("div", { class: "tex-error" }, [tf("texFailed", job.error)]));
    out.push(logTail(job.log));
  }
  if (job.state === "cancelled") out.push(el("div", { class: "set-note" }, [t("texCancelled")]));

  // Ksav's own copy is offered whenever it is not already there: a machine
  // with a system TeX that lacks packages may rather have one Ksav keeps
  // complete than run the fix as administrator.
  if (!s.own) {
    out.push(button(tf("texInstall", s.size_mb), "install"));
    out.push(el("div", { class: "set-note" }, [tf("texInstallNote", s.source_url, s.home ?? "")]));
  } else {
    if (s.missing.length && s.source === "ksav") out.push(button(t("texRepair"), "install"));
    out.push(button(t("texRemove"), "remove"));
    out.push(el("div", { class: "set-note" }, [tf("texOwnNote", s.home ?? "")]));
  }
  return out;
}

function button(label: string, action: TexAction): HTMLElement {
  return el("button", { class: "btn tex-action", "data-action": action, onclick: () => void refresh(action) }, [label]);
}

/** The fix, as text to copy: Ksav does not run another installer's command as you. */
function commandLine(cmd: string): HTMLElement {
  const code = el("code", { class: "tex-fix" }, [cmd]);
  const copy = el(
    "button",
    {
      class: "btn",
      onclick: () => void navigator.clipboard?.writeText(cmd),
    },
    [t("texCopy")],
  );
  return el("div", { class: "tex-fix-row" }, [code, copy]);
}

function logTail(log: string[]): HTMLElement {
  return el("pre", { class: "tex-log", dir: "ltr" }, [log.slice(-12).join("\n")]);
}

/** Open the settings drawer at this panel: the engine chip's answer to "no TeX". */
export function showTexPanel(): void {
  if (!panel?.isConnected) return;
  panel.scrollIntoView({ block: "center" });
  void refresh();
}
