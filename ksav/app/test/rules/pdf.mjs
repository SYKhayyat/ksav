// What a PDF shows, read from the file and not from the engine that wrote it.
//
// #358 compares Typst, LuaLaTeX and ConTeXt on the same document. Each engine
// has its own log and its own idea of what it did, so the comparison reads the
// one thing they all produce: the PDF. This is a small reader, enough for that
// and no more. It handles plain objects, object streams and Flate, walks the
// page tree in order, and plays each page's content stream, keeping the text
// state. What it returns per page is the runs of text: their size as drawn on
// the page, their text through the font's ToUnicode map, and how many glyphs
// were the font's `.notdef` (glyph 0, the box a reader sees as □).
//
// No dependency, on purpose. poppler is not on the CI runner, a PDF library is
// megabytes for four numbers, and the questions asked here are narrow enough to
// answer in one file.

import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

// ---- tokens and objects -------------------------------------------------

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...`()<>[]{}/%`].map((c) => c.charCodeAt(0)));

class Ref {
  constructor(n) {
    this.n = n;
  }
}
class Name {
  constructor(s) {
    this.s = s;
  }
}
class Op {
  constructor(s) {
    this.s = s;
  }
}

/** A reader over bytes that yields PDF objects. */
class Lexer {
  constructor(buf, pos = 0) {
    this.b = buf;
    this.i = pos;
  }
  skip() {
    const b = this.b;
    for (;;) {
      while (this.i < b.length && WS.has(b[this.i])) this.i++;
      if (b[this.i] === 37 /* % */) {
        while (this.i < b.length && b[this.i] !== 10 && b[this.i] !== 13) this.i++;
      } else return;
    }
  }
  token() {
    this.skip();
    const b = this.b;
    if (this.i >= b.length) return null;
    const c = b[this.i];
    if (c === 47 /* / */) {
      let j = ++this.i;
      while (j < b.length && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
      const raw = b.toString("latin1", this.i, j).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      this.i = j;
      return new Name(raw);
    }
    if (c === 40 /* ( */) return this.literal();
    if (c === 60 /* < */) {
      if (b[this.i + 1] === 60) {
        this.i += 2;
        return "<<";
      }
      const end = b.indexOf(62, this.i);
      const hex = b.toString("latin1", this.i + 1, end).replace(/\s/g, "");
      this.i = end + 1;
      return Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex");
    }
    if (c === 62 && b[this.i + 1] === 62) {
      this.i += 2;
      return ">>";
    }
    if (c === 91 || c === 93 || c === 123 || c === 125) {
      this.i++;
      return String.fromCharCode(c);
    }
    let j = this.i;
    while (j < b.length && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
    if (j === this.i) j++;
    const word = b.toString("latin1", this.i, j);
    this.i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return Number(word);
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    return new Op(word);
  }
  literal() {
    const b = this.b;
    const out = [];
    let depth = 0;
    this.i++;
    for (; this.i < b.length; this.i++) {
      const c = b[this.i];
      if (c === 92 /* \ */) {
        const n = b[++this.i];
        const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
        if (n in map) out.push(map[n]);
        else if (n >= 48 && n <= 55) {
          let v = 0,
            k = 0;
          while (k < 3 && b[this.i] >= 48 && b[this.i] <= 55) v = v * 8 + (b[this.i++] - 48), k++;
          this.i--;
          out.push(v & 255);
        } else if (n === 10 || n === 13) {
          if (n === 13 && b[this.i + 1] === 10) this.i++;
        } else out.push(n);
      } else if (c === 40) depth++, out.push(c);
      else if (c === 41) {
        if (depth-- === 0) {
          this.i++;
          return Buffer.from(out);
        }
        out.push(c);
      } else out.push(c);
    }
    return Buffer.from(out);
  }
  /** One object, with `N G R` folded into a reference. */
  object(tok = this.token()) {
    if (tok === "<<") {
      const d = {};
      for (;;) {
        const k = this.token();
        if (k === ">>" || k === null) return d;
        d[k.s] = this.object();
      }
    }
    if (tok === "[") {
      const a = [];
      for (;;) {
        const t = this.token();
        if (t === "]" || t === null) return a;
        a.push(this.object(t));
      }
    }
    if (typeof tok === "number" && Number.isInteger(tok)) {
      const save = this.i;
      const g = this.token();
      if (typeof g === "number") {
        const save2 = this.i;
        const r = this.token();
        if (r instanceof Op && r.s === "R") return new Ref(tok);
        this.i = save2;
      }
      this.i = save;
    }
    return tok;
  }
}

// ---- the file -----------------------------------------------------------

function decode(dict, bytes) {
  const filters = [].concat(dict.Filter ?? []).map((f) => f.s);
  for (const f of filters) {
    if (f === "FlateDecode") bytes = inflateSync(bytes);
    else throw new Error(`unsupported filter ${f}`);
  }
  return bytes;
}

/** Every object in the file, by number, streams decoded. */
function objects(buf) {
  const objs = new Map();
  const s = buf.toString("latin1");
  const head = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  const streams = [];
  while ((m = head.exec(s))) {
    const lx = new Lexer(buf, m.index + m[0].length);
    const value = lx.object();
    lx.skip();
    if (buf.toString("latin1", lx.i, lx.i + 6) === "stream") {
      let start = lx.i + 6;
      if (buf[start] === 13) start++;
      if (buf[start] === 10) start++;
      const len = typeof value.Length === "number" ? value.Length : null;
      const end = len !== null ? start + len : s.indexOf("endstream", start);
      streams.push([Number(m[1]), value, start, end]);
      head.lastIndex = end;
    } else objs.set(Number(m[1]), value);
  }
  for (const [n, dict, start, end] of streams) {
    const resolvedLen = dict.Length instanceof Ref ? objs.get(dict.Length.n) : null;
    const stop = typeof resolvedLen === "number" ? start + resolvedLen : end;
    let data;
    try {
      data = decode(dict, buf.subarray(start, stop));
    } catch {
      data = Buffer.alloc(0);
    }
    objs.set(n, { dict, data });
  }
  // Object streams: objects packed into one compressed stream.
  for (const [, o] of [...objs]) {
    if (!o?.dict || o.dict.Type?.s !== "ObjStm") continue;
    const lx = new Lexer(o.data);
    const pairs = [];
    for (let k = 0; k < o.dict.N; k++) pairs.push([lx.token(), lx.token()]);
    for (const [num, off] of pairs) {
      const inner = new Lexer(o.data, o.dict.First + off);
      if (!objs.has(num)) objs.set(num, inner.object());
    }
  }
  return objs;
}

// ---- fonts --------------------------------------------------------------

/** A font's byte width per code and its ToUnicode map. */
function fontOf(get, ref) {
  const f = get(ref);
  const twoByte = f.Subtype?.s === "Type0";
  const map = new Map();
  const tu = get(f.ToUnicode);
  if (tu?.data) {
    const text = tu.data.toString("latin1");
    const hex = (h) => parseInt(h, 16);
    const uni = (h) => {
      const bytes = Buffer.from(h, "hex");
      let out = "";
      for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.readUInt16BE(i));
      return out;
    };
    for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(hex(p[1]), uni(p[2]));
    for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g)) {
        const lo = hex(p[1]),
          hi = hex(p[2]);
        if (p[3].startsWith("[")) {
          const items = [...p[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => uni(x[1]));
          items.forEach((u, k) => map.set(lo + k, u));
        } else {
          const base = uni(p[3].slice(1, -1));
          const last = base.charCodeAt(base.length - 1);
          for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
        }
      }
  }
  // `ABCDEF+Name-Bold`: the subset tag is the writer's file, not the face.
  const name = (f.BaseFont?.s ?? "").replace(/^[A-Z]{6}\+/, "");
  return { twoByte, map, name };
}

