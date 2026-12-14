#!/usr/bin/env node
// Repository settings for ci-setup: plan, snapshot, apply, rollback, readback, activate.
// Spec: the ci-setup research report (not published here), section "6.5 Settings by API, in order", section
// "9. Validation protocol" stages 6, 11 and 15, and section "10.2 Phases" phases 7 and 11.
//
//   settings.mjs plan     --facts FILE --discovery FILE [--render-report FILE] [--agent LOGIN]
//                         [--plan-name free|pro|team|enterprise] [--out FILE]
//   settings.mjs snapshot --plan FILE --dir DIR
//   settings.mjs apply    --plan FILE --snapshot-dir DIR --approved
//   settings.mjs rollback --plan FILE --snapshot-dir DIR
//   settings.mjs readback --plan FILE
//   settings.mjs activate --repo o/r --sha SHA [--ruleset-name NAME]
//
// Every subcommand takes --json (machine output on stdout) and --help.
// plan --plan-name replaces facts.plan. Use it when the facts say "unknown" (the token cannot
// read the owner's plan, for example an organization plan read by a non-owner) and the owner
// knows the plan. Any other value is a usage error (exit 2). For a non-public repo with an
// unknown plan, the plan-gated steps are skipped with the reason "plan unknown: ..." and
// plan.manual holds the command to build the plan again with --plan-name.
// Exit codes: 0 ok, 1 failed, 2 incomplete (bad usage, missing input), 3 precondition not met.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_VERSION, CI_OK_JOB, EXIT, GITHUB_ACTIONS_APP_ID } from './lib/constants.mjs';
import { GhError, makeGh } from './lib/gh.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ASSETS_DIR = path.join(HERE, '..', 'assets', 'api');
export const RULESET_NAME = 'ci-setup default branch';
export const JOURNAL_FILE = 'applied.json';
export const META_FILE = 'meta.json';
export const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
const VERIFIED = '2026-11-25';

export const PLAN_NAMES = ['free', 'pro', 'team', 'enterprise'];

export class UsageError extends Error {
  constructor(message, code = EXIT.INCOMPLETE) { super(message); this.code = code; }
}

// ---------------------------------------------------------------- bodies and placeholders

const TOKEN = /__[A-Z][A-Z0-9_]*__/;

export function substitute(value, vars) {
  if (typeof value === 'string') {
    const whole = /^__([A-Z][A-Z0-9_]*)__$/.exec(value);
    if (whole) {
      if (!(whole[1] in vars)) throw new Error(`unknown placeholder ${value}`);
      return vars[whole[1]];
    }
    const out = value.replace(/__([A-Z][A-Z0-9_]*)__/g, (m, k) => {
      if (!(k in vars)) throw new Error(`unknown placeholder ${m}`);
      return String(vars[k]);
    });
    if (TOKEN.test(out)) throw new Error(`unreplaced placeholder in "${out}"`);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  }
  return value;
}

export function loadBody(name, vars = {}) {
  const raw = JSON.parse(fs.readFileSync(path.join(ASSETS_DIR, name), 'utf8'));
  return substitute(raw, vars);
}

// ---------------------------------------------------------------- comparison helpers

// True when every key and value in `want` appears in `have`. Arrays must have the same
// length, and each wanted element must match a distinct element, in any order.
export function deepSubset(want, have) {
  if (Array.isArray(want)) {
    if (!Array.isArray(have) || have.length !== want.length) return false;
    const used = new Set();
    return want.every((w) => {
      const i = have.findIndex((h, j) => !used.has(j) && deepSubset(w, h));
      if (i === -1) return false;
      used.add(i);
      return true;
    });
  }
  if (want && typeof want === 'object') {
    if (!have || typeof have !== 'object' || Array.isArray(have)) return false;
    return Object.entries(want).every(([k, v]) => deepSubset(v, have[k]));
  }
  return want === have;
}

