import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveKey, resolveAll, compareVersions, makeRegistrySource, makeNetworkSource, tagCommit, main,
  proxyHint, parseKey, pypiFileVersion,
} from './versions.mjs';
import { makeGh } from './lib/gh.mjs';
import { EXIT } from './lib/constants.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'versions.mjs');
const REGISTRY = join(here, '..', 'tests', 'fixtures', 'registry.json');
const VERSIONS = join(here, '..', 'tests', 'fixtures', 'versions.json');
const NOW = '2026-11-25T00:00:00Z';
const SHA = (c) => c.repeat(40);

const src = (registry) => makeRegistrySource(registry);
const withoutComment = ({ _comment, ...rest }) => rest;

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'versions-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('exactly 14 days old is eligible; 13 days 23 hours is not', async () => {
  const key = 'npm:x';
  const exact = await resolveKey({ key, now: NOW, source: src({ [key]: [{ version: '1.0.0', published: '2026-11-11T00:00:00Z' }] }) });
  assert.equal(exact.entry.version, '1.0.0');
  const short = await resolveKey({ key, now: NOW, source: src({ [key]: [{ version: '1.0.0', published: '2026-11-11T01:00:00Z' }] }) });
  assert.equal(short.entry, null);
  assert.match(short.reason, /14 days/);
  assert.equal(short.too_new.latest, '1.0.0');
});

test('prereleases, drafts and deprecated versions are skipped', async () => {
  const registry = {
    'ghrelease:o/t': [
      { version: 'v2.0.0', published: '2026-10-01T00:00:00Z', prerelease: true },
      { version: 'v1.9.0', published: '2026-10-01T00:00:00Z', draft: true },
      { version: 'v1.8.0-rc.1', published: '2026-10-01T00:00:00Z' },
      { version: 'v1.7.0', published: '2026-09-01T00:00:00Z' },
    ],
    'npm:y': [
      { version: '3.0.0', published: '2026-10-01T00:00:00Z', deprecated: true },
      { version: '2.1.0-beta.2', published: '2026-10-01T00:00:00Z' },
      { version: '2.0.0', published: '2026-09-01T00:00:00Z' },
    ],
  };
  assert.equal((await resolveKey({ key: 'ghrelease:o/t', now: NOW, source: src(registry) })).entry.version, 'v1.7.0');
  assert.equal((await resolveKey({ key: 'npm:y', now: NOW, source: src(registry) })).entry.version, '2.0.0');
});

test('ghrelease with tag_prefix: only the tags of that product count, and the version drops the prefix', async () => {
  const key = 'ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-';
  // One release list holds several products and prereleases (nextest-rs/nextest, 2026-11).
  const registry = {
    [key]: [
      { version: 'nextest-runner-0.130.0', published: '2026-10-01T00:00:00Z' },
      { version: 'cargo-nextest-0.9.152', published: '2026-11-13T22:31:46Z' },
      { version: 'cargo-nextest-0.9.152-b.1', published: '2026-11-01T00:00:00Z', prerelease: true },
      // A -b.N tag counts as a prerelease also when its release is not marked as one.
      { version: 'cargo-nextest-0.9.151-b.2', published: '2026-10-30T00:00:00Z' },
      { version: 'nextest-filtering-0.23.0', published: '2026-10-08T00:00:00Z' },
      { version: 'cargo-nextest-0.9.150', published: '2026-10-26T18:31:35Z' },
      { version: 'cargo-nextest-0.9.99', published: '2026-09-01T00:00:00Z' },
      // A plain tag without the prefix belongs to no product of the key.
      { version: '1.0.0', published: '2026-09-01T00:00:00Z' },
    ],
  };
  const r = await resolveKey({ key, now: NOW, source: src(registry) });
  assert.deepEqual(r.entry, { version: '0.9.150', published: '2026-10-26T18:31:35Z' });
  assert.deepEqual(r.too_new.versions, ['0.9.152']);
  // Without the option only the plain tag is a version.
  const plain = await resolveKey({ key: 'ghrelease:nextest-rs/nextest', now: NOW, source: src({ 'ghrelease:nextest-rs/nextest': registry[key] }) });
  assert.equal(plain.entry.version, '1.0.0');
});

