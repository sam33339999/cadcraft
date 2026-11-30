#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * inc2js.mjs — PHP templates (render.php, ui.inc, settings.inc, app-settings.inc, app-splash.inc) → JavaScript, by
 * machine (docs/nophp.md). A lexer that cuts the file as PHP does (inline HTML, <?php, <?= = echo, ?> = ";" and eats
 * one newline after it), a parser for the part of PHP these files use, and a writer that turns each statement into
 * JavaScript calling rt.mjs. Whatever is outside that part stops the conversion with the file and the line — it never
 * guesses.
 *
 *   node devshell/nophp/node/inc2js.mjs <file.php|.inc>            print the JavaScript module
 *   node devshell/nophp/node/inc2js.mjs --out <dir> <files…>       write <dir>/<name>.js for each (to read, or to commit)
 *   node devshell/nophp/node/inc2js.mjs --check <files…>           convert only; list the functions, classes and
 *                                                                  constants they call that rt / shell.mjs do not have
 *
 * php.mjs converts on the fly (no step to forget after editing a template).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class ConvertError extends Error {}

// ------------------------------------------------------------------ lexer

const OPS = ['===', '!==', '<=>', '**=', '...', '??=', '<<=', '>>=', '?->', '==', '!=', '<>', '<=', '>=', '&&', '||', '??', '->', '=>', '::',
  '++', '--', '+=', '-=', '*=', '/=', '.=', '%=', '|=', '&=', '^=', '**', '<<', '>>',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '.', ',', ';', ':', '?', '(', ')', '[', ']', '{', '}', '@', '&', '|', '^', '~'];
const CAST = /^\(\s*(int|integer|float|double|string|bool|boolean|array|object)\s*\)/i;
const ID = /^\\?[A-Za-z_\x80-￿][A-Za-z0-9_\x80-￿]*(\\[A-Za-z_\x80-￿][A-Za-z0-9_\x80-￿]*)*/;
const NUM = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*)?\.\d[\d_]*([eE][+-]?\d+)?|\d[\d_]*\.?\d*([eE][+-]?\d+)?)/;

export function lex(src, file) {
  const toks = [];
  let i = 0, line = 1;
  const err = (m) => { throw new ConvertError(`${file}:${line}: ${m}`); };
  const push = (t, v, extra) => toks.push({ t, v, line, ...extra });
  const adv = (n) => { for (let k = 0; k < n; k++) if (src[i + k] === '\n') line++; i += n; };
  while (i < src.length) {
    // inline HTML up to <?php or <?=
    let j = i;
    for (;;) {
      j = src.indexOf('<?', j);
      if (j < 0) { j = src.length; break; }
      if (src.startsWith('<?=', j) || /^<\?php[\s]/i.test(src.slice(j, j + 6)) || (src.slice(j, j + 5).toLowerCase() === '<?php' && j + 5 === src.length)) break;
      j += 2;   // short_open_tag is off: "<?" alone is text
    }
    if (j > i) { push('html', src.slice(i, j)); adv(j - i); }
    if (i >= src.length) break;
    if (src.startsWith('<?=', i)) { adv(3); push('id', 'echo'); }
    else { adv(5); if (src[i] === '\r' && src[i + 1] === '\n') adv(2); else if (/\s/.test(src[i] || '')) adv(1); }
    // PHP code up to ?>
    for (;;) {
      if (i >= src.length) return toks.concat([{ t: 'eof', line }]);
      const c = src[i];
      if (c === '\n' || c === ' ' || c === '\t' || c === '\r') { adv(1); continue; }
      if (src.startsWith('?>', i)) {
        adv(2);
        push('op', ';', { close: true });
        if (src[i] === '\n') adv(1); else if (src[i] === '\r' && src[i + 1] === '\n') adv(2);
        break;
      }
      if (c === '#' && src[i + 1] !== '[' || src.startsWith('//', i)) {   // to the end of the line or ?>
        let k = i;
        while (k < src.length && src[k] !== '\n' && !src.startsWith('?>', k)) k++;
        adv(k - i);
        continue;
      }
      if (src.startsWith('/*', i)) { const k = src.indexOf('*/', i + 2); if (k < 0) err('unclosed comment'); adv(k + 2 - i); continue; }
      if (c === '$' && /[A-Za-z_\x80-￿]/.test(src[i + 1] || '')) { const m = ID.exec(src.slice(i + 1)); push('var', m[0]); adv(1 + m[0].length); continue; }
      if (c === "'") {
        let k = i + 1, v = '';
        for (;;) {
          if (k >= src.length) err('unclosed string');
          if (src[k] === '\\' && (src[k + 1] === "'" || src[k + 1] === '\\')) { v += src[k + 1]; k += 2; continue; }
          if (src[k] === "'") break;
          v += src[k++];
        }
        push('str', v); adv(k + 1 - i); continue;
      }
      if (c === '"') { const { parts, end } = dquote(src, i + 1, file, line); push('tpl', parts); adv(end - i); continue; }
      if (c === '<' && src.startsWith('<<<', i)) err('heredoc is not supported');
      if (c === '(') { const m = CAST.exec(src.slice(i, i + 20)); if (m) { push('cast', m[1].toLowerCase()); adv(m[0].length); continue; } }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        const m = NUM.exec(src.slice(i));
        const t = m[0].replace(/_/g, '');
        let v, float = false;
        if (/^0[xX]/.test(t)) v = parseInt(t.slice(2), 16);
        else if (/^0[bB]/.test(t)) v = parseInt(t.slice(2), 2);
        else if (/^0[oO]/.test(t)) v = parseInt(t.slice(2), 8);
        else if (/[.eE]/.test(t)) { v = Number(t); float = true; }
        else if (/^0\d/.test(t)) v = parseInt(t, 8);
        else v = Number(t);
        if (!float && !Number.isSafeInteger(v)) { float = true; }
        push('num', v, { float }); adv(m[0].length); continue;
      }
      const m = ID.exec(src.slice(i));
      if (m) { push('id', m[0].replace(/^\\/, '')); adv(m[0].length); continue; }
      const op = OPS.find((o) => src.startsWith(o, i));
      if (op) { push('op', op); adv(op.length); continue; }
      err('unexpected character ' + JSON.stringify(c));
    }
  }
  toks.push({ t: 'eof', line });
  return toks;
}

