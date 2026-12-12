// GitHub facts for factory-audit: pure functions from "gh api --include" output to facts. No
// network and no process here; scripts/remote.mjs runs gh and passes the output in.
//
//   parseResponse(result)  -> { ok: true, body } or { ok: false, reason }; an ok result also has
//     next: true when the Link header names a next page
//     result is what a runner returns for one call: { status, stdout, error, signal }, the shape
//     of spawnSync. The HTTP status comes from the status line that --include prints. The
//     message text of an API error is never returned: a 403 is classified by the
//     x-ratelimit-remaining and retry-after headers and by one fixed phrase of the plan-limit message.
//   buildFacts(responses, { repo, branch, runs }) -> the report (see remote.mjs)
//   renderFacts(report) -> the Markdown section "GitHub settings and CI runs"
//
// Every fact is a value or { unknown: <reason> }, with a reason from REASONS. Each unknown is also
// listed in report.unknown as { fact, reason }. Names from GitHub (branches, check contexts,
// workflow names and paths, conclusions, rule types) are data: they pass cleanText with a cap.

import { cleanText } from './evaluate.mjs';
import { code, plain } from './render.mjs';

export const REASONS = {
  'gh-missing': 'the gh command is not installed or not on PATH',
  'unauthenticated-401': 'gh is not logged in, or its token was refused (HTTP 401)',
  'refused-403': 'GitHub refused the request (HTTP 403)',
  'plan-limit': 'the plan of the account does not offer this feature for this repository (HTTP 403)',
  'rate-limited': 'the API rate limit is used up (HTTP 403 or 429)',
  'not-found-404': 'not found, or the login lacks the permission to see it (HTTP 404)',
  'http-error': 'GitHub answered with another HTTP error',
  'timeout': 'gh did not answer in time',
  'gh-failed': 'gh failed before it printed an HTTP status',
  'bad-response': 'the response was not the JSON shape that the script expects',
  'not-returned': 'the response holds no value for this field; GitHub returns it only to a login with write access',
  'no-branch': 'the branch is unknown because the repository could not be read',
  'truncated': 'the response has more pages than the one page that the script reads',
};

export const NAME_CAP = 200;
const BRANCH_CAP = 255;
const TYPE_CAP = 60;

// One fixed phrase of the message that GitHub returns for a feature that the plan lacks. The
// message is matched here and then dropped; it never reaches the report.
const PLAN_LIMIT = /upgrade to github pro|make this repository public/i;

const name = (value, cap = NAME_CAP) => cleanText(value, cap);

function headerValue(headers, key) {
  const re = new RegExp('^' + key + ':\\s*(.*?)\\s*$', 'im');
  const m = re.exec(headers);
  return m ? m[1] : null;
}

export function parseResponse(result) {
  if (result.error && result.error.code === 'ENOENT') return { ok: false, reason: 'gh-missing' };
  if ((result.error && result.error.code === 'ETIMEDOUT') || result.signal) return { ok: false, reason: 'timeout' };
  const out = typeof result.stdout === 'string' ? result.stdout : '';
  const status = /^HTTP\/[0-9.]+ ([0-9]{3})\b/.exec(out);
  if (!status) return { ok: false, reason: result.status === 4 ? 'unauthenticated-401' : 'gh-failed' };
  const split = /\r?\n\r?\n/.exec(out);
  const headers = split ? out.slice(0, split.index) : out;
  const raw = split ? out.slice(split.index + split[0].length) : '';
  const http = Number(status[1]);
  let body;
  try { body = JSON.parse(raw); } catch { body = undefined; }
  if (http >= 200 && http < 300) {
    if (body === undefined) return { ok: false, reason: 'bad-response' };
    return /<[^>]*>\s*;\s*rel="?next"?/i.test(headerValue(headers, 'link') ?? '') ? { ok: true, body, next: true } : { ok: true, body };
  }
  if (http === 401) return { ok: false, reason: 'unauthenticated-401' };
  // A secondary rate limit is a 403 with a Retry-After header; the primary one leaves no request.
  if (http === 429 || (http === 403 && (headerValue(headers, 'x-ratelimit-remaining') === '0' || headerValue(headers, 'retry-after') !== null))) {
    return { ok: false, reason: 'rate-limited' };
  }
  if (http === 403) {
    const message = body && typeof body.message === 'string' ? body.message : '';
    return { ok: false, reason: PLAN_LIMIT.test(message) ? 'plan-limit' : 'refused-403' };
  }
  if (http === 404) return { ok: false, reason: 'not-found-404' };
  return { ok: false, reason: 'http-error' };
}

