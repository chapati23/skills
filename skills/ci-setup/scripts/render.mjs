#!/usr/bin/env node
// Renders the CI files for a target repo. Terms follow ci-setup/CONTEXT.md.
//
//   node render.mjs spec   --discovery d.json [--declared typescript,docs]
//   node render.mjs render --discovery d.json --versions v.json --out DIR [--repo-dir DIR]
//                          [--now ISO] [--pinning lockfile|sha] [--owner LOGIN] [--agent LOGIN]
//                          [--declared typescript,docs] [--skill-version X.Y.Z] [--json]
//
// `render` writes every file under DIR (repo paths), the manifest DIR/.github/ci-setup.json and
// DIR/.ci-setup-render-report.json (not for the target repo). DIR is emptied first; render
// refuses a DIR that holds --repo-dir or that holds files but no render report. The report's
// `written` lists every repo path render wrote, so the copy step takes only those. A seeded file
// that already exists in --repo-dir (or under an alternative name, such as biome.jsonc) is not
// written; the report lists it under skipped_existing. AGENTS.md gets the "Build and test
// commands" section between its markers; CLAUDE.md gets `@AGENTS.md` when it lacks it. An
// existing CODEOWNERS (the first of .github/, the root and docs/, as GitHub reads them) gets the
// protected-path rules as a `# ci-setup:start` / `# ci-setup:end` block at its end; the report
// lists it under merged_existing. `dev_dependencies` lists the tools the tasks call that package.json
// (Python: uv.lock) lacks; a Rust repo gets its tools from mise.toml and lists none.
// `dormant_stack` is true for an empty repo with a Declared TypeScript, Python or Rust stack and no
// root package.json, pyproject.toml or Cargo.toml; `dev_dependencies` is then empty, so setup
// creates none of them, and `dormant_dev_tools` lists the dev tools with the versions that the
// user adds with the manifest.
// Exit codes: 0 ok, 1 failed (invariant errors), 2 incomplete (bad usage or input, or an
// organization-owned repo without --owner), 3 precondition not met (discovery stopped,
// unsupported shape, no Declared stack, or a Rust repo whose rust-version or edition needs a
// newer Rust than the 14-day rule admits).

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeownersMatcher } from '../assets/ci/classify.mjs';
import { EXIT, JOBS, MANIFEST_PATH, OWNED_WORKFLOWS } from './lib/constants.mjs';
import { checkInvariants } from './lib/invariants.mjs';
import { ownedHash } from './lib/owned-hash.mjs';
import {
  buildManifest, CODEOWNERS_END, CODEOWNERS_LOCATIONS, CODEOWNERS_START, findTokens, isCopiedAsset,
  keptClassifierDocDecision, MARKDOWNLINT_MIN_VERSION, PreconditionError,
  mergeAgentsMd, mergeClaudeMd, mergeCodeowners, renderRepoFiles, requiredKeys as fileKeys,
  resolveStack, stackTasks, stripCodeownersBlock, unavailableFeatures,
} from './lib/render-files.mjs';
import { renderWorkflows, requiredKeys as workflowKeys } from './lib/render-workflows.mjs';

export const REPORT_PATH = '.ci-setup-render-report.json';
const USAGE = `usage:
  render.mjs spec   --discovery FILE [--declared a,b]
  render.mjs render --discovery FILE --versions FILE --out DIR [--repo-dir DIR] [--now ISO]
                    [--pinning lockfile|sha] [--owner LOGIN] [--agent LOGIN]
                    [--declared a,b] [--skill-version X.Y.Z] [--json]`;

const VALUE_FLAGS = new Set(['discovery', 'versions', 'out', 'repo-dir', 'now', 'pinning', 'owner',
  'agent', 'declared', 'skill-version']);
const BOOL_FLAGS = new Set(['json', 'help']);

