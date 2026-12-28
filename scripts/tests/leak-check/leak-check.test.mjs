// Tests for scripts/leak-check.sh and scripts/leak-check/scan.mjs. The
// in-repository digest file holds no digests. The private-name rule is tested
// with a synthetic fixture token and a digest set or temporary digest file
// built at run time, so this file holds no private name and no real digest.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDigests, scanText } from '../../leak-check/scan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', '..', 'leak-check.sh');
const SCAN = join(HERE, '..', '..', 'leak-check', 'scan.mjs');
const DIGEST_FILE = join(HERE, '..', '..', 'leak-check', 'private-digests.txt');
const FAKE = 'zzfixturezz';
const FAKE_DIGEST = createHash('sha256').update(FAKE).digest('hex');
const FAKE_DIGESTS = new Set([FAKE_DIGEST]);

const rules = (text) => scanText(text, FAKE_DIGESTS).map((f) => f.rule);

function repo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'leak-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  return dir;
}

const run = (dir, env = {}) => {
  const base = { ...process.env };
  delete base.LEAK_CHECK_DIGESTS;
  return spawnSync('bash', [SCRIPT, dir], { encoding: 'utf8', env: { ...base, ...env } });
};

test('the in-repository digest file holds no digests', () => {
  const lines = readFileSync(DIGEST_FILE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
  assert.deepEqual(lines, []);
  assert.equal(loadDigests(readFileSync(DIGEST_FILE, 'utf8')).size, 0);
});

test('a token whose digest is listed is a private name', () => {
  assert.deepEqual(rules('see ' + FAKE + ' here'), ['private-name']);
  assert.deepEqual(scanText('see ' + FAKE + ' here', new Set()), []);
});

test('a private name matches in any case and inside punctuation, but not inside a longer token', () => {
  const name = FAKE;
  assert.deepEqual(rules(name.toUpperCase() + '#12'), ['private-name']);
  assert.deepEqual(rules('~/' + name + '-reports/x'), ['private-name']);
  assert.deepEqual(rules(name + 'x'), []);
});

test('home paths fail unless the name is a placeholder', () => {
  assert.deepEqual(rules('/Users/' + 'realname' + '/code'), ['home-path']);
  assert.deepEqual(rules('/home/' + 'realname' + '/x'), ['home-path']);
  for (const p of ['/Users/someone/code', '/home/jane/x', '/Users/x/y', '/Users/<name>/y', '/Users/Shared/z']) {
    assert.deepEqual(rules(p), [], p);
  }
});

test('each generic shape fails', () => {
  assert.deepEqual(rules('op:' + '//Vault/item/field'), ['op-reference']);
  assert.deepEqual(rules('channel C0' + 'ABCDEFGH1'), ['slack-id']);
  assert.deepEqual(rules('https://host.' + 'abc123.ts' + '.net:443/'), ['tailnet-host']);
  assert.deepEqual(rules('https://claude.ai/code/' + 'session_01abc'), ['session-link']);
  assert.deepEqual(rules('mail ' + 'jo' + '@' + 'corp.io'), ['email']);
});

test('placeholder e-mail domains, listed addresses and file names pass', () => {
  for (const s of ['t@example.invalid', 'a@x.example.com', 'git@github.com:o/r', 'api@arkm.com', 'n@AGENTS.md', 'x@y.test']) {
    assert.deepEqual(rules(s), [], s);
  }
});

test('the script passes a clean repository and reports path, line and rule', (t) => {
  assert.equal(run(repo(t, { 'a.md': 'clean\n' })).status, 0);
  const r = run(repo(t, { 'a.md': 'ok\n' + 'op:' + '//Vault/item\n' }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^a\.md:2: op-reference$/m);
  assert.ok(!r.stdout.includes('Vault'), 'the matched text is never printed');
});

test('the scanner reports a private name without printing the token', (t) => {
  const dir = repo(t, { 'a.md': 'ok\n' + FAKE + '\n' });
  const digestFile = join(dir, 'digests.txt');
  writeFileSync(digestFile, FAKE_DIGEST + '\n');
  const r = spawnSync('node', [SCAN, dir, digestFile], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^a\.md:2: private-name$/m);
  assert.ok(!r.stdout.toLowerCase().includes(FAKE), 'the token is never printed');
});

test('the script reads the digest file that LEAK_CHECK_DIGESTS names', (t) => {
  const dir = repo(t, { 'a.md': 'ok\n' + FAKE + '\n' });
  assert.equal(run(dir).status, 0, 'without the variable the empty in-repository list finds nothing');
  const out = mkdtempSync(join(tmpdir(), 'leak-check-digests-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const digestFile = join(out, 'digests.txt');
  writeFileSync(digestFile, '# test\n' + FAKE_DIGEST + '\n');
  const r = run(dir, { LEAK_CHECK_DIGESTS: digestFile });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^a\.md:2: private-name$/m);
  assert.ok(!r.stdout.toLowerCase().includes(FAKE), 'the token is never printed');
  const missing = run(dir, { LEAK_CHECK_DIGESTS: join(out, 'missing.txt') });
  assert.equal(missing.status, 2, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /LEAK_CHECK_DIGESTS names no readable file/);
  assert.equal(missing.stdout, '', 'an unreadable list never falls back to a scan');
  const notAFile = run(dir, { LEAK_CHECK_DIGESTS: out });
  assert.equal(notAFile.status, 2, 'a directory is not a digest file');
  assert.match(notAFile.stderr, /LEAK_CHECK_DIGESTS names no readable file/);
});

test('the script skips binary files and refuses a directory outside git', (t) => {
  assert.equal(run(repo(t, { 'b.bin': Buffer.concat([Buffer.from([0]), Buffer.from('op:' + '//Vault/item')]) })).status, 0);
  const dir = mkdtempSync(join(tmpdir(), 'leak-check-nogit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The ceiling hides a repository around the temporary folder (a TMPDIR inside a checkout).
  assert.equal(run(dir, { GIT_CEILING_DIRECTORIES: realpathSync(dirname(dir)) }).status, 2);
});

test('the scanner runs when started through a symlink or from a path with "#"', (t) => {
  const dir = repo(t, { 'a.md': 'ok\n' + 'op:' + '//Vault/item\n' });
  const out = mkdtempSync(join(tmpdir(), 'leak-check-paths-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const link = join(out, 'link');
  symlinkSync(join(HERE, '..', '..', '..'), link);
  const hashDir = join(out, 'a#b');
  mkdirSync(hashDir);
  copyFileSync(SCAN, join(hashDir, 'scan.mjs'));
  for (const scan of [join(link, 'scripts', 'leak-check', 'scan.mjs'), join(hashDir, 'scan.mjs')]) {
    const r = spawnSync('node', [scan, dir, DIGEST_FILE], { encoding: 'utf8' });
    assert.equal(r.status, 1, scan + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, /^a\.md:2: op-reference$/m, scan);
    assert.match(r.stdout, /^leak-check: 1 finding\(s\) in 1 text file\(s\)$/m, scan);
  }
});

test('the scanner refuses to run without its arguments', () => {
  const r = spawnSync('node', [SCAN], { encoding: 'utf8' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /usage:/);
  assert.equal(r.stdout, '');
});

test('this repository passes', () => {
  // Inherits LEAK_CHECK_DIGESTS, so the owner's local run also checks private names.
  const r = spawnSync('bash', [SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
