// Tests for the annotated critique page builder (local addition, see
// docs/third-party-skills.md). They need only Node: the engine's browser
// behaviour is checked in a real browser, as reference/critique.md says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { loadData, validateData, buildAnnotated, relativeAssets, ENGINE_PATH } from '../scripts/critique-annotate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures', 'annotate');
const BUILDER = join(HERE, '..', 'scripts', 'critique-annotate.mjs');
const PAGE = join(FIX, 'page.html');
const DATA = join(FIX, 'page.annotate.js');

const fixtureData = () => loadData(readFileSync(DATA, 'utf8'));
const minimal = (over = {}) => ({
  issues: [{ id: '1', severity: 'P1', title: 'A title' }],
  pins: [{ issue: '1', label: '1a', find: () => null, text: 'Why this element.' }],
  ...over,
});

test('the fixture data loads and passes validation without warnings', () => {
  const d = fixtureData();
  assert.equal(d.pins.length, 8);
  assert.deepEqual(validateData(d), { errors: [], warnings: [] });
  // the finders are callable stand-ins in Node; the page resolves them
  assert.equal(typeof d.pins[0].find, 'function');
  assert.equal(d.pins[0].find.helper, 'aria');
});

test('the build puts the engine, then the data, before the last </body>', () => {
  const html = buildAnnotated({ pageHtml: readFileSync(PAGE, 'utf8'), dataSource: readFileSync(DATA, 'utf8') });
  const engine = html.indexOf('id="impeccable-annotate-engine"');
  const data = html.indexOf('id="impeccable-annotate-data"');
  assert.ok(engine > 0 && data > engine, 'engine precedes data');
  assert.ok(data < html.toLowerCase().lastIndexOf('</body>'));
  assert.ok(html.startsWith('<!doctype html>'), 'the page is otherwise unchanged');
});

test('a script body cannot close its own element early', () => {
  const html = buildAnnotated({ pageHtml: '<body></body>', dataSource: 'annotate({ note: "</script><b>" });', engineSource: '' });
  assert.equal(html.match(/<\/script>/gi).length, 2);
  assert.match(html, /<\\\/script><b>/);
});

test('"<!--" is escaped, and the escaped script still means the same text', () => {
  const data = 'annotate({ a: "<!-- <script>", b: /<!--x/u.source, c: `<!--` });';
  const html = buildAnnotated({ pageHtml: '<body></body>', dataSource: data, engineSource: '' });
  const body = /<script id="impeccable-annotate-data">\n([\s\S]*)\n<\/script>/.exec(html)[1];
  assert.ok(!body.includes('<!--'));
  const got = [];
  vm.runInNewContext(body, { window: { __impeccableAnnotate: (d) => got.push(d) } });
  assert.deepEqual({ ...got[0] }, { a: '<!-- <script>', b: '<\\x21--x', c: '<!--' });
  assert.ok(new RegExp(got[0].b, 'u').test('<!--x'), 'the regex still matches the same text');
});

test('--base-url adds a base element inside head', () => {
  const html = buildAnnotated({ pageHtml: '<html><head><title>x</title></head><body></body></html>', dataSource: '', engineSource: '', baseUrl: 'http://localhost:5173/' });
  assert.match(html, /<head><base href="http:\/\/localhost:5173\/"><title>/);
});

test('the engine parses and registers its entry point', () => {
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(ENGINE_PATH, 'utf8'), ctx);
  assert.equal(typeof ctx.window.__impeccableAnnotate, 'function');
  assert.deepEqual(Object.keys(ctx.window.__impeccableAnnotate.helpers).sort(), ['aria', 'overflowing', 'sel', 'text']);
});

test('validation reports each broken field', () => {
  const bad = minimal({
    issues: [{ id: '1', severity: 'P5', title: '' }, { id: '1', severity: 'P1', title: 'Dup' }],
    pins: [
      { issue: '9', label: 'long', find: 'x', text: '', at: 'below', views: ['nope'] },
      { issue: '1', label: '1a', find: () => null, text: 'ok' },
      { issue: '1', label: '1a', find: () => null, text: 'ok' },
    ],
    views: { list: [{ id: 'a', label: 'A' }] },
    score: { now: 50, max: 40 },
  });
  const { errors } = validateData(bad);
  for (const want of [/severity must be one of/, /title must be/, /duplicate id "1"/, /issue "9" is not an issue id/,
    /label is 4 characters/, /find must be/, /text must say/, /at must be one of/, /view "nope" is not a view id/,
    /duplicate label/, /give click .* or hash/, /score: now and max/]) {
    assert.ok(errors.some((e) => want.test(e)), `expected an error matching ${want}:\n${errors.join('\n')}`);
  }
});

test('an issue without a pin and a 3-character label are warnings, not errors', () => {
  const d = minimal({ issues: [{ id: '1', severity: 'P1', title: 'T' }, { id: '2', severity: 'P3', title: 'U' }] });
  d.pins[0].label = 'm10';
  const { errors, warnings } = validateData(d);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => /issue "2" has no pin/.test(w)));
  assert.ok(warnings.some((w) => /3-character label/.test(w)));
});

test('a null entry and a non-finite score are reported, not thrown', () => {
  const { errors } = validateData(minimal({ issues: [null, { id: '1', severity: 'P1', title: 'T' }], pins: [null, ...minimal().pins], views: { list: [null] }, score: { now: 12, max: Infinity } }));
  for (const want of [/issues\[0\]: must be an object/, /pins\[0\]: must be an object/, /views.list\[0\]: must be an object/, /now and max must be finite/]) {
    assert.ok(errors.some((e) => want.test(e)), `expected ${want}:\n${errors.join('\n')}`);
  }
});

