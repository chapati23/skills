// Tree scan for discover.mjs. No network. runGit and gitEnv also serve factory-audit.
//
//   const tree = scanTree('/path/to/repo');
//   tree.files        sorted repo-relative POSIX paths
//   tree.symlinks     sorted repo-relative paths of the symlinks, outside SKIP_DIRS (files are not
//                     listed through them; linkedMarkdownDirs reads this list)
//   tree.source       'git' (the git file list) or 'walk' (file-system walk)
//   tree.truncated    true when the scan stopped at its file limit
//   tree.limit        the file limit of this source: maxGitFiles (default MAX_GIT_FILES,
//                     200000) for git, maxFiles (default MAX_FILES, 20000) for the walk
//   tree.packageJson  parsed root package.json, or null
//   tree.packageJsonError  the parse error text when package.json is not valid JSON
//
// When root is the top level of a git work tree, the file list is what the CI Classifier
// sees: `git ls-files --cached --others --exclude-standard` (tracked plus untracked files
// that no ignore rule covers), so gitignored trees such as dist/ or venv/ are not signals.
// Otherwise (no git, not a work tree, a subdirectory, git failed or timed out) the scan
// walks the file system. Both paths skip symlinks, entries that are not regular files and
// the directories in SKIP_DIRS at any depth (report section "8.1 Detection method").
// The regular files directly in .github/workflows/ are always read from the directory and
// added, so a truncated list never hides existing CI from the existing-ci stop rule.
// The git file list is one cheap command, so it has the higher limit; the walk reads every
// directory and keeps the lower one. discover.mjs stops (scan-truncated) on a truncated scan.

import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

export const SKIP_DIRS = ['.git', 'node_modules', 'vendor', '.venv', 'target'];
export const MAX_FILES = 20000;
export const MAX_GIT_FILES = 200000;
export const GIT_TIMEOUT_MS = 30000;
const WORKFLOWS_DIR = '.github/workflows';

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Variables that point git at a repository, an index, an object store or a config other than
// the one that -C root selects. A caller that runs inside a git hook, or a shell that exported
// one of them, would otherwise make git read another repository.
const GIT_REDIRECT_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
];
const GIT_CONFIG_PAIR = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

// The environment that git gets: the caller's, without the redirect variables and the injected
// config pairs, plus the fixed settings below. GIT_NO_LAZY_FETCH stops git from fetching a
// missing object of a partial clone through its remote.
export function gitEnv(base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (!GIT_REDIRECT_VARS.includes(key) && !GIT_CONFIG_PAIR.test(key)) env[key] = value;
  }
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
}

// Git in a caller's checkout: no global or system config, no fsmonitor hook, no global
// excludes file, no variable that redirects git to another repository, no lazy fetch (review
// guide, "Git, agent CLIs, and credentials in an untrusted checkout").
export function runGit(root, args, timeoutMs) {
  const r = spawnSync('git', [
    '-c', 'core.fsmonitor=false', '-c', 'core.excludesFile=/dev/null', '-C', root, ...args,
  ], {
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: gitEnv(),
  });
  if (r.error || r.status !== 0) return null;
  return r.stdout;
}

const isSkipped = (path) => path.split('/').slice(0, -1).some((d) => SKIP_DIRS.includes(d));

function kindOf(root, path) {
  try {
    const st = lstatSync(join(root, ...path.split('/')));
    return st.isFile() ? 'file' : st.isSymbolicLink() ? 'symlink' : null;
  } catch { return null; }
}

// Returns { files, symlinks } from git, or null when root is not the top level of a work tree.
export function gitFiles(root, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const top = runGit(root, ['rev-parse', '--show-toplevel'], timeoutMs);
  if (top === null) return null;
  let same = false;
  try { same = realpathSync(top.trim()) === realpathSync(root); } catch { same = false; }
  if (!same) return null;
  const out = runGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], timeoutMs);
  if (out === null) return null;
  // A conflicted file is listed once per stage; a deleted tracked file fails the lstat.
  const paths = [...new Set(out.split('\0').filter(Boolean))];
  const kept = paths.filter((p) => !isSkipped(p)).map((p) => [p, kindOf(root, p)]);
  const pick = (kind) => kept.filter(([, k]) => k === kind).map(([p]) => p).sort(byCodeUnit);
  return { files: pick('file'), symlinks: pick('symlink') };
}

