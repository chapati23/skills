// Canary PR fault cases (report section "9. Validation protocol", stage 9).
//
// Each case is one commit on the Canary PR branch. A case gives the file changes to write, the
// expected `gh pr checks` bucket for each job id of the layout, and for a negative case the
// steps whose conclusion proves that the planted fault ran (`expectSteps`).
//
// Slice 1 builds these cases:
//   a  clean            the jobs of a source change pass; workflows skips. No shape runs a
//                       counted test, except rust unless the base branch's test baseline has min_tests 0
//   b  lint error       typescript: a file with a `debugger` statement and bad formatting;
//                       python: a file with an unused import (F401) and bad formatting;
//                       docs-repo: a shell script with a shellcheck error (SC2045)
//                       rust: an integration test file with an unused import and bad formatting;
//   d  failing test     typescript: a test that expects 1 to be 2 (Vitest import, or Jest
//                       globals in a Jest repo); python: a pytest test that calls pytest.fail;
//                       rust: an integration test that returns Err, so the unit step passes
//                       and the integration step fails
//   e  docs-only        only a Markdown file changes
//   f  workflow touch   typescript, python and rust: a comment line appended to
//                       .github/workflows/ci.yml.
//                       Only an owner session can push it, because the Agent account has no
//                       `workflow` scope.
// Cases c and g to m are out of slice 1. Their checks run offline in this slice (fixtures and
// generator invariants); `OUT_OF_SLICE` lists them so callers can report them as not run.
//
// The enabled checks come from the render report: a job whose Change flag the Classifier
// forces off (`jobs.forced_off_flags`, for example `code` in an empty repo with a Declared
// stack, or `e2e` without Playwright) or that the report lists in `jobs.unproven` always
// skips. A case expects `skipping` for such a job, and never lists it in `mustRun`. Cases b and
// d prove a code job, so they do not run while `code` is forced off: `buildCase` returns them
// with `notRun` set, and the caller reports them as not run (unproven). Case f proves the
// workflows job, so it runs then too (a dormant stack): the code jobs skip, and each step that
// needs a forced-off flag must conclude `skipped`.
// Each case expects what the Classifier does for its files: `assert` accepts no skip where
// a case expects `pass`.
//
// Assumptions that other generated files must meet:
// - The seeded Vitest `unit` project includes `src/**/*.test.ts` (case d).
// - pytest collects `tests/test_*.py` (its default when the repo sets no `testpaths`), and
//   pytest is importable in the project environment (case d calls pytest.fail).
// - The seeded Biome config keeps the defaults for quotes (double) and semicolons (always), so
//   the case files of a, d and e pass `biome ci`.
// - The Classifier marks `*.ts`, `*.py` and `*.sh` as `code`, and `docs/**` Markdown as `docs`.
// - The job templates name the steps that `expectSteps` lists (assets/templates/workflows/jobs).
// - Cargo discovers every `tests/*.rs` file of a package as an integration test target unless
//   the package sets `autotests = false` (the rust cases a, b and d). The rust case files go in
//   one crate: the root package, or else the first workspace member with autotests on
//   (`rustCaseCrate`). With no such member, cases a, b and d are not run.
// - The rust lint task runs clippy with `--all-targets -- -D warnings`, so it lints the
//   integration test files, and the test tasks split the targets with nextest: `not kind(test)`
//   for the unit step and `kind(test)` for the integration step.

import { JOBS, LAYOUTS, CI_OK_JOB } from './constants.mjs';

export const OUT_OF_SLICE = ['c', 'g', 'h', 'i', 'j', 'k', 'l', 'm'];

// Buckets that `gh pr checks --json bucket` reports.
export const BUCKETS = ['pass', 'fail', 'pending', 'skipping', 'cancel'];

// The Change flag that gates each skippable job (render-workflows.mjs, JOB_FLAG). The render
// report's `jobs.list` gives the same map; this copy serves a report without that list.
export const JOB_FLAGS = { test: 'code', e2e: 'e2e', workflows: 'workflows' };

