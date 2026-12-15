import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GATE_MAP, JOBS, LOCK_EXTENSION, LOCK_EXTENSION_SHA256, MANAGED_HEADER } from './constants.mjs';
import { CI_PATH, NIGHTLY_PATH, fillTemplate, renderWorkflows, requiredKeys } from './render-workflows.mjs';
import { readWorkflow } from './yaml-lite.mjs';
import { checkInvariants } from './invariants.mjs';
import { evaluateValue } from '../../tests/gh-expression.mjs';

const SHA = (c) => c.repeat(40);
const VERSIONS = {
  schema: 1,
  entries: {
    'action:actions/checkout': { version: 'v7.0.1', sha: SHA('a') },
    'action:actions/cache': { version: 'v5.0.3', sha: SHA('b') },
    'action:jdx/mise-action': { version: 'v5.2.7', sha: SHA('c') },
    'action:actions/upload-artifact': { version: 'v7.0.2', sha: SHA('d') },
    'mise:mise': { version: '2026.11.6' },
  },
};

function discovery(shape, layout, extra = {}) {
  return {
    schema: 1,
    repo: { owner: 'o', name: 'r', full_name: 'o/r', visibility: layout === 'public-parallel' ? 'public' : 'private', default_branch: 'main' },
    layout,
    shape,
    supported: true,
    facts: shape === 'typescript' ? { e2e: 'playwright', tests: 'vitest' } : {},
    declared_stack: [],
    ...extra,
  };
}

const CASES = [
  ['typescript', 'public-parallel'],
  ['typescript', 'private-compact'],
  ['docs-repo', 'public-parallel'],
  ['docs-repo', 'private-compact'],
  ['python', 'public-parallel'],
  ['python', 'private-compact'],
  ['rust', 'public-parallel'],
  ['rust', 'private-compact'],
];

function render(d, pinning = 'lockfile') {
  return renderWorkflows({ discovery: d, versions: VERSIONS, options: { pinning, now: '2026-11-25T00:00:00Z' } });
}

function commandExists(cmd) {
  return spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
}

for (const [shape, layout] of CASES) {
  for (const pinning of ['lockfile', 'sha']) {
    test(`${shape} ${layout} ${pinning}: job list, ci-ok and invariants`, () => {
      const d = discovery(shape, layout);
      const r = render(d, pinning);
      const ci = readWorkflow(r.files.get(CI_PATH), { file: CI_PATH });
      assert.deepEqual(Object.keys(ci.jobs), JOBS[shape][layout]);
      assert.equal(r.files.get(CI_PATH).split('\n')[0], MANAGED_HEADER);
      const others = JOBS[shape][layout].filter((j) => j !== 'ci-ok');
      assert.deepEqual(ci.jobs['ci-ok'].needs, others);
      assert.equal(ci.jobs['ci-ok']['runs-on'], 'ubuntu-latest');
      for (const [id, job] of Object.entries(ci.jobs)) {
        const want = id === 'classify' ? 'ubuntu-slim' : id === 'ci-ok' ? 'ubuntu-latest' : 'ubuntu-24.04';
        assert.equal(job['runs-on'], want, id);
      }
      assert.equal(r.files.has(NIGHTLY_PATH), shape !== 'docs-repo');
      const { errors } = checkInvariants({ files: r.files, discovery: d, options: { pinning } });
      assert.deepEqual(errors, []);
      const listed = r.jobs.list.filter((j) => j.workflow === CI_PATH);
      assert.deepEqual(listed.map((j) => j.id), JOBS[shape][layout]);
      for (const j of listed) assert.equal(j.skippable, j.flag !== null);
    });
  }
}

test('ci-ok flag map is built from the job list', () => {
  const maps = {};
  for (const [shape, layout] of CASES) {
    const text = render(discovery(shape, layout)).files.get(CI_PATH);
    maps[`${shape} ${layout}`] = text.match(/\| (\{.*\}) as \$flag/)[1];
  }
  assert.deepEqual(maps, {
    'typescript public-parallel': '{"test": "code", "e2e": "e2e", "workflows": "workflows"}',
    'typescript private-compact': '{"e2e": "e2e"}',
    'docs-repo public-parallel': '{"workflows": "workflows"}',
    'docs-repo private-compact': '{}',
    'python public-parallel': '{"test": "code", "workflows": "workflows"}',
    'python private-compact': '{}',
    'rust public-parallel': '{"test": "code", "workflows": "workflows"}',
    'rust private-compact': '{}',
  });
});

test('per-event job counts follow report section 2.6', () => {
  const counts = Object.fromEntries(CASES.map(([s, l]) => [`${s} ${l}`, render(discovery(s, l)).jobs.per_event]));
  assert.deepEqual(counts, {
    'typescript public-parallel': { docs_only: 3, source: 5, push: 6, nightly: 3 },
    'typescript private-compact': { docs_only: 2, source: 3, push: 3, nightly: 3 },
    'docs-repo public-parallel': { docs_only: 3, source: 3, push: 4, nightly: 0 },
    'docs-repo private-compact': { docs_only: 2, source: 2, push: 2, nightly: 0 },
    'python public-parallel': { docs_only: 3, source: 4, push: 5, nightly: 2 },
    'python private-compact': { docs_only: 2, source: 2, push: 2, nightly: 2 },
    'rust public-parallel': { docs_only: 3, source: 4, push: 5, nightly: 2 },
    'rust private-compact': { docs_only: 2, source: 2, push: 2, nightly: 2 },
  });
});

