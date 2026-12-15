import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover } from './discover.mjs';
import { main, runCheck } from './rust-cargo-check.mjs';
import { compareFacts } from './lib/rust-cargo-check.mjs';
import { REPOS, fixtureRepo, removeFixtureCopies } from '../tests/fixture-repos.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FACTS = JSON.parse(readFileSync(join(HERE, '..', 'tests', 'fixtures', 'facts', 'public-free.json'), 'utf8'));
const NOW = '2026-11-25T00:00:00Z';
after(removeFixtureCopies);

// cargo metadata --no-deps as cargo 1.100.1 prints it, cut to the fields the check reads.
const ROOT = '/repo';
const stem = (src) => (src.endsWith('/main.rs') ? src.split('/').at(-2) : src.split('/').at(-1).replace(/\.rs$/, ''));
const target = (kind, src, crateTypes = kind, name = stem(src)) => ({ kind, crate_types: crateTypes, name, src_path: `${ROOT}/${src}` });
function metadata(packages) {
  const pkgs = packages.map((p, i) => ({
    id: `path+file://${ROOT}/${p.dir}#${i}`,
    manifest_path: `${ROOT}/${p.dir === '.' ? '' : `${p.dir}/`}Cargo.toml`,
    edition: p.edition ?? '2021',
    rust_version: p.rust_version ?? null,
    targets: p.targets ?? [],
  }));
  return { packages: pkgs, workspace_members: pkgs.map((p) => p.id), workspace_root: ROOT };
}
const member = (path, over = {}) => ({ path, name: path, lib: false, autotests: true, features: false, custom_harness: [], edition: '2021', rust_version: null, ...over });

// One workspace in both forms: discover's facts and cargo's metadata.
const FACTS_EQUAL = {
  floor: '1.80',
  members: [member('crates/a', { lib: true, rust_version: '1.80' }), member('crates/b', { autotests: false, edition: null })],
};
const META_EQUAL = metadata([
  { dir: 'crates/a', rust_version: '1.80', targets: [target(['lib'], 'crates/a/src/lib.rs'), target(['test'], 'crates/a/tests/it.rs', ['bin'])] },
  { dir: 'crates/b', edition: '2015', targets: [target(['cdylib'], 'crates/b/src/lib.rs'), target(['test'], 'crates/b/tests/declared.rs', ['bin'])] },
]);
const CANDIDATES = { 'crates/a': ['crates/a/tests/it.rs'], 'crates/b': ['crates/b/tests/declared.rs', 'crates/b/tests/other.rs'] };
const candidates = (m) => CANDIDATES[m] ?? [];

test('compareFacts: equal facts pass and count the members; no edition is 2015, as Cargo reads it', () => {
  const r = compareFacts(FACTS_EQUAL, META_EQUAL, { candidates });
  assert.deepEqual(r.differences, []);
  assert.equal(r.compared, 2);
  assert.equal(r.floor, '1.80');
});

test('compareFacts: each field that differs is reported with both values', () => {
  const cases = [
    ['lib', { members: [member('crates/a', { lib: false, rust_version: '1.80' }), FACTS_EQUAL.members[1]] }, 'crates/a', 'false', 'true'],
    ['edition', { members: [member('crates/a', { lib: true, rust_version: '1.80', edition: '2024' }), FACTS_EQUAL.members[1]] }, 'crates/a', '2024', '2021'],
    ['rust_version', { members: [member('crates/a', { lib: true, rust_version: '1.81' }), FACTS_EQUAL.members[1]] }, 'crates/a', '1.81', '1.80'],
    ['autotests', { members: [FACTS_EQUAL.members[0], member('crates/b', { autotests: true, edition: null })] }, 'crates/b', 'true', 'false (no test target for crates/b/tests/other.rs)'],
    ['member', { members: [FACTS_EQUAL.members[0]] }, 'crates/b', 'not a member', 'member'],
    ['member', { members: [...FACTS_EQUAL.members, member('crates/c')] }, 'crates/c', 'member', 'not a member'],
    ['floor', { floor: '1.99' }, '(workspace)', '1.99', '1.80'],
  ];
  for (const [field, over, who, discoverValue, cargoValue] of cases) {
    const r = compareFacts({ ...FACTS_EQUAL, ...over }, META_EQUAL, { candidates });
    assert.deepEqual(r.differences, [{ member: who, field, discover: discoverValue, cargo: cargoValue }], field);
  }
});

test('compareFacts: autotests off with a [[test]] table for every tests/*.rs file is no difference', () => {
  const facts = { ...FACTS_EQUAL, members: [FACTS_EQUAL.members[0], member('crates/b', { autotests: false, edition: null })] };
  const r = compareFacts(facts, META_EQUAL, { candidates: (m) => (m === 'crates/b' ? ['crates/b/tests/declared.rs'] : candidates(m)) });
  assert.deepEqual(r.differences, []);
});

