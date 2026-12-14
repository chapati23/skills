import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GhError, makeGh } from './lib/gh.mjs';
import { EXIT, GITHUB_ACTIONS_APP_ID } from './lib/constants.mjs';
import {
  actionPatterns, activate, apply, buildPlan, deepSubset, isDefiniteRefusal, isTransientReadError, main, parseArgs, planSha256, readback,
  rollback, snapshot, RULESET_NAME, UsageError,
} from './settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'settings.mjs');
const R = '/repos/o/r';
const SHA40 = 'a'.repeat(40);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-setup-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function facts({ visibility = 'public', plan = 'free', admin = true, empty = false, rulesets = [] } = {}) {
  return {
    schema: 1,
    repo: { owner: 'o', name: 'r', full_name: 'o/r', visibility, owner_type: 'User', default_branch: 'main', admin, fork: false, archived: false },
    plan, empty, collaborators: [], invitations: [], rulesets,
  };
}
const discovery = { schema: 1, stop: null, repo: {} };
const report = { actions_used: ['actions/checkout@v5.0.0', 'jdx/mise-action@v3.4.0', `pnpm/action-setup@${SHA40}`, 'github/codeql-action/init@v4.1.0'] };

// ------------------------------------------------------------------ fake gh recorder

const deepMerge = (a, b) => {
  if (!a || typeof a !== 'object' || Array.isArray(a) || !b || typeof b !== 'object' || Array.isArray(b)) return structuredClone(b);
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(a[k], v);
  return out;
};

function initialState() {
  return {
    [R]: { status: 200, data: {
      default_branch: 'main', allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true,
      allow_auto_merge: false, delete_branch_on_merge: false, allow_update_branch: false,
      squash_merge_commit_title: 'COMMIT_OR_PR_TITLE', squash_merge_commit_message: 'COMMIT_MESSAGES',
      security_and_analysis: { secret_scanning: { status: 'disabled' }, secret_scanning_push_protection: { status: 'disabled' } },
    } },
    [`${R}/actions/permissions`]: { status: 200, data: { enabled: true, allowed_actions: 'all', sha_pinning_required: false } },
    [`${R}/actions/permissions/selected-actions`]: { status: 409, data: { message: 'Conflict' } },
    [`${R}/actions/permissions/workflow`]: { status: 200, data: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: false } },
    [`${R}/actions/permissions/fork-pr-contributor-approval`]: { status: 200, data: { approval_policy: 'first_time_contributors' } },
    [`${R}/vulnerability-alerts`]: { status: 404, data: { message: 'Not Found' } },
    [`${R}/automated-security-fixes`]: { status: 200, data: { enabled: false, paused: false } },
    [`${R}/private-vulnerability-reporting`]: { status: 200, data: { enabled: false } },
    [`${R}/code-scanning/default-setup`]: { status: 200, data: { state: 'not-configured', query_suite: 'default' } },
    [`${R}/rulesets`]: { status: 200, data: [] },
    [`${R}/collaborators/agent`]: { status: 404, data: { message: 'Not Found' } },
    [`${R}/invitations`]: { status: 200, data: [] },
    [`${R}/codeowners/errors`]: { status: 200, data: { errors: [] } },
    ['/users/agent/keys']: { status: 200, data: [] },
  };
}

// failOn maps "METHOD path" to an HTTP status; frozen holds "METHOD path" keys whose write
// returns success but changes nothing. Tests may change both after a first apply.
function fakeGitHub(state = initialState(), { failOn = {}, frozen = new Set() } = {}) {
  const calls = [];
  let nextId = 42;
  const resp = (status, data) => ({ status: status < 400 ? 0 : 1, stdout: `HTTP/2.0 ${status} X\ncontent-type: application/json\n\n${data === null || data === undefined ? '' : JSON.stringify(data)}`, stderr: '' });
  const run = (args, input) => {
    const method = args[2];
    const p = args[3];
    const body = input ? JSON.parse(input) : undefined;
    calls.push({ method, path: p, body });
    if (failOn[`${method} ${p}`]) return resp(failOn[`${method} ${p}`], { message: 'Validation Failed' });
    if (method !== 'GET' && frozen.has(`${method} ${p}`)) return resp(method === 'DELETE' ? 204 : 200, state[p]?.data ?? null);
    if (method === 'GET') {
      const e = state[p] ?? { status: 404, data: { message: 'Not Found' } };
      if (args.includes('--paginate')) return { status: e.status < 400 ? 0 : 1, stdout: JSON.stringify([e.data]), stderr: '' };
      return resp(e.status, e.data);
    }
    if (p === `${R}/vulnerability-alerts`) {
      state[p] = method === 'PUT' ? { status: 204, data: null } : { status: 404, data: { message: 'Not Found' } };
      return resp(204, null);
    }
    if (/\/(automated-security-fixes|private-vulnerability-reporting)$/.test(p)) {
      state[p] = { status: 200, data: { ...state[p].data, enabled: method === 'PUT' } };
      return resp(204, null);
    }
    if (p === `${R}/collaborators/agent` && method === 'PUT') {
      state[`${R}/invitations`].data.push({ id: 1, invitee: { login: 'agent' } });
      return resp(201, { id: 1 });
    }
    if (p.startsWith(`${R}/contents/`)) {
      state[p] = { status: 200, data: { sha: 'f'.repeat(40) } };
      return resp(201, { content: { sha: 'f'.repeat(40) } });
    }
    if (p === `${R}/rulesets` && method === 'POST') {
      const id = nextId++;
      state[`${R}/rulesets/${id}`] = { status: 200, data: { id, ...body } };
      state[`${R}/rulesets`].data.push({ id, name: body.name, enforcement: body.enforcement });
      return resp(201, { id, ...body });
    }
    const rs = /\/rulesets\/(\d+)$/.exec(p);
    if (rs) {
      const id = Number(rs[1]);
      if (method === 'DELETE') {
        delete state[p];
        state[`${R}/rulesets`].data = state[`${R}/rulesets`].data.filter((x) => x.id !== id);
        return resp(204, null);
      }
      state[p] = { status: 200, data: deepMerge(state[p].data, body) };
      return resp(200, state[p].data);
    }
    const prev = state[p];
    const data = prev && prev.status < 400 ? deepMerge(prev.data, body ?? {}) : structuredClone(body ?? {});
    state[p] = { status: 200, data };
    return resp(200, data);
  };
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { gh: makeGh({ run }), run, calls, writes, state, failOn, frozen };
}

// A gh whose first call to `key` ("METHOD path") reaches GitHub and changes the state, then
// throws a GhError with no HTTP status, as a timeout or a killed gh does. onLost runs between
// the two, while the response is lost.
// With `status`, the response is a gateway or request timeout that GitHub itself sent (502, 504,
// 408): the error carries an HTTP status, but the write may still have happened.
function lostResponse(fake, key, onLost = () => {}, { reached = true, status = null } = {}) {
  let fired = false;
  const run = (args, input, opts) => {
    const hit = !fired && `${args[2]} ${args[3]}` === key;
    const out = hit && !reached ? null : fake.run(args, input, opts);
    if (hit) {
      fired = true;
      onLost();
      if (status !== null) throw new GhError(`gh api ${key} returned ${status}: Server Error`, { args, status });
      throw new GhError(`gh api ${key} timed out after 60000 ms`, { args, timedOut: true });
    }
    return out;
  };
  return makeGh({ run });
}

// ------------------------------------------------------------------ plan

const ORDER = [
  'repo-merge-settings', 'collaborator-invitation', 'actions-permissions', 'selected-actions',
  'workflow-permissions', 'fork-pr-contributor-approval', 'fork-pr-workflows-private-repos', 'actions-access',
  'vulnerability-alerts', 'automated-security-fixes', 'secret-scanning', 'private-vulnerability-reporting',
  'code-scanning-default-setup', 'bootstrap-readme-md', 'bootstrap-gitignore', 'ruleset',
];

function assertOrdered(ids) {
  const known = ids.filter((id) => ORDER.includes(id));
  const positions = known.map((id) => ORDER.indexOf(id));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `steps out of order: ${known.join(', ')}`);
}

test('public Free plan lists every available step in section 6.5 order', () => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const ids = plan.steps.map((s) => s.id);
  assertOrdered(ids);
  assert.equal(ids[0], 'repo-merge-settings');
  assert.equal(ids[1], 'collaborator-invitation');
  assert.equal(ids.at(-1), 'ruleset');
  const avail = plan.steps.filter((s) => s.available).map((s) => s.id);
  assert.deepEqual(avail, ['repo-merge-settings', 'collaborator-invitation', 'actions-permissions', 'selected-actions',
    'workflow-permissions', 'fork-pr-contributor-approval', 'vulnerability-alerts', 'automated-security-fixes',
    'secret-scanning', 'private-vulnerability-reporting', 'code-scanning-default-setup', 'ruleset']);
  const get = (id) => plan.steps.find((s) => s.id === id);
  assert.equal(get('actions-permissions').body.sha_pinning_required, true);
  assert.equal(get('fork-pr-contributor-approval').body.approval_policy, 'first_time_contributors');
  assert.deepEqual(get('selected-actions').body.patterns_allowed, ['jdx/mise-action@*', `pnpm/action-setup@${SHA40}`]);
  assert.equal(get('ruleset').method, 'POST');
  assert.equal(get('ruleset').body.enforcement, 'disabled');
  assert.ok(plan.notes.some((n) => /live-llm/.test(n) && /llm-scheduled/.test(n)));
  assert.ok(!plan.steps.some((s) => s.id === 'environments'));
  assert.equal(plan.manual.length, 5, 'four Agent account manual steps and the CodeQL retry');
});

