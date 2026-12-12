// Tests of remote.mjs and lib/github.mjs. No network: a stub runner answers each "gh api" path
// from a fixture under tests/fixtures/github, in the text form that "gh api --include" prints.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, main, readFacts, runGh } from './remote.mjs';
import { NAME_CAP, parseResponse, percentile, renderFacts } from './lib/github.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'tests', 'fixtures', 'github');
const REPO = 'octo-org/widget';
const BASE = 'repos/' + REPO;
const RUNS = BASE + '/actions/runs?event=pull_request&status=completed&per_page=50';
const RULES = (branch) => BASE + '/rules/branches/' + branch + '?per_page=100';

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES, name + '.json'), 'utf8'));

// The result of spawnSync for one fixture entry.
function respond(entry) {
  if (entry.error) return { status: null, stdout: '', stderr: '', error: Object.assign(new Error(entry.error), { code: entry.error }) };
  const headers = Object.entries(entry.headers ?? {}).map(([k, v]) => k + ': ' + v + '\r\n').join('');
  const body = entry.raw ?? JSON.stringify(entry.body);
  return { status: entry.http < 300 ? 0 : 1, stdout: 'HTTP/2.0 ' + entry.http + ' X\r\nContent-Type: application/json\r\n' + headers + '\r\n' + body, stderr: '' };
}

// A request that the fixture does not list fails the test: a wrong path must never pass as a
// permission result. A fixture lists each expected 404 itself; "*" answers every path.
function stub(spec) {
  const calls = [];
  const unexpected = [];
  const runner = (path) => {
    calls.push(path);
    const entry = spec[path] ?? spec['*'];
    if (entry === undefined) {
      unexpected.push(path);
      throw new Error('request not in the fixture: ' + path);
    }
    return respond(entry);
  };
  return { runner, calls, unexpected };
}

function cli(argv, spec) {
  const { runner, calls, unexpected } = stub(spec);
  let stdout = '';
  let stderr = '';
  const code = main(argv, { runner, stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } } });
  assert.deepEqual(unexpected, [], 'requests that the fixture does not list');
  return { code, stdout, stderr, calls };
}

const facts = (name, opts = {}) => {
  const { runner, calls } = stub(fixture(name));
  return { report: readFacts({ repo: REPO, runner, ...opts }), calls };
};
const unknownFacts = (report) => Object.fromEntries(report.unknown.map((u) => [u.fact, u.reason]));

test('rules present: the rules of all rulesets add up, and every fact is read', () => {
  const { report, calls } = facts('rules-present');
  assert.deepEqual(report.unknown, []);
  assert.deepEqual(report.branch, { name: 'main', source: 'default' });
  assert.deepEqual(report.repository.merge, { allowed_methods: ['squash', 'rebase'], auto_merge: true, delete_branch_on_merge: true });
  assert.deepEqual(report.rules, {
    count: 7,
    pull_request: { required: true, required_approving_review_count: 2 },
    required_status_checks: {
      contexts: ['build (ubuntu-latest)', 'check / gate'],
      checks: [{ context: 'build (ubuntu-latest)', app_id: 15368 }, { context: 'check / gate', app_id: null }],
      strict: true,
    },
    force_push_blocked: true,
    deletion_blocked: true,
    merge_queue: true,
    other_types: ['required_linear_history'],
  });
  assert.deepEqual(report.classic_protection, {
    protected: true,
    required_status_checks: { contexts: ['lint'], checks: [{ context: 'lint', app_id: null }], enforcement_level: 'everyone' },
    details: { pull_request_required: true, required_approving_review_count: 1, pull_request_bypass: false, strict: false, force_push_blocked: true, deletion_blocked: false, enforce_admins: false },
  });
  assert.deepEqual(calls, [BASE, BASE + '/branches/main', RULES('main'), BASE + '/branches/main/protection', RUNS]);
});

