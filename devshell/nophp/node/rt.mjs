/* SPDX-License-Identifier: Apache-2.0 */
/**
 * rt.mjs — the PHP values and functions the converted templates run on (docs/nophp.md). Not a PHP: only what
 * render.php and the .inc files use, with PHP's own results (ordered arrays with int/string keys, value copies,
 * int vs float, json_encode's flags, htmlspecialchars, version_compare, …). Anything else fails loudly.
 *
 * Values: null, true/false, int = a JS number, float = PFloat, string = a JS string, array = PArray (never changed
 * in place once a variable holds it: every write makes a new one, which gives PHP's copy-on-assign for free),
 * stdClass = PObj, closure = PClosure.
 */
import fs from 'node:fs';
import path from 'node:path';

export class PFloat { constructor(v) { this.v = v; } }
export class PObj { constructor(a) { this.a = a; } }
export class PClosure { constructor(fn, name) { this.fn = fn; this.name = name || '{closure}'; } }
export class PhpError extends Error {}
export class Exit { constructor(code) { this.code = code; } }

const INT_KEY = /^(0|-?[1-9][0-9]*)$/;
export function normKey(k) {
  if (typeof k === 'string') return INT_KEY.test(k) && Number.isSafeInteger(+k) ? +k : k;
  if (typeof k === 'number') return Math.trunc(k);
  if (k instanceof PFloat) return Math.trunc(k.v);
  if (k === true) return 1;
  if (k === false) return 0;
  if (k === null || k === undefined) return '';
  throw new PhpError('Illegal offset type: ' + typeName(k));
}

export class PArray {
  constructor() { this.m = new Map(); this.next = 0; }
  static from(entries) { const a = new PArray(); for (const [k, v] of entries) a.set(k, v); return a; }
  static list(values) { const a = new PArray(); for (const v of values) a.push(v); return a; }
  /** From a JS object (string keys, in order; a key like "12" becomes the int 12, as in PHP). */
  static obj(o) { const a = new PArray(); for (const k of Object.keys(o)) a.set(k, o[k]); return a; }
  get size() { return this.m.size; }
  has(k) { return this.m.has(normKey(k)); }
  get(k) { return this.m.get(normKey(k)); }
  set(k, v) {
    k = normKey(k);
    this.m.set(k, v);
    if (typeof k === 'number' && k >= this.next) this.next = k + 1;
    return this;
  }
  push(v) { this.m.set(this.next, v); this.next++; return this; }
  delete(k) { this.m.delete(normKey(k)); }
  clone() { const a = new PArray(); a.m = new Map(this.m); a.next = this.next; return a; }
  keys() { return [...this.m.keys()]; }
  values() { return [...this.m.values()]; }
  entries() { return [...this.m.entries()]; }
  isList() { let i = 0; for (const k of this.m.keys()) if (k !== i++) return false; return true; }
}

// ------------------------------------------------------------------ types and conversions

export function typeName(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return 'int';
  if (v instanceof PFloat) return 'float';
  if (typeof v === 'string') return 'string';
  if (v instanceof PArray) return 'array';
  if (v instanceof PClosure) return 'Closure';
  if (v instanceof PObj) return 'stdClass';
  return 'unknown';
}
export const f = (v) => new PFloat(v);
const num = (v) => (v instanceof PFloat ? v.v : v);

