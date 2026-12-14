// End-to-end tests: discover, then versions with the registry fixture, then render, over the
// fixture repos. They use the real renderers, the real invariant checker and the real assets.
// No network: facts and versions come from fixtures. git runs only in temp repos, with the
// user's git config switched off. actionlint runs only when it is on PATH.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CI_ALWAYS_GATE_FLAGGED, CI_OK_JOB, EXIT, GATE_MAP, JOBS, MANIFEST_PATH, MANIFEST_SCHEMA, OWNED_WORKFLOWS, PROTECTED_PATHS } from './lib/constants.mjs';
import { checkInvariants } from './lib/invariants.mjs';
import { findTokens, isCopiedAsset } from './lib/render-files.mjs';
import { aggregateTasks } from './lib/render-workflows.mjs';
import { readWorkflow } from './lib/yaml-lite.mjs';
import { readBaseline } from '../assets/ci/test-baseline.mjs';
import { classifyPaths } from '../assets/ci/classify.mjs';
import { REPORT_PATH, missingMiseTasks } from './render.mjs';
import { checksFromRenderReport } from './canary.mjs';
import { ownedHash } from './lib/owned-hash.mjs';
import { fixtureRepo, removeFixtureCopies } from '../tests/fixture-repos.mjs';
import { evaluateValue } from '../tests/gh-expression.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'tests', 'fixtures');
const NOW = '2026-11-25T00:00:00Z';
const WORK = mkdtempSync(join(tmpdir(), 'ci-setup-pipeline-'));
after(() => rmSync(WORK, { recursive: true, force: true }));
after(removeFixtureCopies);

// git with no global or system config, so the user's settings (signing, external diff) never apply.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'ci-setup test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'ci-setup test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function node(script, args, opts = {}) {
  return spawnSync(process.execPath, [join(HERE, script), ...args], { encoding: 'utf8', ...opts });
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function onPath(cmd) {
  return spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function listTree(root, dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listTree(root, p, out);
    else out.push(relative(root, p));
  }
  return out.sort();
}

function discover(id, fixture, facts, declared) {
  const out = join(WORK, `${id}.discovery.json`);
  const args = ['--repo-dir', fixtureRepo(fixture), '--facts', join(FIXTURES, 'facts', `${facts}.json`),
    '--now', NOW, '--out', out];
  if (declared) args.push('--declared', declared);
  const r = node('discover.mjs', args);
  return { status: r.status, stderr: r.stderr, path: out, discovery: r.status === 0 || r.status === EXIT.PRECONDITION ? readJson(out) : null };
}

// Runs the whole pipeline for one case and returns what each step produced.
function runPipeline(c, outDir = join(WORK, c.id, 'out')) {
  const d = discover(c.id, c.fixture, c.facts, c.declared);
  assert.equal(d.status, EXIT.OK, `discover: ${d.stderr}`);
  const spec = node('render.mjs', ['spec', '--discovery', d.path, '--pinning', c.pinning]);
  assert.equal(spec.status, EXIT.OK, `spec: ${spec.stderr}`);
  const specPath = join(WORK, `${c.id}.spec.json`);
  writeFileSync(specPath, spec.stdout);
  const versionsPath = join(WORK, `${c.id}.versions.json`);
  const v = node('versions.mjs', ['resolve', '--spec', specPath, '--now', NOW, '--registry', join(FIXTURES, 'registry.json'), '--out', versionsPath]);
  assert.equal(v.status, EXIT.OK, `versions: every key the renderers ask for must be in registry.json\n${v.stderr}`);
  const r = node('render.mjs', ['render', '--discovery', d.path, '--versions', versionsPath, '--out', outDir,
    '--repo-dir', fixtureRepo(c.fixture), '--now', NOW, '--pinning', c.pinning, '--skill-version', '1.0.0']);
  const report = readJson(join(outDir, REPORT_PATH));
  assert.equal(r.status, EXIT.OK, `render: ${r.stderr}\n${JSON.stringify(report.errors, null, 2)}`);
  const files = new Map();
  for (const p of listTree(outDir)) if (p !== REPORT_PATH) files.set(p, readFileSync(join(outDir, p), 'utf8'));
  return { discovery: d.discovery, discoveryPath: d.path, spec: JSON.parse(spec.stdout), versions: readJson(versionsPath), outDir, report, files };
}

// markdownlint-cli2 from PATH, or null. A mise shim on PATH may fail to start (for example with
// an empty HOME), so the probe runs it; MISE_OFFLINE keeps the shim from downloading a tool.
const MD_ENV = { ...process.env, MISE_OFFLINE: '1' };
function markdownlintBin() {
  const r = spawnSync('markdownlint-cli2', ['--help'], { encoding: 'utf8', env: MD_ENV, timeout: 30_000, killSignal: 'SIGKILL' });
  return r.error || !/^markdownlint-cli2 v\d/m.test(r.stdout ?? '') ? null : 'markdownlint-cli2';
}
const MARKDOWNLINT = markdownlintBin();

