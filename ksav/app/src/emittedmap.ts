// The emitted source map back to the document (#271).
export interface EmittedMap {
  offsets: number[];
  sourceLines: number[];
}
const tables = new WeakMap<object, EmittedMap>();
export function setHostMap(el: object, map: EmittedMap): void {
  tables.set(el, map);
}
export function hostMap(el: object | null | undefined): EmittedMap | undefined {
  return el ? tables.get(el) : undefined;
}
export function lineAtOffset(text: string, offset: number): number {
  const at = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
export function buildMap(offsets: number[], body: string): EmittedMap {
  return { offsets, sourceLines: offsets.map((off) => lineAtOffset(body, off)) };
}
export function emittedLineForSourceLine(sourceLines: number[], line: number): number {
  if (!sourceLines.length) return 0;
  for (let i = 0; i < sourceLines.length; i++) {
    if (sourceLines[i] >= line) return i;
  }
  return sourceLines.length - 1;
}
export function emittedLineForOffset(offsets: number[], offset: number): number {
  if (!offsets.length) return 0;
  let best = 0;
  let seen = offsets[0];
  for (let i = 0; i < offsets.length; i++) {
    if (offsets[i] <= offset) {
      if (i === 0 || offsets[i] !== seen) best = i;
      seen = offsets[i];
    } else break;
  }
  return best;
}