test('collaborator invitation appears only with --agent', () => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  assert.ok(!plan.steps.some((s) => s.id === 'collaborator-invitation'));
  assert.deepEqual(plan.manual.map((m) => m.title).filter((t) => /Agent account/.test(t)), []);
});

test('plan takes the Agent account from discovery when --agent is absent', () => {
  const d = { ...discovery, agent_account: { login: 'bot-account', candidates: ['bot-account'], pending: [] } };
  const plan = buildPlan({ facts: facts(), discovery: d, renderReport: report });
  const inv = plan.steps.find((s) => s.id === 'collaborator-invitation');
  assert.ok(inv, 'invitation step from discovery');
  assert.equal(inv.path, `${R}/collaborators/bot-account`);
  assert.equal(buildPlan({ facts: facts(), discovery: d, renderReport: report, agent: 'other' })
    .steps.find((s) => s.id === 'collaborator-invitation').path, `${R}/collaborators/other`, '--agent wins');
});

test('action patterns are wildcards or full SHAs, never tags', () => {
  const p = actionPatterns(['a/b@v1.2.3', `c/d@${SHA40}`, './local', 'docker://x', { uses: 'e/f@v2' }, 'actions/cache@v4']);
  assert.deepEqual(p, ['a/b@*', `c/d@${SHA40}`, 'e/f@*']);
  for (const x of p) assert.match(x, /@(\*|[0-9a-f]{40})$/);
});

test('public plan without a render report exits 2', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'f.json'), JSON.stringify(facts()));
  fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify(discovery));
  const err = { text: '', write(s) { this.text += s; } };
  assert.equal(main(['plan', '--facts', path.join(dir, 'f.json'), '--discovery', path.join(dir, 'd.json')], { stderr: err }), EXIT.INCOMPLETE);
  assert.match(err.text, /render-report/);
});

test('private Free plan skips plan-gated features with a skip reason', () => {
  const plan = buildPlan({ facts: facts({ visibility: 'private' }), discovery });
  assertOrdered(plan.steps.map((s) => s.id));
  const reason = 'unavailable on this plan: private repo on Free';
  for (const id of ['ruleset', 'code-owner-enforcement', 'environments', 'secret-scanning', 'code-scanning-default-setup', 'private-vulnerability-reporting']) {
    const s = plan.steps.find((x) => x.id === id);
    assert.ok(s, `${id} listed`);
    assert.equal(s.available, false, id);
    assert.ok(s.skip_reason.startsWith(reason), `${id}: ${s.skip_reason}`);
  }
  const avail = plan.steps.filter((s) => s.available).map((s) => s.id);
  assert.deepEqual(avail, ['repo-merge-settings', 'actions-permissions', 'workflow-permissions',
    'fork-pr-workflows-private-repos', 'actions-access', 'vulnerability-alerts', 'automated-security-fixes']);
  assert.equal(plan.steps.find((s) => s.id === 'selected-actions').available, false);
  assert.ok(plan.notes.some((n) => /nothing can be required/.test(n)));
});

const orgFacts = (plan) => {
  const f = facts({ visibility: 'private', plan });
  f.repo.owner_type = 'Organization';
  return f;
};
const PLAN_GATED = ['ruleset', 'code-owner-enforcement', 'environments', 'secret-scanning', 'code-scanning-default-setup', 'private-vulnerability-reporting'];

test('a private organization repo on Team gets the ruleset step', () => {
  const plan = buildPlan({ facts: orgFacts('team'), discovery });
  assert.equal(plan.plan, 'team');
  const ruleset = plan.steps.find((s) => s.id === 'ruleset');
  assert.equal(ruleset.available, true);
  assert.equal(plan.steps.find((s) => s.id === 'code-owner-enforcement'), undefined);
  assert.ok(plan.checks.some((c) => c.id === 'check-codeowners-errors'));
});

test('an unknown plan skips the plan-gated steps with a plan-unknown reason and an override command', () => {
  const plan = buildPlan({ facts: orgFacts('unknown'), discovery });
  assert.equal(plan.plan, 'unknown');
  for (const id of PLAN_GATED) {
    const s = plan.steps.find((x) => x.id === id);
    assert.equal(s.available, false, id);
    assert.ok(s.skip_reason.startsWith('plan unknown: the token cannot read the plan of o'), `${id}: ${s.skip_reason}`);
    assert.doesNotMatch(s.skip_reason, /on Free/, id);
  }
  assert.equal(plan.steps.find((s) => s.id === 'ruleset').skip_reason,
    'plan unknown: the token cannot read the plan of o; rulesets were skipped');
  const overrides = plan.manual.filter((m) => m.commands.some((c) => c.includes('--plan-name')));
  assert.equal(overrides.length, 1);
  assert.match(overrides[0].commands[0], /settings\.mjs plan --facts <facts\.json> --discovery <discovery\.json> --plan-name <free\|pro\|team\|enterprise>$/);
  assert.ok(!plan.notes.some((n) => /Private repo on Free/.test(n)));
  // A private repo that is really on Free keeps the Free reason and gets no override entry.
  const free = buildPlan({ facts: facts({ visibility: 'private', plan: 'free' }), discovery });
  assert.ok(!free.manual.some((m) => m.commands.some((c) => c.includes('--plan-name'))));
  assert.equal(free.steps.find((s) => s.id === 'ruleset').skip_reason, 'unavailable on this plan: private repo on Free: nothing can be required');
});

test('CLI plan --plan-name team overrides an unknown plan; the override command repeats the arguments', (t) => {
  const dir = tmp(t);
  const f = path.join(dir, 'f.json'); const d = path.join(dir, 'd.json');
  fs.writeFileSync(f, JSON.stringify(orgFacts('unknown')));
  fs.writeFileSync(d, JSON.stringify(discovery));
  const quiet = { write() {} };
  const so = { text: '', write(s) { this.text += s; } };
  assert.equal(main(['plan', '--facts', f, '--discovery', d, '--json'], { stdout: so, stderr: quiet }), EXIT.OK);
  const unknown = JSON.parse(so.text);
  assert.equal(unknown.steps.find((s) => s.id === 'ruleset').available, false);
  const cmd = unknown.manual.find((m) => m.commands.some((c) => c.includes('--plan-name'))).commands[0];
  assert.ok(cmd.includes(`plan --facts ${f} --discovery ${d} --plan-name <free|pro|team|enterprise>`), cmd);
  so.text = '';
  assert.equal(main(['plan', '--facts', f, '--discovery', d, '--plan-name', 'team', '--json'], { stdout: so, stderr: quiet }), EXIT.OK);
  const team = JSON.parse(so.text);
  assert.equal(team.plan, 'team');
  assert.equal(team.steps.find((s) => s.id === 'ruleset').available, true);
  assert.ok(team.notes.some((n) => /--plan-name/.test(n)));
});

test('CLI plan with a bad --plan-name exits 2', (t) => {
  const dir = tmp(t);
  const f = path.join(dir, 'f.json'); const d = path.join(dir, 'd.json');
  fs.writeFileSync(f, JSON.stringify(orgFacts('unknown')));
  fs.writeFileSync(d, JSON.stringify(discovery));
  const err = { text: '', write(s) { this.text += s; } };
  assert.equal(main(['plan', '--facts', f, '--discovery', d, '--plan-name', 'business'], { stderr: err }), EXIT.INCOMPLETE);
  assert.match(err.text, /--plan-name must be one of free, pro, team, enterprise/);
  const r = spawnSync(process.execPath, [SCRIPT, 'plan', '--facts', f, '--discovery', d, '--plan-name', 'Team'], { encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.throws(() => buildPlan({ facts: orgFacts('unknown'), discovery, planOverride: 'gold' }), UsageError);
});

test('non-admin token plans no writes and lists every setting as a manual gh api command', (t) => {
  const plan = buildPlan({ facts: facts({ admin: false }), discovery, renderReport: report });
  assert.equal(plan.steps.filter((s) => s.available).length, 0);
  const wouldWrite = buildPlan({ facts: facts(), discovery, renderReport: report }).steps.filter((s) => s.available);
  for (const s of wouldWrite) {
    const m = plan.manual.find((x) => x.title === s.title);
    assert.ok(m, `manual step for ${s.id}`);
    assert.match(m.commands[0], new RegExp(`gh api -X ${s.method} ${s.path.replace(/[/]/g, '\\/')} `));
    if (s.body) assert.ok(m.commands[0].includes(JSON.stringify(s.body)), `${s.id} command carries the body`);
  }
  const fake = fakeGitHub();
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK);
  assert.equal(fake.calls.length, 0);
});

test('a repo with no commits gets a bootstrap commit before the ruleset', () => {
  const plan = buildPlan({ facts: facts({ empty: true }), discovery, renderReport: report });
  const ids = plan.steps.map((s) => s.id);
  assertOrdered(ids);
  const readme = plan.steps.find((s) => s.id === 'bootstrap-readme-md');
  const ignore = plan.steps.find((s) => s.id === 'bootstrap-gitignore');
  assert.equal(readme.method, 'PUT');
  assert.equal(readme.path, `${R}/contents/README.md`);
  assert.equal(ignore.path, `${R}/contents/.gitignore`);
  assert.equal(Buffer.from(readme.body.content, 'base64').toString('utf8'), '# r\n');
  assert.match(Buffer.from(ignore.body.content, 'base64').toString('utf8'), /^\.env$/m);
  const ignored = Buffer.from(ignore.body.content, 'base64').toString('utf8').split('\n');
  for (const p of ['reports/', 'test-results/', 'playwright-report/', '.claude/worktrees/']) assert.ok(ignored.includes(p), `.gitignore lists ${p}`);
  assert.equal(readme.reversible, false);
  // One commit per file: each message names its own file only.
  assert.equal(readme.body.message, 'Add README.md (ci-setup bootstrap commit)');
  assert.equal(ignore.body.message, 'Add .gitignore (ci-setup bootstrap commit)');
  assert.ok(ids.indexOf('bootstrap-gitignore') < ids.indexOf('ruleset'));
  const cs = plan.steps.find((s) => s.id === 'code-scanning-default-setup');
  assert.equal(cs.available, false);
  assert.match(cs.skip_reason, /after the Setup PR merges/);
  assert.ok(plan.manual.some((m) => /CodeQL/.test(m.title)));
  assert.ok(!buildPlan({ facts: facts(), discovery, renderReport: report }).steps.some((s) => s.id.startsWith('bootstrap-')));
});

test('discovery stop refuses to plan with exit 3', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'f.json'), JSON.stringify(facts()));
  fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify({ ...discovery, stop: { code: 'existing-ci', message: 'x', details: [] } }));
  const err = { write() {} };
  assert.equal(main(['plan', '--facts', path.join(dir, 'f.json'), '--discovery', path.join(dir, 'd.json')], { stderr: err }), EXIT.PRECONDITION);
});