/** PHP 8 numeric string: whitespace, sign, digits with an optional fraction and exponent, whitespace. */
const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;
const LEADING = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/;
export const isNumericStr = (s) => NUMERIC.test(s);
/** A numeric string as int or PFloat (int when it has no fraction or exponent). */
function strNum(s, leading) {
  const m = (leading ? LEADING : NUMERIC).exec(s);
  if (!m) return 0;
  const t = m[0].trim();
  if (/^[+-]?\d+$/.test(t)) { const n = Number(t); return Number.isSafeInteger(n) ? n : f(n); }
  return f(Number(t));
}
export function toNum(v) {
  if (v === null || v === undefined || v === false) return 0;
  if (v === true) return 1;
  if (typeof v === 'number' || v instanceof PFloat) return v;
  if (typeof v === 'string') return strNum(v, true);
  if (v instanceof PArray) throw new PhpError('Unsupported operand types: array');
  throw new PhpError('cannot use ' + typeName(v) + ' as a number');
}
export function toInt(v) {
  if (typeof v === 'number') return v;
  if (v instanceof PFloat) return Number.isFinite(v.v) ? Math.trunc(v.v) : 0;
  if (typeof v === 'string') { const n = strNum(v, true); return n instanceof PFloat ? (Number.isFinite(n.v) ? Math.trunc(n.v) : 0) : n; }
  if (v instanceof PArray) return v.size ? 1 : 0;
  return v === true ? 1 : 0;
}
export function toFloat(v) { return f(num(toNum(v))); }
export function toBool(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v instanceof PFloat) return v.v !== 0;
  if (typeof v === 'string') return v !== '' && v !== '0';
  if (v instanceof PArray) return v.size > 0;
  return true;
}
export function toStr(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined || v === false) return '';
  if (v === true) return '1';
  if (typeof v === 'number') return String(v);
  if (v instanceof PFloat) return gcvt(v.v, 14, 'E');
  if (v instanceof PArray) { warn('Array to string conversion'); return 'Array'; }
  throw new PhpError('Object of class ' + typeName(v) + ' could not be converted to string');
}
export function toArr(v) {
  if (v instanceof PArray) return v;
  if (v === null || v === undefined) return new PArray();
  if (v instanceof PObj) return v.a;
  return PArray.list([v]);
}
export function toObj(v) {
  if (v instanceof PObj) return v;
  if (v instanceof PArray) return new PObj(v);
  if (v === null || v === undefined) return new PObj(new PArray());
  return new PObj(PArray.obj({ scalar: v }));
}

/**
 * PHP's float printing (zend_gcvt / php_gcvt): `precision` significant digits (14 for echo, -1 = the shortest that
 * reads back, as json_encode with serialize_precision = -1), fixed unless the exponent is below -4 or past the digits.
 */
export function gcvt(v, precision, expChar) {
  if (Number.isNaN(v)) return 'NAN';
  if (!Number.isFinite(v)) return v > 0 ? 'INF' : '-INF';
  if (v === 0) return Object.is(v, -0) ? '-0' : '0';
  const shortest = precision < 0;
  const ndigit = shortest ? 17 : precision;
  const s = shortest ? Math.abs(v).toExponential() : Math.abs(v).toExponential(ndigit - 1);
  const [mant, ex] = s.split('e');
  const digits = mant.replace('.', '').replace(/0+$/, '') || '0';
  const decpt = Number(ex) + 1;
  const sign = v < 0 ? '-' : '';
  if (decpt < 0 ? decpt < -3 : decpt > ndigit) {
    const x = decpt - 1;
    return sign + (digits.length === 1 ? digits + '.0' : digits[0] + '.' + digits.slice(1)) + expChar + (x < 0 ? '-' : '+') + Math.abs(x);
  }
  if (decpt <= 0) return sign + '0.' + '0'.repeat(-decpt) + digits;
  if (digits.length <= decpt) return sign + digits + '0'.repeat(decpt - digits.length);
  return sign + digits.slice(0, decpt) + '.' + digits.slice(decpt);
}

// ------------------------------------------------------------------ operators