test('empty repo with a Declared stack gets the declared shape, guarded installs and unproven jobs', () => {
  const d = discovery('empty', 'public-parallel', { declared_stack: ['typescript', 'docs'], facts: {} });
  const r = render(d);
  const ci = readWorkflow(r.files.get(CI_PATH));
  assert.deepEqual(Object.keys(ci.jobs), JOBS.typescript['public-parallel']);
  assert.deepEqual(r.jobs.unproven, ['test', 'e2e']);
  assert.deepEqual(r.jobs.per_event, { docs_only: 3, source: 3, push: 4, nightly: 3 });
  for (const [id, job] of Object.entries(ci.jobs)) {
    for (const step of job.steps) {
      if (!/mise run (install|check:stack)/.test(step.run ?? '')) continue;
      assert.match(`${job.if ?? ''} ${step.if ?? ''}`, /outputs\.(code|e2e) == 'true'/, `${id}: ${step.name}`);
    }
  }
  const nightly = readWorkflow(r.files.get(NIGHTLY_PATH));
  for (const job of Object.values(nightly.jobs)) {
    for (const step of job.steps) {
      if (/mise run (install|e2e|audit)/.test(step.run ?? '')) assert.match(step.if ?? '', /steps\.flags\.outputs\./);
    }
  }
  assert.deepEqual(checkInvariants({ files: r.files, discovery: d, options: {} }).errors, []);

  const priv = render(discovery('empty', 'private-compact', { declared_stack: ['typescript'], facts: {} }));
  assert.deepEqual(priv.jobs.unproven, ['e2e']);
  const docs = render(discovery('empty', 'public-parallel', { declared_stack: ['docs'], facts: {} }));
  assert.equal(docs.jobs.stack, 'docs-repo');
  assert.deepEqual(docs.jobs.unproven, []);
});

test('forced_off_flags lists the flags the Classifier forces off; only Playwright proves e2e', () => {
  assert.deepEqual(render(discovery('typescript', 'public-parallel')).jobs.forced_off_flags, []);
  const empty = render(discovery('empty', 'public-parallel', { declared_stack: ['typescript'], facts: {} }));
  assert.deepEqual(empty.jobs.forced_off_flags, ['code', 'e2e', 'deps']);
  for (const e2e of ['cypress', null]) {
    const r = render(discovery('typescript', 'public-parallel', { facts: { e2e, tests: 'vitest' } }));
    assert.deepEqual(r.jobs.forced_off_flags, ['e2e'], String(e2e));
    assert.deepEqual(r.jobs.unproven, ['e2e'], String(e2e));
    assert.equal(r.jobs.per_event.source, 4, String(e2e));
  }
});

test('the pnpm cache holds the pnpm store and is keyed by pnpm-lock.yaml', () => {
  const ci = readWorkflow(render(discovery('typescript', 'public-parallel')).files.get(CI_PATH));
  const restore = ci.jobs.test.steps.find((s) => String(s.uses ?? '').startsWith('actions/cache/restore@'));
  assert.equal(restore.with.path, '~/.local/share/mise\n~/.local/share/pnpm/store\n');
  assert.match(restore.with.key, /hashFiles\('mise\.toml', 'mise\.lock', 'pnpm-lock\.yaml'\)/);
});

test('options.declared_stack overrides discovery and an empty repo without one throws', () => {
  const d = discovery('empty', 'public-parallel', { facts: {} });
  assert.throws(() => render(d), /needs a Declared stack/);
  const r = renderWorkflows({ discovery: d, versions: VERSIONS, options: { declared_stack: ['docs'] } });
  assert.equal(r.jobs.stack, 'docs-repo');
  // Two stacks that build code are polyglot.
  for (const pair of [['typescript', 'python'], ['rust', 'typescript'], ['python', 'rust', 'docs']]) {
    assert.throws(() => render({ ...d, declared_stack: pair }), /not supported \(polyglot\)/, pair.join(','));
  }
  assert.throws(() => render({ ...d, declared_stack: ['go'] }), /not supported/);
  const rust = renderWorkflows({ discovery: d, versions: VERSIONS, options: { declared_stack: ['rust', 'docs'] } });
  assert.equal(rust.jobs.stack, 'rust');
  assert.deepEqual(rust.jobs.forced_off_flags, ['code', 'e2e', 'deps']);
  assert.deepEqual(rust.jobs.unproven, ['test']);
  const py = renderWorkflows({ discovery: d, versions: VERSIONS, options: { declared_stack: ['python'] } });
  assert.equal(py.jobs.stack, 'python');
  assert.deepEqual(py.jobs.forced_off_flags, ['code', 'e2e', 'deps']);
  assert.deepEqual(py.jobs.unproven, ['test']);
});

test('python: the uv cache is restored everywhere, pruned and saved only by lint on a default-branch push', () => {
  for (const layout of ['public-parallel', 'private-compact']) {
    const r = render(discovery('python', layout));
    const saveJob = layout === 'public-parallel' ? 'lint' : 'check';
    for (const path of [CI_PATH, NIGHTLY_PATH]) {
      const wf = readWorkflow(r.files.get(path), { file: path });
      for (const [id, job] of Object.entries(wf.jobs)) {
        const steps = job.steps ?? [];
        const restore = steps.find((s) => String(s.uses).startsWith('actions/cache/restore@'));
        if (id !== 'classify' && id !== 'ci-ok') {
          assert.match(restore?.with?.path ?? '', /~\/\.cache\/uv/, `${path} ${id}`);
          assert.match(restore.with.key, /hashFiles\('mise\.toml', 'mise\.lock', 'uv\.lock'\)/);
        }
        const prune = steps.findIndex((s) => /uv cache prune --ci/.test(s.run ?? ''));
        const save = steps.findIndex((s) => String(s.uses).startsWith('actions/cache/save@'));
        if (path === CI_PATH && id === saveJob) {
          assert.ok(prune >= 0 && save === prune + 1, `${layout}: the prune step comes right before the save`);
          assert.equal(steps[prune].if, steps[save].if);
        } else {
          assert.equal(prune, -1, `${path} ${id} must not prune`);
          assert.equal(save, -1, `${path} ${id} must not save`);
        }
      }
    }
  }
  // The TypeScript cache has no uv step.
  assert.doesNotMatch(render(discovery('typescript', 'public-parallel')).files.get(CI_PATH), /uv cache prune/);
});