test('the previous score is checked on its own', () => {
  const errs = (score) => validateData(minimal({ score })).errors;
  assert.deepEqual(errs({ now: 26, max: 40, was: 21 }), []);
  assert.deepEqual(errs({ now: 26, max: 40, was: 30, wasMax: 32 }), []);
  assert.match(errs({ now: 26, max: 40, was: NaN }).join('\n'), /was must be a finite number/);
  assert.match(errs({ now: 26, max: 40, was: 41 }).join('\n'), /was must be a finite number/);
  assert.match(errs({ now: 26, max: 40, was: 20, wasMax: Infinity }).join('\n'), /wasMax must be a positive finite number/);
});

test('relative asset URLs are found; absolute, data and fragment URLs are not', () => {
  const html = '<link rel="stylesheet" href="./a.css"><script src="/b.js"></script><img src="https://x.test/c.png"><img src="data:image/png;base64,AA"><a href="#top">t</a><link href=d.css>';
  assert.deepEqual(relativeAssets(html), ['./a.css', '/b.js', 'd.css']);
  assert.deepEqual(relativeAssets(readFileSync(PAGE, 'utf8')), []);
  // a responsive image whose only relative URL is in srcset
  assert.deepEqual(relativeAssets('<picture><source srcset="img/a.webp 1x, https://x.test/b.webp 2x"><img src="https://x.test/c.png"></picture>'), ['img/a.webp']);
});

test('the data script must call annotate exactly once', () => {
  assert.throws(() => loadData('// nothing'), /exactly once; it called it 0 times/);
  assert.throws(() => loadData('annotate({}); annotate({});'), /2 times/);
});

test('the CLI writes the page and exits 1 on invalid data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-annotate-'));
  try {
    const out = join(dir, 'sub', 'page.annotated.html');
    const ok = execFileSync(process.execPath, [BUILDER, '--page', PAGE, '--data', DATA, '--out', out], { encoding: 'utf8' });
    assert.match(ok, /3 issues, 8 pins, 2 views/);
    assert.match(readFileSync(out, 'utf8'), /__impeccableAnnotate/);
    const badData = join(dir, 'bad.js');
    execFileSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(badData)}, 'annotate({ issues: [], pins: [] });')`]);
    const bad = spawnSync(process.execPath, [BUILDER, '--page', PAGE, '--data', badData, '--out', join(dir, 'x.html')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /issues: give at least one issue/);
    const usage = spawnSync(process.execPath, [BUILDER, '--page', PAGE], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the builder runs when it is started through a symlinked skill directory', () => {
  // The skill is installed as ~/.claude/skills/impeccable -> the checkout. Node gives
  // import.meta.url as the real path and process.argv[1] as the link path; a
  // builder which compared the two exited 0 and wrote nothing.
  const dir = mkdtempSync(join(tmpdir(), 'cq-annotate-link-'));
  try {
    const link = join(dir, 'impeccable');
    symlinkSync(join(HERE, '..'), link, 'dir');
    const out = join(dir, 'page.annotated.html');
    const r = spawnSync(process.execPath, [join(link, 'scripts', 'critique-annotate.mjs'), '--page', PAGE, '--data', DATA, '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /3 issues, 8 pins, 2 views/);
    assert.ok(existsSync(out), 'the page was written');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a header is a bar: a fixed or sticky box taller than 40% of the window is not one', () => {
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(ENGINE_PATH, 'utf8'), ctx);
  const isHeader = ctx.window.__impeccableAnnotate.isHeaderBox;
  const W = 1600, H = 900;
  assert.equal(isHeader('sticky', 0, { width: 1600, height: 56 }, W, H), true);
  assert.equal(isHeader('fixed', 0, { width: 1600, height: 360 }, W, H), true);
  // the app shell of a static snapshot: fixed, at the top, full width and full height
  assert.equal(isHeader('fixed', 0, { width: 1600, height: 900 }, W, H), false);
  assert.equal(isHeader('fixed', 0, { width: 1600, height: 361 }, W, H), false);
  assert.equal(isHeader('static', 0, { width: 1600, height: 56 }, W, H), false);
  assert.equal(isHeader('sticky', 40, { width: 1600, height: 56 }, W, H), false);
  assert.equal(isHeader('sticky', 0, { width: 700, height: 56 }, W, H), false);
});

test('critique.md makes the annotated page required for every web critique', () => {
  const md = readFileSync(join(HERE, '..', 'reference', 'critique.md'), 'utf8');
  const invariants = md.slice(md.indexOf('### Hard Invariants'), md.indexOf('### Setup'));
  assert.match(invariants, /A web critique run that ends without the absolute path of an annotated critique page in the report is an incomplete run\./);
  assert.match(invariants, /Never skip the page silently\./);
  const section = md.slice(md.indexOf('### Annotated Critique Page'), md.indexOf('### Deliver the Report'));
  for (const rung of ['**Self-contained HTML**', '**The page with `--base-url`**', '**A static DOM snapshot of the live tab**', '**A full-page screenshot with positioned spots**']) {
    assert.ok(section.includes(rung), `the fallback ladder names ${rung}`);
  }
  assert.doesNotMatch(section, /skip the annotated page/, 'no rule lets a web critique skip the page');
  assert.match(section, /skipped \(native target only\)/);
});