class UsageError extends Error {}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const args = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument ${a}`);
    const [name, inline] = a.slice(2).split(/=(.*)/s);
    if (BOOL_FLAGS.has(name)) { args[name] = true; continue; }
    if (!VALUE_FLAGS.has(name)) throw new UsageError(`unknown flag --${name}`);
    const value = inline ?? rest[++i];
    if (value === undefined) throw new UsageError(`--${name} needs a value`);
    args[name] = value;
  }
  return args;
}

// Unit tests replace the workflow renderer and the invariant checker through `deps`.
function loadDeps(deps = {}) {
  return { renderWorkflows, workflowKeys, checkInvariants, ...deps };
}

function readJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (err) {
    throw new UsageError(`cannot read ${label} ${path}: ${err.message}`);
  }
}

function skillVersionDefault() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const text = readFileSync(join(here, '..', 'SKILL.md'), 'utf8');
    return text.match(/^\s*version:\s*["']?([0-9][^"'\s]*)/m)?.[1] ?? '0.0.0';
  } catch { return '0.0.0'; }
}

function declaredFrom(args, discovery) {
  if (args.declared !== undefined) return args.declared.split(',').map((s) => s.trim()).filter(Boolean);
  return discovery.declared_stack ?? [];
}

// Returns a message when discovery says the skill must not render, else null.
export function precondition(discovery, declared) {
  if (discovery.stop) return `discovery stopped: ${discovery.stop.code}: ${discovery.stop.message ?? ''}`.trim();
  if (discovery.supported === false) return `unsupported: ${discovery.unsupported_reason ?? discovery.shape}`;
  try { resolveStack(discovery, declared); } catch (err) { return err.message; }
  return null;
}

// The repo's package.json, null when it has none. Unreadable JSON is bad input.
function readPackageJson(repoDir) {
  const path = join(repoDir, 'package.json');
  if (!existsSync(path)) return null;
  return readJson(path, 'package.json');
}

// The repo's pyproject.toml text, null when it has none.
function readPyproject(repoDir) {
  return readIfExists(join(repoDir, 'pyproject.toml'));
}

function buildOptions(args, discovery, declared, repoDir) {
  let existing = [];
  try { existing = readdirSync(repoDir); } catch { existing = []; }
  return {
    package_json: readPackageJson(repoDir),
    pyproject_toml: readPyproject(repoDir),
    uv_lock: readIfExists(join(repoDir, 'uv.lock')),
    cargo_toml: readIfExists(join(repoDir, 'Cargo.toml')),
    now: args.now ?? new Date().toISOString(),
    pinning: args.pinning ?? 'lockfile',
    owner_login: args.owner ?? discovery.repo?.owner ?? null,
    agent_login: args.agent ?? discovery.agent_account?.login ?? null,
    skill_version: args['skill-version'] ?? skillVersionDefault(),
    declared_stack: declared,
    existing_paths: existing,
  };
}

// The manifest value for a hash-owned workflow: ownedHash ignores `uses:` refs, so a
// Dependabot action bump keeps the file owned.
export function sha256(text) {
  return `sha256:${ownedHash(text)}`;
}

// Sorted owner/repo list from the `uses:` lines of the rendered workflows.
export function actionsUsed(workflowFiles) {
  const set = new Set();
  for (const text of workflowFiles.values()) {
    for (const m of text.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^@\s"'#]+)@/gm)) {
      const ref = m[1];
      if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
      set.add(ref.split('/').slice(0, 2).join('/'));
    }
  }
  return [...set].sort();
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

// Other names under which a tool reads the same config. When one exists, the seeded file is
// skipped like an existing file and a needs_review decision names it. CODEOWNERS is not here:
// planCodeowners merges the protected-path rules into the file GitHub uses.
export const ALTERNATIVE_NAMES = {
  'biome.json': ['biome.jsonc'],
  'ruff.toml': ['.ruff.toml'],
  // cargo-deny finds each of these by itself (render-files.mjs skips the seed when discover saw one).
  'deny.toml': ['.deny.toml', '.cargo/deny.toml', '.config/deny.toml'],
  '.github/dependabot.yml': ['.github/dependabot.yaml'],
  '.markdownlint-cli2.yaml': ['.markdownlint-cli2.jsonc', '.markdownlint-cli2.cjs', '.markdownlint-cli2.mjs',
    '.markdownlint.json', '.markdownlint.jsonc', '.markdownlint.yaml', '.markdownlint.yml',
    '.markdownlint.cjs', '.markdownlint.mjs'],
};

const ALTERNATIVE_ADVICE = {
  '.markdownlint-cli2.yaml': 'set gitignore: true (the generated lint-docs task lists tracked files that .gitignore matches) and turn off MD013 and MD041 there, or the seeded AGENTS.md fails lint-docs',
};

// The CODEOWNERS file GitHub uses: the first of CODEOWNERS_LOCATIONS that exists. Returns null
// when none exists. `regular` is false for a symlink or another non-file entry.
export function findCodeowners(repoDir) {
  for (const path of CODEOWNERS_LOCATIONS) {
    let st;
    try { st = lstatSync(join(repoDir, path)); } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') continue;
      throw err;
    }
    return { path, regular: st.isFile() };
  }
  return null;
}

// The rules of a CODEOWNERS text: [{ line, pattern, text }] for each non-comment line.
function codeownersRules(text) {
  const rules = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.replace(/\r$/, '').trim();
    if (!t || t.startsWith('#')) return;
    rules.push({ line: i + 1, pattern: t.split(/\s+/)[0], text: t });
  });
  return rules;
}

// A concrete path that a protected-path pattern matches, used to test an earlier rule.
function samplePath(pattern) {
  let p = pattern.replace(/^\//, '');
  if (p.endsWith('/')) p += 'x';
  return p.replace(/\*/g, '');
}

// Earlier rules of an existing CODEOWNERS file that match a protected path. The ci-setup block
// comes last and wins, so these rules no longer apply to those paths.
export function overriddenRules(existingRest, rendered, repoPaths) {
  const samples = [...new Set([...codeownersRules(rendered).map((r) => samplePath(r.pattern)), ...repoPaths])];
  const out = [];
  for (const rule of codeownersRules(existingRest)) {
    const match = codeownersMatcher(rule.pattern);
    const hits = samples.filter((s) => match(s));
    if (hits.length) out.push({ ...rule, examples: hits.slice(0, 3) });
  }
  return out;
}

// Writes the protected-path rules into the CODEOWNERS file GitHub uses (Z1). Without one, it
// writes .github/CODEOWNERS. With one, it appends the ci-setup block to that file.
function planCodeowners(content, repoDir, repoPaths, plan) {
  const found = findCodeowners(repoDir);
  if (!found) { plan.write.set('.github/CODEOWNERS', content); return '.github/CODEOWNERS'; }
  if (!found.regular) {
    plan.skipped.push(found.path);
    plan.decisions.push({ key: found.path, value: `not written: ${found.path} is a symlink or not a regular file, and GitHub reads it before any other CODEOWNERS; replace it with a regular file, or add the protected paths of .github/ci-setup.json (protected_paths) for the owner at the end of the file it points to`, source: 'detected', needs_review: true });
    return found.path;
  }
  const existing = readFileSync(join(repoDir, found.path), 'utf8');
  plan.write.set(found.path, mergeCodeowners(existing, content));
  plan.merged.push(found.path);
  const overrides = overriddenRules(stripCodeownersBlock(existing), content, repoPaths);
  const list = overrides.map((r) => `line ${r.line} \`${r.text}\` (for example ${r.examples.join(', ')})`).join('; ');
  const effect = overrides.length
    ? `last match wins, so the block overrides these earlier rules for the protected paths: ${list}`
    : 'no earlier rule matches a protected path';
  plan.decisions.push({ key: found.path, value: `appended the ci-setup block (${CODEOWNERS_START} to ${CODEOWNERS_END}) with the protected paths for the owner at the end of the existing ${found.path}, the file GitHub uses; the rest of the file is unchanged; ${effect}`, source: 'detected', needs_review: true });
  return found.path;
}

