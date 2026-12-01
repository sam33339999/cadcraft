/* SPDX-License-Identifier: Apache-2.0 */
/**
 * shell.mjs — devshell/stubs.php and devshell/site/core/classes/Lang.php, ported by hand (docs/nophp.md). They are
 * classes and helpers, not templates, so they are not converted: each is pinned to the sha256 of the PHP it was ported
 * from, and loading a changed one stops with "port it again" (NOPHP_ALLOW_CHANGED=1 to go on anyway).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  rt, PArray, PObj, PhpError, Exit, toStr, toBool, strictEq, jsonDecode, jsonEncode, htmlspecialchars, versionCompare, cmp,
  JSON_HEX_TAG, JSON_HEX_AMP, JSON_HEX_APOS, JSON_HEX_QUOT, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE, normKey,
} from './rt.mjs';

export const PORTED = {
  'stubs.php': 'f0b107bde3502de063999a80d34fc2aa1475b372e80f3793f6240702eb8e2bfd',
  'Lang.php': '159595f3e7d57773b1161fdabb3d53f56e019e731dcd07648cc6a267a4550a8b',
};
function pin(file) {
  const want = PORTED[path.basename(file)];
  const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (got !== want && process.env.NOPHP_ALLOW_CHANGED !== '1') {
    throw new PhpError(`${file} is not the file shell.mjs was ported from (sha256 ${got.slice(0, 12)}…, ported from ${want.slice(0, 12)}…): `
      + 'port the change to devshell/nophp/node/shell.mjs and devshell/nophp/go/shell.go, then update PORTED (NOPHP_ALLOW_CHANGED=1 runs it anyway)');
  }
}

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };
const get = (a, k, d = null) => (a instanceof PArray && a.has(k) ? a.get(k) : d);
const L = (...v) => PArray.list(v);
const HEX = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES;
/** array_intersect($a, $b): $a's entries (keys kept) whose string form is in $b. */
function intersect(a, b) {
  const want = new Set(b.values().map((v) => toStr(v)));
  return PArray.from(a.entries().filter(([, v]) => want.has(toStr(v))));
}
const values = (a) => PArray.list(a.values());
const glob = (dir, ext) => { try { return fs.readdirSync(dir).filter((n) => n.endsWith(ext) && !n.startsWith('.')).sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))).map((n) => path.join(dir, n)); } catch { return []; } };

// ------------------------------------------------------------------ stubs.php

