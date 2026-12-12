// Dependency names per ecosystem for factory-audit. It reads manifest files as text. It never runs
// a package manager, never resolves versions and never reads anything outside the repository.
//
//   const { js, python, rust, warnings, unread } = collectDeps(root, files);
//   js, python, rust   Map of dependency name to the first repo-relative path that declares it
//                      (the first in the order of "files"; the caller passes sorted paths)
//   warnings           one line per file that was skipped or not understood, in file order
//   unread             the manifests that were skipped (too large, binary, unreadable), so that
//                      the caller knows that a dependency may be missing
//
// Paths that isIgnoredPath in catalogue.mjs names (directories called fixture, fixtures, testdata,
// __fixtures__, vendor or node_modules, and eval cases, eval keys and asset templates) are not
// read. Test fixtures, vendored code and templates are not the project's own dependencies.
//
// JavaScript: package.json is parsed with JSON.parse. The keys of dependencies, devDependencies,
// peerDependencies and optionalDependencies count. A parse error adds a warning.
//
// Python and Rust manifests are TOML. This is a token reader, not a TOML parser. It reads
// "[table]" headers, "key = value" lines, arrays and inline tables that span several lines, and
// strings. It drops comments. It does not check that the file is valid TOML.
//
//   Python, read:
//     pyproject.toml   [project] dependencies; [project.optional-dependencies] every key;
//                      [dependency-groups] every key (inline tables such as include-group are
//                      skipped); [tool.poetry.dependencies], [tool.poetry.dev-dependencies] and
//                      [tool.poetry.group.NAME.dependencies], as keys or as a
//                      [tool.poetry.dependencies.NAME] header ("python" is not a dependency);
//                      [tool.uv] dev-dependencies.
//     requirements*.txt   one requirement per line, at any depth.
//     setup.cfg        install_requires in any section.
//   Python, not read: optional-dependencies or dependency-groups written as one inline table,
//     dotted keys outside a table header ("project.dependencies = ..."), other tool tables
//     (pdm, hatch), Pipfile, setup.py, environment.yml, requirements in other file names,
//     "-r" includes, "-e" and URL lines, setup.cfg extras_require and tests_require.
//   Names are normalised: lower case, and each run of "-", "_" and "." becomes "-".
//
//   Rust, read (Cargo.toml at any depth): keys of [dependencies], [dev-dependencies],
//     [build-dependencies], [workspace.dependencies] and
//     [target.CFG.dependencies | dev-dependencies | build-dependencies]; the NAME of a
//     [dependencies.NAME] style header in any of those tables. A dotted key such as
//     "serde.workspace = true" counts as "serde".
//   Rust, not read: the real crate name behind "package = ..." (the key counts), [patch],
//     [replace], dotted keys outside a table header. Names stay as written.

import { isIgnoredPath } from './catalogue.mjs';
import { readCapped } from './read.mjs';

const JS_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
const stripBom = (text) => text.replace(/^﻿/, '');
export const normalisePythonName = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

// ---------------------------------------------------------------------------------------------
// TOML token reader

// Index of the first "=" that is outside quotes, or -1.
function findEquals(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '=') {
      return i;
    }
  }
  return -1;
}

// "a.\"b.c\".d" becomes ["a", "b.c", "d"].
function splitKey(raw) {
  const parts = [];
  let cur = '';
  let quote = null;
  for (const c of raw) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '.') {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  parts.push(cur.trim());
  return parts;
}

// Reads one value that starts on lines[start] after the "=". It follows arrays, inline tables and
// multi-line strings onto later lines and drops comments. Returns the value text, the index of its
// last line, and whether every bracket closed.
function collectValue(lines, start, first) {
  let out = '';
  let depth = 0;
  let str = null;
  let index = start;
  let text = first;
  for (;;) {
    for (let p = 0; p < text.length; p += 1) {
      const c = text[p];
      if (str) {
        out += c;
        if (str.startsWith('"') && c === '\\' && str.length === 1 && p + 1 < text.length) {
          p += 1;
          out += text[p];
        } else if (text.startsWith(str, p)) {
          out += str.slice(1);
          p += str.length - 1;
          str = null;
        }
        continue;
      }
      if (c === '#') break;
      if (c === '"' || c === "'") {
        const triple = c.repeat(3);
        str = text.startsWith(triple, p) ? triple : c;
        out += str;
        p += str.length - 1;
        continue;
      }
      if (c === '[' || c === '{') depth += 1;
      if (c === ']' || c === '}') depth -= 1;
      out += c;
    }
    if (str !== null && str.length === 1) str = null;
    if (depth <= 0 && str === null) return { value: out, end: index, closed: true };
    index += 1;
    if (index >= lines.length) return { value: out, end: lines.length - 1, closed: false };
    out += '\n';
    text = lines[index];
  }
}