/** A PDF text string: UTF-16BE behind its byte-order mark, else bytes. */
function utf16(buf) {
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode(buf.readUInt16BE(i));
    return out;
  }
  return buf.toString("latin1");
}

// ---- pages --------------------------------------------------------------

const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const ID = [1, 0, 0, 1, 0, 0];

/**
 * The runs of text on one page: `{ size, text, notdef, glyphs, font, slant, x, y }`, in
 * content order. `size` is the size the glyphs are drawn at, which is the font
 * size times the text and graphics matrices' scale: ConTeXt sets every font at
 * 10 and scales it with the matrix, so `Tf` alone would call every run body
 * text. `x` and `y` are where the run starts on the page, in points from the
 * bottom left, which is what puts a run on a line and a line on the page (#370).
 * `font` is the face's PostScript name without its subset tag. `slant` is the
 * run's horizontal shear: 0 upright, about 0.2 when Typst slants a face that has
 * no italic of its own.
 *
 * A marked-content span with an `/ActualText` replaces the text of the glyphs
 * inside it, once. Typst wraps every pointed cluster in one, because its
 * ToUnicode maps the mark's glyph to the whole cluster (`לִ`) and the base
 * glyph to its letter again (`ל`): read glyph by glyph, every pointed letter
 * came out twice. poppler honours the span, and so does this reader.
 */
