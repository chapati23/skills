// Checks the Rust facts of discover against Cargo itself (references/rust.md, "Cargo check").
// discover reads the manifests with its own TOML reader (rust-facts.mjs) and never runs cargo,
// so its plan can differ from what Cargo builds. Phase 5 runs scripts/rust-cargo-check.mjs after
// mise install: it reads `cargo metadata --no-deps` and compares, per workspace member, the
// facts that render used. Terms follow ci-setup/CONTEXT.md.
//
// What `cargo metadata --no-deps --format-version 1` does (runs of cargo 1.100.1): it reads the
// manifests and the cargo config and resolves no dependency. It ran with an unreachable proxy
// and an empty CARGO_HOME, so it needs no network. It ran with RUSTC set to a script that logs
// each call, and no call came, so it does not call rustc. It runs no build script, writes no
// Cargo.lock and creates no target directory. It honours .cargo/config.toml: build.target-dir
// there changes target_directory in its output.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { DOCTEST_CRATE_TYPES, EDITION_FLOOR, compareRust, rustVersionParts } from './rust-facts.mjs';

export const METADATA_ARGS = ['metadata', '--no-deps', '--format-version', '1'];
// The tasks run cargo through mise, which selects the pinned toolchain (mise.toml, or
// rust-toolchain.toml through idiomatic_version_file_enable_tools).
export const MISE_CARGO = ['mise', 'exec', '--', 'cargo'];
// The target kinds of a [lib] target; an [[example]] can have the crate type lib too.
const LIB_KINDS = ['lib', 'rlib', 'dylib', 'cdylib', 'staticlib', 'proc-macro'];
// Cargo reads a package without an edition as 2015.
const DEFAULT_EDITION = '2015';

const toPosix = (p) => p.split(sep).join(posix.sep);
const relDir = (root, manifestPath) => toPosix(relative(root, manifestPath)).replace(/\/?Cargo\.toml$/, '') || '.';

// Runs cargo metadata in repoDir. Returns { ok: true, metadata } or { ok: false, message }.
export function cargoMetadata(repoDir, { command = MISE_CARGO, env = process.env } = {}) {
  const r = spawnSync(command[0], [...command.slice(1), ...METADATA_ARGS], {
    cwd: repoDir, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  });
  const shown = [...command, ...METADATA_ARGS].join(' ');
  if (r.error) {
    const why = r.error.code === 'ENOENT' ? `${command[0]} is not installed or not on PATH` : r.error.message;
    return { ok: false, missing: true, message: `cannot run ${shown}: ${why}` };
  }
  if (r.status !== 0) {
    return { ok: false, message: `${shown} exited ${r.status ?? r.signal}: ${(r.stderr || r.stdout || '').trim()}` };
  }
  try {
    return { ok: true, metadata: JSON.parse(r.stdout) };
  } catch (err) {
    return { ok: false, message: `${shown} printed no JSON: ${err.message}` };
  }
}

// The files that Cargo discovers as integration tests when autotests is on: tests/*.rs and
// tests/<dir>/main.rs of one member, as repo paths.
export function testCandidates(repoDir, member) {
  const dir = join(repoDir, member, 'tests');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = posix.join(member === '.' ? '' : member, 'tests', e.name);
    if (e.isFile() && e.name.endsWith('.rs')) out.push(rel);
    else if (e.isDirectory() && existsSync(join(dir, e.name, 'main.rs'))) out.push(`${rel}/main.rs`);
  }
  return out.sort();
}

