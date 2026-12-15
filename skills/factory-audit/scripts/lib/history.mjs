// Git history signals and review-guide classes for factory-audit. Every git call goes through
// runGit from ci-setup (global and system config off, no fsmonitor, no GIT_DIR or other variable
// that redirects git, no lazy fetch, a deadline). Nothing here writes to the repository.
//
// The repository's own .git/config is still read by git. A log call therefore also passes
// --no-show-signature and turns off log.showSignature and every gpg program, so that a config
// that names a program for signature checks cannot run it. A partial clone fetches a missing
// object through its remote when git needs one, so the history of a partial clone is not read at
// all (available is false). The partial-clone check runs before the first command that reads an
// object, and runGit also sets GIT_NO_LAZY_FETCH. Limit: runGit kills git at the deadline but not
// a program that git started.
//
// No commit subject, author or message reaches the result. Subjects are matched for the fix and
// revert counts and then dropped. The result holds counts and the paths of the hot files.
//
//   readHistory(root, { maxCommits, timeoutMs })
//     available      false when git cannot read a history here; then "reason" says why and every
//                    count is null (null means unknown, 0 means none)
//     shallow        true when the clone is shallow, so the history is cut short
//     commits_read   non-merge commits read from HEAD, at most max_commits
//     truncated      true when more non-merge commits exist than max_commits
//     reverts, fixes counts within the commits read; a revert also counts as a fix
//     hot_files      the 10 paths that the most fix commits changed; ties go to the path that
//                    sorts first
//     At the top of a work tree, every non-merge commit counts, empty ones included. When root is
//     a subdirectory of a work tree, only commits that touch it count (full history, so a commit
//     on a side branch is not hidden), and paths are relative to root.
//     "timeoutMs" is one deadline for all git calls together: each call gets the time that is
//     left, and no call starts after the deadline. When the deadline passes, available is false
//     and the reason is "git did not answer within <timeoutMs> ms".
//     The optional "git" and "now" options replace runGit and Date.now; tests use them.
//
//   reviewGuide(root, files)
//     null when the repository has no review guide. Otherwise the path and the count of
//     "(class: <slug>)" tags per class. A file that is too large or unreadable gives
//     { path, classes: [], skipped: <reason> } so the caller can report it.

import { runGit } from '../../../ci-setup/scripts/lib/signals.mjs';
import { readCapped } from './read.mjs';

const HOT_FILES = 10;
export const REVIEW_GUIDES = ['docs/review.md', 'REVIEW.md', 'docs/REVIEW.md'];
const REVERT_SUBJECT = [/^Revert "/, /^revert(\(.*\))?!?:/i];
const FIX_SUBJECT = [/^(fix|hotfix|bugfix)(\(.*\))?!?:/i, /^fix(es|ed)?\b/i];

// Config that must not make "git log" run a program of the audited repository.
const SAFE_LOG = ['-c', 'log.showSignature=false', '-c', 'gpg.program=false', '-c', 'gpg.ssh.program=false', '-c', 'gpg.x509.program=false'];
const LOG_ARGS = [...SAFE_LOG, 'log', '--no-show-signature'];

// Config keys that mark a partial clone. Git lowercases section and variable names, so the remote
// name is the only part that keeps its case.
const PARTIAL_CLONE_KEY = /^(?:extensions\.partialclone|remote\..*\.(?:promisor|partialclonefilter))$/i;

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const anyMatch = (patterns, text) => patterns.some((p) => p.test(text));

export const isRevert = (subject) => anyMatch(REVERT_SUBJECT, subject);
export const isFix = (subject) => isRevert(subject) || anyMatch(FIX_SUBJECT, subject);

const unavailable = (reason, maxCommits) => ({
  available: false,
  reason,
  shallow: null,
  commits_read: null,
  max_commits: maxCommits,
  truncated: null,
  reverts: null,
  fixes: null,
  hot_files: null,
});

// Output of: log -z --format=%H%x00%s. Tokens come as hash, subject, hash, subject, ...
function parseSubjects(out) {
  const tokens = out.split('\0');
  const commits = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) commits.push({ hash: tokens[i], subject: tokens[i + 1] });
  return commits;
}