function runsOf(get, page, resources, start = ID) {
  const fonts = new Map();
  const fontDict = get(resources?.Font) ?? {};
  for (const [name, ref] of Object.entries(fontDict)) fonts.set(name, fontOf(get, ref));
  const contents = [].concat(page.Contents ?? []).map((r) => get(r)?.data ?? Buffer.alloc(0));
  const lx = new Lexer(Buffer.concat(contents.flatMap((c) => [c, Buffer.from("\n")])));
  const runs = [];
  runs.pictures = [];
  let ctm = start,
    stack = [],
    tm = ID,
    tlm = ID,
    font = null,
    fsize = 0,
    leading = 0;
  // The marked-content spans open here: each the ActualText it carries (or
  // the one around it), and whether that text has been given to a run yet.
  const marked = [];
  const args = [];
  const show = (bytes) => {
    if (!font) return;
    const m = mul(tm, ctm);
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const size = Math.round(fsize * scale * 100) / 100;
    let text = "",
      notdef = 0,
      glyphs = 0;
    const step = font.twoByte ? 2 : 1;
    for (let i = 0; i + step - 1 < bytes.length; i += step) {
      const code = step === 2 ? bytes.readUInt16BE(i) : bytes[i];
      glyphs++;
      if (font.twoByte && code === 0) notdef++;
      text += font.map.get(code) ?? "";
    }
    const span = marked[marked.length - 1];
    if (span?.actual != null) {
      text = span.done ? "" : span.actual;
      span.done = true;
    }
    runs.push({ size, text, notdef, glyphs, font: font.name, slant: Math.round((m[2] / (m[3] || 1)) * 100) / 100, x: Math.round(m[4] * 10) / 10, y: Math.round(m[5] * 10) / 10 });
  };
  for (;;) {
    const t = lx.object();
    if (t === null && lx.i >= lx.b.length) break;
    if (!(t instanceof Op)) {
      args.push(t);
      continue;
    }
    const a = args.splice(0);
    switch (t.s) {
      case "q":
        stack.push(ctm);
        break;
      case "Q":
        ctm = stack.pop() ?? ID;
        break;
      case "cm":
        ctm = mul(a, ctm);
        break;
      case "BT":
        tm = tlm = ID;
        break;
      case "Tf":
        font = fonts.get(a[0]?.s) ?? null;
        fsize = a[1];
        break;
      case "Tm":
        tm = tlm = a;
        break;
      case "Td":
      case "TD":
        if (t.s === "TD") leading = -a[1];
        tm = tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm);
        break;
      case "TL":
        leading = a[0];
        break;
      case "T*":
        tm = tlm = mul([1, 0, 0, 1, 0, -leading], tlm);
        break;
      case "Tj":
      case "'":
      case '"':
        show(a[a.length - 1]);
        break;
      case "TJ":
        show(Buffer.concat((a[0] ?? []).filter((x) => Buffer.isBuffer(x))));
        break;
      case "BMC":
      case "BDC": {
        const props = t.s === "BDC" ? a[1] : null;
        const raw = props && typeof props === "object" && !(props instanceof Name) ? props.ActualText : undefined;
        const outer = marked[marked.length - 1];
        // A span inside an ActualText span is covered by the outer text.
        if (outer?.actual != null) marked.push(outer);
        else marked.push({ actual: Buffer.isBuffer(raw) ? utf16(raw) : null, done: false });
        break;
      }
      case "EMC":
        marked.pop();
        break;
      case "Do": {
        // An image fills the unit square. A form is content of its own: the
        // pictures in it are read, its text is not.
        const ref = (get(resources?.XObject) ?? {})[a[0]?.s];
        const dict = get(ref)?.dict;
        if (dict?.Subtype?.s === "Image") {
          const [p, r] = [mul([1, 0, 0, 1, 0, 0], ctm), mul([1, 0, 0, 1, 1, 1], ctm)];
          const to = (n) => Math.round(n * 10) / 10;
          runs.pictures.push({
            x: to(Math.min(p[4], r[4])),
            y: to(Math.min(p[5], r[5])),
            width: to(Math.abs(r[4] - p[4])),
            height: to(Math.abs(r[5] - p[5])),
          });
        } else if (dict?.Subtype?.s === "Form") {
          const inner = runsOf(get, { Contents: ref }, get(dict.Resources) ?? resources, mul(get(dict.Matrix) ?? ID, ctm));
          runs.pictures.push(...inner.pictures);
        }
        break;
      }
      case "BI": {
        // An inline image: skip to EI.
        const end = lx.b.indexOf("EI", lx.i);
        lx.i = end < 0 ? lx.b.length : end + 2;
        break;
      }
      default:
    }
  }
  return runs;
}

