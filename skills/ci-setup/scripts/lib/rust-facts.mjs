// Rust facts and support rules for discover.mjs (references/rust.md). Both read text only and
// call no cargo. Terms follow ci-setup/CONTEXT.md.

import { posix } from 'node:path';
import { readText, runGit, GIT_TIMEOUT_MS } from './signals.mjs';
import { parseToml } from './toml-lite.mjs';

// The only build target of the CI runner (ubuntu-24.04 on x86_64).
export const RUST_HOST_TARGET = 'x86_64-unknown-linux-gnu';
// crates.io as Cargo.lock records it (the git index, or the sparse index of Cargo 1.68+).
const CRATES_IO = ['registry+https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io/'];
// The first stable Rust release that knows each edition.
export const EDITION_FLOOR = { 2015: '1.0.0', 2018: '1.31.0', 2021: '1.56.0', 2024: '1.85.0' };
// cargo-deny finds a config at each of these paths without --config.
export const DENY_CONFIGS = ['deny.toml', '.deny.toml', '.cargo/deny.toml', '.config/deny.toml'];
const AUDIT_CONFIGS = ['audit.toml', '.cargo/audit.toml'];
const DEP_TABLES = ['dependencies', 'dev-dependencies', 'build-dependencies'];
// The [lib] crate types that cargo test --doc tests. A lib target with only other types (cdylib,
// staticlib, dylib) gets "doc tests are not supported", and with no other lib in the selection
// cargo exits 101 ("no library targets found"). Runs of cargo 1.100.1.
const DOCTEST_CRATE_TYPES = ['lib', 'rlib', 'proc-macro'];

const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const baseName = (f) => f.slice(f.lastIndexOf('/') + 1);
const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.');
const under = (dir, rel) => (dir === '.' ? rel : `${dir}/${rel}`);

// [major, minor, patch] of a Rust version such as 1.85 or 1.85.0, or null.
export function rustVersionParts(v) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])] : null;
}