test('parseKey: tag_prefix is an option of ghrelease keys only, with a plain prefix', () => {
  assert.deepEqual(parseKey('ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-'),
    { kind: 'ghrelease', name: 'nextest-rs/nextest', tagPrefix: 'cargo-nextest-' });
  assert.deepEqual(parseKey('ghrelease:EmbarkStudios/cargo-deny'), { kind: 'ghrelease', name: 'EmbarkStudios/cargo-deny' });
  for (const bad of ['ghrelease:o/r?tag_prefix=', 'ghrelease:o/r?other=x', 'ghrelease:o/r?tag_prefix=a/b',
    'action:o/r?tag_prefix=v', 'ghrelease:o?tag_prefix=x']) {
    assert.equal(parseKey(bad), null, bad);
  }
});

test('action keys accept only full semver tags vX.Y.Z', async () => {
  const key = 'action:o/a';
  const registry = {
    [key]: [
      { version: 'v5', published: '2026-11-01T00:00:00Z', sha: SHA('a') },
      { version: 'v5.1', published: '2026-11-01T00:00:00Z', sha: SHA('b') },
      { version: '5.2.0', published: '2026-11-01T00:00:00Z', sha: SHA('c') },
      { version: 'v5.0.9', published: '2026-10-01T00:00:00Z', sha: SHA('d') },
    ],
  };
  const r = await resolveKey({ key, now: NOW, source: src(registry) });
  assert.deepEqual(r.entry, { version: 'v5.0.9', published: '2026-10-01T00:00:00Z', sha: SHA('d') });
});

test('an action without a commit sha is unresolved', async () => {
  const key = 'action:o/a';
  const r = await resolveKey({ key, now: NOW, source: src({ [key]: [{ version: 'v1.0.0', published: '2026-10-01T00:00:00Z' }] }) });
  assert.equal(r.entry, null);
  assert.match(r.reason, /no commit sha/);
});

test('ordering is by version, so an old-major backport does not win', async () => {
  const key = 'action:o/a';
  const registry = {
    [key]: [
      { version: 'v6.0.9', published: '2026-11-01T00:00:00Z', sha: SHA('a') },
      { version: 'v7.0.1', published: '2026-07-20T00:00:00Z', sha: SHA('b') },
    ],
  };
  const r = await resolveKey({ key, now: NOW, source: src(registry) });
  assert.equal(r.entry.version, 'v7.0.1');
  assert.equal(r.too_new, null);
});

test('mise drops the leading v and orders calendar versions by numeric parts', async () => {
  const registry = {
    'mise:mise': [
      { version: 'v2026.11.6', published: '2026-11-01T00:00:00Z' },
      { version: 'v2026.11.10', published: '2026-11-02T00:00:00Z' },
      { version: 'v2026.9.30', published: '2026-09-30T00:00:00Z' },
      { version: 'v2026.11.20', published: '2026-11-20T00:00:00Z' },
    ],
  };
  const r = await resolveKey({ key: 'mise:mise', now: NOW, source: src(registry) });
  assert.deepEqual(r.entry, { version: '2026.11.10', published: '2026-11-02T00:00:00Z' });
  assert.equal(r.too_new.latest, '2026.11.20');
  assert.ok(compareVersions('2026.11.10', '2026.11.6') > 0);
  assert.ok(compareVersions('v1.10.0', 'v1.9.9') > 0);
});

