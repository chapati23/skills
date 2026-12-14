// Generator invariants for the rendered ci-setup workflows (report section 9, stage 2, and
// build contract section 9). checkInvariants never throws on bad input files: each
// violation becomes an entry in `errors`.

import {
  CI_OK_JOB, GATE_MAP, LAYOUTS, LOCK_EXTENSION, LOCK_EXTENSION_SHA256, MANAGED_HEADER, OWNED_WORKFLOWS,
} from './constants.mjs';
import { readWorkflow } from './yaml-lite.mjs';
import { parseToml } from './toml-lite.mjs';
import { compareVersions } from '../versions.mjs';
import { NEXTEST_MIN_VERSION, RUST_SELECTION } from './render-files.mjs';
import { PM_EXEC as EXEC_PREFIX, aggregateTasks, effectiveShape } from './render-workflows.mjs';

const CI_PATH = '.github/workflows/ci.yml';
const SCHEDULE_ALLOWED = ['nightly.yml', 'live.yml', 'evals.yml', 'scorecard.yml'];
const FORBIDDEN_TRIGGERS = ['pull_request_target', 'issue_comment', 'issues', 'discussion', 'merge_group', 'workflow_run'];
const ALLOWED_RUNNERS = [
  'ubuntu-24.04', 'ubuntu-26.04', 'ubuntu-24.04-arm', 'ubuntu-26.04-arm', 'ubuntu-slim',
  'windows-2025', 'windows-2022', 'windows-11-arm', 'macos-15', 'macos-26', 'macos-15-intel',
  'macos-26-intel',
];
// Every pull_request event, a title or body edit included, shares the PR's group and cancels its
// older run; a push to the default branch gets its own group.
const CI_CONCURRENCY = {
  group: "${{ github.workflow }}-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.run_id }}",
  cancel: "${{ github.event_name == 'pull_request' }}",
};
// GitHub evaluates a required check only in the newest check suite of the workflow on the head
// commit, and every pull_request event, an edit included, starts a new suite. So ci-ok runs
// under its literal name on every event and always evaluates, and nothing in ci.yml depends on
// the action of the event (references/general.md, "Title and body edits").
const CI_OK_NAME = CI_OK_JOB;
const EVENT_ACTION = /github\.event(\.action\b|\[\s*['"]action['"]\s*\])/;
// The pull_request types of ci.yml. "edited" is there for a base change, which sends only
// "edited"; a bare `pull_request:` key gets GitHub's default types, which lack it.
const CI_PR_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'];
const NIGHTLY_CONCURRENCY = { group: '${{ github.workflow }}-${{ github.run_id }}', cancel: false };
const UNTRUSTED_IN_RUN = [/\$\{\{\s*github\.event\b/, /github\.head_ref/, /workflow_run\.head_branch/];
const DEFAULT_PUSH_COND = /github\.event_name == 'push' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/;
const NODE_TOOLS = ['biome', 'tsc', 'vitest', 'playwright', 'knip', 'publint', 'attw', 'eslint', 'prettier', 'jest'];
// Python tools that run inside the project environment: uv run --locked runs them from uv.lock
// and fails when uv.lock is out of date. uvx and uv tool run resolve a tool and its
// dependencies at run time, outside uv.lock, so a task line with either one is refused.
// One exception stays: the PyPI pyright package is a wrapper that downloads the checker at run
// time; render records it as the needs_review decision pyright_download.
const PYTHON_TOOLS = ['ruff', 'mypy', 'pytest', 'pyright', 'basedpyright', 'pyrefly', 'ty', 'pip-audit'];
const SEMVER_TAG = /^v\d+\.\d+\.\d+$/;
const TRUSTED_IF = "github.event_name == 'pull_request'";
// The secret scan bases: the flags step passes the push's previous head in this env entry and
// checks it before it uses it. A pull request's base goes out as `base` (SCAN_BASE), a push's as
// `push_base` (SCAN_PUSH_BASE). A push leaves SCAN_BASE empty: a secrets task that an earlier
// ci-setup wrote, which a re-run keeps, reads only SCAN_BASE and then scans the whole tree. An
// owned workflow must stay correct with such a task. The public layout scans in the lint job,
// which reads the classify job's outputs; the private layout scans in the check job, which holds
// the flags step. A source that the job lacks resolves to an empty value, and the scan of the
// range is silently dropped.
const PUSH_BEFORE_ENV = '${{ github.event.before }}';
const SCAN_ENV_SOURCE = {
  private: { SCAN_BASE: '${{ steps.flags.outputs.base }}', SCAN_PUSH_BASE: '${{ steps.flags.outputs.push_base }}' },
  public: { SCAN_BASE: '${{ needs.classify.outputs.base }}', SCAN_PUSH_BASE: '${{ needs.classify.outputs.push_base }}' },
};
const CLASSIFY_OUTPUTS = { base: '${{ steps.flags.outputs.base }}', push_base: '${{ steps.flags.outputs.push_base }}' };

function isWorkflowPath(p) {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p);
}

function asList(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function triggers(doc) {
  const on = doc.on;
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((t) => [t, null]));
  return on && typeof on === 'object' ? on : {};
}

// Tasks a `run:` string invokes with `mise run <task>`.
function miseTasks(run) {
  return [...String(run ?? '').matchAll(/mise run ([A-Za-z0-9:_-]+)/g)].map((m) => m[1]);
}

function flagGuards(text) {
  return [...String(text ?? '').matchAll(/outputs\.([a-z0-9_]+) == 'true'/g)].map((m) => m[1]);
}

function checkUsesLines(file, text, pinning, err) {
  text.split('\n').forEach((line, n) => {
    const m = line.match(/^\s*(?:- )?uses:\s*(\S+)(.*)$/);
    if (!m) return;
    const ref = m[1];
    const comment = m[2].trim();
    const where = `${file}:${n + 1}`;
    if (ref.startsWith('./')) return; // local action: checked by the composite rule
    if (ref.startsWith('docker://')) {
      if (!/@sha256:[0-9a-f]{64}$/.test(ref)) err('pinning', file, `${where}: image "${ref}" is not pinned by @sha256 digest`);
      return;
    }
    const at = ref.lastIndexOf('@');
    if (at < 0) { err('pinning', file, `${where}: "${ref}" has no ref`); return; }
    const pin = ref.slice(at + 1);
    const jobLevel = /^ {4}uses:/.test(line); // jobs.<id>.uses: a reusable workflow call
    if (jobLevel || pinning === 'sha') {
      if (!/^[0-9a-f]{40}$/.test(pin) || !/^# v\d+\.\d+\.\d+$/.test(comment)) {
        err('pinning', file, `${where}: "${ref}" needs a 40-hex sha and a "# vX.Y.Z" comment`);
      }
      return;
    }
    if (!SEMVER_TAG.test(pin)) err('pinning', file, `${where}: "${ref}" is not a full semver tag (lockfile mode)`);
  });
}

function parseFlagMap(run) {
  const m = String(run).match(/\|\s*(\{[^}]*\})\s+as \$flag/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

function checkCiOk(file, jobs, flagsJob, err) {
  const job = jobs[CI_OK_JOB];
  if (!job) { err('ci-ok', file, 'ci.yml has no ci-ok job'); return; }
  if (job.name !== CI_OK_NAME) err('ci-ok', file, `ci-ok name must be the literal ${CI_OK_NAME}, got ${JSON.stringify(job.name)}`);
  if (job.if !== 'always()') err('ci-ok', file, 'ci-ok must have "if: always()"');
  if (job['runs-on'] !== 'ubuntu-latest') err('ci-ok', file, 'ci-ok must run on ubuntu-latest');
  if (job['timeout-minutes'] === undefined) err('ci-ok', file, 'ci-ok needs timeout-minutes');
  const others = Object.keys(jobs).filter((id) => id !== CI_OK_JOB).sort();
  const needs = asList(job.needs).slice().sort();
  if (JSON.stringify(needs) !== JSON.stringify(others)) {
    err('ci-ok', file, `ci-ok needs [${needs.join(', ')}] must equal every other job [${others.join(', ')}]`);
  }
  const steps = asList(job.steps);
  const trusted = steps.findIndex((s) => s?.name === 'Require a trusted author for fork PRs'
    && /author_association/.test(s?.env?.ASSOC ?? '') && /OWNER\|MEMBER\|COLLABORATOR\) exit 0/.test(s?.run ?? ''));
  const evaluate = steps.findIndex((s) => s?.name === 'Evaluate needed jobs' && /jq -e/.test(s?.run ?? ''));
  if (trusted < 0) err('ci-ok', file, 'ci-ok lacks the trusted-author step');
  if (evaluate < 0) err('ci-ok', file, 'ci-ok lacks the evaluate step');
  if (trusted >= 0 && evaluate >= 0 && trusted > evaluate) err('ci-ok', file, 'the trusted-author step must come before the evaluate step');
  if (trusted >= 0 && steps[trusted].if !== TRUSTED_IF) {
    err('ci-ok', file, `the trusted-author step must have exactly "if: ${TRUSTED_IF}"`);
  }
  if (evaluate >= 0 && steps[evaluate]?.if !== undefined) err('ci-ok', file, 'the evaluate step must have no if: it evaluates on every event');
  if (jobs[flagsJob] && jobs[flagsJob].if !== undefined) err('ci-ok', file, `job "${flagsJob}" must have no if: it runs on every event`);
  if (Object.hasOwn(job, 'continue-on-error')) err('ci-ok', file, 'ci-ok must not set continue-on-error');
  steps.forEach((s, n) => {
    if (s && Object.hasOwn(s, 'continue-on-error')) err('ci-ok', file, `ci-ok step ${n + 1} must not set continue-on-error`);
  });
  if (steps.some((s) => s?.uses)) err('ci-ok', file, 'ci-ok must use no action');
  if (evaluate < 0) return;
  const map = parseFlagMap(steps[evaluate].run);
  if (!map) { err('ci-ok', file, 'cannot read the jq flag map in the evaluate step'); return; }
  for (const [id, flag] of Object.entries(map)) {
    const target = jobs[id];
    if (!target) { err('ci-ok', file, `jq flag map names job "${id}", which does not exist`); continue; }
    if (!flagGuards(target.if).includes(flag)) {
      err('ci-ok', file, `job "${id}" is skippable on flag "${flag}" but its if: does not test that flag`);
    }
  }
  for (const [id, target] of Object.entries(jobs)) {
    if (id === CI_OK_JOB || id === flagsJob || target.if === undefined) continue;
    if (!Object.hasOwn(map, id)) err('ci-ok', file, `job "${id}" has an if: but no entry in the jq flag map, so its skip fails ci-ok`);
  }
}

function checkConcurrency(file, doc, err) {
  const base = file.split('/').pop();
  const want = base === 'ci.yml' ? CI_CONCURRENCY : base === 'nightly.yml' ? NIGHTLY_CONCURRENCY : null;
  const c = doc.concurrency;
  if (!c || typeof c !== 'object') { err('concurrency', file, 'workflow-level concurrency is missing'); return; }
  if (!String(c.group ?? '').startsWith('${{ github.workflow }}')) err('concurrency', file, 'the concurrency group must start with github.workflow');
  if (want && c.group !== want.group) err('concurrency', file, `concurrency group must be ${want.group}`);
  if (want && c['cancel-in-progress'] !== want.cancel) err('concurrency', file, `cancel-in-progress must be ${want.cancel}`);
  if (!want && ![false, CI_CONCURRENCY.cancel].includes(c['cancel-in-progress'])) {
    err('concurrency', file, 'cancel-in-progress may be true only for pull_request runs');
  }
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (job.concurrency) err('concurrency', file, `job "${id}" sets its own concurrency`);
  }
}

function checkJobs(file, doc, ctx, err) {
  const isCi = file === CI_PATH;
  for (const [id, job] of Object.entries(doc.jobs)) {
    const where = `job "${id}"`;
    if (typeof job['timeout-minutes'] !== 'number') err('timeout', file, `${where} has no numeric timeout-minutes`);
    const runner = job['runs-on'];
    if (typeof runner !== 'string') err('runner', file, `${where} runs-on must be one label`);
    else if (runner === 'ubuntu-latest') {
      if (id !== CI_OK_JOB) err('runner', file, `${where} must pin an explicit label, not ubuntu-latest`);
    } else if (!ALLOWED_RUNNERS.includes(runner)) err('runner', file, `${where} uses label "${runner}", which is not allowed`);
    if (isCi && typeof runner === 'string' && runner.startsWith('macos')) err('runner', file, `${where}: no macOS in the PR tier`);
    if (runner === 'ubuntu-slim' && job['timeout-minutes'] > 15) err('timeout', file, `${where} on ubuntu-slim needs timeout-minutes at most 15`);
    if (job.permissions === undefined) err('permissions', file, `${where} lists no permissions`);
    if (job.uses && typeof job.uses === 'string' && !/@[0-9a-f]{40}$/.test(job.uses)) {
      err('pinning', file, `${where} calls a reusable workflow without a 40-hex sha`);
    }
    for (const img of [job.container, ...Object.values(job.services ?? {})]) {
      const image = typeof img === 'string' ? img : img?.image;
      if (image && !/@sha256:[0-9a-f]{64}$/.test(image)) err('pinning', file, `${where} image "${image}" is not pinned by @sha256`);
    }
    if (/toJSON\(secrets\)/.test(JSON.stringify(job)) || job.secrets === 'inherit') err('secrets', file, `${where} passes every secret`);
    if (EVENT_ACTION.test(String(job.if ?? ''))) err('event-action', file, `${where} has an if: on github.event.action`);
    for (const [n, s] of asList(job.steps).entries()) {
      if (EVENT_ACTION.test(String(s?.if ?? ''))) err('event-action', file, `${where} step ${n + 1} has an if: on github.event.action`);
    }
    checkSteps(file, id, job, ctx, err);
  }
}

function checkSteps(file, id, job, ctx, err) {
  const where = `job "${id}"`;
  const jobGuards = flagGuards(job.if);
  for (const [n, step] of asList(job.steps).entries()) {
    const label = `${where} step ${n + 1}${step?.name ? ` "${step.name}"` : ''}`;
    const uses = typeof step?.uses === 'string' ? step.uses : '';
    const run = typeof step?.run === 'string' ? step.run : '';
    const script = typeof step?.with?.script === 'string' ? step.with.script : '';
    for (const re of UNTRUSTED_IN_RUN) {
      if (re.test(run) || re.test(script)) err('untrusted-context', file, `${label} puts untrusted context in run: or script:; pass it through env:`);
    }
    if (uses.startsWith('actions/checkout@')) {
      if (step.with?.['persist-credentials'] !== false) err('checkout', file, `${label} needs persist-credentials: false`);
      if (step.with?.['allow-unsafe-pr-checkout'] === true) err('checkout', file, `${label} sets allow-unsafe-pr-checkout`);
    }
    if (uses.startsWith('actions/cache/save@') || uses.startsWith('actions/cache@')) {
      if (uses.startsWith('actions/cache@')) err('cache', file, `${label} uses actions/cache, which saves on every event; use restore and save`);
      if (!DEFAULT_PUSH_COND.test(String(step.if ?? ''))) err('cache', file, `${label} saves a cache without the default-branch push condition`);
      if (id !== ctx.saveJob) err('cache', file, `${label} saves a cache, but only job "${ctx.saveJob}" may save`);
      ctx.saves.push(`${file}#${id}`);
    }
    if (/\buv cache prune\b/.test(run)) {
      // The prune shapes the cache that the save step writes, so it follows the save rules.
      if (!DEFAULT_PUSH_COND.test(String(step.if ?? ''))) err('cache', file, `${label} prunes the uv cache without the default-branch push condition`);
      if (id !== ctx.saveJob) err('cache', file, `${label} prunes the uv cache, but only job "${ctx.saveJob}" saves it`);
    }
    if (uses.startsWith('jdx/mise-action@')) {
      if (step.with?.cache !== false) err('cache', file, `${label} must set cache: false`);
      if (!step.with?.version) err('mise', file, `${label} must set an explicit version:`);
    }
    if (uses.startsWith('actions/upload-artifact@')) {
      const days = step.with?.['retention-days'];
      if (typeof days !== 'number' || days < 1 || days > 7) err('artifact', file, `${label} needs retention-days between 1 and 7`);
    }
    if (uses.startsWith('./')) checkLocalAction(file, label, uses, ctx, err);
    const tasks = miseTasks(run);
    for (const t of tasks) ctx.tasks.add(t);
    if (step?.id === 'flags' && /classify\.mjs --stdin/.test(run)) checkScanBase(file, label, step, err);
    if (tasks.some((t) => ctx.secretTasks.has(t))) {
      for (const [name, source] of Object.entries(ctx.scanEnv)) {
        if (step?.env?.[name] !== source) err('secret-scan', file, `${label} runs the secret scan without ${name}: ${source}`);
      }
    }
    if (tasks.some((t) => t === 'install' || t === 'check:stack')) {
      // Every toolchain-install step needs a guard on a flag that the Classifier's
      // `requires` rule forces false while the stack has no files: `code`, or `e2e`
      // for the e2e job, which needs both its own files and package.json.
      const guards = [...jobGuards, ...flagGuards(step.if)];
      if (!guards.includes('code') && !guards.includes('e2e')) {
        err('install-guard', file, `${label} installs the toolchain without a code flag guard`);
      }
    }
    if (/gh extension install/.test(run)) {
      ctx.extInstalls.push({ file, id, run, step: n });
    }
    if (/sha256sum --check/.test(run) && run.includes(LOCK_EXTENSION_SHA256)) {
      ctx.extVerifies.push({ file, id, step: n });
    }
    const pm = /\b(pnpm exec|npm exec --no --|npm exec --|npm exec)\s/.exec(run);
    if (pm && pm[1] !== ctx.pmExec) {
      err('pnpm-exec', file, `${label} runs "${pm[1]}", but this repo's package manager runs tools through "${ctx.pmExec}"`);
    }
  }
}

// On a push the flags step must give the scan the push's previous head as push_base, and only
// when it is a commit of the checkout (a push that creates the branch sends all zeros). It must
// never give it as base (SCAN_BASE): an earlier secrets task would then scan the range only.
function checkScanBase(file, label, step, err) {
  const run = String(step.run ?? '');
  if (step.env?.PUSH_BEFORE !== PUSH_BEFORE_ENV) err('secret-scan', file, `${label} must set env PUSH_BEFORE to ${PUSH_BEFORE_ENV}`);
  if (!run.includes('git cat-file -e "$PUSH_BEFORE^{commit}"') || !run.includes('push_base="$PUSH_BEFORE"')
    || !run.includes('echo "push_base=$push_base"')) {
    err('secret-scan', file, `${label} must give PUSH_BEFORE as the push_base output on a push, after git cat-file -e proves it is a commit`);
  }
  if (/(^|[^\w])base="\$PUSH_BEFORE"/m.test(run)) {
    err('secret-scan', file, `${label} must not give PUSH_BEFORE as base: a secrets task that reads only SCAN_BASE then skips its tree scan on a push`);
  }
}

// The secrets task scans the range from SCAN_BASE, else from SCAN_PUSH_BASE, stops when the range
// scan fails, and scans the whole tree when SCAN_BASE is empty: on a push, a secret that already
// sits in an unchanged file is outside the pushed range.
const SECRETS_FROM = 'from="${SCAN_BASE:-${SCAN_PUSH_BASE:-}}";';
const SECRETS_TREE = 'if [ -z "${SCAN_BASE:-}" ]; then gitleaks dir ';

function checkSecretsTask(text, err) {
  const m = text.match(/\n\[tasks\.secrets\]\n([\s\S]*?)(?=\n\[|$)/);
  if (!m) return;
  const run = m[1].split('\n').find((l) => /^run\s*=/.test(l)) ?? '';
  if (!run.includes(SECRETS_FROM) || !run.includes('|| exit; fi;') || !run.includes(SECRETS_TREE)) {
    err('secret-scan', 'mise.toml', `the secrets task must scan the range from ${SECRETS_FROM}, stop when that scan fails, and then run "${SECRETS_TREE}..."`);
  }
}

function checkLocalAction(file, label, uses, ctx, err) {
  const dir = uses.replace(/^\.\//, '').replace(/\/$/, '');
  const text = ctx.files.get(`${dir}/action.yml`) ?? ctx.files.get(`${dir}/action.yaml`);
  if (text && /^\s*(?:- )?uses:\s*(?!\.\/)\S+@/m.test(text)) {
    err('composite', file, `${label} calls local action ${uses}, which calls a remote action`);
  }
}

function checkGateParity(stack, ctx, err) {
  const g = GATE_MAP[stack];
  if (!g) return;
  const expected = new Set(Object.values(g).flat());
  const agg = aggregateTasks(stack);
  const actual = new Set();
  for (const t of ctx.ciTasks) {
    if (agg[t]) agg[t].forEach((x) => actual.add(x));
    else if (!t.startsWith('check')) actual.add(t);
  }
  const missing = [...expected].filter((t) => !actual.has(t));
  const extra = [...actual].filter((t) => !expected.has(t));
  if (missing.length || extra.length) {
    err('gate-map-parity', CI_PATH, `CI tasks differ from GATE_MAP.${stack}: missing [${missing.join(', ')}], extra [${extra.join(', ')}]`);
  }
}

// EXEC_PREFIX (PM_EXEC in render-workflows.mjs) holds the exec prefix of each package manager.
// pnpm is the default; an existing npm repo keeps npm (report section 4.1), so its tools run
// through `npm exec --no --`.

function checkMiseToml(text, err, packageManager) {
  const file = 'mise.toml';
  const prefix = EXEC_PREFIX[packageManager] ?? EXEC_PREFIX.pnpm;
  const prefixRe = new RegExp(`${prefix.replace(/[-]/g, '\\-')}\\s+$`);
  text.split('\n').forEach((line, n) => {
    if (!/^\s*run\s*=/.test(line)) return;
    for (const tool of NODE_TOOLS) {
      const re = new RegExp(`(^|[\\s"'\\[,;&|])${tool}(\\s|$|["'])`, 'g');
      for (const m of line.matchAll(re)) {
        const before = line.slice(0, m.index + m[1].length);
        if (!prefixRe.test(before)) {
          err('pnpm-exec', file, `${file}:${n + 1}: Node tool "${tool}" must run through ${prefix}`);
        }
      }
    }
  });
}

// The flags of the first `uv sync` in a run line other than --locked: the extras, groups and
// workspace members that the install task syncs. null when no run line calls uv sync; then the
// rule does not compare the flags.
function syncSelection(text) {
  const m = text.split('\n').filter((l) => /^\s*run\s*=/.test(l)).join('\n').match(/\buv sync\b([^"';&|\n]*)/);
  return m ? m[1].trim().split(/\s+/).filter((f) => f && f !== '--locked').sort().join(' ') : null;
}

// Each Python tool in a run line must follow "uv run --locked" with the same selection flags as
// the install task's uv sync: uv run alone syncs only the default groups, so a task that runs
// before install would miss a tool in another group. uv sync must pass --locked.
function checkPythonMise(text, err) {
  const file = 'mise.toml';
  const selection = syncSelection(text);
  text.split('\n').forEach((line, n) => {
    if (!/^\s*run\s*=/.test(line)) return;
    for (const tool of PYTHON_TOOLS) {
      const re = new RegExp(`(^|[\\s"'\\[,;&|])${tool}(\\s|$|["'])`, 'g');
      for (const m of line.matchAll(re)) {
        const run = /uv run --locked((?:\s+--[a-z][a-z-]*)*)\s+$/.exec(line.slice(0, m.index + m[1].length));
        if (!run) {
          err('uv-locked', file, `${file}:${n + 1}: Python tool "${tool}" must run through uv run --locked`);
        } else if (selection !== null && run[1].trim().split(/\s+/).filter(Boolean).sort().join(' ') !== selection) {
          err('uv-locked', file, `${file}:${n + 1}: uv run of "${tool}" must pass the same flags as the install task's uv sync (${selection || 'none'})`);
        }
      }
    }
    for (const m of line.matchAll(/\buv sync\b[^"';&|]*/g)) {
      if (!/\s--locked\b/.test(m[0])) err('uv-locked', file, `${file}:${n + 1}: uv sync must pass --locked`);
    }
    if (/(^|[\s"'[,;&|(])(uvx|uv\s+tool\s+run)(\s|$|["'])/.test(line)) {
      err('uv-locked', file, `${file}:${n + 1}: uvx and uv tool run fetch a tool outside uv.lock; add the tool to a dependency group and run it with uv run --locked`);
    }
  });
}

// The Rust rules of mise.toml (references/rust.md). They read the run commands of the parsed
// tasks, so a description or a comment never counts.
// Every cargo subcommand that resolves the dependency graph passes --locked (or --frozen), so it
// fails on a Cargo.lock that does not match the manifests instead of rewriting it.
const CARGO_LOCKED_SUBS = ['build', 'check', 'clippy', 'test', 'nextest', 'doc', 'fetch', 'metadata', 'deny', 'run', 'bench', 'tree'];
// These subcommands select packages and features; each one passes exactly RUST_SELECTION.
// cargo fetch takes no selection flag (cargo-fetch documentation).
const CARGO_SELECTION_SUBS = ['build', 'check', 'clippy', 'test', 'nextest', 'doc', 'deny'];
// Package and feature selection flags. cargo-deny's --exclude-dev selects no package.
const SELECTION_FLAGS = new Set(['--workspace', '--all', '-p', '--package', '--exclude', '--all-features', '--features', '-F', '--no-default-features']);
// cargo install and binstall fetch a tool outside mise.lock; update and generate-lockfile
// rewrite Cargo.lock; cargo +<toolchain> and rustup switch away from the pinned toolchain.
const CARGO_REFUSED_SUBS = ['install', 'binstall', 'update', 'generate-lockfile'];
// The aqua backend records a checksum per platform in mise.lock; the cargo: and ubi: backends
// and cargo-binstall do not.
const RUST_TOOL_KEYS = { nextest: 'aqua:nextest-rs/nextest/cargo-nextest', deny: 'aqua:EmbarkStudios/cargo-deny' };
const NEXTEST_CONFIG = '.github/ci/nextest.toml';
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

function taskCommands(doc) {
  const out = [];
  for (const [task, def] of Object.entries(doc?.tasks ?? {})) {
    const run = def?.run;
    for (const cmd of Array.isArray(run) ? run : [run]) if (typeof cmd === 'string') out.push({ task, cmd });
  }
  return out;
}

// Each cargo call in a shell command: its subcommand, its arguments before " -- " (args), the
// arguments after it (rest), and where the call starts and ends. A call ends at ;, &, | or a
// line end.
function cargoCalls(cmd) {
  const calls = [];
  for (const m of cmd.matchAll(/(^|[\s;&|(])cargo\s+/g)) {
    const start = m.index + m[1].length;
    const stop = cmd.slice(start).search(/[;&|\n]/);
    const end = stop < 0 ? cmd.length : start + stop;
    const tokens = cmd.slice(start, end).trim().split(/\s+/).slice(1);
    const dd = tokens.indexOf('--');
    calls.push({ sub: tokens[0] ?? '', args: dd < 0 ? tokens : tokens.slice(0, dd), rest: dd < 0 ? [] : tokens.slice(dd + 1), start, end });
  }
  return calls;
}

// A flag with a value, as "--name value" or "--name=value".
function hasFlag(args, name, value) {
  return args.some((t, i) => t === `${name}=${value}` || (t === name && args[i + 1] === value));
}

// Both test tasks pass the seeded nextest config and profile, pass with no tests, remove the
// old report and its copy before the run, and keep the exit status of cargo nextest.
function checkNextestCall(cmd, call, where, err) {
  const file = 'mise.toml';
  for (const [name, value] of [['--config-file', NEXTEST_CONFIG], ['--profile', 'ci-setup'], ['--no-tests', 'pass']]) {
    if (!hasFlag(call.args, name, value)) err('nextest-report', file, `${where}: cargo nextest run must pass ${name} ${value}`);
  }
  const before = cmd.slice(0, call.start);
  if (!/(^|; )j=target\/nextest\/ci-setup\/junit\.xml; r=reports\/junit-[a-z]+\.xml; rm -f "\$j" "\$r"; /.test(before)) {
    err('nextest-report', file, `${where}: the task must remove target/nextest/ci-setup/junit.xml and its copy in reports/ before cargo nextest runs, so a failed run leaves no old report`);
  }
  if (!/^\|\| s=\$\?;/.test(cmd.slice(call.end)) || !/; exit "\$s"$/.test(cmd)) {
    err('nextest-report', file, `${where}: the task must keep the exit status of cargo nextest (|| s=$? and exit "$s")`);
  }
}

function checkRustCommand(task, cmd, err) {
  const file = 'mise.toml';
  const where = `task ${task}`;
  const want = RUST_SELECTION.split(/\s+/).sort().join(' ');
  if (/(^|[\s;&|(])rustup(\s|$)/.test(cmd) || /(^|[\s;&|(])RUSTUP_TOOLCHAIN=/.test(cmd)) {
    err('cargo-refused', file, `${where}: rustup and RUSTUP_TOOLCHAIN switch away from the toolchain that mise installs`);
  }
  for (const call of cargoCalls(cmd)) {
    if (call.sub.startsWith('+') || CARGO_REFUSED_SUBS.includes(call.sub)) {
      err('cargo-refused', file, `${where}: cargo ${call.sub} is refused: it fetches a tool outside mise.lock, rewrites Cargo.lock or switches the toolchain`);
      continue;
    }
    if (CARGO_LOCKED_SUBS.includes(call.sub) && !call.args.includes('--locked') && !call.args.includes('--frozen')) {
      err('cargo-locked', file, `${where}: cargo ${call.sub} must pass --locked`);
    }
    if (CARGO_SELECTION_SUBS.includes(call.sub)) {
      const got = call.args.map((a) => a.split('=')[0]).filter((a) => SELECTION_FLAGS.has(a)).sort().join(' ');
      if (got !== want) err('cargo-selection', file, `${where}: cargo ${call.sub} must select exactly ${RUST_SELECTION}, got "${got}"`);
    }
    if (call.sub === 'clippy') {
      if (!call.args.includes('--all-targets')) err('cargo-selection', file, `${where}: cargo clippy must pass --all-targets`);
      if (!call.rest.some((t, i) => t === '-D' && call.rest[i + 1] === 'warnings')) {
        err('cargo-clippy-deny', file, `${where}: cargo clippy must end with -- -D warnings`);
      }
    }
    if (call.sub === 'nextest') checkNextestCall(cmd, call, where, err);
  }
  if (/(^|[\s/])cargo-unaudited\.mjs(\s|$)/.test(cmd)) {
    const tokens = cmd.split(/\s+/);
    if (!tokens.includes('--locked') && !tokens.includes('--frozen')) err('cargo-locked', file, `${where}: cargo-unaudited.mjs must pass --locked to cargo metadata`);
    if (!tokens.includes('--all-features')) err('cargo-selection', file, `${where}: cargo-unaudited.mjs must pass --all-features, as cargo deny does`);
  }
}

// One source of the Rust toolchain: an exact pin in [tools], or rust-toolchain.toml through
// idiomatic_version_file_enable_tools. cargo-nextest and cargo-deny come from the aqua backend
// with an exact version.
function checkRustTools(doc, err) {
  const file = 'mise.toml';
  const tools = doc?.tools ?? {};
  const idiomatic = doc?.settings?.idiomatic_version_file_enable_tools;
  const fromFile = Array.isArray(idiomatic) && idiomatic.includes('rust');
  const rust = tools.rust;
  if (rust !== undefined && fromFile) {
    err('rust-toolchain-source', file, 'mise.toml pins rust in [tools] and also reads rust-toolchain.toml; keep one source');
  } else if (rust === undefined && !fromFile) {
    err('rust-toolchain-source', file, 'mise.toml has no Rust toolchain: pin rust in [tools], or read rust-toolchain.toml (idiomatic_version_file_enable_tools = ["rust"])');
  } else if (rust !== undefined) {
    const table = rust !== null && typeof rust === 'object' && !Array.isArray(rust) ? rust : {};
    const components = typeof table.components === 'string' ? table.components.split(',').map((c) => c.trim())
      : Array.isArray(table.components) ? table.components : [];
    if (!EXACT_VERSION.test(String(table.version ?? '')) || table.profile !== 'minimal'
      || !components.includes('clippy') || !components.includes('rustfmt')) {
      err('rust-toolchain-source', file, 'rust in [tools] must be { version = "X.Y.Z", profile = "minimal", components = ["clippy", "rustfmt"] }');
    }
  }
  const wanted = Object.values(RUST_TOOL_KEYS);
  for (const key of Object.keys(tools)) {
    if (/nextest|cargo-deny/i.test(key) && !wanted.includes(key)) {
      err('rust-tool-backends', file, `[tools] "${key}": cargo-nextest and cargo-deny must come from the aqua backend (${wanted.join(', ')}), which records their checksums in mise.lock`);
    }
  }
  for (const [name, key] of Object.entries(RUST_TOOL_KEYS)) {
    const v = tools[key];
    if (typeof v !== 'string' || !EXACT_VERSION.test(v)) {
      err('rust-tool-backends', file, `[tools] "${key}" must be an exact X.Y.Z version`);
    } else if (name === 'nextest' && compareVersions(v, NEXTEST_MIN_VERSION) < 0) {
      err('rust-tool-backends', file, `[tools] "${key}" ${v} is older than ${NEXTEST_MIN_VERSION}, which the seeded junit.report-skipped setting needs`);
    }
  }
}

function checkRustMise(text, err) {
  let doc;
  try { doc = parseToml(text, { file: 'mise.toml' }); } catch (e) {
    err('mise-toml', 'mise.toml', `cannot read mise.toml: ${e.message}`);
    return;
  }
  for (const { task, cmd } of taskCommands(doc)) checkRustCommand(task, cmd, err);
  checkRustTools(doc, err);
}

export function checkInvariants({ files, discovery, options = {} }) {
  const errors = [];
  const warnings = [];
  const err = (rule, file, message) => errors.push({ rule, file, message });
  const pinning = options.pinning ?? 'lockfile';
  let stack = null;
  try { stack = effectiveShape(discovery, options).stack; } catch (e) { err('discovery', '', e.message); }
  const layout = discovery?.layout;
  const ctx = {
    files, saves: [], extInstalls: [], extVerifies: [], tasks: new Set(), ciTasks: new Set(),
    saveJob: layout === LAYOUTS.PRIVATE ? 'check' : 'lint',
    scanEnv: layout === LAYOUTS.PRIVATE ? SCAN_ENV_SOURCE.private : SCAN_ENV_SOURCE.public,
    // The mise tasks that run the secret scan: secrets, and each aggregate that includes it.
    secretTasks: new Set(['secrets', ...(stack ? Object.entries(aggregateTasks(stack)).filter(([, ts]) => ts.includes('secrets')).map(([t]) => t) : [])]),
    pmExec: EXEC_PREFIX[discovery?.facts?.package_manager] ?? EXEC_PREFIX.pnpm,
  };
  const ciOkFiles = [];

  for (const [file, text] of files) {
    if (!isWorkflowPath(file)) continue;
    if (OWNED_WORKFLOWS.includes(file) && text.split('\n')[0] !== MANAGED_HEADER) {
      err('managed-header', file, `the first line must be "${MANAGED_HEADER}"`);
    }
    if (/__[A-Z][A-Z0-9_]*__/.test(text)) err('placeholder', file, 'an unreplaced template placeholder remains');
    let doc;
    try { doc = readWorkflow(text, { file }); } catch (e) { err('parse', file, e.message); continue; }
    const on = triggers(doc);
    for (const t of FORBIDDEN_TRIGGERS) if (Object.hasOwn(on, t)) err('triggers', file, `trigger "${t}" is not allowed`);
    if (file === CI_PATH && on.pull_request && typeof on.pull_request === 'object') {
      for (const k of ['paths', 'paths-ignore', 'branches', 'branches-ignore']) {
        if (Object.hasOwn(on.pull_request, k)) err('triggers', file, `pull_request must have no ${k} filter`);
      }
    }
    if (file === CI_PATH) {
      // Without "edited" a retargeted PR keeps the ci-ok of its old base.
      const types = on.pull_request && typeof on.pull_request === 'object' ? asList(on.pull_request.types) : [];
      const missing = CI_PR_TYPES.filter((t) => !types.includes(t));
      if (missing.length) err('triggers', file, `pull_request types must include ${CI_PR_TYPES.join(', ')}; missing ${missing.join(', ')}`);
    }
    if (file === CI_PATH && on.push && discovery?.repo?.default_branch) {
      const b = asList(on.push?.branches);
      if (b.length !== 1 || b[0] !== discovery.repo.default_branch) err('triggers', file, 'push must target only the default branch');
    }
    if (Object.hasOwn(on, 'schedule')) {
      if (!SCHEDULE_ALLOWED.includes(file.split('/').pop())) err('schedule', file, 'schedule is allowed only in nightly.yml, live.yml, evals.yml and scorecard.yml');
      if (!Object.hasOwn(on, 'workflow_dispatch')) err('schedule', file, 'a scheduled workflow needs workflow_dispatch');
      for (const s of asList(on.schedule)) {
        const minute = String(s?.cron ?? '').trim().split(/\s+/)[0];
        if (!/^\d+$/.test(minute) || Number(minute) === 0) err('schedule', file, `cron "${s?.cron}" must use a fixed minute other than 0`);
      }
    }
    if (!doc.permissions || typeof doc.permissions !== 'object' || Object.keys(doc.permissions).length) {
      err('permissions', file, 'top-level permissions must be {}');
    }
    checkConcurrency(file, doc, err);
    checkUsesLines(file, text, pinning, err);
    if (/\bsecrets: inherit\b|toJSON\(secrets\)/.test(text)) err('secrets', file, 'no secrets: inherit or toJSON(secrets)');
    ctx.tasks = new Set();
    checkJobs(file, doc, ctx, err);
    if (file === CI_PATH) {
      ctx.ciTasks = ctx.tasks;
      checkCiOk(file, doc.jobs, layout === LAYOUTS.PRIVATE ? 'check' : 'classify', err);
      // The lint job reads the scan bases from the classify job's outputs.
      if (layout !== LAYOUTS.PRIVATE && doc.jobs.classify) {
        for (const [name, source] of Object.entries(CLASSIFY_OUTPUTS)) {
          if (doc.jobs.classify.outputs?.[name] !== source) err('secret-scan', file, `job "classify" must give output ${name}: ${source}`);
        }
      }
      const max = layout === LAYOUTS.PRIVATE ? 3 : 6;
      const count = Object.keys(doc.jobs).length;
      if (count > max) err('job-count', file, `ci.yml has ${count} jobs; the ${layout} layout allows at most ${max}`);
    }
    if (Object.values(doc.jobs).some((j) => j.name === CI_OK_JOB) || Object.hasOwn(doc.jobs, CI_OK_JOB)) ciOkFiles.push(file);
    if (pinning === 'sha' && /actions-lock/.test(text)) err('lock-extension', file, 'sha pinning mode must not install or run gh-actions-lock');
  }

  if (!files.has(CI_PATH)) err('files', CI_PATH, 'ci.yml was not rendered');
  if (ciOkFiles.length > 1) err('ci-ok-unique', ciOkFiles.join(', '), 'a job named ci-ok may appear in one workflow only');
  if (ctx.saves.length === 0 && files.has(CI_PATH)) warnings.push({ rule: 'cache', file: CI_PATH, message: 'no job saves the cache' });

  if (pinning === 'lockfile') {
    const want = `gh extension install ${LOCK_EXTENSION.repo} --pin ${LOCK_EXTENSION.pin}`;
    for (const x of ctx.extInstalls) {
      if (!x.run.includes(want)) err('lock-extension', x.file, `job "${x.id}" must install the extension with "${want}"`);
      if (!ctx.extVerifies.some((v) => v.file === x.file && v.id === x.id && v.step > x.step)) {
        err('lock-extension', x.file, `job "${x.id}" must check the installed extension against sha256 ${LOCK_EXTENSION_SHA256} right after the install`);
      }
    }
    for (const file of [CI_PATH, '.github/workflows/nightly.yml']) {
      if (files.has(file) && !ctx.extInstalls.some((x) => x.file === file)) {
        err('lock-extension', file, `lockfile mode: ${file} must install ${LOCK_EXTENSION.repo} before lint-workflows`);
      }
    }
  }
  if (stack && files.has(CI_PATH)) checkGateParity(stack, ctx, err);
  if (files.has('mise.toml')) checkMiseToml(files.get('mise.toml'), err, discovery?.facts?.package_manager);
  if (files.has('mise.toml')) checkSecretsTask(files.get('mise.toml'), err);
  if (stack === 'python' && files.has('mise.toml')) checkPythonMise(files.get('mise.toml'), err);
  if (stack === 'rust' && files.has('mise.toml')) checkRustMise(files.get('mise.toml'), err);
  return { errors, warnings };
}
