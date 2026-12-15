#!/usr/bin/env node
// Resolve tool and action versions with the two-week rule.
//
// Rule: pick the newest non-prerelease, non-draft, non-deprecated version whose publish time is
// at least MIN_AGE_DAYS (14) days before `now`. Exactly 14 days counts as old enough. Newer
// versions that are not old enough go under `too_new`. A key with no eligible version goes under
// `unresolved`, and the CLI exits 1.
//
// Key prefixes:
//   action:<owner>/<repo>     GitHub releases; full semver tags vX.Y.Z only; also resolves the
//                             commit sha of the tag (annotated tags are dereferenced).
//   ghrelease:<owner>/<repo>  GitHub releases of a tool; version is the tag as published.
//   ghrelease:<owner>/<repo>?tag_prefix=<prefix>
//                             The same, for a repo whose releases name several products: only a
//                             tag that starts with <prefix> counts, and the version is the rest
//                             of the tag (cargo-nextest-0.9.152 gives 0.9.152). The rest must be
//                             plain dotted numbers, so a tag such as cargo-nextest-0.9.152-b.1
//                             is skipped also when its release is not marked as a prerelease.
//   npm:<name>                https://registry.npmjs.org/<name>; versions with a hyphen suffix
//                             and deprecated versions are skipped.
//   pypi:<name>               the PyPI Simple API in JSON (PEP 691, upload times from PEP 700):
//                             https://pypi.org/simple/<name>/. A version is published at the
//                             upload time of its first file; a version whose files are all
//                             yanked counts as deprecated. Only plain dotted versions count, so
//                             a pre-release (1.0rc1), a post-release or a dev release is skipped.
//                             The entry also lists python_candidates: for each distinct
//                             requires-python value among the versions old enough, the newest
//                             such version. Render picks the newest one that admits the
//                             project's lower Python bound.
//   mise:mise                 jdx/mise releases; the version drops the leading "v" (2026.11.6).
//
// CLI:
//   node versions.mjs resolve --spec FILE [--now ISO] [--registry FILE] [--out FILE] [--json]
// `--registry FILE` replaces every network source with an offline fixture:
//   { "<key>": [{"version", "published", "sha"?, "prerelease"?, "draft"?, "deprecated"?,
//                "requires_python"?}] }
// Top-level keys that start with "_" (for example "_comment") are ignored.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MIN_AGE_DAYS, EXIT } from './lib/constants.mjs';
import { makeGh, GhError } from './lib/gh.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const NPM_REGISTRY = 'https://registry.npmjs.org';
const PYPI_SIMPLE = 'https://pypi.org/simple';
const MISE_REPO = 'jdx/mise';
const MAX_TAG_DEPTH = 5;

// An error that means the run could not reach a verdict (missing tool, no network).
export class IncompleteError extends Error {
  constructor(message) { super(message); this.name = 'IncompleteError'; this.incomplete = true; }
}