test('resolveAll reports too_new and unresolved', async () => {
  const registry = {
    'npm:a': [
      { version: '1.1.0', published: '2026-11-20T00:00:00Z' },
      { version: '1.0.0', published: '2026-10-01T00:00:00Z' },
    ],
    'npm:b': [{ version: '0.1.0', published: '2026-11-24T00:00:00Z' }],
  };
  const out = await resolveAll({ spec: { keys: ['npm:b', 'npm:a', 'npm:missing', 'ghext:github/gh-actions-lock'] }, now: NOW, source: src(registry) });
  assert.equal(out.schema, 1);
  assert.equal(out.min_age_days, 14);
  assert.deepEqual(out.entries, { 'npm:a': { version: '1.0.0', published: '2026-10-01T00:00:00Z' } });
  assert.deepEqual(Object.keys(out.too_new).sort(), ['npm:a', 'npm:b']);
  assert.equal(out.too_new['npm:a'].latest, '1.1.0');
  assert.deepEqual(out.unresolved, ['ghext:github/gh-actions-lock', 'npm:b', 'npm:missing']);
  assert.match(out.unresolved_reasons['ghext:github/gh-actions-lock'], /unknown/);
});

test('the fixture registry resolves to the fixture versions.json', async () => {
  const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'));
  const expected = JSON.parse(readFileSync(VERSIONS, 'utf8'));
  const keys = Object.keys(registry).filter((k) => !k.startsWith('_'));
  const out = await resolveAll({ spec: { keys }, now: NOW, source: src(registry) });
  assert.deepEqual(out, withoutComment(expected));
  assert.equal(out.entries['action:jdx/mise-action'].version, 'v5.2.7');
  assert.deepEqual(out.too_new['action:jdx/mise-action'].versions, ['v5.3.0', 'v5.2.8']);
  assert.equal(out.entries['npm:@biomejs/biome'].version, '2.6.7');
  assert.equal(out.entries['mise:mise'].version, '2026.11.6');
  assert.equal(out.entries['ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-'].version, '0.9.151');
  assert.equal(out.entries['ghrelease:rust-lang/rust'].version, '1.99.1');
  assert.equal(out.entries['ghrelease:EmbarkStudios/cargo-deny'].version, '0.20.2');
});

// A fake gh runner keyed on the API path. `--paginate --slurp` gets an array of pages.
function fakeGh(routes, calls = []) {
  return makeGh({
    run: (args) => {
      const path = args[3];
      calls.push(path);
      if (!(path in routes)) return { status: 1, stdout: 'HTTP/2.0 404 X\n\n{"message":"Not Found"}', stderr: '' };
      const body = JSON.stringify(routes[path]);
      if (args.includes('--paginate')) return { status: 0, stdout: body, stderr: '' };
      return { status: 0, stdout: `HTTP/2.0 200 OK\ncontent-type: application/json\n\n${body}`, stderr: '' };
    },
  });
}

test('an annotated tag is dereferenced to its commit', () => {
  const calls = [];
  const gh = fakeGh({
    '/repos/o/a/git/ref/tags/v1.2.3': { object: { type: 'tag', sha: SHA('1') } },
    [`/repos/o/a/git/tags/${SHA('1')}`]: { object: { type: 'commit', sha: SHA('2') } },
    '/repos/o/a/git/ref/tags/v1.2.4': { object: { type: 'commit', sha: SHA('3') } },
  }, calls);
  assert.equal(tagCommit(gh, 'o/a', 'v1.2.3'), SHA('2'));
  assert.equal(tagCommit(gh, 'o/a', 'v1.2.4'), SHA('3'));
  assert.deepEqual(calls, ['/repos/o/a/git/ref/tags/v1.2.3', `/repos/o/a/git/tags/${SHA('1')}`, '/repos/o/a/git/ref/tags/v1.2.4']);
});