// Decides which repo files to write, given what --repo-dir already holds. `codeowners_path` is
// the CODEOWNERS path the plan uses in place of .github/CODEOWNERS.
export function planRepoFiles(repoFiles, agentsSection, repoDir) {
  const write = new Map();
  const skipped = [];
  const merged = [];
  const decisions = [];
  const plan = { write, skipped, merged, decisions };
  let codeownersPath = null;
  for (const [path, content] of repoFiles) {
    if (path === '.github/CODEOWNERS') {
      codeownersPath = planCodeowners(content, repoDir, [...repoFiles.keys()], plan);
      continue;
    }
    const alt = (ALTERNATIVE_NAMES[path] ?? []).find((a) => existsSync(join(repoDir, a)));
    if (alt) {
      skipped.push(path);
      const advice = ALTERNATIVE_ADVICE[path] ? `; ${ALTERNATIVE_ADVICE[path]}` : '';
      decisions.push({ key: path, value: `not written: the repo has ${alt}, which the tool reads instead${advice}`, source: 'detected', needs_review: true });
      continue;
    }
    const existing = readIfExists(join(repoDir, path));
    if (path === 'AGENTS.md') {
      write.set(path, mergeAgentsMd(existing, agentsSection));
      if (existing != null) merged.push(path);
    } else if (path === 'CLAUDE.md') {
      const next = mergeClaudeMd(existing);
      if (next == null) skipped.push(path);
      else { write.set(path, next); if (existing != null) merged.push(path); }
    } else if (existing != null) {
      skipped.push(path);
    } else {
      write.set(path, content);
    }
  }
  return { write, skipped: skipped.sort(), merged: merged.sort(), decisions, codeowners_path: codeownersPath };
}

