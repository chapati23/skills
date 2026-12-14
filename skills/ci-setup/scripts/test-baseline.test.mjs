// Tests for the test-baseline check (assets/ci/test-baseline.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countJUnit, judge, REPORT_FILES, seedCommand } from '../assets/ci/test-baseline.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'ci', 'test-baseline.mjs');

function repo(t, baseline) {
  const root = mkdtempSync(join(tmpdir(), 'test-baseline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.github', 'ci'), { recursive: true });
  if (baseline) writeFileSync(join(root, '.github', 'ci', 'test-baseline.json'), JSON.stringify({ schema: 1, ...baseline }));
  return root;
}
function report(root, rel, xml) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), xml);
}
function run(root, args = []) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
}
const readBaseline = (root) => JSON.parse(readFileSync(join(root, '.github', 'ci', 'test-baseline.json'), 'utf8'));

const VITEST = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="5" failures="1" errors="0" time="0.1">
  <testsuite name="a.test.ts" tests="5">
    <testcase classname="a" name="one" time="0.01"/>
    <testcase classname="a" name="two &gt; x" time="0.01">
    </testcase>
    <testcase classname="a" name="skipped one" time="0"><skipped/></testcase>
    <testcase classname="a" name="fails" time="0"><failure message="boom">trace</failure></testcase>
    <!-- <testcase name="commented out"/> -->
    <testcase classname="a" name="cdata"><system-out><![CDATA[<testcase name="fake"/>]]></system-out></testcase>
  </testsuite>
</testsuites>`;

const PYTEST = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="1" failures="0" skipped="1" tests="3">
<testcase classname="t" name="a" time="0.001" /><testcase classname="t" name="b"><skipped type="pytest.skip" message="x">s</skipped></testcase>
<testcase classname="t" name="c"><error message="e">x</error></testcase></testsuite></testsuites>`;

test('countJUnit reads Vitest output; ignores comments and CDATA', () => {
  assert.deepEqual(countJUnit(VITEST), { total: 5, skipped: 1, failures: 1, errors: 0, executed: 4 });
});

test('countJUnit: two comments are cut separately, and an unclosed comment cuts nothing', () => {
  const two = '<!-- <testcase name="x"/> --><testcase name="a"/><!-- <testcase name="y"/> -->';
  assert.equal(countJUnit(two).total, 1);
  const unclosed = '<testcase name="a"/><!-- <testcase name="b"/>';
  assert.equal(countJUnit(unclosed).total, 2);
});

test('countJUnit reads pytest output', () => {
  assert.deepEqual(countJUnit(PYTEST), { total: 3, skipped: 1, failures: 0, errors: 1, executed: 2 });
});

test('countJUnit: an attribute that holds ">" or "/>" does not end the element early', () => {
  const xml = '<testcase name="a > b /> c"><skipped/></testcase><testcase name=\'x\'/>';
  assert.deepEqual(countJUnit(xml), { total: 2, skipped: 1, failures: 0, errors: 0, executed: 1 });
});

test('judge flags a drop in executed tests and a rise in skipped tests', () => {
  assert.deepEqual(judge({ executed: 5, skipped: 0 }, { min_tests: 5, max_skipped: 0 }), []);
  assert.equal(judge({ executed: 4, skipped: 0 }, { min_tests: 5, max_skipped: 0 }).length, 1);
  assert.equal(judge({ executed: 5, skipped: 2 }, { min_tests: 5, max_skipped: 1 }).length, 1);
});

