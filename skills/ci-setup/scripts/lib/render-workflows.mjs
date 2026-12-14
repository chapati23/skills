// Render the ci-setup workflow files (.github/workflows/ci.yml and nightly.yml) from the
// templates under ci-setup/assets/templates/workflows/. Contract: build contract 4.4.
//
// Template rules:
// - A placeholder is an `__UPPER_SNAKE__` token.
// - A line that holds only a placeholder whose value is an array is a block placeholder:
//   each array line replaces it, prefixed with the placeholder's indentation. An empty
//   array removes the line.
// - Every other placeholder is replaced inline with a string value.
// - An unknown or unreplaced placeholder throws.

import { readFileSync } from 'node:fs';
import {
  CI_OK_JOB, FLAGS, GATE_MAP, JOBS, LAYOUTS, LOCK_EXTENSION, LOCK_EXTENSION_SHA256, MANAGED_HEADER,
  TIMEOUTS,
} from './constants.mjs';

const TEMPLATE_DIR = new URL('../../assets/templates/workflows/', import.meta.url);

// Runner labels (report sections 2.4 and 7.7). Heavy jobs pin an explicit label.
export const RUNNERS = { light: 'ubuntu-slim', heavy: 'ubuntu-24.04', ciOk: 'ubuntu-latest' };
// Off-the-hour minute (report section 7.6).
export const NIGHTLY_CRON = '17 3 * * *';
// Nightly timeouts. TIMEOUTS in constants has no entry for the nightly-only job ids.
export const NIGHTLY_TIMEOUTS = { e2e: 30, audit: 10, 'lint-workflows': 10 };

export const CI_PATH = '.github/workflows/ci.yml';
export const NIGHTLY_PATH = '.github/workflows/nightly.yml';

// Shape registry. A new shape adds one entry here plus its job fragments. `ownJobs` lists
// the job ids whose template is per stack (jobs/<id>-<stack>.yml); every other job shares one.
// `cachePrune` names a step template that runs before the cache save.
const SHAPE_REGISTRY = {
  typescript: {
    // Per package manager: the dependency store to cache and the lockfile that keys it.
    cachePaths: { pnpm: ['~/.local/share/mise', '~/.local/share/pnpm/store'], npm: ['~/.local/share/mise', '~/.npm'] },
    cacheFiles: { pnpm: ['mise.toml', 'mise.lock', 'pnpm-lock.yaml'], npm: ['mise.toml', 'mise.lock', 'package-lock.json'] },
    actions: ['actions/checkout', 'actions/cache', 'jdx/mise-action', 'actions/upload-artifact'],
    nightly: ['e2e', 'audit', 'lint-workflows'],
  },
  'docs-repo': {
    cachePaths: ['~/.local/share/mise'],
    cacheFiles: ['mise.toml', 'mise.lock'],
    actions: ['actions/checkout', 'actions/cache', 'jdx/mise-action'],
    nightly: [],
  },
  // mise installs uv like every other tool. The uv cache (~/.cache/uv on Linux) follows the
  // rules of every cache here: restore in each job, save only from one job on a push to the
  // default branch, keyed by uv.lock, and pruned with uv cache prune --ci before the save.
  python: {
    cachePaths: ['~/.local/share/mise', '~/.cache/uv'],
    cacheFiles: ['mise.toml', 'mise.lock', 'uv.lock'],
    actions: ['actions/checkout', 'actions/cache', 'jdx/mise-action'],
    nightly: ['audit', 'lint-workflows'],
    ownJobs: ['test'],
    cachePrune: 'cache-prune-uv',
  },
  // mise installs Rust with rustup, and cargo-nextest and cargo-deny with the aqua backend. The
  // cache holds the mise data and the cargo registry and git database (the Cargo book's CI cache
  // list, without registry/src, which cargo unpacks again from registry/cache). It holds neither
  // target/ nor ~/.rustup: after a restore, mise install checks that rustup has the toolchain
  // and its components and installs it when not (MISE_RUST_MIN_VERSION in render-files.mjs).
  // The key hashes rust-toolchain.toml too: option B of the toolchain
  // reads the Rust version from that file. A Rust cache action such as Swatinem/rust-cache is not
  // used: by default its post step saves the cache in each job that uses it, which breaks the rule of
  // one saving job.
  rust: {
    cachePaths: ['~/.local/share/mise', '~/.cargo/registry/index', '~/.cargo/registry/cache', '~/.cargo/git/db'],
    cacheFiles: ['mise.toml', 'mise.lock', 'Cargo.lock', 'rust-toolchain.toml'],
    actions: ['actions/checkout', 'actions/cache', 'jdx/mise-action'],
    nightly: ['audit', 'lint-workflows'],
    ownJobs: ['test'],
  },
};

