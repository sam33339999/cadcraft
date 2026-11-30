/* SPDX-License-Identifier: Apache-2.0 */
/*
 * cc-bridge-webdav.js — proof of concept, not part of upstream CadCraft. cc-bridge.js for a file manager that speaks
 * WebDAV (Nextcloud, ownCloud, Seafile, a NAS, SFTPGo, …) instead of an API of its own: the same bridge CadCraft Studio
 * puts on the page (window.cadcraftDesktop, app/host.js), so the app itself is not changed. Load it before the app's
 * modules, on the same site as the WebDAV server (the browser sends its sign-in cookie; no cross-site requests):
 *
 *   <script src="/bridge/cc-bridge-webdav.js"
 *           data-dav="/remote.php/dav/files/{user}"     where the signed-in person's files are; {user} is their id
 *           data-principal="/remote.php/dav/"           where to ask who is signed in (RFC 5397); needed for {user}
 *           data-csrf="/csrftoken"></script>            optional: a URL answering { token }, sent as the requesttoken
 *                                                       header on changes (Nextcloud asks for it with a cookie sign-in)
 *
 * The values above are Nextcloud's. A WebDAV server without principals: data-dav="/dav" alone (the lock files then say
 * nobody in particular). The bridge is Studio's internal contract (version 1), not a published API: run test.mjs after
 * every upstream sync. See README.md.
 *
 *   readFile             GET                                   404 → not_found; keeps the ETag
 *   writeFile            PUT  If-Match: <ETag read>            412 → conflict (changed by someone else since)
 *   createFileExclusive  PUT  If-None-Match: *                 412 → false (it exists)
 *   removeFile           DELETE
 *   stat / listDir       PROPFIND Depth: 0 / 1
 *
 * Open a drawing: /cadcraft/?file=/projects/plan.dwg  (a path inside data-dav)
 */