test('rust: the cargo registry is restored everywhere and saved only by lint (private: check), without target/ or ~/.rustup', () => {
  for (const layout of ['public-parallel', 'private-compact']) {
    const r = render(discovery('rust', layout));
    const saveJob = layout === 'public-parallel' ? 'lint' : 'check';
    for (const path of [CI_PATH, NIGHTLY_PATH]) {
      const wf = readWorkflow(r.files.get(path), { file: path });
      for (const [id, job] of Object.entries(wf.jobs)) {
        const steps = job.steps ?? [];
        for (const s of steps) {
          // Only the three shared actions: a Rust cache action would save in every job.
          if (s.uses) assert.match(s.uses, /^(actions\/checkout|actions\/cache\/(restore|save)|jdx\/mise-action)@/, `${path} ${id}`);
        }
        const restore = steps.find((s) => String(s.uses).startsWith('actions/cache/restore@'));
        if (id !== 'classify' && id !== 'ci-ok') {
          assert.equal(restore?.with?.path, '~/.local/share/mise\n~/.cargo/registry/index\n~/.cargo/registry/cache\n~/.cargo/git/db\n', `${path} ${id}`);
          assert.match(restore.with.key, /hashFiles\('mise\.toml', 'mise\.lock', 'Cargo\.lock', 'rust-toolchain\.toml'\)/);
        }
        const save = steps.findIndex((s) => String(s.uses).startsWith('actions/cache/save@'));
        assert.equal(save >= 0, path === CI_PATH && id === saveJob, `${layout} ${path} ${id}`);
        if (save >= 0) assert.equal(steps[save - 1].name.startsWith('prune'), false, 'the Rust cache has no prune step');
      }
    }
    const ci = readWorkflow(r.files.get(CI_PATH));
    const tasks = (id) => ci.jobs[id].steps.flatMap((s) => [...(s.run ?? '').matchAll(/mise run (\S+)/g)].map((m) => m[1]));
    if (layout === 'public-parallel') {
      assert.deepEqual(tasks('lint'), ['secrets', 'lint-docs', 'install', 'lint', 'audit']);
      assert.deepEqual(tasks('test'), ['install', 'test', 'test-integration', 'test-baseline']);
      assert.equal(ci.jobs.lint.steps.find((s) => s.run === 'mise run lint').name, 'clippy and rustfmt');
    } else {
      assert.deepEqual(tasks('check'), ['check:base', 'check:stack', 'audit']);
    }
  }
});

test('lockfile mode: semver tags and the pinned extension in workflows and nightly', () => {
  const r = render(discovery('typescript', 'public-parallel'));
  const ci = r.files.get(CI_PATH);
  assert.match(ci, /uses: actions\/checkout@v7\.0\.1\n/);
  assert.match(ci, /uses: actions\/cache\/restore@v5\.0\.3\n/);
  assert.match(ci, /uses: actions\/cache\/save@v5\.0\.3\n/);
  const install = `gh extension install ${LOCK_EXTENSION.repo} --pin ${LOCK_EXTENSION.pin}`;
  const wf = readWorkflow(ci).jobs.workflows;
  assert.ok(wf.steps.some((s) => s.run === install));
  assert.equal(wf.env.GH_TOKEN, '${{ github.token }}');
  const nightly = readWorkflow(r.files.get(NIGHTLY_PATH)).jobs['lint-workflows'];
  assert.ok(nightly.steps.some((s) => s.run === install));
});

test('lockfile mode: each extension install is followed by a sha256 check of the binary', () => {
  const r = render(discovery('typescript', 'public-parallel'));
  for (const [file, job] of [[CI_PATH, 'workflows'], [NIGHTLY_PATH, 'lint-workflows']]) {
    const steps = readWorkflow(r.files.get(file)).jobs[job].steps;
    const i = steps.findIndex((s) => /gh extension install/.test(s.run ?? ''));
    assert.ok(i >= 0, `${file} ${job} installs the extension`);
    assert.match(steps[i + 1].run, new RegExp(`^echo "${LOCK_EXTENSION_SHA256}  .*/gh/extensions/gh-actions-lock/gh-actions-lock" \\| sha256sum --check --strict -$`));
  }
});

test('every mise setup step runs after a check that mise.lock exists', () => {
  for (const [shape, layout] of CASES) {
    const r = render(discovery(shape, layout));
    for (const [file, text] of r.files) {
      for (const [id, job] of Object.entries(readWorkflow(text).jobs)) {
        const steps = job.steps ?? [];
        steps.forEach((s, i) => {
          if (!String(s.uses ?? '').startsWith('jdx/mise-action@')) return;
          assert.match(steps[i - 1]?.run ?? '', /^test -f mise\.lock \|\| .*exit 1; }$/, `${shape} ${layout} ${file} ${id}`);
        });
      }
    }
  }
});