// Paths the generated tasks and agents write that never belong in a commit. The bootstrap
// .gitignore (assets/api/bootstrap.json) lists them; an existing .gitignore that lacks one gets
// a needs_review decision, because classify.mjs --local counts untracked files as changes.
export const GITIGNORE_ENTRIES = ['reports/', 'test-results/', 'playwright-report/', '.claude/worktrees/'];
// The Playwright outputs of the e2e job. A shape without that job does not ask for them.
export const PLAYWRIGHT_GITIGNORE_ENTRIES = ['test-results/', 'playwright-report/'];
// The Python shape adds the files that a test run or an editable install writes: bytecode
// (the Classifier counts it as code, because Python can import it), packaging metadata and
// coverage data.
export const PYTHON_GITIGNORE_ENTRIES = ['__pycache__/', '*.pyc', '*.egg-info/', '.coverage', 'htmlcov/'];

// The Rust shape adds Cargo's build directory. The Classifier counts target/ as code, because a
// committed build artefact is a change to check.
export const RUST_GITIGNORE_ENTRIES = ['target/'];

export function gitignoreEntries(stack) {
  const hasE2eJob = Object.values(JOBS[stack] ?? {}).some((ids) => ids.includes('e2e'));
  const entries = hasE2eJob ? GITIGNORE_ENTRIES : GITIGNORE_ENTRIES.filter((e) => !PLAYWRIGHT_GITIGNORE_ENTRIES.includes(e));
  if (stack === 'python') return [...entries, ...PYTHON_GITIGNORE_ENTRIES];
  if (stack === 'rust') return [...entries, ...RUST_GITIGNORE_ENTRIES];
  return entries;
}

// Lines that cover an entry under another common spelling (GitHub's Python template writes
// *.py[cod]).
const GITIGNORE_ALIASES = { '*.pyc': [/^\*\.py\[[a-z]*c[a-z]*\]$/] };

// The entries that a .gitignore text does not list (default: GITIGNORE_ENTRIES). A line matches
// with or without a leading `/`, a trailing `/` or a trailing `/**`. Negations are not read.
export function missingGitignoreEntries(text, entries = GITIGNORE_ENTRIES) {
  const norm = (s) => s.trim().replace(/^\//, '').replace(/\/\*\*$/, '').replace(/\/$/, '');
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#')).map(norm);
  const have = new Set(lines);
  return entries.filter((e) => !have.has(norm(e)) && !(GITIGNORE_ALIASES[e] ?? []).some((re) => lines.some((l) => re.test(l))));
}

// Task names that an existing mise.toml does not define.
export function missingMiseTasks(text, tasks) {
  const defined = new Set();
  for (const m of text.matchAll(/^\s*\[tasks\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_:-]+))\]/gm)) {
    defined.add(m[1] ?? m[2] ?? m[3]);
  }
  return tasks.filter((t) => !defined.has(t));
}

function tokenErrors(files) {
  const errors = [];
  for (const [path, text] of files) {
    if (isCopiedAsset(path)) continue;
    for (const token of findTokens(text)) {
      errors.push({ rule: 'no-placeholder', file: path, message: `unreplaced placeholder ${token}` });
    }
  }
  return errors;
}

// A path inside (or equal to) dir.
function within(dir, path) {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// Checks --out before anything is written: it must not hold the repo, and a non-empty
// directory must be an earlier render output (it holds the render report).
function checkOutDir(outDir, repoDir) {
  if (within(outDir, repoDir)) throw new UsageError(`--out ${outDir} equals or contains --repo-dir ${repoDir}`);
  let entries = [];
  try { entries = readdirSync(outDir); } catch (err) {
    if (err.code === 'ENOENT') return;
    throw new UsageError(`cannot read --out ${outDir}: ${err.message}`);
  }
  if (entries.length && !entries.includes(REPORT_PATH)) {
    throw new UsageError(`--out ${outDir} holds files but no ${REPORT_PATH}; pass an empty or new directory`);
  }
}

// Removes the files of an earlier run, so the copy step never takes a stale staged file.
function resetOutDir(outDir) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}

