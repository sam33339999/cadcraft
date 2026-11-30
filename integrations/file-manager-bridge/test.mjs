/* SPDX-License-Identifier: Apache-2.0 */
// test.mjs — drives the bridge in Chrome: open a drawing from the file manager's URL, edit, Ctrl+S back to the store, a
// save refused because someone changed the file, a second person told who has it open, DWG, the lock given back on
// close, and the saved DXF opened again. Starts its own server over a temporary store of fixtures (cc-bridge.js +
// server.mjs), or with --nextcloud the same checks against a Nextcloud in Docker (cc-bridge-webdav.js + proxy.mjs +
// nextcloud.mjs; each person signs in to Nextcloud first).
//
//   npm install                                   (playwright-core, in this folder only)
//   node test.mjs --edition <browser edition folder> [--nextcloud] [--chrome /usr/bin/google-chrome] [--port 8790] [--keep]
//   node test.mjs --nextcloud --edition-url http://127.0.0.1:8000     the edition from a server of it (the Go single
//                                                                      binary: make server-run), through proxy.mjs
//
// The edition folder is what `node devshell/edition.mjs` makes (dist/cadcraft-browser-edition-vdev/). Exit 1 if a check fails.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, '../..');
const EDITION = arg('edition', process.env.CC_EDITION);
const CHROME = arg('chrome', process.env.CHROME || '/usr/bin/google-chrome');
const EDITION_URL = arg('edition-url', '');
const NEXTCLOUD = process.argv.includes('--nextcloud') || !!EDITION_URL;
const PORT = arg('port', NEXTCLOUD ? '8791' : '8790');
if (!EDITION_URL && (!EDITION || !fs.existsSync(path.join(EDITION, 'index.html')))) { console.error('test: --edition <folder with the browser edition\'s index.html> is needed (node devshell/edition.mjs makes one)'); process.exit(2); }

// the store: two drawings from the repository's fixtures, in a temporary folder behind server.mjs + cc-bridge.js, or
// (--nextcloud) in a Nextcloud folder shared by everyone, behind proxy.mjs + cc-bridge-webdav.js
let store, server, STORE;
const serverLog = [];
if (NEXTCLOUD) {
  const nc = await import('./nextcloud.mjs');
  await nc.up({ trusted: [`127.0.0.1:${PORT}`], reset: true });
  store = { read: nc.read, write: nc.write, origin: `http://127.0.0.1:${PORT}`, password: nc.PASSWORD };
  server = spawn(process.execPath, [path.join(HERE, 'proxy.mjs'), ...(EDITION_URL ? ['--edition-url', EDITION_URL] : [EDITION]), nc.ORIGIN, PORT], { stdio: ['ignore', 'pipe', 'inherit'] });
} else {
  STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bridge-store-'));
  fs.mkdirSync(path.join(STORE, 'projects'));
  for (const f of ['base-plan.dxf', 'base-plan.dwg']) fs.copyFileSync(path.join(REPO, 'fixtures/dwg', f), path.join(STORE, 'projects', f));
  const at = (p) => path.join(STORE, p);
  store = { read: async (p) => (fs.existsSync(at(p)) ? fs.readFileSync(at(p)) : null), write: async (p, b) => fs.writeFileSync(at(p), b) };
  server = spawn(process.execPath, [path.join(HERE, 'server.mjs'), EDITION, STORE, PORT], { stdio: ['ignore', 'pipe', 'inherit'] });
}
server.stdout.on('data', (d) => serverLog.push(String(d)));
const BASE = `http://127.0.0.1:${PORT}/cadcraft/`;
for (let i = 0; i < 50 && !/ on http:/.test(serverLog.join('')); i++) await new Promise((r) => setTimeout(r, 100));
console.log(NEXTCLOUD ? 'store: Nextcloud (WebDAV), cc-bridge-webdav.js; edition: ' + (EDITION_URL || EDITION) : 'store: server.mjs, cc-bridge.js');

const results = [];
const check = (ok, name, extra = '') => { results.push(ok); console.log((ok ? '  ok   ' : '  FAIL ') + name + (extra ? '  — ' + extra : '')); };
const lineCount = (buf) => ((buf || Buffer.alloc(0)).toString('latin1').match(/\r?\n\s*0\r?\nLINE\r?\n/g) || []).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DXF = '/projects/base-plan.dxf', LOCK = DXF + '.cclock', DWG = '/projects/base-plan.dwg';

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
/** Someone opens `file` in a browser of their own (own storage), signed in to the file manager as `user`. */
async function person(user, file) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
  const page = await ctx.newPage();
  page.errs = []; page.miss = [];
  page.on('console', (m) => { if (m.type() === 'error') page.errs.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => page.errs.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() === 404 && r.url().startsWith(BASE)) page.miss.push(r.url().replace(BASE, '')); });
  if (NEXTCLOUD) {   // signed in to the file manager, as everyone using it is; the bridge asks it who that is
    await page.goto(store.origin + '/login');
    await page.locator('#user').fill(user.toLowerCase());
    await page.locator('#password').fill(store.password);
    await page.locator('button[type=submit]').first().click();
    await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 30000 });
    await page.goto(`${BASE}?file=${encodeURIComponent(file)}`);
  } else await page.goto(`${BASE}?file=${encodeURIComponent(file)}&user=${encodeURIComponent(user)}`);
  await page.waitForFunction(() => window.cadcraft?.doc, null, { timeout: 30000 });
  await sleep(3000);
  return { ctx, page };
}
const said = (page) => page.evaluate(() => document.querySelector('[class*=history]')?.innerText || '');
async function type(page, ...lines) { for (const l of lines) { await page.locator('#cc-cmd').fill(l); await page.keyboard.press('Enter'); await sleep(150); } }
async function save(page) { await page.locator('#cc-cmd').focus(); await page.keyboard.press('Control+s'); await sleep(2500); }