// The test runners that case d can plant a test for.
export const TEST_RUNNERS = ['vitest', 'jest', 'pytest', 'nextest'];

// Cases that prove a code job. They need the `code` flag.
const NEEDS_CODE = ['b', 'd'];

// Jobs that CI-OK accepts as skipped (report section "2.4 The ci-ok job": the `$flag` map).
export function skippableJobs(layout) {
  if (layout === LAYOUTS.PUBLIC) return ['test', 'e2e', 'workflows'];
  if (layout === LAYOUTS.PRIVATE) return ['e2e'];
  throw new Error(`unknown layout: ${layout}`);
}

const TS_CLEAN = 'export const ciSetupCanary = true;\n';
// Biome reports `noDebugger` and a format difference. tsc and the tests still pass.
const TS_LINT_FAULT = 'export function ciSetupCanaryLint(  ) {debugger\nreturn 1}\n';
// One line per statement, so the file passes `biome ci` with any indent setting.
const TS_FAILING_TEST = {
  vitest: [
    'import { expect, test } from "vitest";',
    '',
    'test("ci-setup canary fails on purpose", () => expect(1).toBe(2));',
    '',
  ].join('\n'),
  // Jest provides `test` and `expect` as globals; an import of vitest would fail first.
  jest: 'test("ci-setup canary fails on purpose", () => expect(1).toBe(2));\n',
};
// The Python files that must pass lint and the type check also pass common strict rule sets:
// - a module docstring that ends with a period (pydocstyle);
// - a PEP 723 script block, which ruff's INP001 (implicit namespace package) and ERA001
//   (commented-out code) skip, so a case file in a directory without __init__.py passes;
// - no comparison of constants and no magic value (PLR0133, PLR2004, pyright strict
//   reportUnnecessaryComparison): case d fails through pytest.fail with a message.
const PY_SCRIPT_BLOCK = '# /// script\n# dependencies = []\n# ///\n';
const PY_CLEAN = `${PY_SCRIPT_BLOCK}"""ci-setup canary file."""\n\nCI_SETUP_CANARY = True\n`;
// ruff check reports F401 (unused import) and ruff format --check a format difference. The type
// checker and the tests still pass: the function has a return annotation.
const PY_LINT_FAULT = 'import os\ndef ci_setup_canary_lint( ) -> int:\n    return 1\n';
const PY_FAILING_TEST = {
  pytest: [
    '# /// script',
    '# dependencies = []',
    '# ///',
    '"""ci-setup canary test."""',
    '',
    'import pytest',
    '',
    '',
    'def test_ci_setup_canary_fails_on_purpose() -> None:',
    '    """Fail on purpose."""',
    '    pytest.fail("ci-setup canary: this test fails on purpose")',
    '',
  ].join('\n'),
};
// The Rust files that must pass lint (a and d) start with a crate doc and keep each test in a
// `#[cfg(test)]` module, so they also pass clippy's pedantic and nursery groups and
// clippy::tests_outside_test_module. Case d returns Err instead of panicking (clippy::panic).
const RS_CLEAN = [
  '//! ci-setup canary: a passing integration test.',
  '',
  '#[cfg(test)]',
  'mod ci_setup_canary {',
  '    #[test]',
  '    fn ci_setup_canary_runs() {}',
  '}',
  '',
].join('\n');
// Case a while the test baseline has min_tests 0: test-baseline fails as soon as one test
// executes, so the file is an integration test target that compiles and holds no test. A run of
// cargo-nextest 0.9.152 passed it with 0 tests in the JUnit report.
const RS_CLEAN_NO_TEST = '//! ci-setup canary: an integration test target without a test.\n';
// clippy denies the unused import (unused_imports under -D warnings), and rustfmt reports a
// format difference. The file builds, and it holds no test, so the test steps still pass.
const RS_LINT_FAULT = '//! ci-setup canary: a lint error.\nuse std::collections::HashMap;\nfn ci_setup_canary_lint( )->u32{1}\n';
const RS_FAILING_TEST = {
  nextest: [
    '//! ci-setup canary: an integration test that fails on purpose.',
    '',
    '#[cfg(test)]',
    'mod ci_setup_canary {',
    '    #[test]',
    '    fn ci_setup_canary_fails() -> Result<(), String> {',
    '        Err(String::from("ci-setup canary: this test fails on purpose"))',
    '    }',
    '}',
    '',
  ].join('\n'),
};
const SH_CLEAN = '#!/usr/bin/env bash\nset -euo pipefail\necho "ci-setup canary"\n';
// SC2045 (error level): iterating over ls output.
const SH_LINT_FAULT = '#!/usr/bin/env bash\nfor f in $(ls ./*.md); do echo "$f"; done\n';
const DOC_PAGE = '# ci-setup canary\n\nThis file belongs to a Canary PR. The skill closes the PR and deletes it.\n';
const WORKFLOW_COMMENT = '# ci-setup canary: workflow touch\n';