export function strictEq(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (a instanceof PFloat) return b instanceof PFloat && a.v === b.v;
  if (a instanceof PArray) {
    if (!(b instanceof PArray) || a.size !== b.size) return false;
    const ea = a.entries(), eb = b.entries();
    for (let i = 0; i < ea.length; i++) if (ea[i][0] !== eb[i][0] || !strictEq(ea[i][1], eb[i][1])) return false;
    return true;
  }
  return a === b;
}
/** PHP 8 loose comparison: <0, 0, >0 (1 for "uncomparable"). */
export function cmp(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  const sgn = (x) => (x < 0 ? -1 : x > 0 ? 1 : 0);
  if (typeof a === 'string' && typeof b === 'string') {
    if (isNumericStr(a) && isNumericStr(b)) return sgn(num(strNum(a)) - num(strNum(b)));
    return strcmp(a, b);
  }
  if (typeof a === 'boolean' || typeof b === 'boolean' || a === null || b === null) {
    if (a === null && typeof b === 'string') return strcmp('', b);
    if (b === null && typeof a === 'string') return strcmp(a, '');
    return sgn(Number(toBool(a)) - Number(toBool(b)));
  }
  if (a instanceof PArray && b instanceof PArray) {
    if (a.size !== b.size) return sgn(a.size - b.size);
    for (const [k, v] of a.entries()) { if (!b.has(k)) return 1; const c = cmp(v, b.get(k)); if (c) return c; }
    return 0;
  }
  if (a instanceof PArray) return 1;
  if (b instanceof PArray) return -1;
  const isN = (x) => typeof x === 'number' || x instanceof PFloat;
  if (isN(a) && isN(b)) return sgn(num(a) - num(b));
  if (isN(a) && typeof b === 'string') return isNumericStr(b) ? sgn(num(a) - num(strNum(b))) : strcmp(toStr(a), b);
  if (typeof a === 'string' && isN(b)) return isNumericStr(a) ? sgn(num(strNum(a)) - num(b)) : strcmp(a, toStr(b));
  throw new PhpError('cannot compare ' + typeName(a) + ' with ' + typeName(b));
}
export const looseEq = (a, b) => cmp(a, b) === 0;
/** Byte order of the UTF-8 forms (PHP compares bytes; JS's < compares UTF-16 units). */
export function strcmp(a, b) {
  if (a === b) return 0;
  const c = Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  return c;
}

function arith(a, b, op) {
  const x = toNum(a), y = toNum(b);
  if (typeof x === 'number' && typeof y === 'number') {
    let r;
    if (op === '+') r = x + y; else if (op === '-') r = x - y; else if (op === '*') r = x * y;
    else if (op === '/') { if (y === 0) throw new PhpError('Division by zero'); r = x / y; return Number.isInteger(r) ? r : f(r); }
    return Number.isSafeInteger(r) ? r : f(r);
  }
  const p = num(x), q = num(y);
  if (op === '/' && q === 0) throw new PhpError('Division by zero');
  return f(op === '+' ? p + q : op === '-' ? p - q : op === '*' ? p * q : p / q);
}
export function add(a, b) {
  if (a instanceof PArray && b instanceof PArray) {   // union: the left's keys win
    const r = a.clone();
    for (const [k, v] of b.entries()) if (!r.m.has(k)) r.set(k, v);
    return r;
  }
  return arith(a, b, '+');
}
export const sub = (a, b) => arith(a, b, '-');
export const mul = (a, b) => arith(a, b, '*');
export const div = (a, b) => arith(a, b, '/');
export function mod(a, b) { const y = toInt(b); if (y === 0) throw new PhpError('Modulo by zero'); return toInt(a) % y; }
/** | & ^ << >> ~ on ints (64-bit, as PHP's). */
export function bit(op, a, b) {
  const x = BigInt(toInt(a)), y = BigInt(toInt(b));
  const r = op === '|' ? x | y : op === '&' ? x & y : op === '^' ? x ^ y : op === '<<' ? x << y : op === '>>' ? x >> y : ~x;
  return Number(BigInt.asIntN(64, r));
}
export function pow(a, b) {
  const x = toNum(a), y = toNum(b);
  if (typeof x === 'number' && typeof y === 'number' && y >= 0) { const r = x ** y; if (Number.isSafeInteger(r)) return r; return f(r); }
  return f(num(x) ** num(y));
}
export function neg(a) { const x = toNum(a); return typeof x === 'number' ? -x : f(-x.v); }
export const cat = (a, b) => toStr(a) + toStr(b);

// ------------------------------------------------------------------ the running script