export function loadStubs(file) {
  pin(file);
  const DIR = path.dirname(file);
  rt.consts.DEVSHELL = true;
  if (!('CC_PUBLIC' in rt.consts)) rt.consts.CC_PUBLIC = DIR + '/site';
  let app = null;
  const devshellApp = () => {
    if (app === null) {
      let t = '';
      try { t = fs.readFileSync(DIR + '/app.json', 'utf8'); } catch {}
      app = jsonDecode(t);
      if (!(app instanceof PArray)) { rt.stderr.push('devshell: app.json is missing or broken (run pack.php again)\n'); throw new Exit(1); }
    }
    return app;
  };
  const def = (name, fn) => { rt.fns[name.toLowerCase()] = fn; };
  def('devshell_app', devshellApp);
  if (!rt.fns.e) {
    def('e', (s) => htmlspecialchars(toStr(s ?? '')));
    def('tm', (n) => htmlspecialchars(toStr(n)));
    def('json_embed', (d) => jsonEncode(d, HEX));
    def('url', (p = '/') => p);
    def('asset', (p) => '/' + toStr(p).replace(/^\/+/, ''));
    def('current_path', () => '/');
    def('space_preference', () => null);
    def('can_lab', () => true);
    def('is_admin', () => false);
  }
  if (!rt.fns.slugify) def('slugify', (s) => { s = toStr(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'); return Buffer.from(s).subarray(0, 120).toString('latin1').replace(/^-+|-+$/g, ''); });
  if (!rt.fns.shot_mode) def('shot_mode', () => false);
  if (!rt.fns.shot_version) def('shot_version', () => '0.9');

  if (!rt.classes.Catalog) rt.classes.Catalog = {
    consts: { TRADEMARKS: L('CadCraft') }, props: {},
    methods: {
      app(slug) {
        const d = devshellApp();
        if (slug === get(get(d, 'app'), 'slug')) return get(d, 'app');
        if (get(d, 'mount_rows') instanceof PArray && get(d, 'mount_rows').has(slug) && get(d, 'mount_rows').get(slug) !== null) return get(d, 'mount_rows').get(slug);
        const o = get(d, 'others');
        return o instanceof PArray && o.has(slug) && o.get(slug) !== null ? PArray.obj({ slug, name: o.get(slug), open_in: new PArray() }) : null;
      },
      anyApp(slug) { return rt.classes.Catalog.methods.app(slug); },
      openIn(a) { return get(a, 'slug') === get(get(devshellApp(), 'app'), 'slug'); },
      areas() { return new PArray(); },
    },
  };
  if (!rt.classes.RoadmapCatalog) {
    const APPS = PArray.obj({ cad: 1, bim: 1, model: 1, markup: 1, takeoff: 1, civil: 1, detail: 1, part: 1, studio: 1, super: 1 });
    rt.classes.RoadmapCatalog = {
      consts: { APPS }, props: {},
      methods: { keyForSlug(slug) { const k = toStr(slug).replace(/craft$/, ''); return k !== slug && APPS.has(k) ? k : null; } },
    };
  }
  if (!rt.classes.AppBuilds) {
    const C = {
      PANEL_FEATURES: L('move', 'window'), PANELS_SCRIPT: '/assets/js/app-panels.js', PHONE_SCRIPT: '/assets/js/app-phone.js',
      INPUT_SCRIPT: '/assets/js/app-input-ui.js', INPUT_ENGINE: '/assets/js/app-input.js', INPUT_CSS: '/assets/css/app-input.css',
      PROPGRID_SCRIPT: '/assets/js/app-propgrid.js', PROPGRID_CSS: '/assets/css/app-propgrid.css', HARDWARE_SCRIPT: '/assets/js/app-hardware.js',
      PROBLEMS_SCRIPT: '/assets/js/app-problems.js',
      PROBLEMS_MODULES: L('/assets/js/problems.js', '/assets/js/problems-pdf.js', '/assets/js/app-problems.js', '/assets/js/app-workspace-popout.js', '/assets/js/app-windows.js'),
      PROBLEMS_CSS: '/assets/css/app-problems.css', NODES_SCRIPT: '/assets/js/app-nodes.js', NODES_CSS: '/assets/css/app-nodes.css',
      DEVICES_SCRIPT: '/assets/js/app-devices-ui.js',
      EXTRA_KEYS: L('calc', 'reasons', 'totals', 'lessons', 'ai-suggest', 'ai-activity', 'ai-ask', 'access', 'fields', 'engines', 'docinfo'),
      EXTRA_CSS: '/assets/css/app-tools.css',
      WORKSPACE_BUILTINS: L('docked', 'toolbox', 'autorev', 'duncan', 'vector', 'sketch', 'rhino', 'pro-cad1', 'pro-cad2', 'pro-cad3', 'pro-cad4', 'drafting', 'simple-cadcraft'),
      WORKSPACE_MODULES: L('/assets/js/app-workspace.js', '/assets/js/app-workspace-format.js', '/assets/js/app-workspace-popout.js', '/assets/js/app-windows.js', '/assets/js/app-workspace-input.js', '/assets/js/app-workspace-extras.js', '/assets/js/app-workspace-icons.js', '/assets/js/app-workspace-vector.js', '/assets/js/app-workspace-arrange.js', '/assets/js/app-state.js', '/assets/js/app-workspace-blocks.js', '/assets/js/app-workspace-overflow.js', '/assets/js/app-workspace-tools.js', '/assets/js/app-workspace-edit.js', '/assets/js/app-cmdline.js', '/assets/js/i18n.js'),
      WORKSPACE_BLOCK_MODULES: L('/assets/js/app-dock.js', '/assets/js/app-block-core.js', '/assets/js/app-block-index.js', '/assets/js/app-block-titlebar.js', '/assets/js/app-block-craft.js', '/assets/js/app-block-commandline.js', '/assets/js/app-block-viewoverlays.js', '/assets/js/app-block-ribbonx.js', '/assets/js/app-block-statusx.js', '/assets/js/app-block-modeltabs.js', '/assets/js/app-block-tone.js', '/assets/js/app-block-theme.js', '/assets/js/app-block-density.js', '/assets/js/app-block-labels.js', '/assets/js/app-block-menuset-drafting.js'),
      WORKSPACE_BLOCK_CSS: L('/assets/css/app-block.css', '/assets/css/app-dock.css'),
    };
    const man = (b) => get(b, 'manifest');
    const flag = (b, k) => get(man(b), k, false) === true;
    const M = {
      panels(b) { const w = get(man(b), 'panels', new PArray()); return w instanceof PArray ? values(intersect(C.PANEL_FEATURES, w)) : new PArray(); },
      phone(b) {
        const p = get(man(b), 'phone');
        if (p === true) return new PArray();
        if (!(p instanceof PArray)) return null;
        const out = new PArray();
        for (const k of ['stage', 'toolbar', 'options', 'hint', 'keep', 'sheets']) { const v = get(p, k); if (typeof v === 'string' && Buffer.byteLength(v) <= 400) out.set(k, v); }
        return out;
      },
      input(b) {
        const f = get(man(b), 'input');
        if (typeof f !== 'string' || !/^input-[a-z0-9-]+\.js(?=\n?$)/.test(f) || !isFile(toStr(get(b, 'dir', '')) + '/' + f)) return null;
        return toStr(get(b, 'url')) + f;
      },
      wideSettings(b) {
        const v = toStr(get(b, 'version', ''));
        return toBool(get(b, 'is_dev')) || (/^\d{1,3}\.\d{1,3}(\.\d{1,3})?(?=\n?$)/.test(v) && versionCompare(v, '0.5', '>='));
      },
      propgrid: (b) => flag(b, 'propgrid'),
      hardware: () => false,   // stubs.php: a page this repo renders never runs the hardware probe nor sends its report
      problems: (b) => flag(b, 'problems'),
      nodes: (b) => flag(b, 'nodes'),
      devices: (b) => flag(b, 'devices'),
      extras: (b) => PArray.list(C.EXTRA_KEYS.values().filter((k) => get(man(b), k, false) === true)),
      extraScript: (k) => '/assets/js/app-' + toStr(k) + '.js',
      workspaces(b) {
        let w = get(man(b), 'workspaces', new PArray());
        if (w instanceof PArray && w.has('layouts') && w.get('layouts') !== null) w = w.get('layouts');
        return w instanceof PArray ? values(intersect(C.WORKSPACE_BUILTINS, w)) : new PArray();
      },
      workspaceAdapter(b) {
        const ws = get(man(b), 'workspaces');
        const f = ws instanceof PArray ? get(ws, 'adapter') : null;
        return typeof f === 'string' && /^workspace-[a-z0-9-]+\.js(?=\n?$)/.test(f) && isFile(toStr(get(b, 'dir', '')) + '/' + f) ? f : null;
      },
      hasWorkspaces: (b) => M.workspaces(b).size > 0 || M.workspaceAdapter(b) !== null,
      workspaceConfig(b, a) {
        const builtins = new PArray();
        for (const id of M.workspaces(b).values()) {
          const f = rt.consts.CC_PUBLIC + '/assets/workspaces/' + id + '.ccworkspace.json';
          if (isFile(f) && fs.statSync(f).size <= 65536) builtins.set(id, fs.readFileSync(f, 'utf8'));
        }
        const addons = new PArray();
        let ix = null;
        try { ix = jsonDecode(fs.readFileSync(toStr(get(b, 'dir', '')) + '/workspace/index.json', 'utf8')); } catch {}
        if (ix instanceof PArray && get(ix, 'format', '') === 'cadcraft-workspace-addons' && get(ix, 'version') === 1 && get(ix, 'addons') instanceof PArray) {
          for (const p of ix.get('addons').values().slice(0, 50)) {
            const file = toStr(get(p, 'file', ''));
            const fp = toStr(get(b, 'dir')) + '/workspace/' + file;
            if (!/^[a-z0-9][a-z0-9.-]{0,80}\.ccworkspace\.json(?=\n?$)/.test(file) || !isFile(fp) || fs.statSync(fp).size > 65536) continue;
            addons.push(PArray.obj({ id: toStr(get(p, 'id', '')), file, name: toStr(get(p, 'name', '')), text: fs.readFileSync(fp, 'utf8') }));
          }
        }
        return PArray.obj({ app: get(a, 'slug'), appName: get(a, 'name'), layouts: PArray.list(builtins.keys()), builtins: new PObj(builtins), addons });
      },
      resolve(slug) {
        const mounts = get(devshellApp(), 'mounts');
        const ver = mounts instanceof PArray ? get(mounts, slug) : null;
        const dir = DIR + '/../mounts/' + slug;
        if (ver === null || !isDir(dir) || !/^[a-z0-9-]+(?=\n?$)/.test(slug)) return null;
        throw new PhpError('AppBuilds::resolve for a mounted app (edition-super.php) is not ported');
      },
      versions: () => new PArray(),
      hasDev: () => false,
    };
    rt.classes.AppBuilds = { consts: C, props: {}, methods: M };
  }
}

// ------------------------------------------------------------------ Lang.php

const LOCALE_RE = /^[a-z]{2,3}(?:-(?:[A-Z]{2}|[0-9]{3}|[A-Z][a-z]{3}))?(?=\n?$)/;
const PSEUDO_MAP = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'î', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ', n: 'ñ', o: 'ö', p: 'þ', q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ',
  u: 'û', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Å', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Î', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ', N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ',
  U: 'Û', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

export function loadLang(file) {
  pin(file);
  const DEFAULT = 'en', COOKIE = 'cc_lang', PSEUDO = 'en-XA';
  const props = { shellDir: null, packs: null };
  let cur = null, booted = false, printed = null;
  const fileCache = new Map();
  const validLocale = (l) => LOCALE_RE.test(toStr(l));
  const shellDir = () => (props.shellDir !== null ? toStr(props.shellDir) : ('CC_PUBLIC' in rt.consts ? rt.consts.CC_PUBLIC : path.dirname(path.dirname(path.dirname(file)))) + '/assets/lang/shell');
  const phpSort = (a) => a.sort((x, y) => cmp(x, y));
  function locales(buildDir) {
    let out = [DEFAULT];
    for (const f of glob(toStr(buildDir).replace(/\/+$/, '') + '/lang', '.json')) { const l = path.basename(f, '.json'); if (validLocale(l)) out.push(l); }
    out = [...new Set(out)];
    return phpSort(out);
  }
  function normalise(tag) {
    const p = toStr(tag).trim().split(/[-_]/);
    const out = [p.shift().toLowerCase()];
    for (const s of p) {
      const n = Buffer.byteLength(s);
      if (n === 2) out.push(s.toUpperCase());
      else if (n === 4) { const l = s.toLowerCase(); out.push(l.charAt(0).toUpperCase() + l.slice(1)); }
      else out.push(s);
    }
    return out.join('-');
  }
  function parseAccept(header) {
    const out = [];
    toStr(header).split(',').forEach((part, i) => {
      const bits = part.split(';').map((b) => b.trim());
      const tag = bits[0] ?? '';
      if (tag === '' || tag === '*') return;
      let q = 1.0;
      for (const b of bits.slice(1)) if (b.startsWith('q=')) q = parseFloat(b.slice(2)) || 0;
      if (q <= 0) return;
      out.push([normalise(tag), q, i]);
    });
    out.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2]));
    return out.map((x) => x[0]);
  }
  function match(want, available) {
    want = normalise(want);
    if (!validLocale(want)) return null;
    if (available.includes(want)) return want;
    const lang = want.split('-')[0];
    if (available.includes(lang)) return lang;
    for (const a of available) if (a.split('-')[0] === lang) return a;
    return null;
  }
  function negotiate(available, cookie = null, query = null, accept = null) {
    const C = rt.sg._COOKIE, G = rt.sg._GET, S = rt.sg._SERVER;
    cookie ??= C.has(COOKIE) && C.get(COOKIE) !== null ? toStr(C.get(COOKIE)) : null;
    query ??= G.has('lang') && typeof G.get('lang') === 'string' ? G.get('lang') : null;
    accept ??= toStr(S.has('HTTP_ACCEPT_LANGUAGE') ? S.get('HTTP_ACCEPT_LANGUAGE') : '');
    const wants = [];
    for (const w of [cookie, query]) if (w !== null && w !== '') wants.push(w);
    for (const w of parseAccept(accept)) wants.push(w);
    for (const w of wants) { const m = match(w, available); if (m !== null) return m; }
    return DEFAULT;
  }
  function chain(locale, available) {
    const c = [locale];
    const lang = locale.split('-')[0];
    if (lang !== locale && available.includes(lang)) c.push(lang);
    c.push(DEFAULT);
    return [...new Set(c)];
  }
  function readFile(f) {
    if (fileCache.has(f)) return fileCache.get(f);
    let data = null;
    if (isFile(f)) data = jsonDecode(fs.readFileSync(f, 'utf8'));
    const out = new PArray();
    if (data instanceof PArray) {
      for (const [k, v] of data.entries()) {
        if (typeof k !== 'string' || k === '' || k[0] === '@') continue;
        if (typeof v === 'string' || (v instanceof PArray && typeof v.get('other') === 'string')) out.set(k, v);
      }
    }
    fileCache.set(f, out);
    return out;
  }
  function replaceInto(out, add) { for (const [k, v] of add.entries()) out.set(k, v); }
  function merged(buildDir, ch) {
    const out = new PArray();
    for (const loc of [...ch].reverse()) {
      replaceInto(out, readFile(shellDir() + `/${loc}.json`));
      replaceInto(out, readFile(toStr(buildDir).replace(/\/+$/, '') + `/lang/${loc}.json`));
    }
    return out;
  }
  function pseudo(text) {
    const parts = text.split(/(\{\{|\}\}|\{[A-Za-z_][A-Za-z0-9_]*\})/).filter((p) => p !== '');
    let out = '', len = 0;
    for (const p of parts) {
      if (p[0] === '{' || p === '}}') { out += p; continue; }
      out += p.replace(/[A-Za-z]/g, (c) => PSEUDO_MAP[c]);
      len += [...p].length;
    }
    const pad = Math.ceil(len * 0.4);
    return '[' + out + (pad ? ' ' + '·'.repeat(Math.max(1, pad - 1)) : '') + ']';
  }
  const pseudoValue = (v) => (typeof v === 'string' ? pseudo(v) : PArray.from(v.entries().map(([k, x]) => [k, pseudo(toStr(x))])));
  function use(build, locale = null) {
    const dir = toStr(get(build, 'dir', ''));
    const slug = toStr(get(build, 'slug') ?? path.basename(path.dirname(dir)));
    if (cur && cur.dir === dir && (locale === null || cur.locale === locale)) return null;
    const available = locales(dir);
    if (toBool(get(build, 'is_dev')) || path.basename(dir) === 'dev') available.push(PSEUDO);
    const loc = locale !== null && validLocale(locale) ? toStr(locale) : negotiate(available);
    if (loc === PSEUDO) {
      const en = merged(dir, [DEFAULT]);
      cur = { app: slug, dir, locale: loc, chain: [PSEUDO, DEFAULT], strings: PArray.from(en.entries().map(([k, v]) => [k, pseudoValue(v)])) };
      return null;
    }
    const ch = chain(loc, available);
    cur = { app: slug, dir, locale: loc, chain: ch, strings: merged(dir, ch), available };
    return null;
  }
  function nameOf(f) {
    f = toStr(f);
    if (!isFile(f)) return null;
    const fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(1024);
    const n = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, n).toString('latin1');   // bytes, as PHP sees them
    const m = /"@name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
    if (m) {
      const name = jsonDecode('"' + Buffer.from(m[1], 'latin1').toString('utf8') + '"');
      if (typeof name === 'string' && name !== '') return name;
    }
    if (n < 1024) return null;
    const j = jsonDecode(fs.readFileSync(f, 'utf8'));
    return j instanceof PArray && typeof get(j, '@name') === 'string' && get(j, '@name') !== '' ? get(j, '@name') : null;
  }
  function fill(text, vars) {
    return text.replace(/\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m0, name) => {
      if (m0 === '{{') return '{';
      if (m0 === '}}') return '}';
      return vars instanceof PArray && vars.has(name) && vars.get(name) !== null ? toStr(vars.get(name)) : m0;
    });
  }
  function pluralCategory(n, locale) {
    // Lang.php asks ICU (intl's MessageFormatter); Intl.PluralRules is the same CLDR data. A PHP without intl answers "other".
    const x = typeof n === 'number' ? n : n?.v ?? Number(n);
    if (!Number.isFinite(x)) return 'other';
    try { return new Intl.PluralRules(locale).select(x); } catch { return 'other'; }
  }
  function choosePlural(forms, n, locale) {
    const k = n === null ? null : '=' + toStr(n);
    if (k !== null && typeof forms.get(k) === 'string') return forms.get(k);
    const c = n === null ? 'other' : pluralCategory(n, locale);
    return typeof forms.get(c) === 'string' ? forms.get(c) : toStr(forms.get('other'));
  }
  function t(key, vars = new PArray()) {
    const v = cur && cur.strings.has(key) ? cur.strings.get(key) : null;
    if (v === null) return toStr(key);
    if (printed !== null) {
      const fills = PArray.from(vars.entries().filter(([, x]) => x !== null && !(x instanceof PArray) && !(x instanceof PObj)));
      printed.push(fills.size ? L(key, fills) : L(key));
    }
    const text = typeof v === 'string' ? v : choosePlural(v, vars.has('n') ? vars.get('n') : null, cur ? cur.locale : DEFAULT);
    return fill(text, vars);
  }
  function serverKeys() {
    const out = new Set();
    if (cur === null) return out;
    for (const f of [shellDir() + '/en.json', cur.dir.replace(/\/+$/, '') + '/lang/en.json']) {
      const data = isFile(f) ? jsonDecode(fs.readFileSync(f, 'utf8')) : null;
      if (!(data instanceof PArray) || !(get(data, '@server') instanceof PArray)) continue;
      for (const k of data.get('@server').values()) if (typeof k === 'string') out.add(normKey(k));
    }
    return out;
  }
  const FLAGS = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE;
  function bootJson() {
    if (cur === null) return null;
    const skip = serverKeys();
    const strings = PArray.from(cur.strings.entries().filter(([k]) => !skip.has(k)));
    return jsonEncode(PArray.obj({ locale: cur.locale, chain: PArray.list(cur.chain), strings: new PObj(strings) }), FLAGS);
  }
  rt.classes.Lang = {
    consts: { DEFAULT, COOKIE, PSEUDO, LOCALE_RE: '/^[a-z]{2,3}(?:-(?:[A-Z]{2}|[0-9]{3}|[A-Z][a-z]{3}))?$/', KEY_RE: '/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/', CATEGORIES: L('zero', 'one', 'two', 'few', 'many', 'other') },
    props,
    methods: {
      use: (b, l = null) => use(b, l),
      available(buildDir = '') {
        buildDir = toStr(buildDir);
        const list = cur !== null && (buildDir === '' || cur.dir === buildDir) && cur.available ? cur.available : locales(buildDir);
        return PArray.list(list.filter((l) => l !== PSEUDO));
      },
      nameOf,
      shellDir,
      locales: (d) => PArray.list(locales(d)),
      validLocale: (l) => validLocale(l),
      negotiate: (a, c = null, q = null, acc = null) => negotiate(a.values(), c, q, acc),
      parseAccept: (h) => PArray.list(parseAccept(h)),
      normalise, match: (w, a) => match(w, a.values()), chain: (l, a) => PArray.list(chain(toStr(l), a.values())),
      pseudo: (s) => pseudo(toStr(s)), pseudoValue,
      locale: () => (cur ? cur.locale : DEFAULT),
      has: (k) => !!cur && cur.strings.has(k) && cur.strings.get(k) !== null,
      t: (k, v = new PArray()) => t(k, v),
      e: (k, v = new PArray()) => htmlspecialchars(t(k, v)),
      fill: (s, v) => fill(toStr(s), v),
      choosePlural: (f, n, l) => choosePlural(f, n, toStr(l)),
      pluralCategory,
      serverKeys: () => PArray.from([...serverKeys()].map((k) => [k, true])),
      record(on = true) { printed = on ? [] : null; return null; },
      printedTag() { return printed === null ? '' : '<script type="application/json" id="cc-lang-printed">' + jsonEncode(PArray.list(printed), FLAGS) + '</script>'; },
      bootTag() { if (booted || cur === null) return ''; booted = true; return '<script type="application/json" id="cc-lang">' + bootJson() + '</script>'; },
      bootJson,
      reset() { cur = null; booted = false; fileCache.clear(); return null; },
      siteChoices() { throw new PhpError('Lang::siteChoices is not ported (the site only)'); },
      rememberChoice() { throw new PhpError('Lang::rememberChoice is not ported (the site only)'); },
    },
  };
}

export { strictEq };