test('no step body holds a secret', () => {
  const plans = [
    buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' }),
    buildPlan({ facts: facts({ empty: true }), discovery, renderReport: report }),
    buildPlan({ facts: facts({ visibility: 'private' }), discovery }),
    buildPlan({ facts: facts({ admin: false }), discovery, renderReport: report }),
  ];
  const secret = /(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|sk-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|-----BEGIN|xox[abp]-)/;
  const keyNames = /^(token|password|secret|private_key|api_key|access_token)$/i;
  const walk = (v, where) => {
    if (typeof v === 'string') {
      assert.doesNotMatch(v, secret, where);
      if (/^[A-Za-z0-9+/=]{8,}$/.test(v)) assert.doesNotMatch(Buffer.from(v, 'base64').toString('utf8'), secret, where);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) { assert.doesNotMatch(k, keyNames, `${where}.${k}`); walk(x, `${where}.${k}`); }
    }
  };
  for (const plan of plans) {
    for (const s of plan.steps) walk(s.body, s.id);
    for (const m of plan.manual) for (const c of m.commands) assert.doesNotMatch(c, secret);
  }
});

test('ruleset body requires ci-ok from GitHub Actions, code-owner review, 0 approvals and admin bypass', () => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const body = plan.steps.find((s) => s.id === 'ruleset').body;
  assert.equal(body.name, RULESET_NAME);
  assert.equal(body.enforcement, 'disabled');
  const rsc = body.rules.find((r) => r.type === 'required_status_checks');
  assert.deepEqual(rsc.parameters.required_status_checks, [{ context: 'ci-ok', integration_id: 15368 }]);
  assert.equal(GITHUB_ACTIONS_APP_ID, 15368);
  const pr = body.rules.find((r) => r.type === 'pull_request');
  assert.equal(pr.parameters.require_code_owner_review, true);
  assert.equal(pr.parameters.required_approving_review_count, 0);
  assert.equal(pr.parameters.require_last_push_approval, false);
  assert.deepEqual(body.bypass_actors, [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }]);
  for (const t of ['deletion', 'non_fast_forward', 'required_linear_history']) assert.ok(body.rules.some((r) => r.type === t), t);
  assert.ok(!JSON.stringify(body).match(/__[A-Z_]+__/), 'no placeholder left');
});

test('an existing active ruleset is updated by id and stays active', () => {
  const plan = buildPlan({ facts: facts({ rulesets: [{ id: 9, name: RULESET_NAME, enforcement: 'active' }] }), discovery, renderReport: report });
  const s = plan.steps.find((x) => x.id === 'ruleset');
  assert.equal(s.method, 'PUT');
  assert.equal(s.path, `${R}/rulesets/9`);
  assert.equal(s.body.enforcement, 'active');
});

test('deepSubset compares arrays by length and in any order', () => {
  assert.ok(deepSubset({ a: [1, 2] }, { a: [2, 1], b: 3 }));
  assert.ok(!deepSubset({ a: [1] }, { a: [1, 2] }));
  assert.ok(deepSubset([], []));
  assert.ok(!deepSubset([], [{}]));
});

// ------------------------------------------------------------------ apply

test('apply without --approved exits 2 and writes nothing', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  const r = apply(fake.gh, plan, dir, { approved: false });
  assert.equal(r.code, EXIT.INCOMPLETE);
  assert.equal(fake.calls.length, 0);
  assert.equal(fs.existsSync(dir), false);
});

test('CLI apply without --approved exits 2 and never runs gh', (t) => {
  const dir = tmp(t);
  const log = path.join(dir, 'gh-calls.log');
  const fakeGh = path.join(dir, 'gh');
  fs.writeFileSync(fakeGh, `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');\nprocess.stdout.write('HTTP/2.0 200 OK\\n\\n{}');\n`);
  fs.chmodSync(fakeGh, 0o755);
  const planFile = path.join(dir, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify(buildPlan({ facts: facts(), discovery, renderReport: report })));
  const snap = path.join(dir, 'snap');
  const r = spawnSync(process.execPath, [SCRIPT, 'apply', '--plan', planFile, '--snapshot-dir', snap],
    { env: { ...process.env, CI_SETUP_GH: fakeGh, HOME: dir }, encoding: 'utf8' });
  assert.equal(r.status, EXIT.INCOMPLETE, r.stderr);
  assert.match(r.stderr, /--approved/);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.existsSync(snap), false);
});

test('apply writes in order, skips no-op writes and reads every value back', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const state = initialState();
  // Already at the desired value: these two writes must be skipped.
  state[`${R}/actions/permissions/workflow`].data = { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false };
  state[R].data = { ...state[R].data, ...plan.steps[0].body };
  const fake = fakeGitHub(state);
  const dir = path.join(tmp(t), 'snap');
  const r = apply(fake.gh, plan, dir, { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  const result = Object.fromEntries(r.results.map((x) => [x.id, x.result]));
  assert.equal(result['repo-merge-settings'], 'unchanged');
  assert.equal(result['workflow-permissions'], 'unchanged');
  assert.equal(result['fork-pr-contributor-approval'], 'unchanged');
  assert.equal(result['actions-permissions'], 'applied');
  assert.equal(result.ruleset, 'applied');
  assert.equal(result['fork-pr-workflows-private-repos'], 'skipped');
  const w = fake.writes();
  assert.ok(!w.some((c) => c.path === `${R}/actions/permissions/workflow`), 'no workflow-permissions write');
  assert.ok(!w.some((c) => c.method === 'PATCH' && c.path === R && 'allow_squash_merge' in (c.body || {})), 'no merge-settings write');
  const writeOrder = w.map((c) => `${c.method} ${c.path}`);
  assert.deepEqual(writeOrder, [
    `PUT ${R}/collaborators/agent`, `PUT ${R}/actions/permissions`, `PUT ${R}/actions/permissions/selected-actions`,
    `PUT ${R}/vulnerability-alerts`, `PUT ${R}/automated-security-fixes`, `PATCH ${R}`,
    `PUT ${R}/private-vulnerability-reporting`, `PATCH ${R}/code-scanning/default-setup`, `POST ${R}/rulesets`,
  ]);
  for (const s of plan.steps.filter((x) => x.available)) assert.ok(fs.existsSync(path.join(dir, `${s.id}.json`)), `snapshot ${s.id}`);
  assert.equal(fake.state[`${R}/rulesets/42`].data.enforcement, 'disabled');
  const rb = readback(fake.gh, plan);
  // The agent has not accepted yet: its post-acceptance checks are pending, not differences.
  assert.equal(rb.code, EXIT.OK, JSON.stringify(rb.results.filter((x) => !x.matches)));
  const pending = rb.results.filter((x) => x.result === 'pending').map((x) => x.id);
  assert.deepEqual(pending.sort(), ['check-agent-permission', 'check-invitations']);
});

test('a 422 mid-apply restores every written snapshot and lists irreversible steps', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const before = initialState();
  const fake = fakeGitHub(initialState(), { failOn: { [`PUT ${R}/actions/permissions/workflow`]: 422 } });
  const dir = path.join(tmp(t), 'snap');
  const r = apply(fake.gh, plan, dir, { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.equal(r.failed, 'workflow-permissions');
  assert.match(r.error, /422/);
  assert.deepEqual(r.rollback.map((x) => x.id), ['selected-actions', 'actions-permissions', 'collaborator-invitation', 'repo-merge-settings']);
  assert.deepEqual(r.not_rolled_back, ['collaborator-invitation']);
  assert.deepEqual(fake.state[R].data, before[R].data, 'merge settings restored');
  assert.deepEqual(fake.state[`${R}/actions/permissions`].data, before[`${R}/actions/permissions`].data, 'actions permissions restored');
  const w = fake.writes();
  assert.ok(!w.some((c) => c.path.endsWith('/fork-pr-contributor-approval') || c.path.endsWith('/rulesets')), 'no write after the failure');
  const journal = JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
  assert.equal(journal.rolled_back, true);
  assert.deepEqual(journal.written, []);
  assert.deepEqual(journal.not_reversible, ['collaborator-invitation']);
});

test('a 404 on the private fork settings counts as not applicable', (t) => {
  const plan = buildPlan({ facts: facts({ visibility: 'private' }), discovery });
  const fake = fakeGitHub(initialState(), { failOn: { [`PUT ${R}/actions/permissions/fork-pr-workflows-private-repos`]: 404 } });
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(r.results.find((x) => x.id === 'fork-pr-workflows-private-repos').result, 'not-applicable');
  assert.ok(!fake.writes().some((c) => c.path.endsWith('/rulesets')), 'no ruleset on private Free');
  // The GET answers 404 too on such a repo: readback reports not-applicable, not a difference.
  fake.state[`${R}/actions/permissions/fork-pr-workflows-private-repos`] = { status: 404, data: { message: 'Not Found' } };
  const rb = readback(fake.gh, plan);
  const row = rb.results.find((x) => x.id === 'fork-pr-workflows-private-repos');
  assert.equal(row.matches, true);
  assert.equal(row.result, 'not-applicable');
  assert.equal(rb.code, EXIT.OK, JSON.stringify(rb.results.filter((x) => !x.matches)));
});

test('rollback after a successful apply deletes the created ruleset and restores toggles', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.ok(fake.writes().some((c) => c.method === 'DELETE' && c.path === `${R}/rulesets/42`));
  assert.equal(fake.state[`${R}/vulnerability-alerts`].status, 404);
  assert.equal(fake.state[`${R}/private-vulnerability-reporting`].data.enabled, false);
  assert.deepEqual(fake.state[`${R}/rulesets`].data, []);
});

test('a second apply keeps the first run\'s writes, so rollback still restores them', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const before = initialState();
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const second = apply(fake.gh, plan, dir, { approved: true });
  assert.equal(second.code, EXIT.OK);
  assert.ok(second.results.filter((x) => x.result !== 'skipped').every((x) => x.result === 'unchanged'), JSON.stringify(second.results));
  const journal = JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
  assert.ok(journal.written.some((w) => w.id === 'ruleset' && w.created_id === 42));
  assert.equal(new Set(journal.written.map((w) => w.id)).size, journal.written.length, 'one entry per step');
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.ok(fake.writes().some((c) => c.method === 'DELETE' && c.path === `${R}/rulesets/42`));
  assert.deepEqual(fake.state[R].data, before[R].data, 'merge settings restored');
  assert.deepEqual(fake.state[`${R}/actions/permissions`].data, before[`${R}/actions/permissions`].data);
});