export const rt = {
  out: [[]],             // output buffers (ob_start pushes one)
  stderr: [],
  globals: Object.create(null),
  sg: Object.create(null),   // superglobals: _GET, _COOKIE, _SERVER, _ENV
  fns: Object.create(null),  // functions: built in, natives (stubs.php), the scripts' own
  userFns: new Set(),
  classes: Object.create(null),
  consts: Object.create(null),
  included: new Set(),
  silence: 0,
  compile: null,           // set by php.mjs: (file) → template function
  natives: Object.create(null),   // basename → loader for the hand-ported PHP files (stubs.php, Lang.php)
};
rt.sg._GET = new PArray(); rt.sg._COOKIE = new PArray(); rt.sg._SERVER = new PArray(); rt.sg._ENV = new PArray();

/** A PHP warning, printed as the php command line prints it (display_errors on, no HTML): into the page, where it happened. */
export function warn(msg, where, kind = 'Warning') {
  if (rt.silence) return;
  let file = where || 'Unknown', line = 0;
  const m = /^(.*):(\d+)$/.exec(where || '');
  if (m) { file = m[1]; line = Number(m[2]); }
  echo(`\n${kind}: ${msg} in ${file} on line ${line}\n`);
}
export function echo(v) { const b = rt.out[rt.out.length - 1]; b.push(typeof v === 'string' ? v : toStr(v)); }

/** Read a variable ($x); PHP warns on an undefined one and gives null. */
export function rv(s, name, where) {
  const v = s[name];
  if (v === undefined) { if (!(name in s)) warn('Undefined variable $' + name, where); return null; }
  return v;
}
export function vq(s, name) { const v = s[name]; return v === undefined ? null : v; }
/** $a[$k] */
export function idx(base, key, where) {
  if (base instanceof PArray) {
    const v = base.get(key);
    if (v === undefined) { warn('Undefined array key ' + (typeof normKey(key) === 'number' ? normKey(key) : '"' + key + '"'), where); return null; }
    return v;
  }
  if (typeof base === 'string') {
    const i = toInt(key), b = Buffer.from(base, 'utf8');
    const j = i < 0 ? b.length + i : i;
    if (j < 0 || j >= b.length) { warn('Uninitialized string offset ' + i, where); return ''; }
    return b.subarray(j, j + 1).toString('latin1');
  }
  if (base === null || base === undefined) { warn('Trying to access array offset on null', where); return null; }
  if (base instanceof PObj) throw new PhpError('Cannot use object of type stdClass as array');
  warn('Trying to access array offset on ' + typeName(base), where);
  return null;
}
/** $a[$k] inside isset() / ?? / empty(): no warning. */
export function idxq(base, key) {
  if (base instanceof PArray) { const v = base.get(key); return v === undefined ? null : v; }
  if (typeof base === 'string') { const i = toInt(key), b = Buffer.from(base, 'utf8'); const j = i < 0 ? b.length + i : i; return j >= 0 && j < b.length ? b.subarray(j, j + 1).toString('latin1') : null; }
  return null;
}
export const APPEND = Symbol('[]');
/** $a[k1][k2]… = v → a new array for each level (a copy, never the one another variable holds). */
export function setPath(base, keys, v, where) {
  if (!keys.length) return v;
  let a;
  if (base instanceof PArray) a = base.clone();
  else if (base === null || base === undefined) a = new PArray();
  else if (base === '' || base === false) { if (base === false) warn('Automatic conversion of false to array is deprecated', where); a = new PArray(); }
  else throw new PhpError('Cannot use a scalar value as an array (' + typeName(base) + ')');
  const [k, ...rest] = keys;
  if (k === APPEND) a.push(setPath(null, rest, v, where));
  else a.set(k, setPath(a.has(k) ? a.get(k) : null, rest, v, where));
  return a;
}
export function assignPath(s, name, keys, v, where) { s[name] = setPath(s[name], keys, v, where); return v; }
export function unsetPath(s, name, keys) {
  if (!keys.length) { delete s[name]; return; }
  const walk = (base, ks) => {
    if (!(base instanceof PArray)) return base;
    const a = base.clone(), [k, ...rest] = ks;
    if (!rest.length) a.delete(k); else if (a.has(k)) a.set(k, walk(a.get(k), rest));
    return a;
  };
  if (name in s) s[name] = walk(s[name], keys);
}
export function incdec(s, name, d, post, where) {
  const old = rv(s, name, where);
  const nv = old === null ? (d > 0 ? 1 : null) : add(old, d);
  s[name] = nv;
  return post ? old : nv;
}
/** `global $x` in a function: the local name reads and writes the global one. */
export function bindGlobal(s, name) {
  Object.defineProperty(s, name, { get: () => rt.globals[name], set: (v) => { rt.globals[name] = v; }, enumerable: true, configurable: true });
}
/** foreach: over a snapshot, as PHP's by-value foreach. */
export function iter(v, where) {
  if (v instanceof PArray) return v.entries();
  if (v instanceof PObj) return v.a.entries();
  warn('foreach() argument must be of type array|object, ' + typeName(v) + ' given', where);
  return [];
}
/** An array literal: [[key, value] | [NOKEY, value] | [SPREAD, value]…]. */
export const NOKEY = Symbol('nokey'), SPREAD = Symbol('...');
export function arr(items) {
  const a = new PArray();
  for (const [k, v] of items) {
    if (k === NOKEY) a.push(v);
    else if (k === SPREAD) { for (const [k2, v2] of iter(v)) { if (typeof k2 === 'number') a.push(v2); else a.set(k2, v2); } }
    else a.set(k, v);
  }
  return a;
}

