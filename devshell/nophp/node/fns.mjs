/* SPDX-License-Identifier: Apache-2.0 */
/**
 * fns.mjs — the PHP functions and constants the converted templates call (only those), each with PHP's own result,
 * and R, the object the converted code calls (docs/nophp.md). A function that is not here stops the page with its
 * name, file and line.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RT from './rt.mjs';
import { rt, PArray, PObj, PFloat, PhpError, Exit, toStr, toInt, toBool, toNum, cmp, strictEq, looseEq, jsonDecode, jsonEncode, pcre, htmlspecialchars, versionCompare, phpRound, f, warn, callv, isNumericStr } from './rt.mjs';
import { loadStubs, loadLang } from './shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// ------------------------------------------------------------------ PHP's functions (only what the templates call)

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const arrArg = (a, fn) => { if (!(a instanceof PArray)) throw new PhpError(`${fn}(): Argument must be of type array, ${RT.typeName(a)} given`); return a; };
const ASCII_LOWER = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const ASCII_UPPER = (s) => s.replace(/[a-z]/g, (c) => c.toUpperCase());
function trimChars(chars) {
  if (chars === undefined) return ' \n\r\t\v\0';
  let set = '';
  for (let i = 0; i < chars.length; i++) {
    if (chars[i + 1] === '.' && chars[i + 2] === '.' && i + 3 < chars.length) { for (let c = chars.charCodeAt(i); c <= chars.charCodeAt(i + 3); c++) set += String.fromCharCode(c); i += 3; } else set += chars[i];
  }
  return set;
}
const ltrim = (s, c) => { const set = trimChars(c); let i = 0; while (i < s.length && set.includes(s[i])) i++; return s.slice(i); };
const rtrim = (s, c) => { const set = trimChars(c); let i = s.length; while (i > 0 && set.includes(s[i - 1])) i--; return s.slice(0, i); };
function dirname(p, levels = 1) {
  for (let i = 0; i < levels; i++) {
    if (p === '') return '';
    const d = path.posix.dirname(p);
    p = d;
  }
  return p;
}
/** preg_replace's replacement: $1, \1, ${1}. */
const expandRepl = (r, m) => r.replace(/\\\\|\$\{(\d{1,2})\}|\$(\d{1,2})|\\(\d{1,2})/g, (x, a, b, c) => (x === '\\\\' ? '\\' : m[Number(a ?? b ?? c)] ?? ''));
const matchArray = (m) => { const a = new PArray(); let last = m.length - 1; while (last > 0 && m[last] === undefined) last--; for (let i = 0; i <= last; i++) a.push(m[i] ?? ''); return a; };
const gre = (pat) => { const re = pcre(pat); return new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'); };

const F = {
  // arrays
  count: (a) => { if (a instanceof PObj) return a.a.size; return arrArg(a, 'count').size; },
  array_keys: (a) => PArray.list(arrArg(a, 'array_keys').keys()),
  array_values: (a) => PArray.list(arrArg(a, 'array_values').values()),
  array_merge: (...as) => { const r = new PArray(); for (const a of as) for (const [k, v] of arrArg(a, 'array_merge').entries()) { if (typeof k === 'number') r.push(v); else r.set(k, v); } return r; },
  array_flip: (a) => { const r = new PArray(); for (const [k, v] of arrArg(a, 'array_flip').entries()) { if (typeof v === 'string' || typeof v === 'number') r.set(v, k); else warn('array_flip(): Can only flip string and integer values'); } return r; },
  array_slice: (a, off, len = null, keep = false) => {
    const e = arrArg(a, 'array_slice').entries();
    let o = toInt(off); if (o < 0) o = Math.max(0, e.length + o);
    let end = len === null ? e.length : toInt(len) < 0 ? e.length + toInt(len) : o + toInt(len);
    const r = new PArray();
    for (const [k, v] of e.slice(o, Math.max(o, end))) { if (typeof k === 'number' && !toBool(keep)) r.push(v); else r.set(k, v); }
    return r;
  },
  array_map: (cb, a, ...more) => {
    if (more.length) throw new PhpError('array_map with several arrays is not supported');
    const r = new PArray();
    for (const [k, v] of arrArg(a, 'array_map').entries()) r.set(k, cb === null ? v : callv(cb, [v]));
    if (arrArg(a, 'array_map').isList()) r.next = a.next;
    return r;
  },
  array_filter: (a, cb = null, mode = 0) => {
    const r = new PArray();
    for (const [k, v] of arrArg(a, 'array_filter').entries()) {
      const keep = cb === null ? toBool(v) : toBool(callv(cb, mode === 2 ? [k] : mode === 1 ? [v, k] : [v]));
      if (keep) r.set(k, v);
    }
    return r;
  },
  array_unique: (a) => { const seen = new Set(), r = new PArray(); for (const [k, v] of arrArg(a, 'array_unique').entries()) { const s = toStr(v); if (!seen.has(s)) { seen.add(s); r.set(k, v); } } return r; },
  array_key_exists: (k, a) => (a instanceof PArray ? a.has(k) : false),
  array_column: (a, col) => PArray.list(arrArg(a, 'array_column').values().filter((r) => r instanceof PArray && r.has(col)).map((r) => r.get(col))),
  array_intersect: (a, b) => { const want = new Set(arrArg(b, 'array_intersect').values().map(toStr)); return PArray.from(arrArg(a, 'array_intersect').entries().filter(([, v]) => want.has(toStr(v)))); },
  array_reverse: (a, keep = false) => { const r = new PArray(); for (const [k, v] of arrArg(a, 'array_reverse').entries().reverse()) { if (typeof k === 'number' && !toBool(keep)) r.push(v); else r.set(k, v); } return r; },
  array_search: (n, a, strict = false) => { for (const [k, v] of arrArg(a, 'array_search').entries()) if (toBool(strict) ? strictEq(v, n) : looseEq(v, n)) return k; return false; },
  in_array: (n, a, strict = false) => arrArg(a, 'in_array').values().some((v) => (toBool(strict) ? strictEq(v, n) : looseEq(v, n))),
  implode: (sep, a) => { if (a === undefined) { a = sep; sep = ''; } if (sep instanceof PArray) [sep, a] = [a, sep]; return arrArg(a, 'implode').values().map(toStr).join(toStr(sep)); },
  explode: (sep, s, limit = null) => {
    sep = toStr(sep); s = toStr(s);
    if (sep === '') throw new PhpError('explode(): Argument #1 ($separator) cannot be empty');
    let p = s.split(sep);
    if (limit !== null) { const l = toInt(limit); if (l > 0 && p.length > l) p = [...p.slice(0, l - 1), p.slice(l - 1).join(sep)]; else if (l < 0) p = p.slice(0, l); else if (l === 0 && p.length > 1) p = [p.join(sep)]; }
    return PArray.list(p);
  },
  min: (...a) => { const xs = a.length === 1 && a[0] instanceof PArray ? a[0].values() : a; let m = xs[0]; for (const x of xs.slice(1)) if (cmp(x, m) < 0) m = x; return m; },
  max: (...a) => { const xs = a.length === 1 && a[0] instanceof PArray ? a[0].values() : a; let m = xs[0]; for (const x of xs.slice(1)) if (cmp(x, m) > 0) m = x; return m; },
  // numbers
  round: (v, p = 0) => { const n = toNum(v); return f(phpRound(n instanceof PFloat ? n.v : n, toInt(p))); },
  floor: (v) => { const n = toNum(v); return f(Math.floor(n instanceof PFloat ? n.v : n)); },
  ceil: (v) => { const n = toNum(v); return f(Math.ceil(n instanceof PFloat ? n.v : n)); },
  abs: (v) => { const n = toNum(v); return n instanceof PFloat ? f(Math.abs(n.v)) : Math.abs(n); },
  intdiv: (a, b) => Math.trunc(toInt(a) / toInt(b)),
  // strings
  strlen: (s) => Buffer.byteLength(toStr(s)),
  mb_strlen: (s) => [...toStr(s)].length,
  strtolower: (s) => ASCII_LOWER(toStr(s)),
  strtoupper: (s) => ASCII_UPPER(toStr(s)),
  ucfirst: (s) => { s = toStr(s); return ASCII_UPPER(s.slice(0, 1)) + s.slice(1); },
  trim: (s, c) => ltrim(rtrim(toStr(s), c), c),
  ltrim: (s, c) => ltrim(toStr(s), c),
  rtrim: (s, c) => rtrim(toStr(s), c),
  str_repeat: (s, n) => toStr(s).repeat(toInt(n)),
  str_starts_with: (h, n) => toStr(h).startsWith(toStr(n)),
  str_ends_with: (h, n) => toStr(h).endsWith(toStr(n)),
  str_contains: (h, n) => toStr(h).includes(toStr(n)),
  strpos: (h, n, o = 0) => { const b = Buffer.from(toStr(h)); const i = b.indexOf(Buffer.from(toStr(n)), toInt(o)); return i < 0 ? false : i; },
  substr: (s, start, len = null) => {
    const b = Buffer.from(toStr(s));
    let st = toInt(start); if (st < 0) st = Math.max(0, b.length + st); if (st > b.length) return '';
    let en = len === null ? b.length : toInt(len) < 0 ? b.length + toInt(len) : st + toInt(len);
    return b.subarray(st, Math.max(st, en)).toString('utf8');
  },
  str_replace: (search, replace, subject) => {
    const one = (s) => {
      s = toStr(s);
      const ss = search instanceof PArray ? search.values() : [search];
      const rs = replace instanceof PArray ? replace.values() : null;
      ss.forEach((x, i) => { x = toStr(x); if (x === '') return; s = s.split(x).join(rs ? toStr(rs[i] ?? '') : toStr(replace)); });
      return s;
    };
    return subject instanceof PArray ? PArray.from(subject.entries().map(([k, v]) => [k, one(v)])) : one(subject);
  },
  strtr: (s, a, b) => {
    s = toStr(s);
    if (b !== undefined) { const from = toStr(a), to = toStr(b); const n = Math.min(from.length, to.length); return s.replace(/[\s\S]/g, (c) => { const i = from.slice(0, n).indexOf(c); return i < 0 ? c : to[i]; }); }
    const pairs = arrArg(a, 'strtr').entries().map(([k, v]) => [String(k), toStr(v)]).filter(([k]) => k !== '').sort((x, y) => y[0].length - x[0].length);
    let o = '';
    for (let i = 0; i < s.length;) { const p = pairs.find(([k]) => s.startsWith(k, i)); if (p) { o += p[1]; i += p[0].length; } else o += s[i++]; }
    return o;
  },
  htmlspecialchars: (s) => htmlspecialchars(toStr(s)),
  sprintf: () => { throw new PhpError('sprintf is not supported'); },
  version_compare: (a, b, op = null) => versionCompare(toStr(a), toStr(b), op === null ? null : toStr(op)),
  // regular expressions
  preg_match: (p, s) => (pcre(toStr(p)).test(toStr(s)) ? 1 : 0),
  preg_replace: (p, r, s, limit = -1) => {
    if (p instanceof PArray || r instanceof PArray || s instanceof PArray || limit !== -1) throw new PhpError('preg_replace with arrays or a limit is not supported');
    return toStr(s).replace(gre(toStr(p)), (...m) => expandRepl(toStr(r), m.slice(0, m.length - (typeof m[m.length - 1] === 'object' ? 3 : 2))));
  },
  preg_replace_callback: (p, cb, s, limit = -1) => {
    if (p instanceof PArray || s instanceof PArray || limit !== -1) throw new PhpError('preg_replace_callback with arrays or a limit is not supported');
    return toStr(s).replace(gre(toStr(p)), (...m) => toStr(callv(cb, [matchArray(m.slice(0, m.length - (typeof m[m.length - 1] === 'object' ? 3 : 2)))])));
  },
  preg_split: (p, s, limit = -1, flags = 0) => {
    s = toStr(s); flags = toInt(flags); limit = toInt(limit ?? -1);
    if (flags & 4) throw new PhpError('preg_split PREG_SPLIT_OFFSET_CAPTURE is not supported');
    const re = pcre(toStr(p));
    const sticky = new RegExp(re.source, re.flags.replace('g', '') + 'y');
    const out = [];
    const add = (x) => { if (!(flags & 1) || x !== '') out.push(x); };
    let q = 0, from = 0;
    const step = re.flags.includes('u') ? (i) => (s.codePointAt(i) > 0xffff ? 2 : 1) : () => 1;
    while (q < s.length && (limit <= 0 || out.length < limit - 1)) {
      sticky.lastIndex = q;
      const m = sticky.exec(s);
      if (!m || sticky.lastIndex === from) { q += step(q); continue; }
      add(s.slice(from, q));
      if (flags & 2) for (let i = 1; i < m.length; i++) if (m[i] !== undefined && (!(flags & 1) || m[i] !== '')) out.push(m[i]);
      from = q = sticky.lastIndex;
    }
    add(s.slice(from));
    return PArray.list(out);
  },
  preg_quote: (s, d = null) => toStr(s).replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, (c) => (c === '/' && d !== '/' ? c : '\\' + c)),
  // JSON
  json_encode: (v, flags = 0) => { try { return jsonEncode(v, toInt(flags)); } catch (e) { if (e instanceof PhpError) return false; throw e; } },
  json_decode: (s, assoc = null) => jsonDecode(toStr(s), assoc === true),
  // files and the process
  file_get_contents: (p, inc = false, ctx = null, off = 0, len = null) => {
    const file = toStr(p);
    try {
      if (off === 0 && len === null) return fs.readFileSync(file, 'utf8');
      const b = fs.readFileSync(file); return b.subarray(toInt(off), len === null ? undefined : toInt(off) + toInt(len)).toString('utf8');
    } catch { warn(`file_get_contents(${file}): Failed to open stream: No such file or directory`); return false; }
  },
  file_put_contents: (p, d) => { try { const b = Buffer.from(toStr(d)); fs.writeFileSync(toStr(p), b); return b.length; } catch { warn('file_put_contents(' + toStr(p) + '): Failed to open stream'); return false; } },
  is_file: (p) => isFile(toStr(p)),
  is_dir: (p) => isDir(toStr(p)),
  file_exists: (p) => fs.existsSync(toStr(p)),
  filesize: (p) => { try { return fs.statSync(toStr(p)).size; } catch { return false; } },
  realpath: (p) => { try { return fs.realpathSync(toStr(p)); } catch { return false; } },
  dirname: (p, l = 1) => dirname(toStr(p), toInt(l)),
  basename: (p, suf = '') => { let b = path.posix.basename(rtrim(toStr(p), '/')); if (suf && b.endsWith(suf) && b !== suf) b = b.slice(0, -suf.length); return b; },
  getenv: (k) => { const v = process.env[toStr(k)]; return v === undefined ? false : v; },
  fwrite: (h, s) => { s = toStr(s); if (h === STDERR) rt.stderr.push(s); else if (h === STDOUT) rt.direct.push(s); else throw new PhpError('fwrite to this handle is not supported'); return Buffer.byteLength(s); },
  ob_start: () => { rt.out.push([]); return true; },
  ob_get_clean: () => { if (rt.out.length < 2) return false; return rt.out.pop().join(''); },
  // types
  is_array: (v) => v instanceof PArray,
  is_string: (v) => typeof v === 'string',
  is_int: (v) => typeof v === 'number',
  is_float: (v) => v instanceof PFloat,
  is_bool: (v) => typeof v === 'boolean',
  is_null: (v) => v === null || v === undefined,
  is_numeric: (v) => typeof v === 'number' || v instanceof PFloat || (typeof v === 'string' && isNumericStr(v)),
  is_scalar: (v) => typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v instanceof PFloat,
  intval: (v) => toInt(v),
  strval: (v) => toStr(v),
  boolval: (v) => toBool(v),
  // the program itself
  function_exists: (n) => toStr(n).toLowerCase().replace(/^\\/, '') in rt.fns,
  class_exists: (n) => toStr(n).replace(/^\\/, '') in rt.classes,
  method_exists: (c, m) => { const k = rt.classes[toStr(c)]; return !!k && toStr(m) in k.methods; },
  defined: (n) => toStr(n) in rt.consts,
};
const STDERR = { stream: 'stderr' }, STDOUT = { stream: 'stdout' };
Object.assign(rt.consts, {
  STDERR, STDOUT, PHP_VERSION_ID: 80300, PHP_VERSION: '8.3.0-nophp', PHP_INT_MAX: Number.MAX_SAFE_INTEGER, PHP_OS_FAMILY: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'Darwin' : 'Linux',
  JSON_HEX_TAG: 1, JSON_HEX_AMP: 2, JSON_HEX_APOS: 4, JSON_HEX_QUOT: 8, JSON_FORCE_OBJECT: 16, JSON_UNESCAPED_SLASHES: 64, JSON_PRETTY_PRINT: 128, JSON_UNESCAPED_UNICODE: 256,
  JSON_PRESERVE_ZERO_FRACTION: 1024, JSON_UNESCAPED_LINE_TERMINATORS: 2048, JSON_THROW_ON_ERROR: 4194304,
  ENT_QUOTES: 3, ENT_SUBSTITUTE: 8, ENT_HTML5: 48, ENT_HTML401: 0, PREG_SPLIT_NO_EMPTY: 1, PREG_SPLIT_DELIM_CAPTURE: 2, PREG_SPLIT_OFFSET_CAPTURE: 4,
  ARRAY_FILTER_USE_KEY: 2, ARRAY_FILTER_USE_BOTH: 1, SORT_REGULAR: 0, SORT_STRING: 2,
});
for (const [k, fn] of Object.entries(F)) rt.fns[k] = fn;
rt.direct = [];
rt.natives['stubs.php'] = loadStubs;
rt.natives['Lang.php'] = loadLang;