test('the network source reads paginated releases and resolves the action sha', async () => {
  const gh = fakeGh({
    '/repos/o/a/releases?per_page=100': [
      [{ tag_name: 'v2.0.0', published_at: '2026-11-20T00:00:00Z', prerelease: false, draft: false }],
      [{ tag_name: 'v1.5.0', published_at: '2026-10-01T00:00:00Z', prerelease: false, draft: false },
        { tag_name: 'v1.6.0', published_at: null, prerelease: false, draft: true }],
    ],
    '/repos/o/a/git/ref/tags/v1.5.0': { object: { type: 'tag', sha: SHA('4') } },
    [`/repos/o/a/git/tags/${SHA('4')}`]: { object: { type: 'commit', sha: SHA('5') } },
    '/repos/jdx/mise/releases?per_page=100': [
      [{ tag_name: 'v2026.11.6', published_at: '2026-11-10T00:00:00Z', prerelease: false, draft: false }],
    ],
    '/repos/nextest-rs/nextest/releases?per_page=100': [
      [{ tag_name: 'nextest-runner-0.129.0', published_at: '2026-11-02T23:44:35Z', prerelease: false, draft: false },
        { tag_name: 'cargo-nextest-0.9.151', published_at: '2026-11-03T00:00:41Z', prerelease: false, draft: false }],
    ],
  });
  const source = makeNetworkSource({ gh, fetchImpl: () => { throw new Error('no network in tests'); } });
  const r = await resolveKey({ key: 'action:o/a', now: NOW, source });
  assert.deepEqual(r.entry, { version: 'v1.5.0', published: '2026-10-01T00:00:00Z', sha: SHA('5') });
  assert.equal(r.too_new.latest, 'v2.0.0');
  const m = await resolveKey({ key: 'mise:mise', now: NOW, source });
  assert.equal(m.entry.version, '2026.11.6');
  // A tag_prefix key reads the releases of the repo without the option.
  const n = await resolveKey({ key: 'ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-', now: NOW, source });
  assert.equal(n.entry.version, '0.9.151');
});

test('npm uses the time map and skips hyphen and deprecated versions', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        time: {
          created: '2020-01-01T00:00:00.000Z', modified: '2026-11-24T00:00:00.000Z',
          '2.6.9': '2026-11-24T00:00:00.000Z', '2.6.8': '2026-11-15T00:00:00.000Z',
          '2.6.7': '2026-11-11T00:00:00.000Z', '2.7.0-nightly.1': '2026-10-01T00:00:00.000Z',
          '2.6.6': '2026-11-01T00:00:00.000Z',
        },
        versions: {
          '2.6.9': {}, '2.6.8': {}, '2.6.7': { deprecated: 'broken' }, '2.7.0-nightly.1': {}, '2.6.6': {},
        },
      }),
    };
  };
  const source = makeNetworkSource({ gh: fakeGh({}), fetchImpl });
  const r = await resolveKey({ key: 'npm:@biomejs/biome', now: NOW, source });
  assert.deepEqual(r.entry, { version: '2.6.6', published: '2026-11-01T00:00:00.000Z' });
  assert.deepEqual(r.too_new.versions, ['2.6.9', '2.6.8']);
  assert.deepEqual(urls, ['https://registry.npmjs.org/@biomejs%2Fbiome']);
});