export function parseKey(key) {
  const m = /^(action|ghrelease|npm|pypi|mise):(.+)$/.exec(String(key));
  if (!m) return null;
  const [, kind, spec] = m;
  // Only ghrelease takes an option: ?tag_prefix=<prefix>.
  const opt = kind === 'ghrelease' ? /^([^?]+)\?tag_prefix=([\w.-]+)$/.exec(spec) : null;
  const name = opt ? opt[1] : spec;
  if ((kind === 'action' || kind === 'ghrelease') && !/^[\w.-]+\/[\w.-]+$/.test(name)) return null;
  if (kind === 'mise' && name !== 'mise') return null;
  if (kind === 'pypi' && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  return opt ? { kind, name, tagPrefix: opt[2] } : { kind, name };
}

// Numeric parts of a version, or null when the version is not plain dotted numbers.
export function numericParts(version) {
  const m = /^v?(\d+(?:\.\d+)*)$/.exec(version);
  return m ? m[1].split('.').map(Number) : null;
}

export function compareVersions(a, b) {
  const pa = numericParts(a);
  const pb = numericParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const ACCEPT = {
  action: (v) => /^v\d+\.\d+\.\d+$/.test(v),
  ghrelease: (v) => numericParts(v) !== null,
  npm: (v) => /^\d+\.\d+\.\d+$/.test(v),
  pypi: (v) => numericParts(v) !== null && !v.startsWith('v'),
  mise: (v) => /^\d+\.\d+\.\d+$/.test(v),
};

// The version of a candidate, or null when a tag_prefix key does not own its tag.
function normalizeVersion({ kind, tagPrefix }, version) {
  const v = String(version);
  if (tagPrefix) return v.startsWith(tagPrefix) ? v.slice(tagPrefix.length) : null;
  return kind === 'mise' ? v.replace(/^v/, '') : v;
}

// Resolve one key. `source.list(key)` returns candidates; `source.sha(key, version)` returns the
// commit sha of an action tag. Both may be async.
export async function resolveKey({ key, now, minAgeDays = MIN_AGE_DAYS, source }) {
  const parsed = parseKey(key);
  if (!parsed) return { key, entry: null, too_new: null, reason: `unknown or malformed key: ${key}` };
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) throw new Error(`invalid now: ${now}`);
  const cutoff = nowMs - minAgeDays * DAY_MS;

  let raw;
  try {
    raw = await source.list(key);
  } catch (err) {
    if (err && err.incomplete) throw err;
    return { key, entry: null, too_new: null, reason: `lookup failed: ${err.message}` };
  }
  if (!Array.isArray(raw)) {
    return { key, entry: null, too_new: null, reason: 'no versions found' };
  }

  const accept = ACCEPT[parsed.kind];
  const candidates = raw
    .filter((c) => c && !c.draft && !c.prerelease && !c.deprecated && c.published)
    .map((c) => ({ ...c, version: normalizeVersion(parsed, c.version), ms: Date.parse(c.published) }))
    .filter((c) => c.version !== null && accept(c.version) && !Number.isNaN(c.ms))
    .sort((a, b) => compareVersions(b.version, a.version));

  const chosen = candidates.find((c) => c.ms <= cutoff) || null;
  const newer = candidates.filter((c) => c.ms > cutoff && (!chosen || compareVersions(c.version, chosen.version) > 0));
  const tooNew = newer.length === 0 ? null : {
    latest: newer[0].version,
    published: newer[0].published,
    versions: newer.map((c) => c.version),
  };

  if (!chosen) {
    const reason = candidates.length === 0
      ? 'no stable version found'
      : `no version is at least ${minAgeDays} days old`;
    return { key, entry: null, too_new: tooNew, reason };
  }

  const entry = { version: chosen.version, published: chosen.published };
  if (parsed.kind === 'pypi' && candidates.some((c) => Object.hasOwn(c, 'requires_python'))) {
    // Newest first, so the first version seen for a requires-python value is its newest one.
    const newest = new Map();
    for (const c of candidates) {
      if (c.ms > cutoff) continue;
      const spec = c.requires_python ?? null;
      if (!newest.has(spec)) newest.set(spec, c.version);
    }
    entry.python_candidates = [...newest].map(([spec, version]) => ({ version, requires_python: spec }));
  }
  if (parsed.kind === 'action') {
    let sha;
    try {
      sha = chosen.sha || await source.sha(key, chosen.version);
    } catch (err) {
      if (err && err.incomplete) throw err;
      return { key, entry: null, too_new: tooNew, reason: `cannot resolve the commit of ${chosen.version}: ${err.message}` };
    }
    if (!/^[0-9a-f]{40}$/.test(sha || '')) {
      return { key, entry: null, too_new: tooNew, reason: `no commit sha for ${chosen.version}` };
    }
    entry.sha = sha;
  }
  return { key, entry, too_new: tooNew, reason: null };
}

// Resolve every key of a spec ({keys: [...]}) into the versions.json shape.
export async function resolveAll({ spec, now, source, minAgeDays = MIN_AGE_DAYS }) {
  const keys = [...new Set(Array.isArray(spec) ? spec : (spec && spec.keys) || [])].sort();
  const out = {
    schema: 1, now, min_age_days: minAgeDays,
    entries: {}, too_new: {}, unresolved: [], unresolved_reasons: {},
  };
  for (const key of keys) {
    const r = await resolveKey({ key, now, minAgeDays, source });
    if (r.entry) out.entries[key] = r.entry;
    if (r.too_new) out.too_new[key] = r.too_new;
    if (!r.entry) { out.unresolved.push(key); out.unresolved_reasons[key] = r.reason; }
  }
  return out;
}

// Offline source: the --registry fixture.
export function makeRegistrySource(registry) {
  return {
    list: (key) => (key.startsWith('_') ? undefined : registry[key]),
    sha: (key, version) => {
      const hit = (registry[key] || []).find((c) => c.version === version);
      return hit ? hit.sha : undefined;
    },
  };
}

function ghCall(gh, path, opts) {
  try {
    return gh.api('GET', path, opts);
  } catch (err) {
    if (err instanceof GhError && err.status === null && /^cannot run /.test(err.message)) {
      throw new IncompleteError(err.message);
    }
    throw err;
  }
}

function releases(gh, repo) {
  const { data } = ghCall(gh, `/repos/${repo}/releases?per_page=100`, { paginate: true });
  if (!Array.isArray(data)) throw new Error(`unexpected releases response for ${repo}`);
  return data.map((r) => ({
    version: r.tag_name, published: r.published_at, prerelease: Boolean(r.prerelease), draft: Boolean(r.draft),
  }));
}

// Commit sha of a tag. An annotated tag points at a tag object; follow it to the commit.
export function tagCommit(gh, repo, tag) {
  const { data: ref } = ghCall(gh, `/repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`);
  let obj = ref && ref.object;
  for (let depth = 0; obj && obj.type === 'tag'; depth += 1) {
    if (depth >= MAX_TAG_DEPTH) throw new Error(`tag ${tag} nests more than ${MAX_TAG_DEPTH} tag objects`);
    const { data: tagObj } = ghCall(gh, `/repos/${repo}/git/tags/${obj.sha}`);
    obj = tagObj && tagObj.object;
  }
  if (!obj || obj.type !== 'commit') throw new Error(`tag ${tag} does not point at a commit`);
  return obj.sha;
}

// The proxy variables that Node reads with NODE_USE_ENV_PROXY=1, and the ones it never reads.
const NODE_PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
const OTHER_PROXY_VARS = ['ALL_PROXY', 'all_proxy'];

// The advice for a failed fetch, or ''. Node's fetch ignores the proxy variables unless the
// process starts with NODE_USE_ENV_PROXY=1 (Node 24 or later), and then it reads only
// HTTP_PROXY and HTTPS_PROXY.
export function proxyHint(env = process.env) {
  const set = (vars) => vars.some((v) => env[v]);
  if (set(NODE_PROXY_VARS)) {
    if (env.NODE_USE_ENV_PROXY === '1') return '';
    return ' Node\'s fetch ignores the proxy variables (HTTPS_PROXY and the others):'
      + ' run the same command with NODE_USE_ENV_PROXY=1 (Node 24 or later).';
  }
  if (set(OTHER_PROXY_VARS)) {
    return ' Node\'s fetch does not read ALL_PROXY: run the same command with HTTPS_PROXY set to'
      + ' the proxy URL and NODE_USE_ENV_PROXY=1 (Node 24 or later).';
  }
  return '';
}

async function npmVersions(fetchImpl, name, env) {
  const url = `${NPM_REGISTRY}/${name.replace('/', '%2F')}`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/json' } });
  } catch (err) {
    throw new IncompleteError(`cannot reach ${url}: ${err.message}.${proxyHint(env)}`);
  }
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  const doc = await res.json();
  const time = doc.time || {};
  const versions = doc.versions || {};
  return Object.keys(versions).map((v) => ({
    version: v,
    published: time[v],
    deprecated: Boolean(versions[v] && versions[v].deprecated),
    prerelease: v.includes('-'),
  }));
}