(() => {
  'use strict';
  const cfg = document.currentScript?.dataset || {};
  const DAV = 'DAV:';
  const etags = new Map();   // path → ETag of the version this page read or wrote (the drawing's; lock files are not checked)
  const isLock = (p) => /\.(cclock|dwl2?)$/i.test(p);
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const fail = (res, path) => {
    const code = res.status === 404 ? 'not_found' : res.status === 412 ? 'conflict' : res.status === 409 ? 'exists' : 'http_' + res.status;
    const why = code === 'conflict' ? `conflict: ${path} was changed by someone else since it was opened` : `${code}: ${path}`;
    const e = new Error(why); e.code = code; throw e;
  };

  const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
  const prop = (el, name) => el.getElementsByTagNameNS(DAV, name)[0];
  async function propfind(url, depth, props) {
    const res = await fetch(url, { method: 'PROPFIND', headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8', ...(await token()) }, cache: 'no-store',
      body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>${props.map((p) => `<d:${p}/>`).join('')}</d:prop></d:propfind>` });
    return res;
  }
  /** a 207 multistatus → [{ href (decoded path), props of the 200 propstat }] */
  const responses = (doc) => [...doc.getElementsByTagNameNS(DAV, 'response')].map((r) => {
    const ok = [...r.getElementsByTagNameNS(DAV, 'propstat')].find((ps) => /\s200\s/.test(' ' + (prop(ps, 'status')?.textContent || '') + ' '));
    return { href: decode(new URL(prop(r, 'href').textContent.trim(), location.href).pathname), props: ok ? prop(ok, 'prop') : null };
  });
  const entryOf = (p) => p && {
    dir: !!prop(p, 'resourcetype')?.getElementsByTagNameNS(DAV, 'collection')[0],
    size: Number(prop(p, 'getcontentlength')?.textContent || 0),
    mtime: Date.parse(prop(p, 'getlastmodified')?.textContent || '') || null,
    etag: prop(p, 'getetag')?.textContent || null,
  };

  // who is signed in: their principal (current-user-principal) gives {user} and the name CadCraft writes in a lock
  let me = null;
  function whoAmI() {
    return me ??= (async () => {
      if (!cfg.principal) return null;
      const res = await propfind(cfg.principal, 0, ['current-user-principal']);
      if (res.status !== 207) return null;
      const href = prop(xml(await res.text()), 'current-user-principal')?.getElementsByTagNameNS(DAV, 'href')[0]?.textContent?.trim();
      if (!href) return null;
      const id = decode(href.replace(/\/+$/, '').split('/').pop());
      const pr = await propfind(href, 0, ['displayname']);
      const name = pr.status === 207 ? prop(xml(await pr.text()), 'displayname')?.textContent?.trim() : '';
      return { id, name: name || id };
    })();
  }
  let base = null;
  async function url(path) {
    base ??= (async () => {
      let b = cfg.dav || '/';
      if (b.includes('{user}')) { const u = await whoAmI(); if (!u) throw Object.assign(new Error('permission_needed: not signed in to the file manager'), { code: 'permission_needed' }); b = b.replace('{user}', encodeURIComponent(u.id)); }
      return b.replace(/\/+$/, '');
    })();
    return (await base) + String(path).split('/').map(encodeURIComponent).join('/');
  }
  let csrf = null;
  async function token() {
    if (!cfg.csrf) return {};
    csrf ??= fetch(cfg.csrf, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).then((j) => j.token || '').catch(() => '');
    const t = await csrf;
    return t ? { requesttoken: t } : {};
  }
  async function etagAfterWrite(res, path) {
    const t = res.headers.get('ETag') || res.headers.get('OC-ETag');
    if (t) return t;
    const st = await window.cadcraftDesktop.stat(path).catch(() => null);   // a server that does not say: ask
    return st?.etag || null;
  }

  const pending = [];
  const start = new URLSearchParams(location.search).get('file');
  if (start) pending.push(start);

  window.cadcraftDesktop = {
    version: 1,

    async readFile(path) {
      const res = await fetch(await url(path), { cache: 'no-store' });
      if (!res.ok) fail(res, path);
      if (!isLock(path)) etags.set(path, res.headers.get('ETag'));
      return new Uint8Array(await res.arrayBuffer());
    },

    async writeFile(path, bytes) {
      const headers = { 'Content-Type': 'application/octet-stream', ...(await token()) };
      if (!isLock(path) && etags.get(path)) headers['If-Match'] = etags.get(path);
      const res = await fetch(await url(path), { method: 'PUT', headers, body: bytes });
      if (!res.ok) fail(res, path);
      if (!isLock(path)) etags.set(path, await etagAfterWrite(res, path));
    },

    async createFileExclusive(path, bytes) {
      const res = await fetch(await url(path), { method: 'PUT', headers: { 'If-None-Match': '*', 'Content-Type': 'application/octet-stream', ...(await token()) }, body: bytes });
      if (res.status === 412) return false;
      if (!res.ok) fail(res, path);
      return true;
    },

    async removeFile(path) {
      const res = await fetch(await url(path), { method: 'DELETE', headers: await token() });
      if (!res.ok && res.status !== 404) fail(res, path);
    },

    async stat(path) {
      const res = await propfind(await url(path), 0, ['resourcetype', 'getcontentlength', 'getlastmodified', 'getetag']);
      if (res.status === 404) return null;   // missing: null, not an error
      if (res.status !== 207) fail(res, path);
      return entryOf(responses(xml(await res.text()))[0]?.props);
    },

    async listDir(path) {
      const u = await url(path);
      const res = await propfind(u, 1, ['resourcetype']);
      if (res.status !== 207) fail(res, path);
      const self = decode(new URL(u, location.href).pathname).replace(/\/+$/, '');
      return responses(xml(await res.text()))
        .filter((r) => r.href.replace(/\/+$/, '') !== self)
        .map((r) => ({ name: r.href.replace(/\/+$/, '').split('/').pop(), dir: !!entryOf(r.props)?.dir }));
    },

    account: { async status() { const u = await whoAmI().catch(() => null); return u ? { state: 'signed_in', user: { name: u.name } } : { state: 'signed_out' }; } },

    async launchFiles() { return pending.splice(0); },   // each path is handed over once
    onOpenFiles(cb) { this._open = cb; },

    // POC placeholders: a real integration shows the file manager's own picker here
    async openDialog() { const p = prompt('Open which file? (a path such as /projects/plan.dwg)'); return p ? [p] : null; },
    async saveDialog({ defaultPath } = {}) { return prompt('Save as (a path such as /projects/copy.dwg)', '/projects/' + (defaultPath || 'drawing.dwg')) || null; },
  };
})();
