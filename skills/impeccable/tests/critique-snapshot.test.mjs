// Tests for the static DOM snapshot receiver (local addition, see
// docs/third-party-skills.md). Most need only Node; the test of the in-page
// function in scripts/critique-snapshot.js runs it in headless Chrome and skips
// where no Chrome or Chromium is found or the found one cannot start headless.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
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

// One request to the receiver. Its own agent keeps it off a proxy that the environment names
// (NODE_USE_ENV_PROXY), which fetch would ask for the loopback address.
function send(url, { method, body, headers }) {
  return new Promise((ok, no) => {
    const agent = new http.Agent();
    const req = http.request(url, { method, headers, agent }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text }));
      res.on('error', no);
    });
    req.on('error', no);
    req.end(body);
  });
}

test('the receiver writes one POSTed snapshot and exits 0; other paths get 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-snapshot-'));
  const { child, ready, exit } = start(join(dir, 'sub', 'page.snapshot.html'));
  try {
    const info = await ready;
    assert.match(info.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/snapshot\/[0-9a-f]{32}$/);
    assert.match(readFileSync(info.evaluate, 'utf8'), /^async \(\) => \(/);
    const wrong = await send(info.endpoint.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), { method: 'POST', body: 'x' });
    assert.equal(wrong.status, 404);
    const pre = await send(info.endpoint, { method: 'OPTIONS' });
    assert.equal(pre.headers['access-control-allow-private-network'], 'true');
    const html = '<!doctype html>\n<p>snapshot</p>';
    const ok = await send(info.endpoint, { method: 'POST', body: html, headers: { 'content-type': 'text/plain' } });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).wrote, info.out);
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
// is found, or where the found one cannot start headless (a sandboxed session, a
// runner that forbids the Chrome sandbox); set CHROME_PATH to point at one.
const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((p) => p && existsSync(p));

// Returns null when Chrome renders about:blank headless, else the reason it did not.
function chromeStartFailure(bin) {
  const dir = mkdtempSync(join(tmpdir(), 'cq-chrome-probe-'));
  try {
    const r = spawnSync(bin, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`,
      '--dump-dom', 'about:blank'], { encoding: 'utf8', timeout: 20000 });
    if (r.status === 0 && /<html/i.test(r.stdout)) return null;
    return r.error ? r.error.message : `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ''}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const CHROME_SKIP = !CHROME ? 'no Chrome or Chromium found'
  : (() => { const why = chromeStartFailure(CHROME); return why && `Chrome could not start headless: ${why}`; })();

test('the snapshot drops hidden input values, token and refresh metas, and empties frames', { skip: CHROME_SKIP || false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-snapshot-'));
  const { child, ready, exit } = start(join(dir, 'page.snapshot.html'));
  try {
    const info = await ready;
    const fn = readFileSync(info.evaluate, 'utf8');
    writeFileSync(join(dir, 'page.html'), `<!doctype html><html><head><title>t</title>
<meta name="csrf-token" content="META-TOKEN"><meta name="csrf-param" content="authenticity_token">
<meta name="X-XSRF-Token" content="XSRF-META"><meta http-equiv="refresh" content="3600; url=https://example.invalid/away">
<meta name="description" content="kept"></head><body>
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
    assert.doesNotMatch(html, /MARKUP-TOKEN|DYNAMIC-TOKEN|example\.invalid|FRAME-DOC|srcdoc|META-TOKEN|authenticity_token|XSRF-META|refresh/i);
    assert.equal((html.match(/http-equiv=/gi) || []).length, 1);
    assert.match(html, /<meta http-equiv="Content-Type" content="text\/html; charset=utf-8">/);
    assert.match(html, /<meta name="description" content="kept">/);
    assert.match(html, /<input name="q" value="visible">/);
    assert.match(html, /<iframe id="f1" width="300" height="100"><\/iframe>/);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
