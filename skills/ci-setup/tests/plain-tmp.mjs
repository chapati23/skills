// A temporary folder root that lies outside every git repository, for tests that need a
// plain directory. TMPDIR can point into a checkout, and git then finds that checkout from
// any folder below it. GIT_CEILING_DIRECTORIES cannot hide it here: gitEnv in
// scripts/lib/signals.mjs removes that variable before git runs.
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function insideRepository(dir) {
  for (let at = realpathSync(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (at === dirname(at)) return false;
  }
}

/** The first candidate outside a repository. Throws when there is none. */
export function plainTmpRoot(candidates = [tmpdir(), '/tmp']) {
  const root = candidates.find((dir) => existsSync(dir) && !insideRepository(dir));
  if (root === undefined) throw new Error('no temporary folder outside a git repository: ' + candidates.join(', '));
  return root;
}