test('npm repos: the e2e browser install runs through npm exec, in ci.yml and nightly.yml', () => {
  for (const layout of ['public-parallel', 'private-compact']) {
    const d = discovery('typescript', layout, { facts: { e2e: 'playwright', tests: 'vitest', package_manager: 'npm' } });
    const r = render(d);
    for (const file of [CI_PATH, NIGHTLY_PATH]) {
      const text = r.files.get(file);
      // No browser argument: `playwright test` runs every configured project, so every default
      // browser must be installed (a Firefox or WebKit project fails to launch otherwise).
      assert.match(text, /run: npm exec --no -- playwright install --with-deps\s*$/m, file);
      assert.doesNotMatch(text, /pnpm/, file);
    }
    const restore = readWorkflow(r.files.get(CI_PATH)).jobs[layout === 'public-parallel' ? 'test' : 'check'].steps
      .find((s) => String(s.uses ?? '').startsWith('actions/cache/restore@'));
    assert.equal(restore.with.path, '~/.local/share/mise\n~/.npm\n');
    assert.match(restore.with.key, /hashFiles\('mise\.toml', 'mise\.lock', 'package-lock\.json'\)/);
    assert.deepEqual(checkInvariants({ files: r.files, discovery: d, options: { pinning: 'lockfile' } }).errors, []);
  }
});