test('CI runs: counts by conclusion, nearest-rank median and p90, re-runs, per workflow path', () => {
  const { report } = facts('rules-present');
  assert.deepEqual(report.ci_runs.sample, { event: 'pull_request', status: 'completed', requested: 50, returned: 7, total_count: 7 });
  assert.deepEqual(report.ci_runs.workflows, [
    { name: 'Check', path: '.github/workflows/check.yml', runs: 4, conclusions: { cancelled: 1, failure: 1, success: 2 },
      duration_seconds: { measured: 4, median: 60, p90: 200 }, reruns: 1 },
    { name: 'Docs', path: '.github/workflows/docs.yml', runs: 3, conclusions: { none: 1, success: 2 },
      duration_seconds: { measured: 2, median: 20, p90: 40 }, reruns: 1 },
  ]);
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5], 90), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
});

test('no rules: an empty rule list is read as "no rule", the protection call is not made, exit 0', () => {
  const { report, calls } = facts('no-rules');
  assert.deepEqual(report.unknown, []);
  assert.equal(report.rules.pull_request.required, false);
  assert.deepEqual(report.rules.required_status_checks.contexts, []);
  assert.deepEqual(report.classic_protection, { protected: false, required_status_checks: { contexts: [], checks: [], enforcement_level: 'off' }, details: null });
  assert.ok(!calls.includes(BASE + '/branches/main/protection'));
  assert.deepEqual(report.ci_runs.workflows, []);
  assert.equal(cli(['--repo', REPO], fixture('no-rules')).code, EXIT.OK);
});

test('plan limit: a 403 with the upgrade message reads unknown (plan-limit), never "no rules"', () => {
  const { report } = facts('plan-limit');
  assert.deepEqual(report.rules, { unknown: 'plan-limit' });
  assert.deepEqual(unknownFacts(report), { rules: 'plan-limit' });
  const r = cli(['--repo', REPO, '--format', 'md'], fixture('plan-limit'));
  assert.equal(r.code, EXIT.USAGE);
  assert.match(r.stdout, /Rulesets on the branch: unknown \(plan-limit\)/);
  assert.doesNotMatch(r.stdout + r.stderr, /Upgrade|Pro\b|documentation_url/);
});

test('a 403 without the plan message is refused-403; one with no rate limit left is rate-limited', () => {
  const plain403 = { http: 403, body: { message: 'Resource not accessible by integration' } };
  assert.deepEqual(parseResponse(respond(plain403)), { ok: false, reason: 'refused-403' });
  const limited = { http: 403, headers: { 'X-Ratelimit-Remaining': '0' }, body: { message: 'API rate limit exceeded' } };
  assert.deepEqual(parseResponse(respond(limited)), { ok: false, reason: 'rate-limited' });
  assert.deepEqual(parseResponse(respond({ http: 429, body: {} })), { ok: false, reason: 'rate-limited' });
  // A secondary rate limit: a 403 with a Retry-After header, while x-ratelimit-remaining is not 0.
  const secondary = { http: 403, headers: { 'Retry-After': '60', 'X-Ratelimit-Remaining': '4999' }, body: { message: 'You have exceeded a secondary rate limit' } };
  assert.deepEqual(parseResponse(respond(secondary)), { ok: false, reason: 'rate-limited' });
  assert.deepEqual(parseResponse(respond({ http: 401, body: {} })), { ok: false, reason: 'unauthenticated-401' });
  assert.deepEqual(parseResponse(respond({ http: 500, body: {} })), { ok: false, reason: 'http-error' });
});

test('not found: a 404 repository leaves the branch, rules and protection unknown, and prints no API message', () => {
  const { report, calls } = facts('not-found');
  assert.deepEqual(unknownFacts(report), {
    repository: 'not-found-404', branch: 'no-branch', rules: 'no-branch', classic_protection: 'no-branch', ci_runs: 'not-found-404',
  });
  assert.deepEqual(calls, [BASE, RUNS]);
  const r = cli(['--repo', REPO, '--format', 'md'], fixture('not-found'));
  assert.equal(r.code, EXIT.USAGE);
  assert.doesNotMatch(r.stdout + r.stderr, /Not Found|docs\.github\.com/);
});

