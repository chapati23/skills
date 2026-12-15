#!/usr/bin/env node
// factory-audit: a read-only report of where a repository's machine checks are named, and of the
// feedback loops around them. It reads the repository tree. It never executes anything from the
// audited repository, and it writes no file: the report goes to stdout.
//
//   node audit.mjs [--repo-dir DIR] [--format json|md] [--json] [--max-commits N]
//                  [--no-history] [--help]
//
//   --repo-dir DIR     the repository to audit (default: the current directory)
//   --format json|md   json (default) or a Markdown report, on stdout
//   --json             the same as --format json
//   --max-commits N    read at most N non-merge commits of history (default 2000)
//   --no-history       skip the git history signals
//
// The script reports facts it can read exactly: whether a tool is named on a "run:" or "uses:"
// line of a GitHub workflow file, whether it is named in a local task source, whether it is only
// configured, and the "on:" events of each workflow. It follows no reference (not "npm run x",
// not "make x", not a script path). The agent confirms the wiring (SKILL.md).
//
// Exit codes: 0 ok. 2 bad usage, or the report is incomplete because the scan hit its file limit
// or a workflow, task source or config file that a check needs was too large or unreadable (the
// report is still printed, and absent checks read "unknown"). 3 the directory does not exist or
// is not a directory. 1 any other failure.
//
// Languages (audit().languages), from the file list. A language counts when the repository has
// one of its manifests, or at least MIN_SOURCE_FILES (3) of its source files, so that one helper
// script or one asset file does not add a language and its gaps. Paths under a directory named
// fixture, fixtures, testdata, __fixtures__, vendor or node_modules, under evals/<name>/cases,
// evals/<name>/keys or assets/templates count for nothing here or in any check
// (catalogue.mjs, isIgnoredPath).
//   typescript  manifest: package.json or tsconfig*.json. Source: .ts .tsx .mts .cts .js .jsx .mjs .cjs
//   python      manifest: pyproject.toml, setup.py or requirements*.txt. Source: .py
//   rust        manifest: Cargo.toml. Source: .rs
//   shell       no manifest. Source: .sh .bash
// ci-setup's detectShape is not used: it ignores a language that has only source files once any
// language has a manifest, and it has no shell or JavaScript rule.
//
// The file list comes from listFiles in ci-setup/scripts/lib/signals.mjs, sorted by code unit.
// The report has no timestamp, no absolute path and no line of text from the audited repository,
// so the same tree gives the same bytes, except when the suppression count meets its time limit.
// Paths in the report pass cleanText.
//
// suppressions counts the comments that silence a linter, a type checker or the compiler, per file
// and per kind, and the overlap with history.hot_files (lib/suppressions.mjs). It reads at most
// 20000 source files within 20 seconds. A file that it could not scan makes the block incomplete
// and adds a "Not read" line; it does not change a check status or the exit code.
// rule_paths lists the lines of the rule files where a named repository path or package script
// does not exist (lib/rule-paths.mjs): the rule file and line only, never the name. It checks
// the rule files that the agent-rules evidence lists (at most ten) and the review guide;
// files_omitted counts the rule files beyond that limit.
//
// repo.github is OWNER/REPO of the "origin" remote when its URL (the first one, which git fetches
// from, when it has several) is a github.com URL and the
// directory is the top level of a git work tree, else null. The URL is read through runGit (the
// same config protections as the history) and parsed with one strict pattern; the URL itself never
// reaches the report, because it can hold a credential. scripts/remote.mjs reads GitHub with it.

import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKIP_DIRS, listFiles, runGit } from '../../ci-setup/scripts/lib/signals.mjs';
import { GROUPS, IGNORED_TEXT, LANGUAGES, isIgnoredPath } from './lib/catalogue.mjs';
import { collectDeps } from './lib/deps.mjs';
import { STATUSES, baselineGaps, cleanText, evaluate } from './lib/evaluate.mjs';
import { REVIEW_GUIDES, readHistory, reviewGuide } from './lib/history.mjs';
import { renderMarkdown } from './lib/render.mjs';
import { checkRulePaths } from './lib/rule-paths.mjs';
import { collectSources } from './lib/sources.mjs';
import { countSuppressions } from './lib/suppressions.mjs';

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2, NO_DIR: 3 };
export const DEFAULT_MAX_COMMITS = 2000;
export const MIN_SOURCE_FILES = 3;