// The version in a distribution file name: the second dash-separated part of a wheel
// (name-version-...-platform.whl), the part after the last dash of an sdist (name-version.tar.gz).
export function pypiFileVersion(filename) {
  const name = String(filename);
  if (name.endsWith('.whl')) return name.split('-')[1] ?? null;
  const m = /^(.+)-([^-]+)\.(tar\.gz|zip|tar\.bz2|tgz)$/.exec(name);
  return m ? m[2] : null;
}

// Candidates from a PEP 691 JSON page: one per version in `versions`, published at the earliest
// upload-time of its files. A version with no file, or with every file yanked, is skipped or
// marked deprecated. requires_python is the requires-python value of its first file that is not
// yanked and has one (PEP 691 gives it per file), else null.
export function pypiCandidates(doc) {
  const files = Array.isArray(doc && doc.files) ? doc.files : [];
  const byVersion = new Map();
  for (const f of files) {
    const v = pypiFileVersion(f && f.filename);
    if (!v) continue;
    if (!byVersion.has(v)) byVersion.set(v, []);
    byVersion.get(v).push(f);
  }
  const versions = Array.isArray(doc && doc.versions) ? doc.versions : [...byVersion.keys()];
  return versions.filter((v) => byVersion.has(v)).map((v) => {
    const list = byVersion.get(v);
    const times = list.map((f) => f['upload-time']).filter(Boolean).sort();
    const rp = list.find((f) => !f.yanked && typeof f['requires-python'] === 'string' && f['requires-python'].trim());
    return {
      version: v, published: times[0], deprecated: list.every((f) => Boolean(f.yanked)),
      requires_python: rp ? rp['requires-python'].trim() : null,
    };
  });
}