test('gh missing: every fact reads unknown (gh-missing) after one attempt', () => {
  const { report, calls } = facts('gh-missing');
  assert.equal(calls.length, 1);
  assert.deepEqual(unknownFacts(report), {
    repository: 'gh-missing', branch: 'gh-missing', rules: 'gh-missing', classic_protection: 'gh-missing', ci_runs: 'gh-missing',
  });
  assert.deepEqual(report.ci_runs.workflows, { unknown: 'gh-missing' });
  assert.equal(cli(['--repo', REPO], fixture('gh-missing')).code, EXIT.USAGE);
});

test('gh without a login (exit 4, no HTTP status) and a timeout are unknown, never "none"', () => {
  assert.deepEqual(parseResponse({ status: 4, stdout: '', stderr: 'gh auth login' }), { ok: false, reason: 'unauthenticated-401' });
  assert.deepEqual(parseResponse({ status: 1, stdout: '', stderr: 'boom' }), { ok: false, reason: 'gh-failed' });
  assert.deepEqual(parseResponse({ status: null, stdout: '', error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) }), { ok: false, reason: 'timeout' });
  assert.deepEqual(parseResponse({ status: null, stdout: '', signal: 'SIGKILL' }), { ok: false, reason: 'timeout' });
  const calls = [];
  const report = readFacts({ repo: REPO, runner: (p) => { calls.push(p); return { status: 4, stdout: '' }; } });
  assert.equal(calls.length, 1);
  assert.deepEqual(new Set(report.unknown.map((u) => u.reason)), new Set(['unauthenticated-401']));
  assert.deepEqual(report.rules, { unknown: 'unauthenticated-401' });
  assert.deepEqual(report.ci_runs.workflows, { unknown: 'unauthenticated-401' });
});

test('malformed JSON or an unexpected shape reads unknown (bad-response)', () => {
  const { report } = facts('malformed');
  assert.deepEqual(unknownFacts(report), { classic_protection: 'bad-response', rules: 'bad-response', ci_runs: 'bad-response' });
});

test('names from GitHub lose ANSI, control and format characters, in JSON and in Markdown', () => {
  const json = cli(['--repo', REPO, '--json'], fixture('ansi'));
  const md = cli(['--repo', REPO, '--format', 'md'], fixture('ansi'));
  for (const out of [json.stdout, md.stdout]) {
    assert.doesNotMatch(out, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u{202e}]/u);
    assert.ok(!out.includes('\\' + 'u'), 'an escaped control character in the output');
  }
  const report = JSON.parse(json.stdout);
  assert.deepEqual(report.rules.required_status_checks.contexts, ['link', 'test | `x` evil']);
  assert.deepEqual(report.rules.other_types, ['wipe']);
  assert.equal(report.ci_runs.workflows[0].name, 'Bold name');
  assert.deepEqual(report.ci_runs.workflows[0].conclusions, { success: 1 });
  assert.ok(md.stdout.includes('``test \\| `x` evil``'), 'the pipe of a context name is escaped in its code span');
});

test('--branch is used in the paths, encoded per segment, and marked as given', () => {
  const notFound = { http: 404, body: { message: 'Not Found' } };
  const r = cli(['--repo', REPO, '--branch', 'release/v1#2', '--runs', '5'], {
    [BASE]: notFound,
    [BASE + '/branches/release/v1%232']: notFound,
    [RULES('release/v1%232')]: notFound,
    [BASE + '/actions/runs?event=pull_request&status=completed&per_page=5']: notFound,
  });
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.branch, { name: 'release/v1#2', source: 'flag' });
  assert.deepEqual(r.calls, [BASE, BASE + '/branches/release/v1%232', RULES('release/v1%232'), BASE + '/actions/runs?event=pull_request&status=completed&per_page=5']);
});