// A pull_request "edited" event that does not change the base branch: a title or body edit.
// GitHub sends `changes.base` only when the base branch changes. On such an edit the flags job
// skips (so every job that needs it skips), the run gets its own concurrency group (so it cancels
// nothing), and ci-ok runs under TEXT_EDIT_CHECK instead of "ci-ok", so the edit posts no new
// result for the required check. ci-ok runs rather than skips: GitHub reports a skipped job as
// a success and does not evaluate the name of a skipped job (references/validation.md).
export const PR_TEXT_EDIT = "(github.event.action == 'edited' && !github.event.changes.base)";
export const TEXT_EDIT_CHECK = 'no CI run (title or body edit)';

// Change flag per job id. A job is skippable in ci-ok only when it maps to a flag.
const JOB_FLAG = { test: 'code', e2e: 'e2e', workflows: 'workflows' };

// The exec prefix of each package manager, as mise.toml uses it (render-files.mjs). The e2e
// browser install runs through it, so an npm repo never calls pnpm.
// `--no` refuses to download a package that the lockfile does not install.
export const PM_EXEC = { pnpm: 'pnpm exec', npm: 'npm exec --no --' };

// The package manager a repo keeps; pnpm is the default.
function packageManager(discovery) {
  return Object.hasOwn(PM_EXEC, discovery.facts?.package_manager ?? '') ? discovery.facts.package_manager : 'pnpm';
}

// A cache field is one list for every package manager or a map keyed by package manager.
function byPm(field, pm) {
  return Array.isArray(field) ? field : field[pm];
}

const NIGHTLY_TEMPLATE = { e2e: 'nightly-e2e', audit: 'nightly-audit', 'lint-workflows': 'nightly-lint-workflows' };

const templateCache = new Map();
function loadTemplate(name) {
  if (!templateCache.has(name)) {
    templateCache.set(name, readFileSync(new URL(`${name}.yml`, TEMPLATE_DIR), 'utf8'));
  }
  return templateCache.get(name);
}

const TOKEN_G = /__([A-Z][A-Z0-9_]*)__/g;

export function fillTemplate(text, values, name = 'template') {
  const out = [];
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const block = line.match(/^(\s*)__([A-Z][A-Z0-9_]*)__\s*$/);
    if (block && Array.isArray(values[block[2]])) {
      for (const l of values[block[2]]) out.push(l === '' ? '' : block[1] + l);
      continue;
    }
    out.push(line.replace(TOKEN_G, (tok, key) => {
      if (!Object.hasOwn(values, key)) throw new Error(`${name}: unknown placeholder ${tok}`);
      const v = values[key];
      if (typeof v !== 'string' && typeof v !== 'number') {
        throw new Error(`${name}: placeholder ${tok} needs a string value here`);
      }
      return String(v);
    }));
  }
  const text2 = out.join('\n') + '\n';
  const left = text2.match(/__[A-Z][A-Z0-9_]*__/);
  if (left) throw new Error(`${name}: unreplaced placeholder ${left[0]}`);
  return text2;
}

function lines(text) {
  return text.replace(/\n$/, '').split('\n');
}

// The Declared stacks that build code. Two of them in one repo are polyglot.
const CODE_STACKS = ['typescript', 'python', 'rust'];

// The stack the jobs are built for. An empty repo uses its Declared stack.
export function effectiveShape(discovery, options = {}) {
  if (!discovery || typeof discovery !== 'object') throw new Error('renderWorkflows: discovery is required');
  if (discovery.supported === false) {
    throw new Error(`renderWorkflows: shape "${discovery.shape}" is not supported: ${discovery.unsupported_reason ?? 'no reason given'}`);
  }
  const shape = discovery.shape;
  if (shape !== 'empty') {
    if (!SHAPE_REGISTRY[shape]) throw new Error(`renderWorkflows: no workflow templates for shape "${shape}"`);
    return { stack: shape, declared: false };
  }
  const declared = (options.declared_stack?.length ? options.declared_stack : discovery.declared_stack) ?? [];
  if (!declared.length) throw new Error('renderWorkflows: an empty repo needs a Declared stack (typescript, python, rust or docs)');
  const bad = declared.filter((d) => !['typescript', 'python', 'rust', 'docs', 'docs-repo'].includes(d));
  if (bad.length) throw new Error(`renderWorkflows: Declared stack "${bad.join(',')}" is not supported`);
  const code = CODE_STACKS.filter((s) => declared.includes(s));
  if (code.length > 1) {
    throw new Error(`renderWorkflows: Declared stack "${code.join(',')}" is not supported (polyglot)`);
  }
  const stack = code[0] ?? 'docs-repo';
  return { stack, declared: true };
}

function layoutOf(discovery) {
  const layout = discovery.layout;
  if (!Object.values(LAYOUTS).includes(layout)) throw new Error(`renderWorkflows: unknown layout "${layout}"`);
  return layout;
}

