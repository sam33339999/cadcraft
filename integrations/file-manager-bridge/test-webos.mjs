/* SPDX-License-Identifier: Apache-2.0 */
// test-webos.mjs — cc-bridge-webos.js in Chrome, inside a stand-in for the Web OS window (webos-fake-host.html), over a
// temporary store of fixtures. Checks the CadCraft side of WEBOS.md: the handshake, opening, dirty, Ctrl+S, a failed save,
// Save as, the drawings list (cadcraft:documents), a reload, DWG, and a page with no Web OS around it.
//
//   npm install                                   (playwright-core, in this folder only)
//   node test-webos.mjs --edition <browser edition folder> [--chrome /usr/bin/google-chrome] [--port 8794] [--keep]
//   node test-webos.mjs --edition <cadcraft-web-<version> folder from package-webos.sh>   the packed release itself
//   node test-webos.mjs --edition <folder> --serve      only the server: open http://127.0.0.1:8794/?file=/projects/base-plan.dxf
//
// Exit 1 if a check fails.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, '../..');
const EDITION = arg('edition', process.env.CC_EDITION);
const CHROME = arg('chrome', process.env.CHROME || '/usr/bin/google-chrome');
const PORT = Number(arg('port', '8794'));
const SERVE = process.argv.includes('--serve');
if (!EDITION || !fs.existsSync(path.join(EDITION, 'index.html'))) { console.error('test-webos: --edition <folder with the browser edition\'s index.html> is needed (node devshell/edition.mjs makes one)'); process.exit(2); }

// ---------------------------------------------------------------- the store and the server
const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-webos-store-'));
fs.mkdirSync(path.join(STORE, 'projects'));
for (const f of ['base-plan.dxf', 'base-plan.dwg']) fs.copyFileSync(path.join(REPO, 'fixtures/dwg', f), path.join(STORE, 'projects', f));
const inStore = (p) => {
  if (typeof p !== 'string' || !p.startsWith('/')) return null;
  const abs = path.resolve(STORE, '.' + p);
  return abs === path.resolve(STORE) || abs.startsWith(path.resolve(STORE) + path.sep) ? abs : null;
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const body = (req) => new Promise((ok, no) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });
const send = (res, status, data, type) => { res.writeHead(status, type ? { 'Content-Type': type, 'Cache-Control': 'no-store' } : {}); res.end(data); };

async function storeApi(req, res, url) {
  const abs = inStore(url.searchParams.get('path'));
  if (!abs) return send(res, 400, 'bad path');
  const exists = fs.existsSync(abs), op = url.pathname.slice('/store/'.length);
  if (op === 'read') return exists && !fs.statSync(abs).isDirectory() ? send(res, 200, fs.readFileSync(abs), 'application/octet-stream') : send(res, 404);
  if (op === 'stat') {
    if (!exists) return send(res, 200, 'null', 'application/json');
    const st = fs.statSync(abs);
    return send(res, 200, JSON.stringify({ size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() }), 'application/json');
  }
  if (op === 'list') return exists ? send(res, 200, JSON.stringify(fs.readdirSync(abs, { withFileTypes: true }).map((d) => ({ name: d.name, dir: d.isDirectory() }))), 'application/json') : send(res, 404);
  if (op === 'write') {
    const data = await body(req);
    if (exists && url.searchParams.get('overwrite') !== '1') return send(res, 409);
    if (data.length > 20 * 1024 * 1024) return send(res, 413);
    fs.writeFileSync(abs, data); return send(res, 200);
  }
  if (op === 'remove') { await body(req); if (exists) fs.unlinkSync(abs); return send(res, 200); }
  send(res, 404);
}
function staticFile(res, url) {
  if (url.pathname === '/') return send(res, 200, fs.readFileSync(path.join(HERE, 'webos-fake-host.html')), TYPES['.html']);
  if (url.pathname === '/bridge/cc-bridge-webos.js') return send(res, 200, fs.readFileSync(path.join(HERE, 'cc-bridge-webos.js')), TYPES['.js']);
  if (!url.pathname.startsWith('/cadcraft/')) return send(res, 404);
  const rel = decodeURIComponent(url.pathname.slice('/cadcraft/'.length)) || 'index.html';
  const abs = path.resolve(EDITION, rel);
  if (!abs.startsWith(path.resolve(EDITION)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return send(res, 404);
  let data = fs.readFileSync(abs);
  // a packed release (package-webos.sh) already loads its own copy; a plain edition gets this folder's
  if (rel === 'index.html' && !data.includes('cc-bridge-webos.js')) data = Buffer.from(data.toString('utf8').replace('<head>', '<head>\n<script src="/bridge/cc-bridge-webos.js"></script>'));
  send(res, 200, data, TYPES[path.extname(abs)] || 'application/octet-stream');
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  (url.pathname.startsWith('/store/') ? storeApi(req, res, url) : Promise.resolve(staticFile(res, url)))
    .catch((e) => { console.error('server:', e.message); if (!res.headersSent) res.writeHead(500); res.end(); });
});
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok));
const ORIGIN = `http://127.0.0.1:${PORT}`;
if (SERVE) { console.log(`fake Web OS on ${ORIGIN}/?file=/projects/base-plan.dxf  store=${STORE}`); await new Promise(() => {}); }