// The part of `data` that has the shape of `shape` (used for before values and restores).
export function project(shape, data) {
  if (shape && typeof shape === 'object' && !Array.isArray(shape)) {
    if (!data || typeof data !== 'object') return undefined;
    const out = {};
    for (const k of Object.keys(shape)) {
      const v = project(shape[k], data[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return data;
}

// ---------------------------------------------------------------- plan

function makeStep(fields) {
  return {
    id: fields.id, title: fields.title, method: fields.method ?? null, path: fields.path ?? null,
    body: fields.body ?? null, available: true, skip_reason: null, before: null,
    desired: fields.desired ?? fields.body ?? null, risk: fields.risk, benefit: fields.benefit,
    kind: fields.kind ?? 'object', read: fields.read ?? null, restore: fields.restore ?? null,
    reversible: fields.reversible ?? true, async: fields.async ?? false,
    not_applicable_statuses: fields.not_applicable_statuses ?? [],
    retry_command: fields.retry_command ?? null, pending_when: fields.pending_when ?? null,
  };
}

function unavailable(step, reason) {
  return { ...step, available: false, skip_reason: reason };
}

// Turns the render report's actions_used into selected-actions patterns. GitHub-owned
// actions (actions/*, github/*) are covered by github_owned_allowed. A pattern is a
// wildcard or a full SHA, never a tag: locked dependencies are matched by SHA.
export function actionPatterns(actionsUsed) {
  const out = new Set();
  for (const entry of actionsUsed) {
    const uses = typeof entry === 'string' ? entry : (entry?.uses ?? entry?.action ?? entry?.name);
    if (typeof uses !== 'string' || uses.startsWith('./') || uses.startsWith('docker://')) continue;
    const [name, ref = ''] = uses.split('@');
    const owner = name.split('/')[0];
    if (owner === 'actions' || owner === 'github') continue;
    out.add(/^[0-9a-f]{40}$/.test(ref) ? `${name}@${ref}` : `${name}@*`);
  }
  return [...out].sort();
}

function shellQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

export function ghCommand(step) {
  const base = `gh api -X ${step.method} ${step.path} -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: ${API_VERSION}'`;
  if (step.body === null || step.body === undefined) return base;
  return `printf '%s' ${shellQuote(JSON.stringify(step.body))} | ${base} --input -`;
}

// The plan command again with --plan-name. rerun is the plan argument list (without the
// subcommand); --json and an earlier --plan-name are dropped. Without rerun the input files
// are placeholders.
export function planOverrideCommand(rerun) {
  const quote = (s) => (/^[A-Za-z0-9_/.,:=@%+-]+$/.test(s) ? s : shellQuote(s));
  const args = [];
  if (!rerun) args.push('--facts', '<facts.json>', '--discovery', '<discovery.json>');
  for (let i = 0; rerun && i < rerun.length; i += 1) {
    if (rerun[i] === '--json') continue;
    if (rerun[i] === '--plan-name') { i += 1; continue; }
    args.push(quote(rerun[i]));
  }
  return `node ${quote(fileURLToPath(import.meta.url))} plan ${args.join(' ')} --plan-name <free|pro|team|enterprise>`;
}

function agentManualSteps(agent, full) {
  return [
    { title: `Create the Agent account ${agent} with its own email address and enroll 2FA`, commands: [] },
    { title: `Accept the collaborator invitation to ${full} while signed in as ${agent}`,
      commands: ['gh api /user/repository_invitations --jq \'.[] | {id, repository: .repository.full_name}\'',
        'gh api -X PATCH /user/repository_invitations/<id>'] },
    { title: 'Create a classic PAT for the Agent account with the scopes repo and read:org, no workflow scope, and an expiry date', commands: [] },
    { title: 'Sign in the agent environment with the PAT and use HTTPS git remotes',
      commands: ['gh auth login --with-token < <file that holds the PAT>', `gh api -i user | grep -i '^x-oauth-scopes'`] },
  ];
}

// Builds the settings plan (contract section 4.5). Pure: no gh calls.
// The Agent account defaults to discovery.agent_account.login, the account render names too.
// planOverride (--plan-name) replaces facts.plan; rerun is the argument list of this plan
// command, used to print the exact override command when the plan is unknown.
export function buildPlan({ facts, discovery, renderReport = null, agent: agentArg = null, planOverride = null, rerun = null }) {
  const agent = agentArg || discovery?.agent_account?.login || null;
  const repo = facts?.repo;
  if (!repo?.owner || !repo?.name) throw new UsageError('facts.repo.owner and facts.repo.name are required');
  if (discovery?.stop) {
    throw new UsageError(`discovery stopped the run (${discovery.stop.code}): ${discovery.stop.message}`, EXIT.PRECONDITION);
  }
  const full = repo.full_name || `${repo.owner}/${repo.name}`;
  const R = `/repos/${full}`;
  const visibility = repo.visibility || 'private';
  const isPublic = visibility === 'public';
  if (planOverride !== null && !PLAN_NAMES.includes(planOverride)) {
    throw new UsageError(`--plan-name must be one of ${PLAN_NAMES.join(', ')}, got "${planOverride}"`);
  }
  const planName = planOverride || facts.plan || 'unknown';
  const paid = ['pro', 'team', 'enterprise'].includes(planName);
  const onFree = !isPublic && !paid;
  // An unknown plan is gated like Free, but the reason says that the plan could not be read
  // (for example an organization plan that only an organization owner can read).
  const planUnknown = onFree && planName !== 'free';
  const admin = repo.admin === true;
  const empty = facts.empty === true || discovery?.repo?.empty === true;
  const FREE = planUnknown
    ? `plan unknown: the token cannot read the plan of ${repo.owner}`
    : `unavailable on this plan: ${visibility} repo on Free`;
  const PUBLIC_ONLY = `unavailable on this visibility: applies to public repos only (${visibility} repo)`;
  const GHAS = `unavailable on this plan: a ${visibility} repo needs a paid GitHub security product`;
  const notes = [
    'Slice 1 omits the environment steps (live-llm, llm-scheduled). A repo that calls paid model APIs needs them before it adds a model key.',
    `Plan gates verified on ${VERIFIED}.`,
  ];
  const manual = [];
  const steps = [];

  const merge = loadBody('repo-merge-settings.json');
  steps.push(makeStep({
    id: 'repo-merge-settings', title: 'Allow squash merges only, delete merged branches, offer branch updates',
    method: 'PATCH', path: R, body: merge, read: { path: R }, restore: { method: 'PATCH', path: R },
    risk: 'Merge commits and rebase merges stop working for every PR.',
    benefit: 'Linear history with one commit per PR; merged branches do not pile up.',
  }));

  if (agent) {
    steps.push(makeStep({
      id: 'collaborator-invitation', title: `Invite the Agent account ${agent} as a collaborator`,
      method: 'PUT', path: `${R}/collaborators/${agent}`, body: null, kind: 'collaborator',
      desired: { collaborator_or_invited: true }, reversible: false,
      read: { path: `${R}/collaborators/${agent}`, invitations: `${R}/invitations`, login: agent },
      risk: 'The Agent account gets write access once it accepts. A rollback does not withdraw the invitation.',
      benefit: 'Agent PRs come from a separate account that the code-owner rule can hold for review.',
    }));
    manual.push(...agentManualSteps(agent, full));
  }

  // GitHub applies patterns_allowed to a private repo only inside an enterprise. "selected"
  // there would allow GitHub-owned actions only and block jdx/mise-action in every job, so a
  // non-public repo allows all actions and keeps the full-SHA or locked pin rule.
  const actionsBody = loadBody('actions-permissions.json');
  if (!isPublic) actionsBody.allowed_actions = 'all';
  steps.push(makeStep({
    id: 'actions-permissions',
    title: isPublic ? 'Allow selected actions only and require full-SHA or locked pins'
      : 'Require full-SHA or locked pins for every action (an allowlist does not apply to this repo)',
    method: 'PUT', path: `${R}/actions/permissions`, body: actionsBody,
    read: { path: `${R}/actions/permissions` }, restore: { method: 'PUT', path: `${R}/actions/permissions` },
    risk: isPublic ? 'A workflow that uses an action outside the allowlist or an unpinned action fails to start.'
      : 'A workflow that uses an unpinned action fails to start. Any pinned action can run.',
    benefit: 'A repointed tag cannot run new code in CI.',
  }));

  let selected;
  if (isPublic) {
    if (!renderReport || !Array.isArray(renderReport.actions_used)) {
      throw new UsageError('a public repo plan needs --render-report with an actions_used list');
    }
    selected = makeStep({
      id: 'selected-actions', title: 'Allow GitHub-owned actions and the third-party actions the workflows use',
      method: 'PUT', path: `${R}/actions/permissions/selected-actions`,
      body: loadBody('selected-actions.json', { PATTERNS_ALLOWED: actionPatterns(renderReport.actions_used) }),
      read: { path: `${R}/actions/permissions/selected-actions` },
      restore: { method: 'PUT', path: `${R}/actions/permissions/selected-actions` },
      risk: 'A new third-party action needs an allowlist update before it runs.',
      benefit: 'Only reviewed actions run in CI.',
    });
  } else {
    selected = unavailable(makeStep({
      id: 'selected-actions', title: 'Allow GitHub-owned actions and the third-party actions the workflows use',
      method: 'PUT', path: `${R}/actions/permissions/selected-actions`, risk: '', benefit: '',
    }), `${PUBLIC_ONLY}: patterns_allowed applies only to public repos; the Canary PR records whether third-party actions run`);
  }
  steps.push(selected);

  steps.push(makeStep({
    id: 'workflow-permissions', title: 'Give GITHUB_TOKEN read access by default; workflows cannot approve PRs',
    method: 'PUT', path: `${R}/actions/permissions/workflow`, body: loadBody('workflow-permissions.json'),
    read: { path: `${R}/actions/permissions/workflow` }, restore: { method: 'PUT', path: `${R}/actions/permissions/workflow` },
    risk: 'A job that writes must request the permission in its own permissions block.',
    benefit: 'A compromised step gets a read-only token.',
  }));

  const forkApproval = makeStep({
    id: 'fork-pr-contributor-approval', title: 'Hold workflow runs of first-time contributors for approval',
    method: 'PUT', path: `${R}/actions/permissions/fork-pr-contributor-approval`,
    body: loadBody('fork-pr-contributor-approval.json'),
    read: { path: `${R}/actions/permissions/fork-pr-contributor-approval` },
    restore: { method: 'PUT', path: `${R}/actions/permissions/fork-pr-contributor-approval` },
    risk: 'A first-time contributor waits for one approval click.',
    benefit: 'A stranger cannot use the repo to run arbitrary workflows before a merged PR.',
  });
  steps.push(isPublic ? forkApproval : unavailable(forkApproval, PUBLIC_ONLY));

  const forkPrivate = makeStep({
    id: 'fork-pr-workflows-private-repos', title: 'Do not run fork PR workflows, send no write token and no secrets to them',
    method: 'PUT', path: `${R}/actions/permissions/fork-pr-workflows-private-repos`,
    body: loadBody('fork-pr-workflows-private-repos.json'),
    read: { path: `${R}/actions/permissions/fork-pr-workflows-private-repos` },
    restore: { method: 'PUT', path: `${R}/actions/permissions/fork-pr-workflows-private-repos` },
    not_applicable_statuses: [404, 422],
    risk: 'PRs from forks get no CI run.', benefit: 'Fork code never runs with repo access.',
  });
  const access = makeStep({
    id: 'actions-access', title: 'Do not share this repo\'s actions and workflows with other repos',
    method: 'PUT', path: `${R}/actions/permissions/access`, body: loadBody('actions-access.json'),
    read: { path: `${R}/actions/permissions/access` }, restore: { method: 'PUT', path: `${R}/actions/permissions/access` },
    risk: 'Other private repos cannot call this repo\'s workflows.', benefit: 'No other repo runs this repo\'s workflow code.',
  });
  const privateOnly = `unavailable on this visibility: applies to private repos only (${visibility} repo)`;
  steps.push(isPublic ? unavailable(forkPrivate, privateOnly) : forkPrivate);
  steps.push(isPublic ? unavailable(access, privateOnly) : access);

  steps.push(makeStep({
    id: 'vulnerability-alerts', title: 'Turn on the dependency graph and Dependabot alerts',
    method: 'PUT', path: `${R}/vulnerability-alerts`, kind: 'toggle', desired: { enabled: true },
    read: { path: `${R}/vulnerability-alerts`, by: 'status' }, restore: { method: 'DELETE', path: `${R}/vulnerability-alerts` },
    risk: 'Alert e-mails for vulnerable dependencies.', benefit: 'Known-vulnerable dependencies show up as alerts.',
  }));
  steps.push(makeStep({
    id: 'automated-security-fixes', title: 'Turn on Dependabot security updates',
    method: 'PUT', path: `${R}/automated-security-fixes`, kind: 'toggle', desired: { enabled: true },
    read: { path: `${R}/automated-security-fixes`, by: 'enabled' }, restore: { method: 'DELETE', path: `${R}/automated-security-fixes` },
    risk: 'Dependabot opens PRs for vulnerable dependencies.', benefit: 'Security fixes arrive as ready PRs.',
  }));

  const scanning = makeStep({
    id: 'secret-scanning', title: 'Turn on secret scanning and push protection',
    method: 'PATCH', path: R, body: loadBody('security-and-analysis.json'),
    read: { path: R }, restore: { method: 'PATCH', path: R },
    risk: 'A push that contains a detected secret is refused until the pusher bypasses it.',
    benefit: 'Leaked keys are caught before they reach public history.',
  });
  steps.push(isPublic ? scanning : unavailable(scanning, onFree ? FREE : GHAS));

  const pvr = makeStep({
    id: 'private-vulnerability-reporting', title: 'Turn on private vulnerability reporting',
    method: 'PUT', path: `${R}/private-vulnerability-reporting`, kind: 'toggle', desired: { enabled: true },
    read: { path: `${R}/private-vulnerability-reporting`, by: 'enabled' },
    restore: { method: 'DELETE', path: `${R}/private-vulnerability-reporting` },
    risk: 'Reports arrive as draft security advisories that the owner must answer.',
    benefit: 'Researchers report vulnerabilities without a public issue.',
  });
  steps.push(isPublic ? pvr : unavailable(pvr, onFree ? FREE : PUBLIC_ONLY));

  const codeScanningBase = {
    id: 'code-scanning-default-setup', title: 'Turn on CodeQL default setup',
    method: 'PATCH', path: `${R}/code-scanning/default-setup`, body: loadBody('code-scanning-default-setup.json'),
    desired: { state: 'configured' }, async: true,
    read: { path: `${R}/code-scanning/default-setup` }, restore: { method: 'PATCH', path: `${R}/code-scanning/default-setup` },
    risk: 'CodeQL runs on every PR and push and uses hosted minutes (free on public repos).',
    benefit: 'Code and workflow vulnerabilities show up as alerts.',
  };
  const codeScanningCommand = ghCommand(codeScanningBase);
  // GitHub can refuse the step with 422. apply then reports the step as not-applicable with
  // this retry command instead of rolling back. A repo without code is no such case: on
  // 2026-11-26 GitHub answered 202 for a public repo that held only a README, and the state
  // read "configured" with no languages.
  // After such a 422, GET still answers 200 with state "not-configured": readback reports
  // the row as pending with the retry command, the same as the other post-merge rows.
  const codeScanning = makeStep({ ...codeScanningBase, not_applicable_statuses: [422], retry_command: codeScanningCommand,
    pending_when: { data: { state: 'not-configured' },
      reason: 'CodeQL default setup is not configured: GitHub reports the state "not-configured"; run the retry command (references/activate.md, step 5)' } });
  if (!isPublic) {
    steps.push(unavailable(codeScanning, onFree ? FREE : GHAS));
  } else if (empty) {
    // No commits: the default branch does not exist until the bootstrap commit. Not tested live.
    const deferred = unavailable(codeScanning, 'deferred: the repo has no commits yet; run it after the Setup PR merges');
    steps.push(deferred);
    manual.push({ title: 'After the Setup PR merges, turn on CodeQL default setup', commands: [codeScanningCommand] });
  } else {
    steps.push(codeScanning);
    manual.push({ title: 'If apply reports code-scanning-default-setup as not-applicable (HTTP 422), turn on CodeQL default setup after the Setup PR merges',
      commands: [codeScanningCommand] });
  }

  if (onFree) {
    steps.push(unavailable(makeStep({
      id: 'environments', title: 'Create the environments live-llm and llm-scheduled', risk: '', benefit: '',
    }), FREE));
  }

  if (empty) {
    const files = loadBody('bootstrap.json', { REPO_NAME: repo.name });
    for (const [file, text] of Object.entries(files.files)) {
      const id = `bootstrap-${file.replace(/^\./, '').replace(/\W+/g, '-').toLowerCase()}`;
      const p = `${R}/contents/${file}`;
      steps.push(makeStep({
        id, title: `Bootstrap commit: add ${file} to the default branch`,
        method: 'PUT', path: p, kind: 'file', reversible: false,
        // One commit per file, so each commit message names only its own file.
        body: { message: `Add ${file} (ci-setup bootstrap commit)`, content: Buffer.from(text, 'utf8').toString('base64') },
        desired: { exists: true }, read: { path: p },
        risk: 'The only direct push to the default branch that the skill makes. A rollback does not remove it.',
        benefit: 'The repo gets a default branch, so the Setup PR has a base.',
      }));
    }
    notes.push('The repo has no commits. The Contents API makes one commit per file, so the bootstrap is two commits.');
  }

  const rulesetStep = (() => {
    const existing = (facts.rulesets || []).find((r) => r.name === RULESET_NAME);
    const body = loadBody('ruleset.json');
    if (existing?.enforcement === 'active') body.enforcement = 'active';
    return makeStep({
      id: 'ruleset', title: 'Protect the default branch: require ci-ok and code-owner review (created disabled)',
      method: existing ? 'PUT' : 'POST', path: existing ? `${R}/rulesets/${existing.id}` : `${R}/rulesets`,
      body, kind: 'ruleset', read: { path: `${R}/rulesets`, name: RULESET_NAME },
      restore: { path: `${R}/rulesets` },
      risk: 'After activation, no PR merges without a green ci-ok; PRs that touch protected paths need the owner\'s review.',
      benefit: 'Broken or unreviewed protected-path changes cannot reach the default branch.',
    });
  })();
  if (isPublic || paid) {
    steps.push(rulesetStep);
  } else {
    steps.push(unavailable(rulesetStep, planUnknown ? `${FREE}; rulesets were skipped` : `${FREE}: nothing can be required`));
    steps.push(unavailable(makeStep({
      id: 'code-owner-enforcement', title: 'Enforce CODEOWNERS review on protected paths', risk: '', benefit: '',
    }), planUnknown ? `${FREE}; code owners are not enforced` : `${FREE}: code owners are not enforced`));
    if (planUnknown) {
      manual.push({
        title: `The plan of ${repo.owner} could not be read, so the plan-gated steps were skipped. If ${repo.owner} is on Pro, Team or Enterprise, build the plan again with its plan name`,
        commands: [planOverrideCommand(rerun)],
      });
      notes.push(`The plan of ${repo.owner} is unknown: the plan-gated steps (ruleset, code-owner enforcement, environments, security products) are skipped as on Free. settings.mjs plan --plan-name free|pro|team|enterprise sets the plan.`);
    } else {
      notes.push('Private repo on Free: nothing can be required. Protection is the Agent account token scope and the run-summary notice for protected paths. Make the repo public or upgrade to Pro to enforce rules.');
    }
  }
  if (planOverride) notes.push(`The plan name "${planOverride}" comes from --plan-name, not from the facts (facts plan: ${facts.plan || 'unknown'}).`);
  if (!isPublic) {
    notes.push('actions-permissions sets allowed_actions "all" with sha_pinning_required on a non-public repo: patterns_allowed applies there only inside an enterprise, so "selected" would block jdx/mise-action.');
  }

  const checks = [];
  if (isPublic || paid) {
    // 404 until the Setup PR merges the CODEOWNERS file: pending, not a difference.
    checks.push(makeStep({ id: 'check-codeowners-errors', title: 'CODEOWNERS has no errors', method: 'GET',
      path: `${R}/codeowners/errors`, kind: 'check', desired: { errors: [] }, read: { path: `${R}/codeowners/errors` },
      pending_when: { status: [404], reason: 'no CODEOWNERS file on the default branch yet: the Setup PR adds it' },
      risk: '', benefit: '' }));
  }
  if (agent) {
    // Both rows hold only after the Agent account accepts its invitation: pending while it is open.
    const invitationOpen = { invitation_open: { path: `${R}/invitations`, login: agent },
      reason: `the invitation to ${agent} is still open: it holds after ${agent} accepts` };
    checks.push(makeStep({ id: 'check-agent-permission', title: `${agent} has write permission (after it accepts)`,
      method: 'GET', path: `${R}/collaborators/${agent}/permission`, kind: 'check', desired: { permission: 'write' },
      read: { path: `${R}/collaborators/${agent}/permission` }, pending_when: invitationOpen, risk: '', benefit: '' }));
    checks.push(makeStep({ id: 'check-invitations', title: 'No open invitations remain', method: 'GET',
      path: `${R}/invitations`, kind: 'check', desired: [], read: { path: `${R}/invitations` },
      pending_when: invitationOpen, risk: '', benefit: '' }));
    checks.push(makeStep({ id: 'check-agent-keys', title: `${agent} has no SSH keys`, method: 'GET',
      path: `/users/${agent}/keys`, kind: 'check', desired: [], read: { path: `/users/${agent}/keys` }, risk: '', benefit: '' }));
  }

  if (!admin) {
    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (!s.available) continue;
      steps[i] = unavailable(s, `the token has no admin permission on ${full}: the owner runs the manual command`);
      manual.push({ title: s.title, commands: [ghCommand(s)] });
    }
    notes.push('The token is not a repo admin. The plan makes no writes; every setting is a manual step.');
  }

  return { schema: 1, repo: full, visibility, plan: planName, admin, empty, steps, checks, manual, notes };
}

// ---------------------------------------------------------------- live state

const READ_ALLOW = [403, 404, 409, 422];

// A read (GET) that fails with a 5xx answer or with no HTTP answer (a timeout, a transport
// error) is tried again: at most READ_ATTEMPTS attempts, with a growing wait between them.
// A write is never retried here: apply's journal decides what a write with an unknown outcome
// means. A 4xx answer is final.
export const READ_ATTEMPTS = 3;
export const READ_RETRY_WAITS_MS = [2000, 5000];

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

export function isTransientReadError(e) {
  if (!(e instanceof GhError)) return false;
  // A paginated read reports no status; gh prints "HTTP 404" and the like in stderr for a 4xx.
  if (e.status === null) return !/\bHTTP 4\d\d\b/.test(e.stderr || '');
  return e.status >= 500;
}

export function withReadRetry(gh, { sleep = sleepSync, attempts = READ_ATTEMPTS, waits = READ_RETRY_WAITS_MS } = {}) {
  const api = (method, p, opts = {}) => {
    if (method !== 'GET') return gh.api(method, p, opts);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return gh.api(method, p, opts);
      } catch (e) {
        if (!isTransientReadError(e)) throw e;
        if (attempt >= attempts) {
          throw new GhError(`${e.message} (${attempts} attempts)`, { status: e.status, stderr: e.stderr, args: e.args, timedOut: e.timedOut });
        }
        sleep(waits[Math.min(attempt - 1, waits.length - 1)]);
      }
    }
  };
  return { ...gh, api };
}

export function readState(gh, step) {
  const r = step.read;
  switch (step.kind) {
    case 'toggle': {
      const { status, data } = gh.api('GET', r.path, { allow: READ_ALLOW });
      const enabled = r.by === 'status' ? status === 204 : status < 300 && data?.enabled === true;
      return { status, data, enabled };
    }
    case 'collaborator': {
      const { status } = gh.api('GET', r.path, { allow: [404] });
      if (status === 204) return { status, data: { collaborator: true, invited: false } };
      const { data } = gh.api('GET', r.invitations, { paginate: true });
      const invited = (data || []).some((i) => i?.invitee?.login?.toLowerCase() === r.login.toLowerCase());
      return { status, data: { collaborator: false, invited } };
    }
    case 'file': {
      const { status, data } = gh.api('GET', r.path, { allow: READ_ALLOW });
      return { status, data: status === 200 ? { sha: data?.sha ?? null } : null };
    }
    case 'ruleset': {
      const list = gh.api('GET', r.path, { paginate: true }).data || [];
      const hit = list.find((x) => x?.name === r.name);
      if (!hit) return { status: 404, data: null, id: null };
      const { status, data } = gh.api('GET', `${r.path}/${hit.id}`);
      return { status, data, id: hit.id };
    }
    default: {
      const { status, data } = gh.api('GET', r.path, { allow: READ_ALLOW });
      return { status, data };
    }
  }
}

export function matches(step, state) {
  switch (step.kind) {
    case 'toggle': return state.enabled === true;
    case 'collaborator': return Boolean(state.data?.collaborator || state.data?.invited);
    case 'file': return state.status === 200;
    case 'ruleset': {
      // apply creates the ruleset disabled and activate turns it on later, so a readback
      // after activation accepts either value. activate checks enforcement itself.
      if (!(state.status < 300) || !['disabled', 'active'].includes(state.data?.enforcement)) return false;
      const { enforcement: _e, ...rest } = step.desired ?? {};
      return deepSubset(rest, state.data);
    }
    default: return state.status < 300 && deepSubset(step.desired, state.data);
  }
}

function beforeValue(step, state) {
  switch (step.kind) {
    case 'toggle': return { enabled: state.enabled };
    case 'collaborator': return state.data;
    case 'file': return { exists: state.status === 200 };
    case 'ruleset': return state.data ? { id: state.id, enforcement: state.data.enforcement } : { exists: false };
    default: return state.status < 300 ? project(step.desired, state.data) ?? null : { status: state.status };
  }
}

function writeStep(gh, step, current) {
  if (step.kind === 'ruleset') {
    if (current.id) {
      // The plan body takes enforcement from the facts read, which may have missed the live
      // ruleset. An update never turns an active ruleset off.
      const body = current.data?.enforcement === 'active' ? { ...step.body, enforcement: current.data.enforcement } : step.body;
      gh.api('PUT', `${step.restore.path}/${current.id}`, { body });
      return { created_id: null };
    }
    const { data } = gh.api('POST', step.restore.path, { body: step.body });
    return { created_id: data?.id ?? null };
  }
  gh.api(step.method, step.path, step.body === null ? {} : { body: step.body });
  return {};
}

// ---------------------------------------------------------------- snapshot files

function snapPath(dir, id) { return path.join(dir, `${id}.json`); }

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// Fields of a GitHub answer that a snapshot never stores. GET /repos/{o}/{r} of a private repo
// returns temp_clone_token, a short-lived clone token: no restore needs it.
const UNSTORED_FIELDS = ['temp_clone_token'];

function storable(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  return Object.fromEntries(Object.entries(data).filter(([k]) => !UNSTORED_FIELDS.includes(k)));
}

function takeSnapshot(gh, step, dir, now) {
  const state = readState(gh, step);
  const snap = { schema: 1, step: step.id, method: 'GET', path: step.read.path, taken_at: now(), ...state, data: storable(state.data) };
  writeJson(snapPath(dir, step.id), snap);
  return snap;
}

// The sha256 of the plan as JSON: meta.json ties a snapshot directory to one repo and plan.
export function planSha256(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

function planMeta(plan) { return { schema: 1, repo: plan.repo, plan_sha256: planSha256(plan) }; }

// Returns an error message when `dir` belongs to another repo or plan, else null. A directory
// without meta.json is accepted only when it holds no files yet (`create` writes the meta then).
function checkMeta(dir, plan, { create }) {
  const file = path.join(dir, META_FILE);
  const want = planMeta(plan);
  if (!fs.existsSync(file)) {
    const used = fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
    if (used || !create) {
      return `${dir} has no ${META_FILE}, so it cannot be tied to ${plan.repo} and this plan; use the directory that snapshot wrote for this plan, or a new --snapshot-dir`;
    }
    writeJson(file, want);
    return null;
  }
  let have;
  try { have = readJson(file); } catch (e) { return `cannot read ${file}: ${e.message}`; }
  if (have?.repo !== want.repo) return `${dir} belongs to ${have?.repo}, not ${want.repo}; use another --snapshot-dir`;
  if (have?.plan_sha256 !== want.plan_sha256) {
    // A rebuilt plan cannot take over this directory: its journal records belong to the old plan.
    const open = unresolvedWrites(dir);
    const left = open.length ? ` Its journal still holds writes that no rollback restored: ${open.join(', ')}.` : '';
    return `${dir} was made for another plan of ${want.repo} (plan sha256 ${have?.plan_sha256}).${left} ` +
      `Keep the plan file that made this directory and this directory until \`settings.mjs rollback --plan <that plan file> --snapshot-dir ${dir}\` reports success; ` +
      'then start a new --snapshot-dir for the new plan';
  }
  return null;
}

// The ids of journal records that no rollback restored yet.
function unresolvedWrites(dir) {
  try {
    const j = readJson(path.join(dir, JOURNAL_FILE));
    return !j.rolled_back && Array.isArray(j.written) ? j.written.map((w) => w.id) : [];
  } catch { return []; }
}

function journalWritten(dir) {
  const file = path.join(dir, JOURNAL_FILE);
  if (!fs.existsSync(file)) return new Set();
  const j = readJson(file);
  return new Set(!j.rolled_back && Array.isArray(j.written) ? j.written.map((w) => w.id) : []);
}

export function snapshot(gh, plan, dir, { now = () => new Date().toISOString() } = {}) {
  const metaError = checkMeta(dir, plan, { create: true });
  if (metaError) return { code: EXIT.PRECONDITION, error: metaError, results: [] };
  // A step that an earlier apply wrote keeps its snapshot: it holds the state before that write.
  const written = journalWritten(dir);
  const results = [];
  for (const step of plan.steps) {
    if (!step.available) { results.push({ id: step.id, result: 'skipped', reason: step.skip_reason }); continue; }
    if (written.has(step.id) && fs.existsSync(snapPath(dir, step.id))) {
      const snap = readJson(snapPath(dir, step.id));
      results.push({ id: step.id, result: 'kept', reason: 'an earlier apply wrote this step; the snapshot keeps the state before it',
        before: beforeValue(step, snap), desired: step.desired });
      continue;
    }
    const snap = takeSnapshot(gh, step, dir, now);
    results.push({ id: step.id, result: 'saved', before: beforeValue(step, snap), desired: step.desired, matches: matches(step, snap) });
  }
  return { code: EXIT.OK, results };
}

// ---------------------------------------------------------------- restore

const RULESET_RESTORE_KEYS = ['name', 'target', 'enforcement', 'conditions', 'bypass_actors', 'rules'];

function restoreStep(gh, step, snap, entry) {
  if (!step) return { id: entry.id, rolled_back: false, reason: 'the plan has no such step: pass the plan that apply used' };
  if (!step.reversible) return { id: step.id, rolled_back: false, irreversible: true, reason: 'cannot be reversed: undo it by hand' };
  if (!snap) return { id: step.id, rolled_back: false, reason: 'no snapshot' };
  if (snap.step !== step.id || snap.path !== step.read?.path) {
    return { id: step.id, rolled_back: false, reason: `the snapshot was read from ${snap.path}, not ${step.read?.path}: it belongs to another plan` };
  }
  if (step.kind === 'toggle') {
    if (!snap.enabled) gh.api('DELETE', step.restore.path);
    const now = readState(gh, step);
    return { id: step.id, rolled_back: now.enabled === snap.enabled, reason: now.enabled === snap.enabled ? null : 'read-back differs from the snapshot' };
  }
  if (step.kind === 'ruleset') {
    // An in-flight POST (the response never arrived) may have created the ruleset without
    // recording its id. When the snapshot holds no ruleset of the plan's name, any ruleset of
    // that name now is the one apply created: find it by name and delete it.
    const createdUnknown = !entry?.created_id && entry?.in_flight === true && !snap.id;
    let deletedId = null;
    if (createdUnknown) deletedId = readState(gh, step).id;
    const createdId = entry?.created_id ?? deletedId;
    if (createdId) gh.api('DELETE', `${step.restore.path}/${createdId}`);
    const body = snap.data ? Object.fromEntries(RULESET_RESTORE_KEYS.filter((k) => k in snap.data).map((k) => [k, snap.data[k]])) : null;
    const created = Boolean(entry?.created_id) || createdUnknown;
    if (!created && snap.id && body) gh.api('PUT', `${step.restore.path}/${snap.id}`, { body });
    const now = readState(gh, step);
    // A pre-existing ruleset must read back with every restored field, not only its enforcement.
    const ok = created ? now.id === null : (!body || (now.id === snap.id && deepSubset(body, now.data)));
    const res = { id: step.id, rolled_back: ok, reason: ok ? null : 'read-back differs from the snapshot' };
    if (deletedId) res.deleted_id = deletedId;
    return res;
  }
  if (snap.status >= 300) return { id: step.id, rolled_back: true, reason: `no prior state (snapshot status ${snap.status})` };
  const body = project(step.desired, snap.data);
  gh.api(step.restore.method, step.restore.path, { body });
  const now = readState(gh, step);
  const ok = now.status < 300 && deepSubset(body, now.data);
  return { id: step.id, rolled_back: ok, reason: ok ? null : 'read-back differs from the snapshot' };
}

export function rollbackWritten(gh, plan, dir, written) {
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const out = [];
  for (const entry of [...written].reverse()) {
    const step = byId.get(entry.id);
    const file = snapPath(dir, entry.id);
    const snap = fs.existsSync(file) ? readJson(file) : null;
    try {
      out.push(restoreStep(gh, step, snap, entry));
    } catch (e) {
      out.push({ id: entry.id, rolled_back: false, reason: `restore failed: ${e.message}` });
    }
  }
  return out;
}

// After a rollback, the journal keeps only the writes whose restore failed, so the next apply
// or rollback still has their records. It is rolled back only when nothing is left to restore.
// An irreversible write leaves the journal: no run can restore it, and the result lists it.
function settleJournal(journal, results) {
  const failed = new Set(results.filter((r) => !r.rolled_back && !r.irreversible).map((r) => r.id));
  journal.written = journal.written.filter((w) => failed.has(w.id));
  journal.rolled_back = journal.written.length === 0;
  journal.not_reversible = [...new Set([...(journal.not_reversible || []),
    ...results.filter((r) => r.irreversible).map((r) => r.id)])];
}

// ---------------------------------------------------------------- apply, rollback, readback

// Marks a journal entry as written once its write returned or a read-back showed the desired
// value. A ruleset entry keeps the id of the ruleset apply created. For an entry an earlier run
// left in flight, a ruleset that exists now while the snapshot held none is that run's POST.
function settleInFlight(entry, step, dir, state, wrote, fromEarlierRun = true) {
  entry.in_flight = false;
  if (step.kind !== 'ruleset' || entry.created_id) return;
  let createdId = wrote?.created_id ?? null;
  if (!createdId && fromEarlierRun && state?.id) {
    const file = snapPath(dir, step.id);
    const snap = fs.existsSync(file) ? readJson(file) : null;
    if (snap && !snap.id) createdId = state.id;
  }
  entry.created_id = createdId;
}

// An HTTP status that proves the write did not happen: a client error other than a request timeout.
export function isDefiniteRefusal(status) {
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408;
}

export function apply(gh, plan, dir, { approved = false, now = () => new Date().toISOString() } = {}) {
  if (!approved) {
    return { code: EXIT.INCOMPLETE, error: 'apply needs --approved: show the plan to the owner and get one approval first', results: [] };
  }
  const metaError = checkMeta(dir, plan, { create: true });
  if (metaError) return { code: EXIT.PRECONDITION, error: metaError, results: [] };
  const journalFile = path.join(dir, JOURNAL_FILE);
  // A re-run, or a resume after an interrupted apply, keeps the writes of the earlier run:
  // their snapshots hold the state before the first write, so rollback must still see them.
  const prior = fs.existsSync(journalFile) ? readJson(journalFile) : null;
  if (prior && prior.repo !== plan.repo) {
    return { code: EXIT.PRECONDITION, error: `${journalFile} belongs to ${prior.repo}; use another --snapshot-dir`, results: [] };
  }
  const kept = prior && !prior.rolled_back && Array.isArray(prior.written) ? prior.written : [];
  const journal = { schema: 1, repo: plan.repo, started_at: prior && kept.length ? prior.started_at : now(),
    written: [...kept], rolled_back: false };
  if (prior?.not_reversible?.length) journal.not_reversible = prior.not_reversible;
  if (kept.length) journal.resumed_at = now();
  writeJson(journalFile, journal);
  const results = [];
  const fail = (step, message) => {
    const rollback = rollbackWritten(gh, plan, dir, journal.written);
    settleJournal(journal, rollback);
    writeJson(journalFile, journal);
    results.push({ id: step.id, result: 'failed', error: message });
    return { code: EXIT.FAIL, results, failed: step.id, error: message, rollback,
      not_rolled_back: rollback.filter((r) => !r.rolled_back).map((r) => r.id) };
  };
  for (const step of plan.steps) {
    if (!step.available) { results.push({ id: step.id, result: 'skipped', reason: step.skip_reason }); continue; }
    try {
      const file = snapPath(dir, step.id);
      if (!fs.existsSync(file)) takeSnapshot(gh, step, dir, now);
      const current = readState(gh, step);
      // One entry per step: the first write keeps its created_id and its snapshot.
      const earlier = journal.written.find((w) => w.id === step.id) ?? null;
      if (matches(step, current)) {
        // A verified read-back settles a write whose response an earlier run never saw.
        if (earlier?.in_flight) { settleInFlight(earlier, step, dir, current, {}); writeJson(journalFile, journal); }
        results.push({ id: step.id, result: 'unchanged' });
        continue;
      }
      // Write-ahead: the journal names the step before the call, so a write that GitHub applies
      // without a readable answer (a timeout, a killed process) is still rolled back.
      let own = null;
      if (!earlier) {
        own = { id: step.id, in_flight: true, created_id: null };
        journal.written.push(own);
        writeJson(journalFile, journal);
      }
      let wrote;
      try {
        wrote = writeStep(gh, step, current);
      } catch (e) {
        // A 4xx answer means GitHub looked at the request and refused it: the write did not
        // happen. Without a status (timeout, killed process) or with a 5xx or 408 (GitHub's own
        // way to report that a gateway or the request timed out) the outcome is unknown, so
        // the in-flight entry stays for rollback and resume.
        if (own && e instanceof GhError && isDefiniteRefusal(e.status)) {
          journal.written = journal.written.filter((w) => w !== own);
          writeJson(journalFile, journal);
        }
        if (e instanceof GhError && step.not_applicable_statuses.includes(e.status)) {
          const res = { id: step.id, result: 'not-applicable', reason: `HTTP ${e.status}` };
          if (step.retry_command) res.retry_command = step.retry_command;
          results.push(res);
          continue;
        }
        throw e;
      }
      const entry = own ?? earlier;
      if (entry.in_flight) settleInFlight(entry, step, dir, current, wrote, own === null);
      writeJson(journalFile, journal);
      const after = readState(gh, step);
      if (!matches(step, after)) {
        if (step.async) { results.push({ id: step.id, result: 'pending', reason: 'GitHub applies this setting asynchronously; run readback later' }); continue; }
        return fail(step, 'read-back after the write does not show the desired value');
      }
      results.push({ id: step.id, result: 'applied' });
    } catch (e) {
      return fail(step, e.message);
    }
  }
  journal.finished_at = now();
  writeJson(journalFile, journal);
  return { code: EXIT.OK, results };
}

export function rollback(gh, plan, dir) {
  const journalFile = path.join(dir, JOURNAL_FILE);
  if (!fs.existsSync(journalFile)) return { code: EXIT.INCOMPLETE, error: `no ${JOURNAL_FILE} in ${dir}: apply wrote nothing`, results: [] };
  const metaError = checkMeta(dir, plan, { create: false });
  if (metaError) return { code: EXIT.PRECONDITION, error: metaError, results: [] };
  const journal = readJson(journalFile);
  if (journal.repo !== plan.repo) {
    return { code: EXIT.PRECONDITION, error: `${journalFile} belongs to ${journal.repo}, not ${plan.repo}`, results: [] };
  }
  const results = rollbackWritten(gh, plan, dir, Array.isArray(journal.written) ? journal.written : []);
  settleJournal(journal, results);
  writeJson(journalFile, journal);
  const failed = results.filter((r) => !r.rolled_back && !r.irreversible);
  return { code: failed.length ? EXIT.FAIL : EXIT.OK, results,
    not_rolled_back: results.filter((r) => !r.rolled_back).map((r) => r.id) };
}

// A check row that holds only after a later event (the Agent account accepts its invitation,
// the Setup PR merges CODEOWNERS) reports pending while that event has not happened.
function pendingReason(gh, step, state) {
  const pw = step.pending_when;
  if (!pw) return null;
  if (Array.isArray(pw.status) && pw.status.includes(state.status)) return pw.reason;
  if (pw.data && state.status < 300 && deepSubset(pw.data, state.data)) return pw.reason;
  if (pw.invitation_open) {
    const { path: p, login } = pw.invitation_open;
    const list = step.read.path === p && Array.isArray(state.data) ? state.data : (gh.api('GET', p, { paginate: true }).data || []);
    const isAgent = (i) => i?.invitee?.login?.toLowerCase() === login.toLowerCase();
    if (!list.some(isAgent)) return null;
    // check-invitations: another account's open invitation is a real difference.
    if (step.read.path === p && !list.every(isAgent)) return null;
    return pw.reason;
  }
  return null;
}

export function readback(gh, plan) {
  const results = [];
  for (const step of [...plan.steps.filter((s) => s.available), ...(plan.checks || [])]) {
    try {
      const state = readState(gh, step);
      if ((step.not_applicable_statuses || []).includes(state.status)) {
        results.push({ id: step.id, matches: true, result: 'not-applicable', reason: `HTTP ${state.status}`, desired: step.desired });
        continue;
      }
      const ok = matches(step, state);
      const pending = ok ? null : pendingReason(gh, step, state);
      if (pending) {
        const row = { id: step.id, matches: true, result: 'pending', reason: pending, actual: beforeValue(step, state), desired: step.desired };
        if (step.retry_command) row.retry_command = step.retry_command;
        results.push(row);
        continue;
      }
      results.push({ id: step.id, matches: ok, actual: beforeValue(step, state), desired: step.desired });
    } catch (e) {
      results.push({ id: step.id, matches: false, error: e.message, desired: step.desired });
    }
  }
  return { code: results.every((r) => r.matches) ? EXIT.OK : EXIT.FAIL, results };
}

// ---------------------------------------------------------------- activate

const REQUIRED_RULE_TYPES = ['deletion', 'non_fast_forward', 'required_linear_history', 'required_status_checks', 'pull_request'];

// Newest first: a re-run on the same SHA replaces the verdict of an earlier run.
function byNewest(a, b) {
  const t = (r) => Date.parse(r.updated_at ?? r.created_at ?? r.run_started_at ?? '') || 0;
  return t(b) - t(a) || (b.run_attempt ?? 0) - (a.run_attempt ?? 0) || (b.id ?? 0) - (a.id ?? 0);
}

// The newest run of ci.yml for a push of `head` to `branch`, and the conclusion of its ci-ok
// job. A workflow_dispatch or pull_request run on the same SHA never counts.
function pushCiOk(gh, R, head, branch) {
  const runs = gh.api('GET', `${R}/actions/runs?head_sha=${head}&event=push&per_page=100`).data?.workflow_runs || [];
  const push = runs.filter((r) => r?.event === 'push' && r.head_sha?.toLowerCase() === head.toLowerCase() &&
    r.head_branch === branch && String(r.path ?? '').replace(/@.*$/, '') === CI_WORKFLOW_PATH).sort(byNewest);
  const run = push[0];
  if (!run) {
    const seen = runs.map((r) => `${r?.event} run of ${r?.path ?? 'unknown'}`);
    return { ok: false, why: `no push run of ${CI_WORKFLOW_PATH} on ${branch}${seen.length ? ` (found: ${seen.join(', ')})` : ' (found none)'}` };
  }
  const jobs = gh.api('GET', `${R}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`).data?.jobs || [];
  const job = jobs.find((j) => j?.name === CI_OK_JOB);
  if (!job) return { ok: false, why: `push run ${run.id} of ${CI_WORKFLOW_PATH} has no ${CI_OK_JOB} job` };
  if (job.conclusion !== 'success') {
    return { ok: false, why: `the ${CI_OK_JOB} job of push run ${run.id} is ${job.conclusion ?? job.status}` };
  }
  return { ok: true, run_id: run.id };
}

export function activate(gh, { repo, sha, rulesetName = RULESET_NAME }) {
  const R = `/repos/${repo}`;
  // The ruleset may turn on only after ci-ok passed on the default branch after the Setup PR
  // merged (report section 9, stage 11): the SHA must be the branch head, and the ci-ok job of
  // the newest push run of ci.yml on that SHA must pass.
  const branch = gh.api('GET', R).data?.default_branch;
  if (!branch) return { code: EXIT.PRECONDITION, error: `${repo} reports no default branch` };
  const head = gh.api('GET', `${R}/branches/${encodeURIComponent(branch)}`).data?.commit?.sha;
  if (!head || String(sha).toLowerCase() !== head.toLowerCase()) {
    return { code: EXIT.PRECONDITION,
      error: `${sha} is not the head of the default branch ${branch} (head ${head ?? 'unknown'}); pass the merge commit of the Setup PR after it merged` };
  }
  const ci = pushCiOk(gh, R, head, branch);
  if (!ci.ok) {
    return { code: EXIT.PRECONDITION, error: `no passing ${CI_OK_JOB} job in a push run of ${CI_WORKFLOW_PATH} on ${branch} at ${head}: ${ci.why}` };
  }
  let list;
  try {
    list = gh.api('GET', `${R}/rulesets`, { paginate: true }).data || [];
  } catch (e) {
    // A private repo on GitHub Free: GitHub answers 403 ("Upgrade to GitHub Pro or make this
    // repository public to enable this feature."). A condition of the repo, not a failure. Any
    // other 403 (a rate limit, a token without permission) is not this condition: rethrow it.
    const text = String(e.stderr ?? e.message);
    if (!/\(HTTP 403\)/.test(text) || !/Upgrade to GitHub Pro or make this repository public/.test(text)) throw e;
    return { code: EXIT.PRECONDITION,
      error: 'nothing can be required on this plan: GitHub answers 403 for rulesets (a private repo on GitHub Free); the owner can make the repo public or move to a paid plan, then run activate again' };
  }
  const hit = list.find((x) => x?.name === rulesetName);
  if (!hit) {
    return { code: EXIT.PRECONDITION, error: `no ruleset named "${rulesetName}": nothing can be required on this plan, or the settings apply did not run` };
  }
  const current = gh.api('GET', `${R}/rulesets/${hit.id}`).data;
  let result = 'unchanged';
  if (current?.enforcement !== 'active') {
    gh.api('PUT', `${R}/rulesets/${hit.id}`, { body: { enforcement: 'active' } });
    result = 'activated';
  }
  const after = gh.api('GET', `${R}/rulesets/${hit.id}`).data;
  if (after?.enforcement !== 'active') {
    return { code: EXIT.FAIL, error: `ruleset ${hit.id} read-back shows enforcement ${after?.enforcement}` };
  }
  const rules = gh.api('GET', `${R}/rules/branches/${branch}`, { paginate: true }).data || [];
  const types = new Set(rules.map((r) => r?.type));
  const missing = REQUIRED_RULE_TYPES.filter((t) => !types.has(t));
  const ciOk = rules.some((r) => r?.type === 'required_status_checks' &&
    (r.parameters?.required_status_checks || []).some((c) => c.context === CI_OK_JOB && c.integration_id === GITHUB_ACTIONS_APP_ID));
  const codeOwner = rules.some((r) => r?.type === 'pull_request' && r.parameters?.require_code_owner_review === true);
  if (!ciOk) missing.push(`required_status_checks for ${CI_OK_JOB} from app ${GITHUB_ACTIONS_APP_ID}`);
  if (!codeOwner) missing.push('pull_request with require_code_owner_review');
  if (missing.length) {
    return { code: EXIT.FAIL, ruleset_id: hit.id, result, error: `rules on ${branch} lack: ${[...new Set(missing)].join('; ')}` };
  }
  return { code: EXIT.OK, ruleset_id: hit.id, result, branch, rules: [...types] };
}

// ---------------------------------------------------------------- CLI

const HELP = `Usage:
  settings.mjs plan     --facts FILE --discovery FILE [--render-report FILE] [--agent LOGIN]
                        [--plan-name free|pro|team|enterprise] [--out FILE]
  settings.mjs snapshot --plan FILE --dir DIR
  settings.mjs apply    --plan FILE --snapshot-dir DIR --approved
  settings.mjs rollback --plan FILE --snapshot-dir DIR
  settings.mjs readback --plan FILE
  settings.mjs activate --repo o/r --sha SHA [--ruleset-name NAME]
Common flags: --json (machine output on stdout), --help.
--agent defaults to discovery.agent_account.login. --plan-name replaces the plan in the facts
(use it when the facts say "unknown" and you know the owner's plan); another value exits 2. snapshot writes DIR/meta.json (repo and plan
sha256); apply and rollback refuse a directory made for another repo or plan (exit 3). After a
rebuilt plan, keep the old plan file and directory until rollback with them reports success, then
start a new directory for the new plan.
A read (GET) that fails with a 5xx answer or with no HTTP answer is tried up to 3 times, with a
growing wait; a write is never retried.
An unknown option exits 2.
Exit codes: 0 ok, 1 failed, 2 incomplete, 3 precondition not met.
`;

const BOOLEAN_FLAGS = new Set(['approved', 'json', 'help']);
const COMMON_FLAGS = ['json', 'help'];
// The options each subcommand reads. Any other option is a usage error (exit 2), so a flag
// that this script does not know (for example --dry-run) never goes unnoticed.
const COMMAND_FLAGS = {
  plan: ['facts', 'discovery', 'render-report', 'agent', 'plan-name', 'out'],
  snapshot: ['plan', 'dir'],
  apply: ['plan', 'snapshot-dir', 'approved'],
  rollback: ['plan', 'snapshot-dir'],
  readback: ['plan'],
  activate: ['repo', 'sha', 'ruleset-name'],
};

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  const allowed = Object.hasOwn(COMMAND_FLAGS, cmd) ? new Set([...COMMAND_FLAGS[cmd], ...COMMON_FLAGS]) : null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument ${a}`);
    const key = a.slice(2);
    if (allowed && !allowed.has(key)) throw new UsageError(`unknown option --${key} for ${cmd}`);
    if (BOOLEAN_FLAGS.has(key)) { opts[key] = true; continue; }
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`--${key} needs a value`);
    opts[key] = v;
    i += 1;
  }
  return { cmd, opts };
}

function need(opts, ...keys) {
  for (const k of keys) if (!opts[k]) throw new UsageError(`missing --${k}`);
}

function loadJsonArg(file, what) {
  try { return readJson(file); } catch (e) { throw new UsageError(`cannot read ${what} ${file}: ${e.message}`); }
}

function prosePlan(plan) {
  const lines = [`Settings plan for ${plan.repo} (${plan.visibility}, plan ${plan.plan}):`];
  plan.steps.forEach((s, i) => {
    const where = s.method ? ` [${s.method} ${s.path}]` : '';
    lines.push(`${i + 1}. ${s.title}${where}${s.available ? '' : ` - skipped: ${s.skip_reason}`}`);
  });
  if (plan.manual.length) {
    lines.push('Manual steps:');
    for (const m of plan.manual) { lines.push(`- ${m.title}`); for (const c of m.commands) lines.push(`    ${c}`); }
  }
  for (const n of plan.notes) lines.push(`Note: ${n}`);
  return lines.join('\n');
}

function proseResult(cmd, r) {
  const lines = [];
  if (r.error) lines.push(`${cmd}: ${r.error}`);
  for (const x of r.results || []) {
    const state = x.result ?? (x.matches === undefined ? (x.rolled_back ? 'rolled back' : 'not rolled back') : (x.matches ? 'matches' : 'differs'));
    lines.push(`${x.id}: ${state}${x.reason ? ` (${x.reason})` : ''}${x.error ? ` (${x.error})` : ''}`);
    if (x.retry_command) lines.push(`    retry later: ${x.retry_command}`);
  }
  for (const x of r.rollback || []) lines.push(`rollback ${x.id}: ${x.rolled_back ? 'restored' : `not rolled back${x.reason ? ` (${x.reason})` : ''}`}`);
  if (cmd === 'activate' && r.code === EXIT.OK) lines.push(`ruleset ${r.ruleset_id}: ${r.result}; rules on ${r.branch}: ${r.rules.join(', ')}`);
  return lines.join('\n');
}

export function main(argv, { gh, sleep, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (argv.length === 1 && argv[0] === '--help') { stderr.write(HELP); return EXIT.OK; }
  let parsed;
  try { parsed = parseArgs(argv); } catch (e) { stderr.write(`${e.message}\n${HELP}`); return EXIT.INCOMPLETE; }
  const { cmd, opts } = parsed;
  if (opts.help || !cmd) { stderr.write(HELP); return opts.help ? EXIT.OK : EXIT.INCOMPLETE; }
  const emit = (value, prose) => {
    if (opts.json) stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    else stderr.write(`${prose}\n`);
  };
  try {
    if (cmd === 'plan') {
      need(opts, 'facts', 'discovery');
      if (opts['plan-name'] !== undefined && !PLAN_NAMES.includes(opts['plan-name'])) {
        throw new UsageError(`--plan-name must be one of ${PLAN_NAMES.join(', ')}, got "${opts['plan-name']}"`);
      }
      const plan = buildPlan({
        planOverride: opts['plan-name'] ?? null, rerun: argv.slice(1),
        facts: loadJsonArg(opts.facts, 'facts'), discovery: loadJsonArg(opts.discovery, 'discovery'),
        renderReport: opts['render-report'] ? loadJsonArg(opts['render-report'], 'render report') : null,
        agent: opts.agent || null,
      });
      if (opts.out) writeJson(opts.out, plan);
      emit(plan, prosePlan(plan));
      return EXIT.OK;
    }
    if (cmd === 'activate') {
      need(opts, 'repo', 'sha');
      const r = activate(withReadRetry(gh || makeGh(), { sleep }), { repo: opts.repo, sha: opts.sha, rulesetName: opts['ruleset-name'] || RULESET_NAME });
      emit(r, proseResult(cmd, r));
      return r.code;
    }
    const handlers = {
      snapshot: () => { need(opts, 'plan', 'dir'); return (p, g) => snapshot(g, p, opts.dir); },
      apply: () => {
        need(opts, 'plan', 'snapshot-dir');
        if (!opts.approved) return () => apply(null, null, null, { approved: false });
        return (p, g) => apply(g, p, opts['snapshot-dir'], { approved: true });
      },
      rollback: () => { need(opts, 'plan', 'snapshot-dir'); return (p, g) => rollback(g, p, opts['snapshot-dir']); },
      readback: () => { need(opts, 'plan'); return (p, g) => readback(g, p); },
    };
    if (!handlers[cmd]) throw new UsageError(`unknown subcommand ${cmd}`);
    const run = handlers[cmd]();
    const r = opts.approved || cmd !== 'apply'
      ? run(loadJsonArg(opts.plan, 'plan'), withReadRetry(gh || makeGh(), { sleep }))
      : run();
    emit(r, proseResult(cmd, r));
    return r.code;
  } catch (e) {
    stderr.write(`${cmd}: ${e.message}\n`);
    return e instanceof UsageError ? e.code : EXIT.FAIL;
  }
}

// Compare real paths: the skill runs through the symlinked ~/.agents/skills directory.
function isMain() {
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