/**
 * The pages of a PDF, in order, each a list of runs. A page's `pictures` are
 * the images on it, `{ x, y, width, height }` in points from the bottom left.
 *
 * @param {string} file
 * @returns {{ size: number, text: string, notdef: number, glyphs: number, x: number, y: number }[][]}
 */
export function readPdf(file) {
  const buf = readFileSync(file);
  const objs = objects(buf);
  const get = (x) => (x instanceof Ref ? get(objs.get(x.n)) : x?.dict && !x.data ? x : x);
  const dictOf = (x) => {
    const v = get(x);
    return v?.dict && v.data ? v.dict : v;
  };
  // The catalogue: from the trailer, or from an XRef stream's dictionary.
  let root = null;
  const trailer = buf.toString("latin1").lastIndexOf("trailer");
  if (trailer >= 0) root = new Lexer(buf, trailer + 7).object().Root;
  if (!root) for (const o of objs.values()) if (o?.dict?.Type?.s === "XRef" && o.dict.Root) root = o.dict.Root;
  if (!root) for (const o of objs.values()) if (o?.Type?.s === "Catalog") root = o;
  const pages = [];
  const walk = (node, inherited) => {
    const d = dictOf(node);
    const res = d.Resources ? dictOf(d.Resources) : inherited;
    if (d.Type?.s === "Pages") for (const kid of d.Kids) walk(kid, res);
    else pages.push(runsOf(get, d, res));
  };
  walk(dictOf(root).Pages, null);
  return pages;
}

/** One run, as two prints are compared: its text, size and place, to 0.1 pt. */
const runKey = (r) => `${r.text} @${r.size.toFixed(1)} (${r.x.toFixed(1)}, ${r.y.toFixed(1)})`;

/**
 * The first place two prints (as `readPdf` gives them) differ, or "" when
 * they are the same, page by page and run by run.
 */
export function printDifference(a, b, [aName, bName] = ["the first", "the second"]) {
  if (a.length !== b.length) return `${aName} has ${a.length} pages, ${bName} ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    const x = a[i].map(runKey);
    const y = b[i].map(runKey);
    for (let j = 0; j < Math.max(x.length, y.length); j++)
      if (x[j] !== y[j]) return `page ${i + 1}, run ${j + 1}: ${aName} ${x[j] ?? "nothing"}, ${bName} ${y[j] ?? "nothing"}`;
  }
  return "";
}
