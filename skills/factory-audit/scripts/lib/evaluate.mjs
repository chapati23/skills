// Applies the catalogue to what the audit read: the file list, the languages, the sources (the
// "run:" and "uses:" lines of GitHub workflow files, the lines of local task sources, the "on:"
// events of each workflow) and the dependency names. Pure except for reads of repository files
// through readCapped. Nothing from the audited repository is executed.
//
//   const checks = evaluate({ root, files, languages, sources, deps, truncated, warnings, unread });
//   Check { id, group, tier, kind, title, catches, applies, status, languages, evidence,
//           per_language?, evidence_omitted? }
//   Evidence { kind: 'command' | 'dep' | 'file' | 'text', label, path, line?, where?, note? }
//       where is 'workflow' or 'task' and appears on a command. There is no text field: no line
//       of the audited repository reaches the report. note is text that this module composes from
//       numbers and validated names (a workflow base name, an event name that matches
//       /^[a-z_]+$/, a Claude Code hook event name that matches /^[A-Za-z]+$/, or the catalogue
//       name that a dependency matched).
//
// THIS MODULE DOES NOT DECIDE WHAT CI RUNS. It reports where a tool is named. It follows no
// reference: not "npm run x", not "make x", not a script path. The agent confirms the wiring
// (SKILL.md). A status below in-workflow says "not visibly run by a workflow line".
//
// Statuses (STATUSES lists every one, in this order):
//   'tool' check
//     in-workflow     a command pattern of the check matches a "run:" or "uses:" line of a GitHub
//                     workflow file
//     in-task         no workflow line matches; a pattern matches a line of a local task source
//                     (package.json scripts, Makefile, justfile, mise.toml, shell scripts, hooks,
//                     local action files)
//     configured      only a dependency, file or config-text detector matched
//     absent          nothing matched
//   'property' check  present or absent
//   both
//     unknown         replaces absent when the scan was truncated, when a file that the check
//                     needs was not read, and (for a property check that has command patterns)
//                     when a workflow or task source was not read. When sources.unread is not
//                     empty, every tool status below in-workflow is unknown. After a truncated
//                     scan it also replaces not-applicable for a language that the scan did not
//                     detect.
//     not-applicable  none of the check's languages is detected; or pinned-actions with no
//                     third-party "uses:" line in any workflow or action file; or a check for
//                     "any" language whose variants are all language-specific and none of those
//                     languages is detected
//
// "languages" on a Check lists the detected languages the check covers; it is empty for a check
// that does not depend on a language. A check that covers two or more detected languages also has
// per_language: [{ language, status }], so that "TypeScript is linted, Python is not" is visible.
// "status" is the best status over all of them.
//
// Evidence: at most 5 items per check (maxEvidence overrides; shallowFirst keeps the files nearest the root); evidence_omitted counts
// the rest. Order: workflow commands, task commands, text, file, dependency; then by path and
// line. Every path and note passes cleanText.
//
// A line is matched after stripNonCommands (sources.mjs) removed the parts that name a tool
// without running it: echo and printf text, package installs, "command -v X". A "uses:" line is
// matched as "uses: <value>". A format command without a check flag still matches: this module
// reports where a tool is named, not whether the invocation gates.
//
// The line of a command item is the first line of the command. A command that continues over
// several lines with a backslash is cited at its first line, which can hold only an environment
// assignment; the line that names the tool is a later one. The agent opens the cited file.
//
// ci check: present when a workflow file or a CI file of another system exists. One evidence item
// per workflow file with its events, one per other CI file with the note "not read".
//
// pinned-actions reads the "uses:" lines of every workflow file and every local action file.
// With a workflow or action file that was not read, it is absent when an unpinned reference is
// visible, and otherwise unknown.
//
// Trunk: a workflow line that runs "trunk check" or "trunk fmt", or uses trunk-io/trunk-action,
// makes the linters that .trunk/trunk.yaml lists directly under "lint: enabled:" (the items at the
// indentation of the first item only) in-workflow for their checks. The same command on a task
// line gives in-task. A linter that is only enabled is configured.
//
// Claude Code hooks: .claude/settings.json with a "hooks" object that has at least one non-empty
// array, and no "disableAllHooks": true. Invalid JSON gives unknown and the file goes to unread.
// The evidence names event names and counts only.
//
// check-integrity: the files that judge a change (workflows, tests, gate config) that a code owner
// guards in the CODEOWNERS file that GitHub uses, or that a Claude Code "permissions.deny" rule
// that stops an edit covers (Edit or Read). Present when at least one such file is guarded. The evidence counts
// the guarded files of each class; no pattern, owner or rule reaches the report. Whether a branch
// rule requires code-owner review is not read.

import { CHECKS, DEP_ECOSYSTEMS, matchTextLines } from './catalogue.mjs';
import { normalisePythonName } from './deps.mjs';
import { readCapped } from './read.mjs';
import { stripNonCommands } from './sources.mjs';

export const STATUSES = [
  'in-workflow', 'in-task', 'configured', 'present', 'absent', 'unknown', 'not-applicable',
];
export const MAX_EVIDENCE = 5;
// Per variant, the evaluator stops collecting at this many items per kind. It keeps the count of the rest.
const MAX_COLLECT = 50;

