// toml-lite: a reader for the TOML files that discover reads in a Rust repo (Cargo.toml,
// Cargo.lock, rust-toolchain.toml, .cargo/config.toml, deny.toml). It is not a validating
// TOML parser.
//
// Supported (TOML 1.0): bare, quoted and dotted keys; tables and arrays of tables, also below
// an array of tables; basic, literal and multi-line strings with escapes; integers (also hex,
// octal, binary and with _), floats, inf and nan; booleans; arrays over several lines with
// comments and a trailing comma; inline tables; comments. A date or time value stays a string.
//
// The reader throws TomlLiteError on a syntax error, on a key defined twice, on a table
// header that names a key that already holds a value, on a table that a header or dotted keys
// define twice, and on a header or a dotted key that extends an inline table or an array
// value. It does not check every rule of the specification (for example, it accepts a newline
// inside an inline table).
// Every key is set as an own property, so a key such as __proto__ changes no prototype.

export class TomlLiteError extends Error {}

const BARE_KEY = /[A-Za-z0-9_-]/;
const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };
const NUMBER = /^[+-]?(?:0x[0-9A-Fa-f][0-9A-Fa-f_]*|0o[0-7][0-7_]*|0b[01][01_]*|(?:\d[\d_]*)(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?|inf|nan)$/;
const DATE_OR_TIME = /^(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:[Zz]|[+-]\d{2}:\d{2})?|\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (obj, key) => Object.hasOwn(obj, key);
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  return value;
}

