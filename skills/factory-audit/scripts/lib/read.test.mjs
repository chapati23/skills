import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_READ_BYTES, readCapped } from './read.mjs';

const root = mkdtempSync(join(tmpdir(), 'factory-audit-read-'));
const outside = mkdtempSync(join(tmpdir(), 'factory-audit-read-outside-'));
after(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
writeFileSync(join(outside, 'package.json'), '{"scripts":{"lint":"eslint OUTSIDE"}}\n');
symlinkSync(outside, join(root, 'linked-dir'));
mkdirSync(join(root, 'sub'));
writeFileSync(join(root, 'sub', 'a.txt'), 'hello\n');
writeFileSync(join(root, 'big.txt'), 'x'.repeat(MAX_READ_BYTES + 1));
writeFileSync(join(root, 'edge.txt'), 'x'.repeat(MAX_READ_BYTES));
writeFileSync(join(root, 'bin.dat'), Buffer.from([65, 0, 66]));
symlinkSync(join(root, 'sub', 'a.txt'), join(root, 'link.txt'));

test('reads a normal file', () => {
  assert.deepEqual(readCapped(root, 'sub/a.txt'), { text: 'hello\n', skipped: null });
});

test('reads a file of exactly maxBytes and skips one byte more', () => {
  assert.equal(readCapped(root, 'edge.txt').skipped, null);
  const big = readCapped(root, 'big.txt');
  assert.equal(big.text, null);
  assert.match(big.skipped, /^larger than 262144 bytes/);
});

test('compares raw bytes with the cap: a small file with invalid UTF-8 is read', () => {
  // 100,000 bytes of 0xFF decode to 300,000 bytes of U+FFFD, which is above the cap.
  writeFileSync(join(root, 'invalid-utf8.txt'), Buffer.alloc(100000, 0xff));
  const result = readCapped(root, 'invalid-utf8.txt');
  assert.equal(result.skipped, null);
  assert.equal(result.text.length, 100000);
  assert.equal(readCapped(root, 'invalid-utf8.txt', 99999).text, null);
});

test('honours a custom cap', () => {
  assert.equal(readCapped(root, 'sub/a.txt', 3).text, null);
});

test('skips a symlink, a directory, a missing file and a binary file', () => {
  assert.equal(readCapped(root, 'link.txt').text, null);
  assert.match(readCapped(root, 'link.txt').skipped, /symlink/);
  assert.equal(readCapped(root, 'sub').text, null);
  assert.equal(readCapped(root, 'nope.txt').skipped, 'cannot be read');
  assert.equal(readCapped(root, 'bin.dat').skipped, 'binary file');
});

test('refuses a path outside the repository', () => {
  assert.equal(readCapped(root, '../x').text, null);
  assert.equal(readCapped(root, '/etc/hosts').text, null);
  assert.equal(readCapped(root, 'sub/../big.txt').skipped, 'path is outside the repository');
});

test('refuses a regular file below a directory that is a symlink', () => {
  const result = readCapped(root, 'linked-dir/package.json');
  assert.equal(result.text, null);
  assert.match(result.skipped, /through a symlink/);
});
