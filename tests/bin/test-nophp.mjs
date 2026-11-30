#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-nophp.mjs — the PHP-free renderers (devshell/nophp, docs/nophp.md) still print what PHP prints:
 *   semantics   devshell/nophp/fixtures/semantics.php (floats, json_encode flags, comparisons, closures, warnings,
 *               version_compare…) by the Node version and the Go version = semantics.expected.txt, PHP 8.3's output
 *   render.php  the dev page, the pseudo-locale, a translation and the 0.12 browser edition: Node = Go, and = PHP
 *               when PHP is installed
 * The Go parts need Go (they are skipped without it); the full byte-for-byte check against PHP for every language is
 * devshell/nophp/compare.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { phpRunner } = await import(pathToFileURL(path.join(REPO, 'devshell/nophp/runner.mjs')).href);
let passed = 0, failed = 0;
const check = (name, ok, info = '') => { if (ok) passed++; else { failed++; console.log('  FAIL ' + name + (info ? ': ' + info : '')); } };
const firstDiff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `at ${i}: ${JSON.stringify(a.slice(Math.max(0, i - 40), i + 40))} vs ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 40))}`; };

const runners = [phpRunner('node')];
const go = spawnSync('go', ['version']).error ? null : phpRunner('go');
if (go && !go.error) runners.push(go); else console.log('  (Go is not installed: the Go version is skipped)');
const php = spawnSync(process.env.PHP_BIN || 'php', ['-v']).error ? null : phpRunner('php');
const run = (r, script, args = []) => {
  const p = spawnSync(r.cmd, [...r.pre, script, ...args], { encoding: 'utf8', maxBuffer: 256 << 20, cwd: REPO });
  return { out: p.stdout, err: p.stderr, status: p.status };
};

// 1. semantics.php = PHP 8.3's output
const fixture = path.join(REPO, 'devshell/nophp/fixtures/semantics.php');
const expected = fs.readFileSync(path.join(REPO, 'devshell/nophp/fixtures/semantics.expected.txt'), 'utf8');
for (const r of runners) {
  const o = run(r, fixture);
  const got = o.out.split(fixture).join('{FILE}');
  check(`${r.name}: semantics.php = PHP's output`, got === expected && o.status === 0, o.err || firstDiff(expected, got));
}

// 2. render.php: the same page from each
const render = path.join(REPO, 'devshell/render.php');
for (const args of [[], ['--lang', 'en-XA'], ['--lang', 'ja'], ['--edition', '0.12']]) {
  const outs = runners.map((r) => [r.name, run(r, render, args)]);
  if (php) outs.push(['php', run(php, render, args)]);
  const [n0, o0] = outs[0];
  check(`${n0} render.php ${args.join(' ')}: a page`, o0.status === 0 && o0.out.startsWith('<!doctype html>') && o0.out.length > 500000, o0.err.slice(0, 300));
  for (const [n, o] of outs.slice(1)) check(`render.php ${args.join(' ')}: ${n} = ${n0}`, o.out === o0.out && o.err === o0.err && o.status === o0.status, firstDiff(o0.out, o.out));
}

console.log(`test-nophp: ${passed} passed, ${failed} failed (${[...runners.map((r) => r.name), ...(php ? ['php'] : [])].join(', ')})`);
process.exit(failed ? 1 : 0);