test('CLI passes at the baseline, counting only the reports that the test tasks write', (t) => {
  const root = repo(t, { min_tests: 6, max_skipped: 2 });
  report(root, 'reports/junit-unit.xml', VITEST);
  report(root, 'reports/junit-integration.xml', PYTEST);
  // A planted report, under another name or in a subdirectory, does not raise the count.
  const planted = `<testsuites>${'<testcase name="fake"/>'.repeat(50)}</testsuites>`;
  report(root, 'reports/fake.xml', planted);
  report(root, 'reports/unit/junit-unit.xml', planted);
  const r = run(root, ['reports', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.counts.executed, 6);
  assert.equal(out.counts.skipped, 2);
  assert.equal(out.counts.files, 2);
  assert.deepEqual(REPORT_FILES, ['junit-unit.xml', 'junit-integration.xml']);
});

test('a report file that git tracks fails the check, even when the count would pass; another tracked file does not', (t) => {
  const root = repo(t, { min_tests: 4, max_skipped: 1 });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  report(root, 'reports/junit-unit.xml', VITEST);
  assert.equal(run(root, ['reports']).status, 0, 'untracked reports pass');
  // Repo content under reports/ that no test task writes neither counts nor fails the check.
  report(root, 'reports/q3-summary.md', '# Q3');
  report(root, 'reports/fake.xml', '<testcase name="fake"/>');
  git('add', '-f', 'reports/q3-summary.md', 'reports/fake.xml');
  git('commit', '-q', '-m', 'repo content under reports');
  assert.equal(run(root, ['reports']).status, 0, 'a tracked file outside REPORT_FILES passes');
  report(root, 'reports/junit-integration.xml', '<testcase name="fake"/>');
  git('add', '-f', 'reports/junit-integration.xml');
  git('commit', '-q', '-m', 'plant a report');
  const r = run(root, ['reports']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FAIL git tracks report files in reports: reports\/junit-integration\.xml\. A committed report can raise the test count/);
  assert.doesNotMatch(r.stderr, /q3-summary|fake\.xml/);
  assert.equal(run(root, ['reports', '--seed']).status, 1, '--seed refuses a tracked report too');
});

// Nothing outside the work tree is tracked: a reports directory there counts as before.
test('a reports directory outside the work tree counts its reports (absolute path and ../out)', (t) => {
  const root = repo(t, { min_tests: 4, max_skipped: 1 });
  const r0 = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(r0.status, 0, r0.stderr);
  const outside = mkdtempSync(join(tmpdir(), 'test-baseline-out-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  report(outside, 'junit-unit.xml', VITEST);
  // A sibling of the repo, named relative to the repo root.
  report(root, '../' + basename(root) + '-out/junit-unit.xml', VITEST);
  t.after(() => rmSync(join(root, '..', `${basename(root)}-out`), { recursive: true, force: true }));
  for (const dir of [outside, `../${basename(root)}-out`]) {
    const r = run(root, [dir, '--json']);
    assert.equal(r.status, 0, `${dir}: ${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).counts.executed, 4, dir);
  }
  // A reports directory that does not exist outside the work tree counts as zero tests.
  const absent = run(root, [join(outside, 'none'), '--json']);
  assert.equal(absent.status, 1, absent.stderr);
  assert.match(absent.stderr, /executed tests dropped: 0 < min_tests 4/);
});

test('CLI exits 1 when executed tests drop below min_tests', (t) => {
  const root = repo(t, { min_tests: 5, max_skipped: 5 });
  report(root, 'reports/junit-unit.xml', VITEST);
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /executed tests dropped: 4 < min_tests 5/);
});

test('CLI exits 1 when skipped tests rise above max_skipped', (t) => {
  const root = repo(t, { min_tests: 4, max_skipped: 0 });
  report(root, 'reports/junit-unit.xml', VITEST);
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /skipped tests rose: 1 > max_skipped 0/);
});

test('--update raises min_tests and never lowers it', (t) => {
  const root = repo(t, { min_tests: 2, max_skipped: 3 });
  report(root, 'reports/junit-unit.xml', VITEST);
  const up = run(root, ['--update']);
  assert.equal(up.status, 0, up.stderr);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 4, max_skipped: 3 });
  rmSync(join(root, 'reports'), { recursive: true });
  report(root, 'reports/junit-unit.xml', PYTEST);
  const down = run(root, ['--update']);
  assert.equal(down.status, 1, 'the check still fails after --update');
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 4, max_skipped: 3 });
});

test('an absent reports dir with min_tests 0 passes; with min_tests above 0 it fails', (t) => {
  const zero = repo(t, { min_tests: 0, max_skipped: 0 });
  assert.equal(run(zero, ['reports']).status, 0);
  const some = repo(t, { min_tests: 1, max_skipped: 0 });
  assert.equal(run(some, ['reports']).status, 1);
});

test('a baseline of 0 passes with no tests and fails once tests ran, naming the seed command', (t) => {
  assert.deepEqual(judge({ executed: 0, skipped: 0, files: 0 }, { min_tests: 0, max_skipped: 0 }), []);
  assert.deepEqual(judge({ executed: 0, skipped: 0, files: 2 }, { min_tests: 0, max_skipped: 0 }), []);
  const root = repo(t, { min_tests: 0, max_skipped: 1 });
  report(root, 'reports/junit-unit.xml', VITEST);
  const r = run(root, ['reports']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FAIL 4 tests executed, but the baseline has min_tests 0: seed it after the test tasks with node \.github\/ci\/test-baseline\.mjs reports --seed --require-reports, and commit \.github\/ci\/test-baseline\.json in the same pull request as the first tests/);
  // The seed (or --update) in the same pull request clears it.
  assert.equal(run(root, ['reports', '--seed', '--require-reports']).status, 0);
  assert.equal(run(root, ['reports']).status, 0);
});

test('the zero-baseline message names a seed command with the reports directory and baseline file that the check used', (t) => {
  const root = repo(t);
  mkdirSync(join(root, 'ci'));
  writeFileSync(join(root, 'ci', 'my base.json'), JSON.stringify({ schema: 1, min_tests: 0, max_skipped: 1 }));
  report(root, 'out/junit/junit-unit.xml', VITEST);
  const args = ['out/junit', '--baseline', 'ci/my base.json'];
  const r = run(root, args);
  assert.equal(r.status, 1);
  const cmd = "node .github/ci/test-baseline.mjs out/junit --baseline 'ci/my base.json' --seed --require-reports";
  assert.ok(r.stderr.includes(`seed it after the test tasks with ${cmd}, and commit ci/my base.json`), r.stderr);
  assert.equal(seedCommand(), 'node .github/ci/test-baseline.mjs reports --seed --require-reports');
  // Following the command clears the check that failed.
  const seeded = spawnSync('sh', ['-c', cmd.replace('.github/ci/test-baseline.mjs', '"$0"'), SCRIPT], { cwd: root, encoding: 'utf8' });
  assert.equal(seeded.status, 0, seeded.stderr);
  assert.equal(run(root, args).status, 0);
});

test('a missing or invalid baseline and bad usage exit 2', (t) => {
  const root = repo(t, null);
  assert.equal(run(root).status, 2);
  writeFileSync(join(root, '.github', 'ci', 'test-baseline.json'), JSON.stringify({ schema: 1, min_tests: -1, max_skipped: 0 }));
  assert.equal(run(root).status, 2);
  assert.equal(run(root, ['--nope']).status, 2);
});

test('--baseline names another file', (t) => {
  const root = repo(t, null);
  writeFileSync(join(root, 'b.json'), JSON.stringify({ schema: 1, min_tests: 0, max_skipped: 0 }));
  assert.equal(run(root, ['--baseline', 'b.json']).status, 0);
});

test('--seed sets min_tests and max_skipped from the current counts and records reports_expected', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: false });
  report(root, 'reports/junit-unit.xml', VITEST);
  assert.equal(run(root).status, 1, 'the seeded template fails on a skipped test before --seed');
  const seed = run(root, ['--seed']);
  assert.equal(seed.status, 0, seed.stderr);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 4, max_skipped: 1, reports_expected: true });
  assert.equal(run(root).status, 0, 'unchanged code passes after --seed');
});

test('--seed without reports records reports_expected false; zero reports then pass', (t) => {
  const root = repo(t, { min_tests: 3, max_skipped: 0 });
  const seed = run(root, ['--seed']);
  assert.equal(seed.status, 0, seed.stderr);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 0, max_skipped: 0, reports_expected: false });
  assert.equal(run(root).status, 0);
});

test('--update never changes max_skipped or reports_expected', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: false });
  report(root, 'reports/junit-unit.xml', VITEST);
  const up = run(root, ['--update']);
  assert.equal(up.status, 1, 'one skipped test still exceeds max_skipped 0');
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 4, max_skipped: 0, reports_expected: false });
});

test('zero report files fail only when reports_expected is true', (t) => {
  const expected = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: true });
  const r = run(expected, ['reports']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no JUnit report files found/);
  const notExpected = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: false });
  assert.equal(run(notExpected, ['reports']).status, 0);
});

test('--seed --require-reports exits 1 and writes nothing when no report file exists (X4)', (t) => {
  const root = repo(t, { min_tests: 3, max_skipped: 0, reports_expected: false });
  const r = run(root, ['--seed', '--require-reports']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--require-reports: no JUnit report files in reports/);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 3, max_skipped: 0, reports_expected: false });
});

test('--seed --require-reports exits 1 when the reports hold 0 executed tests (include patterns match nothing)', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: false });
  report(root, 'reports/junit-unit.xml', '<?xml version="1.0"?><testsuites name="vitest tests" tests="0" failures="0"></testsuites>');
  const r = run(root, ['--seed', '--require-reports']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /hold 0 executed tests/);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 0, max_skipped: 0, reports_expected: false });
  // Without the flag a repo that has no tests yet seeds as before.
  const seeded = run(root, ['--seed']);
  assert.equal(seeded.status, 0, seeded.stderr);
});

test('--seed --require-reports seeds as --seed when reports exist', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0, reports_expected: false });
  report(root, 'reports/junit-unit.xml', VITEST);
  const r = run(root, ['--seed', '--require-reports']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readBaseline(root), { schema: 1, min_tests: 4, max_skipped: 1, reports_expected: true });
});

test('--require-reports without --seed exits 2', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0 });
  const r = run(root, ['--require-reports']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--require-reports needs --seed/);
});

test('--help prints the whole header, including --require-reports and the exit codes', (t) => {
  const r = run(repo(t, null), ['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--require-reports/);
  assert.match(r.stdout, /nested in another testcase\. Quarantined tests count as skipped when the reporter marks them\n\/\/ skipped\.\n$/);
});

test('--seed with --update, and a non-boolean reports_expected, exit 2 without writing', (t) => {
  const root = repo(t, { min_tests: 0, max_skipped: 0 });
  assert.equal(run(root, ['--seed', '--update']).status, 2);
  writeFileSync(join(root, '.github', 'ci', 'test-baseline.json'), JSON.stringify({ schema: 1, min_tests: 0, max_skipped: 0, reports_expected: 'yes' }));
  report(root, 'reports/junit-unit.xml', VITEST);
  assert.equal(run(root, ['--seed']).status, 2);
  assert.equal(readBaseline(root).reports_expected, 'yes');
});