// A branch name that the script may put into an API path: text with no control or format
// character, at most 255 characters, no ".." segment.
export function validBranch(value) {
  return typeof value === 'string' && value !== '' && value.length <= BRANCH_CAP && cleanText(value, BRANCH_CAP) === value
    && !value.split('/').includes('..') && !value.split('/').includes('.');
}

export const branchPath = (branch) => branch.split('/').map(encodeURIComponent).join('/');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Collects the unknowns of one report. fact() returns the value or records the reason.
function tracker() {
  const list = [];
  return {
    list,
    unknown(fact, reason) {
      list.push({ fact, reason });
      return { unknown: reason };
    },
  };
}

function repositoryFacts(res, t) {
  if (!res.ok) return t.unknown('repository', res.reason);
  const b = res.body;
  if (!isObject(b)) return t.unknown('repository', 'bad-response');
  const bool = (key, fact) => (typeof b[key] === 'boolean' ? b[key] : t.unknown(fact, b[key] === null || b[key] === undefined ? 'not-returned' : 'bad-response'));
  const flags = { merge: b.allow_merge_commit, squash: b.allow_squash_merge, rebase: b.allow_rebase_merge };
  const methods = Object.values(flags).every((v) => typeof v === 'boolean')
    ? Object.keys(flags).filter((k) => flags[k])
    : t.unknown('repository.merge.allowed_methods', 'not-returned');
  return {
    default_branch: typeof b.default_branch === 'string' && validBranch(b.default_branch) ? b.default_branch : t.unknown('repository.default_branch', 'bad-response'),
    visibility: typeof b.visibility === 'string' ? name(b.visibility, TYPE_CAP) : t.unknown('repository.visibility', 'not-returned'),
    archived: bool('archived', 'repository.archived'),
    fork: bool('fork', 'repository.fork'),
    parent: b.fork !== true ? null
      : typeof b.parent?.full_name === 'string' ? name(b.parent.full_name) : t.unknown('repository.parent', 'not-returned'),
    merge: {
      allowed_methods: methods,
      auto_merge: bool('allow_auto_merge', 'repository.merge.auto_merge'),
      delete_branch_on_merge: bool('delete_branch_on_merge', 'repository.merge.delete_branch_on_merge'),
    },
  };
}

const contextsOf = (list) => [...new Set(list.map((c) => name(c)).filter((c) => c !== ''))].sort(byCode);

// Each required check with its app constraint: app_id is the id of the one GitHub App whose check
// run counts (ruleset integration_id, classic app_id), or null when a check from any source counts.
function checksOf(list, appKey) {
  const seen = new Map();
  for (const c of list) {
    const context = name(c.context);
    if (context === '') continue;
    const appId = Number.isInteger(c[appKey]) ? c[appKey] : null;
    // A name that the cleaning cut or changed is not the name GitHub compares: it supports no exact match.
    const inexact = context !== c.context;
    const item = inexact ? { context, app_id: appId, inexact: true } : { context, app_id: appId };
    seen.set(JSON.stringify([context, appId, inexact]), item);
  }
  return [...seen.values()].sort((x, y) => byCode(x.context, y.context) || (x.app_id ?? -1) - (y.app_id ?? -1));
}

// The active rules of the branch, from rulesets. Several rulesets can apply; their rules add up:
// the highest approval count, the union of the required contexts, strict when any rule is strict.
function rulesFacts(res, t) {
  if (!res.ok) return t.unknown('rules', res.reason);
  // A rule on a later page could require a pull request or a check: never report a part as all.
  if (res.next) return t.unknown('rules', 'truncated');
  if (!Array.isArray(res.body) || !res.body.every((r) => isObject(r) && typeof r.type === 'string')) return t.unknown('rules', 'bad-response');
  const rules = res.body;
  const of = (type) => rules.filter((r) => r.type === type);
  const prs = of('pull_request');
  const counts = prs.map((r) => r.parameters?.required_approving_review_count).filter(Number.isInteger);
  const checks = of('required_status_checks');
  const required = checks.flatMap((r) => (Array.isArray(r.parameters?.required_status_checks) ? r.parameters.required_status_checks : []))
    .filter((c) => isObject(c) && typeof c.context === 'string');
  const known = ['pull_request', 'required_status_checks', 'non_fast_forward', 'deletion', 'merge_queue'];
  return {
    count: rules.length,
    pull_request: { required: prs.length > 0, required_approving_review_count: prs.length > 0 ? (counts.length > 0 ? Math.max(...counts) : null) : null },
    required_status_checks: { contexts: contextsOf(required.map((c) => c.context)), checks: checksOf(required, 'integration_id'), strict: checks.some((r) => r.parameters?.strict_required_status_checks_policy === true) },
    force_push_blocked: of('non_fast_forward').length > 0,
    deletion_blocked: of('deletion').length > 0,
    merge_queue: of('merge_queue').length > 0,
    other_types: [...new Set(rules.map((r) => name(r.type, TYPE_CAP)).filter((x) => !known.includes(x)))].sort(byCode),
  };
}