test('apply refuses a snapshot dir whose journal belongs to another repo', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'applied.json'), JSON.stringify({ schema: 1, repo: 'x/y', written: [], rolled_back: false }));
  const fake = fakeGitHub();
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.PRECONDITION);
  assert.equal(fake.calls.length, 0);
});

test('private repos allow all actions with required SHA or locked pins', () => {
  const plan = buildPlan({ facts: facts({ visibility: 'private' }), discovery });
  const s = plan.steps.find((x) => x.id === 'actions-permissions');
  assert.deepEqual(s.body, { enabled: true, allowed_actions: 'all', sha_pinning_required: true });
  const pub = buildPlan({ facts: facts(), discovery, renderReport: report }).steps.find((x) => x.id === 'actions-permissions');
  assert.equal(pub.body.allowed_actions, 'selected');
});

test('readback after activate accepts the active ruleset', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  assert.equal(apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true }).code, EXIT.OK);
  const ruleset = () => readback(fake.gh, plan).results.find((x) => x.id === 'ruleset');
  assert.equal(ruleset().matches, true);
  fake.state[`${R}/rulesets/42`].data.enforcement = 'active';
  assert.equal(ruleset().matches, true);
  fake.state[`${R}/rulesets/42`].data.enforcement = 'evaluate';
  assert.equal(ruleset().matches, false);
  fake.state[`${R}/rulesets/42`].data.enforcement = 'active';
  fake.state[`${R}/rulesets/42`].data.rules = [];
  assert.equal(ruleset().matches, false, 'the other ruleset fields still count');
});

