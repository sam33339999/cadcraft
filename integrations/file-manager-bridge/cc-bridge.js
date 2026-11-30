/* SPDX-License-Identifier: Apache-2.0 */
/*
 * cc-bridge.js — proof of concept, not part of upstream CadCraft. Lets CadCraft's browser edition open and save files in
 * a file manager's storage, by offering the same bridge CadCraft Studio puts on the page (window.cadcraftDesktop,
 * app/host.js) — so the app itself is not changed. Load it before the app's modules (a classic <script> in <head>).
 * The bridge is Studio's internal contract (version 1), not a published API: run test.mjs after every upstream sync.
 * See README.md.
 *
 * Paths are the file manager's own: "/projects/plan.dwg". The server API (server.mjs is an example):
 *   GET    /api/fs?path=…         bytes (404 → not_found), ETag
 *   PUT    /api/fs?path=…         write; If-Match → 412 when the file changed since it was read
 *   POST   /api/fs?path=…&excl=1  create only if missing (409 when it exists)
 *   DELETE /api/fs?path=…
 *   GET    /api/stat?path=…       { size, mtime }, or null when there is no such file
 *   GET    /api/list?path=…       [{ name, dir }]
 *
 * Open a drawing: /cadcraft/?file=/projects/plan.dwg
 */
(() => {
  'use strict';
  const API = '/api';
  const q = (p) => encodeURIComponent(p);
  const etags = new Map();   // path → ETag of the version this page read or wrote (the drawing's; lock files are not checked)
  const fail = async (res, path) => {
    const code = res.status === 404 ? 'not_found' : res.status === 412 ? 'conflict' : res.status === 409 ? 'exists' : 'http_' + res.status;
    const why = code === 'conflict' ? `conflict: ${path} was changed by someone else since it was opened` : `${code}: ${path}`;
    const e = new Error(why); e.code = code; throw e;
  };
  const isLock = (p) => /\.(cclock|dwl2?)$/i.test(p);

  const pending = [];
  const start = new URLSearchParams(location.search).get('file');
  if (start) pending.push(start);

  window.cadcraftDesktop = {
    version: 1,

    async readFile(path) {
      const res = await fetch(`${API}/fs?path=${q(path)}`, { cache: 'no-store' });
      if (!res.ok) await fail(res, path);
      if (!isLock(path)) etags.set(path, res.headers.get('ETag'));
      return new Uint8Array(await res.arrayBuffer());
    },

    async writeFile(path, bytes) {
      const headers = { 'Content-Type': 'application/octet-stream' };
      if (!isLock(path) && etags.get(path)) headers['If-Match'] = etags.get(path);
      const res = await fetch(`${API}/fs?path=${q(path)}`, { method: 'PUT', headers, body: bytes });
      if (!res.ok) await fail(res, path);
      if (!isLock(path)) etags.set(path, res.headers.get('ETag'));
    },

    async createFileExclusive(path, bytes) {
      const res = await fetch(`${API}/fs?path=${q(path)}&excl=1`, { method: 'POST', body: bytes });
      if (res.status === 409) return false;
      if (!res.ok) await fail(res, path);
      return true;
    },

    async removeFile(path) {
      const res = await fetch(`${API}/fs?path=${q(path)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) await fail(res, path);
    },

    async stat(path) {
      const res = await fetch(`${API}/stat?path=${q(path)}`, { cache: 'no-store' });
      if (!res.ok) await fail(res, path);
      return res.json();   // null when there is no such file
    },

    async listDir(path) {
      const res = await fetch(`${API}/list?path=${q(path)}`, { cache: 'no-store' });
      if (!res.ok) await fail(res, path);
      return res.json();
    },

    // who is signed in: CadCraft writes it into the lock file and shows it to the next person who opens the drawing.
    // POC: ?user=<name>; a real file manager answers from its own session.
    account: { async status() { const name = new URLSearchParams(location.search).get('user'); return name ? { state: 'signed_in', user: { name } } : { state: 'signed_out' }; } },

    async launchFiles() { return pending.splice(0); },   // each path is handed over once
    onOpenFiles(cb) { this._open = cb; },

    // POC placeholders: a real integration shows the file manager's own picker here
    async openDialog() { const p = prompt('Open which file? (a path such as /projects/plan.dwg)'); return p ? [p] : null; },
    async saveDialog({ defaultPath } = {}) { return prompt('Save as (a path such as /projects/copy.dwg)', '/projects/' + (defaultPath || 'drawing.dwg')) || null; },
  };
})();