test('sha mode: 40-hex sha with a version comment and no extension step', () => {
  const r = render(discovery('typescript', 'private-compact'), 'sha');
  for (const text of r.files.values()) {
    assert.doesNotMatch(text, /actions-lock/);
    for (const line of text.split('\n').filter((l) => /uses:/.test(l))) {
      assert.match(line, /uses: [\w/-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  }
  assert.match(r.files.get(CI_PATH), new RegExp(`actions/checkout@${SHA('a')} # v7.0.1`));
});

test('caches: restore in every toolchain job, save only in lint (private: check) on a default-branch push', () => {
  for (const [shape, layout] of CASES) {
    const ci = readWorkflow(render(discovery(shape, layout)).files.get(CI_PATH));
    const saver = layout === 'public-parallel' ? 'lint' : 'check';
    for (const [id, job] of Object.entries(ci.jobs)) {
      const uses = job.steps.map((s) => s.uses ?? '');
      const hasMise = uses.some((u) => u.startsWith('jdx/mise-action@'));
      if (hasMise) assert.ok(uses.some((u) => u.startsWith('actions/cache/restore@')), `${shape} ${layout} ${id}`);
      const save = job.steps.find((s) => (s.uses ?? '').startsWith('actions/cache/save@'));
      assert.equal(Boolean(save), id === saver, `${shape} ${layout} ${id}`);
      if (save) assert.match(save.if, /github\.event_name == 'push'/);
      for (const s of job.steps) {
        if ((s.uses ?? '').startsWith('actions/checkout@')) {
          assert.equal(s.with['persist-credentials'], false);
          if (id === 'lint' || id === 'check' || id === 'classify') assert.equal(s.with['fetch-depth'], 0);
        }
      }
    }
  }
});

test('CI jobs call exactly the GATE_MAP tasks, one step per task', () => {
  const ci = readWorkflow(render(discovery('typescript', 'public-parallel')).files.get(CI_PATH));
  const tasks = (id) => ci.jobs[id].steps.flatMap((s) => [...(s.run ?? '').matchAll(/mise run (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(tasks('lint'), ['secrets', 'lint-docs', 'install', 'lint', 'typecheck', 'audit']);
  assert.deepEqual(tasks('test'), ['install', 'test', 'test-integration', 'test-baseline', 'build']);
  assert.deepEqual(tasks('e2e'), ['install', 'e2e']);
  assert.deepEqual(tasks('workflows'), ['lint-workflows']);
  const docs = readWorkflow(render(discovery('docs-repo', 'public-parallel')).files.get(CI_PATH));
  const dtasks = docs.jobs.lint.steps.flatMap((s) => [...(s.run ?? '').matchAll(/mise run (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(dtasks, ['secrets', 'lint-docs', ...GATE_MAP['docs-repo'].code]);
  const priv = readWorkflow(render(discovery('typescript', 'private-compact')).files.get(CI_PATH));
  const ptasks = priv.jobs.check.steps.flatMap((s) => [...(s.run ?? '').matchAll(/mise run (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(ptasks, ['check:base', 'check:stack', 'audit']);
  assert.equal(priv.jobs.check.steps.findIndex((s) => s.id === 'flags'), 1);
});

test('concurrency matches report section 2.1', () => {
  const r = render(discovery('typescript', 'public-parallel'));
  const ci = readWorkflow(r.files.get(CI_PATH));
  assert.equal(ci.concurrency.group, "${{ github.workflow }}-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.run_id }}");
  assert.equal(ci.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}");
  const n = readWorkflow(r.files.get(NIGHTLY_PATH));
  assert.equal(n.concurrency.group, '${{ github.workflow }}-${{ github.run_id }}');
  assert.equal(n.concurrency['cancel-in-progress'], false);
  assert.equal(n.on.schedule[0].cron, '17 3 * * *');
  assert.deepEqual(n.on.workflow_dispatch, {});
  assert.deepEqual(Object.keys(n.jobs), ['e2e', 'audit', 'lint-workflows']);
  assert.deepEqual(ci.on.push.branches, ['main']);
  assert.deepEqual(ci.permissions, {});
});

// Sample events for the edited-event test. The payload fields follow the pull_request webhook:
// `changes.base` exists only when the base branch changed.
const PR = { number: 7, draft: false };
const EDIT_EVENTS = {
  opened: ['pull_request', { action: 'opened', pull_request: PR }],
  synchronize: ['pull_request', { action: 'synchronize', pull_request: PR }],
  'base change': ['pull_request', { action: 'edited', changes: { base: { ref: { from: 'stack-1' }, sha: { from: SHA('e') } } }, pull_request: PR }],
  'title edit': ['pull_request', { action: 'edited', changes: { title: { from: 'old title' } }, pull_request: PR }],
  'body edit': ['pull_request', { action: 'edited', changes: { body: { from: 'old body' } }, pull_request: PR }],
  push: ['push', { ref: 'refs/heads/main' }],
  dispatch: ['workflow_dispatch', { inputs: {} }],
};
test('edited events: a title or body edit runs like every other pull_request event', () => {
  for (const [shape, layout] of CASES) {
    const ci = readWorkflow(render(discovery(shape, layout)).files.get(CI_PATH));
    const flagsJob = layout === 'public-parallel' ? 'classify' : 'check';
    const evaluateStep = ci.jobs['ci-ok'].steps.find((s) => s.name === 'Evaluate needed jobs');
    // Nothing in ci.yml reads the action of the event: the flags job and the evaluate step run on
    // every event, and ci-ok has its literal name, so each new check suite holds a real ci-ok.
    assert.equal(ci.jobs[flagsJob].if, undefined, `${shape} ${layout}`);
    assert.equal(evaluateStep.if, undefined, `${shape} ${layout}`);
    assert.equal(ci.jobs['ci-ok'].name, 'ci-ok', `${shape} ${layout}`);
    assert.equal(ci.jobs['ci-ok'].if, 'always()', `${shape} ${layout}`);
    for (const [label, [eventName, event]] of Object.entries(EDIT_EVENTS)) {
      const ctx = { github: { workflow: 'ci', run_id: 4242, event_name: eventName, event } };
      const where = `${shape} ${layout} ${label}`;
      if (eventName === 'pull_request') assert.ok(ci.on.pull_request.types.includes(event.action), where);
      const prGroup = eventName === 'pull_request';
      assert.equal(evaluateValue(ci.concurrency.group, ctx), prGroup ? 'ci-pr-7' : 'ci-4242', where);
      assert.equal(evaluateValue(ci.concurrency['cancel-in-progress'], ctx), prGroup, where);
    }
  }
});

test('requiredKeys lists the actions and mise', () => {
  assert.deepEqual(requiredKeys({ discovery: discovery('typescript', 'public-parallel') }), [
    'action:actions/checkout', 'action:actions/cache', 'action:jdx/mise-action', 'action:actions/upload-artifact', 'mise:mise',
  ]);
  assert.deepEqual(requiredKeys({ discovery: discovery('docs-repo', 'private-compact') }), [
    'action:actions/checkout', 'action:actions/cache', 'action:jdx/mise-action', 'mise:mise',
  ]);
});

test('missing or malformed versions, unsupported shapes and bad inputs throw', () => {
  const d = discovery('typescript', 'public-parallel');
  const without = structuredClone(VERSIONS);
  delete without.entries['action:actions/cache'];
  assert.throws(() => renderWorkflows({ discovery: d, versions: without, options: {} }), /no entry for "action:actions\/cache"/);
  const major = structuredClone(VERSIONS);
  major.entries['action:actions/checkout'].version = 'v7';
  assert.throws(() => renderWorkflows({ discovery: d, versions: major, options: {} }), /full semver/);
  const nosha = structuredClone(VERSIONS);
  nosha.entries['action:jdx/mise-action'].sha = 'abc';
  assert.throws(() => renderWorkflows({ discovery: d, versions: nosha, options: { pinning: 'sha' } }), /40-hex sha/);
  assert.throws(() => render({ ...d, shape: 'rust', supported: false, unsupported_reason: 'later' }), /not supported/);
  assert.throws(() => render({ ...d, layout: 'x' }), /unknown layout/);
  assert.throws(() => render({ ...d, repo: { default_branch: 'a b' } }), /default_branch/);
  assert.throws(() => render(d, 'tags'), /pinning mode/);
});

test('fillTemplate fails loudly on unknown and unreplaced tokens', () => {
  assert.throws(() => fillTemplate('a: __NOPE__\n', {}), /unknown placeholder __NOPE__/);
  assert.throws(() => fillTemplate('a: __X__\n', { X: ['l'] }), /needs a string value/);
  assert.equal(fillTemplate('a:\n  __B__\n', { B: ['x: 1', 'y: 2'] }), 'a:\n  x: 1\n  y: 2\n');
  assert.equal(fillTemplate('a: 1\n  __B__\n', { B: [] }), 'a: 1\n');
});

function ciOkSteps(d) {
  const ci = readWorkflow(render(d).files.get(CI_PATH));
  const [trusted, evaluate] = ci.jobs['ci-ok'].steps;
  return { trusted, evaluate };
}

test('trusted-author step: in-repo and collaborator pass, outsider and deleted fork fail', (t) => {
  if (!commandExists('bash')) { t.skip('bash not on PATH'); return; }
  const { trusted } = ciOkSteps(discovery('typescript', 'public-parallel'));
  const run = (env) => spawnSync('bash', ['-c', trusted.run], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'o/r', ...env }, encoding: 'utf8', timeout: 10_000,
  }).status;
  assert.equal(run({ HEAD_REPO: 'o/r', ASSOC: 'NONE' }), 0);
  assert.equal(run({ HEAD_REPO: 'fork/r', ASSOC: 'COLLABORATOR' }), 0);
  assert.equal(run({ HEAD_REPO: 'fork/r', ASSOC: 'CONTRIBUTOR' }), 1);
  assert.equal(run({ HEAD_REPO: '', ASSOC: 'NONE' }), 1);
});

test('evaluate step: skips pass only when the flag explains them', (t) => {
  if (!commandExists('bash') || !commandExists('jq')) { t.skip('bash or jq not on PATH'); return; }
  const { evaluate } = ciOkSteps(discovery('typescript', 'public-parallel'));
  const flags = (o) => ({ code: 'false', e2e: 'false', docs: 'true', workflows: 'false', deps: 'false', base: '', ...o });
  const run = (needs, draft = 'false') => spawnSync('bash', ['-c', evaluate.run], {
    env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs), DRAFT: draft }, encoding: 'utf8', timeout: 10_000,
  }).status;
  const ok = { result: 'success' };
  const skip = { result: 'skipped' };
  const cls = (o) => ({ result: 'success', outputs: flags(o) });
  assert.equal(run({ classify: cls(), lint: ok, test: skip, e2e: skip, workflows: skip }), 0);
  assert.equal(run({ classify: cls({ code: 'true' }), lint: ok, test: skip, e2e: skip, workflows: skip }), 1);
  assert.equal(run({ classify: cls(), lint: skip, test: skip, e2e: skip, workflows: skip }), 1);
  assert.equal(run({ classify: cls({ code: 'true', e2e: 'true' }), lint: ok, test: ok, e2e: skip, workflows: skip }, 'true'), 0);
  assert.equal(run({ classify: cls({ code: 'true', e2e: 'true' }), lint: ok, test: ok, e2e: skip, workflows: skip }, 'false'), 1);
  assert.equal(run({ classify: cls(), lint: { result: 'failure' }, test: skip, e2e: skip, workflows: skip }), 1);
  assert.equal(run({ classify: { result: 'failure', outputs: {} }, lint: skip, test: skip, e2e: skip, workflows: skip }), 1);
  // The draft exemption covers e2e only: a draft that skips test with code=true fails.
  assert.equal(run({ classify: cls({ code: 'true', e2e: 'true' }), lint: ok, test: skip, e2e: skip, workflows: skip }, 'true'), 1);
  // A cancelled needed job never passes.
  assert.equal(run({ classify: cls({ code: 'true' }), lint: ok, test: { result: 'cancelled' }, e2e: skip, workflows: skip }), 1);
  assert.equal(run({ classify: cls(), lint: ok, test: { result: 'cancelled' }, e2e: skip, workflows: skip }), 1);
  // A skip counts only when its flag is exactly "false"; a missing or odd flag value fails.
  const { code: _c, ...noCode } = flags();
  assert.equal(run({ classify: { result: 'success', outputs: noCode }, lint: ok, test: skip, e2e: skip, workflows: skip }), 1);
  assert.equal(run({ classify: cls({ code: 'TRUE' }), lint: ok, test: skip, e2e: skip, workflows: skip }), 1);
  // The draft skip of e2e needs the e2e flag to be exactly "true".
  const { e2e: _e, ...noE2e } = flags({ code: 'true' });
  assert.equal(run({ classify: { result: 'success', outputs: noE2e }, lint: ok, test: ok, e2e: skip, workflows: skip }, 'true'), 1);
  const priv = ciOkSteps(discovery('docs-repo', 'private-compact')).evaluate;
  const prun = (needs) => spawnSync('bash', ['-c', priv.run], { env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs), DRAFT: '' }, timeout: 10_000 }).status;
  assert.equal(prun({ check: { result: 'success', outputs: flags() } }), 0);
  assert.equal(prun({ check: { result: 'skipped', outputs: {} } }), 1);
});

test('classify step: a non-ASCII changed path reaches the Classifier unquoted', (t) => {
  for (const c of ['bash', 'git', 'jq']) if (!commandExists(c)) { t.skip(`${c} not on PATH`); return; }
  const step = readWorkflow(render(discovery('typescript', 'public-parallel')).files.get(CI_PATH))
    .jobs.classify.steps.find((s) => s.id === 'flags');
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-classify-step-'));
  try {
    const repo = join(dir, 'repo');
    const runnerTemp = join(dir, 'runner');
    mkdirSync(join(repo, '.github', 'ci'), { recursive: true });
    mkdirSync(join(repo, 'docs'));
    mkdirSync(runnerTemp);
    copyFileSync(new URL('../../assets/ci/classify.mjs', import.meta.url), join(repo, '.github/ci/classify.mjs'));
    copyFileSync(new URL('../../assets/ci/config/typescript/classify.json', import.meta.url), join(repo, '.github/ci/classify.json'));
    writeFileSync(join(repo, '.github/ci-setup.json'), JSON.stringify({ protected_paths: ['/docs/'] }));
    writeFileSync(join(repo, 'package.json'), '{}\n');
    writeFileSync(join(repo, 'README.md'), 'x\n');
    const env = {
      PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
      // core.quotePath true is git's default; set it so a user config cannot hide the bug.
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.quotePath', GIT_CONFIG_VALUE_0: 'true',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 20_000 });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'docs', 'café.md'), '# x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'docs');
    const output = join(dir, 'github-output');
    writeFileSync(output, '');
    const res = spawnSync('bash', ['-e', '-c', step.run], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
      env: { ...env, EVENT: 'pull_request', PR_BASE: base, RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: output },
    });
    assert.equal(res.status, 0, res.stderr);
    const out = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
    assert.equal(out.code, 'false', 'a docs-only change must not fail open');
    assert.equal(out.docs, 'true');
    assert.equal(out.base, base);
    assert.match(res.stdout, /::notice .*protected path changed: docs\/café\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('classify step: a pull request that removes pyproject.toml of an active stack keeps code and deps on', (t) => {
  for (const c of ['bash', 'git', 'jq']) if (!commandExists(c)) { t.skip(`${c} not on PATH`); return; }
  const step = readWorkflow(render(discovery('python', 'public-parallel')).files.get(CI_PATH))
    .jobs.classify.steps.find((s) => s.id === 'flags');
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-classify-step-'));
  try {
    const repo = join(dir, 'repo');
    const runnerTemp = join(dir, 'runner');
    mkdirSync(join(repo, '.github', 'ci'), { recursive: true });
    mkdirSync(join(repo, 'src'));
    mkdirSync(runnerTemp);
    copyFileSync(new URL('../../assets/ci/classify.mjs', import.meta.url), join(repo, '.github/ci/classify.mjs'));
    copyFileSync(new URL('../../assets/ci/config/python/classify.json', import.meta.url), join(repo, '.github/ci/classify.json'));
    writeFileSync(join(repo, '.github/ci-setup.json'), JSON.stringify({ protected_paths: [] }));
    for (const f of ['pyproject.toml', 'uv.lock', 'src/app.py']) writeFileSync(join(repo, f), 'x\n');
    const env = {
      PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 20_000 });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('rm', '-q', 'pyproject.toml', 'uv.lock');
    git('commit', '-q', '-m', 'drop the manifest');
    const output = join(dir, 'github-output');
    writeFileSync(output, '');
    const res = spawnSync('bash', ['-e', '-c', step.run], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
      env: { ...env, EVENT: 'pull_request', PR_BASE: base, RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: output },
    });
    assert.equal(res.status, 0, res.stderr);
    const out = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
    assert.equal(out.code, 'true', 'the install step must run and fail, not skip');
    assert.equal(out.deps, 'true');
    assert.match(res.stderr, /::warning title=ci-setup::the code flag stays on: pyproject\.toml/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('classify step: a push gives the previous head as push_base when it is a commit; base stays empty on a push', (t) => {
  for (const c of ['bash', 'git', 'jq']) if (!commandExists(c)) { t.skip(`${c} not on PATH`); return; }
  const step = readWorkflow(render(discovery('python', 'public-parallel')).files.get(CI_PATH))
    .jobs.classify.steps.find((s) => s.id === 'flags');
  assert.equal(step.env.PUSH_BEFORE, '${{ github.event.before }}');
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-classify-push-'));
  try {
    const repo = join(dir, 'repo');
    const runnerTemp = join(dir, 'runner');
    mkdirSync(join(repo, '.github', 'ci'), { recursive: true });
    mkdirSync(runnerTemp);
    copyFileSync(new URL('../../assets/ci/classify.mjs', import.meta.url), join(repo, '.github/ci/classify.mjs'));
    copyFileSync(new URL('../../assets/ci/config/python/classify.json', import.meta.url), join(repo, '.github/ci/classify.json'));
    writeFileSync(join(repo, '.github/ci-setup.json'), JSON.stringify({ protected_paths: [] }));
    for (const f of ['pyproject.toml', 'uv.lock', 'README.md']) writeFileSync(join(repo, f), 'x\n');
    const env = {
      PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 20_000 });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'before');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'README.md'), 'y\n');
    git('commit', '-q', '-am', 'pushed');
    const run = (stepEnv) => {
      const output = join(dir, 'github-output');
      writeFileSync(output, '');
      const res = spawnSync('bash', ['-e', '-c', step.run], {
        cwd: repo, encoding: 'utf8', timeout: 30_000, env: { ...env, RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: output, ...stepEnv },
      });
      assert.equal(res.status, 0, res.stderr);
      return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
    };
    const pushed = run({ EVENT: 'push', PUSH_BEFORE: before });
    assert.equal(pushed.push_base, before, 'the scan reads the pushed range');
    assert.equal(pushed.base, '', 'a secrets task that reads only SCAN_BASE scans the whole tree');
    assert.equal(pushed.code, 'true', 'a push still turns every flag on');
    assert.equal(pushed.docs, 'true');
    // A push that creates the branch, a previous head that the checkout lacks, no value, and an
    // event that is not a push: no base, so the scan reads the whole tree.
    for (const stepEnv of [{ EVENT: 'push', PUSH_BEFORE: '0'.repeat(40) }, { EVENT: 'push', PUSH_BEFORE: 'f'.repeat(40) },
      { EVENT: 'push', PUSH_BEFORE: '' }, { EVENT: 'workflow_dispatch', PUSH_BEFORE: before }]) {
      assert.deepEqual([run(stepEnv).base, run(stepEnv).push_base], ['', ''], JSON.stringify(stepEnv));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The run line of the secrets task in every shape's template before SCAN_PUSH_BASE (commit 2a55b1c).
// A re-run of ci-setup keeps an existing mise.toml, so a repo set up then keeps this task while
// render regenerates ci.yml. The owned workflow must stay correct with it.
const OLDER_SECRETS_RUN = 'if [ -n "${SCAN_BASE:-}" ]; then git log -n 0 --remerge-diff "${SCAN_BASE}..HEAD" >/dev/null && gitleaks git --redact --exit-code 1 --log-opts="--remerge-diff ${SCAN_BASE}..HEAD"; else gitleaks dir --redact --exit-code 1 .; fi';

// The run line of the secrets task in the current template of a shape (a TOML literal string).
function secretsRun(shape) {
  const text = readFileSync(new URL(`../../assets/templates/files/mise.${shape}.toml`, import.meta.url), 'utf8');
  return /\n\[tasks\.secrets\]\n(?:[^[][^\n]*\n)*?run = '([^'\n]*)'\n/.exec(text)[1];
}

test('push: the scan step env of the rendered ci.yml keeps the whole-tree scan of an older secrets task, and the current task scans the range and the tree', (t) => {
  for (const c of ['bash', 'git', 'jq', 'sh']) if (!commandExists(c)) { t.skip(`${c} not on PATH`); return; }
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-older-secrets-'));
  try {
    const env = {
      PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    // A stub gitleaks records each scan by its subcommand.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const log = join(dir, 'gitleaks.log');
    writeFileSync(join(bin, 'gitleaks'), `#!/bin/sh\necho "$1" >> '${log}'\n`, { mode: 0o755 });
    let n = 0;
    for (const [shape, layout] of CASES) {
      const repo = join(dir, `r${n++}`);
      const runnerTemp = join(repo, '..', `t${n}`);
      mkdirSync(join(repo, '.github', 'ci'), { recursive: true });
      mkdirSync(runnerTemp);
      copyFileSync(new URL('../../assets/ci/classify.mjs', import.meta.url), join(repo, '.github/ci/classify.mjs'));
      copyFileSync(new URL(`../../assets/ci/config/${shape}/classify.json`, import.meta.url), join(repo, '.github/ci/classify.json'));
      writeFileSync(join(repo, '.github/ci-setup.json'), JSON.stringify({ protected_paths: [] }));
      writeFileSync(join(repo, 'README.md'), 'x\n');
      const git = (...args) => {
        const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 20_000 });
        assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
        return r.stdout.trim();
      };
      git('init', '-q', '-b', 'main');
      git('add', '-A');
      git('commit', '-q', '-m', 'before');
      const before = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'README.md'), 'y\n');
      git('commit', '-q', '-am', 'pushed');
      // The flags step of the rendered ci.yml, run as GitHub Actions runs it on a push.
      const ci = readWorkflow(render(discovery(shape, layout)).files.get(CI_PATH));
      const flagsJob = layout === 'private-compact' ? 'check' : 'classify';
      const flags = ci.jobs[flagsJob].steps.find((s) => s.id === 'flags');
      const output = join(runnerTemp, 'github-output');
      writeFileSync(output, '');
      const res = spawnSync('bash', ['-e', '-c', flags.run], {
        cwd: repo, encoding: 'utf8', timeout: 30_000,
        env: { ...env, EVENT: 'push', PUSH_BEFORE: before, RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: output },
      });
      assert.equal(res.status, 0, res.stderr);
      const out = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
      // The env of the step that runs the secret scan, with each output reference resolved.
      const scanStep = Object.values(ci.jobs).flatMap((j) => j.steps ?? []).find((s) => /mise run (secrets|check:base)\b/.test(s?.run ?? ''));
      const scanEnv = Object.fromEntries(Object.entries(scanStep.env ?? {}).map(([k, v]) => {
        const m = /^\$\{\{ (?:steps\.flags|needs\.classify)\.outputs\.([a-z_]+) \}\}$/.exec(v);
        assert.ok(m, `${shape} ${layout}: ${k}: ${v}`);
        return [k, out[m[1]] ?? ''];
      }));
      const scans = (run) => {
        rmSync(log, { force: true });
        const r = spawnSync('sh', ['-c', '-e', run], {
          cwd: repo, encoding: 'utf8', timeout: 30_000,
          env: { ...env, PATH: `${bin}:${process.env.PATH}`, GITHUB_EVENT_NAME: 'push', ...scanEnv },
        });
        assert.equal(r.status, 0, `${shape} ${layout}: ${r.stderr}`);
        return readFileSync(log, 'utf8').trim().split('\n');
      };
      assert.deepEqual(scans(OLDER_SECRETS_RUN), ['dir'], `${shape} ${layout}: the older task scans the whole tree`);
      assert.deepEqual(scans(secretsRun(shape)), ['git', 'dir'], `${shape} ${layout}: the current task scans the range, then the tree`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('actionlint accepts every rendered workflow', (t) => {
  if (!commandExists('actionlint')) { t.skip('actionlint not on PATH'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-workflows-'));
  try {
    const shellcheck = commandExists('shellcheck');
    let n = 0;
    for (const [shape, layout] of [...CASES, ['empty', 'public-parallel']]) {
      for (const pinning of ['lockfile', 'sha']) {
        const d = discovery(shape, layout, shape === 'empty' ? { declared_stack: ['typescript'], facts: {} } : {});
        const repo = join(dir, `r${n++}`);
        mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
        const paths = [];
        for (const [p, text] of render(d, pinning).files) {
          writeFileSync(join(repo, p), text);
          paths.push(join(repo, p));
        }
        const args = [...(shellcheck ? [] : ['-shellcheck=']), ...paths];
        const res = spawnSync('actionlint', args, { cwd: repo, encoding: 'utf8', timeout: 60_000 });
        assert.equal(res.status, 0, `${shape} ${layout} ${pinning}:\n${res.stdout}${res.stderr}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