test('pypi: the Simple API JSON gives each version the upload time of its first file', async () => {
  const calls = [];
  const file = (filename, time, yanked = false, rp = undefined) => ({ filename, 'upload-time': time, yanked, ...(rp ? { 'requires-python': rp } : {}) });
  const fetchImpl = async (url, init) => {
    calls.push({ url, accept: init?.headers?.accept });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        versions: ['2.9.0', '2.10.0', '2.10.1', '2.11.0rc1', '2.11.0'],
        files: [
          file('pip_audit-2.9.0.tar.gz', '2026-09-01T00:00:02Z', false, '>=3.8'),
          file('pip_audit-2.9.0-py3-none-any.whl', '2026-09-01T00:00:01Z', false, '>=3.8'),
          // Every file of 2.10.1 is yanked: the version counts as deprecated.
          file('pip_audit-2.10.1-py3-none-any.whl', '2026-10-20T00:00:00Z', 'broken metadata'),
          file('pip_audit-2.10.1.tar.gz', '2026-10-20T00:00:01Z', true),
          // One file of 2.10.0 is yanked; the version stays eligible.
          // The requires-python of a yanked file does not count.
          file('pip_audit-2.10.0-py3-none-any.whl', '2026-10-01T00:00:00Z', true, '>=3.11'),
          file('pip_audit-2.10.0.tar.gz', '2026-10-01T00:00:05Z', false, '>=3.9'),
          file('pip_audit-2.11.0rc1-py3-none-any.whl', '2026-10-15T00:00:00Z'),
          file('pip_audit-2.11.0-py3-none-any.whl', '2026-11-20T00:00:00Z'),
        ],
      }),
    };
  };
  const source = makeNetworkSource({ gh: fakeGh({}), fetchImpl });
  const r = await resolveKey({ key: 'pypi:Pip-Audit', now: NOW, source });
  // python_candidates: the newest old-enough version per requires-python value.
  assert.deepEqual(r.entry, {
    version: '2.10.0', published: '2026-10-01T00:00:00Z',
    python_candidates: [{ version: '2.10.0', requires_python: '>=3.9' }, { version: '2.9.0', requires_python: '>=3.8' }],
  });
  assert.deepEqual(r.too_new.versions, ['2.11.0']);
  assert.deepEqual(calls, [{ url: 'https://pypi.org/simple/pip-audit/', accept: 'application/vnd.pypi.simple.v1+json' }]);
});

test('pypi: the version comes from a wheel or sdist file name; keys need a plain project name', () => {
  assert.equal(pypiFileVersion('ruff-0.17.5-py3-none-macosx_11_0_arm64.whl'), '0.17.5');
  assert.equal(pypiFileVersion('ruff-0.17.5.tar.gz'), '0.17.5');
  assert.equal(pypiFileVersion('pip-audit-1.0.0.tar.gz'), '1.0.0');
  assert.equal(pypiFileVersion('mypy-2.4.1.zip'), '2.4.1');
  assert.equal(pypiFileVersion('notes.txt'), null);
  assert.deepEqual(parseKey('pypi:pip-audit'), { kind: 'pypi', name: 'pip-audit' });
  assert.equal(parseKey('pypi:../x'), null);
});