export function parseToml(text, { file = '<toml>' } = {}) {
  const s = String(text).replace(/^﻿/, '');
  let i = 0;
  const lineAt = (at) => s.slice(0, at).split('\n').length;
  const fail = (msg, at = i) => { throw new TomlLiteError(`${file}:${lineAt(at)}: toml-lite: ${msg}`); };

  const skipSpace = () => { while (s[i] === ' ' || s[i] === '\t') i += 1; };
  const skipComment = () => { if (s[i] === '#') while (i < s.length && s[i] !== '\n') i += 1; };
  // Whitespace, comments and newlines: inside an array, and between statements.
  const skipAll = () => {
    for (;;) {
      skipSpace();
      skipComment();
      if (s[i] === '\n') i += 1;
      else if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
      else return;
    }
  };
  const endOfLine = () => {
    skipSpace();
    skipComment();
    if (i >= s.length) return;
    if (s[i] === '\n') { i += 1; return; }
    if (s[i] === '\r' && s[i + 1] === '\n') { i += 2; return; }
    fail(`unexpected ${JSON.stringify(s[i])} after a value`);
  };

  function hexChar(len) {
    const hex = s.slice(i, i + len);
    if (!new RegExp(`^[0-9A-Fa-f]{${len}}$`).test(hex)) fail('bad unicode escape');
    i += len;
    return String.fromCodePoint(parseInt(hex, 16));
  }

  function basicString(multi) {
    let out = '';
    if (multi && s[i] === '\n') i += 1;
    else if (multi && s[i] === '\r' && s[i + 1] === '\n') i += 2;
    for (;;) {
      if (i >= s.length) fail('unterminated string');
      const c = s[i];
      if (multi && s.startsWith('"""', i)) {
        let end = i + 3;
        while (s[end] === '"' && end - i < 5) end += 1;
        out += '"'.repeat(end - i - 3);
        i = end;
        return out;
      }
      if (!multi && c === '"') { i += 1; return out; }
      if (!multi && c === '\n') fail('newline in a string');
      if (c === '\\') {
        const e = s[i + 1];
        i += 2;
        if (e in ESCAPES) out += ESCAPES[e];
        else if (e === 'u') out += hexChar(4);
        else if (e === 'U') out += hexChar(8);
        else if (e === 'x') out += hexChar(2);
        else if (multi && /[ \t\r\n]/.test(e)) {
          i -= 1;
          const rest = /^[ \t]*\r?\n[ \t\r\n]*/.exec(s.slice(i));
          if (!rest) fail('bad line-ending backslash');
          i += rest[0].length;
        } else fail(`bad escape \\${e}`);
        continue;
      }
      out += c;
      i += 1;
    }
  }

  function literalString(multi) {
    if (multi && s[i] === '\n') i += 1;
    else if (multi && s[i] === '\r' && s[i + 1] === '\n') i += 2;
    const close = multi ? "'''" : "'";
    const end = s.indexOf(close, i);
    if (end < 0) fail('unterminated string');
    // A multi-line literal string may end with one or two apostrophes before the delimiter.
    let stop = end;
    if (multi) while (s[stop + 3] === "'" && stop - end < 2) stop += 1;
    const out = s.slice(i, stop);
    if (!multi && out.includes('\n')) fail('newline in a string');
    i = stop + close.length;
    return out;
  }

  function string() {
    if (s.startsWith('"""', i)) { i += 3; return basicString(true); }
    if (s.startsWith("'''", i)) { i += 3; return literalString(true); }
    if (s[i] === '"') { i += 1; return basicString(false); }
    i += 1;
    return literalString(false);
  }

  function keyPart() {
    skipSpace();
    if (s[i] === '"' || s[i] === "'") {
      if (s.startsWith('"""', i) || s.startsWith("'''", i)) fail('a key cannot be a multi-line string');
      return string();
    }
    const start = i;
    while (i < s.length && BARE_KEY.test(s[i])) i += 1;
    if (i === start) fail(`expected a key, found ${JSON.stringify(s[i] ?? 'end of file')}`);
    return s.slice(start, i);
  }

  function key() {
    const parts = [keyPart()];
    skipSpace();
    while (s[i] === '.') {
      i += 1;
      parts.push(keyPart());
      skipSpace();
    }
    return parts;
  }

  function bareValue() {
    const start = i;
    while (i < s.length && !/[\s,\]}#]/.test(s[i])) i += 1;
    let token = s.slice(start, i);
    // A date and a time separated by one space: "1979-05-27 07:32:00Z".
    if (/^\d{4}-\d{2}-\d{2}$/.test(token) && s[i] === ' ' && /\d{2}:\d{2}/.test(s.slice(i + 1, i + 6))) {
      i += 1;
      while (i < s.length && !/[\s,\]}#]/.test(s[i])) i += 1;
      token = s.slice(start, i);
    }
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (DATE_OR_TIME.test(token)) return token;
    if (!NUMBER.test(token)) fail(`unknown value ${JSON.stringify(token || s[i] || 'end of file')}`, start);
    const plain = token.replace(/_/g, '');
    if (/inf$/.test(plain)) return plain.startsWith('-') ? -Infinity : Infinity;
    if (/nan$/.test(plain)) return NaN;
    if (/^[+-]?0[xob]/.test(plain)) {
      const sign = plain.startsWith('-') ? -1 : 1;
      return sign * Number(plain.replace(/^[+-]/, ''));
    }
    return Number(plain);
  }

  function array() {
    i += 1;
    const out = [];
    for (;;) {
      skipAll();
      if (s[i] === ']') { i += 1; return out; }
      out.push(value());
      skipAll();
      if (s[i] === ',') { i += 1; continue; }
      if (s[i] === ']') { i += 1; return out; }
      fail('expected , or ] in an array');
    }
  }

  function inlineTable() {
    i += 1;
    const out = {};
    skipAll();
    if (s[i] === '}') { i += 1; return frozen(out); }
    for (;;) {
      assign(out, key());
      skipAll();
      if (s[i] === ',') { i += 1; skipAll(); continue; }
      if (s[i] === '}') { i += 1; return frozen(out); }
      fail('expected , or } in an inline table');
    }
  }

  function value() {
    skipSpace();
    const c = s[i];
    if (c === '"' || c === "'") return string();
    if (c === '[') return frozen(array());
    if (c === '{') return inlineTable();
    return bareValue();
  }

  // key = value into table: dotted keys create the tables between. A table that a header
  // defined cannot get more keys through a dotted key, and an inline table cannot be extended.
  function assign(table, parts) {
    skipSpace();
    if (s[i] !== '=') fail('expected = after a key');
    i += 1;
    let t = table;
    for (const p of parts.slice(0, -1)) {
      if (!own(t, p)) setOwn(t, p, {});
      else if (!isTable(t[p])) fail(`key ${p} already holds a value`);
      else if (FROZEN.has(t[p])) fail(`key ${parts.join('.')} extends an inline table`);
      else if (DEFINED.has(t[p])) fail(`key ${parts.join('.')} adds to the table ${p}, which is defined already`);
      t = t[p];
      dotted.add(t);
    }
    const last = parts[parts.length - 1];
    if (own(t, last)) fail(`key ${parts.join('.')} is defined twice`);
    setOwn(t, last, value());
  }

  // The table that a header names. Below an array of tables it is the last element. An inline
  // table or an array value cannot be extended.
  function descend(parts) {
    let t = root;
    for (const p of parts) {
      if (!own(t, p)) setOwn(t, p, {});
      let next = t[p];
      if (FROZEN.has(next)) fail(`table ${parts.join('.')} extends an inline table or an array`);
      if (Array.isArray(next)) next = next[next.length - 1];
      if (!isTable(next) || FROZEN.has(next)) fail(`key ${p} already holds a value`);
      t = next;
    }
    return t;
  }

  // Tables that a header or dotted keys defined, and values that cannot be extended (inline
  // tables and arrays). The tables that dotted keys create in the current section join
  // DEFINED at the next header, so more dotted keys of the same section can add to them.
  const DEFINED = new WeakSet();
  const FROZEN = new WeakSet();
  const dotted = new Set();
  function frozen(v) { FROZEN.add(v); return v; }
  const endSection = () => { for (const t of dotted) DEFINED.add(t); dotted.clear(); };

  const root = {};
  let current = root;
  for (;;) {
    skipAll();
    if (i >= s.length) return root;
    if (s.startsWith('[[', i)) {
      endSection();
      i += 2;
      const parts = key();
      if (!s.startsWith(']]', i)) fail('expected ]] after an array-of-tables header');
      i += 2;
      const parent = descend(parts.slice(0, -1));
      const last = parts[parts.length - 1];
      if (!own(parent, last)) setOwn(parent, last, []);
      if (!Array.isArray(parent[last]) || FROZEN.has(parent[last])) fail(`key ${parts.join('.')} is not an array of tables`);
      current = {};
      DEFINED.add(current);
      parent[last].push(current);
    } else if (s[i] === '[') {
      endSection();
      i += 1;
      const parts = key();
      if (s[i] !== ']') fail('expected ] after a table header');
      i += 1;
      current = descend(parts);
      if (DEFINED.has(current)) fail(`table ${parts.join('.')} is defined twice`);
      DEFINED.add(current);
    } else {
      assign(current, key());
    }
    endOfLine();
  }
}