// ------------------------------------------------------------------ calls

export function call(name, args, where) {
  const fn = rt.fns[name.toLowerCase()];
  if (!fn) throw new PhpError(`Call to undefined function ${name}()` + (where ? ' (' + where + ')' : ''));
  return fn(...args);
}
export function callv(c, args, where) {
  if (c instanceof PClosure) return c.fn(...args);
  if (typeof c === 'string') return call(c, args, where);
  if (c instanceof PArray && c.size === 2) return scall(toStr(c.get(0)), toStr(c.get(1)), args, where);
  throw new PhpError('Value not callable' + (where ? ' (' + where + ')' : ''));
}
function cls(name, where) {
  const c = rt.classes[name];
  if (!c) throw new PhpError(`Class "${name}" not found` + (where ? ' (' + where + ')' : ''));
  return c;
}
export function scall(c, m, args, where) {
  const k = cls(c, where);
  const fn = k.methods[m];
  if (!fn) throw new PhpError(`Call to undefined method ${c}::${m}()` + (where ? ' (' + where + ')' : ''));
  return fn(...args);
}
export function cconst(c, n, where) {
  if (n === 'class') return c;
  const k = cls(c, where);
  if (!(n in k.consts)) throw new PhpError(`Undefined constant ${c}::${n}` + (where ? ' (' + where + ')' : ''));
  return k.consts[n];
}
export function sprop(c, n, where) {
  const k = cls(c, where);
  if (!(n in k.props)) throw new PhpError(`Access to undeclared static property ${c}::$${n}` + (where ? ' (' + where + ')' : ''));
  return k.props[n];
}
export function setSprop(c, n, v, where) { const k = cls(c, where); if (!(n in k.props)) throw new PhpError(`Access to undeclared static property ${c}::$${n}`); k.props[n] = v; return v; }
export function constant(n, where) {
  if (n in rt.consts) return rt.consts[n];
  throw new PhpError(`Undefined constant "${n}"` + (where ? ' (' + where + ')' : ''));
}
export function silenced(fn) { rt.silence++; try { return fn(); } finally { rt.silence--; } }
export function closure(fn) { return new PClosure(fn); }
/** require / include: a hand-ported file (stubs.php, Lang.php) or a template, compiled on first use. */
export function include(p, s, once, where) {
  const file = toStr(p);
  const abs = path.resolve(file);
  if (once && rt.included.has(abs)) return true;
  const nat = rt.natives[path.basename(abs)];
  if (nat) { rt.included.add(abs); nat(abs); return true; }
  if (!fs.existsSync(abs)) throw new PhpError(`Failed opening required '${file}'` + (where ? ' (' + where + ')' : ''));
  rt.included.add(abs);
  const tpl = rt.compile(abs);
  const r = tpl(s, abs);
  return r === undefined ? 1 : r;
}