const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const FORMAT_CHARS = /\p{Cf}/gu;

// Text from the audited repository, safe to print: no escape sequence, no control character, no
// Unicode format character (bidi override, zero-width character).
export function cleanText(value, max = 500) {
  const text = String(value).replace(ANSI, '').replace(CONTROL, '').replace(FORMAT_CHARS, '').trim();
  return text.length > max ? Array.from(text).slice(0, max).join('') : text;
}

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const normaliseRust = (name) => name.toLowerCase().replace(/_/g, '-');
const NORMALISE = { js: (n) => n, python: normalisePythonName, rust: normaliseRust };

// The dependency patterns that the variant matched, as evidence. The note is the catalogue pattern
// ("eslint", "@sentry/*"), never the name from the repository.
function depMatches(variant, deps) {
  const out = [];
  for (const eco of DEP_ECOSYSTEMS[variant.language] ?? []) {
    const norm = NORMALISE[eco];
    for (const pattern of variant.deps) {
      const prefix = pattern.endsWith('*');
      const want = norm(prefix ? pattern.slice(0, -1) : pattern);
      for (const [name, path] of deps[eco]) {
        const have = norm(name);
        if (prefix ? have.startsWith(want) : have === want) out.push({ kind: 'dep', path, note: pattern });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Probes: checks that no pattern can express

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILE = /^\.github\/actions\/.*\/action\.ya?ml$/;
// A remote action: owner/repo, an optional path, an optional @ref.
const REMOTE_USE = /^[\w.-]+\/[\w.-]+(?:\/[^@\s]*)?(?:@\S*)?$/;

function isPinned(value) {
  if (value.startsWith('docker://')) return value.includes('@sha256:');
  return /@[0-9a-f]{40}$/i.test(value);
}

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const base = (path) => path.slice(path.lastIndexOf('/') + 1);

// The "uses:" lines of every workflow file and every local action file.
function usesLines(sources) {
  return [...sources.workflow_lines, ...sources.task_lines].filter((l) => l.kind === 'uses' && (WORKFLOW_FILE.test(l.path) || ACTION_FILE.test(l.path)));
}

// Every third-party "uses:" is pinned to a 40-hex commit SHA, or a docker reference carries a
// digest. A local "./" action needs no pin. A value that is neither local nor a remote action (an
// expression, a broken prefix) is not counted: it adds one warning per file, without the value.
// An unpinned reference that is visible gives absent even when another file was not read.
function pinnedActions(ctx) {
  const unreadWorkflow = ctx.sources.unread.some((p) => WORKFLOW_FILE.test(p) || ACTION_FILE.test(p));
  const seen = new Set();
  const unpinned = [];
  const perFile = new Map();
  const odd = new Map();
  let total = 0;
  for (const line of usesLines(ctx.sources)) {
    const value = line.text;
    if (value.startsWith('./') || value.startsWith('../')) continue;
    const key = line.path + ':' + line.line;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!value.startsWith('docker://') && !REMOTE_USE.test(value)) {
      if (!odd.has(line.path)) odd.set(line.path, []);
      odd.get(line.path).push(line.line);
      continue;
    }
    total += 1;
    perFile.set(line.path, (perFile.get(line.path) ?? 0) + 1);
    if (!isPinned(value)) unpinned.push({ kind: 'text', path: line.path, line: line.line, note: 'not pinned to a commit' });
  }
  for (const [path, list] of [...odd].sort((a, b) => byCode(a[0], b[0]))) {
    ctx.warnings.push(path + ': ' + plural(list.length, 'uses: line') + ' neither a local path nor a remote action, not counted (first at line ' + list[0] + ')');
  }
  if (unpinned.length > 0) return { matched: false, definite: true, evidence: unpinned };
  if (unreadWorkflow) return { matched: false, unknown: true, evidence: [] };
  if (total === 0) return { notApplicable: true, matched: false, evidence: [] };
  const files = [...perFile].sort((a, b) => byCode(a[0], b[0]));
  const counts = files.map(([p, n]) => base(p) + ' ' + n).join(', ');
  return { matched: true, evidence: [{ kind: 'text', path: '.github', note: total + ' third-party uses: lines, all pinned (' + counts + ')' }] };
}

const CLAUDE_SETTINGS = '.claude/settings.json';

// The parsed .claude/settings.json: { data } with an object or null (no file, not read, not an
// object), or { invalid: true }. Parsed once: a second check that reads it adds no second warning,
// but each check that asks is told that the file was not read.
function claudeSettings(ctx) {
  const path = CLAUDE_SETTINGS;
  if (!ctx.files.includes(path)) return { data: null };
  if (ctx.memo.settings) {
    if (ctx.memo.settings.invalid || ctx.memo.settings.unread) ctx.markUnread(path);
    return ctx.memo.settings;
  }
  const { text } = ctx.read(path);
  if (text === null) {
    ctx.memo.settings = { data: null, unread: true };
    return ctx.memo.settings;
  }
  let data;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    ctx.warnings.push(path + ': not valid JSON');
    ctx.markUnread(path);
    ctx.memo.settings = { data: null, invalid: true };
    return ctx.memo.settings;
  }
  ctx.memo.settings = { data: data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null };
  return ctx.memo.settings;
}

// .claude/settings.json holds a "hooks" object with at least one non-empty array, and does not
// set "disableAllHooks". The evidence names the events and the number of entries of each. It never
// holds a value of another key.
function claudeHooks(ctx) {
  const path = CLAUDE_SETTINGS;
  const { data, invalid } = claudeSettings(ctx);
  if (invalid) return { matched: false, unknown: true, evidence: [] };
  if (data === null) return { matched: false, evidence: [] };
  const hooks = data.hooks;
  if (data.disableAllHooks === true) return { matched: false, definite: true, evidence: [] };
  if (hooks === null || typeof hooks !== 'object' || Array.isArray(hooks)) return { matched: false, evidence: [] };
  const counted = Object.entries(hooks)
    .map(([name, value]) => [name, Array.isArray(value) ? value.length : 0])
    .filter(([, n]) => n > 0)
    .sort((a, b) => byCode(a[0], b[0]));
  if (counted.length === 0) return { matched: false, definite: true, evidence: [] };
  const named = counted.filter(([name]) => /^[A-Za-z]+$/.test(name));
  const listed = named.slice(0, 10).map(([name, n]) => name + ' (' + n + ')');
  const more = counted.length - listed.length;
  const note = 'hooks: ' + listed.join(', ') + (more > 0 ? (listed.length > 0 ? ', and ' : '') + more + ' more' : '');
  return { matched: true, evidence: [{ kind: 'text', path, note }] };
}

// ---- check-integrity --------------------------------------------------------------------------
// Which files that judge a change are guarded from that change: by a code owner (CODEOWNERS) or by
// a Claude Code permission rule that denies edits. The evidence counts the guarded files of each
// class; it holds no pattern, owner or rule text.

// The files that judge a change, in three classes. Gate config: the CODEOWNERS file and the agent
// settings themselves, local actions, the gate script and the root task files and manifests that
// define the gate, and lint, type, format, coverage and hook config.
const GUARD_CLASSES = [
  { name: 'workflows', re: [WORKFLOW_FILE] },
  {
    name: 'tests',
    re: [
      /(?:^|\/)(?:tests?|__tests__|spec)\//, /\.(?:test|spec)\.[cm]?[jt]sx?$/, /(?:^|\/)test_[^/]+\.py$/,
      /_test\.(?:py|go|rs)$/, /\.test\.sh$/, /\.bats$/,
    ],
  },
  {
    name: 'gate config',
    re: [
      /^(?:\.github\/|docs\/)?CODEOWNERS$/, /^\.claude\/settings\.json$/, /^\.codex\/hooks\.json$/, ACTION_FILE,
      /^scripts\/check\.sh$/, /^(?:Makefile|GNUmakefile|[Jj]ustfile|\.?mise\.toml|package\.json|pyproject\.toml)$/,
      /(?:^|\/)(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.[a-z]+)?|biome\.jsonc?|\.oxlintrc\.json|tsconfig[^/]*\.json)$/,
      /(?:^|\/)(?:\.prettierrc[^/]*|prettier\.config\.[cm]?[jt]s|dprint\.jsonc?)$/,
      /(?:^|\/)(?:ruff\.toml|\.ruff\.toml|mypy\.ini|pyrightconfig\.json|\.coveragerc|codecov\.ya?ml|\.shellcheckrc|\.?rustfmt\.toml|\.?clippy\.toml)$/,
      /(?:^|\/)(?:vitest|jest)\.config\.[cm]?[jt]s$/, /^\.trunk\/trunk\.ya?ml$/, /^\.pre-commit-config\.ya?ml$/, /^lefthook\.ya?ml$/,
    ],
  },
];

// A CODEOWNERS or permission path pattern as a matcher over repo-relative paths ({ test(path) }),
// with gitignore rules as GitHub applies them to CODEOWNERS: a pattern with a "/" at its start or
// middle is anchored at the root, otherwise it matches at any depth; "*" and "?" stay inside one
// path segment, a whole "**" segment matches any number of segments, and "\" escapes a character.
// A trailing "/" matches everything below a directory; a last segment without a wildcard matches a
// file or everything below a directory of that name; a last segment with a wildcard matches that
// path only ("docs/*" matches docs/a.md, not docs/x/b.md), as GitHub documents for CODEOWNERS;
// with dirContents it also matches everything below a directory that it matches, as gitignore and
// Claude Code do. Null for an empty pattern.
// The patterns come from the audited repository, so the matcher builds no regular expression: a
// segment is matched with the two-pointer wildcard method and the segments with a table, so the
// time is bounded by the product of the lengths whatever the pattern holds.
const ANY_SEGMENTS = Symbol('**');

// A gitignore character class at segment[i] ("[abc]", "[a-z]", "[!x]" or "[^x]"): the token and the
// index of its closing "]", or null when the class does not close (then "[" is a literal).
function classToken(segment, i) {
  let j = i + 1;
  const negate = segment[j] === '!' || segment[j] === '^';
  if (negate) j += 1;
  const items = [];
  // A "]" right after the opening (or after "!") is a member, as in gitignore.
  for (let first = true; j < segment.length && (first || segment[j] !== ']'); first = false) {
    let c = segment[j];
    if (c === '\\' && j + 1 < segment.length) c = segment[++j];
    if (segment[j + 1] === '-' && j + 2 < segment.length && segment[j + 2] !== ']') {
      items.push([c, segment[j + 2]]);
      j += 3;
    } else {
      items.push([c, c]);
      j += 1;
    }
  }
  if (j >= segment.length) return null;
  return { token: { cls: items, negate }, end: j };
}

function segmentTokens(segment, classes = false) {
  if (segment === '**') return ANY_SEGMENTS;
  const tokens = [];
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    const cls = classes && c === '[' ? classToken(segment, i) : null;
    if (cls !== null) {
      tokens.push(cls.token);
      i = cls.end;
    } else if (c === '\\' && i + 1 < segment.length) tokens.push({ lit: segment[++i] });
    else if (c === '*') {
      if (tokens.at(-1)?.star !== true) tokens.push({ star: true });
    } else if (c === '?') tokens.push({ one: true });
    else tokens.push({ lit: c });
  }
  return tokens;
}

