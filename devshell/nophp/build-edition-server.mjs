#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * build-edition-server.mjs — the browser edition and a web server in one binary (docs/nophp.md): renders the edition
 * (devshell/edition.mjs, by CC_RENDER: php, node or go), puts it in devshell/nophp/go/cmd/edition-server/site/ and
 * builds that package, which embeds it (go:embed). Needs Go.
 *
 *   node devshell/nophp/build-edition-server.mjs [--version 0.12] [--os linux|darwin|windows] [--arch amd64|arm64]
 *     → dist/cadcraft-edition-v0.12.0-<os>-<arch>[.exe]      run it, open http://127.0.0.1:8000/
 *     --keep-site   leave the edition in cmd/edition-server/site/ (it is removed after the build, so the repo stays small)
 *     --no-gzip     embed every file as it is (by default a file that packs well is embedded as name.gz and sent
 *                   with Content-Encoding: gzip: about a quarter of the size)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const version = opt('--version', '0.12');
const goos = opt('--os', process.platform === 'win32' ? 'windows' : process.platform);
const goarch = opt('--arch', process.arch === 'x64' ? 'amd64' : process.arch);
const die = (m) => { console.error('build-edition-server: ' + m); process.exit(1); };

const tmp = path.join(ROOT, '.cc-nophp/edition-build');
fs.rmSync(tmp, { recursive: true, force: true });
let t = Date.now();
const e = spawnSync(process.execPath, [path.join(ROOT, 'devshell/edition.mjs'), '--version', version, '--out', tmp], { stdio: 'inherit' });
if (e.status !== 0) die('edition.mjs failed');
const top = fs.readdirSync(tmp).find((n) => fs.statSync(path.join(tmp, n)).isDirectory());
console.log(`edition rendered in ${((Date.now() - t) / 1000).toFixed(1)} s`);

const site = path.join(HERE, 'go/cmd/edition-server/site');
for (const n of fs.readdirSync(site)) if (n !== 'README.txt') fs.rmSync(path.join(site, n), { recursive: true, force: true });
for (const n of fs.readdirSync(path.join(tmp, top))) fs.renameSync(path.join(tmp, top, n), path.join(site, n));
fs.rmSync(tmp, { recursive: true, force: true });
if (!args.includes('--no-gzip')) {
  let before = 0, after = 0, n = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else pack(p); } };
  const pack = (p) => {
    const b = fs.readFileSync(p);
    before += b.length;
    if (b.length < 1024 || /\.(gz|zip|png|jpe?g|webp|woff2?|ico)$/i.test(p)) { after += b.length; return; }
    const z = zlib.gzipSync(b, { level: 9 });
    if (z.length > b.length * 0.9) { after += b.length; return; }
    fs.writeFileSync(p + '.gz', z); fs.rmSync(p); after += z.length; n++;
  };
  walk(site);
  console.log(`gzip: ${n} files packed, ${(before / 1048576).toFixed(0)} MB → ${(after / 1048576).toFixed(0)} MB`);
}

const semver = /^\d+\.\d+$/.test(version) ? version + '.0' : version;
const out = path.join(ROOT, 'dist', `cadcraft-edition-v${semver}-${goos}-${goarch}` + (goos === 'windows' ? '.exe' : ''));
fs.mkdirSync(path.dirname(out), { recursive: true });
t = Date.now();
const b = spawnSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', out, './cmd/edition-server'],
  { cwd: path.join(HERE, 'go'), stdio: 'inherit', env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' } });
if (!args.includes('--keep-site')) for (const n of fs.readdirSync(site)) if (n !== 'README.txt') fs.rmSync(path.join(site, n), { recursive: true, force: true });
if (b.error) die('needs Go (https://go.dev/dl/)');
if (b.status !== 0) die('go build failed');
console.log(`${path.relative(ROOT, out)}: ${(fs.statSync(out).size / 1048576).toFixed(1)} MB, built in ${((Date.now() - t) / 1000).toFixed(1)} s`);