/** A "double-quoted" string: its text and $var / {$expr} parts. */
function dquote(src, i, file, line) {
  const parts = [];
  let s = '';
  const err = (m) => { throw new ConvertError(`${file}:${line}: ${m}`); };
  for (;;) {
    if (i >= src.length) err('unclosed string');
    const c = src[i];
    if (c === '"') { i++; break; }
    if (c === '\\') {
      const e = src[i + 1];
      const map = { n: '\n', t: '\t', r: '\r', v: '\v', e: '\x1b', f: '\f', '\\': '\\', $: '$', '"': '"' };
      if (e in map) { s += map[e]; i += 2; continue; }
      if (/[0-7]/.test(e)) { const m = /^[0-7]{1,3}/.exec(src.slice(i + 1)); s += String.fromCharCode(parseInt(m[0], 8) & 255); i += 1 + m[0].length; continue; }
      if (e === 'x' && /[0-9a-fA-F]/.test(src[i + 2])) { const m = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 2)); s += String.fromCharCode(parseInt(m[0], 16)); i += 2 + m[0].length; continue; }
      if (e === 'u' && src[i + 2] === '{') { const k = src.indexOf('}', i); s += String.fromCodePoint(parseInt(src.slice(i + 3, k), 16)); i = k + 1; continue; }
      s += c; i++; continue;
    }
    if (c === '$' && /[A-Za-z_]/.test(src[i + 1] || '')) {
      const m = ID.exec(src.slice(i + 1));
      if (s) parts.push(s); s = '';
      let e = { k: 'var', name: m[0] };
      i += 1 + m[0].length;
      if (src[i] === '[') {   // "$a[0]", "$a[key]", "$a[$k]"
        const k = src.indexOf(']', i);
        const inner = src.slice(i + 1, k);
        let key;
        if (/^-?\d+$/.test(inner)) key = { k: 'num', v: Number(inner) };
        else if (/^[A-Za-z_]\w*$/.test(inner)) key = { k: 'str', v: inner };
        else if (/^\$[A-Za-z_]\w*$/.test(inner)) key = { k: 'var', name: inner.slice(1) };
        else err('"$a[…]" with ' + inner + ' inside a string');
        e = { k: 'idx', base: e, key };
        i = k + 1;
      } else if (src.startsWith('->', i) && /[A-Za-z_]/.test(src[i + 2] || '')) err('"$a->b" inside a string');
      parts.push(e);
      continue;
    }
    if (c === '{' && src[i + 1] === '$') {
      let depth = 0, k = i;
      for (; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) break; }
      if (s) parts.push(s); s = '';
      const toks = lex('<?php ' + src.slice(i + 1, k) + ';', file);
      const p = new Parser(toks, file);
      parts.push(p.expr());
      i = k + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '{') err('"${…}" inside a string');
    s += c; i++;
  }
  if (s || !parts.length) parts.push(s);
  return { parts, end: i };
}

// ------------------------------------------------------------------ parser

const BP = { or: 1, xor: 2, and: 3, '?': 5, '??': 6, '||': 7, '&&': 8, '|': 9, '^': 10, '&': 11,
  '==': 12, '!=': 12, '===': 12, '!==': 12, '<>': 12, '<=>': 12, '<': 13, '<=': 13, '>': 13, '>=': 13,
  '.': 14, '<<': 15, '>>': 15, '+': 16, '-': 16, '*': 17, '/': 17, '%': 17, instanceof: 19, '**': 21 };
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '.=', '%=', '??=', '**=', '|=', '&=', '^=', '<<=', '>>=']);
const END_ALT = new Set(['endif', 'elseif', 'else', 'endforeach', 'endfor', 'endwhile']);

export class Parser {
  constructor(toks, file) { this.t = toks; this.i = 0; this.file = file; }
  get p() { return this.t[this.i]; }
  peek(n = 1) { return this.t[this.i + n]; }
  err(m, tok = this.p) { throw new ConvertError(`${this.file}:${tok.line}: ${m}`); }
  isOp(v, tok = this.p) { return tok.t === 'op' && tok.v === v; }
  isKw(v, tok = this.p) { return tok.t === 'id' && tok.v.toLowerCase() === v; }
  eat(v) { if (!this.isOp(v)) this.err(`expected "${v}", found ${this.desc()}`); return this.t[this.i++]; }
  eatKw(v) { if (!this.isKw(v)) this.err(`expected "${v}", found ${this.desc()}`); return this.t[this.i++]; }
  desc(tok = this.p) { return tok.t === 'eof' ? 'the end of the file' : tok.t === 'html' ? 'HTML' : JSON.stringify(tok.v ?? tok.t); }
  /** ";" or a closing ?> */
  semi() { if (this.isOp(';')) { this.i++; return; } if (this.p.t === 'eof') return; this.err(`expected ";", found ${this.desc()}`); }

