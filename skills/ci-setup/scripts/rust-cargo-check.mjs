#!/usr/bin/env node
// Phase 5 (local validate) for a Rust repo: checks discover's Rust facts against Cargo
// (references/rust.md, "Cargo check"). It runs `cargo metadata --no-deps --format-version 1`
// through mise in the repo, the toolchain that the tasks use, and compares the workspace
// members, per member the doc-testable lib, autotests, edition and rust-version, and the floor
// that render used. It runs no build script and no test (lib/rust-cargo-check.mjs says what
// metadata does).
//
// CLI:
//   node rust-cargo-check.mjs --discovery FILE [--repo-dir DIR] [--json]
// Exit: 0 every fact agrees, or the stack is not an active Rust stack (nothing compared);
// 1 a fact differs: a defect of the skill; 2 bad usage, or mise or cargo cannot start; 3 Cargo
// does not load the manifest.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXIT } from './lib/constants.mjs';
import { MISE_CARGO, cargoMetadata, compareFacts, testCandidates } from './lib/rust-cargo-check.mjs';

const USAGE = 'usage: rust-cargo-check.mjs --discovery FILE [--repo-dir DIR] [--json]';

export function parseArgs(argv) {
  const opts = { json: false, repoDir: '.' };
  const valued = { '--discovery': 'discovery', '--repo-dir': 'repoDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (valued[a] && i + 1 < argv.length) { opts[valued[a]] = argv[i + 1]; i += 1; }
    else throw new Error(`unknown or incomplete argument: ${a}`);
  }
  return opts;
}

// The check for one discovery. command: the cargo command line (tests pass a plain cargo).
// Returns { code, status, lines, compared?, differences? }.
export function runCheck(discovery, repoDir, { command = MISE_CARGO, env = process.env } = {}) {
  const facts = discovery?.facts?.rust ?? null;
  if (discovery?.shape !== 'rust') {
    const dormant = discovery?.shape === 'empty' && (discovery.declared_stack ?? []).includes('rust');
    const line = dormant
      ? 'rust-cargo-check: dormant Rust stack (no root Cargo.toml): nothing compared'
      : `rust-cargo-check: the shape is ${discovery?.shape ?? 'unknown'}, not rust: nothing compared`;
    return { code: EXIT.OK, status: 'not_compared', lines: [line] };
  }
  const meta = cargoMetadata(repoDir, { command, env });
  if (!meta.ok) {
    // A tool that cannot start is a missing tool (exit 2). A manifest that Cargo rejects is a
    // condition of the repo (exit 3).
    if (meta.missing) return { code: EXIT.INCOMPLETE, status: 'tool_missing', lines: [`rust-cargo-check: ${meta.message}`] };
    return { code: EXIT.PRECONDITION, status: 'cargo_failed', lines: [`rust-cargo-check: ${meta.message}`] };
  }
  const result = compareFacts(facts, meta.metadata, { candidates: (member) => testCandidates(repoDir, member) });
  if (result.differences.length === 0) {
    return { code: EXIT.OK, status: 'equal', ...result, lines: [`rust-cargo-check: ${result.compared} members compared; discover agrees with cargo metadata (floor ${result.floor})`] };
  }
  return {
    code: EXIT.FAIL, status: 'differs', ...result,
    lines: [
      ...result.differences.map((d) => `rust-cargo-check: ${d.member}: ${d.field}: discover ${d.discover}, cargo ${d.cargo}`),
      'rust-cargo-check: discover read the manifests differently from Cargo, so the generated CI may miss a crate, a doc test or the canary tests. Stop and report this output as a defect of the ci-setup skill.',
    ],
  };
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr, command, env } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { stderr.write(`${err.message}\n${USAGE}\n`); return EXIT.INCOMPLETE; }
  if (opts.help) { stderr.write(`${USAGE}\n`); return EXIT.OK; }
  if (!opts.discovery) { stderr.write(`${USAGE}\n`); return EXIT.INCOMPLETE; }
  let discovery;
  try { discovery = JSON.parse(readFileSync(opts.discovery, 'utf8')); } catch (err) {
    stderr.write(`rust-cargo-check: cannot read discovery ${opts.discovery}: ${err.message}\n`);
    return EXIT.INCOMPLETE;
  }
  const r = runCheck(discovery, resolve(opts.repoDir), { command, env });
  if (opts.json) stdout.write(`${JSON.stringify({ code: r.code, status: r.status, compared: r.compared ?? 0, floor: r.floor ?? null, differences: r.differences ?? [], lines: r.lines }, null, 2)}\n`);
  for (const line of r.lines) (r.code === EXIT.OK ? stdout : stderr).write(`${line}\n`);
  return r.code;
}

// Compare real paths: the skill often runs through a symlinked skills directory.
function isMain() {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
