#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * site-check.mjs — what getcadcraft.com serves for this version that the clone does not (docs/site-check.md).
 *
 * render.php and stubs.php are upstream's hand-written stand-ins for the site's app-shell.inc, app-bar.inc and AppBuilds,
 * which are not published; devshell/site/ is a copy synced at release time. Neither has a way to follow the site, so a
 * gap shows only as "it looks different". This puts the site's page for the same version next to the page render.php
 * prints, and the shell files the site serves next to devshell/site/, and lists what differs.
 *
 *   node devshell/site-check.mjs [--version 0.12.1] [--app] [--fix] [--site https://getcadcraft.com]
 *
 *   --version  the release to compare (default: the newest in README.md's badge); the site's page is /use/<slug>/<version>
 *   --app      also compare the app's own files the page loads (assets/apps/<slug>/<version>/…, about 800 requests)
 *   --fix      download the shell files and built-in layouts the clone does not have at all. Never overwrites a file and
 *              never touches render.php / stubs.php: what they print is for a person to port (the report says where).
 *
 * A file that differs is also held against upstream's snapshot (git `main`, else `origin/main`): "site is newer" = the site changed it after
 * the snapshot; "changed here" = the site still serves the snapshot and this clone changed it.
 * Differences explained in devshell/site-check.known.json are listed as known; anything else makes the exit code 1.
 * The local page is the browser edition's index.html, packed for the check by edition.mjs into a temporary folder (CC_RENDER as
 * everywhere; no PHP needed), or --local <file|url> (a running single binary, for example).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { phpRunner } from './nophp/runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SITE_DIR = path.join(HERE, 'site');
const VENDOR_DIR = path.join(HERE, 'vendor');
const UA = 'cadcraft-site-check';

const argv = process.argv.slice(2);
const opt = (n, d = null) => { const i = argv.indexOf('--' + n); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const die = (m) => { console.error('site-check: ' + m); process.exit(2); };

const app = JSON.parse(fs.readFileSync(path.join(HERE, 'app.json'), 'utf8')).app;
const SLUG = app.slug;
const SITE = String(opt('site', 'https://getcadcraft.com')).replace(/\/+$/, '');
const VERSION = String(opt('version', '') || (fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').match(new RegExp(`\\[!\\[${app.name} (\\d+\\.\\d+(?:\\.\\d+)?)\\]`)) || [])[1] || '');
if (!/^\d+\.\d+(\.\d+)?$/.test(VERSION)) die('--version x.y or x.y.z (none found in README.md)');
const WITH_APP = opt('app') === true;
const FIX = opt('fix') === true;
const known = JSON.parse(fs.readFileSync(path.join(HERE, 'site-check.known.json'), 'utf8'));

// ------------------------------------------------------------------ fetching (the site shows /whats-new once per new visitor)

let cookie = '';
async function get(url, asText = true) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, ...(cookie ? { cookie } : {}) }, redirect: 'follow' });
      const sc = r.headers.getSetCookie?.() || [];
      if (sc.length) cookie = [...new Map([...cookie.split('; ').filter(Boolean), ...sc.map((c) => c.split(';')[0])].map((c) => [c.split('=')[0], c])).values()].join('; ');
      if (!r.ok) return { status: r.status, body: null };
      return { status: r.status, body: asText ? await r.text() : Buffer.from(await r.arrayBuffer()) };
    } catch (e) { if (i === 2) return { status: 0, body: null, error: e.message }; }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } }));
  return out;
}

// ------------------------------------------------------------------ reading a page (plain regular expressions: the pages are our own, well formed)