// The tool's version as [major, minor], or null. The `overrides` option needs 0.23.0.
function markdownlintVersion() {
  if (!MARKDOWNLINT) return null;
  const r = spawnSync(MARKDOWNLINT, ['--help'], { encoding: 'utf8', env: MD_ENV, timeout: 30_000, killSignal: 'SIGKILL' });
  const m = /^markdownlint-cli2 v(\d+)\.(\d+)/m.exec(r.stdout ?? '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}
const MD_VERSION = markdownlintVersion();
const MD_NO_OVERRIDES = !MD_VERSION ? 'markdownlint-cli2 not on PATH'
  : MD_VERSION[0] === 0 && MD_VERSION[1] < 23 ? 'markdownlint-cli2 older than 0.23.0 has no overrides' : false;

// The rendered lint-docs task, run in a git copy of the fixture repo (links kept) with the rendered
// config. `extra` files are added first; `unlink` turns that link into a real directory. The task is
// run as mise runs it: `sh -c -e`.
function lintDocsTask(c, p, label, extra = {}, { unlink = null } = {}) {
  const dir = join(WORK, c.id, `lint-${label}`);
  cpSync(fixtureRepo(c.fixture), dir, { recursive: true, verbatimSymlinks: true });
  if (unlink) {
    rmSync(join(dir, unlink));
    cpSync(join(dir, '.agents', 'skills', 'demo'), join(dir, unlink), { recursive: true });
  }
  for (const [path, text] of Object.entries(extra)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, '.markdownlint-cli2.yaml'), p.files.get('.markdownlint-cli2.yaml'));
  const env = { ...MD_ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  spawnSync('git', ['init', '-q'], { cwd: dir, env });
  spawnSync('git', ['add', '-A'], { cwd: dir, env });
  const task = /\[tasks\.lint-docs\][^[]*?\nrun = '''([\s\S]*?)'''/.exec(p.files.get('mise.toml'))?.[1];
  assert.ok(task, 'the rendered mise.toml has a lint-docs task');
  const r = spawnSync('sh', ['-c', '-e', task], { cwd: dir, encoding: 'utf8', env, timeout: 120_000, killSignal: 'SIGKILL' });
  return { status: r.status, text: `${r.stdout}${r.stderr}` };
}
const findings = (text, rule) => text.split('\n').filter((l) => l.includes(` ${rule}/`)).map((l) => l.split(':')[0]).sort();

// Rewrites the ref of every uses: line, as a Dependabot bump of each action would.
function bumpUsesRefs(text) {
  return text.replace(/^(\s*(?:-\s+)?uses:\s*)(\S+?)@\S+(\s*#.*)?$/gm,
    (_, lead, action) => `${lead}${action}@0123456789abcdef0123456789abcdef01234567 # v99.0.0`);
}

// Builds a git repo from the fixture tree plus the rendered files, with origin/main at the
// first commit, then commits `change` on top. Returns the repo path.
function gitRepo(c, outDir, label, change) {
  const repo = join(WORK, c.id, `repo-${label}`);
  cpSync(fixtureRepo(c.fixture), repo, { recursive: true });
  for (const p of listTree(outDir)) if (p !== REPORT_PATH) cpSync(join(outDir, p), join(repo, p));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'setup']);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  if (change) {
    for (const [p, text] of Object.entries(change)) writeFileSync(join(repo, p), text);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'change']);
  }
  return repo;
}

// The tasks gate.mjs must list for a set of flags: `always`, then each flag in GATE_MAP key order, once.
function expectedTasks(stack, flags) {
  const out = [];
  for (const [flag, tasks] of Object.entries(GATE_MAP[stack])) {
    if (flag !== 'always' && !flags[flag]) continue;
    for (const t of tasks) if (!out.includes(t)) out.push(t);
  }
  return out;
}

