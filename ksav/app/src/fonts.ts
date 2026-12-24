// Which faces a writer can choose, and where each one came from.
//
// # The finding
//
// > *"The font dropdown is ugly. Named plainly, recorded plainly."*
//
// It was not a dropdown. It was a free-text box with a `datalist` hint and an
// unlabelled `+` beside it, which means the way to choose a font was to **type a
// family name exactly right** — and a family name is a string only the font file
// knows. Typed wrong, nothing says so: Typst falls back to a face it can find
// and the sefer is typeset in something nobody chose.
//
// The other half of the complaint is the list itself. Three names in a flat
// hint, with no way to tell that two of them ship with the application, that one
// is a monospace face for code rather than a body face for a sefer, or that the
// font the writer attached to this document last week is in there at all.
//
// # What this module is for
//
// The list, and one fact about each entry that the flat list threw away: **where
// it came from**. That is the difference between a face that will resolve on
// every machine this sefer is opened on, one that travels inside the document,
// and one that happens to be installed here — which is exactly the question a
// writer sending a kovetz to a printer needs answered, and the one the text box
// could not even be asked.
//
// The free-text route stays, because it has to: a font installed on this machine
// is real, Typst will find it, and no list the application can build knows its
// name. It is one option among the others now rather than the only way in.

/** Where a family comes from, which is what decides whether it will resolve elsewhere. */
export type FontSource =
  /** Compiled into the engine. Resolves on every machine, in every build. */
  | "bundled"
  /** Attached to this document, and travels with it. */
  | "document"
  /** Installed on this machine, named by hand. Resolves here and nowhere promised. */
  | "elsewhere";

export interface FontOption {
  name: string;
  source: FontSource;
}

/** The order the groups are offered in: surest first. */
export const SOURCES: readonly FontSource[] = ["bundled", "document", "elsewhere"];

/** A font attached to a document, as `docs.Asset` has it. */
interface Asset {
  name: string;
  kind: string;
  /** The base64 bytes, when they are on the record. */
  data?: string;
}

/**
 * How Typst looks a family up: the name inside the font file, not the file's
 * own name.
 *
 * The engine hands Typst the bytes directly (`engine_for`), so a face is known
 * by its OpenType `name` table — typographic family (name ID 16) when it has
 * one, else family (name ID 1). A file called `DavidLibre-Regular.ttf` is
 * therefore in the font book as `David Libre`, and a picker that offered the
 * file's stem offered a family that does not exist. Choosing it typed a name
 * Typst has never heard of, warned, and fell back to somebody else's face.
 *
 * Returns `null` for bytes this cannot read — not every attachment is an sfnt
 * file, and a test or a repair may hand over a bare name — so the caller can
 * use the stem as the least surprising fallback rather than dropping the font
 * out of the list entirely.
 */
function familyNamesFromFont(bytes: Uint8Array): string[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, false);
  const u32 = (at: number) => view.getUint32(at, false);
  const tag = (at: number) =>
    String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.byteLength < 12) return null;
  // An OpenType collection holds several faces at offsets; the ordinary sfnt
  // file is one face at zero. Every face Typst registers from the file is a
  // family a writer can choose.
  const offsets: number[] = [];
  if (tag(0) === "ttcf") {
    const count = u32(8);
    if (count > 256 || 12 + count * 4 > bytes.byteLength) return null;
    for (let i = 0; i < count; i++) offsets.push(u32(12 + i * 4));
  } else {
    offsets.push(0);
  }
  const families: string[] = [];
  const seen = new Set<string>();
  for (const base of offsets) {
    if (base + 12 > bytes.byteLength) continue;
    const tables = u16(base + 4);
    let nameOff = -1;
    let nameLen = 0;
    // A table directory is 16 bytes per record; a malformed count is refused
    // before it can index past the file.
    if (base + 12 + tables * 16 > bytes.byteLength) continue;
    for (let i = 0; i < tables; i++) {
      const at = base + 12 + i * 16;
      if (tag(at) !== "name") continue;
      nameOff = u32(at + 8);
      nameLen = u32(at + 12);
      break;
    }
    if (nameOff < 0 || nameOff + 6 > bytes.byteLength || nameLen < 6) continue;
    const end = Math.min(nameOff + nameLen, bytes.byteLength);
    const count = u16(nameOff + 2);
    const strings = nameOff + u16(nameOff + 4);
    const records = nameOff + 6 + count * 12;
    if (records > end) continue;
    const read = (platform: number, at: number, len: number): string => {
      const start = strings + at;
      if (start + len > end) return "";
      let out = "";
      if (platform === 0 || platform === 3) {
        for (let i = 0; i + 1 < len; i += 2) out += String.fromCharCode(u16(start + i));
      } else {
        for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]);
      }
      return out.replace(/\0/g, "").trim();
    };
    // Prefer an English Windows Unicode record, then any Unicode one, then
    // whatever the file has. Typographic family wins over family because it
    // is the one that does not carry the style ("Bold", "Italic") in it.
    const familiesByFace: { id: number; platform: number; language: number; name: string }[] = [];
    for (let i = 0; i < count; i++) {
      const at = nameOff + 6 + i * 12;
      const platform = u16(at);
      const language = u16(at + 4);
      const id = u16(at + 6);
      if (id !== 1 && id !== 16) continue;
      const name = read(platform, u16(at + 10), u16(at + 8));
      if (name) familiesByFace.push({ id, platform, language, name });
    }
    const pick = (id: number) => {
      const all = familiesByFace.filter((f) => f.id === id);
      return (
        all.find((f) => f.platform === 3 && f.language === 0x0409) ??
        all.find((f) => f.platform === 3) ??
        all.find((f) => f.platform === 0) ??
        all[0]
      )?.name;
    };
    const family = pick(16) ?? pick(1);
    if (family && !seen.has(family)) {
      seen.add(family);
      families.push(family);
    }
  }
  return families.length ? families : null;
}

