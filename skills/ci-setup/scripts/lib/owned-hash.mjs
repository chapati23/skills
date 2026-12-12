// The hash that .github/ci-setup.json records for each hash-owned workflow (OWNED_WORKFLOWS).
//
//   ownedHash(text) -> sha256 hex
//
// The seeded dependabot.yml enables github-actions updates, so Dependabot rewrites the ref of
// every `uses:` line in ci.yml and nightly.yml. Before it hashes, ownedHash replaces the ref
// after the `@` (and a trailing `# vX.Y.Z` comment) with the fixed token REF. A ref bump keeps
// the hash; any other edit, including a change of the action name, changes it.
// render.mjs writes owned_files with this function and discover.mjs compares with it.

import { createHash } from 'node:crypto';

const USES_LINE = /^(\s*(?:-\s+)?uses:\s*)(\S+?)@\S+(\s*#.*)?$/;

export function normalizeUses(text) {
  return String(text).split('\n').map((line) => line.replace(USES_LINE, '$1$2@REF')).join('\n');
}

export function ownedHash(text) {
  return createHash('sha256').update(normalizeUses(text)).digest('hex');
}