const HELP = [
  'usage: audit.mjs [--repo-dir DIR] [--format json|md] [--json]',
  '                 [--max-commits N] [--no-history] [--help]',
].join('\n');

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isProjectPath = (path) => !isIgnoredPath(path);
const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
const extOf = (path) => {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

const MANIFESTS = {
  typescript: (p) => /^(?:package|tsconfig[^/]*)\.json$/.test(baseName(p)),
  python: (p) => ['pyproject.toml', 'setup.py'].includes(baseName(p)) || /^requirements[^/]*\.txt$/.test(baseName(p)),
  rust: (p) => baseName(p) === 'Cargo.toml',
  shell: () => false,
};
const SOURCES = {
  typescript: (p) => ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].includes(extOf(p)),
  python: (p) => extOf(p) === 'py',
  rust: (p) => extOf(p) === 'rs',
  shell: (p) => ['sh', 'bash'].includes(extOf(p)),
};

// Languages of the project files, in the order of LANGUAGES.
export function detectLanguages(files) {
  const project = files.filter(isProjectPath);
  return LANGUAGES.filter((lang) => project.some(MANIFESTS[lang]) || project.filter(SOURCES[lang]).length >= MIN_SOURCE_FILES);
}

// A github.com remote URL in one of three forms: https://[user@]github.com/OWNER/REPO,
// ssh://git@github.com/OWNER/REPO or git@github.com:OWNER/REPO, each with an optional ".git" and
// an optional trailing slash. Returns "OWNER/REPO" or null.
const GITHUB_URL = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;

export function parseGithubUrl(url) {
  const m = GITHUB_URL.exec(String(url).trim());
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return m[1] + '/' + m[2];
}

const GITHUB_TIMEOUT_MS = 10000;

export function githubRepo(root, { git = runGit } = {}) {
  const prefix = git(root, ['rev-parse', '--show-prefix'], GITHUB_TIMEOUT_MS);
  if (prefix === null || prefix.trim() !== '') return null;
  // A remote can hold several URLs; git fetches from the first one, so use the first.
  const urls = git(root, ['config', '--get-all', 'remote.origin.url'], GITHUB_TIMEOUT_MS);
  const first = urls === null ? '' : urls.split('\n').find((u) => u.trim() !== '') ?? '';
  return first === '' ? null : parseGithubUrl(first);
}

const statusKey = (status) => status.replace(/-/g, '_');

function summarize(checks) {
  const summary = Object.fromEntries(STATUSES.map((s) => [statusKey(s), 0]));
  for (const check of checks) summary[statusKey(check.status)] += 1;
  return summary;
}

function unique(list) {
  return [...new Set(list)];
}

// What the audit did not read. The first six lines are always there.
function notRead({ sources, tree, ignored }) {
  const out = [
    'GitHub settings: branch protection and required checks',
    'CI run history, durations and flake rates',
    'deployment strategy (canary releases)',
    'what a workflow line reaches: task runners, scripts and actions are not followed',
    ignored + ' files under ' + IGNORED_TEXT,
    'directories named ' + SKIP_DIRS.join(', ') + ' (not scanned)',
  ];
  if (sources.other_ci.length > 0) out.push('CI systems other than GitHub Actions: ' + sources.other_ci.map((p) => cleanText(p)).join(', '));
  if (tree.truncated) out.push('files beyond the scan limit of ' + tree.limit + ' (' + tree.source + ' scan)');
  return out;
}

