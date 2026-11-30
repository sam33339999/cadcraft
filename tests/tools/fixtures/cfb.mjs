/* SPDX-License-Identifier: Apache-2.0 */
/*
 * ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
 * │ NOT UPSTREAM'S FILE. A STAND-IN WRITTEN FOR THIS FORK, FROM GUESSWORK.                                       │
 * │                                                                                                              │
 * │ Upstream's tests import tools/fixtures/cfb.mjs (bin/test-cadcraft-ole-images.mjs, bin/test-cadcraft.mjs,     │
 * │ cadcraft-test/make-ole-dxf.mjs), but upstream never published that file: it is only in getcadcraft.com's own │
 * │ checkout. This one was written on 2026-11-30 so the tests run in a clone. It is NOT a copy of the original.  │
 * │                                                                                                              │
 * │ - Its interface is inferred from how the tests call it: writeCfb([{ path, data }, …]) → bytes. The original  │
 * │   may take other arguments or options that no test here shows.                                               │
 * │ - Its layout (sector order, the shape of the directory tree, how storages are named in a path) is this       │
 * │   file's own choice, made from Microsoft's MS-CFB specification. The original's output may differ byte for   │
 * │   byte, so a fixture made with this file (make-ole-dxf.mjs → fixtures/dwg/ole-frame.dxf) may not match the   │
 * │   one upstream made.                                                                                         │
 * │ - What was checked: compound files it writes (8 cases: small, exactly 4096 bytes, 200 KB, 3 MB, 40 streams,  │
 * │   nested storages, an empty stream) read back byte for byte with Python's olefile in strict mode and with    │
 * │   app/ole.js readCfb. That shows it writes valid compound files, not that it behaves like the original.      │
 * │                                                                                                              │
 * │ If upstream ever publishes tools/fixtures/cfb.mjs, use theirs and delete this one.                           │
 * └──────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
 */
/**
 * cfb.mjs — writes an OLE2 compound file (MS-CFB, version 3: 512-byte sectors, 64-byte mini sectors) for the tests:
 * OLE objects in drawings carry one, and app/ole.js reads it.
 *
 *   writeCfb([{ path: '\u0001CompObj', data: Uint8Array }, { path: 'Storage/Stream', data }, …]) → Uint8Array
 *
 * A path's '/' separates storages; storages are made as needed. Streams under 4096 bytes go in the mini stream, the
 * rest in sectors of their own, as the format requires. Siblings are sorted the format's way (shorter name first, then
 * by upper-case code unit) and kept as a balanced tree, every node black: readers walk the tree, not the colours.
 * One FAT sector covers 128 sectors; up to 109 FAT sectors fit in the header (about 7 MB), more is refused.
 */

const SECTOR = 512, MINI = 64, CUTOFF = 4096;
const FREE = 0xffffffff, END = 0xfffffffe, FATSECT = 0xfffffffd, NOSTREAM = 0xffffffff;

/** The format's sibling order: shorter name first, then by upper-case UTF-16 code unit. */
function compareNames(a, b) {
  if (a.length !== b.length) return a.length - b.length;
  const A = a.toUpperCase(), B = b.toUpperCase();
  return A < B ? -1 : A > B ? 1 : 0;
}