const inClass = (tok, ch) => tok.cls.some(([lo, hi]) => ch >= lo && ch <= hi) !== tok.negate;

// One segment: "*" is any run of characters, "?" one character, a class one character of the class.
function wildMatch(tokens, text) {
  let t = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < text.length) {
    const tok = tokens[t];
    if (tok !== undefined && (tok.one || tok.lit === text[s] || (tok.cls !== undefined && inClass(tok, text[s])))) {
      t += 1;
      s += 1;
    } else if (tok !== undefined && tok.star) {
      star = t;
      mark = s;
      t += 1;
    } else if (star !== -1) {
      t = star + 1;
      mark += 1;
      s = mark;
    } else {
      return false;
    }
  }
  while (tokens[t]?.star) t += 1;
  return t === tokens.length;
}

// The numbers k such that the pattern segments match the first k path segments.
function prefixMatches(pattern, parts) {
  // reach[i][k]: the first i pattern segments match the first k path segments.
  let reach = new Array(parts.length + 1).fill(false);
  reach[0] = true;
  for (const seg of pattern) {
    const next = new Array(parts.length + 1).fill(false);
    for (let k = 0; k <= parts.length; k += 1) {
      if (seg === ANY_SEGMENTS) next[k] = reach[k] || (k > 0 && next[k - 1]);
      else if (k > 0 && reach[k - 1] && wildMatch(seg, parts[k - 1])) next[k] = true;
    }
    reach = next;
  }
  return reach;
}

