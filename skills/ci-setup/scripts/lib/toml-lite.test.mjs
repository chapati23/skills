import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToml, TomlLiteError } from './toml-lite.mjs';

// A backslash. The TOML texts below build their escapes with it.
const BS = '\\';

test('a Cargo.toml: tables, dotted keys, inherited fields, arrays of tables and target tables', () => {
  const text = [
    '# A comment',
    '[package]',
    'name = "demo" # trailing comment',
    'edition.workspace = true',
    'rust-version = { workspace = true }',
    'autotests = false',
    '',
    '[[test]]',
    'name = "custom"',
    'harness = false',
    '',
    '[[test]]',
    "name = 'plain'",
    '',
    '[dependencies]',
    'local = { path = "../local", features = ["a",',
    '  # a comment inside an array',
    '  "b",] }',
    '"quoted.name" = "1.0"',
    '',
    "[target.'cfg(unix)'.dependencies]",
    'libc = "0.2"',
  ].join('\n');
  assert.deepEqual(parseToml(text), {
    package: { name: 'demo', edition: { workspace: true }, 'rust-version': { workspace: true }, autotests: false },
    test: [{ name: 'custom', harness: false }, { name: 'plain' }],
    dependencies: { local: { path: '../local', features: ['a', 'b'] }, 'quoted.name': '1.0' },
    target: { 'cfg(unix)': { dependencies: { libc: '0.2' } } },
  });
});

test('a table header after a blank line, with CRLF endings and spaces in the header', () => {
  const t = parseToml('a = 1\r\n\r\n\r\n[ workspace . package ]\r\nedition = "2024"\r\n');
  assert.deepEqual(t, { a: 1, workspace: { package: { edition: '2024' } } });
});

test('a header below an array of tables names a table of its last element', () => {
  const t = parseToml('[[package]]\nname = "a"\n[[package]]\nname = "b"\n[package.metadata]\nx = 1\n[[package.dep]]\nn = 1\n');
  assert.deepEqual(t, { package: [{ name: 'a' }, { name: 'b', metadata: { x: 1 }, dep: [{ n: 1 }] }] });
});

test('strings: escapes, literal strings and both multi-line forms', () => {
  const t = parseToml([
    `basic = "tab${BS}there ${BS}"q${BS}" ${BS}u00e9 ${BS}U0001F600 back${BS}${BS}slash"`,
    `literal = 'C:${BS}path${BS}no${BS}escape'`,
    'multi = """',
    `one ${BS}`,
    '    two"""',
    "raw = '''",
    `line${BS}n'''`,
    'quotes = """a ""quoted"" end"""""',
  ].join('\n'));
  assert.equal(t.basic, `tab\there "q" ${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f600)} back${BS}slash`);
  assert.equal(t.literal, `C:${BS}path${BS}no${BS}escape`);
  assert.equal(t.multi, 'one two');
  assert.equal(t.raw, `line${BS}n`);
  assert.equal(t.quotes, 'a ""quoted"" end""');
});

test('numbers, booleans and dates', () => {
  const t = parseToml('a = 1_000\nb = -0x1F\nc = 0o17\nd = 0b101\ne = 3.5e2\nf = +inf\ng = true\nh = 1979-05-27T07:32:00Z\ni = 1979-05-27 07:32:00\nj = 07:32:00\n');
  assert.deepEqual({ ...t, f: String(t.f) }, { a: 1000, b: -31, c: 15, d: 5, e: 350, f: 'Infinity', g: true, h: '1979-05-27T07:32:00Z', i: '1979-05-27 07:32:00', j: '07:32:00' });
  assert.ok(Number.isNaN(parseToml('n = nan\n').n));
});

test('a key such as __proto__ is an own property and changes no prototype', () => {
  const t = parseToml('__proto__ = { polluted = true }\n[constructor]\nx = 1\n');
  assert.equal(Object.getPrototypeOf(t), Object.prototype);
  assert.deepEqual(Object.keys(t), ['__proto__', 'constructor']);
  assert.equal({}.polluted, undefined);
});

test('syntax errors throw TomlLiteError with the file and line', () => {
  const cases = [
    ['a = "open\n', /newline in a string/],
    ['a = "open', /unterminated string/],
    ['a = 1\na = 2\n', /defined twice/],
    ['a = 1\n[a]\n', /already holds a value/],
    ['a = [1, 2\n', /expected , or \]/],
    ['a = 1 b = 2\n', /after a value/],
    ['= 1\n', /expected a key/],
    ['a = bogus\n', /unknown value/],
    ['[[a]\n', /expected \]\] after/],
    [`a = "${BS}q"\n`, /bad escape/],
  ];
  for (const [text, re] of cases) {
    assert.throws(() => parseToml(text, { file: 'Cargo.toml' }),
      (e) => e instanceof TomlLiteError && re.test(e.message) && /^Cargo\.toml:\d+: toml-lite: /.test(e.message), text);
  }
  assert.throws(() => parseToml('ok = 1\n\nbad = \n', { file: 'x.toml' }), (e) => /^x\.toml:3: /.test(e.message));
});