export function writeCfb(streams) {
  // 1. the tree of storages and streams
  const root = { name: 'Root Entry', type: 5, kids: new Map() };
  for (const { path, data } of streams) {
    const parts = String(path).split('/').filter(Boolean);
    if (!parts.length) throw new Error('cfb: empty path');
    let at = root;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i], last = i === parts.length - 1;
      if (name.length > 31) throw new Error(`cfb: name longer than 31 characters: ${name}`);
      let node = at.kids.get(name);
      if (!node) at.kids.set(name, node = last ? { name, type: 2, data: Uint8Array.from(data ?? []) } : { name, type: 1, kids: new Map() });
      else if (last || node.type !== 1) throw new Error(`cfb: ${parts.slice(0, i + 1).join('/')} is given twice, or as both a stream and a storage`);
      at = node;
    }
  }

  // 2. directory entries: the root first, then each storage's children as a balanced tree
  const entries = [];
  const add = (node) => { node.id = entries.length; entries.push(node); node.left = node.right = node.child = NOSTREAM; };
  const tree = (kids) => {
    const sorted = [...kids.values()].sort((a, b) => compareNames(a.name, b.name));
    for (const k of sorted) add(k);
    const build = (lo, hi) => { if (lo > hi) return NOSTREAM; const m = (lo + hi) >> 1; sorted[m].left = build(lo, m - 1); sorted[m].right = build(m + 1, hi); return sorted[m].id; };
    const top = build(0, sorted.length - 1);
    for (const k of sorted) if (k.type === 1) k.child = tree(k.kids);
    return top;
  };
  add(root);
  root.child = tree(root.kids);

  // 3. stream contents: small streams into the mini stream, large ones into sectors of their own
  const small = [], large = [];
  for (const e of entries) if (e.type === 2) (e.data.length < CUTOFF ? small : large).push(e);
  const miniFat = [];
  let miniBytes = 0;
  for (const e of small) {
    if (!e.data.length) { e.start = END; continue; }   // an empty stream owns no sectors
    const n = Math.ceil(e.data.length / MINI);
    e.start = miniBytes / MINI;
    for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? END : e.start + i + 1);
    miniBytes += n * MINI;
  }
  const miniStream = new Uint8Array(miniBytes);
  for (const e of small) if (e.data.length) miniStream.set(e.data, e.start * MINI);

  // 4. lay out the sectors: FAT, directory, miniFAT, mini stream container, large streams
  const sectors = (bytes) => Math.ceil(bytes / SECTOR);
  const dirSectors = sectors(entries.length * 128);
  const miniFatSectors = sectors(miniFat.length * 4);
  const miniContainerSectors = sectors(miniBytes);
  const largeSectors = large.reduce((s, e) => s + sectors(e.data.length), 0);
  const rest = dirSectors + miniFatSectors + miniContainerSectors + largeSectors;
  let fatSectors = 1;
  while (fatSectors * (SECTOR / 4) < fatSectors + rest) fatSectors++;
  if (fatSectors > 109) throw new Error('cfb: too large for a header-only DIFAT (over 109 FAT sectors)');

  const total = fatSectors + rest;
  const fat = new Uint32Array(fatSectors * (SECTOR / 4)).fill(FREE);
  let next = 0;
  const chain = (n) => { if (!n) return END; const first = next; for (let i = 0; i < n; i++) fat[next + i] = i === n - 1 ? END : next + i + 1; next += n; return first; };
  for (let i = 0; i < fatSectors; i++) fat[next++] = FATSECT;
  const dirStart = chain(dirSectors);
  const miniFatStart = chain(miniFatSectors);
  root.start = chain(miniContainerSectors);
  root.size = miniBytes;
  for (const e of large) e.start = chain(sectors(e.data.length));
  for (const e of small) e.size = e.data.length;
  for (const e of large) e.size = e.data.length;

  // 5. write it
  const out = new Uint8Array(SECTOR * (1 + total)), dv = new DataView(out.buffer);
  const at = (sector) => SECTOR * (1 + sector);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  dv.setUint16(24, 0x3e, true);              // minor version
  dv.setUint16(26, 3, true);                 // major version 3
  dv.setUint16(28, 0xfffe, true);            // little-endian
  dv.setUint16(30, 9, true);                 // 2^9 = 512-byte sectors
  dv.setUint16(32, 6, true);                 // 2^6 = 64-byte mini sectors
  dv.setUint32(40, 0, true);                 // directory sectors: always 0 in version 3
  dv.setUint32(44, fatSectors, true);
  dv.setUint32(48, dirStart, true);
  dv.setUint32(56, CUTOFF, true);
  dv.setUint32(60, miniFatSectors ? miniFatStart : END, true);
  dv.setUint32(64, miniFatSectors, true);
  dv.setUint32(68, END, true);               // no DIFAT sectors
  dv.setUint32(72, 0, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + 4 * i, i < fatSectors ? i : FREE, true);

  for (let i = 0; i < fat.length; i++) dv.setUint32(at(0) + 4 * i, fat[i], true);

  const dirAt = at(dirStart);
  for (let i = 0; i < dirSectors * (SECTOR / 128); i++) {
    const o = dirAt + 128 * i, e = entries[i];
    if (!e) { dv.setUint32(o + 68, NOSTREAM, true); dv.setUint32(o + 72, NOSTREAM, true); dv.setUint32(o + 76, NOSTREAM, true); continue; }
    for (let k = 0; k < e.name.length; k++) dv.setUint16(o + 2 * k, e.name.charCodeAt(k), true);
    dv.setUint16(o + 64, 2 * (e.name.length + 1), true);
    out[o + 66] = e.type;
    out[o + 67] = 1;                         // black
    dv.setUint32(o + 68, e.left, true);
    dv.setUint32(o + 72, e.right, true);
    dv.setUint32(o + 76, e.child, true);
    if (e.type !== 1) { dv.setUint32(o + 116, e.size ? e.start : END, true); dv.setUint32(o + 120, e.size, true); }   // empty: ENDOFCHAIN
  }

  if (miniFatSectors) {
    const o = at(miniFatStart);
    for (let i = 0; i < miniFatSectors * (SECTOR / 4); i++) dv.setUint32(o + 4 * i, i < miniFat.length ? miniFat[i] : FREE, true);
  }
  if (miniContainerSectors) out.set(miniStream, at(root.start));
  for (const e of large) out.set(e.data, at(e.start));
  return out;
}
