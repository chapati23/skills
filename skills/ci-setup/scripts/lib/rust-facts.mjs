// Rust facts and support rules for discover.mjs (references/rust.md). Both read text only and
// call no cargo; phase 5 checks the facts against cargo metadata (rust-cargo-check.mjs). Terms
// follow ci-setup/CONTEXT.md.

import { posix } from 'node:path';
import { readText, runGit, GIT_TIMEOUT_MS, SKIP_DIRS } from './signals.mjs';
import { parseToml } from './toml-lite.mjs';

// The only build target of the CI runner (ubuntu-24.04 on x86_64).
export const RUST_HOST_TARGET = 'x86_64-unknown-linux-gnu';
// crates.io as Cargo.lock records it (the git index, or the sparse index of Cargo 1.68+).
const CRATES_IO = ['registry+https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io/'];
// The registry name of crates.io itself. [registries.crates-io] (for example protocol =
// "sparse"), registry.default = "crates-io" and registry = "crates-io" on a dependency
// configure crates.io, not another registry.
const CRATES_IO_NAME = 'crates-io';
// The first stable Rust release that knows each edition.
export const EDITION_FLOOR = { 2015: '1.0.0', 2018: '1.31.0', 2021: '1.56.0', 2024: '1.85.0' };
// cargo-deny finds a config at each of these paths without --config.
export const DENY_CONFIGS = ['deny.toml', '.deny.toml', '.cargo/deny.toml', '.config/deny.toml'];
const AUDIT_CONFIGS = ['audit.toml', '.cargo/audit.toml'];
const DEP_TABLES = ['dependencies', 'dev-dependencies', 'build-dependencies'];
// Cargo before the 2024 edition also reads dev_dependencies and build_dependencies, also under
// [target.<cfg>]. When both spellings exist in one table, it reads the hyphenated one ("is
// redundant with", a warning). The 2024 edition rejects the underscore names. Runs of cargo
// 1.100.1 with cargo metadata (editions 2015, 2018, 2021 and 2024).
const DEP_TABLE_ALIASES = { 'dev-dependencies': 'dev_dependencies', 'build-dependencies': 'build_dependencies' };
// The [lib] crate types that cargo test --doc tests. A lib target with only other types (cdylib,
// staticlib, dylib) gets "doc tests are not supported", and with no other lib in the selection
// cargo exits 101 ("no library targets found"). Runs of cargo 1.100.1.
export const DOCTEST_CRATE_TYPES = ['lib', 'rlib', 'proc-macro'];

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

const escapeRe = (c) => c.replace(/[.+^$()|{}[\]\\/-]/g, '\\$&');

// One [...] class of the glob crate, from the [ at k: [!...] negates, a ] right after [ or [!
// is literal, a-b is a range. Returns [regex, index after the class], or null when the class
// has no closing ] (cargo then stops: "invalid range pattern").
function globClass(pattern, k) {
  let j = k + 1;
  const negate = pattern[j] === '!';
  if (negate) j += 1;
  let body = '';
  for (let first = true; j < pattern.length; first = false) {
    if (pattern[j] === ']' && !first) return [`[${negate ? '^/' : ''}${body}]`, j + 1];
    if (pattern[j + 1] === '-' && pattern[j + 2] !== undefined && pattern[j + 2] !== ']') {
      body += `${escapeRe(pattern[j])}-${escapeRe(pattern[j + 2])}`;
      j += 3;
    } else {
      body += escapeRe(pattern[j]);
      j += 1;
    }
  }
  return null;
}