test('compareFacts: a tests/*.rs file whose name a declared [[test]] target takes is no evidence that autotests is off', () => {
  // cargo 1.100.1: [[test]] name = "foo" path = "it/foo.rs" next to tests/foo.rs and tests/bar.rs
  // gives the test targets bar (tests/bar.rs) and foo (it/foo.rs); autotests stays on.
  const meta = metadata([{ dir: '.', targets: [target(['lib'], 'src/lib.rs'), target(['test'], 'tests/bar.rs', ['bin']), target(['test'], 'it/foo.rs', ['bin'])] }]);
  const facts = { floor: '1.56.0', members: [member('.', { lib: true })] };
  const files = ['tests/bar.rs', 'tests/foo.rs', 'tests/dir/main.rs'];
  assert.deepEqual(compareFacts(facts, meta, { candidates: () => files.slice(0, 2) }).differences, []);
  const dirName = compareFacts(facts, metadata([{ dir: '.', targets: [target(['lib'], 'src/lib.rs'), target(['test'], 'tests/bar.rs', ['bin']), target(['test'], 'tests/foo.rs', ['bin']), target(['test'], 'it/dir.rs', ['bin'])] }]), { candidates: () => files });
  assert.deepEqual(dirName.differences, []);
  // A name that no target takes still shows autotests off.
  const off = compareFacts(facts, meta, { candidates: () => files });
  assert.deepEqual(off.differences, [{ member: '.', field: 'autotests', discover: 'true', cargo: 'false (no test target for tests/dir/main.rs)' }]);
});

test('runCheck: a stack other than rust and a dormant Rust stack exit 0 and say that nothing was compared', () => {
  const dormant = runCheck({ shape: 'empty', declared_stack: ['rust'], facts: {} }, '.', { command: ['/nonexistent/cargo'] });
  assert.equal(dormant.code, 0);
  assert.match(dormant.lines[0], /dormant Rust stack \(no root Cargo\.toml\): nothing compared/);
  const docs = runCheck({ shape: 'docs-repo', facts: {} }, '.', { command: ['/nonexistent/cargo'] });
  assert.equal(docs.code, 0);
  assert.match(docs.lines[0], /the shape is docs-repo, not rust: nothing compared/);
});

test('runCheck: exit 2 when cargo cannot start (a missing tool), exit 3 when the manifest does not load', (t) => {
  const missing = runCheck({ shape: 'rust', facts: { rust: FACTS_EQUAL } }, '.', { command: ['/nonexistent/cargo'] });
  assert.equal(missing.code, 2);
  assert.match(missing.lines[0], /cannot run \/nonexistent\/cargo metadata --no-deps --format-version 1: \/nonexistent\/cargo is not installed/);
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-cargo-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, 'fake-cargo.mjs');
  writeFileSync(fake, "process.stderr.write('error: failed to parse manifest at Cargo.toml\\n'); process.exit(101);\n");
  const failed = runCheck({ shape: 'rust', facts: { rust: FACTS_EQUAL } }, dir, { command: [process.execPath, fake] });
  assert.equal(failed.code, 3);
  assert.match(failed.lines[0], /exited 101: error: failed to parse manifest at Cargo\.toml/);
});

test('main: a difference exits 1, prints each one and tells the operator to stop and report a skill defect', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-cargo-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, 'fake-cargo.mjs');
  writeFileSync(fake, `process.stdout.write(${JSON.stringify(JSON.stringify(META_EQUAL))});\n`);
  writeFileSync(join(dir, 'discovery.json'), JSON.stringify({ shape: 'rust', facts: { rust: { ...FACTS_EQUAL, floor: '1.99' } } }));
  const out = [];
  const err = [];
  const io = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, command: [process.execPath, fake] };
  const code = main(['--discovery', join(dir, 'discovery.json'), '--repo-dir', dir], io);
  assert.equal(code, 1);
  assert.match(err.join(''), /\(workspace\): floor: discover 1\.99, cargo 1\.80\n/);
  assert.match(err.join(''), /Stop and report this output as a defect of the ci-setup skill/);
  writeFileSync(join(dir, 'discovery.json'), JSON.stringify({ shape: 'rust', facts: { rust: FACTS_EQUAL } }));
  out.length = 0;
  // crates/b has no tests directory under dir, so only the fields without files count.
  assert.equal(main(['--discovery', join(dir, 'discovery.json'), '--repo-dir', dir], io), 0);
  assert.match(out.join(''), /^rust-cargo-check: 2 members compared; discover agrees with cargo metadata \(floor 1\.80\)\n$/);
  assert.equal(main(['--repo-dir', dir], io), 2);
});

// The real cargo binary of the default toolchain. rustup's cargo proxy would read each
// fixture's rust-toolchain file and try to install that toolchain (nightly, a path).
function realCargo() {
  const which = spawnSync('rustup', ['which', 'cargo'], { cwd: tmpdir(), encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  const version = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  return version.status === 0 ? 'cargo' : null;
}
const CARGO = realCargo();

test('every rust-* fixture repo with a Cargo.toml: discover agrees with cargo metadata', { skip: !CARGO && 'cargo is not on PATH: the check needs a real cargo' }, () => {
  const names = readdirSync(REPOS).filter((n) => n.startsWith('rust-') && existsSync(join(REPOS, n, 'Cargo.toml')));
  assert.ok(names.includes('rust-reader-edges'), names.join());
  for (const name of names) {
    const dir = fixtureRepo(name);
    const d = discover({ repoDir: dir, facts: FACTS, now: NOW });
    assert.equal(d.shape, 'rust', name);
    const r = runCheck(d, dir, { command: [CARGO] });
    assert.equal(r.code, 0, `${name}: ${r.lines.join('\n')}`);
    assert.match(r.lines[0], /members compared; discover agrees with cargo metadata/, name);
  }
});