// ------------------------------------------------------------------ what the converted code calls as R.*

export const R = {
  ...RT,
  sg: rt.sg,
  dirname: (p) => path.dirname(p),
  defFn(name, fn, where) {
    const k = name.toLowerCase();
    if (k in rt.fns) throw new PhpError(`Cannot redeclare ${name}() (${where})`);
    rt.fns[k] = fn; rt.userFns.add(k);
  },
  missingArg(i, where) { throw new PhpError(`Too few arguments: argument #${i + 1} is missing (${where})`); },
  exit(v) { if (typeof v === 'string') { RT.echo(v); throw new Exit(0); } throw new Exit(v === null ? 0 : toInt(v)); },
  snapshot(s) { const o = Object.create(null); for (const k in s) o[k] = s[k]; return o; },
};

/** The names a converted file uses that nothing here provides (inc2js.mjs --check). */
export function missing(used) {
  if (!rt.classes.Lang) { loadStubs(path.join(ROOT, 'devshell/stubs.php')); loadLang(path.join(ROOT, 'devshell/site/core/classes/Lang.php')); }
  const out = [];
  for (const n of used.fns) {
    if (n.includes('::')) { const [c, m] = n.split('::'); if (!rt.classes[c] || !(m in rt.classes[c].methods)) out.push(n + '()'); }
    else if (!(n.toLowerCase() in rt.fns)) out.push(n + '()');
  }
  for (const c of used.classes) if (!rt.classes[c]) out.push('class ' + c);
  for (const n of used.consts) {
    if (n.includes('::')) { const [c, k] = n.split('::'); if (rt.classes[c] && !(k in rt.classes[c].consts) && k !== 'class') out.push(n); }
    else if (!(n in rt.consts) && !['DEVSHELL', 'CC_PUBLIC'].includes(n)) out.push(n);
  }
  return out.sort();
}