test('an unreachable PyPI is incomplete, not a per-key failure', async () => {
  const source = makeNetworkSource({ gh: fakeGh({}), fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(resolveKey({ key: 'pypi:ruff', now: NOW, source }), (e) => e.incomplete === true && /pypi\.org\/simple\/ruff\//.test(e.message));
});

test('an unreachable npm registry is incomplete, not a per-key failure', async (t) => {
  const source = makeNetworkSource({ gh: fakeGh({}), fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(resolveKey({ key: 'npm:x', now: NOW, source }), (e) => e.incomplete === true);
  const spec = join(tempDir(t), 'spec.json');
  writeFileSync(spec, JSON.stringify({ keys: ['npm:x'] }));
  const err = [];
  const code = await main(['resolve', '--spec', spec, '--now', NOW], {
    stdout: { write() {} }, stderr: { write: (s) => err.push(s) }, source,
  });
  assert.equal(code, EXIT.INCOMPLETE);
});

test('a failed npm fetch behind a proxy tells the user to set NODE_USE_ENV_PROXY=1', async () => {
  const fetchImpl = async () => { throw new Error('fetch failed'); };
  const message = async (env) => {
    const source = makeNetworkSource({ gh: fakeGh({}), fetchImpl, env });
    const e = await resolveKey({ key: 'npm:x', now: NOW, source }).then(() => null, (err) => err);
    assert.equal(e?.incomplete, true);
    return e.message;
  };
  const withProxy = await message({ HTTPS_PROXY: 'http://proxy.invalid:3128' });
  assert.match(withProxy, /^cannot reach https:\/\/registry\.npmjs\.org\/x: fetch failed\. /);
  assert.match(withProxy, /ignores the proxy variables/);
  assert.match(withProxy, /NODE_USE_ENV_PROXY=1 \(Node 24 or later\)/);
  assert.equal(await message({}), 'cannot reach https://registry.npmjs.org/x: fetch failed.');
  assert.equal(await message({ HTTPS_PROXY: 'http://p', NODE_USE_ENV_PROXY: '1' }),
    'cannot reach https://registry.npmjs.org/x: fetch failed.');
});

test('proxyHint: each proxy variable counts; NODE_USE_ENV_PROXY=1 or no proxy gives no hint', () => {
  for (const v of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    assert.match(proxyHint({ [v]: 'http://p' }), /ignores the proxy variables .*NODE_USE_ENV_PROXY=1/, v);
  }
  // Node never reads ALL_PROXY: the hint names the variable that it does read.
  for (const v of ['ALL_PROXY', 'all_proxy']) {
    assert.match(proxyHint({ [v]: 'http://p' }), /does not read ALL_PROXY: .*HTTPS_PROXY set to the proxy URL and NODE_USE_ENV_PROXY=1/, v);
    assert.match(proxyHint({ [v]: 'http://p', NODE_USE_ENV_PROXY: '1' }), /does not read ALL_PROXY/, v);
  }
  assert.equal(proxyHint({}), '');
  assert.equal(proxyHint({ HTTPS_PROXY: '' }), '');
  assert.equal(proxyHint({ http_proxy: 'http://p', NODE_USE_ENV_PROXY: '1' }), '');
  assert.match(proxyHint({ http_proxy: 'http://p', NODE_USE_ENV_PROXY: '0' }), /NODE_USE_ENV_PROXY=1/);
});

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

test('CLI: resolve with the fixture registry writes versions.json and exits 0', (t) => {
  const dir = tempDir(t);
  const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'));
  const spec = join(dir, 'spec.json');
  writeFileSync(spec, JSON.stringify({ keys: Object.keys(registry).filter((k) => !k.startsWith('_')) }));
  const out = join(dir, 'versions.json');
  const r = runCli(['resolve', '--spec', spec, '--now', NOW, '--registry', REGISTRY, '--out', out]);
  assert.equal(r.status, EXIT.OK, r.stderr);
  assert.equal(r.stdout, '');
  const n = Object.keys(registry).filter((k) => !k.startsWith('_')).length;
  assert.match(r.stderr, new RegExp(`resolved ${n} of ${n}`));
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), withoutComment(JSON.parse(readFileSync(VERSIONS, 'utf8'))));
});

test('CLI: an unresolved key exits 1 and --json prints the result', (t) => {
  const dir = tempDir(t);
  const spec = join(dir, 'spec.json');
  writeFileSync(spec, JSON.stringify({ keys: ['npm:typescript', 'npm:not-in-registry'] }));
  const r = runCli(['resolve', '--spec', spec, '--now', NOW, '--registry', REGISTRY, '--json']);
  assert.equal(r.status, EXIT.FAIL);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.unresolved, ['npm:not-in-registry']);
  assert.equal(out.entries['npm:typescript'].version, '6.0.3');
  assert.match(r.stderr, /npm:not-in-registry is unresolved/);
});

test('CLI: bad usage exits 2', () => {
  assert.equal(runCli([]).status, EXIT.INCOMPLETE);
  assert.equal(runCli(['resolve']).status, EXIT.INCOMPLETE);
  assert.equal(runCli(['resolve', '--spec', 'x.json', '--bogus']).status, EXIT.INCOMPLETE);
  assert.equal(runCli(['resolve', '--spec', REGISTRY, '--now', 'not-a-date', '--registry', REGISTRY]).status, EXIT.INCOMPLETE);
  assert.equal(runCli(['resolve', '--spec', '/nonexistent/spec.json', '--registry', REGISTRY]).status, EXIT.INCOMPLETE);
  assert.equal(runCli(['--help']).status, EXIT.OK);
});