// Classic branch protection. The branch endpoint tells anyone with read access whether classic
// protection is on (protection.enabled; "protected" is also true for a branch that only a ruleset
// covers) and which checks it requires; the protection endpoint adds the rest, for a login with
// admin access only.
function classicFacts(branchRes, protRes, t) {
  if (!branchRes.ok) return t.unknown('classic_protection', branchRes.reason);
  const b = branchRes.body;
  if (!isObject(b) || typeof b.protection?.enabled !== 'boolean') return t.unknown('classic_protection', 'bad-response');
  const enabled = b.protection.enabled;
  const rsc = b.protection.required_status_checks;
  const contexts = contextsOf(Array.isArray(rsc?.contexts) ? rsc.contexts.filter((c) => typeof c === 'string') : []);
  const checks = Array.isArray(rsc?.checks)
    ? checksOf(rsc.checks.filter((c) => isObject(c) && typeof c.context === 'string'), 'app_id')
    : contexts.length === 0 ? [] : t.unknown('classic_protection.required_status_checks.checks', 'not-returned');
  const summary = {
    protected: enabled,
    required_status_checks: {
      contexts,
      checks,
      enforcement_level: typeof rsc?.enforcement_level === 'string' ? name(rsc.enforcement_level, TYPE_CAP) : null,
    },
  };
  if (!enabled) return { ...summary, details: null };
  if (protRes === null) return { ...summary, details: t.unknown('classic_protection.details', 'no-branch') };
  if (!protRes.ok) return { ...summary, details: t.unknown('classic_protection.details', protRes.reason) };
  const p = protRes.body;
  if (!isObject(p)) return { ...summary, details: t.unknown('classic_protection.details', 'bad-response') };
  const reviews = p.required_pull_request_reviews;
  // A setting object without a boolean "enabled" is unknown, never "blocked".
  const blocked = (key, fact) => (typeof p[key]?.enabled === 'boolean' ? !p[key].enabled : t.unknown('classic_protection.details.' + fact, 'bad-response'));
  return {
    ...summary,
    details: {
      pull_request_required: isObject(reviews),
      required_approving_review_count: Number.isInteger(reviews?.required_approving_review_count) ? reviews.required_approving_review_count : null,
      pull_request_bypass: isObject(reviews) ? bypassFact(reviews.bypass_pull_request_allowances, t) : null,
      strict: p.required_status_checks?.strict === true,
      force_push_blocked: blocked('allow_force_pushes', 'force_push_blocked'),
      deletion_blocked: blocked('allow_deletions', 'deletion_blocked'),
      enforce_admins: p.enforce_admins?.enabled === true,
    },
  };
}

// Whether classic protection names users, teams or apps that may skip the pull request rule
// (bypass_pull_request_allowances). This holds also when enforce_admins is true.
function bypassFact(a, t) {
  const fact = 'classic_protection.details.pull_request_bypass';
  if (a === undefined || a === null) return t.unknown(fact, 'not-returned');
  const keys = ['users', 'teams', 'apps'];
  if (!isObject(a) || keys.some((k) => a[k] !== undefined && !Array.isArray(a[k]))) return t.unknown(fact, 'bad-response');
  return keys.some((k) => Array.isArray(a[k]) && a[k].length > 0);
}

// Nearest-rank percentile of sorted numbers.
export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

