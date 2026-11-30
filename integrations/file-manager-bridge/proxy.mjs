/* SPDX-License-Identifier: Apache-2.0 */
// proxy.mjs — puts CadCraft and an existing WebDAV file manager on one site (proof of concept, not part of upstream
// CadCraft): /cadcraft/ is the browser edition with cc-bridge-webdav.js put in its page, everything else is passed to
// the file manager as it is (its sign-in page, its WebDAV). In production the same is a few lines of nginx / Caddy
// config, and the edition can be served by anything (devshell/nophp's Go binary too). No dependencies.
//   node proxy.mjs <browser edition folder> <file manager URL> [port] [--host 0.0.0.0] [--dav …] [--principal …] [--csrf …]
// --host 0.0.0.0 lets others on the network open it (the file manager must accept that address: Nextcloud's
// trusted_domains; node nextcloud.mjs up --lan sets it).
//   node proxy.mjs ../../dist/cadcraft-browser-edition-vdev http://127.0.0.1:8080 8791      (Nextcloud's settings by default)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const HOST = opt('host', '127.0.0.1');
const DAV = opt('dav', '/remote.php/dav/files/{user}'), PRINCIPAL = opt('principal', '/remote.php/dav/'), CSRF = opt('csrf', '/csrftoken');
const [EDITION, UPSTREAM, PORT = '8791'] = args;
if (!EDITION || !UPSTREAM) { console.error('proxy: node proxy.mjs <browser edition folder> <file manager URL> [port]'); process.exit(2); }
const up = new URL(UPSTREAM);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const TAG = `<script src="/bridge/cc-bridge-webdav.js" data-dav="${attr(DAV)}"${PRINCIPAL ? ` data-principal="${attr(PRINCIPAL)}"` : ''}${CSRF ? ` data-csrf="${attr(CSRF)}"` : ''}></script>`;

function edition(req, res, url) {
  if (url.pathname === '/bridge/cc-bridge-webdav.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(HERE, 'cc-bridge-webdav.js'))); }
  const rel = decodeURIComponent(url.pathname.slice('/cadcraft/'.length)) || 'index.html';
  const abs = path.resolve(EDITION, rel);
  if (!abs.startsWith(path.resolve(EDITION)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); return res.end(); }
  let data = fs.readFileSync(abs);
  if (rel === 'index.html') data = Buffer.from(data.toString('utf8').replace('<head>', '<head>\n' + TAG));
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(abs)] || 'application/octet-stream' }); res.end(data);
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
  log(`CadCraft + ${UPSTREAM} on ` + lan.map((a) => `http://${a}:${PORT}/`).join('  ') + '  (CadCraft at /cadcraft/)');
});