try {
  console.log('\n1. Open from the file manager, edit, Ctrl+S');
  const A = await person('Alice', '/projects/base-plan.dxf');
  const n0 = await A.page.evaluate(() => window.cadcraft.doc.count()), lines0 = lineCount(await store.read(DXF));
  check(n0 === 13, 'the drawing opened from the store (13 objects)', String(n0));
  const lock = async () => { const b = await store.read(LOCK); return b ? JSON.parse(b.toString('utf8')) : null; };
  const l1 = await lock();
  check(l1?.who === 'Alice', 'a lock beside it names Alice', l1?.who || 'no lock');
  await type(A.page, 'LINE', '0,0', '100,100', '');
  await save(A.page);
  const lines1 = lineCount(await store.read(DXF));
  check(lines1 === lines0 + 1, 'Ctrl+S wrote it back in place: one more LINE in the stored DXF', `${lines0} → ${lines1}`);
  check(/Saved \/projects\/base-plan\.dxf/.test(await said(A.page)), 'the app says it saved to the file manager\'s path, nothing was downloaded', (await said(A.page)).split('\n').slice(-2).join(' | '));

  console.log('\n2. Someone changes the file in the file manager, then Alice saves');
  await store.write(DXF, Buffer.concat([Buffer.from('999\r\nedited elsewhere\r\n'), await store.read(DXF)]));   // still a valid DXF, new ETag
  const before = await store.read(DXF);
  await type(A.page, 'LINE', '0,100', '100,0', '');
  await save(A.page);
  check(Buffer.compare(before, await store.read(DXF)) === 0, 'the other change is not overwritten (the server refused: 412)');
  check(/conflict: .*changed by someone else/i.test(await said(A.page)), 'the app tells Alice the save failed, and why', (await said(A.page)).split('\n').slice(-1).join(''));

  console.log('\n3. Bob opens the same drawing while Alice has it');
  const B = await person('Bob', '/projects/base-plan.dxf');
  const bobSees = await B.page.evaluate(() => [...document.querySelectorAll('.modal.show, [role=dialog]:not([hidden]), dialog[open]')].map((d) => d.innerText).join(' | ').replace(/\s+/g, ' ').slice(0, 300));
  check(/Alice has had base-plan\.dxf open/.test(bobSees), 'Bob is told Alice has it open, and offered read-only', bobSees);
  await B.ctx.close();

  console.log('\n4. DWG: open, edit, Ctrl+S');
  const dwg0 = await store.read(DWG);
  const C = await person('Carol', '/projects/base-plan.dwg');
  const c0 = await C.page.evaluate(() => window.cadcraft.doc.count());
  await type(C.page, 'LINE', '0,0', '50,50', '');
  await save(C.page);
  const dwg1 = await store.read(DWG);
  check(Buffer.compare(dwg0, dwg1) !== 0 && /^AC10\d\d/.test(dwg1.subarray(0, 6).toString('latin1')), 'saved in place as a DWG', dwg1.subarray(0, 6).toString('latin1') + ', ' + dwg0.length + ' → ' + dwg1.length + ' bytes');
  await C.ctx.close(); await sleep(1500);   // her lock goes with the tab, so the reopen is not asked about it
  const C2 = await person('Carol', '/projects/base-plan.dwg');
  const c2 = await C2.page.evaluate(() => window.cadcraft.doc.count());
  check(c2 === c0 + 1, 'reopened from the store: the new line is there', `${c0} → ${c2}`);
  await C2.ctx.close();

  console.log('\n5. Alice closes the tab');
  await A.page.close({ runBeforeUnload: true }); await sleep(1500);
  const l5 = await lock();
  check(!l5 || l5.released, 'her lock is given back', l5 ? JSON.stringify({ who: l5.who, released: l5.released }) : 'removed');

  console.log('\n6. What Alice saved opens again');
  const D = await person('Dana', '/projects/base-plan.dxf');
  const dn = await D.page.evaluate(() => window.cadcraft.doc.count());
  check(dn === 14, 'the stored DXF reopens: 13 objects and the line Alice saved', String(dn));
  await D.ctx.close();

  console.log('\nOn the page (looking like Studio)');
  console.log('  404s:', [...new Set(A.page.miss)].join(', ') || 'none');
  console.log('  console errors:', [...new Set(A.page.errs)].join(' || ') || 'none', '(a 412 is the refused save in step 2)');
  await A.ctx.close();
} finally {
  await browser.close();
  server.kill();
  if (process.argv.includes('--keep')) console.log('\nstore kept: ' + (STORE || 'the Nextcloud container (node nextcloud.mjs down removes it)') + '\nserver log:\n' + serverLog.join(''));
  else if (STORE) fs.rmSync(STORE, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