// `flag`: a step that runs only when this Change flag is true. While the Classifier forces the
// flag off, the step must conclude `skipped`.
const step = (job, name, conclusion, flag = null) => ({ job, step: name, conclusion, ...(flag ? { flag } : {}) });
// The private layout runs every stack task in one step, so the step proof there is weaker:
// check:base passed (the install of mise and the tools worked) and check:stack failed.
const PRIVATE_STACK_FAILS = [step('check', 'check:base', 'success'), step('check', 'check:stack', 'failure')];

// expect: job id -> bucket, per layout. A job that the layout does not have is ignored.
// expectSteps: shape -> layout -> steps whose conclusion `assert` reads from `gh run view`.
const CASES = {
  a: {
    name: 'clean',
    shapes: {
      typescript: [{ path: 'src/ci-setup-canary.ts', content: TS_CLEAN }],
      python: [{ path: 'src/ci_setup_canary.py', content: PY_CLEAN }],
      rust: [{ path: 'tests/ci_setup_canary.rs', content: RS_CLEAN, zeroBaselineContent: RS_CLEAN_NO_TEST, inCrate: true }],
      'docs-repo': [{ path: 'scripts/ci-setup-canary.sh', content: SH_CLEAN }],
    },
    // A source file sets no workflows flag, so the workflows job skips.
    expect: {
      [LAYOUTS.PUBLIC]: { classify: 'pass', lint: 'pass', test: 'pass', e2e: 'pass', workflows: 'skipping', [CI_OK_JOB]: 'pass' },
      [LAYOUTS.PRIVATE]: { check: 'pass', e2e: 'pass', [CI_OK_JOB]: 'pass' },
    },
    mustRun: [],
  },
  b: {
    name: 'lint error',
    shapes: {
      typescript: [{ path: 'src/ci-setup-canary-lint.ts', content: TS_LINT_FAULT }],
      python: [{ path: 'src/ci_setup_canary_lint.py', content: PY_LINT_FAULT }],
      rust: [{ path: 'tests/ci_setup_canary_lint.rs', content: RS_LINT_FAULT, inCrate: true }],
      'docs-repo': [{ path: 'scripts/ci-setup-canary-lint.sh', content: SH_LINT_FAULT }],
    },
    expect: {
      [LAYOUTS.PUBLIC]: { classify: 'pass', lint: 'fail', test: 'pass', e2e: 'pass', workflows: 'skipping', [CI_OK_JOB]: 'fail' },
      [LAYOUTS.PRIVATE]: { check: 'fail', e2e: 'pass', [CI_OK_JOB]: 'fail' },
    },
    expectSteps: {
      typescript: {
        [LAYOUTS.PUBLIC]: [step('lint', 'install', 'success'), step('lint', 'biome', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
      python: {
        [LAYOUTS.PUBLIC]: [step('lint', 'install', 'success'), step('lint', 'ruff', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
      rust: {
        [LAYOUTS.PUBLIC]: [step('lint', 'install', 'success'), step('lint', 'clippy and rustfmt', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
      'docs-repo': {
        [LAYOUTS.PUBLIC]: [step('lint', 'docs lint', 'success'), step('lint', 'shell lint', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
    },
    mustRun: [],
  },
  d: {
    name: 'failing test',
    shapes: {
      typescript: [{ path: 'src/ci-setup-canary.test.ts', content: TS_FAILING_TEST }],
      python: [{ path: 'tests/test_ci_setup_canary.py', content: PY_FAILING_TEST }],
      rust: [{ path: 'tests/ci_setup_canary_fails.rs', content: RS_FAILING_TEST, inCrate: true }],
    },
    expect: {
      [LAYOUTS.PUBLIC]: { classify: 'pass', lint: 'pass', test: 'fail', e2e: 'pass', workflows: 'skipping', [CI_OK_JOB]: 'fail' },
      [LAYOUTS.PRIVATE]: { check: 'fail', e2e: 'pass', [CI_OK_JOB]: 'fail' },
    },
    expectSteps: {
      typescript: {
        [LAYOUTS.PUBLIC]: [step('test', 'install', 'success'), step('test', 'unit', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
      python: {
        [LAYOUTS.PUBLIC]: [step('test', 'install', 'success'), step('test', 'unit', 'failure')],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
      // An integration test target: the unit step (nextest `not kind(test)`) passes, and the
      // integration step (`kind(test)`) fails.
      rust: {
        [LAYOUTS.PUBLIC]: [
          step('test', 'install', 'success'), step('test', 'unit', 'success'), step('test', 'integration', 'failure'),
        ],
        [LAYOUTS.PRIVATE]: PRIVATE_STACK_FAILS,
      },
    },
    mustRun: [],
  },
  e: {
    name: 'docs-only',
    shapes: {
      typescript: [{ path: 'docs/ci-setup-canary.md', content: DOC_PAGE }],
      python: [{ path: 'docs/ci-setup-canary.md', content: DOC_PAGE }],
      rust: [{ path: 'docs/ci-setup-canary.md', content: DOC_PAGE }],
      'docs-repo': [{ path: 'docs/ci-setup-canary.md', content: DOC_PAGE }],
    },
    expect: {
      [LAYOUTS.PUBLIC]: { classify: 'pass', lint: 'pass', test: 'skipping', e2e: 'skipping', workflows: 'skipping', [CI_OK_JOB]: 'pass' },
      [LAYOUTS.PRIVATE]: { check: 'pass', e2e: 'skipping', [CI_OK_JOB]: 'pass' },
    },
    mustRun: [],
  },
  f: {
    name: 'workflow touch',
    ownerOnly: true,
    shapes: {
      typescript: [{ path: '.github/workflows/ci.yml', append: WORKFLOW_COMMENT }],
      python: [{ path: '.github/workflows/ci.yml', append: WORKFLOW_COMMENT }],
      rust: [{ path: '.github/workflows/ci.yml', append: WORKFLOW_COMMENT }],
    },
    // A workflow file turns every Change flag on (minus the forced-off flags), so every
    // enabled job runs.
    expect: {
      [LAYOUTS.PUBLIC]: { classify: 'pass', lint: 'pass', test: 'pass', e2e: 'pass', workflows: 'pass', [CI_OK_JOB]: 'pass' },
      [LAYOUTS.PRIVATE]: { check: 'pass', e2e: 'pass', [CI_OK_JOB]: 'pass' },
    },
    expectSteps: {
      typescript: {
        [LAYOUTS.PUBLIC]: [step('workflows', 'workflow lint', 'success'), step('test', 'unit', 'success')],
        [LAYOUTS.PRIVATE]: [step('check', 'check:base', 'success'), step('check', 'check:stack', 'success', 'code')],
      },
      python: {
        [LAYOUTS.PUBLIC]: [step('workflows', 'workflow lint', 'success'), step('test', 'unit', 'success')],
        [LAYOUTS.PRIVATE]: [step('check', 'check:base', 'success'), step('check', 'check:stack', 'success', 'code')],
      },
      rust: {
        [LAYOUTS.PUBLIC]: [step('workflows', 'workflow lint', 'success'), step('test', 'unit', 'success')],
        [LAYOUTS.PRIVATE]: [step('check', 'check:base', 'success'), step('check', 'check:stack', 'success', 'code')],
      },
    },
    mustRun: ['test', 'e2e', 'workflows'],
  },
};

export function caseIds() {
  return Object.keys(CASES);
}

export function caseIdsFor(shape) {
  return Object.keys(CASES).filter((id) => CASES[id].shapes[shape]);
}

// True when a `gh run view` step name is the step that an expectation names: the same name,
// or the name followed by a space (for example "check:stack (install, lint, ...)").
export function stepMatches(actualName, expectedName) {
  return actualName === expectedName || String(actualName).startsWith(`${expectedName} `);
}

// The crate that takes the rust case files: the root package, or else the first workspace
// member with autotests on. discover lists the root package first. Returns the crate directory
// relative to the repo root ('.' for the root), '.' when the repo has no Cargo.toml yet (a
// Declared rust stack: the code flag stays off), or null when no member has autotests on.
export function rustCaseCrate(rustFacts) {
  // discover records root_manifest null and no member for a repo without a root Cargo.toml.
  if (!rustFacts || !Array.isArray(rustFacts.members) || rustFacts.root_manifest == null) return '.';
  const member = rustFacts.members.find((m) => m && m.autotests !== false);
  return member ? member.path : null;
}

// A crate directory for the case files: relative, inside the repo, '/' separated.
export function checkCrateDir(dir) {
  if (typeof dir !== 'string' || dir === '' || dir.startsWith('/') || dir.includes('\\')
      || dir.split('/').some((p) => p === '..' || p === '')) {
    throw new Error(`bad crate directory: ${JSON.stringify(dir)} (a relative path inside the repo, such as . or crates/core)`);
  }
  return dir.replace(/^\.\//, '');
}

function inCratePath(crate, p) {
  const dir = checkCrateDir(crate);
  return dir === '.' ? p : `${dir}/${p}`;
}

function notRunReason(id, { forcedOffFlags, testRunner, shape, shapeChanges = [], crate }) {
  if (NEEDS_CODE.includes(id) && forcedOffFlags.includes('code')) {
    return 'the Classifier forces the code flag off (no stack files yet), so no code job runs';
  }
  if (shapeChanges.some((ch) => ch.inCrate) && crate === null) {
    return 'no package of the workspace has autotests on, so cargo builds no file under tests/';
  }
  if (id === 'd' && !TEST_RUNNERS.includes(testRunner)) {
    return `no known test runner (${testRunner ?? 'none'}); the case plants a Vitest, Jest, pytest or nextest test`;
  }
  if (shapeChanges.some((ch) => typeof ch.content === 'object' && !Object.hasOwn(ch.content, testRunner))) {
    return `the case plants no ${testRunner} test in a ${shape} repo`;
  }
  return null;
}

// Returns { id, name, ownerOnly, notRun, changes, expect, expectSteps, mustRun, skippable,
// offJobs, jobs }. `notRun` is null, or the reason the case cannot prove anything here; the
// caller then pushes nothing and reports the case as not run (unproven).
// `jobs` overrides the job list (for example a typescript repo without an e2e job).
// `offJobs` lists the jobs that always skip (forced-off flags and unproven jobs).
// `forcedOffFlags` lists the Change flags that the Classifier forces off.
// `testRunner` is the repo's test runner (`vitest`, `jest`, `pytest` or `nextest`); case d
// needs one of them.
// `crate` (rust) is the crate directory for the case files under tests/ (`rustCaseCrate`):
// undefined means the root, and null means that no crate can take them (cases a, b and d are
// then not run).
// `minTests` is min_tests of the test baseline on the base branch, or null when unknown. With 0,
// a change that has `zeroBaselineContent` plants that content (rust case a).
export function buildCase(id, { shape, layout, jobs, offJobs = [], forcedOffFlags = [], testRunner, crate, minTests = null } = {}) {
  if (OUT_OF_SLICE.includes(id)) throw new Error(`case ${id} is out of slice 1`);
  const c = CASES[id];
  if (!c) throw new Error(`unknown case: ${id}`);
  if (!JOBS[shape]) throw new Error(`unsupported shape for a Canary PR: ${shape}`);
  const layoutJobs = JOBS[shape][layout];
  if (!layoutJobs) throw new Error(`unknown layout: ${layout}`);
  const shapeChanges = c.shapes[shape];
  if (!shapeChanges) throw new Error(`case ${id} (${c.name}) does not apply to shape ${shape}`);
  const jobList = jobs && jobs.length ? layoutJobs.filter((j) => jobs.includes(j)) : layoutJobs;
  const off = jobList.filter((j) => offJobs.includes(j) || forcedOffFlags.includes(JOB_FLAGS[j]));
  const expect = {};
  for (const job of jobList) {
    const bucket = c.expect[layout][job];
    if (!bucket) throw new Error(`case ${id} has no expectation for job ${job} (${layout})`);
    expect[job] = off.includes(job) ? 'skipping' : bucket;
  }
  const notRun = notRunReason(id, { forcedOffFlags, testRunner, shape, shapeChanges, crate });
  const changes = notRun ? [] : shapeChanges.map(({ inCrate, zeroBaselineContent, ...ch }) => ({
    ...ch,
    path: inCrate ? inCratePath(crate ?? '.', ch.path) : ch.path,
    ...(typeof ch.content === 'object' ? { content: ch.content[testRunner] } : {}),
    ...(minTests === 0 && zeroBaselineContent !== undefined ? { content: zeroBaselineContent } : {}),
  }));
  const expectSteps = (c.expectSteps?.[shape]?.[layout] || [])
    .filter((s) => jobList.includes(s.job) && !off.includes(s.job))
    .map((s) => (s.flag && forcedOffFlags.includes(s.flag) ? { ...s, conclusion: 'skipped' } : s));
  return {
    id,
    name: c.name,
    ownerOnly: Boolean(c.ownerOnly),
    notRun,
    changes,
    expect,
    expectSteps: expectSteps.map((s) => ({ ...s })),
    mustRun: c.mustRun.filter((j) => jobList.includes(j) && !off.includes(j)),
    skippable: skippableJobs(layout).filter((j) => jobList.includes(j)),
    offJobs: off,
    jobs: jobList,
  };
}

// Compares the actual buckets ({job: bucket}) with a built case.
// Returns { ok, results: [{job, expected, actual, ok, reason}] }.
export function compareBuckets(built, actual) {
  const results = [];
  for (const job of built.jobs) {
    const expected = built.expect[job];
    const got = actual[job] ?? 'missing';
    const ok = got === expected;
    const reason = ok ? null : `expected ${expected}, got ${got}`;
    results.push({ job, expected, actual: got, ok, reason });
  }
  return { ok: results.every((r) => r.ok), results };
}

// Compares the step conclusions of the case runs with `built.expectSteps`.
// `jobs` is the flat list of `gh run view --json jobs` job objects of every run of the head.
// Returns a list of problems (empty when every expected step has its conclusion).
export function compareSteps(built, jobs) {
  const problems = [];
  for (const s of built.expectSteps) {
    const job = jobs.find((j) => j.name === s.job);
    if (!job) { problems.push(`job ${s.job} not found in the run jobs`); continue; }
    const st = (job.steps || []).find((x) => stepMatches(x.name, s.step));
    if (!st) { problems.push(`step "${s.step}" of job ${s.job} not found`); continue; }
    if (st.conclusion !== s.conclusion) {
      problems.push(`step "${st.name}" of job ${s.job}: expected ${s.conclusion}, got ${st.conclusion ?? 'none'}`);
    }
  }
  return problems;
}