export function requiredKeys({ discovery }) {
  const { stack } = effectiveShape(discovery);
  return [...SHAPE_REGISTRY[stack].actions.map((a) => `action:${a}`), 'mise:mise'];
}

function entryFor(versions, key) {
  const entries = versions?.entries ?? versions;
  const e = entries?.[key];
  if (!e || typeof e.version !== 'string') throw new Error(`renderWorkflows: versions has no entry for "${key}"`);
  return e;
}

function usesRef(versions, pinning, repo, subpath = '') {
  const e = entryFor(versions, `action:${repo}`);
  if (!/^v\d+\.\d+\.\d+$/.test(e.version)) {
    throw new Error(`renderWorkflows: "action:${repo}" version "${e.version}" is not a full semver tag vX.Y.Z`);
  }
  if (pinning === 'lockfile') return `${repo}${subpath}@${e.version}`;
  if (!/^[0-9a-f]{40}$/.test(e.sha ?? '')) {
    throw new Error(`renderWorkflows: "action:${repo}" needs a 40-hex sha in sha pinning mode`);
  }
  return `${repo}${subpath}@${e.sha} # ${e.version}`;
}

function miseVersion(versions) {
  const v = entryFor(versions, 'mise:mise').version.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`renderWorkflows: mise version "${v}" is not X.Y.Z`);
  return v;
}

function buildValues({ stack, layout, versions, pinning, discovery }) {
  const reg = SHAPE_REGISTRY[stack];
  const branch = discovery.repo?.default_branch;
  if (typeof branch !== 'string' || !/^[A-Za-z0-9._\/-]+$/.test(branch)) {
    throw new Error(`renderWorkflows: discovery.repo.default_branch is missing or unsafe: ${JSON.stringify(branch)}`);
  }
  const lock = pinning === 'lockfile';
  const pm = packageManager(discovery);
  const cacheFiles = byPm(reg.cacheFiles, pm);
  const v = {
    MANAGED_HEADER,
    DEFAULT_BRANCH: branch,
    PM_EXEC: PM_EXEC[pm],
    NIGHTLY_CRON,
    RUNNER_LIGHT: RUNNERS.light,
    RUNNER_HEAVY: RUNNERS.heavy,
    RUNNER_CI_OK: RUNNERS.ciOk,
    FLAGS_JOB: layout === LAYOUTS.PUBLIC ? 'classify' : 'check',
    PR_TEXT_EDIT,
    TEXT_EDIT_CHECK,
    USES_CHECKOUT: usesRef(versions, pinning, 'actions/checkout'),
    USES_CACHE_RESTORE: usesRef(versions, pinning, 'actions/cache', '/restore'),
    USES_CACHE_SAVE: usesRef(versions, pinning, 'actions/cache', '/save'),
    USES_MISE_ACTION: usesRef(versions, pinning, 'jdx/mise-action'),
    MISE_VERSION: miseVersion(versions),
    CACHE_PATHS: byPm(reg.cachePaths, pm),
    CACHE_KEY: `deps-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles(${cacheFiles.map((f) => `'${f}'`).join(', ')}) }}`,
    CACHE_PREFIX: 'deps-${{ runner.os }}-${{ runner.arch }}-',
    LOCK_EXTENSION_REPO: LOCK_EXTENSION.repo,
    LOCK_EXTENSION_PIN: LOCK_EXTENSION.pin,
    LOCK_EXTENSION_SHA256: LOCK_EXTENSION_SHA256,
    JOB_ENV: lock ? ['env:', '  GH_TOKEN: ${{ github.token }}'] : [],
  };
  for (const [id, minutes] of Object.entries(TIMEOUTS)) v[`TIMEOUT_${id.replace(/-/g, '_').toUpperCase()}`] = String(minutes);
  v.TIMEOUT_AUDIT = String(NIGHTLY_TIMEOUTS.audit);
  if (reg.actions.includes('actions/upload-artifact')) {
    v.USES_UPLOAD_ARTIFACT = usesRef(versions, pinning, 'actions/upload-artifact');
  }
  const step = (name) => lines(fillTemplate(loadTemplate(`steps/${name}`), v, `steps/${name}.yml`));
  v.STEP_CHECKOUT = step('checkout');
  v.STEP_CHECKOUT_FULL = step('checkout-full');
  v.STEP_CACHE_RESTORE = step('cache-restore');
  v.STEP_CACHE_SAVE = [...(reg.cachePrune ? step(reg.cachePrune) : []), ...step('cache-save')];
  v.STEP_MISE = step('mise');
  v.STEP_FLAGS = step('classify-flags');
  v.STEP_FLAGS_ALL = step('flags-all');
  v.STEP_LOCK_EXTENSION = lock ? step('lock-extension') : [];
  v.STEP_UPLOAD_REPORT = v.USES_UPLOAD_ARTIFACT ? step('upload-report') : [];
  return v;
}