export function guardPattern(pattern, { dirContents = false, classes = false } = {}) {
  let p = pattern;
  const anchored = p.startsWith('/') || p.slice(0, -1).includes('/');
  p = p.replace(/^\/+/, '');
  const dirOnly = p.endsWith('/');
  p = p.replace(/\/+$/, '');
  if (p === '') return null;
  const raw = p.split('/').filter((x) => x !== '');
  // A trailing "/**" matches everything inside a directory, not a file of that name.
  if (raw.length > 1 && raw.at(-1) === '**') {
    raw.pop();
    return guardPattern((anchored ? '/' : '') + raw.join('/') + '/', { dirContents, classes });
  }
  const segments = raw.map((seg) => segmentTokens(seg, classes));
  if (!anchored) segments.unshift(ANY_SEGMENTS);
  const lastWild = (classes ? /[*?[]/ : /[*?]/).test(raw.at(-1).replace(/\\./g, ''));
  return {
    test(path) {
      const parts = path.split('/');
      const reach = prefixMatches(segments, parts);
      // reach[0] is the empty prefix, which is no file and no directory.
      if (dirOnly) return reach.slice(1, parts.length).some(Boolean);
      if (lastWild && !dirContents) return reach[parts.length];
      return reach.slice(1).some(Boolean);
    },
  };
}

// The note of a guard: the guarded share of each class that has files, such as
// "workflows 2 of 2, tests 0 of 5". Null when no class has a file.
function guardNote(prefix, isGuarded, ctx) {
  let guarded = 0;
  const parts = [];
  for (const cls of GUARD_CLASSES) {
    const files = ctx.files.filter((f) => cls.re.some((re) => re.test(f)));
    if (files.length === 0) continue;
    const n = files.filter(isGuarded).length;
    guarded += n;
    parts.push(cls.name + ' ' + n + ' of ' + files.length);
  }
  return { guarded, note: parts.length === 0 ? null : prefix + parts.join(', ') };
}

const CODEOWNERS_FILES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
// An owner: @user (an Enterprise Managed User has an underscore: @handle_short), @org/team, or
// an e-mail address.
const VALID_OWNER = /^(?:@[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)?|[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+)$/;

// The CODEOWNERS file that GitHub uses (the first of .github/, the root, docs/). A file is guarded
// when the last entry whose pattern matches it names at least one owner; an entry without an owner
// takes the ownership away. Whether a branch rule requires code-owner review is not read here.
function codeownersGuard(ctx) {
  const path = CODEOWNERS_FILES.find((p) => ctx.files.includes(p));
  if (path === undefined) return { matched: false, evidence: [] };
  const { lines } = ctx.read(path);
  if (lines === null) return { matched: false, evidence: [] };
  const rules = [];
  let catchAll = null;
  lines.forEach((raw, i) => {
    const t = raw.replace(/(?:^|\s)#.*$/, '').trim();
    if (!t) return;
    const [pattern, ...owners] = t.split(/(?<!\\)\s+/);
    // GitHub skips a line with an invalid owner; a line with no owner takes the ownership away.
    if (!owners.every((o) => VALID_OWNER.test(o))) return;
    const re = guardPattern(pattern);
    if (re === null) return;
    const owned = owners.length > 0;
    rules.push({ re, owned });
    if (owned && /^(?:\*|\*\*|\/\*\*)$/.test(pattern)) catchAll = i + 1;
  });
  const isGuarded = (file) => {
    const rule = rules.findLast((r) => r.re.test(file));
    return rule !== undefined && rule.owned;
  };
  const { guarded, note } = guardNote('owners for ', isGuarded, ctx);
  if (note === null) return { matched: false, evidence: [] };
  const item = { kind: 'text', path, note: note + (catchAll !== null ? '; a catch-all entry at line ' + catchAll : '') };
  return { matched: guarded > 0, evidence: guarded > 0 ? [item] : [] };
}

// Claude Code "permissions.deny" rules of .claude/settings.json that stop an edit, read as the
// Claude Code permission documentation describes them:
// - Edit(path) and Read(path) rules match a path; a Read rule also blocks Edit and Write there.
// - Write, NotebookEdit and MultiEdit rules guard nothing: bare, they remove one tool and Edit still
//   changes the file; with a path, Claude Code accepts the rule but never matches it.
// - Paths use gitignore rules: "/path" is anchored at the project root (the settings source);
//   "path" and "./path" are read from the current directory, taken here to be the root; a bare
//   name matches at any depth; in a deny rule "dir/**" with one directory name matches a directory
//   of that name at any depth; a pattern that matches a directory covers the files below it.
//   "//path" (absolute) and "~/path" (home) are outside the repository and are skipped.
// - A rule that starts with "!" carves its paths out of the "path" and "./path" rules of the same
//   tool before it, except out of a rule that blocks a directory as a whole ("dir/**" or "dir/").
// - A path may hold gitignore character classes ("[jt]", "[a-z]", "[!x]"); a CODEOWNERS pattern
//   may not, so guardPattern reads them only for deny rules.
// The rules work in Claude Code only, on its own file tools and the shell commands it recognises;
// a script that writes the file itself is not stopped (techniques.md says so).
const DENY_RULE = /^(Edit|Read|Write|MultiEdit|NotebookEdit)(?:\((.*)\))?$/;

// A matcher for the path of one deny rule, or null for a path outside the repository.
function denyMatcher(arg) {
  if (arg === '' || arg === '*' || arg === '**' || arg === '/**' || arg === './**') return { test: () => true, relative: false };
  if (arg.startsWith('//') || arg.startsWith('~')) return null;
  if (arg.startsWith('/')) {
    const m = guardPattern(arg, { dirContents: true, classes: true });
    return m === null ? null : { test: (p) => m.test(p), relative: false };
  }
  let rel = arg.replace(/^\.\/+/, '');
  if (rel === '') return null;
  // "dir/**" with one directory name: that directory at any depth.
  if (/^[^/]+\/\*\*$/.test(rel)) rel = '**/' + rel;
  const m = guardPattern(rel, { dirContents: true, classes: true });
  return m === null ? null : { test: (p) => m.test(p), relative: true };
}

function claudeDeny(ctx) {
  const { data, invalid } = claudeSettings(ctx);
  if (invalid) return { matched: false, unknown: true, evidence: [] };
  const deny = data?.permissions?.deny;
  if (!Array.isArray(deny)) return { matched: false, evidence: [] };
  const rules = [];
  for (const rule of deny) {
    const m = typeof rule === 'string' ? DENY_RULE.exec(rule.trim()) : null;
    if (!m) continue;
    const arg = (m[2] ?? '').trim();
    const pathRule = m[1] === 'Edit' || m[1] === 'Read';
    // A bare Write, MultiEdit or NotebookEdit rule removes that one tool; Edit still changes the
    // file, so it guards nothing. With a path, Claude Code never matches it.
    if (!pathRule) continue;
    if (arg.startsWith('!')) {
      // Claude Code reads a "!" pattern from the current directory, whatever prefix follows it.
      const carve = denyMatcher(arg.slice(1).replace(/^(?:\/+|~\/?)/, '') || '/');
      if (carve === null) continue;
      for (const r of rules) {
        // A carve-out applies to rules of its own tool only, and cannot reopen a file inside a
        // directory that a rule blocks as a whole.
        if (!r.relative || r.wholeDir || r.tool !== m[1]) continue;
        const before = r.test;
        r.test = (p) => before(p) && !carve.test(p);
      }
      continue;
    }
    const matcher = denyMatcher(arg);
    if (matcher !== null) rules.push({ ...matcher, tool: m[1], wholeDir: /\/(?:\*\*)?$/.test(arg) });
  }
  if (rules.length === 0) return { matched: false, evidence: [] };
  const { guarded, note } = guardNote('edits denied for ', (f) => rules.some((r) => r.test(f)), ctx);
  if (note === null) return { matched: false, evidence: [] };
  return { matched: guarded > 0, evidence: guarded > 0 ? [{ kind: 'text', path: CLAUDE_SETTINGS, note }] : [] };
}

const PROBES = {
  'pinned-actions': pinnedActions, 'claude-hooks': claudeHooks, 'codeowners-guard': codeownersGuard, 'claude-deny': claudeDeny,
};

// ---------------------------------------------------------------------------------------------
// Variants

// readCapped with a cache. A file that is skipped adds one warning. When the caller needs the file
// (essential), the path also goes to "unread" and the check that asked cannot say that it is absent.
function makeReader(root, warnings, markUnread) {
  const cache = new Map();
  return (path, essential = true) => {
    if (!cache.has(path)) {
      const result = readCapped(root, path);
      if (result.text === null) warnings.push(path + ': not read (' + result.skipped + ')');
      cache.set(path, { ...result, lines: result.text === null ? null : result.text.split(/\r?\n/) });
    }
    const entry = cache.get(path);
    if (essential && entry.text === null) markUnread(path);
    return entry;
  };
}

// Collects evidence items with a cap per kind, and counts the rest.
function collector() {
  const items = [];
  const counts = new Map();
  const state = { omitted: 0 };
  return {
    add(item) {
      const n = counts.get(item.kind) ?? 0;
      counts.set(item.kind, n + 1);
      if (n < MAX_COLLECT) items.push(item); else state.omitted += 1;
    },
    items,
    state,
  };
}

// The text that a command pattern may match, or null when the line cannot hold a command.
function commandText(line) {
  if (line.kind === 'uses') return 'uses: ' + line.text;
  return stripNonCommands(line.text);
}

function commandHits(commands, ctx, sink) {
  const hit = { workflow: false, task: false };
  const seen = new Set();
  const scan = (lines, where) => {
    for (const line of lines) {
      const key = where + '\0' + line.path + '\0' + line.line;
      if (seen.has(key)) continue;
      const text = commandText(line);
      if (!commands.some((re) => re.test(text))) continue;
      seen.add(key);
      hit[where] = true;
      sink.add({ kind: 'command', path: line.path, line: line.line, where });
    }
  };
  scan(ctx.sources.workflow_lines, 'workflow');
  scan(ctx.sources.task_lines, 'task');
  return hit;
}

// The linters that the "lint: enabled:" list of .trunk/trunk.yaml names: Map of name to its line.
// Only the items at the indentation of the first item count. A nested list (the "packages:" of an
// entry) is deeper and is skipped.
function trunkInfo(ctx) {
  if (ctx.memo.trunk) {
    // The parsed list is cached, but each check that depends on the file has to know when it
    // could not be read: the cached read marks the file unread for the check that asks now.
    if (ctx.memo.trunk.unread) ctx.read(ctx.memo.trunk.path);
    return ctx.memo.trunk;
  }
  const path = ctx.files.find((f) => /^\.trunk\/trunk\.ya?ml$/.test(f)) ?? null;
  const linters = new Map();
  const { lines } = path === null ? { lines: null } : ctx.read(path);
  let inLint = false;
  let enabledAt = null;
  let itemAt = null;
  (lines ?? []).forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) {
      inLint = /^lint\s*:/.test(t);
      enabledAt = null;
      itemAt = null;
      return;
    }
    if (!inLint) return;
    if (enabledAt !== null && !t.startsWith('-') && indent <= enabledAt) {
      enabledAt = null;
      itemAt = null;
    }
    if (/^enabled\s*:\s*(?:#.*)?$/.test(t)) {
      enabledAt = indent;
      itemAt = null;
      return;
    }
    if (enabledAt === null || !t.startsWith('-')) return;
    if (itemAt === null) itemAt = indent;
    if (indent !== itemAt) return;
    const m = /^-\s*["']?([A-Za-z0-9_.+-]+)(?:@[^\s"'#:]*)?["']?\s*:?\s*(?:#.*)?$/.exec(t);
    if (m && !linters.has(m[1].toLowerCase())) linters.set(m[1].toLowerCase(), i + 1);
  });
  ctx.memo.trunk = { path, linters, unread: path !== null && lines === null };
  return ctx.memo.trunk;
}

function trunkHits(variant, ctx, sink) {
  const { path, linters } = trunkInfo(ctx);
  const found = variant.trunk.linters.filter((name) => linters.has(name));
  if (found.length === 0) return { workflow: false, task: false, config: false };
  for (const name of found) sink.add({ kind: 'text', path, line: linters.get(name) });
  return { ...commandHits(variant.trunk.commands, ctx, sink), config: true };
}

function textHits(variant, ctx, sink) {
  let found = false;
  for (const detector of variant.text) {
    for (const path of ctx.files) {
      if (!detector.file.test(path)) continue;
      const { lines } = ctx.read(path);
      if (lines === null) continue;
      // One item per detector and file: the first matching line.
      for (const n of matchTextLines(detector, lines)) {
        found = true;
        sink.add({ kind: 'text', path, line: n });
        break;
      }
    }
  }
  return found;
}

function lineCount(lines) {
  const n = lines.at(-1) === '' ? lines.length - 1 : lines.length;
  return n + (n === 1 ? ' line' : ' lines');
}

// The note of a file of the ci check: the events of a workflow, or that a file of another CI
// system was not read.
function ciNote(path, ctx) {
  if (ctx.sources.other_ci.includes(path)) return 'not read';
  const workflow = ctx.sources.workflows.find((w) => w.path === path);
  if (!workflow) return undefined;
  if (workflow.events === null) return ctx.sources.unread.includes(path) ? 'not read' : 'events: not understood';
  return 'events: ' + (workflow.events.length > 0 ? workflow.events.join(', ') : 'none');
}

function fileHits(variant, ctx, sink) {
  // Each file once, also when two patterns match it. For a shallowFirst check the files nearest the
  // root come first, so that the collector's limit keeps them.
  const depth = (path) => path.split('/').length;
  const paths = [...new Set(variant.files.flatMap((re) => ctx.files.filter((path) => re.test(path))))];
  if (ctx.shallowFirst) paths.sort((a, b) => depth(a) - depth(b) || byCode(a, b));
  for (const path of paths) {
    const item = { kind: 'file', path };
    if (ctx.currentId === 'ci') {
      const note = ciNote(path, ctx);
      if (note !== undefined) item.note = note;
    }
    if (variant.countLines) {
      const { lines, skipped } = ctx.read(path, false);
      item.note = lines === null ? 'not counted: ' + skipped : lineCount(lines);
    }
    sink.add(item);
  }
  return paths.length > 0;
}

// A "pairs" detector: a path that matches "file" counts when a path in its directory or below
// matches "with". One evidence item per counted file.
function pairHits(variant, ctx, sink) {
  let found = false;
  for (const pair of variant.pairs) {
    for (const path of ctx.files) {
      if (!pair.file.test(path)) continue;
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
      if (!ctx.files.some((f) => f !== path && f.startsWith(dir) && pair.with.test(f))) continue;
      found = true;
      sink.add({ kind: 'file', path });
    }
  }
  return found;
}

// One variant: its evidence and which kinds of hit it has.
function runVariant(variant, ctx) {
  const sink = collector();
  const hit = { workflow: false, task: false, config: false };
  const result = { unknown: false, definite: false, notApplicable: false };
  if (variant.probe) {
    const probe = PROBES[variant.probe](ctx);
    result.notApplicable = Boolean(probe.notApplicable);
    result.unknown = Boolean(probe.unknown);
    result.definite = Boolean(probe.definite);
    hit.config = probe.matched;
    for (const item of probe.evidence) sink.add(item);
  }
  if (variant.deps) {
    const found = depMatches(variant, ctx.deps);
    for (const item of found) sink.add(item);
    hit.config ||= found.length > 0;
  }
  if (variant.files) hit.config = fileHits(variant, ctx, sink) || hit.config;
  if (variant.pairs) hit.config = pairHits(variant, ctx, sink) || hit.config;
  if (variant.text) hit.config = textHits(variant, ctx, sink) || hit.config;
  if (variant.commands) Object.assign(hit, commandHits(variant.commands, ctx, sink));
  if (variant.trunk) {
    const found = trunkHits(variant, ctx, sink);
    hit.workflow ||= found.workflow;
    hit.task ||= found.task;
    hit.config ||= found.config;
  }
  const evidence = sink.items.map((item) => ({ ...item, label: variant.label }));
  return { hit, evidence, omitted: sink.state.omitted, ...result };
}

function statusOf(results, def, ctx) {
  const workflow = results.some((r) => r.hit.workflow);
  const task = results.some((r) => r.hit.task);
  const config = results.some((r) => r.hit.config);
  let status;
  if (def.kind === 'tool') {
    status = workflow ? 'in-workflow' : task ? 'in-task' : config ? 'configured' : 'absent';
    if (ctx.sourcesUnread && status !== 'in-workflow') return 'unknown';
  } else {
    status = workflow || task || config ? 'present' : 'absent';
  }
  if (status !== 'absent' || results.some((r) => r.definite)) return status;
  const commands = results.some((r) => r.variant.commands || r.variant.trunk);
  const deps = results.some((r) => r.variant.deps);
  const unknown = ctx.truncated || ctx.state.ownUnread || results.some((r) => r.unknown)
    || (ctx.sourcesUnread && commands) || (ctx.depsUnread && deps);
  return unknown ? 'unknown' : 'absent';
}

function shape(item) {
  const out = { kind: item.kind, label: cleanText(item.label, 80), path: cleanText(item.path, 500) };
  if (item.line !== undefined) out.line = item.line;
  if (item.where !== undefined) out.where = item.where;
  if (item.note !== undefined) out.note = cleanText(item.note, 300);
  return out;
}

// Workflow commands first, then task commands, text, files and dependencies.
const ORDER = { 'command:workflow': 0, 'command:task': 1, text: 2, file: 3, dep: 4 };
const orderOf = (item) => ORDER[item.kind === 'command' ? 'command:' + item.where : item.kind];

function compareEvidence(a, b) {
  return orderOf(a) - orderOf(b) || byCode(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || byCode(a.label, b.label);
}

// At most "cap" items, without repeats. The items are sorted first, so that the cap drops the
// weakest evidence: a status of in-workflow always keeps a command that a workflow line holds.
function capEvidence(results, cap, shallowFirst = false) {
  // shallowFirst: the files nearest the root survive the cap (a root AGENTS.md before .cursor/rules/*).
  const depth = (item) => item.path.split('/').length;
  const compare = shallowFirst ? (a, b) => depth(a) - depth(b) || compareEvidence(a, b) : compareEvidence;
  const seen = new Set();
  const evidence = [];
  let omitted = results.reduce((n, r) => n + r.omitted, 0);
  const sorted = results.flatMap((r) => r.evidence.map(shape)).sort(compare);
  for (const item of sorted) {
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (evidence.length < cap) evidence.push(item); else omitted += 1;
  }
  return { evidence, omitted };
}

function evaluateCheck(def, ctx) {
  const info = { id: def.id, group: def.group, tier: def.tier, kind: def.kind, title: def.title, catches: def.catches };
  const anyLanguage = def.languages.includes('any');
  const covered = anyLanguage ? [] : def.languages.filter((l) => ctx.languages.includes(l));
  const active = def.variants.filter((v) => v.language === 'any' || ctx.languages.includes(v.language));
  const specificOnly = anyLanguage && def.variants.every((v) => v.language !== 'any');
  if ((!anyLanguage && covered.length === 0) || (specificOnly && active.length === 0)) {
    // A truncated scan may not have reached a file of this language.
    return { ...info, applies: false, status: ctx.truncated ? 'unknown' : 'not-applicable', languages: [], evidence: [] };
  }
  ctx.currentId = def.id;
  ctx.shallowFirst = def.shallowFirst === true;
  ctx.state = { ownUnread: false };
  const results = active.map((variant) => ({ variant, ...runVariant(variant, ctx) }));
  if (results.length > 0 && results.every((r) => r.notApplicable)) {
    return { ...info, applies: false, status: 'not-applicable', languages: covered, evidence: [] };
  }
  const check = { ...info, applies: true, status: statusOf(results, def, ctx), languages: covered };
  if (covered.length >= 2) {
    check.per_language = covered.map((language) => ({
      language,
      status: statusOf(results.filter((r) => r.variant.language === language || r.variant.language === 'any'), def, ctx),
    }));
  }
  const { evidence, omitted } = capEvidence(results, def.maxEvidence ?? MAX_EVIDENCE, def.shallowFirst === true);
  check.evidence = evidence;
  if (omitted > 0) check.evidence_omitted = omitted;
  return check;
}

export function evaluate({ root, files, languages, sources, deps, truncated = false, warnings = [], unread = [] }) {
  const unreadFiles = new Set([...sources.unread, ...(deps.unread ?? [])]);
  const ctx = {
    files, languages, sources, deps, truncated, warnings,
    sourcesUnread: sources.unread.length > 0,
    depsUnread: (deps.unread ?? []).length > 0,
    memo: {},
    state: { ownUnread: false },
    currentId: null,
    markUnread: (path) => {
      unreadFiles.add(path);
      ctx.state.ownUnread = true;
    },
  };
  ctx.read = makeReader(root, warnings, ctx.markUnread);
  const checks = CHECKS.map((def) => evaluateCheck(def, ctx));
  for (const path of [...unreadFiles].sort(byCode)) if (!unread.includes(path)) unread.push(path);
  return checks;
}

// Baseline checks that some detected language lacks: below in-workflow for a 'tool' check, below
// present for a 'property' check. "languages" names those languages (empty for a check that does
// not depend on a language). "status" is the status of the check itself, the same value as in
// the groups and in the summary counts: a report gives one id one status. A gap of a check with
// several languages also has per_language: the status of each language that is below the bar,
// which may be lower than the status of the check (the check has the best status over its
// languages).
// A gap means "not visibly run by a workflow line": an in-task gap is normal for a repository
// whose workflow calls one gate command, and the agent resolves it.
export function baselineGaps(checks) {
  const gaps = [];
  for (const check of checks) {
    if (check.tier !== 'baseline' || !check.applies) continue;
    const wired = check.kind === 'tool' ? 'in-workflow' : 'present';
    const entries = check.per_language ?? [{ language: null, status: check.status }];
    const low = entries.filter((e) => e.status !== wired);
    if (low.length === 0) continue;
    gaps.push({
      id: check.id,
      group: check.group,
      tier: 'baseline',
      status: check.status,
      languages: check.per_language ? low.map((e) => e.language) : (check.languages.length > 0 ? check.languages : ['any']),
      catches: check.catches,
      ...(check.per_language ? { per_language: low } : {}),
    });
  }
  return gaps;
}