// Every string in a value, with the bracket depth and brace depth where it stands.
function stringsIn(value) {
  const found = [];
  let bracket = 0;
  let brace = 0;
  for (let p = 0; p < value.length; p += 1) {
    const c = value[p];
    if (c === '"' || c === "'") {
      const triple = c.repeat(3);
      const delim = value.startsWith(triple, p) ? triple : c;
      let q = p + delim.length;
      let s = '';
      while (q < value.length && !value.startsWith(delim, q)) {
        if (delim === '"' && value[q] === '\\' && q + 1 < value.length) q += 1;
        s += value[q];
        q += 1;
      }
      found.push({ s, bracket, brace });
      p = q + delim.length - 1;
    } else if (c === '[') bracket += 1;
    else if (c === ']') bracket -= 1;
    else if (c === '{') brace += 1;
    else if (c === '}') brace -= 1;
  }
  return found;
}

// Returns events in file order:
//   { type: 'table', name, line }                  a [header] or [[header]], name as written
//   { type: 'kv', table, key, value, line }        key is the list of dotted key parts
function scanToml(text, path, warnings) {
  const lines = stripBom(text).split(/\r?\n/);
  const events = [];
  let table = null;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('[')) {
      const m = /^\[\[?(.+?)\]\]?\s*(?:#.*)?$/.exec(trimmed);
      if (m) {
        table = m[1].trim();
        events.push({ type: 'table', name: table, line: i + 1 });
      }
      continue;
    }
    const eq = findEquals(trimmed);
    if (eq < 0) continue;
    const key = splitKey(trimmed.slice(0, eq));
    const { value, end, closed } = collectValue(lines, i, trimmed.slice(eq + 1));
    if (!closed) warnings.push(path + ': a value that starts at line ' + (i + 1) + ' never closes');
    events.push({ type: 'kv', table, key, value, line: i + 1 });
    i = end;
  }
  return events;
}

