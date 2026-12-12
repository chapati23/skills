// Tests for the static DOM snapshot receiver (local addition, see
// docs/third-party-skills.md). Most need only Node; the test of the in-page
// function in scripts/critique-snapshot.js runs it in headless Chrome and skips
// where no Chrome or Chromium is found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// The in-page function itself, in a real browser. Skips where no Chrome or Chromium
// is found; set CHROME_PATH to point at one.
const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((p) => p && existsSync(p));

test('the snapshot drops hidden input values and empties frames', { skip: !CHROME && 'no Chrome or Chromium found' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-snapshot-'));
  const { child, ready, exit } = start(join(dir, 'page.snapshot.html'));
  try {
    const info = await ready;
    const fn = readFileSync(info.evaluate, 'utf8');
    writeFileSync(join(dir, 'page.html'), `<!doctype html><html><head><title>t</title></head><body>
<form><input type="hidden" name="csrf" value="MARKUP-TOKEN"><input type="hidden" id="dyn"><input name="q" value="visible"></form>
<iframe id="f1" src="https://example.invalid/remote.html" width="300" height="100"></iframe>
<iframe id="f2" srcdoc="<p>FRAME-DOC</p>"></iframe>
<script>document.getElementById('dyn').value = 'DYNAMIC-TOKEN';
addEventListener('load', () => (${fn})());</script></body></html>`);
    const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`,
      '--virtual-time-budget=8000', '--dump-dom', `file://${join(dir, 'page.html')}`], { stdio: 'ignore' });
    await new Promise((ok) => chrome.on('exit', ok));
    assert.equal(await exit, 0);
    const html = readFileSync(info.out, 'utf8');
    assert.doesNotMatch(html, /MARKUP-TOKEN|DYNAMIC-TOKEN|example\.invalid|FRAME-DOC|srcdoc/);
    assert.match(html, /<input name="q" value="visible">/);
    assert.match(html, /<iframe id="f1" width="300" height="100"><\/iframe>/);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
