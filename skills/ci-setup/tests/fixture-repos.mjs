// The fixture repos under tests/fixtures/repos, ready for discover and render.
// The repository validator refuses a SKILL.md nested inside a skill, so a fixture
// keeps each SKILL.md it needs under the name SKILL.fixture.md. fixtureRepo(name)
// returns the fixture itself when it holds no such file. Otherwise it returns a
// temporary copy in which each SKILL.fixture.md is renamed to SKILL.md. The copy
// is made once per process. removeFixtureCopies() deletes every copy; call it
// from an after() hook.

import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPOS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'repos');
export const STORED_SKILL_MD = 'SKILL.fixture.md';

const copies = new Map();
let root = null;

function storedSkillFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name === STORED_SKILL_MD)
    .map((e) => join(e.parentPath, e.name));
}

export function fixtureRepo(name) {
  const src = join(REPOS, name);
  if (storedSkillFiles(src).length === 0) return src;
  if (!copies.has(name)) {
    root ??= mkdtempSync(join(tmpdir(), 'ci-setup-fixture-repos-'));
    const copy = join(root, name);
    cpSync(src, copy, { recursive: true });
    for (const f of storedSkillFiles(copy)) renameSync(f, join(dirname(f), 'SKILL.md'));
    copies.set(name, copy);
  }
  return copies.get(name);
}

export function removeFixtureCopies() {
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
  copies.clear();
}
