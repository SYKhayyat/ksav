// The smallest `.docx` the importer reads: one stored (uncompressed) zip entry,
// `word/document.xml`, around one paragraph. Shared by the browser tests that
// answer a file dialog with a Word file (`importui`, `rules/fileactions`), so
// there is one copy of the zip arithmetic to get wrong.

/** A stored (uncompressed) `.docx` around one paragraph of Hebrew. */
export function docx(text) {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
  const name = "word/document.xml";
  const content = new TextEncoder().encode(xml);
  const nameBytes = new TextEncoder().encode(name);
  const LOCAL_EXTRA = 8;
  const CDIR_EXTRA = 0;

  const local = new Uint8Array(30 + nameBytes.length + LOCAL_EXTRA + content.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint32(18, content.length, true);
  lv.setUint32(22, content.length, true);
  lv.setUint16(26, nameBytes.length, true);
  lv.setUint16(28, LOCAL_EXTRA, true);
  local.set(nameBytes, 30);
  local.set(content, 30 + nameBytes.length + LOCAL_EXTRA);

  const cdir = new Uint8Array(46 + nameBytes.length + CDIR_EXTRA);
  const cv = new DataView(cdir.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint32(20, content.length, true);
  cv.setUint32(24, content.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint16(30, CDIR_EXTRA, true);
  cdir.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cdir.length, true);
  ev.setUint32(16, local.length, true);

  const zip = new Uint8Array(local.length + cdir.length + eocd.length);
  zip.set(local, 0);
  zip.set(cdir, local.length);
  zip.set(eocd, local.length + cdir.length);
  return [...zip];
}