// The paths in the history block come from "git log" and from the file list. They pass cleanText
// like every other path in the report; a path that a fix commit touched need not exist any more.
function historySection(root, files, { maxCommits, history }) {
  if (!history) return { available: false, reason: 'not requested' };
  const read = readHistory(root, { maxCommits });
  const guide = reviewGuide(root, files);
  return {
    ...read,
    hot_files: read.hot_files === null ? null : read.hot_files.map((f) => ({ path: cleanText(f.path), fix_commits: f.fix_commits })),
    review_guide: guide === null ? null : { ...guide, path: cleanText(guide.path) },
  };
}

// The report for a file listing: { files, truncated, source, limit }. Exported so that a test can
// pass the same files in another order.
export function buildReport({ root, tree, maxCommits = DEFAULT_MAX_COMMITS, history = true, suppressionOptions = {} }) {
  const files = [...tree.files].sort(byCode).filter(isProjectPath);
  const languages = detectLanguages(files);
  const sources = collectSources(root, files);
  const deps = collectDeps(root, files);
  const warnings = [...sources.warnings, ...deps.warnings];
  const unread = [];
  const checks = evaluate({ root, files, languages, sources, deps, truncated: tree.truncated, warnings, unread });
  const historyBlock = historySection(root, files, { maxCommits, history });
  const suppressions = suppressionSection(root, files, { hotFiles: history ? historyBlock.hot_files : null, truncated: tree.truncated, ...suppressionOptions });
  const notReadLines = notRead({ sources, tree, ignored: tree.files.length - files.length });
  if (!suppressions.complete) notReadLines.push(suppressionGap(suppressions, tree));
  const rulePaths = rulePathSection(root, files, checks);
  if (rulePaths.not_read.some((n) => /time limit/.test(n.reason))) notReadLines.push('names in rule files after the time limit of the rule-path check');
  return {
    schema: 3,
    tool: 'factory-audit',
    repo: { files_scanned: tree.files.length, source: tree.source, truncated: tree.truncated, unread: unread.map((p) => cleanText(p)), github: githubRepo(root) },
    languages,
    workflows: sources.workflows.map((w) => ({ path: cleanText(w.path), events: w.events })),
    other_ci: sources.other_ci.map((p) => cleanText(p)),
    coverage: {
      not_read: notReadLines,
      warnings: unique(warnings.map((w) => cleanText(w))),
    },
    summary: summarize(checks),
    groups: GROUPS.map((g) => ({ id: g.id, title: g.title, checks: checks.filter((c) => c.group === g.id) })),
    gaps: baselineGaps(checks),
    history: historyBlock,
    suppressions,
    rule_paths: rulePaths,
  };
}

// The suppression comments of the source files (lib/suppressions.mjs). Paths pass cleanText.
function suppressionSection(root, files, options) {
  const s = countSuppressions(root, files, options);
  return {
    ...s,
    top_files: s.top_files.map((f) => ({ ...f, path: cleanText(f.path) })),
    hot_overlap: s.hot_overlap === null ? null : s.hot_overlap.map((f) => ({ ...f, path: cleanText(f.path) })),
  };
}

// The "Not read" line of a suppression count that did not cover every source file.
function suppressionGap(s, tree) {
  const n = s.not_scanned;
  const parts = [];
  if (n.too_large > 0) parts.push(n.too_large + ' too large');
  if (n.unreadable > 0) parts.push(n.unreadable + ' unreadable');
  if (n.over_limit > 0) parts.push(n.over_limit + ' over the limit of source files');
  if (n.after_deadline > 0) parts.push(n.after_deadline + ' after the time limit');
  if (tree.truncated) parts.push('files beyond the scan limit');
  return 'suppression comments in some source files: ' + parts.join(', ') + ' (the counts are a floor)';
}