test('usage errors exit 2 and print no report', () => {
  for (const argv of [
    [], ['--repo'], ['--repo', 'a/b/c'], ['--repo', '-x/y'], ['--repo', 'a/..'], ['--repo', 'a/b', '--runs', '0'],
    ['--repo', 'a/b', '--runs', '101'], ['--repo', 'a/b', '--branch', '../x'], ['--repo', 'a/b', '--branch', 'x\x1b[31m'],
    ['--repo', 'a/b', '--json', '--format', 'md'], ['--repo', 'a/b', '--bogus'],
  ]) {
    const r = cli(argv, {});
    assert.equal(r.code, EXIT.USAGE, argv.join(' '));
    assert.equal(r.stdout, '', argv.join(' '));
    assert.deepEqual(r.calls, [], argv.join(' '));
  }
  const help = cli(['--help'], {});
  assert.equal(help.code, EXIT.OK);
  assert.match(help.stdout, /--repo OWNER\/REPO/);
});

test('runGh passes one GET path to "gh api" as an argument array, with no method or field flag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-audit-gh-'));
  dirs.push(dir);
  const gh = join(dir, 'gh');
  writeFileSync(gh, '#!' + process.execPath + '\nprocess.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify({ argv: process.argv.slice(2), pager: process.env.GH_PAGER, force: [process.env.CLICOLOR_FORCE ?? null, process.env.GH_FORCE_TTY ?? null] }));\n');
  chmodSync(gh, 0o755);
  const saved = { PATH: process.env.PATH, CLICOLOR_FORCE: process.env.CLICOLOR_FORCE, GH_FORCE_TTY: process.env.GH_FORCE_TTY };
  process.env.PATH = dir;
  // A caller's colour or TTY setting must not reach gh: it would colour the JSON into a bad response.
  process.env.CLICOLOR_FORCE = '1';
  process.env.GH_FORCE_TTY = '1';
  try {
    const res = parseResponse(runGh(BASE + '/rules/branches/a%20b; rm -rf x'));
    assert.deepEqual(res, { ok: true, body: { argv: ['api', '--hostname', 'github.com', '--include', BASE + '/rules/branches/a%20b; rm -rf x'], pager: '', force: [null, null] } });
    process.env.PATH = join(dir, 'missing');
    assert.deepEqual(parseResponse(runGh(BASE)), { ok: false, reason: 'gh-missing' });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('the Markdown section names each unknown with its reason and the sample of runs', () => {
  const { report } = facts('plan-limit');
  const md = renderFacts(report);
  assert.match(md, /^## GitHub settings and CI runs\n/);
  assert.match(md, /- rules: plan-limit, /);
  assert.match(md, /the newest 0 completed runs with event pull_request \(asked for 50/);
});

test('rules with a next page read unknown (truncated), never a part of the rules as all of them', () => {
  const spec = fixture('rules-present');
  const entry = spec[RULES('main')];
  spec[RULES('main')] = { ...entry, headers: { Link: '<https://api.github.com/x?per_page=100&page=2>; rel="next", <https://api.github.com/x?page=3>; rel="last"' } };
  const { runner } = stub(spec);
  const report = readFacts({ repo: REPO, runner });
  assert.deepEqual(report.rules, { unknown: 'truncated' });
  assert.deepEqual(unknownFacts(report), { rules: 'truncated' });
  const lastPage = { ...entry, headers: { Link: '<https://api.github.com/x?page=1>; rel="prev", <https://api.github.com/x?page=1>; rel="first"' } };
  assert.equal(parseResponse(respond(lastPage)).next, undefined);
});

test('a fork reports fork and its parent, so the agent can see that the facts describe a fork', () => {
  const spec = fixture('no-rules');
  spec[BASE] = { ...spec[BASE], body: { ...spec[BASE].body, fork: true, parent: { full_name: 'upstream-org/widget\x1b[31m' } } };
  const { runner } = stub(spec);
  const report = readFacts({ repo: REPO, runner });
  assert.equal(report.repository.fork, true);
  assert.equal(report.repository.parent, 'upstream-org/widget');
  assert.match(renderFacts(report), /Fork: yes, parent `upstream-org\/widget`\./);
  assert.equal(facts('no-rules').report.repository.fork, false);
  assert.equal(facts('no-rules').report.repository.parent, null);
});

test('a branch that only a ruleset covers (protected true, protection.enabled false) has classic protection off', () => {
  const spec = fixture('no-rules');
  const branch = spec[BASE + '/branches/main'];
  spec[BASE + '/branches/main'] = { ...branch, body: { ...branch.body, protected: true } };
  const { runner, calls } = stub(spec);
  const report = readFacts({ repo: REPO, runner });
  assert.equal(report.classic_protection.protected, false);
  assert.equal(report.classic_protection.details, null);
  assert.ok(!calls.includes(BASE + '/branches/main/protection'), 'the protection endpoint was called');
  assert.deepEqual(report.unknown, []);
});

test('each required check keeps its app constraint: ruleset integration_id, classic app_id, null for any source', () => {
  const spec = fixture('no-rules');
  const branch = spec[BASE + '/branches/main'];
  spec[BASE + '/branches/main'] = { ...branch, body: { ...branch.body, protected: true, protection: { enabled: true, required_status_checks: {
    enforcement_level: 'everyone', contexts: ['ci', 'deploy'], checks: [{ context: 'ci', app_id: 15368 }, { context: 'deploy', app_id: null }] } } } };
  spec[BASE + '/branches/main/protection'] = { http: 404, body: { message: 'Not Found' } };
  spec[RULES('main')] = { http: 200, body: [{ type: 'required_status_checks', parameters: { required_status_checks: [
    { context: 'gate', integration_id: 999 }, { context: 'gate', integration_id: 15368 }, { context: 'any' }] } }] };
  const { runner } = stub(spec);
  const report = readFacts({ repo: REPO, runner });
  assert.deepEqual(report.rules.required_status_checks.checks, [
    { context: 'any', app_id: null }, { context: 'gate', app_id: 999 }, { context: 'gate', app_id: 15368 }]);
  assert.deepEqual(report.classic_protection.required_status_checks.checks, [{ context: 'ci', app_id: 15368 }, { context: 'deploy', app_id: null }]);
  const md = renderFacts(report);
  assert.match(md, /Required status checks: `any`, `gate` \(app 999\), `gate` \(app 15368\);/);
  assert.match(md, /required checks: `ci` \(app 15368\), `deploy`/);
  // A classic response without the checks list leaves the app constraint unknown, never "any source".
  delete spec[BASE + '/branches/main'].body.protection.required_status_checks.checks;
  const again = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.deepEqual(again.classic_protection.required_status_checks.checks, { unknown: 'not-returned' });
});

test('classic protection: a bypass list of the pull request rule reads true; an absent list reads unknown', () => {
  const spec = fixture('rules-present');
  const prot = spec[BASE + '/branches/main/protection'];
  const reviews = prot.body.required_pull_request_reviews;
  spec[BASE + '/branches/main/protection'] = { ...prot, body: { ...prot.body, enforce_admins: { enabled: true },
    required_pull_request_reviews: { ...reviews, bypass_pull_request_allowances: { users: [{ login: 'octocat' }], teams: [], apps: [] } } } };
  const report = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.equal(report.classic_protection.details.pull_request_bypass, true);
  assert.equal(report.classic_protection.details.enforce_admins, true);
  assert.match(renderFacts(report), /pull request bypass list: yes/);
  const { bypass_pull_request_allowances: _drop, ...noList } = reviews;
  spec[BASE + '/branches/main/protection'] = { ...prot, body: { ...prot.body, required_pull_request_reviews: noList } };
  const again = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.deepEqual(again.classic_protection.details.pull_request_bypass, { unknown: 'not-returned' });
  assert.deepEqual(unknownFacts(again), { 'classic_protection.details.pull_request_bypass': 'not-returned' });
  // No pull request rule: there is no bypass list to read.
  const { required_pull_request_reviews: _r, ...noReviews } = prot.body;
  spec[BASE + '/branches/main/protection'] = { ...prot, body: noReviews };
  const none = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.equal(none.classic_protection.details.pull_request_required, false);
  assert.equal(none.classic_protection.details.pull_request_bypass, null);
  assert.deepEqual(none.unknown, []);
});

test('classic protection: allow_force_pushes or allow_deletions without a boolean "enabled" reads unknown, never "blocked"', () => {
  const spec = fixture('rules-present');
  const prot = spec[BASE + '/branches/main/protection'];
  const { allow_force_pushes: _f, ...rest } = prot.body;
  spec[BASE + '/branches/main/protection'] = { ...prot, body: { ...rest, allow_deletions: { enabled: 'yes' } } };
  const report = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.deepEqual(report.classic_protection.details.force_push_blocked, { unknown: 'bad-response' });
  assert.deepEqual(report.classic_protection.details.deletion_blocked, { unknown: 'bad-response' });
  assert.deepEqual(unknownFacts(report), {
    'classic_protection.details.force_push_blocked': 'bad-response', 'classic_protection.details.deletion_blocked': 'bad-response' });
});

test('classic protection on, protection endpoint 404 (no admin access): details unknown (not-found-404), exit 2', () => {
  const spec = fixture('rules-present');
  spec[BASE + '/branches/main/protection'] = { http: 404, body: { message: 'Not Found' } };
  const report = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.equal(report.classic_protection.protected, true);
  assert.deepEqual(report.classic_protection.required_status_checks.checks, [{ context: 'lint', app_id: null }]);
  assert.deepEqual(report.classic_protection.details, { unknown: 'not-found-404' });
  assert.deepEqual(unknownFacts(report), { 'classic_protection.details': 'not-found-404' });
  const r = cli(['--repo', REPO, '--format', 'md'], spec);
  assert.equal(r.code, EXIT.USAGE);
  assert.match(r.stdout, /Classic protection details: unknown \(not-found-404\)/);
  assert.match(r.stderr, /1 fact\(s\) read "unknown"/);
});

test('a repository response without the allow_* merge fields (read access only): merge settings read not-returned', () => {
  const spec = fixture('no-rules');
  const repo = spec[BASE];
  const { allow_merge_commit: _a, allow_squash_merge: _b, allow_rebase_merge: _c, allow_auto_merge: _d, delete_branch_on_merge: _e, ...readOnly } = repo.body;
  spec[BASE] = { ...repo, body: readOnly };
  const report = readFacts({ repo: REPO, runner: stub(spec).runner });
  assert.deepEqual(report.repository.merge, {
    allowed_methods: { unknown: 'not-returned' }, auto_merge: { unknown: 'not-returned' }, delete_branch_on_merge: { unknown: 'not-returned' } });
  assert.equal(report.repository.default_branch, 'main');
  assert.equal(cli(['--repo', REPO], spec).code, EXIT.USAGE);
});

test('--format both reads the facts once and prints the JSON, a separator line, then the Markdown', () => {
  const r = cli(['--repo', REPO, '--format', 'both'], fixture('no-rules'));
  assert.equal(r.code, EXIT.OK);
  assert.equal(r.calls.length, 4, 'each path once: ' + r.calls.join(', '));
  const parts = r.stdout.split('\n=== markdown ===\n');
  assert.equal(parts.length, 2);
  assert.equal(JSON.parse(parts[0]).tool, 'factory-audit-remote');
  assert.match(parts[1], /^## GitHub settings and CI runs\n/);
  assert.equal(cli(['--repo', REPO, '--json', '--format', 'both'], {}).code, EXIT.USAGE);
});

test('a required check whose name the cleaning cut or changed is marked inexact', () => {
  const spec = fixture('no-rules');
  const long = 'x'.repeat(NAME_CAP) + '-required';
  spec[RULES('main')] = { http: 200, body: [{ type: 'required_status_checks', parameters: { required_status_checks: [
    { context: long }, { context: 'gate' }] } }] };
  const { runner } = stub(spec);
  const report = readFacts({ repo: REPO, runner });
  const checks = report.rules.required_status_checks.checks;
  assert.deepEqual(checks.find((c) => c.context === 'gate'), { context: 'gate', app_id: null });
  const cut = checks.find((c) => c.context !== 'gate');
  assert.equal(cut.inexact, true);
  assert.notEqual(cut.context, long);
  assert.match(renderFacts(report), /\(name not exact\)/);
});
