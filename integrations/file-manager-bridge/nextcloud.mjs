/* SPDX-License-Identifier: Apache-2.0 */
// nextcloud.mjs — a throwaway Nextcloud in Docker to try cc-bridge-webdav.js against (proof of concept, not part of
// upstream CadCraft): four people (Alice, Bob, Carol, Dana) in a group that shares a folder /projects.
//   node nextcloud.mjs up      start it (the first time: pulls the image, ~1 GB, and installs, ~1 minute)
//   node nextcloud.mjs up --lan   and accept this computer's network addresses (for proxy.mjs --host 0.0.0.0)
//   node nextcloud.mjs up --reset put fresh copies of the drawings in /projects (the first time is always fresh)
//   (--trust host:port, more than once: another address it is opened by, as an nginx in front of it)
//   node nextcloud.mjs down    remove it and everything in it
// Then: node proxy.mjs ../../dist/cadcraft-browser-edition-vdev http://127.0.0.1:8080 and open
// http://127.0.0.1:8791/, sign in as alice / cc-bridge-pw-2026, then http://127.0.0.1:8791/cadcraft/?file=/projects/base-plan.dxf
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const NAME = 'cc-bridge-nextcloud', IMAGE = 'nextcloud:31-apache', PORT = 8080;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const ADMIN = ['admin', 'cc-bridge-admin-2026'], PASSWORD = 'cc-bridge-pw-2026';
export const PEOPLE = { alice: 'Alice', bob: 'Bob', carol: 'Carol', dana: 'Dana' };
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const occ = (args, env = {}) => {
  const r = docker('exec', '-u', 'www-data', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), NAME, 'php', 'occ', ...args);
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
};
const auth = 'Basic ' + Buffer.from(ADMIN.join(':')).toString('base64');
/** the shared folder as admin sees it, for the test to look at and change behind CadCraft's back */
export const dav = (p, init = {}) => fetch(`${ORIGIN}/remote.php/dav/files/admin${p.split('/').map(encodeURIComponent).join('/')}`, { ...init, headers: { Authorization: auth, ...init.headers } });
export async function read(p) { const r = await dav(p); return r.ok ? Buffer.from(await r.arrayBuffer()) : null; }
export async function write(p, buf) { const r = await dav(p, { method: 'PUT', body: buf }); if (!r.ok) throw new Error(`PUT ${p}: ${r.status}`); }

/** Start (or reuse) the container, set up the people and /projects; fresh copies of the fixtures in it the first time or with reset. */
export async function up({ trusted = ['127.0.0.1:8791'], reset = false } = {}) {
  if (docker('inspect', NAME).status !== 0) {
    console.log(`nextcloud: starting ${IMAGE} as ${NAME} on ${ORIGIN} (first time: pull + install, a minute or more)`);
    const r = docker('run', '-d', '--name', NAME, '-p', `127.0.0.1:${PORT}:80`, '-e', 'SQLITE_DATABASE=nextcloud',
      '-e', `NEXTCLOUD_ADMIN_USER=${ADMIN[0]}`, '-e', `NEXTCLOUD_ADMIN_PASSWORD=${ADMIN[1]}`,
      '-e', `NEXTCLOUD_TRUSTED_DOMAINS=127.0.0.1:${PORT} localhost ${trusted.join(' ')}`, IMAGE);
    if (r.status !== 0) throw new Error('docker run: ' + r.stderr);
  } else docker('start', NAME);
  for (let i = 0; ; i++) {
    const s = occ(['status', '--output=json']);
    if (s.ok && /"installed":true/.test(s.out)) break;
    if (i > 180) throw new Error('nextcloud: not installed after 3 minutes:\n' + docker('logs', '--tail', '30', NAME).stdout);
    await sleep(1000);
  }
  for (let i = 0; i < 60 && (await fetch(ORIGIN + '/status.php').catch(() => null))?.ok !== true; i++) await sleep(500);
  trusted.forEach((t, i) => occ(['config:system:set', 'trusted_domains', String(5 + i), `--value=${t}`]));
  occ(['app:disable', 'firstrunwizard']); occ(['app:disable', 'recommendations']);   // nothing in the way of the test's clicks
  occ(['group:add', 'team']);
  for (const [id, name] of Object.entries(PEOPLE)) {
    occ(['user:add', '--password-from-env', `--display-name=${name}`, '--group=team', id], { OC_PASS: PASSWORD });
  }
  if ((await dav('/projects', { method: 'PROPFIND', headers: { Depth: '0' } })).status === 404) {
    reset = true;
    await dav('/projects', { method: 'MKCOL' });
    const r = await fetch(`${ORIGIN}/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json`, { method: 'POST',
      headers: { Authorization: auth, 'OCS-APIRequest': 'true', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ path: '/projects', shareType: '1', shareWith: 'team', permissions: '31' }) });
    if (!r.ok) throw new Error('share /projects: ' + r.status + ' ' + await r.text());
  }
  if (!reset) return;
  // fresh drawings, no locks left from an earlier run
  const list = await dav('/projects', { method: 'PROPFIND', headers: { Depth: '1' } });
  for (const m of (await list.text()).matchAll(/<d:href>([^<]+)<\/d:href>/g)) {
    const name = decodeURIComponent(m[1].replace(/\/$/, '').split('/').pop());
    if (name !== 'projects') await dav('/projects/' + name, { method: 'DELETE' });
  }
  for (const f of ['base-plan.dxf', 'base-plan.dwg']) await write('/projects/' + f, fs.readFileSync(path.join(REPO, 'fixtures/dwg', f)));
}

export function down() { docker('rm', '-f', '-v', NAME); }

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const cmd = process.argv[2];
  const lan = process.argv.includes('--lan') ? Object.values((await import('node:os')).networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => `${a.address}:8791`) : [];
  const more = process.argv.flatMap((a, i, all) => (all[i - 1] === '--trust' ? [a] : []));
  if (cmd === 'up') { await up({ trusted: ['127.0.0.1:8791', ...lan, ...more], reset: process.argv.includes('--reset') }); console.log(`nextcloud: ready on ${ORIGIN}  people: ${Object.keys(PEOPLE).join(', ')} / ${PASSWORD}`); }
  else if (cmd === 'down') { down(); console.log('nextcloud: removed'); }
  else { console.error('node nextcloud.mjs up|down'); process.exit(2); }
}