test('snapshot saves one file per available step with before values', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  const r = snapshot(fake.gh, plan, dir);
  assert.equal(fake.writes().length, 0);
  const wf = r.results.find((x) => x.id === 'workflow-permissions');
  assert.deepEqual(wf.before, { default_workflow_permissions: 'write', can_approve_pull_request_reviews: false });
  assert.equal(wf.matches, false);
  assert.ok(fs.existsSync(path.join(dir, 'workflow-permissions.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'actions-access.json')), 'unavailable steps get no snapshot');
});

// ------------------------------------------------------------------ activate

// runs: workflow runs on SHA40 that GET actions/runs?head_sha=&event=push returns (the fake does
// not filter, so activate must filter by event itself). jobs: run id -> its jobs.
function activateState(runs, jobs = {}, enforcement = 'disabled') {
  const s = initialState();
  s[`${R}/actions/runs?head_sha=${SHA40}&event=push&per_page=100`] = { status: 200, data: { total_count: runs.length, workflow_runs: runs } };
  for (const [id, list] of Object.entries(jobs)) {
    s[`${R}/actions/runs/${id}/jobs?filter=latest&per_page=100`] = { status: 200, data: { total_count: list.length, jobs: list } };
  }
  s[`${R}/rulesets`] = { status: 200, data: [{ id: 7, name: RULESET_NAME, enforcement }] };
  s[`${R}/rulesets/7`] = { status: 200, data: { id: 7, name: RULESET_NAME, enforcement } };
  s[`${R}/rules/branches/main`] = { status: 200, data: [
    { type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'required_linear_history' },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci-ok', integration_id: 15368 }] } },
    { type: 'pull_request', parameters: { require_code_owner_review: true, required_approving_review_count: 0 } },
  ] };
  s[`${R}/branches/main`] = { status: 200, data: { name: 'main', commit: { sha: SHA40 } } };
  // The old check-runs signal: a green ci-ok from GitHub Actions on main. activate must not use it.
  s[`${R}/commits/${SHA40}/check-runs?check_name=ci-ok&per_page=100`] = { status: 200, data: { total_count: 1,
    check_runs: [{ id: 99, name: 'ci-ok', conclusion: 'success', app: { id: 15368 }, completed_at: '2026-11-25T12:00:00Z', check_suite: { id: 1, head_branch: 'main' } }] } };
  return s;
}

const run = (id, fields = {}) => ({ id, event: 'push', head_sha: SHA40, head_branch: 'main', path: '.github/workflows/ci.yml',
  run_attempt: 1, created_at: '2026-11-25T10:00:00Z', updated_at: '2026-11-25T10:05:00Z', ...fields });
const job = (conclusion, name = 'ci-ok') => ({ id: 1, name, status: 'completed', conclusion });
const PUSH_RUN = run(10);
const GREEN = { 10: [job('success', 'lint'), job('success')] };

for (const [name, runs, jobs] of [
  ['no workflow run', [], {}],
  ['a push run without a ci-ok job', [PUSH_RUN], { 10: [job('success', 'lint')] }],
  ['a failed ci-ok job', [PUSH_RUN], { 10: [job('failure')] }],
  ['a ci-ok job still running', [PUSH_RUN], { 10: [{ id: 1, name: 'ci-ok', status: 'in_progress', conclusion: null }] }],
  ['a green run of another workflow file', [run(10, { path: '.github/workflows/nightly.yml' })], GREEN],
  ['a green push run on another branch', [run(10, { head_branch: 'ci-setup/setup' })], GREEN],
  ['a newer green workflow_dispatch run over a failed push run',
    [PUSH_RUN, run(11, { event: 'workflow_dispatch', updated_at: '2026-11-25T11:00:00Z' })],
    { 10: [job('failure')], 11: [job('success')] }],
  ['a green push run followed by a failed newer push run',
    [PUSH_RUN, run(11, { updated_at: '2026-11-25T11:00:00Z' })], { 10: [job('success')], 11: [job('failure')] }],
]) {
  test(`activate refuses with exit 3 on ${name}`, () => {
    const fake = fakeGitHub(activateState(runs, jobs));
    const r = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
    assert.equal(r.code, EXIT.PRECONDITION, JSON.stringify(r));
    assert.match(r.error, /ci-ok/);
    assert.equal(fake.writes().length, 0);
  });
}

test('activate sets the ruleset active after a green ci-ok job in the push run of ci.yml', () => {
  const fake = fakeGitHub(activateState([PUSH_RUN], GREEN));
  const r = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(r.result, 'activated');
  assert.deepEqual(fake.writes(), [{ method: 'PUT', path: `${R}/rulesets/7`, body: { enforcement: 'active' } }]);
  assert.equal(fake.state[`${R}/rulesets/7`].data.enforcement, 'active');
});

test('activate refuses a SHA that is not the default branch head', () => {
  const s = activateState([PUSH_RUN], GREEN);
  const other = 'b'.repeat(40);
  const fake = fakeGitHub(s);
  const r = activate(fake.gh, { repo: 'o/r', sha: other });
  assert.equal(r.code, EXIT.PRECONDITION);
  assert.match(r.error, /not the head of the default branch main/);
  assert.equal(fake.writes().length, 0);
});

test('activate takes the newest push run: a green re-run after a failed run wins', () => {
  const fake = fakeGitHub(activateState([PUSH_RUN, run(12, { updated_at: '2026-11-25T11:00:00Z' })],
    { 10: [job('failure')], 12: [job('success')] }));
  const r = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
});

test('activate exits 3 when no ruleset exists', () => {
  const s = activateState([PUSH_RUN], GREEN);
  s[`${R}/rulesets`].data = [];
  const fake = fakeGitHub(s);
  const r = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.PRECONDITION);
  assert.equal(fake.writes().length, 0);
});

test('activate exits 3 with one line when GitHub answers 403 for rulesets (private repo on Free)', () => {
  const fake = fakeGitHub(activateState([PUSH_RUN], GREEN));
  const refuse = (stderr) => makeGh({ run: (args, input, opts) => (args[2] === 'GET' && args[3] === `${R}/rulesets`
    ? { status: 1, stdout: '', stderr } : fake.run(args, input, opts)) });
  const r = activate(refuse('gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n'), { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.PRECONDITION, JSON.stringify(r));
  assert.match(r.error, /^nothing can be required on this plan: .*make the repo public or move to a paid plan/);
  assert.doesNotMatch(r.error, /\n/);
  assert.equal(fake.writes().length, 0);
  // Any other failure of the read is not this condition.
  assert.throws(() => activate(refuse('gh: Server Error (HTTP 500)\n'), { repo: 'o/r', sha: SHA40 }), /HTTP 500/);
  // A 403 without GitHub's plan text (a rate limit, a token without permission) is not the plan.
  assert.throws(() => activate(refuse('gh: API rate limit exceeded for user ID 1. (HTTP 403)\n'), { repo: 'o/r', sha: SHA40 }), /rate limit/);
  assert.throws(() => activate(refuse('gh: Resource not accessible by integration (HTTP 403)\n'), { repo: 'o/r', sha: SHA40 }), /not accessible/);
});

test('activate fails when the branch rules lack the code-owner rule', () => {
  const s = activateState([PUSH_RUN], GREEN);
  s[`${R}/rules/branches/main`].data = s[`${R}/rules/branches/main`].data.filter((x) => x.type !== 'pull_request');
  const r = activate(fakeGitHub(s).gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.FAIL);
  assert.match(r.error, /pull_request/);
});

test('CLI plan writes the plan file and prints JSON with --json', (t) => {
  const dir = tmp(t);
  const f = path.join(dir, 'f.json'); const d = path.join(dir, 'd.json'); const rr = path.join(dir, 'r.json'); const out = path.join(dir, 'plan.json');
  fs.writeFileSync(f, JSON.stringify(facts()));
  fs.writeFileSync(d, JSON.stringify(discovery));
  fs.writeFileSync(rr, JSON.stringify(report));
  const so = { text: '', write(s) { this.text += s; } };
  const code = main(['plan', '--facts', f, '--discovery', d, '--render-report', rr, '--out', out, '--json'], { stdout: so, stderr: { write() {} } });
  assert.equal(code, EXIT.OK);
  const printed = JSON.parse(so.text);
  assert.deepEqual(printed, JSON.parse(fs.readFileSync(out, 'utf8')));
  assert.equal(printed.schema, 1);
  assert.equal(printed.repo, 'o/r');
});

// ------------------------------------------------------------------ CodeQL on repos without code

test('only a repo with no commits defers CodeQL default setup; a docs or README-only repo gets the step', () => {
  // GitHub accepted the step (202) for a public repo that held only a README (2026-11-26).
  for (const shape of ['docs-repo', 'empty', 'typescript']) {
    const plan = buildPlan({ facts: facts(), discovery: { ...discovery, shape }, renderReport: report });
    assert.equal(plan.steps.find((s) => s.id === 'code-scanning-default-setup').available, true, shape);
    const m = plan.manual.find((x) => /CodeQL/.test(x.title));
    assert.match(m.title, /not-applicable \(HTTP 422\)/, shape);
    assert.match(m.commands[0], /gh api -X PATCH \/repos\/o\/r\/code-scanning\/default-setup/);
    assert.ok(m.commands[0].includes('"state":"configured"'));
  }
  const noCommits = buildPlan({ facts: facts({ empty: true }), discovery: { ...discovery, shape: 'empty' }, renderReport: report });
  const cs = noCommits.steps.find((s) => s.id === 'code-scanning-default-setup');
  assert.equal(cs.available, false);
  assert.match(cs.skip_reason, /^deferred: the repo has no commits yet/);
  assert.match(noCommits.manual.find((x) => /CodeQL/.test(x.title)).title, /^After the Setup PR merges/);
});

test('a 422 from CodeQL default setup is not applicable and carries the retry command', (t) => {
  const plan = buildPlan({ facts: facts(), discovery: { ...discovery, shape: 'typescript' }, renderReport: report });
  const fake = fakeGitHub(initialState(), { failOn: { [`PATCH ${R}/code-scanning/default-setup`]: 422 } });
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  const row = r.results.find((x) => x.id === 'code-scanning-default-setup');
  assert.equal(row.result, 'not-applicable');
  assert.match(row.retry_command, /code-scanning\/default-setup/);
  assert.equal(r.results.find((x) => x.id === 'ruleset').result, 'applied', 'apply continued');
  assert.ok(plan.manual.some((m) => m.commands.includes(row.retry_command)), 'the plan manual list repeats the command');
});

test('after a CodeQL 422, readback reports the not-configured row as pending with the retry command', (t) => {
  const plan = buildPlan({ facts: facts(), discovery: { ...discovery, shape: 'typescript' }, renderReport: report });
  const fake = fakeGitHub(initialState(), { failOn: { [`PATCH ${R}/code-scanning/default-setup`]: 422 } });
  assert.equal(apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true }).code, EXIT.OK);
  // GitHub still answers GET with 200 and state "not-configured" after the refused PATCH.
  assert.equal(fake.state[`${R}/code-scanning/default-setup`].data.state, 'not-configured');
  const rb = readback(fake.gh, plan);
  assert.equal(rb.code, EXIT.OK, JSON.stringify(rb.results.filter((x) => !x.matches)));
  const row = rb.results.find((x) => x.id === 'code-scanning-default-setup');
  assert.equal(row.result, 'pending');
  assert.equal(row.matches, true);
  assert.match(row.retry_command, /gh api -X PATCH \/repos\/o\/r\/code-scanning\/default-setup/);
  const err = { text: '', write(s) { this.text += s; } };
  const planFile = path.join(tmp(t), 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify(plan));
  assert.equal(main(['readback', '--plan', planFile], { gh: fake.gh, stderr: err }), EXIT.OK);
  assert.match(err.text, /code-scanning-default-setup: pending/);
  assert.ok(err.text.includes(`retry later: ${row.retry_command}`), err.text);
  // A configured read matches; any other state is still a difference.
  fake.state[`${R}/code-scanning/default-setup`].data.state = 'configured';
  const ok = readback(fake.gh, plan).results.find((x) => x.id === 'code-scanning-default-setup');
  assert.equal(ok.matches, true);
  assert.equal(ok.result, undefined);
  fake.state[`${R}/code-scanning/default-setup`].data.state = 'failed';
  assert.equal(readback(fake.gh, plan).results.find((x) => x.id === 'code-scanning-default-setup').matches, false);
});

// ------------------------------------------------------------------ ruleset enforcement

test('an update of a live active ruleset keeps it active when the facts missed it', (t) => {
  const plan = buildPlan({ facts: facts({ rulesets: [] }), discovery, renderReport: report });
  const state = initialState();
  state[`${R}/rulesets`] = { status: 200, data: [{ id: 9, name: RULESET_NAME, enforcement: 'active' }] };
  state[`${R}/rulesets/9`] = { status: 200, data: { id: 9, name: RULESET_NAME, enforcement: 'active', target: 'branch', rules: [] } };
  const fake = fakeGitHub(state);
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  const put = fake.writes().find((c) => c.method === 'PUT' && c.path === `${R}/rulesets/9`);
  assert.ok(put, 'PUT to the live ruleset');
  assert.equal(put.body.enforcement, 'active');
  assert.equal(fake.state[`${R}/rulesets/9`].data.enforcement, 'active');
});

// ------------------------------------------------------------------ read-back guard and rollback honesty

test('a write that GitHub accepts but does not keep fails apply and rolls back', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const before = initialState();
  const fake = fakeGitHub(initialState(), { frozen: new Set([`PUT ${R}/actions/permissions/workflow`]) });
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.equal(r.failed, 'workflow-permissions');
  assert.match(r.error, /read-back/);
  assert.ok(r.rollback.some((x) => x.id === 'actions-permissions' && x.rolled_back));
  assert.deepEqual(fake.state[R].data, before[R].data, 'merge settings restored');
});

