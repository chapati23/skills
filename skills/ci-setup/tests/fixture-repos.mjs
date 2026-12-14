// The fixture repos under tests/fixtures/repos, ready for discover and render.
// The repository validator refuses a SKILL.md nested inside a skill, so a fixture
// keeps each SKILL.md it needs under the name SKILL.fixture.md. fixtureRepo(name)
// returns the fixture itself when it holds no such file. Otherwise it returns a
// temporary copy in which each SKILL.fixture.md is renamed to SKILL.md. The copy
// is made once per process. A fixture may also hold LINKS.fixture.json, a map from a link path
// to its target: git cannot carry a symlink portably, so the copy gets each link as a real
// symlink (the target is relative to the link's directory) and loses the map file. removeFixtureCopies() deletes every copy; call it
// from an after() hook.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPOS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'repos');
export const STORED_SKILL_MD = 'SKILL.fixture.md';
export const STORED_LINKS = 'LINKS.fixture.json';

const copies = new Map();
let root = null;

function storedSkillFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name === STORED_SKILL_MD)
    .map((e) => join(e.parentPath, e.name));
}

function materialiseLinks(copy) {
  const map = join(copy, STORED_LINKS);
  if (!existsSync(map)) return;
  for (const [link, target] of Object.entries(JSON.parse(readFileSync(map, 'utf8')))) {
    mkdirSync(dirname(join(copy, link)), { recursive: true });
    symlinkSync(target, join(copy, link), 'dir');
  }
  rmSync(map);
}

export function fixtureRepo(name) {
  const src = join(REPOS, name);
  if (storedSkillFiles(src).length === 0 && !existsSync(join(src, STORED_LINKS))) return src;
  if (!copies.has(name)) {
    root ??= mkdtempSync(join(tmpdir(), 'ci-setup-fixture-repos-'));
    const copy = join(root, name);
    cpSync(src, copy, { recursive: true });
    for (const f of storedSkillFiles(copy)) renameSync(f, join(dirname(f), 'SKILL.md'));
    materialiseLinks(copy);
    copies.set(name, copy);
  }
  return copies.get(name);
}

export function removeFixtureCopies() {
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
  copies.clear();
}