function runFacts(res, requested, t) {
  const sample = { event: 'pull_request', status: 'completed', requested };
  if (!res.ok) return { sample, workflows: t.unknown('ci_runs', res.reason) };
  const b = res.body;
  if (!isObject(b) || !Array.isArray(b.workflow_runs)) return { sample, workflows: t.unknown('ci_runs', 'bad-response') };
  const groups = new Map();
  for (const run of b.workflow_runs.filter(isObject)) {
    const key = typeof run.path === 'string' ? run.path : typeof run.workflow_id === 'number' ? 'workflow ' + run.workflow_id : '';
    if (!groups.has(key)) groups.set(key, { name: typeof run.name === 'string' ? name(run.name) : null, path: name(key), runs: [] });
    groups.get(key).runs.push(run);
  }
  const workflows = [...groups.values()].map((g) => {
    const conclusions = {};
    for (const r of g.runs) {
      const c = typeof r.conclusion === 'string' ? name(r.conclusion, TYPE_CAP) : 'none';
      conclusions[c] = (conclusions[c] ?? 0) + 1;
    }
    const durations = g.runs.map((r) => (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000)
      .filter((d) => Number.isFinite(d) && d >= 0).sort((x, y) => x - y);
    return {
      name: g.name,
      path: g.path,
      runs: g.runs.length,
      conclusions: Object.fromEntries(Object.entries(conclusions).sort((x, y) => byCode(x[0], y[0]))),
      duration_seconds: { measured: durations.length, median: percentile(durations, 50), p90: percentile(durations, 90) },
      reruns: g.runs.filter((r) => Number.isInteger(r.run_attempt) && r.run_attempt > 1).length,
    };
  }).sort((x, y) => y.runs - x.runs || byCode(x.path, y.path));
  return {
    sample: { ...sample, returned: b.workflow_runs.length, total_count: Number.isInteger(b.total_count) ? b.total_count : null },
    workflows,
  };
}

export const NOT_READ = [
  'workflow runs other than the newest completed pull_request runs of the sample',
  'flake rates: a failure rate is not a flake rate',
  'rulesets and protection of branches other than the one named',
  'the bypass lists of rulesets and protection',
  'deployment strategy (canary releases)',
];

// responses: { repository, branch, rules, protection, runs }, each a parseResponse result, or null
// for a call that was not made.
export function buildFacts(responses, { repo, branch, runs }) {
  const t = tracker();
  const r = (key, fallback) => responses[key] ?? { ok: false, reason: fallback };
  const repository = repositoryFacts(r('repository', 'gh-failed'), t);
  const branchFact = branch.name === null ? t.unknown('branch', branch.reason) : { name: name(branch.name, BRANCH_CAP), source: branch.source };
  const noBranch = branch.name === null ? branch.reason : null;
  const rules = noBranch ? t.unknown('rules', noBranch) : rulesFacts(r('rules', 'gh-failed'), t);
  const classic = noBranch ? t.unknown('classic_protection', noBranch) : classicFacts(r('branch', 'gh-failed'), responses.protection ?? null, t);
  const ci = runFacts(r('runs', 'gh-failed'), runs, t);
  return {
    schema: 1,
    tool: 'factory-audit-remote',
    repo: name(repo),
    branch: branchFact,
    repository,
    rules,
    classic_protection: classic,
    ci_runs: ci,
    not_read: NOT_READ,
    unknown: t.list,
  };
}

// ---------------------------------------------------------------------------------------------
// Markdown

const isUnknown = (v) => isObject(v) && typeof v.unknown === 'string' && Object.keys(v).length === 1;
const show = (v, fmt = (x) => plain(String(x))) => (isUnknown(v) ? 'unknown (' + v.unknown + ')' : fmt(v));
const yesNo = (v) => show(v, (x) => (x ? 'yes' : 'no'));
const list = (items) => (items.length === 0 ? 'none' : items.map((x) => code(x)).join(', '));
const checkList = (checks) => show(checks, (items) => (items.length === 0 ? 'none'
  : items.map((c) => code(c.context) + (c.app_id === null ? '' : ' (app ' + c.app_id + ')') + (c.inexact ? ' (name not exact)' : '')).join(', ')));

function ruleLines(rules) {
  if (isUnknown(rules)) return ['- Rulesets on the branch: ' + show(rules) + '.'];
  return [
    '- Active ruleset rules on the branch: ' + rules.count + '.',
    '- Pull request required: ' + yesNo(rules.pull_request.required)
      + (rules.pull_request.required ? ', approvals: ' + (rules.pull_request.required_approving_review_count ?? 'not given') : '') + '.',
    '- Required status checks: ' + checkList(rules.required_status_checks.checks) + '; strict: ' + yesNo(rules.required_status_checks.strict) + '.',
    '- Force push blocked: ' + yesNo(rules.force_push_blocked) + '. Deletion blocked: ' + yesNo(rules.deletion_blocked)
      + '. Merge queue: ' + yesNo(rules.merge_queue) + '.',
    ...(rules.other_types.length > 0 ? ['- Other rule types: ' + list(rules.other_types) + '.'] : []),
  ];
}

function classicLines(c) {
  if (isUnknown(c)) return ['- Classic protection: ' + show(c) + '.'];
  const out = ['- Classic protection: ' + (c.protected ? 'on' : 'off') + '; required checks: ' + checkList(c.required_status_checks.checks)
    + (c.required_status_checks.enforcement_level ? ' (enforcement ' + plain(c.required_status_checks.enforcement_level) + ')' : '') + '.'];
  if (c.details === null) return out;
  if (isUnknown(c.details)) return [...out, '- Classic protection details: ' + show(c.details) + '.'];
  const d = c.details;
  return [...out, '- Classic protection details: pull request required: ' + yesNo(d.pull_request_required)
    + (d.pull_request_required ? ', approvals: ' + (d.required_approving_review_count ?? 'not given') + ', pull request bypass list: ' + yesNo(d.pull_request_bypass) : '')
    + '; strict: ' + yesNo(d.strict) + '; force push blocked: ' + yesNo(d.force_push_blocked)
    + '; deletion blocked: ' + yesNo(d.deletion_blocked) + '; applies to admins: ' + yesNo(d.enforce_admins) + '.'];
}

function runLines(ci) {
  const s = ci.sample;
  if (isUnknown(ci.workflows)) return ['CI runs: ' + show(ci.workflows) + '.'];
  const head = 'CI runs: the newest ' + s.returned + ' completed runs with event pull_request (asked for ' + s.requested
    + (s.total_count === null ? '' : '; ' + s.total_count + ' match in total') + '). Durations run from the start of the last attempt to the last update.';
  if (ci.workflows.length === 0) return [head, '', 'No runs.'];
  const rows = ci.workflows.map((w) => '| ' + [
    w.name === null ? '-' : plain(w.name),
    code(w.path),
    w.runs,
    Object.entries(w.conclusions).map(([k, n]) => plain(k) + ' ' + n).join(', '),
    w.duration_seconds.median ?? '-',
    w.duration_seconds.p90 ?? '-',
    w.reruns,
  ].join(' | ') + ' |');
  return [head, '', '| Workflow | Path | Runs | Conclusions | Median s | p90 s | Re-run |', '| --- | --- | --- | --- | --- | --- | --- |', ...rows];
}

export function renderFacts(report) {
  const r = report.repository;
  const out = ['## GitHub settings and CI runs', ''];
  out.push('Repository ' + code(report.repo) + ', branch ' + show(report.branch, (b) => code(b.name) + (b.source === 'default' ? ' (default branch)' : '')) + '.', '');
  if (isUnknown(r)) out.push('- Repository settings: ' + show(r) + '.');
  else {
    out.push('- Visibility: ' + show(r.visibility) + '. Archived: ' + yesNo(r.archived) + '. Fork: ' + yesNo(r.fork)
      + (r.parent === null ? '' : ', parent ' + show(r.parent, (p) => code(p))) + '.');
    out.push('- Merge methods: ' + show(r.merge.allowed_methods, (m) => (m.length === 0 ? 'none' : m.join(', '))) + '. Auto-merge: '
      + yesNo(r.merge.auto_merge) + '. Delete branch on merge: ' + yesNo(r.merge.delete_branch_on_merge) + '.');
  }
  out.push(...ruleLines(report.rules), ...classicLines(report.classic_protection), '', ...runLines(report.ci_runs), '');
  out.push('Unknown:', '');
  if (report.unknown.length === 0) out.push('- None.');
  for (const u of report.unknown) out.push('- ' + plain(u.fact) + ': ' + u.reason + ', ' + plain(REASONS[u.reason] ?? '') + '.');
  out.push('', 'Not read:', '', ...report.not_read.map((x) => '- ' + plain(x) + '.'));
  return out.join('\n') + '\n';
}