test('a failed restore stays in the journal, so a retry and a later rollback still restore it', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub(initialState(), { failOn: {
    [`PUT ${R}/automated-security-fixes`]: 422, [`DELETE ${R}/vulnerability-alerts`]: 500 } });
  const first = apply(fake.gh, plan, dir, { approved: true });
  assert.equal(first.code, EXIT.FAIL);
  assert.ok(first.not_rolled_back.includes('vulnerability-alerts'));
  const journal = JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
  assert.equal(journal.rolled_back, false);
  assert.deepEqual(journal.written.map((w) => w.id), ['vulnerability-alerts']);
  delete fake.failOn[`PUT ${R}/automated-security-fixes`];
  delete fake.failOn[`DELETE ${R}/vulnerability-alerts`];
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(fake.state[`${R}/vulnerability-alerts`].status, 404, 'alerts restored to off');
});

for (const [name, setup, id] of [
  ['a no-op toggle DELETE', (f) => f.frozen.add(`DELETE ${R}/automated-security-fixes`), 'automated-security-fixes'],
  ['a failing toggle DELETE', (f) => { f.failOn[`DELETE ${R}/private-vulnerability-reporting`] = 500; }, 'private-vulnerability-reporting'],
  ['a no-op restore PUT', (f) => f.frozen.add(`PUT ${R}/actions/permissions`), 'actions-permissions'],
  ['a no-op restore PATCH', (f) => f.frozen.add(`PATCH ${R}`), 'repo-merge-settings'],
  ['a failing ruleset DELETE', (f) => { f.failOn[`DELETE ${R}/rulesets/42`] = 500; }, 'ruleset'],
  ['a no-op ruleset DELETE', (f) => f.frozen.add(`DELETE ${R}/rulesets/42`), 'ruleset'],
]) {
  test(`rollback reports ${name} as not rolled back`, (t) => {
    const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
    const fake = fakeGitHub();
    const dir = path.join(tmp(t), 'snap');
    assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
    setup(fake);
    const r = rollback(fake.gh, plan, dir);
    assert.equal(r.code, EXIT.FAIL, JSON.stringify(r));
    assert.ok(r.not_rolled_back.includes(id), JSON.stringify(r.not_rolled_back));
    assert.equal(r.results.find((x) => x.id === id).rolled_back, false);
    const journal = JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
    assert.equal(journal.rolled_back, false);
    assert.ok(journal.written.some((w) => w.id === id), 'the record stays for the next rollback');
  });
}

function preexistingRuleset() {
  const state = initialState();
  const old = { id: 9, name: RULESET_NAME, target: 'branch', enforcement: 'disabled', bypass_actors: [],
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'deletion' }] };
  state[`${R}/rulesets`] = { status: 200, data: [{ id: 9, name: RULESET_NAME, enforcement: 'disabled' }] };
  state[`${R}/rulesets/9`] = { status: 200, data: structuredClone(old) };
  return { state, old };
}

test('rollback restores every field of a pre-existing ruleset', (t) => {
  const { state, old } = preexistingRuleset();
  const plan = buildPlan({ facts: facts({ rulesets: [{ id: 9, name: RULESET_NAME, enforcement: 'disabled' }] }), discovery, renderReport: report });
  const fake = fakeGitHub(state);
  const dir = path.join(tmp(t), 'snap');
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  assert.notDeepEqual(fake.state[`${R}/rulesets/9`].data.rules, old.rules, 'apply changed the rules');
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.deepEqual(fake.state[`${R}/rulesets/9`].data.rules, old.rules);
});

test('a no-op restore of a pre-existing ruleset is not rolled back', (t) => {
  const { state } = preexistingRuleset();
  const plan = buildPlan({ facts: facts({ rulesets: [{ id: 9, name: RULESET_NAME, enforcement: 'disabled' }] }), discovery, renderReport: report });
  const fake = fakeGitHub(state);
  const dir = path.join(tmp(t), 'snap');
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  fake.frozen.add(`PUT ${R}/rulesets/9`);
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.FAIL);
  assert.ok(r.not_rolled_back.includes('ruleset'));
});

// ------------------------------------------------------------------ snapshot directory ownership

function otherRepoFacts() {
  const f = facts();
  f.repo = { ...f.repo, owner: 'x', name: 'y', full_name: 'x/y' };
  return f;
}

test('snapshot writes meta.json with the repo and the plan sha256', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  assert.equal(snapshot(fakeGitHub().gh, plan, dir).code, EXIT.OK);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  assert.deepEqual(meta, { schema: 1, repo: 'o/r', plan_sha256: planSha256(plan) });
  assert.match(meta.plan_sha256, /^[0-9a-f]{64}$/);
});

test('apply, snapshot and rollback refuse a directory made for another repo or plan', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub();
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const calls = fake.calls.length;
  const other = buildPlan({ facts: otherRepoFacts(), discovery, renderReport: report });
  const a = apply(fake.gh, other, dir, { approved: true });
  assert.equal(a.code, EXIT.PRECONDITION);
  assert.match(a.error, /belongs to o\/r/);
  assert.equal(snapshot(fake.gh, other, dir).code, EXIT.PRECONDITION);
  assert.equal(rollback(fake.gh, other, dir).code, EXIT.PRECONDITION);
  const changed = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const rb = rollback(fake.gh, changed, dir);
  assert.equal(rb.code, EXIT.PRECONDITION);
  assert.match(rb.error, /another plan/);
  assert.equal(fake.calls.length, calls, 'no gh call after a refusal');
  assert.equal(rollback(fake.gh, plan, dir).code, EXIT.OK, 'the plan that made the directory still rolls back');
});

test('a rebuilt plan is refused on the old directory with what to do, and rollback with the old plan clears it', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub(initialState(), { failOn: {
    [`PUT ${R}/automated-security-fixes`]: 422, [`DELETE ${R}/vulnerability-alerts`]: 500 } });
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.FAIL);
  delete fake.failOn[`PUT ${R}/automated-security-fixes`];
  delete fake.failOn[`DELETE ${R}/vulnerability-alerts`];
  const rebuilt = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const calls = fake.calls.length;
  const refused = apply(fake.gh, rebuilt, dir, { approved: true });
  assert.equal(refused.code, EXIT.PRECONDITION);
  assert.match(refused.error, /another plan/);
  assert.match(refused.error, /no rollback restored: vulnerability-alerts/);
  assert.ok(refused.error.includes(`settings.mjs rollback --plan <that plan file> --snapshot-dir ${dir}`), refused.error);
  assert.match(refused.error, /reports success; then start a new --snapshot-dir/);
  assert.equal(fake.calls.length, calls, 'no gh call after the refusal');
  // The old plan still rolls the old directory back.
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(fake.state[`${R}/vulnerability-alerts`].status, 404, 'alerts restored to off');
  const journal = JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));
  assert.equal(journal.rolled_back, true);
  assert.deepEqual(journal.written, []);
  assert.equal(apply(fake.gh, rebuilt, path.join(tmp(t), 'snap2'), { approved: true }).code, EXIT.OK, 'a new directory takes the new plan');
});

test('rollback skips a snapshot read from another path', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub();
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const file = path.join(dir, 'actions-permissions.json');
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...snap, path: '/repos/x/y/actions/permissions' }));
  const writesBefore = fake.writes().length;
  const r = rollback(fake.gh, plan, dir);
  assert.equal(r.code, EXIT.FAIL);
  const row = r.results.find((x) => x.id === 'actions-permissions');
  assert.equal(row.rolled_back, false);
  assert.match(row.reason, /another plan/);
  assert.ok(!fake.writes().slice(writesBefore).some((c) => c.path === `${R}/actions/permissions`), 'no restore write');
});

test('a second snapshot keeps the before-state of steps an apply wrote', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub();
  assert.equal(snapshot(fake.gh, plan, dir).code, EXIT.OK);
  assert.equal(apply(fake.gh, plan, dir, { approved: true }).code, EXIT.OK);
  const file = path.join(dir, 'actions-permissions.json');
  const saved = fs.readFileSync(file, 'utf8');
  const again = snapshot(fake.gh, plan, dir);
  assert.equal(again.results.find((x) => x.id === 'actions-permissions').result, 'kept');
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});

// ------------------------------------------------------------------ readback pending rows

test('readback reports a missing CODEOWNERS as pending and real errors as a difference', () => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const state = initialState();
  state[`${R}/codeowners/errors`] = { status: 404, data: { message: 'Not Found' } };
  const row = (s) => readback(fakeGitHub(s).gh, plan).results.find((x) => x.id === 'check-codeowners-errors');
  assert.equal(row(state).result, 'pending');
  assert.equal(row(state).matches, true);
  state[`${R}/codeowners/errors`] = { status: 200, data: { errors: [{ line: 1, kind: 'Unknown owner' }] } };
  assert.equal(row(state).matches, false);
  assert.equal(row(state).result, undefined);
});

test('readback counts an open invitation of another account as a difference', () => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report, agent: 'agent' });
  const state = initialState();
  state[`${R}/invitations`].data = [{ id: 1, invitee: { login: 'agent' } }, { id: 2, invitee: { login: 'stranger' } }];
  const rb = readback(fakeGitHub(state).gh, plan);
  assert.equal(rb.results.find((x) => x.id === 'check-invitations').matches, false);
  assert.equal(rb.results.find((x) => x.id === 'check-agent-permission').result, 'pending');
  assert.equal(rb.code, EXIT.FAIL);
});

// ------------------------------------------------------------------ activate post-write checks

