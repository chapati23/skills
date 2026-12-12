// yaml-lite: a reader for the YAML that the ci-setup templates generate. It is not a
// general YAML parser.
//
// Supported:
// - Block mappings and block sequences with space indentation (no tabs).
// - A sequence item that starts a mapping (`- uses: x` followed by keys at item + 2).
// - Plain, single-quoted and double-quoted scalars. `true`, `false`, `null`, `~` and
//   integers become JS values; every other plain scalar stays a string. `on` stays the
//   string key "on" (YAML 1.1 would read it as a boolean).
// - Literal block scalars `|`, `|-` and `|+`.
// - Flow sequences of scalars (`[a, b]`) and flat flow mappings of scalars (`{}`, `{a: 1}`).
// - Full-line comments and trailing ` #` comments.
//
// Not supported, and the reader throws on each: anchors (`&`), aliases (`*`), merge keys
// (`<<`), tags (`!`), directives (`%`), document markers (`---`, `...`), folded scalars
// (`>`), nested flow collections, multi-line flow collections, multi-line plain or quoted
// scalars, complex keys (`?`), tabs in indentation, duplicate keys, and a block sequence
// at the same indentation as its parent key.
// Limit: in a plain scalar, ` #` always starts a comment, even inside parentheses.

const KEY_RE = /^((?:[A-Za-z0-9_$][A-Za-z0-9_.\/$-]*)|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(?:\s+(.*))?$/;

function indentOf(line) {
  return line.match(/^ */)[0].length;
}

function isBlankOrComment(line) {
  const t = line.trim();
  return t === '' || t.startsWith('#');
}

export class YamlLiteError extends Error {}

export function parseYaml(text, { file = '<yaml>' } = {}) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const fail = (msg, at = i) => {
    throw new YamlLiteError(`${file}:${at + 1}: yaml-lite: ${msg}`);
  };

  for (let n = 0; n < lines.length; n++) {
    if (/^ *\t/.test(lines[n])) fail('tab in indentation is not supported', n);
    const t = lines[n].trim();
    if (indentOf(lines[n]) === 0 && (t === '---' || t === '...' || t.startsWith('%'))) {
      fail(`document markers and directives are not supported: "${t}"`, n);
    }
  }

  function skip() {
    while (i < lines.length && isBlankOrComment(lines[i])) i++;
  }

  function stripComment(v, at) {
    if (v.startsWith('"') || v.startsWith("'")) {
      const q = v[0];
      let j = 1;
      for (; j < v.length; j++) {
        if (q === '"' && v[j] === '\\') { j++; continue; }
        if (v[j] === q) {
          if (q === "'" && v[j + 1] === "'") { j++; continue; }
          break;
        }
      }
      if (j >= v.length) fail('unterminated or multi-line quoted scalar is not supported', at);
      const rest = v.slice(j + 1);
      if (rest.trim() !== '' && !/^\s+#/.test(rest)) fail(`text after a quoted scalar: "${rest.trim()}"`, at);
      return v.slice(0, j + 1);
    }
    const m = v.search(/(^|\s)#/);
    return (m === -1 ? v : v.slice(0, m)).trim();
  }

  function parseScalar(raw, at) {
    const v = raw.trim();
    if (v === '') return null;
    if (v.startsWith('"')) {
      if (!v.endsWith('"') || v.length < 2) fail('bad double-quoted scalar', at);
      return v.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', '"': '"', '\\': '\\' }[c] ?? fail(`unsupported escape \\${c}`, at)));
    }
    if (v.startsWith("'")) {
      if (!v.endsWith("'") || v.length < 2) fail('bad single-quoted scalar', at);
      return v.slice(1, -1).replace(/''/g, "'");
    }
    if (/^[&*!%@`>|?]/.test(v)) fail(`unsupported YAML syntax at the start of "${v}"`, at);
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (v === 'null' || v === '~') return null;
    if (/^-?\d+$/.test(v)) return Number(v);
    return v;
  }

  function parseFlow(v, at) {
    const open = v[0];
    const close = open === '[' ? ']' : '}';
    if (!v.endsWith(close)) fail(`multi-line or unterminated flow collection: "${v}"`, at);
    const inner = v.slice(1, -1).trim();
    if (/[[\]{}]/.test(inner)) fail(`nested flow collections are not supported: "${v}"`, at);
    const parts = inner === '' ? [] : inner.split(',').map((s) => s.trim());
    if (open === '[') return parts.map((p) => parseScalar(p, at));
    const obj = {};
    for (const p of parts) {
      const m = p.match(KEY_RE);
      if (!m) fail(`bad flow mapping entry "${p}"`, at);
      const key = parseScalar(m[1], at);
      if (Object.hasOwn(obj, key)) fail(`duplicate key "${key}"`, at);
      obj[key] = parseScalar(m[2] ?? '', at);
    }
    return obj;
  }

  function parseInline(raw, at) {
    const v = stripComment(raw.trim(), at);
    if (v === '') return null;
    if (v[0] === '[' || v[0] === '{') return parseFlow(v, at);
    return parseScalar(v, at);
  }

  function readBlockScalar(parentIndent, indicator) {
    const start = i - 1;
    if (!/^\|[-+]?$/.test(indicator)) fail(`unsupported block scalar indicator "${indicator}"`, start);
    const body = [];
    let contentIndent = null;
    while (i < lines.length) {
      const l = lines[i];
      if (l.trim() === '') { body.push(''); i++; continue; }
      const ind = indentOf(l);
      if (ind <= parentIndent) break;
      if (contentIndent === null) contentIndent = ind;
      if (ind < contentIndent) fail('block scalar line is less indented than its first line');
      body.push(l.slice(contentIndent));
      i++;
    }
    if (indicator === '|+') return body.join('\n') + '\n';
    while (body.length && body[body.length - 1] === '') body.pop();
    // Leave trailing blank lines to the structure that follows.
    if (indicator === '|-') return body.join('\n');
    return body.length ? body.join('\n') + '\n' : '';
  }

  function parseValue(rest, indent, at) {
    const v = stripComment((rest ?? '').trim(), at);
    if (v.startsWith('|') || v.startsWith('>')) {
      if (v.startsWith('>')) fail('folded block scalars (>) are not supported', at);
      return readBlockScalar(indent, v);
    }
    if (v !== '') return parseInline(v, at);
    skip();
    if (i >= lines.length) return null;
    const ind = indentOf(lines[i]);
    if (ind > indent) return parseNode(ind);
    const t = lines[i].trim();
    if (ind === indent && (t === '-' || t.startsWith('- '))) {
      fail('a block sequence at the same indentation as its key is not supported');
    }
    return null;
  }

  function parseMapping(indent) {
    const obj = {};
    for (;;) {
      skip();
      if (i >= lines.length) break;
      const l = lines[i];
      const ind = indentOf(l);
      if (ind < indent) break;
      if (ind > indent) fail(`unexpected indentation (expected ${indent} spaces, got ${ind})`);
      const content = l.slice(ind);
      if (content === '-' || content.startsWith('- ')) break;
      if (content.startsWith('? ')) fail('complex keys (?) are not supported');
      const m = content.match(KEY_RE);
      if (!m) fail(`expected "key: value", got "${content}"`);
      const key = String(parseScalar(m[1], i));
      if (key === '<<') fail('merge keys (<<) are not supported');
      if (Object.hasOwn(obj, key)) fail(`duplicate key "${key}"`);
      const at = i;
      i++;
      obj[key] = parseValue(m[2], indent, at);
    }
    return obj;
  }

  function parseSequence(indent) {
    const arr = [];
    for (;;) {
      skip();
      if (i >= lines.length) break;
      const l = lines[i];
      const ind = indentOf(l);
      if (ind < indent) break;
      if (ind > indent) fail(`unexpected indentation in a sequence (expected ${indent} spaces, got ${ind})`);
      const content = l.slice(ind);
      if (!(content === '-' || content.startsWith('- '))) {
        fail(`expected a sequence item at indentation ${indent}, got "${content}"`);
      }
      const rest = content === '-' ? '' : content.slice(2);
      if (rest.trim() === '' || rest.trim().startsWith('#')) {
        const at = i;
        i++;
        arr.push(parseValue('', indent, at));
        continue;
      }
      if (KEY_RE.test(rest.trimStart())) {
        const lead = rest.length - rest.trimStart().length;
        lines[i] = ' '.repeat(indent + 2 + lead) + rest.trimStart();
        arr.push(parseMapping(indent + 2 + lead));
        continue;
      }
      const at = i;
      i++;
      const t = stripComment(rest.trim(), at);
      if (t.startsWith('|') || t.startsWith('>')) fail('block scalars as sequence items are not supported', at);
      arr.push(parseInline(rest, at));
    }
    return arr;
  }

  function parseNode(indent) {
    skip();
    if (i >= lines.length) return null;
    const content = lines[i].slice(indentOf(lines[i]));
    if (content === '-' || content.startsWith('- ')) return parseSequence(indent);
    return parseMapping(indent);
  }

  skip();
  if (i >= lines.length) return {};
  if (indentOf(lines[i]) !== 0) fail('the document must start at column 0');
  const doc = parseNode(0);
  skip();
  if (i < lines.length) fail(`unexpected content "${lines[i].trim()}"`);
  if (doc === null || Array.isArray(doc) || typeof doc !== 'object') fail('the document root must be a mapping', 0);
  return doc;
}

// Parse a generated workflow and check the top-level shape the invariants rely on.
export function readWorkflow(text, { file = '<workflow>' } = {}) {
  const doc = parseYaml(text, { file });
  if (!doc.jobs || typeof doc.jobs !== 'object' || Array.isArray(doc.jobs)) {
    throw new YamlLiteError(`${file}: yaml-lite: a workflow needs a "jobs" mapping`);
  }
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (!job || typeof job !== 'object' || Array.isArray(job)) {
      throw new YamlLiteError(`${file}: yaml-lite: job "${id}" must be a mapping`);
    }
    if (job.steps !== undefined && !Array.isArray(job.steps)) {
      throw new YamlLiteError(`${file}: yaml-lite: steps of job "${id}" must be a sequence`);
    }
  }
  return doc;
}
