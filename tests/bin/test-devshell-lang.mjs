#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-devshell-lang.mjs — the dev shell keeps the language picked in Settings › Global.
 *   serve.mjs langEnv   the cc_lang cookie and ?lang= reach render.php (CC_LANG_COOKIE, CC_LANG); anything else is dropped
 *   serve.mjs + render.php   the page comes in the cookie's language, the cookie wins over ?lang= (as on the site), and the
 *                       settings dialog shows the choice selected. Rendered by PHP or, without it, devshell/nophp (CC_RENDER)
 *                       and those checks say they were skipped.
 * Usage: node bin/test-devshell-lang.mjs   (from tests/ or the .cc-test mirror: the clone is two folders up either way)
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { langEnv, start } = await import(pathToFileURL(path.join(REPO, 'devshell/serve.mjs')).href);
const { phpRunner } = await import(pathToFileURL(path.join(REPO, 'devshell/nophp/runner.mjs')).href);

let failed = 0, passed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++; else { failed++; console.log('  FAIL ' + name + (detail ? ': ' + detail : '')); }
}
const q = (s) => new URLSearchParams(s);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. langEnv
check('cookie only', same(langEnv(q(''), 'cc_lang=es-MX'), { CC_LANG_COOKIE: 'es-MX' }));
check('cookie among others', same(langEnv(q(''), 'a=1; cc_lang=zh-Hant; b=2'), { CC_LANG_COOKIE: 'zh-Hant' }));
check('cookie and query', same(langEnv(q('lang=fr'), 'cc_lang=de'), { CC_LANG: 'fr', CC_LANG_COOKIE: 'de' }));
check('query only', same(langEnv(q('lang=fr'), undefined), { CC_LANG: 'fr' }));
check('empty cookie = Automatic', same(langEnv(q(''), 'cc_lang='), {}));
check('bad cookie dropped', same(langEnv(q(''), 'cc_lang=%3Cx%3E'), {}));
check('bad escape dropped', same(langEnv(q(''), 'cc_lang=%E0%A4%A'), {}));
check('other cookie name ignored', same(langEnv(q(''), 'xcc_lang=fr'), {}));

// 2. The page, through serve.mjs and render.php
const run = phpRunner();
if (run.error) {
  console.log('  (' + run.error + ': the page checks are skipped)');
} else {
  console.log('  (render.php run by ' + run.name + ')');
  const server = await start({ port: 0, host: '127.0.0.1', offline: true });
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const page = async (qs, cookie) => (await fetch(base + qs, { headers: cookie ? { cookie } : {} })).text();
  const htmlLang = (h) => (/<html lang="([^"]*)"/.exec(h) || [])[1];
  const picked = (h) => {
    const sel = (/<select id="shell-lang"[\s\S]*?<\/select>/.exec(h) || [''])[0];
    return (/<option value="([^"]*)"[^>]*\sselected/.exec(sel) || [])[1];
  };
  try {
    let h = await page('', 'cc_lang=es-MX');
    check('cookie: page in es-MX', htmlLang(h) === 'es-MX', htmlLang(h));
    check('cookie: es-MX selected in settings', picked(h) === 'es-MX', picked(h));
    h = await page('?lang=fr', 'cc_lang=es-MX');
    check('cookie wins over ?lang=', htmlLang(h) === 'es-MX', htmlLang(h));
    h = await page('?lang=fr');
    check('?lang= alone', htmlLang(h) === 'fr', htmlLang(h));
    check('?lang= alone: Automatic selected', picked(h) === '', picked(h));
    h = await page('');
    check('nothing: English', htmlLang(h) === 'en', htmlLang(h));
    h = await page('', 'cc_lang=xx-ZZ');
    check('a language with no file: English', htmlLang(h) === 'en', htmlLang(h));
  } finally {
    server.close();
  }
}

console.log(`test-devshell-lang: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