// ---------------------------------------------------------------- the checks
const { chromium } = await import('playwright-core');
const results = [];
const check = (ok, name, extra = '') => { results.push(!!ok); console.log((ok ? '  ok   ' : '  FAIL ') + name + (extra ? '  — ' + extra : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (fs.existsSync(path.join(STORE, p)) ? fs.readFileSync(path.join(STORE, p)) : null);
const lineCount = (buf) => ((buf || Buffer.alloc(0)).toString('latin1').match(/\r?\n\s*0\r?\nLINE\r?\n/g) || []).length;
const ls = () => fs.readdirSync(path.join(STORE, 'projects')).sort();
const DXF = '/projects/base-plan.dxf', DWG = '/projects/base-plan.dwg';

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const errs = [];
async function host(query) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  await page.goto(`${ORIGIN}/?${query}`);
  let frame = null;
  for (let i = 0; i < 100 && !frame; i++) { frame = page.frames().find((f) => f.url().includes('/cadcraft/')); if (!frame) await sleep(100); }
  return { ctx, page, frame };
}
async function opened(frame) { await frame.waitForFunction(() => window.cadcraft?.doc, null, { timeout: 30000 }); await sleep(3000); }
const log = (page) => page.evaluate(() => window.hostLog);
const lastDirty = async (page) => (await log(page)).filter((m) => m.type === 'cadcraft:dirty').pop()?.dirty;
const lastDocs = async (page) => (await log(page)).filter((m) => m.type === 'cadcraft:documents').pop()?.paths || [];
const bar = (page) => page.evaluate(() => document.getElementById('bar').innerText.replace(/\s+/g, ' ').trim());
const said = (frame) => frame.evaluate(() => document.querySelector('[class*=history]')?.innerText || '');
async function type(frame, ...lines) { for (const l of lines) { await frame.locator('#cc-cmd').fill(l); await frame.page().keyboard.press('Enter'); await sleep(150); } }
async function save(frame) { await frame.locator('#cc-cmd').focus(); await frame.page().keyboard.press('Control+s'); await sleep(2500); }

try {
  console.log('\n1. Open from Web OS');
  const A = await host('file=' + encodeURIComponent(DXF));
  await opened(A.frame);
  const l0 = await log(A.page);
  check(l0[0]?.type === 'cadcraft:hello' && l0[0]?.version === 1, 'the page says hello first, version 1');
  check(await A.frame.evaluate(() => window.cadcraft.doc.count()) === 13, 'the drawing opened through the host (13 objects)');
  check(l0.some((m) => m.op === 'read' && m.path === DXF), 'it was read with op "read" at the path Web OS gave');
  const lock = JSON.parse(read(DXF + '.cclock') || 'null');
  check(lock?.who === 'Alice', 'a lock beside it names the account Web OS gave', lock?.who || 'no lock');
  check((await lastDocs(A.page)).join() === DXF, 'cadcraft:documents lists the drawing', JSON.stringify(await lastDocs(A.page)));
  check((await lastDirty(A.page)) === false, 'cadcraft:dirty starts false');

  console.log('\n2. Edit, Ctrl+S');
  const lines0 = lineCount(read(DXF));
  await type(A.frame, 'LINE', '0,0', '100,100', ''); await sleep(800);
  check((await lastDirty(A.page)) === true, 'an edit sends dirty: true', await bar(A.page));
  await save(A.frame);
  check(lineCount(read(DXF)) === lines0 + 1, 'Ctrl+S wrote it back in place', `${lines0} → ${lineCount(read(DXF))} LINEs`);
  check((await lastDirty(A.page)) === false, 'and sends dirty: false', await bar(A.page));
  const lockWrites = (await log(A.page)).filter((m) => m.op && /\.cclock$/.test(m.path || '')).length;
  check(lockWrites > 0, 'lock files go through the same calls', lockWrites + ' calls');

  console.log('\n3. A save that fails');
  const before = read(DXF);
  await A.page.evaluate(() => { window.failNext = 'too_large'; });
  await type(A.frame, 'LINE', '0,100', '100,0', ''); await sleep(300);
  await save(A.frame);
  check(Buffer.compare(before, read(DXF)) === 0, 'the file is unchanged');
  check((await lastDirty(A.page)) === true, 'the drawing stays unsaved (dirty: true)', await bar(A.page));
  check(/too_large/.test(await said(A.frame)), 'CadCraft says the save failed, with the code', (await said(A.frame)).split('\n').slice(-1).join(''));
  await save(A.frame);
  check(lineCount(read(DXF)) === lineCount(before) + 1, 'saving again writes it', `${lineCount(before)} → ${lineCount(read(DXF))} LINEs`);
  check((await lastDirty(A.page)) === false && !/存檔失敗/.test(await bar(A.page)), 'saved: dirty false, no banner', await bar(A.page));

  console.log('\n4. Save as');
  const files0 = ls();
  await type(A.frame, 'SAVEAS');
  await A.frame.locator('dialog.cc-saveas button[data-key=ok]').click();
  await sleep(3000);
  const added = ls().filter((f) => !files0.includes(f) && !/\.(cclock|dwl2?)$/.test(f));
  check(added.length === 1, 'one new drawing beside it, under a free name', added.join(', ') || 'none');
  const asPath = '/projects/' + added[0];
  check((await log(A.page)).some((m) => m.op === 'saveDialog'), 'the name came from op "saveDialog"');
  check((await lastDocs(A.page)).includes(asPath), 'cadcraft:documents now has the new file', JSON.stringify(await lastDocs(A.page)));
  check(fs.existsSync(path.join(STORE, 'projects', added[0] + '.cclock')), 'and its lock is beside it');
  check((await bar(A.page)).startsWith(added[0]), 'the host titles the window with it', await bar(A.page));

  console.log('\n5. The page loads again (as a language change does)');
  await A.frame.evaluate(() => location.reload());
  await sleep(1000); await opened(A.frame);
  check((await log(A.page)).filter((m) => m.type === 'cadcraft:hello').length === 2, 'a second hello');
  check(await A.frame.evaluate(() => window.cadcraft.doc.count()) > 0, 'the drawing opens again');
  await A.ctx.close();

  console.log('\n6. DWG');
  const dwg0 = read(DWG);
  const B = await host('file=' + encodeURIComponent(DWG));
  await opened(B.frame);
  await type(B.frame, 'LINE', '0,0', '50,50', '');
  await save(B.frame);
  const dwg1 = read(DWG);
  check(Buffer.compare(dwg0, dwg1) !== 0 && /^AC10\d\d/.test(dwg1.subarray(0, 6).toString('latin1')), 'saved in place as a DWG', dwg1.subarray(0, 6).toString('latin1'));
  check(fs.existsSync(path.join(STORE, 'projects/base-plan.dwl')), 'the .dwl lock is beside it');
  await B.ctx.close();

  console.log('\n7. No Web OS around it');
  const ctx = await browser.newContext(); const p = await ctx.newPage();
  await p.goto(`${ORIGIN}/cadcraft/index.html?file=${encodeURIComponent(DXF)}`); await sleep(1500);
  check(/Web OS/.test(await p.locator('#cc-webos-notice').innerText().catch(() => '')), 'opened on its own: it says it needs Web OS');
  await ctx.close();
  const C = await host('nohello=1&file=' + encodeURIComponent(DXF));
  await sleep(11000);
  check(/Web OS/.test(await C.frame.locator('#cc-webos-notice').innerText().catch(() => '')), 'a host that never answers: the same, after 10 s');
  await C.ctx.close();
  const D = await host('hostVersion=2&file=' + encodeURIComponent(DXF));
  await sleep(6000);
  check(!(await log(D.page)).some((m) => m.type === 'cadcraft:call'), 'a host on another version: no calls are sent');
  await D.ctx.close();

  console.log('\nconsole errors:', [...new Set(errs)].join(' || ') || 'none', '(a too_large is the failed save in step 3)');
} finally {
  await browser.close();
  server.close();
  if (process.argv.includes('--keep')) console.log('\nstore kept: ' + STORE); else fs.rmSync(STORE, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
