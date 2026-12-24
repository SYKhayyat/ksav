// uatlooks — what the writer sees, measured: every construct in every place it
// can stand, in both themes.
//
//   node test/rules/uat-uatlooks.mjs
//
// The app under the repro is this worktree's `dist/`, served statically with the
// engine's service paths proxied to `ksav serve` (KSAV_SERVE, default
// http://127.0.0.1:7907), or KSAV_DEV_URL already running beside it.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright-core";
import { openWindow, fileMenu } from "./window.mjs";
import { dirOf } from "../../tools/paths.mjs";

const HERE = dirOf(import.meta.url);
const APP = resolve(HERE, "..", "..");
const DIST = join(APP, "dist");
const CHROME = process.env.KSAV_CHROMIUM || "/etc/profiles/per-user/shaul/bin/google-chrome";
const ENGINE = process.env.KSAV_SERVE || "http://127.0.0.1:7907";

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id: `uatlooks · ${id}`, ok: !!ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} uatlooks · ${id}${ok || !detail ? "" : `  — ${detail}`}`);
};

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf", ".webmanifest": "application/manifest+json",
};

/** Serve `dist/` and proxy every `POST` (the engine's services) to the binary. */
async function proxy() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" || url.pathname === "/commands" || url.pathname === "/templates") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        const r = await fetch(`${ENGINE}${url.pathname}${url.search}`, {
          method: req.method,
          headers: { "content-type": req.headers["content-type"] ?? "application/json" },
          body: req.method === "GET" ? undefined : Buffer.concat(chunks),
        });
        const out = Buffer.from(await r.arrayBuffer());
        res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
        return res.end(out);
      } catch (e) {
        res.writeHead(502);
        return res.end(String(e));
      }
    }
    const path = normalize(decodeURIComponent(url.pathname));
    const wants = (req.headers.accept ?? "").includes("text/html");
    const cands = [join(DIST, path), ...(wants ? [join(DIST, "index.html")] : [])];
    for (const f of cands) {
      try {
        const b = await readFile(f);
        res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
        return res.end(b);
      } catch {}
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}/` };
}

async function testApp() {
  if (!existsSync(join(DIST, "index.html"))) return { skip: "no dist/ — run `npx vite build` first" };
  const dev = (process.env.KSAV_DEV_URL ?? "").trim();
  const origin = dev || (await proxy()).origin;
  if (!existsSync(CHROME)) return { skip: `no Chromium at ${CHROME}` };
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  return { browser, origin, close: () => browser.close().catch(() => {}) };
}

const PICK_FILE = () => {
  window.showOpenFilePicker = async () => [
    {
      kind: "file",
      get name() { return window.__pick.name; },
      getFile: async () => new File([new Uint8Array(window.__pick.bytes)], window.__pick.name),
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      isSameEntry: async (o) => o?.name === window.__pick.name,
    },
  ];
};

/** Open a document as a new user does, then reload into its derived layout. */
async function openDerived(app, name, text, sentinel, theme = null) {
  const win = await openWindow(app, { width: 1440, height: 900, init: [PICK_FILE] });
  const { page, errors } = win;
  await page.evaluate(
    ([name, text, theme]) => {
      window.__pick = { name, bytes: [...new TextEncoder().encode(text)] };
      if (theme) {
        const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
        s.theme = theme;
        localStorage.setItem("ksav.settings", JSON.stringify(s));
      }
    },
    [name, text, theme],
  );
  await fileMenu(page, "open");
  await page.waitForFunction(
    (needle) =>
      [...document.querySelectorAll("[data-pane] .cm-content")]
        .map((c) => c.cmView?.rootView?.view)
        .filter(Boolean)
        .some((v) => v.state.doc.toString().includes(needle)),
    sentinel,
    { timeout: 20_000 },
  );
  await page.evaluate((theme) => {
    const s = JSON.parse(localStorage.getItem("ksav.settings") || "{}");
    delete s.tabs;
    delete s.panes;
    if (theme) s.theme = theme;
    localStorage.setItem("ksav.settings", JSON.stringify(s));
  }, theme);
  // Two loads: the derived notes box is drawn on the second (its note index
  // lands in the first, and the first draw predates it).
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForTimeout(300);
  await page.waitForFunction(() => document.querySelectorAll("[data-pane]").length > 1, null, { timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(600);
  await page.reload({ waitUntil: "load" });
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[data-pane] .cm-content")?.cmView, null, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  return win;
}

/** The computed style of the text node that holds `phrase` in the notes box (or body). Run in the page. */
const STYLE_OF = ([notes, phrase]) => {
  const pane = [...document.querySelectorAll("[data-pane]")].find(
    (p) => (!!p.querySelector(".cm-notes-list") || !!p.querySelector(".notes-box-head")) === notes,
  );
  const content = pane?.querySelector(".cm-content");
  if (!content) return null;
  const w = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode()); ) {
    const at = n.data.indexOf(phrase);
    if (at < 0) continue;
    const el = n.parentElement;
    const c = getComputedStyle(el);
    return {
      color: c.color, backgroundColor: c.backgroundColor, fontWeight: c.fontWeight,
      fontStyle: c.fontStyle, textDecorationLine: c.textDecorationLine,
      fontSize: c.fontSize, fontFamily: c.fontFamily, padding: c.padding,
      verticalAlign: c.verticalAlign, cls: el.className,
    };
  }
  return null;
};

