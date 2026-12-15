// Tests for assets/ci/cargo-unaudited.mjs. The metadata below follows the shape of
// `cargo metadata --format-version 1` (Cargo 1.100): a path package has source null, and each
// edge lists its dep_kinds, where kind null is a normal dependency.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CRATES_IO, main, unaudited } from '../assets/ci/cargo-unaudited.mjs';

const ROOT = '/work/repo';
const IO = CRATES_IO[0];
const pkg = (name, source, manifest = `/cargo/${name}/Cargo.toml`) => ({ id: `${source ?? 'path+file://'}#${name}@1.0.0`, name, version: '1.0.0', source, manifest_path: manifest });
const edge = (to, ...kinds) => ({ name: to.name, pkg: to.id, dep_kinds: kinds.map((kind) => ({ kind, target: null })) });

const app = pkg('app', null, `${ROOT}/Cargo.toml`);
const core = pkg('core', null, `${ROOT}/crates/core/Cargo.toml`);
const inner = pkg('inner', null, `${ROOT}/inner/Cargo.toml`);
const outside = pkg('outsidecrate', null, '/elsewhere/outside/Cargo.toml');
const gitdep = pkg('gitdep', 'git+https://example.invalid/gitdep#0123456');
const gitbuild = pkg('gitbuild', 'git+https://example.invalid/gitbuild#0123456');
const gitdev = pkg('gitdev', 'git+https://example.invalid/gitdev#0123456');
const viaDevOnly = pkg('via-dev-only', 'git+https://example.invalid/via#0123456');
const smallvec = pkg('smallvec', IO);
const serde = pkg('serde', CRATES_IO[1]);
const deep = pkg('deep-git', 'git+https://example.invalid/deep#0123456');
const other = pkg('private-crate', 'sparse+https://registry.example.invalid/index/');
const mixed = pkg('mixed', 'git+https://example.invalid/mixed#0123456');

const METADATA = {
  workspace_root: ROOT,
  workspace_members: [app.id, core.id],
  packages: [app, core, inner, outside, gitdep, gitbuild, gitdev, viaDevOnly, smallvec, serde, deep, other, mixed],
  resolve: {
    nodes: [
      { id: app.id, deps: [edge(core, null), edge(gitdep, null), edge(gitbuild, 'build'), edge(gitdev, 'dev'), edge(inner, null), edge(outside, null), edge(smallvec, 'dev'), edge(serde, null), edge(mixed, 'dev', null)] },
      { id: core.id, deps: [edge(other, null)] },
      // A crate that only a dev-dependency reaches is left out, with everything below it.
      { id: smallvec.id, deps: [edge(viaDevOnly, null)] },
      // A git crate below a crates.io crate is reached.
      { id: serde.id, deps: [edge(deep, null)] },
      ...[inner, outside, gitdep, gitbuild, gitdev, viaDevOnly, deep, other, mixed].map((p) => ({ id: p.id, deps: [] })),
    ],
  },
};

test('names each reachable runtime or build dependency outside crates.io and outside the repo', () => {
  assert.deepEqual(unaudited(METADATA).map((p) => `${p.name} ${p.kind}`), [
    'deep-git git', 'gitbuild git', 'gitdep git', 'mixed git', 'outsidecrate path', 'private-crate registry',
  ]);
});

test('leaves out workspace members, path crates inside the repo, crates.io crates and dev-only crates', () => {
  const names = unaudited(METADATA).map((p) => p.name);
  for (const n of ['app', 'core', 'inner', 'smallvec', 'serde', 'gitdev', 'via-dev-only']) assert.ok(!names.includes(n), n);
});

test('an edge without dep_kinds (Cargo before 1.41) counts as a runtime edge', () => {
  const m = structuredClone(METADATA);
  m.resolve.nodes[0].deps = [{ name: 'gitdev', pkg: gitdev.id }];
  assert.deepEqual(unaudited(m).map((p) => p.name), ['gitdev', 'private-crate']);
});

test('main prints one warning per package, passes its flags to cargo metadata and exits 0', () => {
  const calls = [];
  const out = [];
  const code = main(['--locked', '--all-features'], {
    run: (cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: JSON.stringify(METADATA) }; },
    out: (s) => out.push(s), err: () => {},
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [['cargo', 'metadata', '--format-version', '1', '--locked', '--all-features']]);
  assert.equal(out.length, 6);
  assert.equal(out[0], '::warning title=audit::not audited: deep-git 1.0.0 (git source)\n');
  assert.ok(out.includes('::warning title=audit::not audited: outsidecrate 1.0.0 (path source)\n'));
});

test('main fails with the exit code of cargo metadata, for example on a stale Cargo.lock', () => {
  const err = [];
  assert.equal(main(['--locked'], { run: () => ({ status: 101, stdout: '' }), out: () => {}, err: (s) => err.push(s) }), 101);
  assert.match(err.join(''), /cargo metadata failed with exit code 101/);
  assert.equal(main([], { run: () => ({ status: null, error: new Error('spawn cargo ENOENT') }), out: () => {}, err: () => {} }), 1);
  assert.equal(main([], { run: () => ({ status: 0, stdout: 'not json' }), out: () => {}, err: () => {} }), 1);
});