// Cargo expands members with the glob crate, one path component at a time: *, ? and a [...]
// class stay inside one component. Runs of cargo 1.100.1: crates/[ab] selects a and b,
// crates/[!a] all but a, crates/[a-b] a and b; ^ is literal in a class. ** is a whole
// component: crates/**/foo selects crates/foo and crates/g/foo (zero or more directories),
// **/foo also a top-level foo, and a trailing crates/** every directory below crates, not
// crates itself. **foo, foo** and *** stop cargo ("recursive wildcards must form a single path
// component"). Throws on a pattern that cargo rejects too.
function memberGlob(pattern) {
  let re = '';
  for (let k = 0; k < pattern.length; k += 1) {
    const c = pattern[k];
    if (c === '*' && pattern[k + 1] === '*') {
      const start = k === 0 || pattern[k - 1] === '/';
      const end = k + 2 === pattern.length;
      if (!start || !(end || pattern[k + 2] === '/')) {
        throw new Error(`the workspace member pattern "${pattern}" has a ** that is not a whole path component`);
      }
      // **/ matches zero or more directories; a trailing ** one or more.
      re += end ? '.+' : '(?:[^/]+/)*';
      k += end ? 1 : 2;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const cls = globClass(pattern, k);
      if (!cls) throw new Error(`the workspace member pattern "${pattern}" has a [ without a closing ]`);
      re += cls[0];
      k = cls[1] - 1;
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

// The directories of the workspace members that [workspace] lists, without the root. Throws
// on a member pattern that cargo cannot read either.
export function expandMembers(files, members = [], exclude = []) {
  const manifestDirs = files.filter((f) => baseName(f) === 'Cargo.toml').map(dirOf);
  const out = new Set();
  for (const raw of members) {
    if (typeof raw !== 'string') continue;
    const p = normEntry(raw);
    const re = /[*?[]/.test(p) ? memberGlob(p) : null;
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

// The dependency tables of the given kinds in a manifest and in each of its [target.<cfg>]
// tables, in either spelling (DEP_TABLE_ALIASES).
function kindTables(toml, kinds) {
  const pick = (t, kind) => (isTable(t[kind]) ? t[kind] : t[DEP_TABLE_ALIASES[kind]]);
  const tables = kinds.map((k) => pick(toml, k));
  if (isTable(toml.target)) {
    for (const spec of Object.values(toml.target)) if (isTable(spec)) tables.push(...kinds.map((k) => pick(spec, k)));
  }
  return tables.filter(isTable);
}

// Every dependency table of a manifest: the three kinds, per target, and (in the root) the
// workspace dependencies, [patch.<source>] and [replace].
function dependencyTables(toml) {
  const tables = kindTables(toml, DEP_TABLES);
  if (isTable(toml.workspace)) tables.push(toml.workspace.dependencies);
  if (isTable(toml.patch)) tables.push(...Object.values(toml.patch));
  tables.push(toml.replace);
  return tables.filter(isTable);
}

// A path relative to dir as a repo path, or null when it points outside the repository.
function repoPath(dir, path) {
  if (path.startsWith('/')) return null;
  const target = posix.normalize(posix.join(dir, path)).replace(/\/+$/, '') || '.';
  return target === '..' || target.startsWith('../') ? null : target;
}

// Registry and path facts of one manifest. A path resolves against the manifest's directory.
function dependencyFacts(dir, toml) {
  const registries = [];
  const outside = [];
  for (const table of dependencyTables(toml)) {
    for (const [name, spec] of Object.entries(table)) {
      if (!isTable(spec)) continue;
      for (const k of ['registry', 'registry-index']) {
        if (typeof spec[k] === 'string' && !(k === 'registry' && spec[k] === CRATES_IO_NAME)) {
          registries.push({ manifest: under(dir, 'Cargo.toml'), dependency: name, [k]: spec[k] });
        }
      }
      if (typeof spec.path === 'string' && repoPath(dir, spec.path) === null) {
        outside.push({ manifest: under(dir, 'Cargo.toml'), dependency: name, path: spec.path });
      }
    }
  }
  return { registries, outside };
}

// The repo paths of the path dependencies of one manifest that Cargo follows for workspace
// membership: the three kinds, also per target. An inherited { workspace = true } takes the
// path of [workspace.dependencies] in the root manifest, which resolves against the root.
function pathDependencies(dir, toml, wsDeps) {
  const out = [];
  for (const table of kindTables(toml, DEP_TABLES)) {
    for (const [name, spec] of Object.entries(table)) {
      if (!isTable(spec)) continue;
      if (typeof spec.path === 'string') out.push(repoPath(dir, spec.path));
      else if (spec.workspace === true && isTable(wsDeps?.[name]) && typeof wsDeps[name].path === 'string') out.push(repoPath('.', wsDeps[name].path));
    }
  }
  return out.filter((p) => p !== null && p !== '.');
}

// Every manifest that the build reads: the root, the members that [workspace] lists, and the
// path dependencies inside the repo, followed from each of them. A path dependency is read from
// disk, also below a directory that the tree scan skips (vendor/, target/): in a workspace,
// cargo metadata (cargo 1.100.1) lists such a crate as a member. Cargo adds a path dependency
// of a member to the workspace unless exclude covers it (runs of cargo 1.100.1 with cargo
// metadata: also a dev-dependency, a target-specific one, one inherited from
// [workspace.dependencies], and one of an implicit member; not one reached only through an
// excluded crate). Returns [dir, toml, member] rows, the root first.
function collectManifests(read, rootToml, ws, memberDirs) {
  const exclude = (Array.isArray(ws?.exclude) ? ws.exclude : []).filter((e) => typeof e === 'string').map(normEntry);
  const excluded = (d) => exclude.some((e) => d === e || d.startsWith(`${e}/`));
  const wsDeps = isTable(ws?.dependencies) ? ws.dependencies : null;
  const rows = new Map();
  const queue = [];
  const visit = (dir, toml, member) => {
    const row = rows.get(dir);
    if (row && (row[2] || !member)) return;
    if (row) row[2] = true;
    else rows.set(dir, [dir, toml, member]);
    queue.push([dir, toml, member]);
  };
  if (rootToml) visit('.', rootToml, true);
  for (const dir of memberDirs) {
    const toml = read(under(dir, 'Cargo.toml'));
    if (toml) visit(dir, toml, true);
  }
  while (queue.length > 0) {
    const [dir, toml, member] = queue.shift();
    for (const dep of pathDependencies(dir, toml, wsDeps)) {
      const depToml = rows.get(dep)?.[1] ?? read(under(dep, 'Cargo.toml'));
      if (depToml) visit(dep, depToml, Boolean(ws) && member && !excluded(dep));
    }
  }
  return [...rows.values()].sort(([a], [b]) => (a === '.' ? -1 : b === '.' ? 1 : a < b ? -1 : a > b ? 1 : 0));
}

// The dependency tables of one manifest: all three kinds, also per target (all = true), or the
// two kinds that Cargo resolves for a package outside the workspace: dependencies and
// build-dependencies, not dev-dependencies.
function ownDependencyTables(toml, all) {
  return kindTables(toml, all ? DEP_TABLES : ['dependencies', 'build-dependencies']);
}

// The [patch] and [replace] targets inside the repository that are neither a member nor a path
// dependency (rows: collectManifests). Cargo never makes them members, but it reads them. Runs
// of cargo 1.100.1 (generate-lockfile, and fetch --locked without the outside directory):
// - a [patch] target, in the root manifest or in .cargo/config (both resolve against the repo
//   root): Cargo parses its manifest also when the patch is unused (Cargo.lock lists it under
//   [[patch.unused]]), so a registry name that no config defines fails, in any dependency
//   table. registry-index does not fail there. A used patch resolves like a path dependency
//   of a package outside the workspace: its dependencies and build-dependencies, not its
//   dev-dependencies. A path outside the repository fails there, and a path dependency inside
//   the repository is read the same way.
// - a [replace] target: Cargo does not read it when the replacement is unused; a used one
//   (Cargo.lock records replace = "<name> <version>" on the replaced package) as a used patch.
// Returns dependencyFacts-shaped rows.
function patchTargetFacts(files, read, rootToml, lock, rows) {
  const known = new Set(rows.map(([dir]) => dir));
  // Cargo.lock records an unused patch by name and version ([[patch.unused]], no source); two
  // keys can patch two versions of one crate, and only one of them may be unused (a run of cargo
  // 1.100.1). A package without a version is 0.0.0 there.
  const patchId = (name, version) => `${name} ${typeof version === 'string' ? version : '0.0.0'}`;
  const unused = new Set((Array.isArray(lock?.patch?.unused) ? lock.patch.unused : []).filter(isTable).map((p) => patchId(p.name, p.version)));
  const replaced = new Set((Array.isArray(lock?.package) ? lock.package : [])
    .filter((p) => isTable(p) && typeof p.replace === 'string').map((p) => p.replace.split(' ')[0]));
  const configFile = ['.cargo/config', '.cargo/config.toml'].find((f) => files.includes(f)) ?? null;
  const config = configFile ? read(configFile) ?? {} : {};
  // A target is read from disk, not looked up in files: the scan skips vendor/ (SKIP_DIRS), the
  // usual place of a patched crate.
  const targets = [];
  const collect = (table, kind) => {
    for (const [key, spec] of Object.entries(isTable(table) ? table : {})) {
      const dir = isTable(spec) && typeof spec.path === 'string' ? repoPath('.', spec.path) : null;
      if (dir !== null && !known.has(dir)) targets.push([dir, kind, key]);
    }
  };
  for (const table of Object.values(isTable(rootToml?.patch) ? rootToml.patch : {})) collect(table, 'patch');
  for (const table of Object.values(isTable(config.patch) ? config.patch : {})) collect(table, 'patch');
  collect(rootToml?.replace, 'replace');

  const out = [];
  // dir -> used. A crate read first through an unused patch is read again when a used one
  // reaches it.
  const seen = new Map();
  const visit = (dir, used) => {
    const before = seen.get(dir);
    if (before === true || (before === false && !used)) return;
    seen.set(dir, used);
    const toml = read(under(dir, 'Cargo.toml'));
    if (!toml) return;
    const manifest = under(dir, 'Cargo.toml');
    const registries = [];
    const outside = [];
    for (const table of before === undefined ? ownDependencyTables(toml, true) : []) {
      for (const [name, spec] of Object.entries(table)) {
        if (isTable(spec) && typeof spec.registry === 'string' && spec.registry !== CRATES_IO_NAME) registries.push({ manifest, dependency: name, registry: spec.registry });
      }
    }
    const next = [];
    if (used) {
      for (const table of ownDependencyTables(toml, false)) {
        for (const [name, spec] of Object.entries(table)) {
          if (!isTable(spec)) continue;
          if (typeof spec['registry-index'] === 'string') registries.push({ manifest, dependency: name, 'registry-index': spec['registry-index'] });
          if (typeof spec.path !== 'string') continue;
          const target = repoPath(dir, spec.path);
          if (target === null) outside.push({ manifest, dependency: name, path: spec.path });
          else if (!known.has(target)) next.push(target);
        }
      }
    }
    out.push({ registries, outside });
    for (const d of next) visit(d, true);
  };
  for (const [dir, kind, key] of targets) {
    // A [replace] key is a package ID spec such as "foo:1.0.0"; an unused one is never read.
    if (kind === 'replace' && !replaced.has(key.replace(/^.*#/, '').split(/[:@]/)[0])) continue;
    const pkg = read(under(dir, 'Cargo.toml'))?.package;
    visit(dir, kind === 'replace' || !(isTable(pkg) && unused.has(patchId(pkg.name, pkg.version))));
  }
  return out;
}

// Does the package have a lib target that cargo test --doc can test? A [lib] table (its path
// may differ from src/lib.rs), or src/lib.rs unless autolib is off; and a crate type from
// DOCTEST_CRATE_TYPES, which a missing crate-type and proc-macro = true give.
function doctestLib(has, dir, toml, pkg) {
  const lib = isTable(toml.lib) ? toml.lib : null;
  if (!lib && (pkg.autolib === false || !has(under(dir, 'src/lib.rs')))) return false;
  if (!lib) return true;
  if (lib['proc-macro'] === true || lib.proc_macro === true) return true;
  const types = lib['crate-type'] ?? lib.crate_type;
  return !Array.isArray(types) || types.some((t) => DOCTEST_CRATE_TYPES.includes(t));
}

// has(rel): does the repo hold the file (hasFile in rustFacts)?
function memberFacts(has, dir, toml, wsPackage) {
  const pkg = isTable(toml.package) ? toml.package : {};
  const tests = Array.isArray(toml.test) ? toml.test.filter(isTable) : [];
  const edition = inherited(pkg.edition, wsPackage, 'edition');
  return {
    path: dir,
    name: typeof pkg.name === 'string' ? pkg.name : null,
    // A lib target that cargo test --doc can test (doctestLib).
    lib: doctestLib(has, dir, toml, pkg),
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
    // Git sources that Cargo fetches over SSH: git+ssh://, or the scp form user@host:path.
    git_ssh: names(packages.filter((p) => /^git\+(ssh:\/\/|[^/:@]+@[^/:]+:)/.test(src(p)))),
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
    // Registries other than crates.io (CRATES_IO_NAME).
    registries: isTable(c.registries) ? Object.keys(c.registries).filter((n) => n !== CRATES_IO_NAME).sort() : [],
    default_registry: isTable(c.registry) && typeof c.registry.default === 'string' && c.registry.default !== CRATES_IO_NAME ? c.registry.default : null,
  };
}

// The paths of the root .cargo config that point outside the repository: path overrides
// (paths = [...]) and path dependencies in [patch.<source>]. Cargo resolves both against the
// parent directory of .cargo, here the repo root (the Cargo configuration reference,
// "Config-relative paths"; runs of cargo 1.100.1).
function cargoConfigOutside(files, read) {
  const file = ['.cargo/config', '.cargo/config.toml'].find((f) => files.includes(f)) ?? null;
  const c = file ? read(file) ?? {} : {};
  const out = [];
  (Array.isArray(c.paths) ? c.paths : []).forEach((p, k) => {
    if (typeof p === 'string' && repoPath('.', p) === null) out.push({ manifest: file, dependency: `paths[${k}]`, path: p });
  });
  for (const table of Object.values(isTable(c.patch) ? c.patch : {})) {
    if (!isTable(table)) continue;
    for (const [name, spec] of Object.entries(table)) {
      if (isTable(spec) && typeof spec.path === 'string' && repoPath('.', spec.path) === null) out.push({ manifest: file, dependency: name, path: spec.path });
    }
  }
  return out;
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

// The repo's own cargo-deny configs. A config that an earlier run seeded (the manifest's
// seeded_files) is not the repo's own.
function denyFacts(files, read, seeded) {
  return DENY_CONFIGS.filter((f) => files.includes(f) && !seeded.has(f)).map((f) => {
    const c = read(f, { optional: true });
    const ignore = isTable(c?.advisories) && Array.isArray(c.advisories.ignore) ? c.advisories.ignore.length : 0;
    return { path: f, sections: c ? Object.keys(c).filter((k) => isTable(c[k])).sort() : [], ignore };
  });
}

// A cfg or cfg_attr attribute that names a platform: target_os, target_family, target_arch,
// unix or windows (also inside all, any or not).
const CFG_ATTR = /#!?\[\s*cfg(?:_attr)?\s*\(([^\]]*)\]/g;
const PLATFORM_WORD = /\b(?:target_os|target_family|target_arch|unix|windows)\b/;
// A test attribute: #[test], or a path that ends in test, such as #[tokio::test].
const TEST_ATTR = /#\[\s*(?:[A-Za-z_][\w]*::)*test\b/;
// A crate-level feature attribute: #![feature(...)], or #![cfg_attr(<a condition that names a
// Cargo feature>, feature(...))], which --all-features turns on.
const FEATURE_ATTR = /#!\[\s*(?:feature\s*\(|cfg_attr\s*\([^\]]*?\bfeature\s*=[^\]]*?\bfeature\s*\()/;
// doc = include_str!("path") (also a raw string, r"path"), relative to the file, or
// doc = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/path")), relative to the crate. Each
// call may span lines, and include_str!, concat! and env! may end their arguments with a comma
// (a run of Rust 1.100.1 compiled each form, and cargo test --doc ran the included doc tests).
const DOC_INCLUDE = /\bdoc\s*=\s*include_str!\s*\(\s*(?:(?:r#*)?"([^"\\]+)"#*|concat!\s*\(\s*env!\s*\(\s*"CARGO_MANIFEST_DIR"\s*,?\s*\)\s*,\s*"([^"\\]+)"\s*,?\s*\))\s*,?\s*\)/g;

// A string literal on one line, or a line comment. The string comes first, so that a // inside a
// string (a URL) does not cut the line.
const LINE_COMMENT = /"(?:[^"\\\n]|\\.)*"|\/\/.*$/gm;

// Facts that discover reads from the text of every *.rs file in the tree, with line comments
// removed. It searches text and parses no Rust:
// - platform_tests: files that hold a test attribute and a cfg attribute that names a
//   platform (CFG_ATTR, PLATFORM_WORD), anywhere in the same file;
// - nightly_features: files with a crate-level feature attribute (FEATURE_ATTR);
// - doc_markdown: the files that rustdoc reads as docs: the doc = include_str!(...) targets
//   that exist in the tree, and the *.md files under src/ of a workspace member other than
//   the root (the root's src/ is code already).
function sourceFacts(root, files, members) {
  const platform = [];
  const nightly = [];
  const docs = new Set();
  const manifestDirs = new Set(files.filter((f) => baseName(f) === 'Cargo.toml').map(dirOf));
  const crateOf = (f) => {
    for (let d = dirOf(f); ; d = dirOf(d)) {
      if (manifestDirs.has(d)) return d;
      if (d === '.') return null;
    }
  };
  for (const f of files.filter((x) => x.endsWith('.rs'))) {
    const text = (readText(root, f) ?? '').replace(LINE_COMMENT, (m) => (m.startsWith('"') ? m : ''));
    if (TEST_ATTR.test(text) && [...text.matchAll(CFG_ATTR)].some((m) => PLATFORM_WORD.test(m[1]))) platform.push(f);
    if (FEATURE_ATTR.test(text)) nightly.push(f);
    for (const m of text.matchAll(DOC_INCLUDE)) {
      const crate = m[2] === undefined ? null : crateOf(f);
      const target = m[1] !== undefined ? repoPath(dirOf(f), m[1]) : crate === null ? null : repoPath(crate, m[2].replace(/^\/+/, ''));
      if (target && files.includes(target)) docs.add(target);
    }
  }
  for (const m of members) {
    if (m.path === '.') continue;
    for (const f of files) if (f.startsWith(`${m.path}/src/`) && f.endsWith('.md')) docs.add(f);
  }
  return { platform_tests: platform, nightly_features: nightly, doc_markdown: [...docs].sort() };
}

// Everything discover records about a Rust repo. git: the tree came from git ls-files.
// seeded: the files that an earlier run seeded (the manifest's seeded_files).
export function rustFacts(root, files, warnings, { git = false, seeded = new Set() } = {}) {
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

  const memberErrors = [];
  let memberDirs = [];
  try {
    memberDirs = ws ? expandMembers(files, Array.isArray(ws.members) ? ws.members : [], Array.isArray(ws.exclude) ? ws.exclude : []) : [];
  } catch (err) {
    memberErrors.push(err.message);
  }
  const all = collectManifests(read, rootToml, ws, memberDirs);
  // The root and the workspace members; the other rows are path dependencies that are not members.
  const manifests = all.filter(([, , member]) => member);
  // A file below a directory that the tree scan skips is looked up on disk (collectManifests).
  const hasFile = (rel) => files.includes(rel)
    || (rel.split('/').slice(0, -1).some((d) => SKIP_DIRS.includes(d)) && readText(root, rel) !== null);
  const members = manifests.filter(([, t]) => isTable(t.package)).map(([dir, t]) => memberFacts(hasFile, dir, t, wsPackage));
  const lock = files.includes('Cargo.lock') ? read('Cargo.lock') : null;
  const deps = [...all.map(([dir, t]) => dependencyFacts(dir, t)), ...patchTargetFacts(files, read, rootToml, lock, all)];
  const editions = members.map((m) => m.edition).filter((e) => e in EDITION_FLOOR);
  const edition = editions.length ? String(Math.max(...editions.map(Number))) : null;
  // The floor comes from the members' resolved values only: a [workspace.package] rust-version
  // or edition that no member inherits does not apply (cargo metadata, cargo 1.100.1, reports
  // rust_version null and the default edition for such a member).
  const rustVersion = maxVersion(members.map((m) => m.rust_version));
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
    path_outside: [...deps.flatMap((d) => d.outside), ...cargoConfigOutside(files, read)],
    // Workspace member patterns that cargo cannot expand either.
    member_errors: memberErrors,
    ...sourceFacts(root, files, members),
    lints: manifests.filter(([, t]) => isTable(t.lints) || isTable(t.workspace?.lints))
      .map(([dir, t]) => `${isTable(t.lints) ? '[lints]' : '[workspace.lints]'} in ${under(dir, 'Cargo.toml')}`),
    deny_configs: denyFacts(files, read, seeded instanceof Set ? seeded : new Set(seeded)),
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
  if ((r.member_errors ?? []).length > 0) {
    return `Cargo.toml: ${r.member_errors.join('; ')}. cargo cannot expand it either. Fix [workspace] members, then run ci-setup again.`;
  }
  const lock = r.lockfile;
  // A tracked Cargo.lock is checked out in CI even when an ignore rule matches it.
  if (lock.ignored && lock.tracked !== true) {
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
  const ssh = r.lock_sources.git_ssh ?? [];
  if (ssh.length > 0) {
    return `Cargo.lock fetches git dependencies over SSH (${quoteList(ssh)}). The CI runner has no SSH key, so it cannot fetch them. Use an https URL for a public repository, then run ci-setup again.`;
  }
  if (r.path_outside.length > 0) {
    const list = r.path_outside.map((d) => `${d.dependency} in ${d.manifest} (path = "${d.path}")`);
    return `A path dependency points outside the repository: ${list.join('; ')}. CI checks out this repository only.`;
  }
  return null;
}
