/* SPDX-License-Identifier: Apache-2.0 */
/*
 * cc-bridge-webos.js — proof of concept, not part of upstream CadCraft. CadCraft's browser edition inside a Web OS
 * window (an iframe, same origin): opening and saving go to the parent page by postMessage, and the parent reads and
 * writes its own file store. Like cc-bridge.js it offers the bridge CadCraft Studio puts on the page
 * (window.cadcraftDesktop, app/host.js), so the app itself is not changed. Load it before the app's modules (a classic
 * <script> first in <head>). The bridge is Studio's internal contract (version 1), not a published API: rerun
 * test-webos.mjs after every upstream sync. The protocol is WEBOS.md (this folder), section 4.
 *
 * Open a drawing: /cadcraft/index.html?file=/projects/plan.dwg   (inside the Web OS window)
 */
(() => {
  'use strict';
  if (window.cadcraftDesktop) return;   // loaded twice, or inside Studio: one bridge only
  const VERSION = 1;
  const HELLO_WAIT_MS = 10000;
  const DIRTY_POLL_MS = 500;
  const parent = window.parent !== window ? window.parent : null;
  const origin = location.origin;
  const LOCK = /\.cclock$/i;
  const isLockFile = (p) => /\.(cclock|dwl2?)$/i.test(p);

  const err = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });

  // ---------------------------------------------------------------- the handshake (WEBOS.md 4.1)
  let helloDone, helloFailed;
  const ready = new Promise((ok, no) => { helloDone = ok; helloFailed = no; });
  ready.catch(() => {});   // each call reports it; an unhandled rejection here would only add noise
  let shaken = false;

  function tell(text) {   // a page that cannot work: say so instead of a blank editor
    const show = () => {
      if (document.getElementById('cc-webos-notice')) return;
      const box = document.createElement('div');
      box.id = 'cc-webos-notice';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;'
        + 'padding:24px;background:#fff;color:#333;font:15px/1.6 system-ui,sans-serif;text-align:center';
      box.textContent = text;
      document.body.appendChild(box);
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
  }

  if (!parent) {
    helloFailed(err('no_host', 'not inside Web OS'));
    tell('這個頁面要從 Web OS 開啟。');
  } else {
    const t = setTimeout(() => { if (!shaken) { helloFailed(err('no_host', 'Web OS did not answer')); tell('這個頁面要從 Web OS 開啟。'); } }, HELLO_WAIT_MS);
    ready.then(() => clearTimeout(t), () => clearTimeout(t));
  }

  // ---------------------------------------------------------------- calls (WEBOS.md 4.2)
  let seq = 0;
  const waiting = new Map();   // id → { ok, no, path }

  window.addEventListener('message', (ev) => {
    if (!parent || ev.source !== parent || ev.origin !== origin) return;
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'cadcraft:hello') {
      if (shaken) return;
      shaken = true;
      if (m.version === VERSION && !m.error) { helloDone(); startWatching(); }
      else helloFailed(err('unsupported', `Web OS speaks version ${m.version}, this page ${VERSION}`));
      return;
    }
    if (m.type === 'cadcraft:result') {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.ok) w.ok(m.value);
      else w.no(err(m.error?.code || 'unknown', `${w.path || ''} ${m.error?.message || ''}`.trim()));
    }
  });

  async function call(op, path, bytes, opts) {
    await ready;
    const id = ++seq;
    const msg = { type: 'cadcraft:call', id, op };
    if (path !== undefined) msg.path = path;
    if (opts !== undefined) msg.opts = opts;
    const transfer = [];
    if (bytes !== undefined) {
      // a copy, so the app's own array is not detached by the transfer
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      msg.bytes = u8.slice().buffer;
      transfer.push(msg.bytes);
    }
    return new Promise((ok, no) => {
      waiting.set(id, { ok, no, path });
      parent.postMessage(msg, origin, transfer);
    });
  }

  if (parent) parent.postMessage({ type: 'cadcraft:hello', version: VERSION }, origin);

  // ---------------------------------------------------------------- notices (WEBOS.md 4.3)
  // cadcraft:dirty — any open drawing with changes not yet written: the open one (window.cadcraft.doc, app/cadcraft.js)
  // and the other tabs (their ● marker, app/doctabs.js). Both are the app's internals, not an API.
  let lastDirty = null;
  function checkDirty() {
    if (!shaken) return;
    let dirty = false;
    try { dirty = !!window.cadcraft?.doc?.dirty || !!document.querySelector('.cc-doctab-dirty'); } catch { /* not up yet */ }
    if (dirty === lastDirty) return;
    lastDirty = dirty;
    parent.postMessage({ type: 'cadcraft:dirty', dirty }, origin);
  }
  // after a write the app marks the drawing saved on its next steps (app/save-ui.js): look again a little later
  const checkSoon = () => { setTimeout(checkDirty, 50); setTimeout(checkDirty, 300); };

  // cadcraft:documents — the drawings this window edits: the app keeps a "<path>.cclock" beside each one it opened or
  // saved, and gives it back when that tab closes (app/drawing-lock-ui.js). Exports (WBLOCK, eTransmit) take no lock.
  const documents = new Set();
  let sentDocuments = null;
  function sendDocuments() {
    const paths = [...documents];
    const key = JSON.stringify(paths);
    if (!shaken || key === sentDocuments) return;
    sentDocuments = key;
    parent.postMessage({ type: 'cadcraft:documents', paths }, origin);
  }
  function lockWritten(lockPath, bytes) {
    let released = false;
    try { released = JSON.parse(new TextDecoder().decode(bytes)).released === true; } catch { /* not ours to read */ }
    const doc = lockPath.replace(LOCK, '');
    if (released) documents.delete(doc); else documents.add(doc);
    sendDocuments();
  }
  function lockRemoved(lockPath) { documents.delete(lockPath.replace(LOCK, '')); sendDocuments(); }

  function startWatching() {
    checkDirty();
    sendDocuments();
    setInterval(checkDirty, DIRTY_POLL_MS);
  }

  // ---------------------------------------------------------------- the bridge CadCraft reads (app/host.js)
  const pending = [];
  const start = new URLSearchParams(location.search).get('file');
  if (start) pending.push(start);

  window.cadcraftDesktop = {
    version: 1,

    async readFile(path) {
      return new Uint8Array(await call('read', path));
    },

    async writeFile(path, bytes) {
      try { await call('write', path, bytes); }
      finally { if (!isLockFile(path)) checkSoon(); }
      if (LOCK.test(path)) lockWritten(path, bytes);
    },

    async createFileExclusive(path, bytes) {
      const made = await call('createExclusive', path, bytes);
      if (made && LOCK.test(path)) lockWritten(path, bytes);
      return made === true;
    },

    async removeFile(path) {
      await call('remove', path);
      if (LOCK.test(path)) lockRemoved(path);
    },

    async stat(path) {
      const st = await call('stat', path);
      return st ? { size: st.size, mtime: st.mtime, dir: !!st.dir } : null;
    },

    async listDir(path) {
      return (await call('list', path)).map((e) => ({ name: e.name, dir: !!e.dir }));
    },

    account: {
      async status() {
        try { const a = await call('account'); return a?.name ? { state: 'signed_in', user: { name: a.name } } : { state: 'signed_out' }; }
        catch { return { state: 'signed_out' }; }
      },
    },

    async launchFiles() { return pending.splice(0); },   // each path is handed over once
    onOpenFiles(cb) { this._open = cb; },

    // version 1 has no Web OS file picker: Open is a cancel; Save as asks Web OS for a free name beside the drawing
    async openDialog() { return null; },
    async saveDialog({ defaultPath, filters, title } = {}) {
      return (await call('saveDialog', undefined, undefined, { defaultPath, filters, title })) || null;
    },
  };
})();