  program() {
    const body = [];
    while (this.p.t !== 'eof') body.push(this.stmt());
    return body;
  }
  block() {   // { … }
    this.eat('{');
    const body = [];
    while (!this.isOp('}')) { if (this.p.t === 'eof') this.err('unclosed {'); body.push(this.stmt()); }
    this.i++;
    return body;
  }
  /** The body after if (…) / foreach (…): ": … endX;" or one statement / { … }. */
  body(alt) {
    if (this.isOp(':')) {
      this.i++;
      const b = [];
      while (!(this.p.t === 'id' && END_ALT.has(this.p.v.toLowerCase()))) { if (this.p.t === 'eof') this.err('missing ' + alt); b.push(this.stmt()); }
      return { alt: true, body: b };
    }
    const s = this.stmt();
    return { alt: false, body: s.k === 'block' ? s.body : [s] };
  }
  stmt() {
    const tok = this.p, line = tok.line;
    if (tok.t === 'html') { this.i++; return { k: 'html', v: tok.v, line }; }
    if (this.isOp(';')) { this.i++; return { k: 'nop', line }; }
    if (this.isOp('{')) return { k: 'block', body: this.block(), line };
    if (tok.t === 'id') {
      const kw = tok.v.toLowerCase();
      switch (kw) {
        case 'if': {
          this.i++;
          const branches = [];
          this.eat('('); let c = this.expr(); this.eat(')');
          let b = this.body('endif');
          branches.push({ c, body: b.body });
          let els = null;
          if (b.alt) {
            for (;;) {
              if (this.isKw('elseif')) { this.i++; this.eat('('); c = this.expr(); this.eat(')'); this.eat(':'); branches.push({ c, body: this.altUntil(['elseif', 'else', 'endif']) }); continue; }
              if (this.isKw('else')) { this.i++; if (this.isKw('if')) this.err('"else if" in the ": … endif;" form'); this.eat(':'); els = this.altUntil(['endif']); }
              this.eatKw('endif'); this.semi(); break;
            }
          } else {
            for (;;) {
              if (this.isKw('elseif') || (this.isKw('else') && this.isKw('if', this.peek()))) {
                this.i += this.isKw('elseif') ? 1 : 2;
                this.eat('('); c = this.expr(); this.eat(')');
                b = this.body(); if (b.alt) this.err('mixed if syntax');
                branches.push({ c, body: b.body }); continue;
              }
              if (this.isKw('else')) { this.i++; b = this.body(); els = b.body; }
              break;
            }
          }
          return { k: 'if', branches, els, line };
        }
        case 'foreach': {
          this.i++; this.eat('(');
          const e = this.expr();
          this.eatKw('as');
          let key = null, val = this.target();
          if (this.isOp('=>')) { this.i++; key = val; val = this.target(); }
          this.eat(')');
          const b = this.body('endforeach');
          if (b.alt) { this.eatKw('endforeach'); this.semi(); }
          return { k: 'foreach', e, key, val, body: b.body, line };
        }
        case 'for': {
          this.i++; this.eat('(');
          const list = (end) => { const l = []; while (!this.isOp(end)) { l.push(this.expr()); if (this.isOp(',')) this.i++; } this.eat(end); return l; };
          const init = list(';'), cond = list(';'), step = list(')');
          const b = this.body('endfor');
          if (b.alt) { this.eatKw('endfor'); this.semi(); }
          return { k: 'for', init, cond, step, body: b.body, line };
        }
        case 'while': {
          this.i++; this.eat('('); const c = this.expr(); this.eat(')');
          const b = this.body('endwhile');
          if (b.alt) { this.eatKw('endwhile'); this.semi(); }
          return { k: 'while', c, body: b.body, line };
        }
        case 'continue': case 'break': {
          this.i++;
          let n = 1;
          if (this.p.t === 'num') { n = this.p.v; this.i++; }
          this.semi();
          return { k: kw, n, line };
        }
        case 'return': { this.i++; const e = this.isOp(';') || this.p.t === 'eof' ? null : this.expr(); this.semi(); return { k: 'return', e, line }; }
        case 'echo': { this.i++; const args = [this.expr()]; while (this.isOp(',')) { this.i++; args.push(this.expr()); } this.semi(); return { k: 'echo', args, line }; }
        case 'print': this.err('print is not supported (use echo)'); break;
        case 'global': {
          this.i++; const names = [];
          do { if (this.p.t !== 'var') this.err('global needs $names'); names.push(this.p.v); this.i++; } while (this.isOp(',') && ++this.i);
          this.semi();
          return { k: 'global', names, line };
        }
        case 'unset': {
          this.i++; this.eat('('); const args = [];
          while (!this.isOp(')')) { args.push(this.expr()); if (this.isOp(',')) this.i++; }
          this.eat(')'); this.semi();
          return { k: 'unset', args, line };
        }
        case 'function':
          if (this.peek().t === 'id' || (this.isOp('&', this.peek()) && this.peek(2).t === 'id')) {
            this.i++; if (this.isOp('&')) this.err('functions returning by reference');
            const name = this.p.v; this.i++;
            const params = this.params();
            this.retType();
            const body = this.block();
            return { k: 'fn', name, params, body, line };
          }
          break;
        case 'declare': { this.i++; this.eat('('); while (!this.isOp(')')) this.i++; this.i++; this.semi(); return { k: 'nop', line }; }
        case 'static': if (this.peek().t === 'var') this.err('static variables in functions are not supported'); break;
        case 'switch': case 'match': case 'try': case 'throw': case 'class': case 'interface': case 'trait': case 'enum': case 'namespace': case 'use': case 'goto': case 'do':
          if (kw !== 'match' || this.isOp('(', this.peek())) this.err(`"${tok.v}" is not supported`);
          break;
        case 'endif': case 'endforeach': case 'endfor': case 'endwhile': case 'else': case 'elseif':
          this.err(`unexpected "${tok.v}"`); break;
      }
    }
    const e = this.expr();
    this.semi();
    return { k: 'expr', e, line };
  }
  altUntil(ends) {
    const b = [];
    while (!ends.some((k) => this.isKw(k))) { if (this.p.t === 'eof') this.err('missing ' + ends.join('/')); b.push(this.stmt()); }
    return b;
  }
  /** foreach's "as" part: $v, [$a, $b], list($a, $b) */
  target() {
    if (this.isOp('&')) this.err('foreach by reference is not supported');
    const e = this.unary();
    if (!(e.k === 'var' || e.k === 'arr' || e.k === 'idx')) this.err('foreach target must be a variable or a list');
    return e;
  }
  params() {
    this.eat('(');
    const ps = [];
    while (!this.isOp(')')) {
      this.type();
      if (this.isOp('&')) this.err('by-reference parameters are not supported');
      if (this.isOp('...')) this.err('variadic parameters are not supported');
      if (this.p.t !== 'var') this.err('expected a parameter');
      const name = this.p.v; this.i++;
      let def = null;
      if (this.isOp('=')) { this.i++; def = this.expr(); }
      ps.push({ name, def });
      if (this.isOp(',')) this.i++;
    }
    this.i++;
    return ps;
  }
  type() { while (this.p.t === 'id' && !this.isKw('fn') || this.isOp('?') || this.isOp('|') || (this.isOp('(') && false)) this.i++; }
  retType() { if (this.isOp(':')) { this.i++; this.type(); } }