// Compares two versions; a missing patch counts as 0.
export function compareRust(a, b) {
  const pa = rustVersionParts(a);
  const pb = rustVersionParts(b);
  for (let k = 0; k < 3; k += 1) {
    const d = (pa[k] ?? 0) - (pb[k] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const maxVersion = (list) => list.filter((v) => rustVersionParts(v)).sort(compareRust).at(-1) ?? null;

// A member path from a members or exclude entry: no leading ./ and no trailing /.
const normEntry = (p) => posix.normalize(String(p)).replace(/^\.\/+/, '').replace(/\/+$/, '') || '.';

// Cargo expands members with the glob crate, one path component at a time: * and ? stay
// inside one component.
function memberGlob(pattern) {
  let re = '';
  for (let k = 0; k < pattern.length; k += 1) {
    const c = pattern[k];
    if (c === '*' && pattern[k + 1] === '*') { re += '.*'; k += 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^$()|{}[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// The directories of the workspace members that [workspace] lists, without the root.
export function expandMembers(files, members = [], exclude = []) {
  const manifestDirs = files.filter((f) => baseName(f) === 'Cargo.toml').map(dirOf);
  const out = new Set();
  for (const raw of members) {
    if (typeof raw !== 'string') continue;
    const p = normEntry(raw);
    const re = /[*?]/.test(p) ? memberGlob(p) : null;
    for (const d of manifestDirs) if (re ? re.test(d) : d === p) out.add(d);
  }
  const ex = exclude.filter((e) => typeof e === 'string').map(normEntry);
  return [...out].filter((d) => d !== '.' && !ex.some((e) => d === e || d.startsWith(`${e}/`))).sort();
}

// A value that may be inherited: "x", or { workspace = true } read from [workspace.package].
function inherited(value, wsPackage, key) {
  if (typeof value === 'string') return value;
  if (isTable(value) && value.workspace === true && isTable(wsPackage)) {
    const v = wsPackage[key];
    return typeof v === 'string' ? v : null;
  }
  return null;
}

// Every dependency table of a manifest: the three kinds, per target, and (in the root) the
// workspace dependencies, [patch.<source>] and [replace].
function dependencyTables(toml) {
  const tables = DEP_TABLES.map((t) => toml[t]);
  if (isTable(toml.target)) {
    for (const spec of Object.values(toml.target)) if (isTable(spec)) tables.push(...DEP_TABLES.map((t) => spec[t]));
  }
  if (isTable(toml.workspace)) tables.push(toml.workspace.dependencies);
  if (isTable(toml.patch)) tables.push(...Object.values(toml.patch));
  tables.push(toml.replace);
  return tables.filter(isTable);
}

// Registry and path facts of one manifest. A path resolves against the manifest's directory.
function dependencyFacts(dir, toml) {
  const registries = [];
  const outside = [];
  for (const table of dependencyTables(toml)) {
    for (const [name, spec] of Object.entries(table)) {
      if (!isTable(spec)) continue;
      for (const k of ['registry', 'registry-index']) {
        if (typeof spec[k] === 'string') registries.push({ manifest: under(dir, 'Cargo.toml'), dependency: name, [k]: spec[k] });
      }
      if (typeof spec.path === 'string') {
        const target = spec.path.startsWith('/') ? spec.path : posix.normalize(posix.join(dir, spec.path));
        if (target.startsWith('/') || target === '..' || target.startsWith('../')) {
          outside.push({ manifest: under(dir, 'Cargo.toml'), dependency: name, path: spec.path });
        }
      }
    }
  }
  return { registries, outside };
}

// Does the package have a lib target that cargo test --doc can test? A [lib] table (its path
// may differ from src/lib.rs), or src/lib.rs unless autolib is off; and a crate type from
// DOCTEST_CRATE_TYPES, which a missing crate-type and proc-macro = true give.
function doctestLib(files, dir, toml, pkg) {
  const lib = isTable(toml.lib) ? toml.lib : null;
  if (!lib && (pkg.autolib === false || !files.includes(under(dir, 'src/lib.rs')))) return false;
  if (!lib) return true;
  if (lib['proc-macro'] === true || lib.proc_macro === true) return true;
  const types = lib['crate-type'] ?? lib.crate_type;
  return !Array.isArray(types) || types.some((t) => DOCTEST_CRATE_TYPES.includes(t));
}

function memberFacts(files, dir, toml, wsPackage) {
  const pkg = isTable(toml.package) ? toml.package : {};
  const tests = Array.isArray(toml.test) ? toml.test.filter(isTable) : [];
  const edition = inherited(pkg.edition, wsPackage, 'edition');
  return {
    path: dir,
    name: typeof pkg.name === 'string' ? pkg.name : null,
    // A lib target that cargo test --doc can test (doctestLib).
    lib: doctestLib(files, dir, toml, pkg),
    // Does cargo build tests/*.rs as test targets? Yes, unless autotests = false. In the 2015
    // edition (also when no edition is set), one [[test]] table turns that discovery off.
    autotests: typeof pkg.autotests === 'boolean' ? pkg.autotests : !(tests.length > 0 && (edition === null || edition === '2015')),
    features: isTable(toml.features) && Object.keys(toml.features).length > 0,
    // [[test]] targets with harness = false: nextest lists their tests with --list.
    custom_harness: tests.filter((t) => t.harness === false).map((t) => String(t.name ?? t.path ?? '')),
    edition,
    rust_version: inherited(pkg['rust-version'], wsPackage, 'rust-version'),
  };
}

// Is Cargo.lock committed? In a git work tree: tracked, and whether an ignore rule names it.
// Outside one (fixture directories), only its presence counts: tracked and ignored are null.
function lockfileFacts(root, files, git) {
  const present = files.includes('Cargo.lock');
  if (!git) return { present, tracked: present ? null : false, ignored: null };
  const tracked = (runGit(root, ['ls-files', '--cached', '--', 'Cargo.lock'], GIT_TIMEOUT_MS) ?? '').trim() === 'Cargo.lock';
  // check-ignore exits 0 when a rule matches; --no-index also reports a tracked file.
  const ignored = runGit(root, ['check-ignore', '-q', '--no-index', '--', 'Cargo.lock'], GIT_TIMEOUT_MS) !== null;
  return { present: present || readText(root, 'Cargo.lock') !== null, tracked, ignored };
}

function lockSources(lock) {
  const packages = Array.isArray(lock?.package) ? lock.package.filter(isTable) : [];
  const names = (list) => [...new Set(list.map((p) => String(p.name)))].sort();
  const src = (p) => (typeof p.source === 'string' ? p.source : '');
  return {
    git: names(packages.filter((p) => src(p).startsWith('git+'))),
    registries: [...new Set(packages.map(src).filter((s) => /^(registry|sparse)\+/.test(s) && !CRATES_IO.includes(s)))].sort(),
    sys: names(packages.filter((p) => /-sys$/.test(String(p.name)))),
  };
}

// The root .cargo config. Cargo reads .cargo/config when both files exist.
function cargoConfigFacts(files, read) {
  const file = ['.cargo/config', '.cargo/config.toml'].find((f) => files.includes(f)) ?? null;
  if (!file) return null;
  const c = read(file) ?? {};
  const build = isTable(c.build) ? c.build : {};
  const targetFlags = isTable(c.target) && Object.values(c.target).some((t) => isTable(t) && 'rustflags' in t);
  return {
    file,
    build_target: build.target ?? null,
    target_dir: typeof build['target-dir'] === 'string' ? build['target-dir'] : null,
    rustflags: 'rustflags' in build || 'rustdocflags' in build || targetFlags,
    warnings: typeof build.warnings === 'string' ? build.warnings : null,
    sources: isTable(c.source) ? Object.keys(c.source).sort() : [],
    registries: isTable(c.registries) ? Object.keys(c.registries).sort() : [],
    default_registry: isTable(c.registry) && typeof c.registry.default === 'string' ? c.registry.default : null,
  };
}

// The channel of rust-toolchain.toml: exact (X.Y or X.Y.Z), stable, beta or nightly (dated or
// not), none, or other.
export function channelKind(channel) {
  if (channel === null || channel === undefined) return 'none';
  const c = String(channel);
  if (rustVersionParts(c)) return 'exact';
  if (c === 'stable') return 'stable';
  if (/^(beta|nightly)(-\d{4}-\d{2}-\d{2})?$/.test(c)) return 'prerelease';
  return 'other';
}

function toolchainFacts(files, read) {
  const legacy = files.includes('rust-toolchain');
  if (!files.includes('rust-toolchain.toml')) {
    return { file: legacy ? 'rust-toolchain' : null, legacy, channel: null, kind: 'none', path: null, profile: null, components: [], targets: [] };
  }
  const t = read('rust-toolchain.toml') ?? {};
  const tc = isTable(t.toolchain) ? t.toolchain : {};
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  return {
    file: 'rust-toolchain.toml',
    legacy,
    channel: typeof tc.channel === 'string' ? tc.channel : null,
    kind: channelKind(typeof tc.channel === 'string' ? tc.channel : null),
    path: typeof tc.path === 'string' ? tc.path : null,
    profile: typeof tc.profile === 'string' ? tc.profile : null,
    components: list(tc.components),
    targets: list(tc.targets),
  };
}

function denyFacts(files, read) {
  return DENY_CONFIGS.filter((f) => files.includes(f)).map((f) => {
    const c = read(f, { optional: true });
    const ignore = isTable(c?.advisories) && Array.isArray(c.advisories.ignore) ? c.advisories.ignore.length : 0;
    return { path: f, sections: c ? Object.keys(c).filter((k) => isTable(c[k])).sort() : [], ignore };
  });
}

// Everything discover records about a Rust repo. git: the tree came from git ls-files.
export function rustFacts(root, files, warnings, { git = false } = {}) {
  const unreadable = [];
  const cache = new Map();
  // Parse one TOML file. A file that the reader cannot parse is recorded (a stop for the files
  // that a stop rule reads) or, with optional, only warned about.
  const read = (rel, { optional = false } = {}) => {
    if (cache.has(rel)) return cache.get(rel);
    let value = null;
    const text = readText(root, rel);
    if (text !== null) {
      try {
        value = parseToml(text, { file: rel });
      } catch (err) {
        if (optional) warnings.push(`cannot read ${rel}: ${err.message}`);
        else unreadable.push(err.message);
      }
    }
    cache.set(rel, value);
    return value;
  };

  const rootToml = files.includes('Cargo.toml') ? read('Cargo.toml') : null;
  const ws = isTable(rootToml?.workspace) ? rootToml.workspace : null;
  const wsPackage = isTable(ws?.package) ? ws.package : null;
  const kind = !rootToml ? null : isTable(rootToml.package) ? (ws ? 'package-workspace' : 'package') : (ws ? 'virtual' : 'none');

  const memberDirs = ws ? expandMembers(files, Array.isArray(ws.members) ? ws.members : [], Array.isArray(ws.exclude) ? ws.exclude : []) : [];
  const manifests = [];
  if (rootToml) manifests.push(['.', rootToml]);
  for (const dir of memberDirs) {
    const toml = read(under(dir, 'Cargo.toml'));
    if (toml) manifests.push([dir, toml]);
  }
  const members = manifests.filter(([, t]) => isTable(t.package)).map(([dir, t]) => memberFacts(files, dir, t, wsPackage));
  const deps = manifests.map(([dir, t]) => dependencyFacts(dir, t));
  const lock = files.includes('Cargo.lock') ? read('Cargo.lock') : null;
  const editions = members.map((m) => m.edition).filter((e) => e in EDITION_FLOOR);
  const edition = editions.length ? String(Math.max(...editions.map(Number))) : null;
  const rustVersion = maxVersion([...members.map((m) => m.rust_version), inherited(wsPackage?.['rust-version'], null, '')]);
  const floor = maxVersion([rustVersion, edition ? EDITION_FLOOR[edition] : null]);

  return {
    root_manifest: kind,
    workspace: Boolean(ws),
    members,
    lockfile: lockfileFacts(root, files, git),
    edition,
    rust_version: rustVersion,
    // The lowest toolchain that the repo accepts: rust-version or the edition, whichever is newer.
    floor,
    toolchain: toolchainFacts(files, read),
    cargo_config: cargoConfigFacts(files, read),
    lock_sources: lockSources(lock),
    dependency_registries: deps.flatMap((d) => d.registries),
    path_outside: deps.flatMap((d) => d.outside),
    lints: manifests.filter(([, t]) => isTable(t.lints) || isTable(t.workspace?.lints))
      .map(([dir, t]) => `${isTable(t.lints) ? '[lints]' : '[workspace.lints]'} in ${under(dir, 'Cargo.toml')}`),
    deny_configs: denyFacts(files, read),
    audit_configs: AUDIT_CONFIGS.filter((f) => files.includes(f)),
    supply_chain: files.some((f) => f.startsWith('supply-chain/')),
    nextest_config: files.includes('.config/nextest.toml'),
    clippy_configs: files.filter((f) => ['clippy.toml', '.clippy.toml'].includes(baseName(f))),
    rustfmt_configs: files.filter((f) => ['rustfmt.toml', '.rustfmt.toml'].includes(baseName(f))),
    makefile_toml: files.includes('Makefile.toml'),
    unreadable,
  };
}

const quoteList = (list) => list.map((x) => `${x}`).join(', ');

// Why a Rust repo cannot get CI in this version, or null. The rules follow the commands of the
// generated tasks: every cargo call passes --locked, mise installs one pinned stable toolchain
// for x86_64-unknown-linux-gnu, and CI checks out this repository only.
export function rustSupport(r) {
  if (!r) return 'discover read no Rust facts.';
  if (r.unreadable.length > 0) {
    return `discover cannot read ${r.unreadable.join('; ')}. Fix the file, or report the reader limit if cargo accepts it.`;
  }
  if (r.root_manifest === null || r.root_manifest === 'none') {
    return 'A Rust repo needs a root Cargo.toml with a [package] or a [workspace] table. Add one (for example a virtual workspace that lists the crates), then run ci-setup again.';
  }
  const lock = r.lockfile;
  if (lock.ignored) {
    return 'Cargo.lock is ignored by .gitignore. Every cargo command in CI passes --locked, which needs the committed Cargo.lock. Remove the rule, commit Cargo.lock, then run ci-setup again.';
  }
  if (!lock.present) {
    return 'A Rust repo needs a committed Cargo.lock, because every cargo command in CI passes --locked. Run cargo generate-lockfile, commit Cargo.lock, then run ci-setup again.';
  }
  if (lock.tracked === false) {
    return 'Cargo.lock is not committed. Every cargo command in CI passes --locked, which needs the committed Cargo.lock. Commit it, then run ci-setup again.';
  }
  const tc = r.toolchain;
  if (tc.legacy) {
    return 'The repo has a legacy rust-toolchain file. Rename it to rust-toolchain.toml (in the TOML form with a [toolchain] table), then run ci-setup again.';
  }
  if (tc.path) {
    return `rust-toolchain.toml sets path = "${tc.path}", a toolchain on the local machine. CI cannot install it. Use a channel instead.`;
  }
  if (tc.kind === 'prerelease') {
    return `rust-toolchain.toml selects the channel ${tc.channel}. This version builds CI on a pinned stable Rust only.`;
  }
  if (tc.kind === 'other') {
    return `rust-toolchain.toml selects the channel ${tc.channel}, which this version cannot pin. Use an exact version (X.Y.Z or X.Y) or stable.`;
  }
  if (tc.kind === 'exact') {
    const has = (c) => tc.components.includes(c);
    if (!(has('clippy') && has('rustfmt')) && tc.profile !== 'default') {
      return 'rust-toolchain.toml installs no clippy or no rustfmt, and the lint task runs both. Add "clippy" and "rustfmt" to components, then run ci-setup again.';
    }
    // An X.Y channel resolves to the newest X.Y.Z, so only major and minor count.
    const pinned = rustVersionParts(tc.channel)[2] === null ? `${tc.channel}.999999` : tc.channel;
    if (r.floor && compareRust(pinned, r.floor) < 0) {
      return `rust-toolchain.toml pins Rust ${tc.channel}, below ${r.floor}, the lowest version that the rust-version and the edition of the crates allow. Raise the channel, then run ci-setup again.`;
    }
  }
  const cfg = r.cargo_config;
  const targets = cfg ? [cfg.build_target].flat().filter((t) => t !== null && t !== undefined) : [];
  if (targets.some((t) => t !== RUST_HOST_TARGET)) {
    return `${cfg.file} sets build.target to ${quoteList(targets)}. CI builds and tests on ${RUST_HOST_TARGET} only.`;
  }
  const registries = [
    ...(cfg?.registries ?? []).map((n) => `[registries.${n}] in ${cfg.file}`),
    ...(cfg?.default_registry ? [`registry.default = ${cfg.default_registry} in ${cfg.file}`] : []),
    ...r.dependency_registries.map((d) => `the dependency ${d.dependency} in ${d.manifest}`),
    ...r.lock_sources.registries.map((s) => `the source ${s} in Cargo.lock`),
  ];
  if (registries.length > 0) {
    return `The repo uses a registry other than crates.io (${registries.join('; ')}). CI has no credentials for it. This version builds Rust CI for crates.io only.`;
  }
  if (cfg && cfg.sources.length > 0) {
    return `${cfg.file} replaces sources (${quoteList(cfg.sources.map((s) => `[source.${s}]`))}), for example to vendor them. This version does not support source replacement or vendored sources.`;
  }
  if (r.path_outside.length > 0) {
    const list = r.path_outside.map((d) => `${d.dependency} in ${d.manifest} (path = "${d.path}")`);
    return `A path dependency points outside the repository: ${list.join('; ')}. CI checks out this repository only.`;
  }
  return null;
}