const stripScripts = (h) => h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
const attrsOf = (tag) => { const m = {}; for (const a of tag.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) m[a[1]] = a[2] ?? ''; return m; };
function pageFacts(h) {
  const html = attrsOf((h.match(/<html\b([^>]*)>/i) || [])[1] || '');
  delete html.lang;   // the language the page was rendered in, not a difference
  const inline = [...h.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  // set by an inline script: a literal value as it is, anything else as "(script)"; H= / d= are the shorthands the site's scripts use for documentElement
  for (const m of inline.matchAll(/(?:document\.documentElement|\bH|\bd)\.setAttribute\(\s*["']([\w-]+)["']\s*,\s*(["'][^"']*["']|[^)]+)\)/g)) {
    const lit = /^["']([^"']*)["']$/.exec(m[2].trim());
    html[m[1]] = lit ? lit[1] : '(script)';
  }
  const body = new Set((((h.match(/<body\b[^>]*class="([^"]*)"/i) || [])[1]) || '').split(/\s+/).filter(Boolean));
  const json = {};
  for (const m of h.matchAll(/<script type="application\/json" id="([\w-]+)">([\s\S]*?)<\/script>/g)) { try { json[m[1]] = JSON.parse(m[2]); } catch { json[m[1]] = m[2]; } }
  const imports = (() => { const m = h.match(/<script type="importmap">([\s\S]*?)<\/script>/); try { return m ? JSON.parse(m[1]).imports || {} : {}; } catch { return {}; } })();
  const refs = [], preload = [];
  for (const m of h.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const a = attrsOf(m[2]); const u = a.src || a.href; if (!u || /^(https?:)?\/\//.test(u) && !u.startsWith(SITE)) continue;
    if (m[1].toLowerCase() === 'link' && !/stylesheet|modulepreload/.test(a.rel || '')) continue;
    (a.rel === 'modulepreload' ? preload : refs).push(u);
  }
  const bar = (h.match(/<header class="app-bar"[\s\S]*?<\/header>/) || [''])[0];
  const barParts = new Set([...stripScripts(bar).matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => /^app-bar-/.test(c)));
  const hooks = new Set([...stripScripts(h.replace(/<header class="app-bar"[\s\S]*?<\/header>/, '')).matchAll(/\s(data-[\w-]+)/g)].map((m) => m[1]));
  return { html, body, json, imports, refs, preload, barParts, hooks };
}
// one name for a URL on either page: no query, no leading ./ or /, the app's folder as APP/, a library's version as V
const norm = (u) => u.replace(SITE, '').replace(/[?#].*$/, '').replace(/^\.?\//, '')
  .replace(new RegExp(`^assets/apps/${SLUG}/[^/]+/`), 'APP/')
  .replace(/^assets\/js\/bootstrap\/current\//, 'assets/vendor/bootstrap/V/').replace(/^assets\/vendor\/([\w.-]+)\/[^/]+\//, 'assets/vendor/$1/V/')
  .replace(/^assets\/lang\/cache\/.*$/, 'assets/lang/cache/*').replace(/^(assets\/vendor\/.*)\.mjs$/, '$1.js');   // the edition renames .mjs (BUILDING.md)

// ------------------------------------------------------------------ the report

let fresh = 0;
const out = [];
const section = (t) => out.push('', '== ' + t);
function item(cat, key, text) {
  const k = known[cat] || {};
  const why = k[key] ?? Object.entries(k).find(([p]) => p.endsWith('*') && key.startsWith(p.slice(0, -1)))?.[1];
  if (why) out.push(`  known  ${text}  — ${why}`);
  else { fresh++; out.push(`  NEW    ${text}`); }
}
function setDiff(cat, a, b, label) {   // a = online, b = local
  for (const x of [...a].filter((x) => !b.has(x)).sort()) item(cat, 'online:' + x, `${label} only online: ${x}`);
  for (const x of [...b].filter((x) => !a.has(x)).sort()) item(cat, 'local:' + x, `${label} only here: ${x}`);
}
// upstream's snapshot: the branch that mirrors it, `main`, or `origin/main` in a clone that has only dev checked out
const UPSTREAM = ['main', 'origin/main'].find((r) => spawnSync('git', ['rev-parse', '--verify', '--quiet', r + '^{commit}'], { cwd: ROOT }).status === 0) || null;
const gitMain = (rel) => { if (!UPSTREAM) return null; try { return execFileSync('git', ['show', `${UPSTREAM}:${rel}`], { cwd: ROOT, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };

// ------------------------------------------------------------------ 1. the two pages

console.log(`site-check: ${app.name} ${VERSION} — ${SITE}/use/${SLUG}/${VERSION} against ${typeof opt('local') === 'string' ? opt('local') : `the browser edition (edition.mjs --version ${VERSION})`}`);
await get(`${SITE}/whats-new`);
const online = await get(`${SITE}/use/${SLUG}/${VERSION}`);
if (!online.body || !online.body.includes('class="app-bar"')) die(`no app page at ${SITE}/use/${SLUG}/${VERSION} (HTTP ${online.status}${online.error ? ', ' + online.error : ''})`);
const localPage = await (async () => {
  const src = opt('local');
  if (typeof src === 'string') return /^https?:/.test(src) ? (await get(src)).body : fs.readFileSync(src, 'utf8');
  // the page as the edition ships it: edition.mjs stages app.json with the shell libraries' versions before render.php runs
  const run = phpRunner();
  if (run.error) die(run.error);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-site-check-'));
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'edition.mjs'), '--version', VERSION, '--offline', '--out', tmp], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
    const dir = fs.readdirSync(tmp)[0];
    if (r.status !== 0 || !dir) die(`edition.mjs --version ${VERSION} (${run.name}) failed: ${(r.stderr || r.stdout || '').slice(-600)}`);
    return fs.readFileSync(path.join(tmp, dir, 'index.html'), 'utf8');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})();
if (!localPage || !localPage.includes('class="app-bar"')) die('the local page has no app bar');
const on = pageFacts(online.body), lo = pageFacts(localPage);

section('<html> attributes (render.php: the <html> tag and the inline scripts before </head>)');
for (const k of new Set([...Object.keys(on.html), ...Object.keys(lo.html)])) {
  if (on.html[k] === lo.html[k]) continue;
  item('html', `${k}=${on.html[k] ?? '∅'}|${lo.html[k] ?? '∅'}`, `${k}: online ${JSON.stringify(on.html[k] ?? null)}, here ${JSON.stringify(lo.html[k] ?? null)}`);
}
section('<body> classes (render.php: <body class>)');
setDiff('body', on.body, lo.body, 'class');

section('the app bar (render.php: <header class="app-bar">, the site\'s app-bar.inc)');
setDiff('appbar', on.barParts, lo.barParts, 'part');

section('embedded settings (render.php: <script type="application/json" id=…>)');
setDiff('json', new Set(Object.keys(on.json)), new Set(Object.keys(lo.json)), 'block');
const normDeep = (v) => typeof v === 'string' ? v.replace(SITE, '').replace(/^\.?\//, '').replace(new RegExp(`assets/apps/${SLUG}/[^/]+/`, 'g'), 'APP/') : Array.isArray(v) ? v.map(normDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normDeep(x)])) : v;
for (const id of Object.keys(on.json).filter((id) => id in lo.json).sort()) {
  const a = on.json[id], b = lo.json[id];
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) { if (a !== b) item('json', `${id}`, `${id}: differs`); continue; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (id === 'cc-workspace' && k === 'builtins') continue;   // compared file by file below
    if (JSON.stringify(normDeep(a[k])) === JSON.stringify(normDeep(b[k]))) continue;
    const show = (v) => { const s = JSON.stringify(normDeep(v)); return s === undefined ? '∅' : s.length > 90 ? s.slice(0, 87) + '…' : s; };
    item('json', `${id}.${k}`, `${id}.${k}: online ${show(a[k])}, here ${show(b[k])}`);
  }
}

section('shell scripts and stylesheets the page names (<script>, <link>, the import map, modulepreload; the app\'s own modules left out)');
const named = (f) => new Set([...f.refs, ...Object.values(f.imports), ...f.preload].map(norm).filter((p) => !p.startsWith('APP/')));
const onNamed = named(on), loNamed = named(lo);
const haveHere = (p) => !/\/V\/|\*/.test(p) && fs.existsSync(p.startsWith('assets/vendor/') ? path.join(VENDOR_DIR, p.slice(14)) : path.join(SITE_DIR, p));
const reached = [...onNamed].filter((p) => !loNamed.has(p) && haveHere(p));
setDiff('assets', new Set([...onNamed].filter((p) => !reached.includes(p))), loNamed, 'file');
if (reached.length) out.push(`  info   ${reached.length} more named only online whose file the edition has (the site names them in its import map; here a module imports them)`);

section('components (data- hooks in the page outside the app bar; a hook only online = markup from a site component not in render.php)');
// one line per component: data-about and its data-about-* together
const group = (set) => { const s = [...set].sort(); const g = new Map(); for (const h of s) { const root = s.find((r) => h !== r && h.startsWith(r + '-')) || h; g.set(root, (g.get(root) || 0) + (root === h ? 0 : 1)); } return g; };
const gOn = group(on.hooks), gLo = group(lo.hooks);
for (const [h, n] of gOn) if (!lo.hooks.has(h)) item('hooks', 'online:' + h, `hook only online: ${h}${n ? ` (+${n} ${h}-*)` : ''}`);
for (const [h, n] of gLo) if (!on.hooks.has(h)) item('hooks', 'local:' + h, `hook only here: ${h}${n ? ` (+${n} ${h}-*)` : ''}`);

// ------------------------------------------------------------------ 2. the files behind them

const shellPaths = [...new Set([...on.refs, ...Object.values(on.imports), ...on.preload].map((u) => u.replace(SITE, '').replace(/[?#].*$/, '').replace(/^\.?\//, '')))]
  .filter((p) => /^assets\/(js|css|vendor)\/.+\.(m?js|css)$/.test(p) && !/\/current\//.test(p)).sort();
const localOf = (p) => p.startsWith('assets/vendor/') ? path.join(VENDOR_DIR, p.slice('assets/vendor/'.length)) : path.join(SITE_DIR, p);
const repoRel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
const files = [];   // { rel (repo path), url, local (Buffer|null) }
for (const p of shellPaths) files.push({ cat: 'shell', rel: repoRel(localOf(p)), url: `${SITE}/${p}` });
const ws = on.json['cc-workspace'];
for (const [id, text] of Object.entries(ws?.builtins || {})) files.push({ cat: 'layout', rel: `devshell/site/assets/workspaces/${id}.ccworkspace.json`, text });
if (WITH_APP) for (const u of [...new Set([...on.preload, ...Object.values(on.imports), ...on.refs])]) {
  const m = u.replace(SITE, '').match(new RegExp(`^/?assets/apps/${SLUG}/[^/]+/([^?#]+)`)); if (m) files.push({ cat: 'app', rel: `app/${m[1]}`, url: `${SITE}/assets/apps/${SLUG}/${VERSION}/${m[1]}` });
}

section(`files: ${files.filter((f) => f.cat === 'shell').length} shell files, ${files.filter((f) => f.cat === 'layout').length} built-in layouts${WITH_APP ? `, ${files.filter((f) => f.cat === 'app').length} app files` : ' (app files: --app)'}`);
const got = await pool(files, 12, async (f) => f.text !== undefined ? Buffer.from(f.text) : (await get(f.url, false)).body);
let same = 0; const fixed = [], ours = [], pinned = [];
files.forEach((f, i) => {
  const remote = got[i], abs = path.join(ROOT, f.rel);
  if (!remote) { item('files', 'unreachable:' + f.rel, `${f.rel}: the site did not serve ${f.url}`); return; }
  if (!fs.existsSync(abs)) {
    if (FIX && !known.files?.['missing:' + f.rel]) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, remote); fixed.push(f.rel); out.push(`  fixed  ${f.rel}: added from the site`); return; }
    item('files', 'missing:' + f.rel, `${f.rel}: missing here (${f.cat}${known.files?.['missing:' + f.rel] ? '' : '; --fix adds it'})`); return;
  }
  const local = fs.readFileSync(abs);
  if (local.equals(remote)) { same++; return; }
  // the site freezes a release with its libraries' versions in place of /current/ (edition.mjs does the same when it packs): not a change
  const pin = (b) => b.toString('latin1').replace(/(\/assets\/vendor\/[\w.-]+\/)(current|\d+(?:\.\d+)+)\//g, '$1V/');
  if (pin(local) === pin(remote)) { same++; pinned.push(f.rel); return; }
  const snap = gitMain(f.rel);
  const who = !UPSTREAM ? 'differs (no main or origin/main here to tell whose change it is)' : !snap ? `not in upstream (${UPSTREAM})` : snap.equals(remote) ? 'changed here (the site still serves upstream\'s)' : snap.equals(local) ? 'site is newer than upstream\'s snapshot' : 'differs from the site and from upstream';
  if (snap && snap.equals(remote)) { ours.push(f.rel); return; }   // this clone's own change: the site still serves upstream's file
  item('files', 'differs:' + f.rel, `${f.rel}: ${who} (${local.length} → ${remote.length} bytes)`);
});
out.push(`  same   ${same} file(s), byte for byte${pinned.length ? ` (${pinned.length} once the site's pinned library versions are read as /current/: ${pinned.join(', ')})` : ''}`);
if (ours.length) out.push(`  info   ${ours.length} changed here, the site still serving upstream's: ${ours.join(', ')}`);

console.log(out.join('\n'));
console.log(`\n${fresh ? fresh + ' difference(s) not in devshell/site-check.known.json' : 'nothing new'}${fixed.length ? `; ${fixed.length} file(s) added` : ''}.`);
if (fixed.length) console.log('Added files are not committed; render.php may need to print them (re-run to see).');
process.exit(fresh ? 1 : 0);