  // expressions (Pratt; binding powers = PHP 8's precedence, BP above)
  expr(min = 0) {
    let left = this.unary();
    for (;;) {
      const tok = this.p;
      let op = tok.t === 'op' ? tok.v : tok.t === 'id' ? tok.v.toLowerCase() : null;
      if (op === null || !(op in BP)) break;
      const bp = BP[op];
      if (bp <= min) break;
      this.i++;
      if (op === '?') {
        if (this.isOp(':')) { this.i++; left = { k: 'tern', c: left, a: null, b: this.expr(5), line: tok.line }; continue; }
        const a = this.expr(0); this.eat(':');
        left = { k: 'tern', c: left, a, b: this.expr(5), line: tok.line };
        continue;
      }
      if (op === 'instanceof') this.err('instanceof is not supported');
      const right = op === '??' ? this.expr(bp - 1) : op === '**' ? this.expr(bp - 1) : this.expr(bp);
      left = { k: 'bin', op, l: left, r: right, line: tok.line };
    }
    return left;
  }
  unary() {
    const tok = this.p, line = tok.line;
    if (tok.t === 'op') {
      if (tok.v === '!') { this.i++; return { k: 'un', op: '!', e: this.expr(18), line }; }
      if (tok.v === '-' || tok.v === '+' || tok.v === '~') { this.i++; return { k: 'un', op: tok.v, e: this.expr(20), line }; }
      if (tok.v === '@') { this.i++; return { k: 'un', op: '@', e: this.expr(20), line }; }
      if (tok.v === '++' || tok.v === '--') { this.i++; const t = this.postfix(this.primary()); return { k: 'incdec', op: tok.v, prefix: true, target: t, line }; }
      if (tok.v === '&') this.err('references are not supported');
    }
    if (tok.t === 'cast') { this.i++; return { k: 'cast', t: tok.v, e: this.expr(20), line }; }
    const e = this.postfix(this.primary());
    // an assignment binds to the variable just read, whatever is to its left ("!$a = f()", "$x && $y = 1")
    if (this.p.t === 'op' && ASSIGN.has(this.p.v) && (e.k === 'var' || e.k === 'idx' || e.k === 'sprop' || e.k === 'prop' || (e.k === 'arr' && this.p.v === '='))) {
      const op = this.p.v; this.i++;
      if (this.isOp('&')) this.err('assignment by reference is not supported');
      return { k: 'assign', op, target: e, value: this.expr(3), line };
    }
    if (this.p.t === 'op' && (this.p.v === '++' || this.p.v === '--') && (e.k === 'var' || e.k === 'idx')) {
      const op = this.p.v; this.i++;
      return { k: 'incdec', op, prefix: false, target: e, line };
    }
    return e;
  }
  postfix(e) {
    for (;;) {
      const tok = this.p, line = tok.line;
      if (this.isOp('[')) {
        this.i++;
        if (this.isOp(']')) { this.i++; e = { k: 'idx', base: e, key: null, line }; continue; }
        const key = this.expr(); this.eat(']');
        e = { k: 'idx', base: e, key, line };
        continue;
      }
      if (this.isOp('{') && e.k === 'var' && false) continue;
      if (this.isOp('->') || this.isOp('?->')) {
        this.i++;
        if (this.p.t !== 'id') this.err('dynamic property names are not supported');
        const name = this.p.v; this.i++;
        if (this.isOp('(')) { e = { k: 'mcall', base: e, name, args: this.args(), line }; continue; }
        e = { k: 'prop', base: e, name, line };
        continue;
      }
      if (this.isOp('::')) {
        if (e.k !== 'name') this.err('"::" on an expression is not supported');
        this.i++;
        const cls = e.name;
        if (['self', 'static', 'parent'].includes(cls.toLowerCase())) this.err(cls + ':: outside a class');
        if (this.p.t === 'var') { const name = this.p.v; this.i++; e = { k: 'sprop', cls, name, line }; continue; }
        if (this.p.t !== 'id') this.err('expected a name after ::');
        const name = this.p.v; this.i++;
        if (this.isOp('(')) { e = { k: 'scall', cls, name, args: this.args(), line }; continue; }
        e = { k: 'cconst', cls, name, line };
        continue;
      }
      if (this.isOp('(')) {
        if (e.k === 'name') { e = { k: 'call', name: e.name, args: this.args(), line: e.line }; continue; }
        if (['var', 'idx', 'closure', 'paren', 'call', 'scall'].includes(e.k)) { e = { k: 'callv', callee: e, args: this.args(), line }; continue; }
        this.err('call on this expression is not supported');
      }
      break;
    }
    if (e.k === 'name') e = { k: 'const', name: e.name, line: e.line };
    if (e.k === 'paren') e = e.e;
    return e;
  }
  args() {
    this.eat('(');
    const a = [];
    while (!this.isOp(')')) {
      if (this.isOp('...')) {
        this.i++;
        if (this.isOp(')')) this.err('first-class callable syntax f(...) is not supported');
        a.push({ k: 'spread', e: this.expr(), line: this.p.line });
      } else {
        if (this.p.t === 'id' && this.isOp(':', this.peek()) && !this.isOp('::', this.peek())) this.err('named arguments are not supported');
        a.push(this.expr());
      }
      if (this.isOp(',')) this.i++; else if (!this.isOp(')')) this.err(`expected "," or ")", found ${this.desc()}`);
    }
    this.i++;
    return a;
  }
  arrayItems(end) {
    const items = [];
    while (!this.isOp(end)) {
      if (this.isOp(',')) { this.i++; items.push(null); continue; }   // [, $b] in a list
      if (this.isOp('...')) { this.i++; items.push({ spread: true, value: this.expr() }); }
      else {
        if (this.isOp('&')) this.err('references in arrays are not supported');
        const v = this.expr();
        if (this.isOp('=>')) { this.i++; if (this.isOp('&')) this.err('references in arrays are not supported'); items.push({ key: v, value: this.expr() }); }
        else items.push({ value: v });
      }
      if (this.isOp(',')) this.i++; else if (!this.isOp(end)) this.err(`expected "," or "${end}", found ${this.desc()}`);
    }
    this.i++;
    return items;
  }
  primary() {
    const tok = this.p, line = tok.line;
    switch (tok.t) {
      case 'var': this.i++; if (tok.v === 'this') this.err('$this is not supported'); return { k: 'var', name: tok.v, line };
      case 'num': this.i++; return { k: 'num', v: tok.v, float: tok.float, line };
      case 'str': this.i++; return { k: 'str', v: tok.v, line };
      case 'tpl': this.i++; return tok.v.length === 1 && typeof tok.v[0] === 'string' ? { k: 'str', v: tok.v[0], line } : { k: 'interp', parts: tok.v, line };
      case 'op':
        if (tok.v === '(') { this.i++; const e = this.expr(); this.eat(')'); return { k: 'paren', e, line }; }
        if (tok.v === '[') { this.i++; return { k: 'arr', items: this.arrayItems(']'), line }; }
        if (tok.v === '$') this.err('variable variables are not supported');
        break;
      case 'id': {
        const kw = tok.v.toLowerCase();
        if (kw === 'true' || kw === 'false') { this.i++; return { k: 'bool', v: kw === 'true', line }; }
        if (kw === 'null') { this.i++; return { k: 'null', line }; }
        if (kw === 'array' && this.isOp('(', this.peek())) { this.i += 2; return { k: 'arr', items: this.arrayItems(')'), line }; }
        if (kw === 'list' && this.isOp('(', this.peek())) { this.i += 2; return { k: 'arr', items: this.arrayItems(')'), line }; }
        if (kw === 'isset') { this.i++; const a = this.args(); return { k: 'isset', args: a, line }; }
        if (kw === 'empty') { this.i++; const a = this.args(); if (a.length !== 1) this.err('empty() takes one argument'); return { k: 'empty', e: a[0], line }; }
        if (kw === 'exit' || kw === 'die') { this.i++; let e = null; if (this.isOp('(')) { const a = this.args(); e = a[0] || null; } return { k: 'exit', e, line }; }
        if (['include', 'include_once', 'require', 'require_once'].includes(kw)) { this.i++; return { k: 'include', once: kw.endsWith('_once'), e: this.expr(3), line }; }
        if (kw === 'static' && (this.isKw('function', this.peek()) || this.isKw('fn', this.peek()))) { this.i++; return this.closure(); }
        if (kw === 'function' || kw === 'fn') return this.closure();
        if (['new', 'clone', 'print', 'yield', 'match', 'throw', 'eval'].includes(kw)) this.err(`"${tok.v}" is not supported`);
        this.i++;
        return { k: 'name', name: tok.v, line };
      }
    }
    this.err(`unexpected ${this.desc()}`);
  }
  closure() {
    const line = this.p.line;
    const arrow = this.isKw('fn');
    this.i++;
    if (this.isOp('&')) this.err('closures returning by reference');
    const params = this.params();
    const uses = [];
    if (!arrow && this.isKw('use')) {
      this.i++; this.eat('(');
      while (!this.isOp(')')) { if (this.isOp('&')) this.err('use (&$x) is not supported'); if (this.p.t !== 'var') this.err('expected $name in use()'); uses.push(this.p.v); this.i++; if (this.isOp(',')) this.i++; }
      this.i++;
    }
    this.retType();
    if (arrow) { this.eat('=>'); return { k: 'closure', arrow, params, uses, expr: this.expr(0), line }; }
    return { k: 'closure', arrow, params, uses, body: this.block(), line };
  }
}

