// Tests for the static DOM snapshot receiver (local addition, see
// docs/third-party-skills.md). They need only Node: the in-page function in
// scripts/critique-snapshot.js was checked in Chrome, as reference/critique.md says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { evalSource } from '../scripts/critique-snapshot-receive.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECEIVER = join(HERE, '..', 'scripts', 'critique-snapshot-receive.mjs');

test('the evaluate file is one function expression that takes no arguments', () => {
  const src = evalSource('http://127.0.0.1:1/snapshot/x');
  const fn = vm.runInNewContext(`(${src})`);
  assert.equal(typeof fn, 'function');
  assert.equal(fn.length, 0);
  assert.match(src, /\("http:\/\/127\.0\.0\.1:1\/snapshot\/x"\)\s*$/);
});

// Starts the receiver, waits for its JSON line, and returns it with the child.
function start(out, timeout = '30') {
  const child = spawn(process.execPath, [RECEIVER, '--out', out, '--timeout', timeout], { stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  const ready = new Promise((ok, no) => {
    child.stdout.on('data', (d) => { buf += d; const nl = buf.indexOf('\n'); if (nl >= 0) ok(JSON.parse(buf.slice(0, nl))); });
    child.on('exit', (code) => no(new Error(`receiver exited ${code} before it was ready`)));
  });
  const exit = new Promise((ok) => child.on('exit', (code) => ok(code)));
  return { child, ready, exit };
}

test('the receiver writes one POSTed snapshot and exits 0; other paths get 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-snapshot-'));
  const { child, ready, exit } = start(join(dir, 'sub', 'page.snapshot.html'));
  try {
    const info = await ready;
    assert.match(info.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/snapshot\/[0-9a-f]{32}$/);
    assert.match(readFileSync(info.evaluate, 'utf8'), /^async \(\) => \(/);
    const wrong = await fetch(info.endpoint.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), { method: 'POST', body: 'x' });
    assert.equal(wrong.status, 404);
    const pre = await fetch(info.endpoint, { method: 'OPTIONS' });
    assert.equal(pre.headers.get('access-control-allow-private-network'), 'true');
    const html = '<!doctype html>\n<p>snapshot</p>';
    const ok = await fetch(info.endpoint, { method: 'POST', body: html, headers: { 'content-type': 'text/plain' } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).wrote, info.out);
    assert.equal(await exit, 0);
    assert.equal(readFileSync(info.out, 'utf8'), html);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the receiver exits 1 and writes nothing when no snapshot arrives in time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-snapshot-'));
  const { child, ready, exit } = start(join(dir, 'page.snapshot.html'), '1');
  try {
    const info = await ready;
    assert.equal(await exit, 1);
    assert.equal(existsSync(info.out), false);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the receiver refuses a call without --out', async () => {
  const child = spawn(process.execPath, [RECEIVER], { stdio: 'ignore' });
  assert.equal(await new Promise((ok) => child.on('exit', ok)), 2);
});