function gateDryRun(repo) {
  const r = spawnSync(process.execPath, [join(repo, '.github', 'ci', 'gate.mjs'), '--dry-run', '--json', '--base-ref', 'origin/main'],
    { cwd: repo, env: GIT_ENV, encoding: 'utf8' });
  assert.equal(r.status, EXIT.OK, `gate: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const SUPPORTED = [
  { id: 'ts-pnpm-public', fixture: 'ts-pnpm-app', facts: 'public-free', stack: 'typescript', layout: 'public-parallel', src: 'src/ci-setup-probe.ts' },
  { id: 'ts-pnpm-public-sha', fixture: 'ts-pnpm-app', facts: 'public-free', stack: 'typescript', layout: 'public-parallel', pinning: 'sha', src: 'src/ci-setup-probe.ts' },
  { id: 'ts-npm-public', fixture: 'ts-npm-lib', facts: 'public-free', stack: 'typescript', layout: 'public-parallel', src: 'src/ci-setup-probe.ts' },
  { id: 'docs-public', fixture: 'docs-repo', facts: 'public-free', stack: 'docs-repo', layout: 'public-parallel', src: 'scripts/ci-setup-probe.sh' },
  { id: 'empty-declared-ts', fixture: 'empty-readme', facts: 'public-free', declared: 'typescript', stack: 'typescript', layout: 'public-parallel', src: null },
  // No commits, and GitHub reports default_branch null (the fallback); the bootstrap commit creates "main".
  { id: 'no-commits-declared-ts', fixture: 'empty-repo', facts: 'no-commits', declared: 'typescript', stack: 'typescript', layout: 'public-parallel', src: null },
  { id: 'ts-pnpm-private', fixture: 'ts-pnpm-app', facts: 'private-free', stack: 'typescript', layout: 'private-compact', src: 'src/ci-setup-probe.ts' },
  { id: 'docs-private', fixture: 'docs-repo', facts: 'private-free', stack: 'docs-repo', layout: 'private-compact', src: 'scripts/ci-setup-probe.sh' },
  // Code with no supported manifest (TypeScript without package.json): --declared docs builds docs-repo.
  { id: 'docs-declared-code', fixture: 'code-no-manifest', facts: 'public-free', declared: 'docs', stack: 'docs-repo', layout: 'public-parallel', src: 'scripts/ci-setup-probe.sh' },
  // A symlinked skill directory and a prompt file: the seeded Markdown lint reads each link target once.
  { id: 'docs-links', fixture: 'docs-repo-links', facts: 'public-free', stack: 'docs-repo', layout: 'public-parallel', src: 'scripts/ci-setup-probe.sh', links: true },
  // One write collaborator besides the owner: discovery names it as the Agent account.
  { id: 'ts-pnpm-agent', fixture: 'ts-pnpm-app', facts: 'with-agent', stack: 'typescript', layout: 'public-parallel', src: 'src/ci-setup-probe.ts' },
  // Python: uv with a committed uv.lock.
  { id: 'python-public', fixture: 'python-uv', facts: 'public-free', stack: 'python', layout: 'public-parallel', src: 'src/python_uv/ci_setup_probe.py' },
  { id: 'python-public-sha', fixture: 'python-uv', facts: 'public-free', stack: 'python', layout: 'public-parallel', pinning: 'sha', src: 'src/python_uv/ci_setup_probe.py' },
  { id: 'python-private', fixture: 'python-uv', facts: 'private-free', stack: 'python', layout: 'private-compact', src: 'src/python_uv/ci_setup_probe.py' },
  { id: 'empty-declared-python', fixture: 'empty-readme', facts: 'public-free', declared: 'python', stack: 'python', layout: 'public-parallel', src: null },
  // Rust: a single binary package, a virtual workspace, and the two kinds of rust-toolchain.toml.
  { id: 'rust-public', fixture: 'rust-cli', facts: 'public-free', stack: 'rust', layout: 'public-parallel', src: 'src/ci_setup_probe.rs' },
  { id: 'rust-public-sha', fixture: 'rust-cli', facts: 'public-free', stack: 'rust', layout: 'public-parallel', pinning: 'sha', src: 'src/ci_setup_probe.rs' },
  { id: 'rust-workspace-public', fixture: 'rust-workspace', facts: 'public-free', stack: 'rust', layout: 'public-parallel', src: 'crates/core/src/ci_setup_probe.rs' },
  { id: 'rust-workspace-private', fixture: 'rust-workspace', facts: 'private-free', stack: 'rust', layout: 'private-compact', src: 'crates/core/src/ci_setup_probe.rs' },
  { id: 'rust-toolchain-exact', fixture: 'rust-toolchain-exact', facts: 'public-free', stack: 'rust', layout: 'public-parallel', src: 'src/ci_setup_probe.rs' },
  { id: 'rust-toolchain-stable', fixture: 'rust-toolchain-stable', facts: 'public-free', stack: 'rust', layout: 'public-parallel', src: 'src/ci_setup_probe.rs' },
  { id: 'empty-declared-rust', fixture: 'empty-readme', facts: 'public-free', declared: 'rust', stack: 'rust', layout: 'public-parallel', src: null },
].map((c) => ({ pinning: 'lockfile', ...c }));

const PROBE = { ts: 'export const probe = 1;\n', sh: '#!/usr/bin/env bash\necho probe\n', py: 'PROBE = 1\n', rs: 'pub const PROBE: u32 = 1;\n' };
const probeFor = (path) => PROBE[path.slice(path.lastIndexOf('.') + 1)];

for (const c of SUPPORTED) {
  describe(`pipeline: ${c.id}`, () => {
    const p = runPipeline(c);
    const ci = readWorkflow(p.files.get('.github/workflows/ci.yml'), { file: 'ci.yml' });

    test('every requested version key resolves from the registry fixture', () => {
      for (const key of p.spec.keys) assert.ok(p.versions.entries[key], `missing ${key}`);
      assert.deepEqual(p.versions.unresolved, []);
    });

    test('the invariants pass on the written tree', () => {
      assert.deepEqual(p.report.errors, []);
      const inv = checkInvariants({ files: p.files, discovery: p.discovery, options: { pinning: c.pinning } });
      assert.deepEqual(inv.errors, []);
    });

    test('the manifest is valid and hashes exactly the owned workflows', () => {
      const m = JSON.parse(p.files.get(MANIFEST_PATH));
      assert.equal(m.schema, MANIFEST_SCHEMA);
      for (const k of ['skill_version', 'generated_at', 'repo', 'layout', 'shape', 'detected', 'declared_stack', 'agent_account',
        'protected_paths', 'pinning', 'timeouts', 'required_contexts', 'unavailable', 'unproven_jobs', 'owned_files', 'seeded_files',
        'acknowledged_languages']) {
        assert.ok(k in m, `manifest lacks ${k}`);
      }
      assert.equal(m.skill_version, '1.0.0');
      assert.equal(m.layout, c.layout);
      assert.equal(m.pinning.mode, c.pinning);
      assert.deepEqual(m.required_contexts, [{ context: 'ci-ok', integration_id: 15368 }]);
      assert.deepEqual(Object.keys(m.owned_files).sort(), [...OWNED_WORKFLOWS].filter((w) => p.files.has(w)).sort());
      for (const [path, hash] of Object.entries(m.owned_files)) {
        // render and discover share ownedHash, which ignores the ref of each uses: line.
        assert.equal(hash, `sha256:${ownedHash(p.files.get(path))}`, path);
      }
      // CODEOWNERS lists exactly the manifest's protected paths, in PROTECTED_PATHS order.
      const owners = p.files.get('.github/CODEOWNERS').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)[0]);
      assert.deepEqual(owners, m.protected_paths);
      assert.deepEqual(m.protected_paths, PROTECTED_PATHS.filter((x) => m.protected_paths.includes(x)));
      for (const w of OWNED_WORKFLOWS) assert.ok(!m.seeded_files.includes(w), `${w} is owned, not seeded`);
      for (const path of p.files.keys()) {
        if (path === MANIFEST_PATH || OWNED_WORKFLOWS.includes(path)) continue;
        assert.ok(m.seeded_files.includes(path), `${path} is written but not in seeded_files`);
      }
    });

    test('ci.yml job ids match JOBS for the stack and layout, and ci-ok needs every other job', () => {
      const ids = Object.keys(ci.jobs);
      assert.deepEqual(ids, JOBS[c.stack][c.layout]);
      const needs = [ci.jobs[CI_OK_JOB].needs].flat().sort();
      assert.deepEqual(needs, ids.filter((id) => id !== CI_OK_JOB).sort());
      // A Canary PR run is a push to the PR (synchronize): every job name must evaluate to its id.
      const sync = { github: { event_name: 'pull_request', event: { action: 'synchronize', pull_request: { number: 1 } } } };
      for (const [id, job] of Object.entries(ci.jobs)) assert.equal(evaluateValue(job.name, sync), id, `job ${id} needs name: ${id} for the Canary PR`);
    });

    test('no rendered file holds an unreplaced token', () => {
      for (const [path, text] of p.files) {
        if (isCopiedAsset(path)) continue;
        assert.deepEqual(findTokens(text), [], path);
      }
    });

    test('GATE_MAP parity: classify.json, ci.yml and mise.toml agree', () => {
      const cfg = JSON.parse(p.files.get('.github/ci/classify.json'));
      assert.deepEqual(cfg.gate, GATE_MAP[c.stack]);
      const agg = aggregateTasks(c.stack);
      const ciTasks = new Set();
      for (const m of p.files.get('.github/workflows/ci.yml').matchAll(/mise run ([A-Za-z0-9:_-]+)/g)) {
        for (const t of agg[m[1]] ?? [m[1]]) ciTasks.add(t);
      }
      const gateTasks = new Set(Object.values(GATE_MAP[c.stack]).flat());
      assert.deepEqual([...ciTasks].sort(), [...gateTasks].sort());
      const mise = p.files.get('mise.toml');
      assert.deepEqual(missingMiseTasks(mise, [...gateTasks, 'check:base', 'check:stack', 'check:fast', 'check']), []);
      assert.match(mise, /\[tasks\.check\]\s*\n[^[]*run = "node \.github\/ci\/gate\.mjs"/);
    });

    // The local Gate runs each task under the same condition as CI: `always` for a CI step that no
    // Change flag guards, else under the flag that guards the step or its job. One stated
    // difference (CI_ALWAYS_GATE_FLAGGED): a private check job runs check:base, workflow lint
    // included, on every change, and the Gate runs workflow lint only under the workflows flag.
    test('Gate parity per flag: classify.json runs each task under the condition that ci.yml runs it', () => {
      const guards = (text) => [...String(text ?? '').matchAll(/outputs\.([a-z0-9_]+) == 'true'/g)].map((m) => m[1]);
      const agg = aggregateTasks(c.stack);
      const ciWhen = {};
      for (const job of Object.values(ci.jobs)) {
        for (const s of [job.steps ?? []].flat()) {
          const flag = [...guards(job.if), ...guards(s?.if)][0] ?? 'always';
          for (const m of String(s?.run ?? '').matchAll(/mise run ([A-Za-z0-9:_-]+)/g)) {
            for (const t of agg[m[1]] ?? [m[1]]) (ciWhen[t] ??= new Set()).add(flag);
          }
        }
      }
      const gate = JSON.parse(p.files.get('.github/ci/classify.json')).gate;
      const gateWhen = {};
      for (const [flag, tasks] of Object.entries(gate)) for (const t of tasks) (gateWhen[t] ??= new Set()).add(flag);
      for (const t of CI_ALWAYS_GATE_FLAGGED[c.layout] ?? []) {
        assert.ok(gateWhen[t] && !gateWhen[t].has('always'), `the Gate runs ${t} under its flag only`);
        gateWhen[t] = new Set(['always']);
      }
      const show = (o) => Object.fromEntries(Object.entries(o).map(([t, s]) => [t, [...s].sort()]).sort());
      assert.deepEqual(show(gateWhen), show(ciWhen));
    });

    test('the seeded test baseline loads in the rendered test-baseline.mjs', () => {
      const b = readBaseline(join(p.outDir, '.github', 'ci', 'test-baseline.json'));
      assert.equal(b.min_tests, 0);
      assert.equal(b.max_skipped, 0);
    });

    test('the rendered classify.mjs --test passes inside the output dir', () => {
      const r = spawnSync(process.execPath, ['.github/ci/classify.mjs', '--test'], { cwd: p.outDir, encoding: 'utf8' });
      assert.equal(r.status, EXIT.OK, `${r.stdout}${r.stderr}`);
    });

    if (c.stack !== 'docs-repo' && !c.declared) {
      test('the rendered Classifier sets deps for the repo lockfile, on a full run and on a lockfile change', () => {
        const cfg = JSON.parse(p.files.get('.github/ci/classify.json'));
        const lockfile = c.stack === 'python' ? 'uv.lock' : c.stack === 'rust' ? 'Cargo.lock'
          : p.discovery.facts.package_manager === 'npm' ? 'package-lock.json' : 'pnpm-lock.yaml';
        const tracked = [...listTree(fixtureRepo(c.fixture)), ...p.files.keys()];
        assert.ok(tracked.includes(lockfile), `fixture lacks ${lockfile}`);
        assert.equal(classifyPaths([], cfg, tracked, { all: true }).flags.deps, true);
        assert.equal(classifyPaths([lockfile], cfg, tracked).flags.deps, true);
        assert.equal(classifyPaths([lockfile], cfg, tracked).reason, `always_all: ${lockfile}`);
      });
    }

    test('e2e browser installs run through the package manager of the repo', () => {
      // --no: npm exec never downloads a package that the lockfile did not install.
      const exec = p.discovery.facts.package_manager === 'npm' ? 'npm exec --no --' : 'pnpm exec';
      for (const [path, text] of p.files) {
        if (!path.startsWith('.github/workflows/')) continue;
        for (const m of text.matchAll(/run: (.*playwright install.*)/g)) assert.ok(m[1].startsWith(`${exec} playwright`), `${path}: ${m[1]}`);
      }
    });

    test('a re-run of discover on the set-up repo finds the owned workflows unchanged', () => {
      const repo = gitRepo(c, p.outDir, 'rerun', null);
      const out = join(WORK, `${c.id}.rerun.json`);
      const r = node('discover.mjs', ['--repo-dir', repo, '--facts', join(FIXTURES, 'facts', `${c.facts}.json`), '--now', NOW, '--out', out]);
      assert.equal(r.status, EXIT.OK, r.stderr);
      const d = readJson(out);
      assert.equal(d.stop, null);
      assert.deepEqual(d.workflows.owned.sort(), OWNED_WORKFLOWS.filter((w) => p.files.has(w)).sort());
      assert.deepEqual(d.workflows.edited_owned, []);
    });

    test('the Gate lists the tasks for a README-only change', () => {
      const repo = gitRepo(c, p.outDir, 'readme', { 'README.md': '# demo\n\nA changed line.\n' });
      const g = gateDryRun(repo);
      assert.equal(g.flags.code, false);
      assert.deepEqual(g.run, expectedTasks(c.stack, g.flags));
      // No workflow lint in either layout: the private CI runs it on every change, the Gate does not.
      assert.deepEqual(g.run, GATE_MAP[c.stack].always);
    });

    if (c.src) {
      test('the Gate lists the tasks for a source change', () => {
        const repo = gitRepo(c, p.outDir, 'src', { [c.src]: probeFor(c.src) });
        const g = gateDryRun(repo);
        assert.equal(g.flags.code, true);
        assert.deepEqual(g.run, expectedTasks(c.stack, g.flags));
        for (const t of GATE_MAP[c.stack].code) assert.ok(g.run.includes(t), `missing ${t}`);
      });
    }

    test('the render report lists what render wrote, the missing dev tools and the forced-off flags', () => {
      assert.deepEqual(p.report.written, [...p.files.keys()].sort());
      const pkg = existsSync(join(FIXTURES, 'repos', c.fixture, 'package.json'))
        ? readJson(join(FIXTURES, 'repos', c.fixture, 'package.json')) : {};
      const has = { ...pkg.dependencies, ...pkg.devDependencies };
      assert.ok(Array.isArray(p.report.dev_dependencies));
      for (const dep of p.report.dev_dependencies) {
        assert.deepEqual(Object.keys(dep).sort(), ['name', 'reason', 'version']);
        assert.ok(!Object.hasOwn(has, dep.name), `${dep.name} is already in package.json`);
        assert.match(dep.version, /^\d+\.\d+\.\d+/, dep.name);
      }
      // An empty repo with a Declared stack and no package.json is dormant: setup installs no
      // dev tool, so it creates no package.json or lockfile that turns code and deps on (X1).
      const emptyDeclared = Boolean(c.declared) && p.discovery.shape === 'empty';
      const manifestFile = { python: 'pyproject.toml', rust: 'Cargo.toml' }[c.stack] ?? 'package.json';
      const dormant = emptyDeclared && c.stack !== 'docs-repo' && !existsSync(join(FIXTURES, 'repos', c.fixture, manifestFile));
      assert.equal(p.report.dormant_stack, dormant);
      if (p.report.dormant_stack) {
        assert.deepEqual(p.report.dev_dependencies, []);
      } else if (c.stack === 'typescript') {
        for (const tool of ['@biomejs/biome', 'typescript', 'vitest']) {
          if (!Object.hasOwn(has, tool)) assert.ok(p.report.dev_dependencies.some((d) => d.name === tool), `${tool} missing`);
        }
      } else if (c.stack === 'python') {
        // The fixture's uv.lock holds no dev tool, so every tool that a task runs is listed, with
        // the newest version that admits the fixture's requires-python (>=3.12).
        assert.deepEqual(p.report.dev_dependencies.map((d) => `${d.name}==${d.version}`), ['ruff==0.17.5', 'mypy==2.4.1', 'pytest==9.2.0', 'pip-audit==2.10.1']);
        assert.ok(!p.report.decisions.some((d) => d.key === 'dev_dependency_python'));
      } else {
        assert.deepEqual(p.report.dev_dependencies, []);
      }
      const forced = p.report.jobs.forced_off_flags;
      if (emptyDeclared) assert.deepEqual(forced, ['code', 'e2e', 'deps']);
      else assert.deepEqual(forced, p.discovery.facts.e2e === 'playwright' ? [] : ['e2e']);
      // canary --render-report reads the same report.
      const checks = checksFromRenderReport(p.report);
      assert.deepEqual(checks.forced_off_flags, [...forced].sort());
      for (const j of p.report.jobs.unproven) assert.ok(checks.off_jobs.includes(j), j);
    });

    test('an npm repo runs tools through npm exec --no --, a pnpm repo through pnpm exec', () => {
      const npm = p.discovery.facts.package_manager === 'npm';
      for (const [path, text] of p.files) {
        if (path !== 'mise.toml' && !path.startsWith('.github/workflows/')) continue;
        for (const m of text.matchAll(/(?<![\w-])(npm|pnpm) exec\b.*/g)) {
          if (npm) assert.ok(m[0].startsWith('npm exec --no -- '), `${path}: ${m[0]}`);
          else assert.equal(m[1], 'pnpm', `${path}: ${m[0]}`);
        }
      }
      if (npm) assert.match(p.files.get('mise.toml'), /npm exec --no -- /);
    });

    test('settings plan names the Agent account that discovery found', () => {
      const r = node('settings.mjs', ['plan', '--facts', join(FIXTURES, 'facts', `${c.facts}.json`), '--discovery', p.discoveryPath,
        '--render-report', join(p.outDir, REPORT_PATH), '--json']);
      assert.equal(r.status, EXIT.OK, r.stderr);
      const plan = JSON.parse(r.stdout);
      const agent = p.discovery.agent_account?.login ?? null;
      const invite = plan.steps.find((s) => s.id === 'collaborator-invitation');
      if (agent) assert.equal(invite?.read?.login, agent);
      else assert.equal(invite, undefined);
      if (c.facts === 'with-agent') assert.equal(agent, 'octo-agent');
    });

    test('markdownlint-cli2 with the seeded config accepts every rendered Markdown file', (t) => {
      if (!MARKDOWNLINT) { t.skip('markdownlint-cli2 not on PATH'); return; }
      assert.ok(p.files.has('.markdownlint-cli2.yaml'), 'the seeded config is written');
      const r = spawnSync(MARKDOWNLINT, ['**/*.md', '#**/node_modules'],
        { cwd: p.outDir, encoding: 'utf8', env: MD_ENV, timeout: 120_000, killSignal: 'SIGKILL' });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    });

    if (c.links) {
      const BAD = { '.agents/skills/demo/bad.md': '#Bad heading\n' };
      test('the rendered lint-docs task passes the repo with a linked skill directory and prompt files', { skip: MD_NO_OVERRIDES }, () => {
        const clean = lintDocsTask(c, p, 'clean');
        assert.equal(clean.status, 0, clean.text);
      });

      test('a finding in the linked skill directory is reported once; a real directory in its place reports both', { skip: MD_NO_OVERRIDES }, () => {
        const linked = lintDocsTask(c, p, 'linked', BAD);
        assert.notEqual(linked.status, 0, linked.text);
        assert.deepEqual(findings(linked.text, 'MD018'), ['.agents/skills/demo/bad.md']);
        const real = lintDocsTask(c, p, 'real', { ...BAD, '.claude/skills/demo/bad.md': BAD['.agents/skills/demo/bad.md'] }, { unlink: '.claude/skills/demo' });
        assert.notEqual(real.status, 0, real.text);
        assert.deepEqual(findings(real.text, 'MD018'), ['.agents/skills/demo/bad.md', '.claude/skills/demo/bad.md']);
      });

      test('prompt files lose MD033 and MD040 only', { skip: MD_NO_OVERRIDES }, () => {
        const bad = lintDocsTask(c, p, 'prompt', { 'prompts/loose.md': '# Loose\n\n#Bad heading\n\n<b>tag</b>\n' });
        assert.notEqual(bad.status, 0, bad.text);
        assert.deepEqual(findings(bad.text, 'MD018'), ['prompts/loose.md']);
        assert.deepEqual(findings(bad.text, 'MD033'), []);
        assert.deepEqual(findings(bad.text, 'MD040'), []);
      });
    }

    test('discover finds no edited owned file after every uses: ref changes', () => {
      const bumped = {};
      for (const w of OWNED_WORKFLOWS) {
        if (!p.files.has(w)) continue;
        bumped[w] = bumpUsesRefs(p.files.get(w));
        assert.notEqual(bumped[w], p.files.get(w), `${w} has uses: lines to bump`);
      }
      const repo = gitRepo(c, p.outDir, 'bumped', bumped);
      const out = join(WORK, `${c.id}.bumped.json`);
      const r = node('discover.mjs', ['--repo-dir', repo, '--facts', join(FIXTURES, 'facts', `${c.facts}.json`), '--now', NOW, '--out', out]);
      assert.equal(r.status, EXIT.OK, r.stderr);
      const d = readJson(out);
      assert.equal(d.stop, null);
      assert.deepEqual(d.workflows.owned.sort(), Object.keys(bumped).sort());
      assert.deepEqual(d.workflows.edited_owned, []);
    });

    test('actionlint accepts every rendered workflow', (t) => {
      if (!onPath('actionlint')) { t.skip('actionlint not on PATH'); return; }
      const workflows = [...p.files.keys()].filter((f) => f.startsWith('.github/workflows/'));
      const args = [...(onPath('shellcheck') ? [] : ['-shellcheck=']), ...workflows];
      const r = spawnSync('actionlint', args, { cwd: p.outDir, encoding: 'utf8' });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    });
  });
}

// The copy step takes the files of --out. A second render into the same directory must leave
// only its own files there, or a file that only the first run wrote would reach the repo.
test('pipeline: a re-render into the same --out leaves no file of the earlier run', () => {
  const outDir = join(WORK, 'rerun-same-out');
  const first = runPipeline({ id: 'rerun-ts', fixture: 'ts-pnpm-app', facts: 'public-free', pinning: 'lockfile' }, outDir);
  const second = runPipeline({ id: 'rerun-docs', fixture: 'docs-repo', facts: 'public-free', pinning: 'lockfile' }, outDir);
  const stale = first.report.written.filter((f) => !second.report.written.includes(f));
  assert.ok(stale.length > 0, 'the two renders must differ for this test to prove anything');
  for (const f of stale) assert.ok(!existsSync(join(outDir, f)), `${f} from the first render is still in --out`);
  assert.deepEqual(listTree(outDir), [...second.report.written, REPORT_PATH].sort());
  assert.equal(second.report.stack, 'docs-repo');
});

const UNSUPPORTED = [
  { id: 'rust-no-lock', fixture: 'rust-no-lock', code: 'unsupported' },
  { id: 'polyglot', fixture: 'polyglot-ts-python', code: 'unsupported' },
  { id: 'existing-ci', fixture: 'existing-ci', code: 'existing-ci' },
  { id: 'owned-edited', fixture: 'owned-edited', code: 'edited-owned-file' },
];

test('every CLI runs through a symlinked skill directory (as ~/.agents/skills links it)', () => {
  const link = join(WORK, 'skill-link');
  symlinkSync(join(HERE, '..'), link);
  for (const script of ['discover.mjs', 'versions.mjs', 'render.mjs', 'settings.mjs', 'canary.mjs']) {
    const r = spawnSync(process.execPath, [join(link, 'scripts', script), '--help'], { encoding: 'utf8' });
    assert.ok(`${r.stdout}${r.stderr}`.includes(script), `${script} printed no help through the symlink`);
  }
});

test('a repo built from --declared docs keeps the docs-repo stack on a re-run without the flag', () => {
  const c = SUPPORTED.find((x) => x.id === 'docs-declared-code');
  const p = runPipeline({ ...c, id: 'docs-declared-rerun' });
  assert.equal(p.discovery.detected_shape, 'typescript');
  const manifest = JSON.parse(p.files.get('.github/ci-setup.json'));
  assert.equal(manifest.shape, 'docs-repo');
  assert.deepEqual(manifest.declared_stack, ['docs']);
  assert.deepEqual(manifest.acknowledged_languages, ['python', 'typescript']);
  assert.ok(p.report.decisions.some((d) => d.key === 'unchecked_code' && d.needs_review));
  // The merged repo: the fixture plus the rendered files. No --declared this time.
  const repo = join(WORK, 'docs-declared-rerun', 'merged');
  cpSync(fixtureRepo(c.fixture), repo, { recursive: true });
  for (const f of listTree(p.outDir)) if (f !== REPORT_PATH) cpSync(join(p.outDir, f), join(repo, f));
  const out = join(WORK, 'docs-declared-rerun.second.json');
  const d = node('discover.mjs', ['--repo-dir', repo, '--facts', join(FIXTURES, 'facts', 'public-free.json'), '--now', NOW, '--out', out]);
  assert.equal(d.status, EXIT.OK, d.stderr);
  const second = readJson(out);
  assert.equal(second.shape, 'docs-repo');
  assert.deepEqual(second.declared_stack, ['docs']);
  assert.equal(second.stop, null);
});

describe('pipeline: fixtures that must stop', () => {
  for (const c of UNSUPPORTED) {
    test(`${c.id} stops with ${c.code}, and render refuses it`, () => {
      const d = discover(`stop-${c.id}`, c.fixture, 'public-free');
      assert.equal(d.status, EXIT.PRECONDITION, d.stderr);
      assert.equal(d.discovery.stop?.code, c.code);
      const outDir = join(WORK, `stop-${c.id}`);
      const r = node('render.mjs', ['render', '--discovery', d.path, '--versions', join(FIXTURES, 'versions.json'), '--out', outDir]);
      assert.equal(r.status, EXIT.PRECONDITION, r.stderr);
    });
  }

  test('a TypeScript repo without a root package.json stops as unsupported, and render refuses it', () => {
    const repo = join(WORK, 'ts-no-package-json');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n');
    writeFileSync(join(repo, 'src', 'index.ts'), 'export const x = 1;\n');
    writeFileSync(join(repo, 'README.md'), '# demo\n');
    const out = join(WORK, 'ts-no-package-json.discovery.json');
    const d = node('discover.mjs', ['--repo-dir', repo, '--facts', join(FIXTURES, 'facts', 'public-free.json'), '--now', NOW, '--out', out]);
    assert.equal(d.status, EXIT.PRECONDITION, d.stderr);
    const discovery = readJson(out);
    assert.equal(discovery.stop?.code, 'unsupported');
    assert.match(discovery.stop.message, /root package\.json/);
    assert.equal(discovery.docs_fallback, true);
    const r = node('render.mjs', ['render', '--discovery', out, '--versions', join(FIXTURES, 'versions.json'), '--out', join(WORK, 'ts-no-package-json-out')]);
    assert.equal(r.status, EXIT.PRECONDITION, r.stderr);
  });

  test('an empty repo with no Declared stack needs the question, and render refuses it', () => {
    const d = discover('stop-empty', 'empty-readme', 'public-free');
    assert.equal(d.status, EXIT.OK, d.stderr);
    assert.equal(d.discovery.needs_question, true);
    const r = node('render.mjs', ['spec', '--discovery', d.path]);
    assert.equal(r.status, EXIT.PRECONDITION, r.stderr);
  });
});

// The skill runner replaces `$0`, `$1`, ... and `$ARGUMENTS` in SKILL.md with the command
// arguments. A price such as "$0.006" then turned into "activate.006" (2026-11-26).
test('SKILL.md has no `$` before a digit and no `$ARGUMENTS`', () => {
  const lines = readFileSync(join(HERE, '..', 'SKILL.md'), 'utf8').split('\n');
  const bad = lines.flatMap((l, i) => (/\$\d|\$ARGUMENTS/.test(l) ? [`${i + 1}: ${l}`] : []));
  assert.deepEqual(bad, []);
});