async function pypiVersions(fetchImpl, name, env) {
  const url = `${PYPI_SIMPLE}/${encodeURIComponent(name.toLowerCase())}/`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/vnd.pypi.simple.v1+json' } });
  } catch (err) {
    throw new IncompleteError(`cannot reach ${url}: ${err.message}.${proxyHint(env)}`);
  }
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return pypiCandidates(await res.json());
}

// Network source: gh for GitHub releases and tags, fetch for npm and PyPI.
export function makeNetworkSource({ gh = makeGh(), fetchImpl = globalThis.fetch, env = process.env } = {}) {
  return {
    list(key) {
      const { kind, name } = parseKey(key);
      if (kind === 'npm') return npmVersions(fetchImpl, name, env);
      if (kind === 'pypi') return pypiVersions(fetchImpl, name, env);
      return releases(gh, kind === 'mise' ? MISE_REPO : name);
    },
    sha(key, version) {
      return tagCommit(gh, parseKey(key).name, version);
    },
  };
}

const USAGE = 'usage: versions.mjs resolve --spec FILE [--now ISO] [--registry FILE] [--out FILE] [--json]';

export function parseArgs(argv) {
  const opts = { cmd: argv[0], json: false };
  const valued = { '--spec': 'spec', '--now': 'now', '--registry': 'registry', '--out': 'out' };
  for (let i = argv[0] && argv[0].startsWith('-') ? 0 : 1; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (valued[a] && i + 1 < argv.length) { opts[valued[a]] = argv[i + 1]; i += 1; }
    else throw new Error(`unknown or incomplete argument: ${a}`);
  }
  return opts;
}

function readJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (err) {
    throw new Error(`cannot read ${label} ${path}: ${err.message}`);
  }
}

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, source } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { stderr.write(`${err.message}\n${USAGE}\n`); return EXIT.INCOMPLETE; }
  if (opts.help) { stderr.write(`${USAGE}\n`); return EXIT.OK; }
  if (opts.cmd !== 'resolve' || !opts.spec) { stderr.write(`${USAGE}\n`); return EXIT.INCOMPLETE; }
  const now = opts.now || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (Number.isNaN(Date.parse(now))) { stderr.write(`invalid --now: ${now}\n`); return EXIT.INCOMPLETE; }

  let result;
  try {
    const spec = readJson(opts.spec, 'spec');
    const src = source || (opts.registry ? makeRegistrySource(readJson(opts.registry, 'registry')) : makeNetworkSource());
    result = await resolveAll({ spec, now, source: src });
  } catch (err) {
    stderr.write(`versions: ${err.message}\n`);
    return EXIT.INCOMPLETE;
  }

  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (opts.out) writeFileSync(opts.out, text);
  if (opts.json || !opts.out) stdout.write(text);
  const n = Object.keys(result.entries).length;
  stderr.write(`versions: resolved ${n} of ${n + result.unresolved.length} keys at ${now}.\n`);
  for (const [key, t] of Object.entries(result.too_new)) {
    stderr.write(`versions: ${key}: ${t.latest} (${t.published}) is newer but under ${result.min_age_days} days old.\n`);
  }
  for (const key of result.unresolved) {
    stderr.write(`versions: ${key} is unresolved: ${result.unresolved_reasons[key]}\n`);
  }
  return result.unresolved.length > 0 ? EXIT.FAIL : EXIT.OK;
}

// Compare real paths: the skill often runs through a symlinked skills directory.
function isMain() {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
