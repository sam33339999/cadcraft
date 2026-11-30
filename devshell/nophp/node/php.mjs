#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * php.mjs — runs this repo's PHP page scripts without PHP (docs/nophp.md): `node devshell/nophp/node/php.mjs
 * devshell/render.php [--edition 0.12] [--lang ja] [--out f]` prints what `php devshell/render.php …` prints.
 *
 * The script and every template it requires are converted to JavaScript on first use (inc2js.mjs); stubs.php and
 * Lang.php are the hand-ported shell.mjs. The PHP functions they call are below, each with PHP's own result. A
 * function, class or syntax that is not here stops the page with its name, file and line: nothing is guessed.
 * Exit status as PHP's (255 for a fatal error, which is printed to stderr as "nophp: fatal: …").
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RT from './rt.mjs';
import { rt, PArray, PhpError, Exit } from './rt.mjs';
import { convert, ConvertError } from './inc2js.mjs';
import { R } from './fns.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const compiled = new Map();
rt.compile = (abs) => {
  const st = fs.statSync(abs);
  const hit = compiled.get(abs);
  if (hit && hit.mtime === st.mtimeMs) return hit.fn;
  const rel = path.relative(ROOT, abs).startsWith('..') ? abs : path.relative(ROOT, abs);
  const { js } = convert(fs.readFileSync(abs, 'utf8'), abs, rel);
  const factory = new Function('return ' + js.replace(/^\/\/.*\n/, '').replace(/^export default /, '') + `\n//# sourceURL=nophp:///${rel}.js`)();
  const fn = factory(R);
  compiled.set(abs, { mtime: st.mtimeMs, fn });
  return fn;
};

/** Run a PHP script as the php command line does → { stdout, stderr, status }. */
export function runScript(script, argv = [], env = null) {
  const abs = path.resolve(script);
  rt.globals.argv = PArray.list([script, ...argv]);
  rt.globals.argc = argv.length + 1;
  rt.sg._SERVER = PArray.obj({ argv: rt.globals.argv, argc: rt.globals.argc, SCRIPT_NAME: script, PHP_SELF: script });
  if (env) for (const [k, v] of Object.entries(env)) process.env[k] = v;
  let status = 0;
  try {
    RT.include(abs, rt.globals, false, 'php');
  } catch (e) {
    if (e instanceof Exit) status = e.code;
    else if (e instanceof PhpError) { rt.stderr.push('nophp: fatal: ' + e.message + '\n'); status = 255; }
    else if (e instanceof ConvertError) { rt.stderr.push('nophp: cannot convert ' + e.message + '\n'); status = 255; }
    else { rt.stderr.push('nophp: internal error: ' + (e.stack || e) + '\n'); status = 255; }
  }
  const stdout = rt.direct.join('') + rt.out.map((b) => b.join('')).join('');
  return { stdout, stderr: rt.stderr.join(''), status };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [script, ...argv] = process.argv.slice(2);
  if (!script) { console.error('usage: php.mjs <script.php> [args…]'); process.exit(2); }
  const r = runScript(script, argv);
  if (r.stdout) fs.writeSync(1, r.stdout);
  if (r.stderr) fs.writeSync(2, r.stderr);
  process.exitCode = r.status;
}
