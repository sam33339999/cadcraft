/* SPDX-License-Identifier: Apache-2.0 */
/**
 * runner.mjs — which program runs devshell/render.php (docs/nophp.md): serve.mjs and edition.mjs ask here.
 *
 *   CC_RENDER=php    PHP (PHP_BIN, else `php` on the PATH)
 *   CC_RENDER=node   devshell/nophp/node/php.mjs — the templates converted to JavaScript on the fly; nothing to install
 *   CC_RENDER=go     the Go binary (NOPHP_BIN, else .cc-nophp/bin/nophp, built from devshell/nophp/go when Go is there)
 *   unset            PHP when it is installed, else the Node version
 *
 * All three print the same page, byte for byte (devshell/nophp/compare.mjs checks it).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

/** → { name, cmd, pre } — run as cmd [...pre, script, ...args]; or { error } when the one asked for cannot run. */
export function phpRunner(want = process.env.CC_RENDER || '') {
  const php = process.env.PHP_BIN || 'php';
  if (want === '' ) want = spawnSync(php, ['-v']).error ? 'node' : 'php';
  if (want === 'php') return { name: 'php', cmd: php, pre: [] };
  if (want === 'node') return { name: 'node', cmd: process.execPath, pre: [path.join(HERE, 'node/php.mjs')] };
  if (want === 'go') {
    const bin = process.env.NOPHP_BIN || path.join(ROOT, '.cc-nophp/bin/nophp' + (process.platform === 'win32' ? '.exe' : ''));
    if (!process.env.NOPHP_BIN) {
      // (re)build when the sources are newer than the binary: a few seconds the first time, then nothing
      const newest = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((m, e) => Math.max(m, e.isDirectory() ? newest(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs), 0);
      const stale = !fs.existsSync(bin) || newest(path.join(HERE, 'go')) > fs.statSync(bin).mtimeMs;
      if (stale) {
        const r = spawnSync('go', ['build', '-o', bin, './cmd/nophp'], { cwd: path.join(HERE, 'go'), stdio: 'inherit' });
        if (r.error) return { error: 'CC_RENDER=go needs Go (https://go.dev/dl/) or a built binary in NOPHP_BIN' };
        if (r.status !== 0) return { error: 'go build failed in devshell/nophp/go' };
      }
    }
    return { name: 'go', cmd: bin, pre: [] };
  }
  return { error: `CC_RENDER=${want}: use php, node or go` };
}