// Output of: log -z --name-only --format=%H. Tokens are hashes and file names. The hashes are
// known from the first call, in order, so a file name cannot be mistaken for the next commit.
// Git prints a newline between a header and its first file name; that newline is dropped.
function parseFiles(out, hashes) {
  const filesByHash = new Map();
  let next = 0;
  let current = null;
  let first = false;
  for (const token of out.split('\0')) {
    if (next < hashes.length && token === hashes[next]) {
      current = [];
      filesByHash.set(token, current);
      next += 1;
      first = true;
      continue;
    }
    if (current === null) continue;
    const name = first && token.startsWith('\n') ? token.slice(1) : token;
    first = false;
    if (name !== '') current.push(name);
  }
  return filesByHash;
}

function hotFiles(fixHashes, filesByHash) {
  const counts = new Map();
  for (const hash of fixHashes) {
    for (const path of new Set(filesByHash.get(hash) ?? [])) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]))
    .slice(0, HOT_FILES)
    .map(([path, fix_commits]) => ({ path, fix_commits }));
}

export function readHistory(root, { maxCommits = 2000, timeoutMs = 30000, git: runner = runGit, now = Date.now } = {}) {
  if (!Number.isInteger(maxCommits) || maxCommits < 1) throw new RangeError('maxCommits must be a positive integer');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be a positive number');
  const deadline = now() + timeoutMs;
  const git = (args) => {
    const left = deadline - now();
    return left > 0 ? runner(root, args, left) : null;
  };
  const timedOut = () => now() >= deadline;
  const gone = (reason) => unavailable(timedOut() ? 'git did not answer within ' + timeoutMs + ' ms' : reason, maxCommits);

  const inside = git(['rev-parse', '--is-inside-work-tree']);
  if (inside === null || inside.trim() !== 'true') return gone('not a git work tree, or git is not available');
  // The partial-clone guard comes before every command that reads an object (HEAD^{commit} does).
  // It lists the key names only, never the values (a remote URL can hold a credential), and it
  // fails closed: when git cannot list the config, the history is not read.
  const keys = git(['config', '--list', '--name-only', '-z']);
  if (keys === null) return gone('git could not list the repository config');
  if (keys.split('\0').some((key) => PARTIAL_CLONE_KEY.test(key))) {
    return gone('a partial clone: reading its history could fetch objects from the remote');
  }
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (head === null || head.trim() === '') return gone('the repository has no commits');
  const shallowOut = git(['rev-parse', '--is-shallow-repository']);
  const shallow = shallowOut === null ? null : shallowOut.trim() === 'true';

  // A pathspec turns on history simplification and drops empty commits and side-branch commits,
  // so use one only when root is a subdirectory, and then with the full history.
  const prefix = git(['rev-parse', '--show-prefix']);
  const range = ['--no-merges', '-n', String(maxCommits + 1), head.trim(), ...(prefix !== null && prefix.trim() !== '' ? ['--full-history', '--', '.'] : [])];
  const subjectsOut = git([...LOG_ARGS, '-z', '--format=%H%x00%s', ...range]);
  if (subjectsOut === null) return gone('git log failed');
  const all = parseSubjects(subjectsOut);
  const commits = all.slice(0, maxCommits);
  const fixHashes = commits.filter((c) => isFix(c.subject)).map((c) => c.hash);

  let hot = [];
  if (fixHashes.length > 0) {
    const filesOut = git([...LOG_ARGS, '-z', '--name-only', '--relative', '--format=%H', ...range]);
    if (filesOut === null) return gone('git log failed');
    hot = hotFiles(fixHashes, parseFiles(filesOut, all.map((c) => c.hash)));
  }
  return {
    available: true,
    reason: null,
    shallow,
    commits_read: commits.length,
    max_commits: maxCommits,
    truncated: all.length > maxCommits,
    reverts: commits.filter((c) => isRevert(c.subject)).length,
    fixes: fixHashes.length,
    hot_files: hot,
  };
}

export function reviewGuide(root, files) {
  const path = REVIEW_GUIDES.find((p) => files.includes(p));
  if (!path) return null;
  const { text, skipped } = readCapped(root, path);
  if (text === null) return { path, classes: [], skipped };
  const counts = new Map();
  for (const m of text.matchAll(/\(class:\s*([a-z0-9][a-z0-9-]*)\)/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  const classes = [...counts.entries()]
    .map(([cls, bullets]) => ({ class: cls, bullets }))
    .sort((a, b) => b.bullets - a.bullets || byCodeUnit(a.class, b.class));
  return { path, classes };
}