/** Decode an asset payload as base64, tolerating a data-URL prefix. */
function decodeFontData(data: string): Uint8Array | null {
  const marker = data.indexOf(";base64,");
  let payload = (marker >= 0 ? data.slice(marker + 8) : data).replace(/\s+/g, "");
  if (!payload) return null;
  payload = payload.replace(/-/g, "+").replace(/_/g, "/");
  while (payload.length % 4) payload += "=";
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    // silent: a font blob that is not valid base64 cannot be read; the family falls back to the name the asset already carries.
    return null;
  }
}

/** The family name the font file itself carries, or the file's stem if unreadable. */
function familiesOf(asset: Asset): string[] {
  const stem = asset.name.replace(/\.[^.]+$/, "");
  const bytes = asset.data ? decodeFontData(asset.data) : null;
  return (bytes && familyNamesFromFont(bytes)) || (stem ? [stem] : []);
}

/**
 * A document's font assets, named as Typst will name them.
 *
 * The family is the name inside the font file, because that is what the engine
 * hands Typst — see [`familyNamesFromFont`]. A file attached without its bytes
 * on the record keeps its stem as the least wrong answer rather than vanishing
 * from the picker.
 */
export function documentFonts(assets: readonly Asset[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const asset of assets) {
    if (asset.kind !== "font") continue;
    for (const family of familiesOf(asset)) {
      if (seen.has(family)) continue;
      seen.add(family);
      out.push(family);
    }
  }
  return out;
}

/** Where this family comes from, as far as the application can tell. */
export function sourceOf(
  name: string,
  bundled: readonly string[],
  assets: readonly Asset[] = [],
): FontSource {
  if (bundled.includes(name)) return "bundled";
  if (documentFonts(assets).includes(name)) return "document";
  return "elsewhere";
}

/**
 * Every face the panel offers, in group order, with no duplicates.
 *
 * `current` is in the list whatever it is, which is the property that makes this
 * a `<select>` at all: a control that cannot show what is already chosen is a
 * control that silently changes it the moment somebody opens the panel. A family
 * typed by hand last week appears under *elsewhere*, named plainly, and stays
 * chosen.
 */
export function fontOptions(
  bundled: readonly string[],
  assets: readonly Asset[] = [],
  current = "",
): FontOption[] {
  const seen = new Set<string>();
  const out: FontOption[] = [];
  const add = (name: string, source: FontSource) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ name, source });
  };
  for (const name of bundled) add(name, "bundled");
  for (const name of documentFonts(assets)) add(name, "document");
  add(current, sourceOf(current, bundled, assets));
  return out;
}

/** The same list, split into the groups the panel draws as `<optgroup>`s. */
export function fontGroups(options: readonly FontOption[]): { source: FontSource; fonts: FontOption[] }[] {
  return SOURCES.map((source) => ({
    source,
    fonts: options.filter((f) => f.source === source),
  })).filter((g) => g.fonts.length > 0);
}