function jobTemplateName(stack, id) {
  if (id === 'lint' || id === 'check' || SHAPE_REGISTRY[stack].ownJobs?.includes(id)) return `jobs/${id}-${stack}`;
  return `jobs/${id}`;
}

function flagMapText(map) {
  const parts = Object.entries(map).map(([k, f]) => `"${k}": "${f}"`);
  return `{${parts.join(', ')}}`;
}

function renderJobs(ids, templateOf, values) {
  const out = [];
  ids.forEach((id, n) => {
    if (n > 0) out.push('');
    const name = templateOf(id);
    out.push(...lines(fillTemplate(loadTemplate(name), values, `${name}.yml`)));
  });
  return out;
}

// Which jobs start a runner for one event (report section 2.6).
function countRuns(list, trueFlags) {
  return list.filter((j) => j.flag === null || trueFlags.has(j.flag)).length;
}

export function renderWorkflows({ discovery, versions, options = {} }) {
  const pinning = options.pinning ?? 'lockfile';
  if (!['lockfile', 'sha'].includes(pinning)) throw new Error(`renderWorkflows: unknown pinning mode "${pinning}"`);
  const { stack, declared } = effectiveShape(discovery, options);
  const layout = layoutOf(discovery);
  const ids = JOBS[stack]?.[layout];
  if (!ids) throw new Error(`renderWorkflows: no job list for ${stack} ${layout}`);
  const values = buildValues({ stack, layout, versions, pinning, discovery });

  const others = ids.filter((id) => id !== CI_OK_JOB);
  const flagMap = Object.fromEntries(others.filter((id) => JOB_FLAG[id]).map((id) => [id, JOB_FLAG[id]]));
  values.CI_OK_NEEDS = `[${others.join(', ')}]`;
  values.FLAG_MAP = flagMapText(flagMap);

  const files = new Map();
  const ciJobs = renderJobs(ids, (id) => jobTemplateName(stack, id), values);
  files.set(CI_PATH, fillTemplate(loadTemplate('header-ci'), { ...values, JOBS: ciJobs }, 'header-ci.yml'));

  const nightlyIds = SHAPE_REGISTRY[stack].nightly;
  if (nightlyIds.length) {
    const nJobs = renderJobs(nightlyIds, (id) => `jobs/${NIGHTLY_TEMPLATE[id]}`, values);
    files.set(NIGHTLY_PATH, fillTemplate(loadTemplate('header-nightly'), { ...values, JOBS: nJobs }, 'header-nightly.yml'));
  }

  const flagsJob = values.FLAGS_JOB;
  const list = ids.map((id) => {
    const flag = JOB_FLAG[id] ?? null;
    let needs = [];
    if (id === CI_OK_JOB) needs = others;
    else if (id !== flagsJob) needs = [flagsJob];
    return { id, workflow: CI_PATH, needs, flag, skippable: flag !== null };
  });
  for (const id of nightlyIds) list.push({ id, workflow: NIGHTLY_PATH, needs: [], flag: null, skippable: false });

  // Flags the Classifier's `requires` rule forces false: no stack files yet (empty repo with
  // a Declared stack), or no Playwright detected: the e2e job runs Playwright only, so another
  // e2e tool (Cypress) leaves the flag off and the e2e job unproven.
  const forcedOff = new Set();
  const hasE2e = !declared && discovery.facts?.e2e === 'playwright';
  if (declared) ['code', 'e2e', 'deps'].forEach((f) => forcedOff.add(f));
  if (!hasE2e) forcedOff.add('e2e');
  const on = (flags) => new Set(flags.filter((f) => !forcedOff.has(f)));
  const ciList = list.filter((j) => j.workflow === CI_PATH);
  const per_event = {
    docs_only: countRuns(ciList, on(['docs'])),
    source: countRuns(ciList, on(['code', 'e2e'])),
    push: countRuns(ciList, on(FLAGS)),
    // A title or body edit starts ci-ok only; every other job skips with the flags job.
    text_edit: ciList.filter((j) => j.id === CI_OK_JOB).length,
    nightly: nightlyIds.length,
  };
  const unproven = ciList.filter((j) => j.flag && ['code', 'e2e'].includes(j.flag) && forcedOff.has(j.flag)).map((j) => j.id);

  const forced_off_flags = FLAGS.filter((f) => forcedOff.has(f));
  return { files, jobs: { layout, shape: discovery.shape, stack, list, per_event, unproven, forced_off_flags } };
}

// Exposed for invariants: the mise tasks each aggregate expands to (contract section 9).
export function aggregateTasks(stack) {
  const g = GATE_MAP[stack];
  return {
    'check:base': [...g.always, ...(g.workflows ?? [])],
    'check:stack': [...(g.code ?? [])],
  };
}