// ------------------------------------------------------------------ JSON (PHP's json_encode / json_decode)

export const JSON_HEX_TAG = 1, JSON_HEX_AMP = 2, JSON_HEX_APOS = 4, JSON_HEX_QUOT = 8, JSON_FORCE_OBJECT = 16,
  JSON_UNESCAPED_SLASHES = 64, JSON_PRETTY_PRINT = 128, JSON_UNESCAPED_UNICODE = 256, JSON_PRESERVE_ZERO_FRACTION = 1024,
  JSON_UNESCAPED_LINE_TERMINATORS = 2048;
const hex4 = (n) => n.toString(16).padStart(4, '0');
function jsonStr(s, flags) {
  let o = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '"') o += flags & JSON_HEX_QUOT ? '\\u0022' : '\\"';
    else if (ch === '\\') o += '\\\\';
    else if (ch === '/') o += flags & JSON_UNESCAPED_SLASHES ? '/' : '\\/';
    else if (c === 8) o += '\\b'; else if (c === 12) o += '\\f'; else if (c === 10) o += '\\n'; else if (c === 13) o += '\\r'; else if (c === 9) o += '\\t';
    else if (c < 0x20) o += '\\u' + hex4(c);
    else if (ch === '<' && flags & JSON_HEX_TAG) o += '\\u003C';
    else if (ch === '>' && flags & JSON_HEX_TAG) o += '\\u003E';
    else if (ch === '&' && flags & JSON_HEX_AMP) o += '\\u0026';
    else if (ch === "'" && flags & JSON_HEX_APOS) o += '\\u0027';
    else if (c < 0x80) o += ch;
    else if (flags & JSON_UNESCAPED_UNICODE) o += (c === 0x2028 || c === 0x2029) && !(flags & JSON_UNESCAPED_LINE_TERMINATORS) ? '\\u' + hex4(c) : ch;
    else if (c > 0xffff) { const v = c - 0x10000; o += '\\u' + hex4(0xd800 + (v >> 10)) + '\\u' + hex4(0xdc00 + (v & 0x3ff)); }
    else o += '\\u' + hex4(c);
  }
  return o + '"';
}
export function jsonEncode(v, flags = 0) {
  if (v === null || v === undefined) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') return String(v);
  if (v instanceof PFloat) {
    if (!Number.isFinite(v.v)) throw new PhpError('Inf and NaN cannot be JSON encoded');
    const s = gcvt(v.v, -1, 'e');
    return flags & JSON_PRESERVE_ZERO_FRACTION && !s.includes('.') && !s.includes('e') ? s + '.0' : s;
  }
  if (typeof v === 'string') return jsonStr(v, flags);
  if (v instanceof PArray && v.isList() && !(flags & JSON_FORCE_OBJECT)) return '[' + v.values().map((x) => jsonEncode(x, flags)).join(',') + ']';
  if (v instanceof PArray || v instanceof PObj) {
    const a = v instanceof PObj ? v.a : v;
    return '{' + a.entries().map(([k, x]) => jsonStr(String(k), flags) + ':' + jsonEncode(x, flags)).join(',') + '}';
  }
  throw new PhpError('cannot json_encode ' + typeName(v));
}
/** json_decode($text, true): objects become arrays (keys in order, "12" → 12); null when the text is not JSON. */
export function jsonDecode(text, assoc = true) {
  let i = 0;
  const s = text;
  const fail = () => { throw new SyntaxError('json'); };
  const ws = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r')) i++; };
  const str = () => {
    i++;
    let o = '';
    for (;;) {
      const j = s.indexOf('"', i);
      const b = s.indexOf('\\', i);
      if (j < 0) fail();
      if (b < 0 || j < b) { o += s.slice(i, j); i = j + 1; break; }
      o += s.slice(i, b);
      i = b + 1;
      const e = s[i++];
      if (e === 'u') {
        let c = parseInt(s.substr(i, 4), 16); if (!/^[0-9a-fA-F]{4}$/.test(s.substr(i, 4))) fail(); i += 4;
        if (c >= 0xd800 && c < 0xdc00 && s[i] === '\\' && s[i + 1] === 'u') {
          const d = parseInt(s.substr(i + 2, 4), 16);
          if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i += 6; }
        }
        o += String.fromCodePoint(c);
      } else o += { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[e] ?? fail();
    }
    for (let k = 0; k < o.length; k++) if (o.charCodeAt(k) < 0x20 && !/[\b\f\n\r\t]/.test(o[k])) { /* raw controls are invalid only unescaped */ }
    return o;
  };
  const val = () => {
    ws();
    const c = s[i];
    if (c === '{') {
      i++; ws();
      const a = new PArray();
      if (s[i] === '}') { i++; return assoc ? a : new PObj(a); }
      for (;;) {
        ws(); if (s[i] !== '"') fail();
        const k = str(); ws(); if (s[i++] !== ':') fail();
        a.set(k, val()); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; break; }
        fail();
      }
      return assoc ? a : new PObj(a);
    }
    if (c === '[') {
      i++; ws();
      const a = new PArray();
      if (s[i] === ']') { i++; return a; }
      for (;;) { a.push(val()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ']') { i++; break; } fail(); }
      return a;
    }
    if (c === '"') return str();
    if (s.startsWith('true', i)) { i += 4; return true; }
    if (s.startsWith('false', i)) { i += 5; return false; }
    if (s.startsWith('null', i)) { i += 4; return null; }
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i, i + 64));
    if (!m) fail();
    i += m[0].length;
    if (!m[2] && !m[3]) { const n = Number(m[0]); return Number.isSafeInteger(n) ? n : f(n); }
    return f(Number(m[0]));
  };
  try {
    const v = val(); ws();
    if (i !== s.length) return null;
    return v;
  } catch (e) { if (e instanceof SyntaxError) return null; throw e; }
}