function writeTree(outDir, files) {
  for (const [path, content] of files) {
    const target = join(outDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

export async function runRender(args, deps, io) {
  for (const f of ['discovery', 'versions', 'out']) if (!args[f]) throw new UsageError(`render needs --${f}`);
  const discovery = readJson(args.discovery, 'discovery');
  const versions = readJson(args.versions, 'versions');
  const declared = declaredFrom(args, discovery);
  const stop = precondition(discovery, declared);
  if (stop) { io.err(`render: ${stop}`); return EXIT.PRECONDITION; }
  if (!['lockfile', 'sha'].includes(args.pinning ?? 'lockfile')) throw new UsageError(`--pinning must be lockfile or sha`);
  const repoDir = resolve(args['repo-dir'] ?? '.');
  const outDir = resolve(args.out);
  if (discovery.repo?.owner_type === 'Organization' && !args.owner) {
    throw new UsageError(`${discovery.repo.full_name ?? discovery.repo.owner} belongs to the organization ${discovery.repo.owner}; pass --owner LOGIN (the person who approves protected paths), because CODEOWNERS needs a person`);
  }
  checkOutDir(outDir, repoDir);
  const options = buildOptions(args, discovery, declared, repoDir);
  if (deps.assetsDir) options.assets_dir = deps.assetsDir; // tests inject a fixture asset tree

  const wf = deps.renderWorkflows({ discovery, versions, options });
  const rf = renderRepoFiles({ discovery, versions, options });
  const plan = planRepoFiles(rf.files, rf.agents_section, repoDir);
  const decisions = [...rf.decisions, ...plan.decisions];
  // A kept classify.json gets no doc_markdown pattern; the decision names what to add by hand.
  const docMd = rf.stack === 'rust' ? discovery.facts?.rust?.doc_markdown ?? [] : [];
  if (docMd.length && plan.skipped.includes('.github/ci/classify.json')) {
    const kept = keptClassifierDocDecision(docMd, readFileSync(join(repoDir, '.github/ci/classify.json'), 'utf8'));
    const i = decisions.findIndex((d) => d.key === 'doc_markdown');
    if (i >= 0) decisions[i] = kept;
    else decisions.push(kept);
  }
  if (plan.skipped.includes('mise.toml')) {
    const missing = missingMiseTasks(readFileSync(join(repoDir, 'mise.toml'), 'utf8'), stackTasks(rf.stack));
    decisions.push({ key: 'mise.toml', value: missing.length ? `kept the existing mise.toml; it lacks the tasks ${missing.join(', ')}` : 'kept the existing mise.toml; it defines every task', source: 'detected', needs_review: missing.length > 0 });
  }
  if (plan.skipped.includes('mise.toml') && plan.write.has('.markdownlint-cli2.yaml')) {
    decisions.push({ key: 'mise.toml lint-docs', value: `kept the existing mise.toml with the seeded .markdownlint-cli2.yaml; the repo's own markdownlint-cli2 pin and lint-docs task stay in force, so render checked neither the ${MARKDOWNLINT_MIN_VERSION} version floor nor the git-based file selection; check the pin and the task by hand: the prompt override needs markdownlint-cli2 ${MARKDOWNLINT_MIN_VERSION} or later, and only the generated task lints a symlinked directory once`, source: 'detected', needs_review: true });
  }
  const gitignore = readIfExists(join(repoDir, '.gitignore'));
  const ignoreMissing = gitignore == null ? [] : missingGitignoreEntries(gitignore, gitignoreEntries(rf.stack));
  if (ignoreMissing.length) {
    decisions.push({ key: '.gitignore', value: `the existing .gitignore lacks ${ignoreMissing.join(', ')}; add them, or the local Gate counts these generated files as changed paths and an agent can commit them`, source: 'detected', needs_review: true });
  }

  const ownedFiles = {};
  for (const [path, content] of wf.files) if (OWNED_WORKFLOWS.includes(path)) ownedFiles[path] = sha256(content);
  const seeded = [...rf.files.keys()].map((p) => (p === '.github/CODEOWNERS' && plan.codeowners_path ? plan.codeowners_path : p));
  for (const path of wf.files.keys()) if (!OWNED_WORKFLOWS.includes(path)) seeded.push(path);
  const unproven = wf.jobs?.unproven ?? [];
  const manifest = buildManifest({ discovery, options, stack: rf.stack, ownedFiles, seededFiles: seeded, unprovenJobs: unproven, decisions });

  const all = new Map([...wf.files, ...plan.write]);
  all.set(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  const rendered = new Map([...wf.files, ...rf.files, [MANIFEST_PATH, all.get(MANIFEST_PATH)]]);
  const inv = deps.checkInvariants({ files: rendered, discovery, options }) ?? { errors: [], warnings: [] };
  const errors = [...tokenErrors(rendered), ...(inv.errors ?? [])];

  const report = {
    schema: 1,
    generated_at: options.now,
    stack: rf.stack,
    layout: discovery.layout,
    jobs: wf.jobs ?? null,
    per_event: wf.jobs?.per_event ?? null,
    unproven,
    unavailable: unavailableFeatures({ ...discovery.repo, plan: discovery.repo?.plan ?? discovery.plan }),
    too_new: versions.too_new ?? {},
    actions_used: actionsUsed(wf.files),
    written: errors.length ? [] : [...all.keys()].sort(),
    dev_dependencies: rf.dev_dependencies ?? [],
    dormant_stack: rf.dormant_stack === true,
    dormant_dev_tools: rf.dormant_dev_tools ?? [],
    skipped_existing: plan.skipped,
    merged_existing: plan.merged,
    decisions,
    errors,
    warnings: inv.warnings ?? [],
  };
  resetOutDir(outDir);
  writeFileSync(join(outDir, REPORT_PATH), `${JSON.stringify(report, null, 2)}\n`);
  if (errors.length) {
    for (const e of errors) io.err(`render: ${e.rule}: ${e.file}: ${e.message}`);
    io.err(`render: ${errors.length} invariant error(s); no repo files written`);
    if (args.json) io.out(JSON.stringify(report, null, 2));
    return EXIT.FAIL;
  }
  writeTree(outDir, all);
  if (args.json) io.out(JSON.stringify(report, null, 2));
  else io.err(`render: wrote ${all.size} files to ${outDir}; skipped ${plan.skipped.length} existing`);
  return EXIT.OK;
}

export async function runSpec(args, deps, io) {
  if (!args.discovery) throw new UsageError('spec needs --discovery');
  const discovery = readJson(args.discovery, 'discovery');
  const declared = declaredFrom(args, discovery);
  const stop = precondition(discovery, declared);
  if (stop) { io.err(`spec: ${stop}`); return EXIT.PRECONDITION; }
  const d = { ...discovery, declared_stack: declared };
  const options = { declared_stack: declared, pinning: args.pinning ?? 'lockfile' };
  const keys = new Set([...fileKeys({ discovery: d, options }), ...deps.workflowKeys({ discovery: d, options })]);
  io.out(JSON.stringify({ schema: 1, keys: [...keys].sort() }, null, 2));
  return EXIT.OK;
}

export async function main(argv, { deps, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const io = { out, err };
  try {
    const args = parseArgs(argv);
    const wantsHelp = args.help || args.command === '--help' || args.command === '-h';
    if (wantsHelp || !args.command) { err(USAGE); return wantsHelp ? EXIT.OK : EXIT.INCOMPLETE; }
    if (!['spec', 'render'].includes(args.command)) throw new UsageError(`unknown command ${args.command}`);
    const loaded = loadDeps(deps);
    return args.command === 'spec' ? await runSpec(args, loaded, io) : await runRender(args, loaded, io);
  } catch (e) {
    if (e instanceof UsageError) { err(`render: ${e.message}\n${USAGE}`); return EXIT.INCOMPLETE; }
    if (e instanceof PreconditionError) { err(`render: precondition not met: ${e.message}`); return EXIT.PRECONDITION; }
    err(`render: ${e.message}`);
    return EXIT.FAIL;
  }
}

// Compare real paths: the skill runs through the symlinked ~/.agents/skills directory.
function isMain() {
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = await main(process.argv.slice(2));
}