const withRules = (edit) => {
  const s = activateState([PUSH_RUN], GREEN);
  s[`${R}/rules/branches/main`].data = edit(s[`${R}/rules/branches/main`].data);
  return s;
};
const ciOkWith = (check) => (rules) => rules.map((x) => (x.type === 'required_status_checks'
  ? { ...x, parameters: { required_status_checks: [check] } } : x));

for (const [name, state, pattern] of [
  ['a ci-ok rule from another app', () => withRules(ciOkWith({ context: 'ci-ok', integration_id: 999 })), /from app 15368/],
  ['a ci-ok rule with no app', () => withRules(ciOkWith({ context: 'ci-ok' })), /from app 15368/],
  ['no deletion rule', () => withRules((r) => r.filter((x) => x.type !== 'deletion')), /deletion/],
  ['no non_fast_forward rule', () => withRules((r) => r.filter((x) => x.type !== 'non_fast_forward')), /non_fast_forward/],
  ['no linear history rule', () => withRules((r) => r.filter((x) => x.type !== 'required_linear_history')), /required_linear_history/],
]) {
  test(`activate fails on ${name}`, () => {
    const r = activate(fakeGitHub(state()).gh, { repo: 'o/r', sha: SHA40 });
    assert.equal(r.code, EXIT.FAIL, JSON.stringify(r));
    assert.match(r.error, pattern);
  });
}

test('activate fails when the ruleset reads back disabled after the PUT', () => {
  const fake = fakeGitHub(activateState([PUSH_RUN], GREEN), { frozen: new Set([`PUT ${R}/rulesets/7`]) });
  const r = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(r.code, EXIT.FAIL);
  assert.match(r.error, /enforcement disabled/);
});

// ------------------------------------------------------------------ write-ahead journal

const readJournal = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'applied.json'), 'utf8'));

test('a PATCH that GitHub applies but whose response times out is rolled back', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const before = initialState();
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  const r = apply(lostResponse(fake, `PATCH ${R}`), plan, dir, { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.equal(r.failed, 'repo-merge-settings');
  assert.match(r.error, /timed out/);
  assert.deepEqual(r.rollback.map((x) => x.id), ['repo-merge-settings']);
  assert.deepEqual(r.not_rolled_back, []);
  assert.deepEqual(fake.state[R].data, before[R].data, 'merge settings restored');
  assert.deepEqual(readJournal(dir).written, []);
});

test('a ruleset POST that GitHub applies but whose response times out is found by name and deleted', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const dir = path.join(tmp(t), 'snap');
  const r = apply(lostResponse(fake, `POST ${R}/rulesets`), plan, dir, { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.equal(r.failed, 'ruleset');
  const row = r.rollback.find((x) => x.id === 'ruleset');
  assert.equal(row.rolled_back, true, JSON.stringify(row));
  assert.equal(row.deleted_id, 42);
  assert.deepEqual(r.not_rolled_back, []);
  assert.ok(fake.writes().some((c) => c.method === 'DELETE' && c.path === `${R}/rulesets/42`));
  assert.deepEqual(fake.state[`${R}/rulesets`].data, []);
  assert.equal(fake.state[`${R}/vulnerability-alerts`].status, 404, 'earlier writes restored too');
});

test('only a 4xx answer other than 408 proves that a write did not happen', () => {
  for (const s of [400, 403, 404, 409, 422, 429]) assert.equal(isDefiniteRefusal(s), true, String(s));
  for (const s of [408, 500, 502, 503, 504, null, undefined, 'x']) assert.equal(isDefiniteRefusal(s), false, String(s));
});

for (const status of [502, 504, 408]) {
  test(`a write that GitHub applies but answers with HTTP ${status} is rolled back`, (t) => {
    const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
    const before = initialState();
    const fake = fakeGitHub();
    const dir = path.join(tmp(t), 'snap');
    const r = apply(lostResponse(fake, `PATCH ${R}`, () => {}, { status }), plan, dir, { approved: true });
    assert.equal(r.code, EXIT.FAIL);
    assert.equal(r.failed, 'repo-merge-settings');
    assert.deepEqual(r.rollback.map((x) => x.id), ['repo-merge-settings'], 'the in-flight entry was kept and restored');
    assert.deepEqual(r.not_rolled_back, []);
    assert.deepEqual(fake.state[R].data, before[R].data, 'merge settings restored');
  });
}

test('a ruleset POST that GitHub applies but answers with HTTP 504 is found by name and deleted', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const r = apply(lostResponse(fake, `POST ${R}/rulesets`, () => {}, { status: 504 }), plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  const row = r.rollback.find((x) => x.id === 'ruleset');
  assert.equal(row.rolled_back, true, JSON.stringify(row));
  assert.equal(row.deleted_id, 42);
  assert.deepEqual(fake.state[`${R}/rulesets`].data, []);
});

test('a ruleset POST that times out before it reaches GitHub deletes nothing', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const fake = fakeGitHub();
  const r = apply(lostResponse(fake, `POST ${R}/rulesets`, () => {}, { reached: false }), plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  const row = r.rollback.find((x) => x.id === 'ruleset');
  assert.equal(row.rolled_back, true);
  assert.equal(row.deleted_id, undefined);
  assert.ok(!fake.writes().some((c) => c.method === 'DELETE' && c.path.includes('/rulesets/')));
});

test('an in-flight PUT of a pre-existing ruleset restores it and never deletes it', (t) => {
  const { state, old } = preexistingRuleset();
  const plan = buildPlan({ facts: facts({ rulesets: [{ id: 9, name: RULESET_NAME, enforcement: 'disabled' }] }), discovery, renderReport: report });
  const fake = fakeGitHub(state);
  const r = apply(lostResponse(fake, `PUT ${R}/rulesets/9`), plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.deepEqual(r.not_rolled_back, []);
  assert.ok(!fake.writes().some((c) => c.method === 'DELETE' && c.path.includes('/rulesets/')));
  assert.deepEqual(fake.state[`${R}/rulesets/9`].data.rules, old.rules);
});

test('a write GitHub refuses with an HTTP status leaves no in-flight entry', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const dir = path.join(tmp(t), 'snap');
  const fake = fakeGitHub(initialState(), { failOn: { [`PUT ${R}/actions/permissions/workflow`]: 422 } });
  // The journal as the next call (the first restore) finds it, right after the refusal.
  let refused = false; let journalAfter = null;
  const gh = makeGh({ run: (args, input, opts) => {
    if (refused && !journalAfter) journalAfter = readJournal(dir);
    const out = fake.run(args, input, opts);
    if (`${args[2]} ${args[3]}` === `PUT ${R}/actions/permissions/workflow`) refused = true;
    return out;
  } });
  const r = apply(gh, plan, dir, { approved: true });
  assert.equal(r.code, EXIT.FAIL);
  assert.ok(journalAfter, 'a call followed the refusal');
  assert.ok(!journalAfter.written.some((w) => w.id === 'workflow-permissions'), JSON.stringify(journalAfter.written));
  assert.ok(journalAfter.written.every((w) => !w.in_flight), 'the writes before it are settled');
  assert.ok(!r.rollback.some((x) => x.id === 'workflow-permissions'));
  // A not-applicable refusal leaves no entry either.
  const cq = fakeGitHub(initialState(), { failOn: { [`PATCH ${R}/code-scanning/default-setup`]: 422 } });
  const dir2 = path.join(tmp(t), 'snap2');
  assert.equal(apply(cq.gh, plan, dir2, { approved: true }).code, EXIT.OK);
  assert.ok(!readJournal(dir2).written.some((w) => w.id === 'code-scanning-default-setup'));
});

for (const [key, id] of [[`PUT ${R}/actions/permissions`, 'actions-permissions'], [`POST ${R}/rulesets`, 'ruleset']]) {
  test(`a process killed during the ${id} write leaves an in-flight entry that resume and rollback honour`, (t) => {
    const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
    const before = initialState();
    const fake = fakeGitHub();
    const dir = path.join(tmp(t), 'snap');
    let journalAtKill; let stateAtKill;
    const gh = lostResponse(fake, key, () => {
      journalAtKill = fs.readFileSync(path.join(dir, 'applied.json'), 'utf8');
      stateAtKill = structuredClone(fake.state);
    });
    assert.equal(apply(gh, plan, dir, { approved: true }).code, EXIT.FAIL);
    // The process died at that call: put back the journal file and GitHub's state of that moment.
    fs.writeFileSync(path.join(dir, 'applied.json'), journalAtKill);
    for (const k of Object.keys(fake.state)) delete fake.state[k];
    Object.assign(fake.state, stateAtKill);
    assert.deepEqual(JSON.parse(journalAtKill).written.find((w) => w.id === id), { id, in_flight: true, created_id: null });
    const again = apply(fake.gh, plan, dir, { approved: true });
    assert.equal(again.code, EXIT.OK, JSON.stringify(again));
    assert.equal(again.results.find((x) => x.id === id).result, 'unchanged');
    const entry = readJournal(dir).written.find((w) => w.id === id);
    assert.equal(entry.in_flight, false, 'a verified read-back settles the entry');
    if (id === 'ruleset') assert.equal(entry.created_id, 42);
    const rb = rollback(fake.gh, plan, dir);
    assert.equal(rb.code, EXIT.OK, JSON.stringify(rb));
    assert.deepEqual(fake.state[`${R}/actions/permissions`].data, before[`${R}/actions/permissions`].data);
    assert.deepEqual(fake.state[`${R}/rulesets`].data, []);
    assert.deepEqual(fake.state[R].data, before[R].data);
  });
}

// ------------------------------------------------------------------ rulesets on private paid plans

test('a private repo on a paid plan gets the ruleset step, created disabled; private Free does not', () => {
  for (const planName of ['pro', 'team', 'enterprise']) {
    const plan = buildPlan({ facts: facts({ visibility: 'private', plan: planName }), discovery });
    const s = plan.steps.find((x) => x.id === 'ruleset');
    assert.equal(s.available, true, planName);
    assert.equal(s.body.enforcement, 'disabled', planName);
    assert.ok(!plan.steps.some((x) => x.id === 'code-owner-enforcement'), planName);
    assert.ok(plan.checks.some((x) => x.id === 'check-codeowners-errors'), planName);
  }
  for (const visibility of ['private', 'internal']) {
    const free = buildPlan({ facts: facts({ visibility, plan: 'free' }), discovery });
    const s = free.steps.find((x) => x.id === 'ruleset');
    assert.equal(s.available, false, visibility);
    assert.match(s.skip_reason, /on Free: nothing can be required/);
  }
});

test('apply then activate work on a private repo on Pro', (t) => {
  const plan = buildPlan({ facts: facts({ visibility: 'private', plan: 'pro' }), discovery });
  const state = activateState([PUSH_RUN], GREEN);
  state[R].data.private = true;
  state[R].data.visibility = 'private';
  state[`${R}/rulesets`].data = [];
  delete state[`${R}/rulesets/7`];
  const fake = fakeGitHub(state);
  const r = apply(fake.gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(r.results.find((x) => x.id === 'ruleset').result, 'applied');
  assert.equal(fake.state[`${R}/rulesets/42`].data.enforcement, 'disabled');
  const a = activate(fake.gh, { repo: 'o/r', sha: SHA40 });
  assert.equal(a.code, EXIT.OK, JSON.stringify(a));
  assert.equal(a.result, 'activated');
  assert.equal(a.ruleset_id, 42);
  assert.equal(fake.state[`${R}/rulesets/42`].data.enforcement, 'active');
});

// ------------------------------------------------------------------ CLI options

test('an unknown option is a usage error and runs nothing', (t) => {
  assert.throws(() => parseArgs(['apply', '--plan', 'p', '--snapshot-dir', 'd', '--approved', '--dry-run', 'true']),
    (e) => e instanceof UsageError && e.code === EXIT.INCOMPLETE && /--dry-run/.test(e.message));
  assert.throws(() => parseArgs(['apply', '--plan', 'p', '--dir', 'd']), /unknown option --dir for apply/);
  assert.doesNotThrow(() => parseArgs(['readback', '--plan', 'p', '--json']));
  const dir = tmp(t);
  const planFile = path.join(dir, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify(buildPlan({ facts: facts(), discovery, renderReport: report })));
  const fake = fakeGitHub();
  const err = { text: '', write(x) { this.text += x; } };
  const code = main(['apply', '--plan', planFile, '--snapshot-dir', path.join(dir, 'snap'), '--approved', '--dry-run', 'true'],
    { gh: fake.gh, stderr: err });
  assert.equal(code, EXIT.INCOMPLETE);
  assert.match(err.text, /--dry-run/);
  assert.equal(fake.calls.length, 0);
});

// ------------------------------------------------------------------ live-run findings

test('private repo: the fork-PR step asks only for what GitHub stores while fork runs are off', (t) => {
  const plan = buildPlan({ facts: facts({ visibility: 'private' }), discovery });
  const P = `${R}/actions/permissions/fork-pr-workflows-private-repos`;
  const state = initialState();
  state[P] = { status: 200, data: { run_workflows_from_fork_pull_requests: true, send_write_tokens_to_workflows: false,
    send_secrets_and_variables: false, require_approval_for_fork_pr_workflows: true } };
  const fake = fakeGitHub(state);
  // GitHub answers 204 but stores require_approval false while fork runs are off (seen live, twice).
  const run = (args, input, o) => {
    const out = fake.run(args, input, o);
    if (args[2] === 'PUT' && args[3] === P && fake.state[P].data.run_workflows_from_fork_pull_requests === false) {
      fake.state[P].data.require_approval_for_fork_pr_workflows = false;
    }
    return out;
  };
  const gh = makeGh({ run });
  const r = apply(gh, plan, path.join(tmp(t), 'snap'), { approved: true });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r));
  assert.equal(r.results.find((x) => x.id === 'fork-pr-workflows-private-repos').result, 'applied');
  const row = readback(gh, plan).results.find((x) => x.id === 'fork-pr-workflows-private-repos');
  assert.equal(row.matches, true, JSON.stringify(row));
});

test('a snapshot never stores the temp_clone_token of a private repo', (t) => {
  const plan = buildPlan({ facts: facts({ visibility: 'private' }), discovery });
  const state = initialState();
  const token = 'not-a-real-clone-token-value';
  state[R].data.temp_clone_token = token;
  const fake = fakeGitHub(state);
  const dir = path.join(tmp(t), 'snap');
  assert.equal(snapshot(fake.gh, plan, dir).code, EXIT.OK);
  const text = fs.readFileSync(path.join(dir, 'repo-merge-settings.json'), 'utf8');
  assert.ok(!text.includes('temp_clone_token') && !text.includes(token), text);
  assert.equal(JSON.parse(text).data.allow_merge_commit, true, 'the other fields stay for the restore');
  // apply takes its own snapshot when the directory has none.
  const dir2 = path.join(tmp(t), 'snap2');
  apply(fake.gh, plan, dir2, { approved: true });
  for (const f of fs.readdirSync(dir2)) assert.ok(!fs.readFileSync(path.join(dir2, f), 'utf8').includes(token), f);
});

// A gh whose answers to `key` ("METHOD path") follow `answers` (an HTTP status, or null for no
// HTTP answer), then come from the fake. attempts(key) counts every call of `key`.
function flakyGh(fake, key, answers) {
  const left = [...answers];
  let count = 0;
  const run = (args, input, o) => {
    if (`${args[2]} ${args[3]}` === key) {
      count += 1;
      if (left.length) {
        const s = left.shift();
        if (s === null) throw new GhError(`gh api ${key} timed out after 60000 ms`, { args, timedOut: true });
        return { status: 1, stdout: `HTTP/2.0 ${s} X\n\n{"message":"No server is currently available"}`, stderr: '' };
      }
    }
    return fake.run(args, input, o);
  };
  return { gh: makeGh({ run }), attempts: () => count };
}

function planFileFor(t, plan) {
  const dir = tmp(t);
  const file = path.join(dir, 'plan.json');
  fs.writeFileSync(file, JSON.stringify(plan));
  return { dir, file };
}

test('a read that fails with a 5xx or without an answer is tried again with a growing wait', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const { dir, file } = planFileFor(t, plan);
  const flaky = flakyGh(fakeGitHub(), `GET ${R}`, [503, null]);
  const waits = [];
  const code = main(['snapshot', '--plan', file, '--dir', path.join(dir, 'snap')],
    { gh: flaky.gh, sleep: (ms) => waits.push(ms), stderr: { write() {} } });
  assert.equal(code, EXIT.OK);
  // Two failed answers, then the third attempt reads the value (other steps read the same path).
  assert.ok(flaky.attempts() >= 3);
  assert.equal(waits.length, 2);
  assert.ok(waits[1] > waits[0], `growing waits: ${waits}`);
});