/** Contrast ratio of `fg` on `bg`, both `rgb(...)` strings. */
const CONTRAST = ([fg, bg]) => {
  const parse = (s) => {
    const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/u.exec(s);
    if (srgb) return [srgb[1], srgb[2], srgb[3]].map((v) => Math.round(Number(v) * 255));
    return (s.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  };
  const lum = (rgb) => {
    const f = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  };
  const a = lum(parse(fg));
  const b = lum(parse(bg));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
};

const app = await testApp();
if (app.skip) {
  console.log(`✗ uatlooks: no app to open: ${app.skip}`);
  process.exit(1);
}

try {
  // ---- family: a style on the anchor must not bleed into the note's own words
  {
    const doc =
      "פסקה\n\n" +
      "#הדגשה[מודגש עם #הערה[הערה בתוך הדגשה]]\n" +
      "#נטוי[נטוי עם #הערה[הערה בתוך נטוי]]\n" +
      "#קו_תחתון[קו עם #הערה[הערה בתוך קו תחתון]]\n" +
      "#סימון[סימון עם #הערה[הערה בתוך סימון]]\n" +
      "#ציטוט[ציטוט עם #הערה[הערה בתוך ציטוט]]\n" +
      "#מקור[מקור עם #הערה[הערה בתוך מקור]]\n" +
      '#צבע(rgb("#b91c1c"))[צבע עם #הערה[הערה בתוך צבע]]\n' +
      "#קטן[קטן עם #הערה[הערה בתוך קטן]]\n";
    const win = await openDerived(app, "bleed.ksav", doc, "פסקה");
    const { page, errors, close } = win;
    try {
      const plain = await page.evaluate(STYLE_OF, [true, "הערה בתוך הדגשה"]);
      record("anchor style: a note anchored in bold is not bold in the notes box", plain && plain.fontWeight === "400", plain ? `weight ${plain.fontWeight}` : "no text");
      const cases = [
        ["הערה בתוך נטוי", "fontStyle", "normal"],
        ["הערה בתוך קו תחתון", "textDecorationLine", "none"],
        ["הערה בתוך סימון", "backgroundColor", "rgba(0, 0, 0, 0)"],
        ["הערה בתוך ציטוט", "fontStyle", "normal"],
        ["הערה בתוך מקור", "fontSize", "15px"],
        ["הערה בתוך קטן", "fontSize", "15px"],
      ];
      for (const [phrase, prop, want] of cases) {
        const st = await page.evaluate(STYLE_OF, [true, phrase]);
        record(`anchor style: '${phrase}' keeps the notes box's own ${prop}`, st && st[prop] === want, st ? `${prop} ${st[prop]} (want ${want})` : "no text");
      }
      const quote = await page.evaluate(STYLE_OF, [true, "הערה בתוך ציטוט"]);
      record("anchor style: a note anchored in a quote is not muted/italic", quote && quote.color === "rgb(17, 24, 39)", quote?.color);
      const colored = await page.evaluate(STYLE_OF, [true, "הערה בתוך צבע"]);
      record("anchor style: a note anchored in a colour is not coloured", colored && colored.color === "rgb(17, 24, 39)", colored?.color);
      record("anchor style: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- family: a table cell draws the same inline marks as the body
  {
    const doc =
      "פסקה\n\n" +
      "#טבלה(\n  עמודות: 2,\n" +
      '  תא[רגיל #הדגשה[מודגש] #נטוי[נטוי] #קו_חוצה[מחוק] #קוד[קוד] #ציטוט[ציטוט] #מקור[מקור] #צבע(rgb("#b91c1c"))[צבע] #סימון[סימון] #גופן_שונה[אחר] #גודל_גופן(18pt)[גדול] #הזחה[הזחה] #אזהרה[אזהרה] #הצלחה[הצלחה] #תיבה[תיבה] #עילי[עילי] #תחתי[תחתי] #מרווח_אותיות[מרווח]],\n' +
      "  תא[ב],\n)\n";
    const win = await openDerived(app, "table.ksav", doc, "פסקה");
    const { page, errors, close } = win;
    try {
      const classes = await page.evaluate(() => {
        const cell = document.querySelector(".pm-tbl td");
        return cell ? [...new Set([...cell.querySelectorAll("*")].map((e) => e.className).filter(Boolean))] : [];
      });
      const wanted = ["pm-strike", "pm-code", "pm-quote", "pm-source", "pm-color", "pm-mark", "pm-otherfont", "pm-big", "pm-indent", "pm-warn", "pm-ok", "pm-box", "pm-sup", "pm-sub", "pm-tracked"];
      const missing = wanted.filter((c) => !classes.includes(c));
      record("table cell: every inline mark keeps the body's class", missing.length === 0, `missing ${missing.join(", ")}`);
      const styles = await page.evaluate(() => {
        const cell = document.querySelector(".pm-tbl td");
        const of = (sel) => {
          const el = cell?.querySelector(sel);
          if (!el) return null;
          const c = getComputedStyle(el);
          return { fontStyle: c.fontStyle, decoration: c.textDecorationLine, background: c.backgroundColor, padding: c.padding };
        };
        return { quote: of(".pm-quote"), source: of(".pm-source"), code: of(".pm-code"), strike: of(".pm-strike"), warn: of(".pm-warn"), box: of(".pm-box"), sup: of(".pm-sup") };
      });
      record("table cell: a quote is still italic", styles.quote?.fontStyle === "italic", styles.quote?.fontStyle);
      record("table cell: a code run keeps its fill and padding", !!styles.code && styles.code.background !== "rgba(0, 0, 0, 0)" && styles.code.padding !== "0px", JSON.stringify(styles.code));
      record("table cell: a strike is still struck", styles.strike?.decoration === "line-through", styles.strike?.decoration);
      record("table cell: a warn keeps its band", !!styles.warn && styles.warn.background !== "rgba(0, 0, 0, 0)", styles.warn?.background);
      record("table cell: a box keeps its padding/border", !!styles.box && styles.box.padding !== "0px", styles.box?.padding);
      record("table cell: a superscript is the same .pm-sup", !!styles.sup, JSON.stringify(styles.sup));
      record("table cell: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- family: a note's number in the body agrees with the notes box, everywhere
  {
    const doc =
      "טקסט #הערה[חיצונית #הערה[פנימית] עוד] ועוד #הערה[שנייה] סוף.\n\n" +
      "#טבלה(\n  עמודות: 2,\n  תא[#הערה[בטבלה]],\n  תא[ב],\n)\n\n" +
      "ואחרי #הערה[שלישית] סוף.\n";
    const win = await openDerived(app, "numbers.ksav", doc, "טקסט");
    const { page, errors, close } = win;
    try {
      const read = await page.evaluate(() => {
        const panes = [...document.querySelectorAll("[data-pane]")];
        const body = panes.find((p) => !p.querySelector(".cm-notes-list") && !p.querySelector(".notes-box-head"));
        const notesBoxes = panes.filter((p) => !!p.querySelector(".cm-notes-list") || !!p.querySelector(".notes-box-head"));
        return {
          markers: [...(body?.querySelectorAll(".pm-fn") ?? [])].map((s) => s.textContent.trim()),
          heads: notesBoxes.map((p) => [...p.querySelectorAll(".notes-box-head")].map((h) => h.textContent.replace(/\D+/g, ""))),
        };
      });
      record("note numbers: the body's chips are the notes box's numbers", JSON.stringify(read.markers) === JSON.stringify(["1", "3", "4", "5"]), `body ${JSON.stringify(read.markers)} vs heads ${JSON.stringify(read.heads)}`);
      record("note numbers: no chip is a star", !read.markers.includes("*"), JSON.stringify(read.markers));
      const depth1 = read.heads.find((h) => h.includes("4"));
      record("note numbers: the depth-1 notes box counts the table note", JSON.stringify(depth1) === JSON.stringify(["1", "3", "4", "5"]), JSON.stringify(read.heads));
      record("note numbers: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- family: parallel text is drawn, not shown as raw markup
  {
    const doc = 'פסקה\n\n#מקביל(פריסה: "טורים", עיגון: "עוגנים")[צד שמאל עם #הדגשה[מודגש]][צד ימין]\n';
    const win = await openDerived(app, "parallel.ksav", doc, "פסקה");
    const { page, errors, close } = win;
    try {
      const read = await page.evaluate(() => {
        const panes = [...document.querySelectorAll("[data-pane]")];
        const body = panes.find((p) => !p.querySelector(".cm-notes-list") && !p.querySelector(".notes-box-head"));
        const content = body?.querySelector(".cm-content");
        return { text: content?.innerText ?? "" };
      });
      record("parallel: both sides are on screen", read.text.includes("צד שמאל") && read.text.includes("צד ימין"), read.text.slice(0, 120));
      record("parallel: no command name is on screen", !read.text.includes("#מקביל") && !read.text.includes("מקביל("), read.text.slice(0, 120));
      record("parallel: no argument list is on screen", !read.text.includes("פריסה") && !read.text.includes("עיגון"), read.text.slice(0, 120));
      record("parallel: no brackets are on screen", !read.text.includes("[") && !read.text.includes("]"), read.text.slice(0, 120));
      record("parallel: nothing threw", errors.length === 0, errors.slice(0, 3).join(" | "));
    } finally {
      await close();
    }
  }

  // ---- family: colours are the colour written and stay legible in both themes
  {
    const doc = 'פסקה\n\n#צבע(rgb("#1565c0"))[כחול] ו#צבע(rgb("#b91c1c"))[אדום] ו#הוספה[נוסף] ו#מחיקה[נמחק]\n';
    for (const theme of ["light", "dark"]) {
      const win = await openDerived(app, `colors-${theme}.ksav`, doc, "פסקה", theme);
      const { page, errors, close } = win;
      try {
        const colors = await page.evaluate(() => {
          const body = [...document.querySelectorAll("[data-pane]")].find((p) => !p.querySelector(".cm-notes-list") && !p.querySelector(".notes-box-head"));
          return [...(body?.querySelectorAll(".pm-color, .pm-ins, .pm-del") ?? [])].map((e) => ({ cls: e.className, text: e.textContent, color: getComputedStyle(e).color }));
        });
        const blue = colors.find((c) => c.text === "כחול");
        const red = colors.find((c) => c.text === "אדום");
        if (theme === "light") {
          record('colour: #צבע(rgb("#1565c0")) is drawn blue', blue?.color === "rgb(21, 101, 192)", blue?.color);
          record('colour: #צבע(rgb("#b91c1c")) is drawn its red', red?.color === "rgb(185, 28, 28)", red?.color);
        }
        const bg = theme === "dark" ? "rgb(11, 18, 32)" : "rgb(251, 251, 253)";
        for (const c of colors) {
          const ratio = await page.evaluate(CONTRAST, [c.color, bg]);
          record(`colour (${theme}): '${c.text}' in .${c.cls} is legible (contrast ${ratio.toFixed(2)})`, ratio >= 4.5, `${c.color} on ${bg} = ${ratio.toFixed(2)}`);
        }
        record(`colour (${theme}): nothing threw`, errors.length === 0, errors.slice(0, 3).join(" | "));
      } finally {
        await close();
      }
    }
  }
} finally {
  await app.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`  ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
