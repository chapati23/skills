import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeGh, parseIncluded, GhError, DEFAULT_TIMEOUT_MS } from './gh.mjs';

const included = (status, body) => `HTTP/2.0 ${status} X\ncontent-type: application/json\n\n${body}`;

function fake(responses) {
  const calls = [];
  const run = (args, input) => {
    calls.push({ args, input });
    const next = responses.shift();
    if (!next) throw new Error('unexpected gh call: ' + args.join(' '));
    return next;
  };
  return { run, calls };
}

test('parseIncluded reads status and JSON body', () => {
  assert.deepEqual(parseIncluded(included(200, '{"a":1}')), { status: 200, data: { a: 1 } });
  assert.deepEqual(parseIncluded('HTTP/2.0 204 No Content\n\n'), { status: 204, data: null });
});

test('api sends method, version header and JSON body on stdin', () => {
  const { run, calls } = fake([{ status: 0, stdout: included(201, '{"id":7}'), stderr: '' }]);
  const gh = makeGh({ run });
  const out = gh.api('POST', '/repos/o/r/rulesets', { body: { name: 'x' } });
  assert.equal(out.status, 201);
  assert.deepEqual(out.data, { id: 7 });
  assert.deepEqual(calls[0].args.slice(0, 4), ['api', '-X', 'POST', '/repos/o/r/rulesets']);
  assert.ok(calls[0].args.includes('--input'));
  assert.equal(calls[0].input, '{"name":"x"}');
  assert.ok(calls[0].args.some((a) => a.startsWith('X-GitHub-Api-Version: ')));
});

test('api throws GhError on 4xx unless the status is allowed', () => {
  const body = '{"message":"Not Found"}';
  const gh = makeGh({ run: fake([{ status: 1, stdout: included(404, body), stderr: '' }]).run });
  assert.throws(() => gh.api('GET', '/x'), (e) => e instanceof GhError && e.status === 404 && /Not Found/.test(e.message));
  const gh2 = makeGh({ run: fake([{ status: 1, stdout: included(404, body), stderr: '' }]).run });
  assert.equal(gh2.api('GET', '/x', { allow: [404] }).status, 404);
});

test('api throws when gh prints no HTTP status', () => {
  const gh = makeGh({ run: fake([{ status: 1, stdout: '', stderr: 'gh: not logged in' }]).run });
  assert.throws(() => gh.api('GET', '/x'), /not logged in/);
});

test('paginate flattens array pages', () => {
  const pages = JSON.stringify([[{ n: 1 }, { n: 2 }], [{ n: 3 }]]);
  const { run, calls } = fake([{ status: 0, stdout: pages, stderr: '' }]);
  const gh = makeGh({ run });
  assert.deepEqual(gh.api('GET', '/x', { paginate: true }).data, [{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.ok(calls[0].args.includes('--paginate') && calls[0].args.includes('--slurp'));
});

test('cli returns the exit code without throwing', () => {
  const gh = makeGh({ run: fake([{ status: 4, stdout: '', stderr: 'boom' }]).run });
  assert.deepEqual(gh.cli(['pr', 'view']), { code: 4, stdout: '', stderr: 'boom' });
});

test('a gh call that passes its deadline is killed and throws GhError', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-setup-gh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'gh');
  fs.writeFileSync(bin, '#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n');
  fs.chmodSync(bin, 0o755);
  const started = Date.now();
  const gh = makeGh({ bin, timeoutMs: 300 });
  assert.throws(() => gh.api('GET', '/x'), (e) => e instanceof GhError && e.timedOut === true && /timed out after 300 ms/.test(e.message));
  assert.throws(() => gh.cli(['run', 'list'], { timeoutMs: 200 }), (e) => e instanceof GhError && /timed out after 200 ms/.test(e.message));
  assert.ok(Date.now() - started < 10000, 'the stalled gh did not run to its end');
});

test('every call passes a deadline to the runner', () => {
  const seen = [];
  const run = (args, input, opts) => { seen.push(opts?.timeoutMs); return { status: 0, stdout: included(200, '{}'), stderr: '' }; };
  const gh = makeGh({ run });
  gh.api('GET', '/x');
  gh.api('GET', '/x', { timeoutMs: 5 });
  gh.cli(['pr', 'view']);
  assert.deepEqual(seen, [DEFAULT_TIMEOUT_MS, 5, DEFAULT_TIMEOUT_MS]);
  assert.equal(DEFAULT_TIMEOUT_MS, 60000);
});