// The rule files of the agent-rules check (its evidence files, nearest the root first), then the
// review guide, checked for names that do not exist (lib/rule-paths.mjs).
function rulePathSection(root, files, checks) {
  const rules = checks.find((c) => c.id === 'agent-rules');
  const ruleFiles = (rules?.evidence ?? []).filter((e) => e.kind === 'file').map((e) => e.path).filter((p) => files.includes(p));
  const guide = REVIEW_GUIDES.find((p) => files.includes(p));
  const r = checkRulePaths(root, guide === undefined ? ruleFiles : [...ruleFiles, guide], files);
  return {
    ...r,
    // Rule files that the agent-rules evidence did not list (its limit), and so were not checked.
    files_omitted: rules?.evidence_omitted ?? 0,
    missing: r.missing.map((m) => ({ ...m, path: cleanText(m.path) })),
    not_read: r.not_read.map((m) => ({ path: cleanText(m.path), reason: cleanText(m.reason) })),
  };
}

export function audit({ repoDir, maxCommits = DEFAULT_MAX_COMMITS, history = true, scan = {} }) {
  const root = resolve(repoDir);
  return buildReport({ root, tree: listFiles(root, scan), maxCommits, history });
}

// ---------------------------------------------------------------------------------------------
// CLI

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

const TAKES_VALUE = ['--repo-dir', '--format', '--max-commits'];
const FLAGS = ['--json', '--no-history', '--help'];

export function parseArgs(argv) {
  const opts = { repoDir: '.', format: null, maxCommits: DEFAULT_MAX_COMMITS, history: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (TAKES_VALUE.includes(arg)) {
      i += 1;
      if (i >= argv.length) throw usageError(arg + ' needs a value');
      const value = argv[i];
      if (arg === '--repo-dir') opts.repoDir = value;
      else if (arg === '--format') opts.format = setFormat(opts.format, value);
      else opts.maxCommits = parseMaxCommits(value);
    } else if (FLAGS.includes(arg)) {
      if (arg === '--json') opts.format = setFormat(opts.format, 'json');
      else if (arg === '--no-history') opts.history = false;
      else opts.help = true;
    } else {
      throw usageError('unknown argument: ' + arg);
    }
  }
  return { ...opts, format: opts.format ?? 'json' };
}

function setFormat(current, value) {
  if (value !== 'json' && value !== 'md') throw usageError('--format must be json or md');
  if (current !== null && current !== value) throw usageError('conflicting output formats: ' + current + ' and ' + value);
  return value;
}

function parseMaxCommits(value) {
  if (!/^[1-9][0-9]{0,8}$/.test(value)) throw usageError('--max-commits needs a positive integer');
  return Number(value);
}

function render(report, format) {
  return format === 'md' ? renderMarkdown(report) : JSON.stringify(report, null, 2) + '\n';
}

export function main(argv, { scan, stdout = process.stdout, stderr = process.stderr } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr.write('factory-audit: ' + err.message + '\n' + HELP + '\n');
    return EXIT.USAGE;
  }
  if (opts.help) {
    stdout.write(HELP + '\n');
    return EXIT.OK;
  }
  let repoReal;
  try {
    if (!statSync(opts.repoDir).isDirectory()) throw new Error('not a directory');
    repoReal = realpathSync.native(opts.repoDir);
  } catch {
    stderr.write('factory-audit: ' + opts.repoDir + ' does not exist or is not a directory\n');
    return EXIT.NO_DIR;
  }
  try {
    const report = audit({ repoDir: repoReal, maxCommits: opts.maxCommits, history: opts.history, scan });
    stdout.write(render(report, opts.format));
    if (report.repo.truncated) {
      stderr.write('factory-audit: the scan stopped at its file limit; absent checks read "unknown"\n');
      return EXIT.USAGE;
    }
    if (report.repo.unread.length > 0) {
      stderr.write('factory-audit: ' + report.repo.unread.length + ' file(s) could not be read (' + report.repo.unread.slice(0, 5).join(', ')
        + (report.repo.unread.length > 5 ? ', and more' : '') + '); absent checks read "unknown"\n');
      return EXIT.USAGE;
    }
    return EXIT.OK;
  } catch (err) {
    stderr.write('factory-audit: ' + err.message + '\n');
    return EXIT.FAIL;
  }
}

// Compare real paths: a skill runs through a symlinked directory.
function isMain() {
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