// ------------------------------------------------------------------ JavaScript writer

const SUPERGLOBALS = new Set(['_GET', '_POST', '_COOKIE', '_SERVER', '_ENV', '_REQUEST', '_FILES', '_SESSION']);
const MAGIC = { PHP_EOL: '"\\n"', PHP_INT_MAX: String(Number.MAX_SAFE_INTEGER), M_PI: 'R.f(Math.PI)' };
const BYREF = new Set(['preg_match', 'preg_match_all', 'sort', 'rsort', 'usort', 'uasort', 'uksort', 'ksort', 'krsort', 'asort', 'arsort', 'array_push',
  'array_pop', 'array_shift', 'array_unshift', 'array_splice', 'shuffle', 'end', 'reset', 'next', 'prev', 'each', 'settype', 'parse_str', 'extract', 'compact', 'func_get_args', 'get_defined_vars']);

export class Writer {
  constructor(file, rel) {
    this.file = file; this.rel = rel;
    this.uid = 0; this.loops = [];
    this.used = { fns: new Set(), classes: new Set(), consts: new Set(), patterns: [] };
  }
  err(m, n) { throw new ConvertError(`${this.rel}:${n?.line ?? '?'}: ${m}`); }
  w(n) { return `(__FILE__ + ":${n.line ?? 0}")`; }
  /** The module: hoisted functions first (PHP declares a file's top-level functions before it runs). */
  program(body) {
    const hoisted = body.filter((s) => s.k === 'fn').map((s) => this.stmt(s, '  ')).join('');
    const rest = body.filter((s) => s.k !== 'fn').map((s) => this.stmt(s, '  ')).join('');
    return `// ${this.rel}: converted from PHP by devshell/nophp/node/inc2js.mjs — do not edit, edit the PHP and convert again\n`
      + `export default (R) => function template($, __FILE__) {\n  const __DIR__ = R.dirname(__FILE__);\n${hoisted}${rest}  return 1;\n};\n`;
  }
  block(body, ind) { return body.map((s) => this.stmt(s, ind)).join(''); }
  stmt(s, ind) {
    const I = ind, I2 = ind + '  ';
    switch (s.k) {
      case 'nop': return '';
      case 'html': return `${I}R.echo(${JSON.stringify(s.v)});\n`;
      case 'echo': return s.args.map((a) => `${I}R.echo(${this.ex(a)});\n`).join('');
      case 'expr': return `${I}${this.ex(s.e)};\n`;
      case 'block': return this.block(s.body, ind);
      case 'if': {
        let o = '';
        s.branches.forEach((b, i) => { o += `${i ? ' else if' : I + 'if'} (R.toBool(${this.ex(b.c)})) {\n${this.block(b.body, I2)}${I}}`; });
        if (s.els) o += ` else {\n${this.block(s.els, I2)}${I}}`;
        return o + '\n';
      }
      case 'foreach': {
        const n = ++this.uid, label = `L${n}`;
        this.loops.push(label);
        let o = `${I}${label}: for (const [k${n}, v${n}] of R.iter(${this.ex(s.e)}, ${this.w(s)})) {\n`;
        if (s.key) o += `${I2}${this.assignTo(s.key, `k${n}`, s)};\n`;
        o += `${I2}${this.assignTo(s.val, `v${n}`, s)};\n`;
        o += this.block(s.body, I2) + `${I}}\n`;
        this.loops.pop();
        return o;
      }
      case 'for': {
        const n = ++this.uid, label = `L${n}`;
        this.loops.push(label);
        const init = s.init.map((e) => this.ex(e)).join(', ');
        const cond = s.cond.length ? s.cond.map((e, i) => (i === s.cond.length - 1 ? `R.toBool(${this.ex(e)})` : this.ex(e))).join(', ') : 'true';
        const step = s.step.map((e) => this.ex(e)).join(', ');
        const o = `${I}${label}: for (${init}; ${cond}; ${step}) {\n${this.block(s.body, I2)}${I}}\n`;
        this.loops.pop();
        return o;
      }
      case 'while': {
        const n = ++this.uid, label = `L${n}`;
        this.loops.push(label);
        const o = `${I}${label}: while (R.toBool(${this.ex(s.c)})) {\n${this.block(s.body, I2)}${I}}\n`;
        this.loops.pop();
        return o;
      }
      case 'continue': case 'break': {
        if (s.n > this.loops.length || s.n < 1) this.err(`"${s.k} ${s.n}" outside enough loops`, s);
        return `${I}${s.k} ${this.loops[this.loops.length - s.n]};\n`;
      }
      case 'return': return `${I}return ${s.e ? this.ex(s.e) : 'null'};\n`;
      case 'global': return s.names.map((n) => `${I}R.bindGlobal($, ${JSON.stringify(n)});\n`).join('');
      case 'unset': return s.args.map((a) => {
        if (a.k === 'var') return `${I}delete $[${JSON.stringify(a.name)}];\n`;
        const { scope, name, keys } = this.path(a);
        return `${I}R.unsetPath(${scope}, ${JSON.stringify(name)}, [${keys.join(', ')}]);\n`;
      }).join('');
      case 'fn': {
        const saved = this.loops; this.loops = [];
        const o = `${I}R.defFn(${JSON.stringify(s.name)}, (...a) => {\n${I2}const $ = Object.create(null);\n${this.bindParams(s.params, I2, s)}${this.block(s.body, I2)}${I2}return null;\n${I}}, ${this.w(s)});\n`;
        this.loops = saved;
        return o;
      }
    }
    this.err('statement ' + s.k, s);
  }
  bindParams(params, ind, n) {
    return params.map((p, i) => `${ind}$[${JSON.stringify(p.name)}] = a.length > ${i} ? a[${i}] : ${p.def ? this.ex(p.def) : `R.missingArg(${i}, ${this.w(n)})`};\n`).join('');
  }
  /** $a[k1][k2] → the variable's scope, its name and the keys (R.APPEND for []). */
  path(e) {
    const keys = [];
    let b = e;
    while (b.k === 'idx') { keys.unshift(b.key === null ? 'R.APPEND' : this.ex(b.key)); b = b.base; }
    if (b.k !== 'var') this.err('cannot write to this expression', e);
    return { scope: SUPERGLOBALS.has(b.name) ? 'R.sg' : '$', name: b.name, keys };
  }
  /** Code that stores the JS expression `val` in a PHP target ($x, $a['k'], [$a, $b]) and gives the value. */
  assignTo(t, val, n) {
    if (t.k === 'var') {
      if (SUPERGLOBALS.has(t.name)) this.err('assigning a whole superglobal', n);
      return `($[${JSON.stringify(t.name)}] = ${val})`;
    }
    if (t.k === 'idx') {
      const { scope, name, keys } = this.path(t);
      return `R.assignPath(${scope}, ${JSON.stringify(name)}, [${keys.join(', ')}], ${val}, ${this.w(n)})`;
    }
    if (t.k === 'sprop') { this.used.classes.add(t.cls); return `R.setSprop(${JSON.stringify(t.cls)}, ${JSON.stringify(t.name)}, ${val}, ${this.w(n)})`; }
    if (t.k === 'arr') {
      const tmp = `d${++this.uid}`;
      let auto = 0;
      const parts = [];
      for (const it of t.items) {
        if (it === null) { auto++; continue; }
        if (it.spread) this.err('... in a list', n);
        const key = it.key ? this.ex(it.key) : String(auto++);
        parts.push(this.assignTo(it.value, `R.idx(${tmp}, ${key}, ${this.w(n)})`, n));
      }
      return `((${tmp}) => { ${parts.join('; ')}; return ${tmp}; })(${val})`;
    }
    if (t.k === 'prop') this.err('properties ($a->b) are not supported', n);
    this.err('cannot assign to ' + t.k, n);
  }
  /** An expression read inside isset() / ?? / empty(): no warning for what is missing. */
  quiet(e) {
    if (e.k === 'var') return SUPERGLOBALS.has(e.name) ? `R.sg[${JSON.stringify(e.name)}]` : `R.vq($, ${JSON.stringify(e.name)})`;
    if (e.k === 'idx') { if (e.key === null) this.err('[] in a read', e); return `R.idxq(${this.quiet(e.base)}, ${this.ex(e.key)})`; }
    return this.ex(e);
  }
  ex(e) {
    switch (e.k) {
      case 'var':
        if (SUPERGLOBALS.has(e.name)) return `R.sg[${JSON.stringify(e.name)}]`;
        return `R.rv($, ${JSON.stringify(e.name)}, ${this.w(e)})`;
      case 'num': return e.float ? `R.f(${e.v})` : String(e.v);
      case 'str': return JSON.stringify(e.v);
      case 'bool': return String(e.v);
      case 'null': return 'null';
      case 'interp': return '(' + e.parts.map((p) => (typeof p === 'string' ? JSON.stringify(p) : `R.toStr(${this.ex(p)})`)).join(' + ') + ')';
      case 'arr': {
        const items = e.items.map((it) => {
          if (it === null) this.err('empty slot in an array literal', e);
          if (it.spread) return `[R.SPREAD, ${this.ex(it.value)}]`;
          return `[${it.key ? this.ex(it.key) : 'R.NOKEY'}, ${this.ex(it.value)}]`;
        });
        return `R.arr([${items.join(', ')}])`;
      }
      case 'idx':
        if (e.key === null) this.err('[] in a read', e);
        return `R.idx(${this.ex(e.base)}, ${this.ex(e.key)}, ${this.w(e)})`;
      case 'prop': case 'mcall': this.err('objects ($a->b) are not supported', e); break;
      case 'sprop': this.used.classes.add(e.cls); return `R.sprop(${JSON.stringify(e.cls)}, ${JSON.stringify(e.name)}, ${this.w(e)})`;
      case 'cconst': this.used.classes.add(e.cls); this.used.consts.add(e.cls + '::' + e.name); return `R.cconst(${JSON.stringify(e.cls)}, ${JSON.stringify(e.name)}, ${this.w(e)})`;
      case 'const': {
        const n = e.name, u = n.toUpperCase();
        if (u === '__DIR__') return '__DIR__';
        if (u === '__FILE__') return '__FILE__';
        if (u === '__LINE__') return String(e.line);
        if (n in MAGIC) return MAGIC[n];
        this.used.consts.add(n);
        return `R.constant(${JSON.stringify(n)}, ${this.w(e)})`;
      }
      case 'call': {
        const lname = e.name.toLowerCase();
        if (BYREF.has(lname) && !(lname === 'preg_match' && e.args.length < 3)) this.err(`${e.name}() takes a variable by reference; not supported`, e);
        this.used.fns.add(e.name);
        if (/^preg_/.test(lname) && e.args[0]?.k === 'str') this.used.patterns.push({ p: e.args[0].v, line: e.line });
        return `R.call(${JSON.stringify(e.name)}, ${this.argList(e.args)}, ${this.w(e)})`;
      }
      case 'scall': this.used.classes.add(e.cls); this.used.fns.add(e.cls + '::' + e.name); return `R.scall(${JSON.stringify(e.cls)}, ${JSON.stringify(e.name)}, ${this.argList(e.args)}, ${this.w(e)})`;
      case 'callv': return `R.callv(${this.ex(e.callee)}, ${this.argList(e.args)}, ${this.w(e)})`;
      case 'un':
        if (e.op === '!') return `!R.toBool(${this.ex(e.e)})`;
        if (e.op === '-') return e.e.k === 'num' && e.e.v !== 0 ? (e.e.float ? `R.f(${-e.e.v})` : String(-e.e.v)) : `R.neg(${this.ex(e.e)})`;
        if (e.op === '+') return `R.toNum(${this.ex(e.e)})`;
        if (e.op === '@') return `R.silenced(() => ${this.ex(e.e)})`;
        if (e.op === '~') return `R.bit('~', ${this.ex(e.e)}, 0)`;
        this.err('operator ' + e.op, e); break;
      case 'cast': {
        const v = this.ex(e.e);
        switch (e.t) {
          case 'int': case 'integer': return `R.toInt(${v})`;
          case 'float': case 'double': return `R.toFloat(${v})`;
          case 'string': return `R.toStr(${v})`;
          case 'bool': case 'boolean': return `R.toBool(${v})`;
          case 'array': return `R.toArr(${v})`;
          case 'object': return `R.toObj(${v})`;
        }
        break;
      }
      case 'bin': {
        const l = () => this.ex(e.l), r = () => this.ex(e.r);
        switch (e.op) {
          case '&&': case 'and': return `(R.toBool(${l()}) && R.toBool(${r()}))`;
          case '||': case 'or': return `(R.toBool(${l()}) || R.toBool(${r()}))`;
          case 'xor': return `(R.toBool(${l()}) !== R.toBool(${r()}))`;
          case '??': { const t = `q${++this.uid}`; return `((${t}) => ${t} !== null ? ${t} : ${r()})(${this.quiet(e.l)})`; }
          case '.': return `R.cat(${l()}, ${r()})`;
          case '+': return `R.add(${l()}, ${r()})`;
          case '-': return `R.sub(${l()}, ${r()})`;
          case '*': return `R.mul(${l()}, ${r()})`;
          case '/': return `R.div(${l()}, ${r()})`;
          case '%': return `R.mod(${l()}, ${r()})`;
          case '**': return `R.pow(${l()}, ${r()})`;
          case '|': case '&': case '^': case '<<': case '>>': return `R.bit(${JSON.stringify(e.op)}, ${l()}, ${r()})`;
          case '===': return `R.strictEq(${l()}, ${r()})`;
          case '!==': return `!R.strictEq(${l()}, ${r()})`;
          case '==': return `R.looseEq(${l()}, ${r()})`;
          case '!=': case '<>': return `!R.looseEq(${l()}, ${r()})`;
          case '<': return `(R.cmp(${l()}, ${r()}) < 0)`;
          case '<=': return `(R.cmp(${l()}, ${r()}) <= 0)`;
          case '>': return `(R.cmp(${l()}, ${r()}) > 0)`;
          case '>=': return `(R.cmp(${l()}, ${r()}) >= 0)`;
          case '<=>': return `R.cmp(${l()}, ${r()})`;
        }
        this.err('operator ' + e.op, e); break;
      }
      case 'tern': {
        if (e.a === null) { const t = `q${++this.uid}`; return `((${t}) => R.toBool(${t}) ? ${t} : ${this.ex(e.b)})(${this.ex(e.c)})`; }
        return `(R.toBool(${this.ex(e.c)}) ? ${this.ex(e.a)} : ${this.ex(e.b)})`;
      }
      case 'assign': {
        if (e.op === '=') return this.assignTo(e.target, this.ex(e.value), e);
        if (e.op === '??=') { const t = `q${++this.uid}`; return `((${t}) => ${t} !== null ? ${t} : ${this.assignTo(e.target, this.ex(e.value), e)})(${this.quiet(e.target)})`; }
        const fn = { '.=': 'cat', '+=': 'add', '-=': 'sub', '*=': 'mul', '/=': 'div', '%=': 'mod' }[e.op];
        if (!fn) this.err('operator ' + e.op, e);
        return this.assignTo(e.target, `R.${fn}(${this.ex(e.target)}, ${this.ex(e.value)})`, e);
      }
      case 'incdec': {
        if (e.target.k !== 'var') this.err('++/-- on anything but a variable', e);
        return `R.incdec($, ${JSON.stringify(e.target.name)}, ${e.op === '++' ? 1 : -1}, ${!e.prefix}, ${this.w(e)})`;
      }
      case 'isset': return '(' + e.args.map((a) => `${this.quiet(a)} !== null`).join(' && ') + ')';
      case 'empty': return `!R.toBool(${this.quiet(e.e)})`;
      case 'exit': return `R.exit(${e.e ? this.ex(e.e) : 'null'})`;
      case 'include': return `R.include(${this.ex(e.e)}, $, ${e.once}, ${this.w(e)})`;
      case 'closure': {
        const saved = this.loops; this.loops = [];
        let o;
        if (e.arrow) o = `R.closure(((c) => (...a) => { const $ = Object.assign(Object.create(null), c);\n${this.bindParams(e.params, '    ', e)}    return ${this.ex(e.expr)}; })(R.snapshot($)))`;
        else {
          const cap = e.uses.map((u) => `${JSON.stringify(u)}: R.rv($, ${JSON.stringify(u)}, ${this.w(e)})`).join(', ');
          o = `R.closure(((c) => (...a) => { const $ = Object.assign(Object.create(null), c);\n${this.bindParams(e.params, '    ', e)}${this.block(e.body, '    ')}    return null; })({${cap}}))`;
        }
        this.loops = saved;
        return o;
      }
      case 'spread': this.err('... outside a call', e); break;
    }
    this.err('expression ' + e.k, e);
  }
  argList(args) {
    if (!args.some((a) => a.k === 'spread')) return '[' + args.map((a) => this.ex(a)).join(', ') + ']';
    return '[' + args.map((a) => (a.k === 'spread' ? `...R.iter(${this.ex(a.e)}).map((x) => x[1])` : this.ex(a))).join(', ') + ']';
  }
}

