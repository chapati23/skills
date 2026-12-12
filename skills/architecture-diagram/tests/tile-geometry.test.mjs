// Unit test for the template's tile-geometry lint (local edit, see
// docs/third-party-skills.md). Runs the function from the shipped template
// in a VM, so it needs neither a browser nor puppeteer.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readTemplate } from './fill-template.mjs';

function loadGeometry() {
  const html = readTemplate();
  const m = /\/\* tile-geometry:start[\s\S]*?\*\/([\s\S]*?)\/\* tile-geometry:end \*\//.exec(html);
  assert.ok(m, 'template has the tile-geometry block');
  const ctx = {};
  vm.runInNewContext(`${m[1]}\nthis.fn = tileGeometryWarnings;`, ctx);
  // Copy the VM's result into this realm, so deepEqual compares plain arrays.
  return (...args) => [...ctx.fn(...args)];
}

const tile = (id, x, y, modes = null) => ({ id, x, y, w: 150, h: 122, modes });

test('a clean grid layout has no warnings', () => {
  const fn = loadGeometry();
  const tiles = [tile('a', 10, 10), tile('b', 200, 10), tile('c', 10, 170), tile('d', 200, 170)];
  assert.deepEqual(fn(tiles, 800, 460, []), []);
});

test('overlapping tiles are reported', () => {
  const fn = loadGeometry();
  const out = fn([tile('a', 10, 10), tile('b', 100, 60)], 800, 460, []);
  assert.equal(out.length, 1);
  assert.match(out[0], /"a" and "b" overlap by 60×72px/);
});

test('tiles that only touch are not an overlap', () => {
  const fn = loadGeometry();
  assert.deepEqual(fn([tile('a', 0, 0), tile('b', 151, 0)], 800, 460, []), []);
});

test('tiles never visible in the same mode may share a spot', () => {
  const fn = loadGeometry();
  const tiles = [tile('a', 10, 10, ['offline']), tile('b', 20, 20, ['online'])];
  assert.deepEqual(fn(tiles, 800, 460, ['offline', 'online']), []);
  const both = [tile('a', 10, 10, ['offline']), tile('b', 20, 20, null)];
  assert.equal(fn(both, 800, 460, ['offline', 'online']).length, 1);
});

test('a tile past the stage edge is reported as cut off', () => {
  const fn = loadGeometry();
  const out = fn([tile('low', 10, 400)], 800, 460, []);
  assert.equal(out.length, 1);
  assert.match(out[0], /"low" is cut off .*--stage-h/);
});