test('apply fails after 3 failed attempts of a read and writes nothing', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const { dir, file } = planFileFor(t, plan);
  const fake = fakeGitHub();
  const flaky = flakyGh(fake, `GET ${R}`, [503, 502, 500, 503]);
  let err = '';
  const code = main(['apply', '--plan', file, '--snapshot-dir', path.join(dir, 'snap'), '--approved'],
    { gh: flaky.gh, sleep: () => {}, stderr: { write(s) { err += s; } } });
  assert.equal(code, EXIT.FAIL);
  assert.equal(flaky.attempts(), 3);
  assert.match(err, /3 attempts/);
  assert.deepEqual(fake.writes(), []);
});

test('a write that fails with a 5xx is never retried', (t) => {
  const plan = buildPlan({ facts: facts(), discovery, renderReport: report });
  const { dir, file } = planFileFor(t, plan);
  const fake = fakeGitHub();
  const flaky = flakyGh(fake, `PUT ${R}/actions/permissions`, [503, 503, 503]);
  const code = main(['apply', '--plan', file, '--snapshot-dir', path.join(dir, 'snap'), '--approved'],
    { gh: flaky.gh, sleep: () => {}, stderr: { write() {} } });
  assert.equal(code, EXIT.FAIL);
  // One write; the rollback restores the step with one more PUT from the snapshot.
  assert.ok(flaky.attempts() <= 2, `PUT attempts: ${flaky.attempts()}`);
});

test('a 4xx read is final', () => {
  assert.equal(isTransientReadError(new GhError('x', { status: 503 })), true);
  assert.equal(isTransientReadError(new GhError('x', { timedOut: true })), true);
  assert.equal(isTransientReadError(new GhError('x', { status: 404 })), false);
  assert.equal(isTransientReadError(new GhError('x', { stderr: 'gh: Not Found (HTTP 404)' })), false);
});