// Cargo's answer per workspace member: { path, lib, tests, testNames, edition, rust_version }.
// tests are the repo paths of the test targets, testNames their names.
export function cargoMembers(metadata) {
  const root = metadata.workspace_root;
  const ids = new Set(metadata.workspace_members ?? []);
  return (metadata.packages ?? []).filter((p) => ids.has(p.id)).map((p) => ({
    path: relDir(root, p.manifest_path),
    lib: (p.targets ?? []).some((t) => t.kind.some((k) => LIB_KINDS.includes(k))
      && t.crate_types.some((c) => DOCTEST_CRATE_TYPES.includes(c))),
    tests: (p.targets ?? []).filter((t) => t.kind.includes('test')).map((t) => toPosix(relative(root, t.src_path))),
    testNames: (p.targets ?? []).filter((t) => t.kind.includes('test')).map((t) => t.name),
    edition: p.edition ?? DEFAULT_EDITION,
    rust_version: p.rust_version ?? null,
  })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const sameVersion = (a, b) => (a === null || b === null ? a === b
  : rustVersionParts(a) && rustVersionParts(b) ? compareRust(a, b) === 0 : a === b);

// The floor as Cargo's answer gives it: the newest rust-version of the members, or the first
// Rust of the newest edition, whichever is newer. No floor is 1.0.0.
function cargoFloor(members) {
  const editions = members.map((m) => m.edition).filter((e) => e in EDITION_FLOOR);
  const list = [...members.map((m) => m.rust_version), ...editions.map((e) => EDITION_FLOOR[e])]
    .filter((v) => rustVersionParts(v));
  return list.sort(compareRust).at(-1) ?? '1.0.0';
}

// The name Cargo gives an inferred test: the file stem of tests/foo.rs, the directory name of
// tests/foo/main.rs.
const inferredTestName = (file) => (file.endsWith('/main.rs') ? posix.basename(posix.dirname(file)) : posix.basename(file, '.rs'));

const show = (v) => (v === null || v === undefined ? 'none' : String(v));

// Compares discover's Rust facts with Cargo's metadata. candidates(memberPath) lists the
// test files of a member (testCandidates). Returns { compared, floor, differences }, where each
// difference is { member, field, discover, cargo }.
//
// autotests: discover's fact says whether Cargo builds tests/*.rs as test targets. Metadata
// shows the test targets only, not where they came from. When a member has a tests/*.rs (or
// tests/<dir>/main.rs) file without a test target, Cargo's answer is no. When every such
// file has one, the answer is yes, or no with a [[test]] table for each file; that case is not
// a difference. A member without such a file shows nothing. Cargo also drops an inferred test
// whose name a declared test target already has, with autotests on (a run of cargo 1.100.1:
// `[[test]] name = "foo" path = "it/foo.rs"` next to tests/foo.rs), so such a file is no
// evidence either.
export function compareFacts(facts, metadata, { candidates = () => [] } = {}) {
  const cargo = cargoMembers(metadata);
  const discover = (facts?.members ?? []).filter((m) => m && typeof m.path === 'string');
  const differences = [];
  const add = (member, field, d, c) => differences.push({ member, field, discover: show(d), cargo: show(c) });
  const byPath = new Map(cargo.map((m) => [m.path, m]));
  const known = new Set(discover.map((m) => m.path));
  for (const m of cargo) if (!known.has(m.path)) add(m.path, 'member', 'not a member', 'member');
  let compared = 0;
  for (const d of discover) {
    const c = byPath.get(d.path);
    if (!c) { add(d.path, 'member', 'member', 'not a member'); continue; }
    compared += 1;
    if (Boolean(d.lib) !== c.lib) add(d.path, 'lib', Boolean(d.lib), c.lib);
    const missing = candidates(d.path).filter((f) => !c.tests.includes(f) && !c.testNames.includes(inferredTestName(f)));
    if (d.autotests !== false && missing.length > 0) {
      add(d.path, 'autotests', true, `false (no test target for ${missing.join(', ')})`);
    }
    if ((d.edition ?? DEFAULT_EDITION) !== c.edition) add(d.path, 'edition', d.edition ?? DEFAULT_EDITION, c.edition);
    if (!sameVersion(d.rust_version ?? null, c.rust_version)) add(d.path, 'rust_version', d.rust_version, c.rust_version);
  }
  const floor = cargoFloor(cargo);
  if (!sameVersion(facts?.floor ?? '1.0.0', floor)) add('(workspace)', 'floor', facts?.floor, floor);
  return { compared, floor, differences };
}