// A symlinked .github or .github/workflows directory is skipped, as the walk skips it.
function workflowFiles(root) {
  let entries;
  try {
    if (!lstatSync(join(root, '.github')).isDirectory()) return [];
    if (!lstatSync(join(root, '.github', 'workflows')).isDirectory()) return [];
    entries = readdirSync(join(root, '.github', 'workflows'), { withFileTypes: true });
  } catch { return []; }
  return entries.filter((e) => e.isFile()).map((e) => `${WORKFLOWS_DIR}/${e.name}`);
}

export function listFiles(root, {
  maxFiles = MAX_FILES, maxGitFiles = MAX_GIT_FILES, git = true, timeoutMs = GIT_TIMEOUT_MS,
} = {}) {
  const fromGit = git ? gitFiles(root, { timeoutMs }) : null;
  const limit = fromGit ? maxGitFiles : maxFiles;
  const base = fromGit ? { ...capped(fromGit.files, limit), symlinks: fromGit.symlinks } : walkFiles(root, { maxFiles: limit });
  const set = new Set(base.files);
  for (const f of workflowFiles(root)) set.add(f);
  return { files: [...set].sort(byCodeUnit), symlinks: base.symlinks, truncated: base.truncated, source: fromGit ? 'git' : 'walk', limit };
}

function capped(files, maxFiles) {
  return files.length > maxFiles ? { files: files.slice(0, maxFiles), truncated: true } : { files, truncated: false };
}

export function walkFiles(root, { maxFiles = MAX_FILES } = {}) {
  const files = [];
  const symlinks = [];
  let truncated = false;
  const stack = [''];
  while (stack.length > 0) {
    const rel = stack.pop();
    let entries;
    try {
      entries = readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => byCodeUnit(a.name, b.name));
    for (const entry of entries) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        symlinks.push(path);
        continue;
      }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.includes(entry.name)) stack.push(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      files.push(path);
    }
    if (truncated) break;
  }
  files.sort(byCodeUnit);
  symlinks.sort(byCodeUnit);
  return { files, symlinks, truncated };
}

// Reads a repo-relative text file. Returns null when it is missing, a symlink or unreadable.
export function readText(root, rel) {
  const abs = join(root, ...rel.split('/'));
  try {
    if (!lstatSync(abs).isFile()) return null;
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

// The symlinked directories that a Markdown lint would read a second time. A link counts when
// its real target is a directory inside the repo (root itself included) that holds a Markdown
// file in `files`, so the lint reads that file through its real path. A link to a directory that
// is outside the repo, ignored, skipped or without Markdown does not count: its path stays linted.
export function linkedMarkdownDirs(root, symlinks, files) {
  let realRoot;
  try { realRoot = realpathSync(root); } catch { return []; }
  const markdown = files.filter((f) => f.endsWith('.md'));
  const out = [];
  for (const link of symlinks) {
    let rel;
    try {
      const real = realpathSync(join(root, ...link.split('/')));
      if (!statSync(real).isDirectory()) continue;
      rel = relative(realRoot, real).split(sep).join('/');
    } catch { continue; }
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue;
    if (markdown.some((f) => rel === '' || f.startsWith(`${rel}/`))) out.push(link);
  }
  return out.sort(byCodeUnit);
}

export function scanTree(root, { maxFiles = MAX_FILES, maxGitFiles = MAX_GIT_FILES, git = true } = {}) {
  const { files, symlinks, truncated, source, limit } = listFiles(root, { maxFiles, maxGitFiles, git });
  let packageJson = null;
  let packageJsonError = null;
  if (files.includes('package.json')) {
    const text = readText(root, 'package.json');
    try {
      packageJson = JSON.parse(text);
    } catch (err) {
      packageJsonError = err.message;
    }
  }
  return { files, symlinks, truncated, source, limit, packageJson, packageJsonError };
}