// A header name with quotes dropped and spaces around dots removed.
const plainTable = (name) => name.replace(/["']/g, '').replace(/\s*\.\s*/g, '.').trim();

// ---------------------------------------------------------------------------------------------
// Python

// "Foo_Bar[extra] >= 1.0 ; python_version < '3.9'" gives "foo-bar". Returns null when the text is
// not a requirement name (an option, a URL, a path).
export function requirementName(text) {
  const m = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(?:$|[<>=!~;@(,\s])/.exec(text);
  return m ? normalisePythonName(m[1]) : null;
}

function arrayItems(value) {
  return stringsIn(value).filter((x) => x.bracket === 1 && x.brace === 0).map((x) => x.s);
}

function pyprojectNames(text, path, warnings) {
  const names = [];
  const poetryTable = /^tool\.poetry\.(?:dev-dependencies|dependencies|group\.[^.]+\.dependencies)$/;
  const poetryNamed = /^tool\.poetry\.(?:(?:dev-)?dependencies|group\.[^.]+\.dependencies)\.(.+)$/;
  for (const ev of scanToml(text, path, warnings)) {
    if (ev.type === 'table') {
      const m = poetryNamed.exec(plainTable(ev.name));
      if (m && m[1] !== 'python') names.push(normalisePythonName(m[1]));
      continue;
    }
    const table = ev.table === null ? null : plainTable(ev.table);
    const key = ev.key[0];
    if (table === 'project' && ev.key.length === 1 && key === 'dependencies') {
      names.push(...arrayItems(ev.value).map(requirementName));
    } else if (table === 'project.optional-dependencies' || table === 'dependency-groups') {
      names.push(...arrayItems(ev.value).map(requirementName));
    } else if (table === 'tool.uv' && ev.key.length === 1 && key === 'dev-dependencies') {
      names.push(...arrayItems(ev.value).map(requirementName));
    } else if (table !== null && poetryTable.test(table) && key !== 'python') {
      names.push(normalisePythonName(key));
    }
  }
  return names.filter((n) => n);
}

// Joins "\" continuations, drops comments and option lines.
function requirementsTxtNames(text) {
  const joined = stripBom(text).replace(/\\\r?\n/g, ' ');
  const names = [];
  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (line === '' || line.startsWith('-')) continue;
    names.push(requirementName(line));
  }
  return names.filter((n) => n);
}

function setupCfgNames(text) {
  const names = [];
  let inKey = false;
  for (const raw of stripBom(text).split(/\r?\n/)) {
    if (/^\s*[#;]/.test(raw) || raw.trim() === '') continue;
    if (/^\[/.test(raw)) {
      inKey = false;
      continue;
    }
    const m = /^([A-Za-z_][\w.-]*)\s*[=:]\s*(.*)$/.exec(raw);
    if (m) {
      inKey = m[1] === 'install_requires';
      if (inKey && m[2].trim() !== '') names.push(requirementName(m[2]));
    } else if (inKey && /^\s/.test(raw)) {
      names.push(requirementName(raw));
    } else {
      inKey = false;
    }
  }
  return names.filter((n) => n);
}

// ---------------------------------------------------------------------------------------------
// Rust

const CARGO_TABLES = '(?:dependencies|dev-dependencies|build-dependencies|workspace\\.dependencies)';
const CARGO_TARGET = '(?:target\\..+\\.(?:dev-|build-)?dependencies)';
const cargoTable = new RegExp('^(?:' + CARGO_TABLES + '|' + CARGO_TARGET + ')$');
const cargoNamed = new RegExp('^(?:' + CARGO_TABLES + '|target\\..+\\.(?:dev-|build-)?dependencies)\\.(.+)$');

function cargoNames(text, path, warnings) {
  const names = [];
  for (const ev of scanToml(text, path, warnings)) {
    if (ev.type === 'table') {
      const name = ev.name.trim();
      if (cargoTable.test(name)) continue;
      const m = cargoNamed.exec(name);
      if (m) names.push(m[1].replace(/^["']|["']$/g, ''));
    } else if (ev.table !== null && cargoTable.test(ev.table.trim()) && ev.key[0] !== '') {
      names.push(ev.key[0]);
    }
  }
  return names;
}

// ---------------------------------------------------------------------------------------------

function jsNames(text, path, warnings) {
  let data;
  try {
    data = JSON.parse(stripBom(text));
  } catch {
    warnings.push(path + ': not valid JSON');
    return [];
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    warnings.push(path + ': the top level is not an object');
    return [];
  }
  const names = [];
  for (const field of JS_FIELDS) {
    const section = data[field];
    if (section !== null && typeof section === 'object' && !Array.isArray(section)) names.push(...Object.keys(section));
  }
  return names;
}

function kindOf(path) {
  const name = baseName(path);
  if (name === 'package.json') return ['js', jsNames];
  if (name === 'pyproject.toml') return ['python', pyprojectNames];
  if (/^requirements[^/]*\.txt$/.test(name)) return ['python', requirementsTxtNames];
  if (name === 'setup.cfg') return ['python', setupCfgNames];
  if (name === 'Cargo.toml') return ['rust', cargoNames];
  return null;
}

export function collectDeps(root, files) {
  const out = { js: new Map(), python: new Map(), rust: new Map(), warnings: [], unread: [] };
  for (const path of files) {
    const kind = isIgnoredPath(path) ? null : kindOf(path);
    if (!kind) continue;
    const [ecosystem, reader] = kind;
    const { text, skipped } = readCapped(root, path);
    if (text === null) {
      out.warnings.push(path + ': not read (' + skipped + ')');
      out.unread.push(path);
      continue;
    }
    for (const name of reader(text, path, out.warnings)) {
      if (!out[ecosystem].has(name)) out[ecosystem].set(name, path);
    }
  }
  return out;
}