// ------------------------------------------------------------------ regular expressions

const reCache = new Map();
/** A PCRE pattern ('/…/flags', '#…#', …) as a JS RegExp; what JS cannot do the same way is refused. */
export function pcre(pat, extraFlags = '') {
  const key = pat + '\0' + extraFlags;
  if (reCache.has(key)) return reCache.get(key);
  const d = pat[0];
  const close = { '(': ')', '[': ']', '{': '}', '<': '>' }[d] || d;
  const end = pat.lastIndexOf(close);
  if (end <= 0 || /[a-zA-Z0-9\\\s]/.test(d)) throw new PhpError('preg: bad delimiter in ' + pat);
  let body = pat.slice(1, end);
  const mods = pat.slice(end + 1);
  let flags = extraFlags;
  let dollarEndOnly = false;
  for (const m of mods) {
    if (m === 'i' || m === 's' || m === 'm' || m === 'u') flags += m;
    else if (m === 'D') dollarEndOnly = true;
    else throw new PhpError('preg: modifier ' + m + ' is not supported (' + pat + ')');
  }
  if (/\[\[:|\(\?[<P]?[>|+]|\\[AzZGKRhHvVX]|\(\?[imsxU-]+\)|[*+?}]\+/.test(body)) throw new PhpError('preg: syntax JS does not share: ' + pat);
  if (d !== '/') body = body.split('\\' + d).join(d);
  // PCRE's $ (no m, no D) also matches before a final newline
  if (!flags.includes('m') && !dollarEndOnly) {
    let o = '', inClass = false;
    for (let k = 0; k < body.length; k++) {
      const ch = body[k];
      if (ch === '\\') { o += ch + (body[k + 1] ?? ''); k++; continue; }
      if (inClass) { if (ch === ']') inClass = false; o += ch; continue; }
      if (ch === '[') { inClass = true; o += ch; if (body[k + 1] === ']') { o += ']'; k++; } continue; }
      o += ch === '$' ? '(?=\\n?$)' : ch;
    }
    body = o;
  }
  const re = new RegExp(body, [...new Set(flags)].join(''));
  reCache.set(key, re);
  return re;
}

// ------------------------------------------------------------------ version_compare (ext/standard/versioning.c, step for step)

const isDig = (c) => c >= '0' && c <= '9';
function canonVersion(v) {
  if (!v) return '';
  let q = v[0], lp = v[0];
  for (let i = 1; i < v.length; i++) {
    const c = v[i];
    const isdig = (x) => isDig(x) && x !== '.', isndig = (x) => !isDig(x) && x !== '.';
    if (c === '-' || c === '_' || c === '+') { if (q[q.length - 1] !== '.') q += '.'; }
    else if ((isndig(lp) && isdig(c)) || (isdig(lp) && isndig(c))) { if (q[q.length - 1] !== '.') q += '.'; q += c; }
    else if (!/[0-9A-Za-z]/.test(c)) { if (q[q.length - 1] !== '.') q += '.'; }
    else q += c;
    lp = c;
  }
  return q;
}
const SPECIAL = [['dev', 0], ['alpha', 1], ['a', 1], ['beta', 2], ['b', 2], ['RC', 3], ['rc', 3], ['#', 4], ['pl', 5], ['p', 5]];
function specialForms(a, b) {
  const o = (s) => { for (const [n, k] of SPECIAL) if (s.startsWith(n)) return k; return -1; };
  return Math.sign(o(a) - o(b));
}
function vcmp(a, b) {
  if (!a || !b) return !a && !b ? 0 : a ? 1 : -1;
  const A = a[0] === '#' ? a : canonVersion(a), B = b[0] === '#' ? b : canonVersion(b);
  const pa = A.split('.'), pb = B.split('.');
  let i = 0, r = 0;
  const strtol = (s) => { const m = /^[+-]?\d+/.exec(s.trimStart()); return m ? parseInt(m[0], 10) : 0; };
  for (; i < pa.length && i < pb.length; i++) {
    const x = pa[i], y = pb[i];
    if (isDig(x[0] || '') && isDig(y[0] || '')) r = Math.sign(strtol(x) - strtol(y));
    else if (!isDig(x[0] || '') && !isDig(y[0] || '')) r = specialForms(x, y);
    else r = isDig(x[0] || '') ? specialForms('#N#', y) : specialForms(x, '#N#');
    if (r !== 0) return r;
  }
  if (i < pa.length) return isDig(pa[i][0] || '') ? 1 : vcmp(pa.slice(i).join('.'), '#N#');
  if (i < pb.length) return isDig(pb[i][0] || '') ? -1 : vcmp('#N#', pb.slice(i).join('.'));
  return 0;
}
export function versionCompare(a, b, op) {
  const r = vcmp(a, b);
  if (op === null || op === undefined) return r;
  switch (op) {
    case '<': case 'lt': return r === -1;
    case '<=': case 'le': return r !== 1;
    case '>': case 'gt': return r === 1;
    case '>=': case 'ge': return r !== -1;
    case '==': case 'eq': return r === 0;
    case '!=': case '<>': case 'ne': return r !== 0;
    default: throw new PhpError('version_compare(): bad operator ' + op);
  }
}

// ------------------------------------------------------------------ PHP's round() (pre-rounds away the float noise, then half away from zero)

export function phpRound(v, places = 0) {
  if (!Number.isFinite(v) || v === 0) return v;
  const p = Math.pow(10, Math.abs(places));
  let t = places >= 0 ? v * p : v / p;
  if (Math.abs(t) >= 1e15) return v;
  t = Number(t.toPrecision(15));
  const r = t >= 0 ? Math.floor(t + 0.5) : Math.ceil(t - 0.5);
  return places >= 0 ? r / p : r * p;
}

export const htmlspecialchars = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));
