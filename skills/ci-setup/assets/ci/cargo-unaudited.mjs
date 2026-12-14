#!/usr/bin/env node
// Prints a warning for each Rust dependency that the dependency audit does not check.
// Managed by ci-setup. It lives at .github/ci/cargo-unaudited.mjs in the target repo.
// The `audit` mise task runs it before `cargo deny check advisories`.
//
// Usage: cargo-unaudited.mjs [CARGO METADATA FLAGS]
//
//   The flags (for example --locked --all-features) go to `cargo metadata --format-version 1`.
//
// The RustSec advisory database names crates.io crates only, so cargo-deny matches no advisory
// to a git dependency or to a path dependency. This script reads the resolved graph of
// `cargo metadata`, walks it from every workspace member, skips the edges that are dev-only, and
// prints `::warning title=audit::not audited: <name> <version> (<kind> source)` for each package
// that it reaches whose source is not crates.io: a git source, another registry, or a path
// outside the workspace root. A path package inside the workspace root is the repo's own code
// and gets no warning. Packages that only dev-dependencies reach are left out, as
// `cargo deny --exclude-dev` leaves them out.
//
// Exit codes: 0 when cargo metadata succeeds, whatever the warnings; otherwise the exit code of
// cargo metadata (1 when it has none). A stale or missing Cargo.lock fails cargo metadata --locked.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// crates.io as Cargo records it: the git index, or the sparse index of Cargo 1.68 and later.
export const CRATES_IO = ['registry+https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io/'];

// git, registry or path. cargo metadata gives a path package `source: null`.
function sourceKind(source) {
  if (source === null || source === undefined) return 'path';
  if (String(source).startsWith('git+')) return 'git';
  return 'registry';
}

function inside(root, file) {
  const rel = relative(root, dirname(file));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// An edge counts unless every one of its dependency kinds is "dev". A cargo metadata without
// dep_kinds (Cargo before 1.41) counts every edge.
function runtimeEdge(dep) {
  const kinds = Array.isArray(dep.dep_kinds) ? dep.dep_kinds : [];
  return kinds.length === 0 || kinds.some((k) => k?.kind !== 'dev');
}

// [{ name, version, kind }] for every package that the audit does not check, sorted by name and
// version. `metadata` is the parsed output of cargo metadata --format-version 1.
export function unaudited(metadata) {
  const packages = new Map((metadata.packages ?? []).map((p) => [p.id, p]));
  const nodes = new Map((metadata.resolve?.nodes ?? []).map((n) => [n.id, n]));
  const members = new Set(metadata.workspace_members ?? []);
  const root = metadata.workspace_root ?? '';
  const seen = new Set();
  const queue = [...members];
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) if (runtimeEdge(dep)) queue.push(dep.pkg);
  }
  const out = [];
  for (const id of seen) {
    const p = packages.get(id);
    if (!p || members.has(id) || CRATES_IO.includes(p.source)) continue;
    const kind = sourceKind(p.source);
    if (kind === 'path' && root && inside(root, p.manifest_path ?? '')) continue;
    out.push({ name: p.name, version: p.version, kind });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
}

export function main(args, { run = spawnSync, out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s) } = {}) {
  const r = run('cargo', ['metadata', '--format-version', '1', ...args], {
    encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (r.error || r.status !== 0) {
    err(`cargo-unaudited: cargo metadata failed${r.error ? `: ${r.error.message}` : ` with exit code ${r.status}`}\n`);
    return r.status || 1;
  }
  let metadata;
  try { metadata = JSON.parse(r.stdout); } catch (e) {
    err(`cargo-unaudited: cannot read the output of cargo metadata: ${e.message}\n`);
    return 1;
  }
  const list = unaudited(metadata);
  for (const p of list) out(`::warning title=audit::not audited: ${p.name} ${p.version} (${p.kind} source)\n`);
  err(`cargo-unaudited: ${list.length} reachable dependencies outside crates.io and outside the repo\n`);
  return 0;
}

// Run as a CLI only when this file is the entry point (realpath: tmp dirs are often symlinks).
function isMain() {
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
