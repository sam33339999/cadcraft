#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * compare.mjs — do the PHP-free renderers print what PHP prints? Byte for byte, case by case (docs/nophp.md).
 *
 *   node devshell/nophp/compare.mjs --ref          (re)make the reference outputs with a real PHP: PHP_BIN if set, else
 *                                                  Docker php:8.3-cli; kept in .cc-nophp/ref/ (not committed)
 *   node devshell/nophp/compare.mjs                compare the Node and the Go version with the reference; exit 1 if any differs
 *     --only node|go     one of them           --quick   five languages instead of all of them
 *     --keep             write each differing output to .cc-nophp/out/<impl>/<case>.txt (to diff by hand)
 *
 * The Go version is built first (go build → .cc-nophp/bin/nophp); without Go it is skipped and says so.
 * Cases: devshell/render.php as serve.mjs and edition.mjs run it — the dev page (English, the pseudo-locale, every
 * app/lang/*.json by --lang, the cc_lang cookie and ?lang= by env), the browser edition's page (--edition dev, 0.12),
 * and a bad --edition (stderr and exit status are compared too); and fixtures/semantics.php, the PHP behaviour beyond
 * what the templates use today (floats, json_encode flags, comparisons, closures, warnings, version_compare…).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const CACHE = path.join(ROOT, '.cc-nophp');
const REF = path.join(CACHE, 'ref');
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const QUICK = args.includes('--quick');
const KEEP = args.includes('--keep');
const ONLY = opt('--only');
const RENDER = path.join(ROOT, 'devshell/render.php');
const SEMANTICS = path.join(HERE, 'fixtures/semantics.php');

function cases() {
  const locales = fs.readdirSync(path.join(ROOT, 'app/lang')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  const picked = QUICK ? locales.filter((l) => ['ar', 'es-MX', 'ja', 'ru', 'zh-Hant'].includes(l)) : locales;
  return [
    ['dev', [], {}],
    ['edition-dev', ['--edition', 'dev'], {}],
    ['edition-0.12', ['--edition', '0.12'], {}],
    ['edition-bad', ['--edition', 'x'], {}],
    ['en-XA', ['--lang', 'en-XA'], {}],
    ['cookie-ja', [], { CC_LANG_COOKIE: 'ja' }],
    ['query-de', [], { CC_LANG: 'de' }],
    ['cookie-bad-query-fr', [], { CC_LANG_COOKIE: 'no good', CC_LANG: 'fr' }],
    ['query-en-XA', [], { CC_LANG: 'en-XA' }],
    ['semantics', [], {}, SEMANTICS],
    ...picked.map((l) => ['lang-' + l, ['--lang', l], {}]),
  ];
}

function run(cmd, argv, env) {
  const e = { ...process.env, ...env };
  for (const k of ['CC_LANG', 'CC_LANG_COOKIE']) if (!(k in env)) delete e[k];
  const t = Date.now();
  const r = spawnSync(cmd, argv, { env: e, maxBuffer: 256 << 20, cwd: ROOT });
  if (r.error) throw r.error;
  return { out: r.stdout, err: r.stderr, status: r.status, ms: Date.now() - t };
}

function makeRef() {
  fs.rmSync(REF, { recursive: true, force: true });
  fs.mkdirSync(REF, { recursive: true });
  const list = cases();
  if (process.env.PHP_BIN) {
    for (const [name, a, env, script = RENDER] of list) {
      const r = run(process.env.PHP_BIN, [script, ...a], env);
      save(name, r);
    }
  } else {
    // one container for every case (a container per case costs a second each)
    const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
    const lines = ['set +e', 'php -v | head -1 > ' + q(REF + '/_version')];
    for (const [name, a, env, script = RENDER] of list) {
      const envs = Object.entries(env).map(([k, v]) => `${k}=${q(v)}`).join(' ');
      lines.push(`env ${envs} php ${q(script)} ${a.map(q).join(' ')} > ${q(REF + '/' + name + '.out')} 2> ${q(REF + '/' + name + '.err')}; echo $? > ${q(REF + '/' + name + '.status')}`);
    }
    fs.writeFileSync(path.join(CACHE, 'ref.sh'), lines.join('\n') + '\n');
    const r = spawnSync('docker', ['run', '--rm', '-u', `${process.getuid()}:${process.getgid()}`, '-v', `${ROOT}:${ROOT}`, '-w', ROOT,
      'php:8.3-cli', 'sh', path.join(CACHE, 'ref.sh')], { stdio: 'inherit' });
    if (r.status !== 0) { console.error('docker failed'); process.exit(1); }
  }
  console.log('reference: ' + fs.readFileSync(path.join(REF, '_version'), 'utf8').trim() + ', ' + list.length + ' cases in ' + path.relative(ROOT, REF));
  function save(name, r) {
    fs.writeFileSync(path.join(REF, name + '.out'), r.out);
    fs.writeFileSync(path.join(REF, name + '.err'), r.err);
    fs.writeFileSync(path.join(REF, name + '.status'), String(r.status) + '\n');
    fs.writeFileSync(path.join(REF, '_version'), String(spawnSync(process.env.PHP_BIN, ['-v']).stdout).split('\n')[0]);
  }
}

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i === n && a.length === b.length) return null;
  const ctx = (buf) => JSON.stringify(buf.subarray(Math.max(0, i - 80), i + 80).toString('utf8'));
  const line = a.subarray(0, i).toString('utf8').split('\n').length;
  return `first difference at byte ${i} (line ${line}; sizes ${a.length} vs ${b.length})\n      php : ${ctx(a)}\n      ours: ${ctx(b)}`;
}

function buildGo() {
  const go = spawnSync('go', ['version']);
  if (go.error) { console.log('go: not found, the Go version is skipped'); return null; }
  const bin = path.join(CACHE, 'bin', 'nophp');
  const t = Date.now();
  const r = spawnSync('go', ['build', '-o', bin, './cmd/nophp'], { cwd: path.join(HERE, 'go'), stdio: 'inherit' });
  if (r.status !== 0) { console.error('go build failed'); process.exit(1); }
  console.log(`go: built ${path.relative(ROOT, bin)} in ${Date.now() - t} ms`);
  return bin;
}

if (args.includes('--ref')) { makeRef(); process.exit(0); }
if (!fs.existsSync(path.join(REF, '_version'))) { console.error('no reference outputs yet: run with --ref first'); process.exit(1); }
console.log('reference: ' + fs.readFileSync(path.join(REF, '_version'), 'utf8').trim());

const impls = [];
if (!ONLY || ONLY === 'node') impls.push(['node', process.execPath, [path.join(HERE, 'node/php.mjs')]]);
if (!ONLY || ONLY === 'go') { const b = buildGo(); if (b) impls.push(['go', b, []]); }

let bad = 0;
for (const [impl, cmd, pre] of impls) {
  let same = 0, diff = 0, ms = 0;
  for (const [name, a, env, script = RENDER] of cases()) {
    const refOut = path.join(REF, name + '.out');
    if (!fs.existsSync(refOut)) { console.log(`  ${impl} ${name}: no reference (run --ref)`); diff++; continue; }
    const ref = { out: fs.readFileSync(refOut), err: fs.readFileSync(path.join(REF, name + '.err')), status: +fs.readFileSync(path.join(REF, name + '.status'), 'utf8') };
    const r = run(cmd, [...pre, script, ...a], env);
    ms += r.ms;
    const problems = [];
    const d1 = firstDiff(ref.out, r.out); if (d1) problems.push('stdout: ' + d1);
    const d2 = firstDiff(ref.err, r.err); if (d2) problems.push('stderr: ' + d2);
    if (ref.status !== r.status) problems.push(`exit status: php ${ref.status}, ours ${r.status}`);
    if (problems.length) {
      diff++;
      console.log(`  DIFF ${impl} ${name}\n    ` + problems.join('\n    '));
      if (KEEP) {
        const d = path.join(CACHE, 'out', impl);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, name + '.txt'), r.out);
        fs.writeFileSync(path.join(d, name + '.err.txt'), r.err);
      }
    } else same++;
  }
  console.log(`${impl}: ${same} the same, ${diff} different (${Math.round(ms / Math.max(1, same + diff))} ms a case)`);
  bad += diff;
}
process.exit(bad ? 1 : 0);
