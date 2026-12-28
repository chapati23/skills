import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { plainTmpRoot } from './plain-tmp.mjs';

test('plainTmpRoot passes over a folder below a repository and throws when nothing is left', (t) => {
  const base = mkdtempSync(join(plainTmpRoot(), 'plain-tmp-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const nested = join(base, 'repo', 'a', 'tmp');
  const plain = join(base, 'plain');
  mkdirSync(join(base, 'repo', '.git'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  mkdirSync(plain);
  assert.equal(plainTmpRoot([nested, plain]), plain);
  assert.equal(plainTmpRoot([join(base, 'missing'), plain]), plain);
  assert.throws(() => plainTmpRoot([nested]), /outside a git repository/);
});
