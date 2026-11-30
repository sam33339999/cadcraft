/* SPDX-License-Identifier: Apache-2.0 */
// server.mjs — an example file manager for cc-bridge.js (proof of concept, not part of upstream CadCraft): serves
// CadCraft's browser edition at /cadcraft/ with cc-bridge.js put in its page, and the file API cc-bridge.js calls, over
// a folder. No dependencies, no sign-in: a real file manager puts its own storage and permissions behind the same API.
//   node server.mjs <browser edition folder> <store folder> [port]     then open /cadcraft/?file=/some/drawing.dwg
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [EDITION, STORE, PORT = '8790'] = process.argv.slice(2);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

/** A store path ("/projects/plan.dwg") → a file inside STORE, or null when it would leave it. */
function inStore(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return null;
  const abs = path.resolve(STORE, '.' + p);
  return abs === path.resolve(STORE) || abs.startsWith(path.resolve(STORE) + path.sep) ? abs : null;
}
const etagOf = (buf) => '"' + crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32) + '"';
const body = (req) => new Promise((ok, no) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });

async function api(req, res, url) {
  const p = url.searchParams.get('path'), abs = inStore(p);
  if (!abs) { res.writeHead(400); return res.end('bad path'); }
  const route = url.pathname;
  if (route === '/api/stat') {
    if (!fs.existsSync(abs)) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('null'); }   // missing: null, not an error
    const st = fs.statSync(abs);
    res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ size: st.size, mtime: st.mtimeMs }));
  }
  if (route === '/api/list') {
    if (!fs.existsSync(abs)) { res.writeHead(404); return res.end(); }
    const list = fs.readdirSync(abs, { withFileTypes: true }).map((d) => ({ name: d.name, dir: d.isDirectory() }));
    res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(list));
  }
  if (route !== '/api/fs') { res.writeHead(404); return res.end(); }
  if (req.method === 'GET') {
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { log('GET   ', p, '404'); res.writeHead(404); return res.end(); }
    const buf = fs.readFileSync(abs);
    log('GET   ', p, buf.length + ' bytes');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: etagOf(buf), 'Cache-Control': 'no-store' }); return res.end(buf);
  }
  if (req.method === 'PUT') {
    const data = await body(req), want = req.headers['if-match'];
    if (want && fs.existsSync(abs) && etagOf(fs.readFileSync(abs)) !== want) { log('PUT   ', p, '412 changed since it was read'); res.writeHead(412); return res.end(); }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs + '.tmp', data); fs.renameSync(abs + '.tmp', abs);   // whole file or nothing
    log('PUT   ', p, data.length + ' bytes' + (want ? ' (If-Match ok)' : ''));
    res.writeHead(200, { ETag: etagOf(data) }); return res.end();
  }
  if (req.method === 'POST' && url.searchParams.get('excl') === '1') {
    const data = await body(req);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    try { fs.writeFileSync(abs, data, { flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') { log('CREATE', p, '409 exists'); res.writeHead(409); return res.end(); } throw e; }
    log('CREATE', p, data.length + ' bytes'); res.writeHead(201); return res.end();
  }
  if (req.method === 'DELETE') {
    if (!fs.existsSync(abs)) { res.writeHead(404); return res.end(); }
    fs.unlinkSync(abs); log('DELETE', p); res.writeHead(204); return res.end();
  }
  res.writeHead(405); res.end();
}

function staticFile(req, res, url) {
  if (url.pathname === '/bridge/cc-bridge.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(HERE, 'cc-bridge.js'))); }
  if (!url.pathname.startsWith('/cadcraft/')) { res.writeHead(302, { Location: '/cadcraft/' }); return res.end(); }
  let rel = decodeURIComponent(url.pathname.slice('/cadcraft/'.length)) || 'index.html';
  const abs = path.resolve(EDITION, rel);
  if (!abs.startsWith(path.resolve(EDITION)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); return res.end(); }
  let data = fs.readFileSync(abs);
  if (rel === 'index.html') data = Buffer.from(data.toString('utf8').replace('<head>', '<head>\n<script src="/bridge/cc-bridge.js"></script>'));
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(abs)] || 'application/octet-stream' }); res.end(data);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  (url.pathname.startsWith('/api/') ? api(req, res, url) : Promise.resolve(staticFile(req, res, url)))
    .catch((e) => { log('ERROR', e.message); if (!res.headersSent) res.writeHead(500); res.end(); });
}).listen(Number(PORT), '127.0.0.1', () => log(`file manager POC on http://127.0.0.1:${PORT}/cadcraft/  store=${STORE}`));
