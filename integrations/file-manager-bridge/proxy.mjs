/* SPDX-License-Identifier: Apache-2.0 */
// proxy.mjs — puts CadCraft and an existing WebDAV file manager on one site (proof of concept, not part of upstream
// CadCraft): /cadcraft/ is the browser edition with cc-bridge-webdav.js put in its page, everything else is passed to
// the file manager as it is (its sign-in page, its WebDAV). In production the same is a few lines of nginx config
// (README.md). No dependencies. Where the edition comes from:
//   node proxy.mjs <browser edition folder> <file manager URL> [port]           read from a folder (devshell/edition.mjs)
//   node proxy.mjs --edition-url <URL> <file manager URL> [port]                 from a server of it: the Go single binary
//                                                                                (make server-run), /cadcraft/x → <URL>/x
// [--host 0.0.0.0] lets others on the network open it (the file manager must accept that address: Nextcloud's
// trusted_domains; node nextcloud.mjs up --lan sets it). [--dav …] [--principal …] [--csrf …]: cc-bridge-webdav.js's
// settings, Nextcloud's by default.
//   node proxy.mjs ../../dist/cadcraft-browser-edition-vdev http://127.0.0.1:8080 8791
//   node proxy.mjs --edition-url http://127.0.0.1:8000 http://127.0.0.1:8080 8791
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const HOST = opt('host', '127.0.0.1');
const EDITION_URL = opt('edition-url', '');
const DAV = opt('dav', '/remote.php/dav/files/{user}'), PRINCIPAL = opt('principal', '/remote.php/dav/'), CSRF = opt('csrf', '/csrftoken');
const [EDITION, UPSTREAM, PORT = '8791'] = EDITION_URL ? ['', ...args] : args;
if (!(EDITION || EDITION_URL) || !UPSTREAM) { console.error('proxy: node proxy.mjs (<browser edition folder> | --edition-url <URL>) <file manager URL> [port]'); process.exit(2); }
const up = new URL(UPSTREAM), ed = EDITION_URL ? new URL(EDITION_URL) : null;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const TAG = `<script src="/bridge/cc-bridge-webdav.js" data-dav="${attr(DAV)}"${PRINCIPAL ? ` data-principal="${attr(PRINCIPAL)}"` : ''}${CSRF ? ` data-csrf="${attr(CSRF)}"` : ''}></script>`;

const isPage = (rel) => rel === '' || rel === 'index.html';
const withTag = (html) => html.replace('<head>', '<head>\n' + TAG);

function edition(req, res, url) {
  if (url.pathname === '/bridge/cc-bridge-webdav.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(HERE, 'cc-bridge-webdav.js'))); }
  if (ed) return editionFromServer(req, res, url);
  const rel = decodeURIComponent(url.pathname.slice('/cadcraft/'.length)) || 'index.html';
  const abs = path.resolve(EDITION, rel);
  if (!abs.startsWith(path.resolve(EDITION)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); return res.end(); }
  let data = fs.readFileSync(abs);
  if (rel === 'index.html') data = Buffer.from(withTag(data.toString('utf8')));
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(abs)] || 'application/octet-stream' }); res.end(data);
}

// --edition-url: /cadcraft/x is <URL>/x. Every file is passed as it comes (gzip and all), except the page: asked for
// unpacked (the Go binary unpacks for a client that does not take gzip), the tag put in, sent with its new length.
function editionFromServer(req, res, url) {
  const rel = url.pathname.slice('/cadcraft/'.length), page = isPage(rel);
  const headers = { ...req.headers, host: ed.host };
  if (page) delete headers['accept-encoding'];
  const out = http.request({ host: ed.hostname, port: ed.port || 80, method: req.method, path: (ed.pathname.replace(/\/+$/, '') + '/' + rel) + url.search, headers }, (r) => {
    if (!page || r.statusCode !== 200) { res.writeHead(r.statusCode, r.headers); return r.pipe(res); }
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => {
      const body = Buffer.from(withTag(Buffer.concat(chunks).toString('utf8')));
      const h = { ...r.headers, 'content-length': String(body.length) };
      delete h.etag; delete h['last-modified']; delete h['content-encoding'];   // not the bytes the edition server has
      res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body);
    });
  });
  out.on('error', (e) => { log('ERROR edition', e.message); if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(out);
}

// to the file manager, Host and all: it builds its links and cookies for this site
function pass(req, res) {
  const out = http.request({ host: up.hostname, port: up.port || 80, method: req.method, path: req.url, headers: req.headers }, (r) => {
    if (/^(PUT|DELETE|MOVE|COPY)$/.test(req.method) && !req.url.startsWith('/cadcraft/')) log(req.method.padEnd(6), decodeURIComponent(req.url.split('?')[0]), r.statusCode);
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
  });
  out.on('error', (e) => { log('ERROR', e.message); if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(out);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/cadcraft') { res.writeHead(302, { Location: '/cadcraft/' + url.search }); return res.end(); }
    if (url.pathname.startsWith('/cadcraft/') || url.pathname.startsWith('/bridge/')) return edition(req, res, url);
    pass(req, res);
  } catch (e) { log('ERROR', e.message); if (!res.headersSent) res.writeHead(500); res.end(); }
}).listen(Number(PORT), HOST, () => {
  const lan = HOST === '0.0.0.0' ? Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address) : [HOST];
  log(`CadCraft (${EDITION_URL || EDITION}) + ${UPSTREAM} on ` + lan.map((a) => `http://${a}:${PORT}/`).join('  ') + '  (CadCraft at /cadcraft/)');
});