/** PHP source → { js, used } (throws ConvertError with file:line). */
export function convert(src, file, rel = path.basename(file)) {
  const toks = lex(src, rel);
  const body = new Parser(toks, rel).program();
  const w = new Writer(file, rel);
  const js = w.program(body);
  return { js, used: w.used };
}

// ------------------------------------------------------------------ command line

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  const outDir = outAt >= 0 ? args.splice(outAt, 2)[1] : null;
  const check = args.includes('--check');
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length) { console.error('usage: inc2js.mjs [--out dir | --check] <file.php|.inc>…'); process.exit(2); }
  let failed = 0;
  const all = { fns: new Set(), classes: new Set(), consts: new Set() };
  for (const f of files) {
    try {
      const { js, used } = convert(fs.readFileSync(f, 'utf8'), path.resolve(f), path.relative(process.cwd(), path.resolve(f)));
      for (const k of Object.keys(all)) for (const x of used[k]) all[k].add(x);
      if (outDir) { fs.mkdirSync(outDir, { recursive: true }); const o = path.join(outDir, path.basename(f).replace(/\.(php|inc)$/, '') + '.js'); fs.writeFileSync(o, js); console.error('wrote ' + o); }
      else if (!check) process.stdout.write(js);
      else console.error('ok ' + f);
    } catch (e) {
      if (!(e instanceof ConvertError)) throw e;
      console.error('inc2js: ' + e.message); failed++;
    }
  }
  if (check) {
    const { missing } = await import('./fns.mjs');
    const m = missing(all);
    console.error(m.length ? 'not in rt / shell.mjs (a call to one of these stops the page):\n  ' + m.join('\n  ') : 'every function, class and constant they use is there');
  }
  process.exit(failed ? 1 : 0);
}
