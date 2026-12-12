// The command lines of a repository, as facts the script can read exactly. No network. Nothing
// from the audited repository is executed.
//
//   const sources = collectSources(root, files);
//   sources.workflows       [{ path, events }] for every .github/workflows/*.yml and *.yaml, sorted
//   sources.other_ci        CI files of other systems that exist (never read)
//   sources.workflow_lines  Line[] from the workflow files
//   sources.task_lines      Line[] from local action files and local task sources
//   sources.unread          workflow, action and task-source files that readCapped skipped
//   sources.warnings        fixed messages that name a path; never a parser's message
//   Line                    { path, line, text, kind }  (line is 1-based; kind is 'run', 'uses' or
//                           'task'). The text is for pattern matching and never reaches the report.
//
// This module decides nothing about what CI runs. It follows no reference: not "npm run x",
// not "make x", not a script path. It reports where text sits. The agent confirms the wiring.
//
// Reading rules for a workflow file and for a local action file (.github/actions/**/action.yml):
//   Only two things are lines. The value of a "run:" key, and the value of a "uses:" key.
//   Names, "if:", "env:", "with:", paths, prompt text and job ids are not lines.
//   - "run:" counts as a step key: in an item of a "steps:" list, after "- " or at the
//     indentation of the step's other keys. A "run:" key nested deeper (under "env:" or "with:"),
//     in a list that another key owns (for example "strategy.matrix.include:") or outside a list
//     item is not a line. "uses:" counts in the same places and also directly under "jobs.<id>"
//     (a reusable workflow call).
//   - A plain scalar ends at " #". A fully quoted scalar loses its quotes.
//   - A block scalar header is "|" or ">" with an optional indentation digit and chomping sign in
//     either order and an optional comment. The block ends at the first non-blank line that is
//     indented no more than its key. The block of every other key is skipped, so a "prompt: |"
//     never yields a line. In a "run:" block a line that ends with a backslash joins the next
//     line (the Line keeps the first line's number). Blank lines and lines that start with "#"
//     are dropped. In a folded block (">") consecutive lines of the same indentation are one
//     command, as YAML joins them with a space; a blank line or a deeper line ends it.
//   Lines of workflow files go to workflow_lines. Lines of local action files go to task_lines,
//   because an action runs only when something uses it; their kind stays 'run' or 'uses'.
//   Limits: a flow-style step ("- {run: x}"), a multi-line plain or quoted scalar, an anchor or
//   an alias is not read. This is indentation tracking, not a YAML parser.
//
// workflowEvents reads the "on:" key at the top level: a block mapping, a block sequence, a
// one-line flow sequence, a plain scalar or a one-line flow mapping. Any other shape gives null.
//
// Local task sources, each read through readCapped, at any depth. A file that readCapped skips
// goes to unread.
//   package.json      each "scripts" entry is one Line (kind 'task'); not valid JSON is a warning
//                     and the file goes to unread
//   Makefile, makefile, GNUmakefile, *.mk, justfile, Justfile, .justfile, mise.toml, .mise.toml,
//   Taskfile.yml, Taskfile.yaml, tox.ini, .pre-commit-config.yaml/.yml, lefthook.yml/.yaml,
//   .lefthook.yml/.yaml and every file directly in a .husky directory
//                     every non-blank line that does not start with "#" is a Line; a line that
//                     ends with a backslash joins the next line
//   shell scripts     .sh and .bash files at the root or below scripts, bin, tools, ci, .ci,
//                     .github, build or hack, except test scripts (a basename such as test_x.sh or
//                     x.test.sh, or a directory named test, tests or __tests__). At most 300 are
//                     read, in sorted order. The rest add one warning and go to unread, so the
//                     report is incomplete.
//   Not read: .mise/tasks, Rakefile, Gradle, Maven, "include" in a Makefile, remote actions.
//   A package.json or Makefile inside a test fixture counts like any other: the agent confirms.
//
// A Line text is cut to MAX_LINE_CHARS characters, so that a pattern cannot run for long on a
// huge generated line. A tool named after that point is not seen.

import { readCapped } from './read.mjs';

export const MAX_LINE_CHARS = 10000;
export const MAX_SHELL_SCRIPTS = 300;

const WORKFLOW_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_RE = /^\.github\/actions\/.*\/action\.ya?ml$/;
const OTHER_CI = [
  '.buildkite/pipeline.yml', '.circleci/config.yml', '.gitlab-ci.yml', '.travis.yml',
  'azure-pipelines.yml', 'bitbucket-pipelines.yml', 'Jenkinsfile',
];
const TASK_BASENAMES = new Set([
  'Makefile', 'makefile', 'GNUmakefile', 'justfile', 'Justfile', '.justfile', 'mise.toml', '.mise.toml',
  'Taskfile.yml', 'Taskfile.yaml', 'tox.ini', '.pre-commit-config.yaml', '.pre-commit-config.yml',
  'lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml',
]);
const SHELL_DIRS = new Set(['scripts', 'bin', 'tools', 'ci', '.ci', '.github', 'build', 'hack']);
const TEST_SCRIPT_RE = /(^test[_-]|[._-]test\.|_test\.)/;
const TEST_DIRS = new Set(['test', 'tests', '__tests__']);
const BLOCK_HEADER_RE = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:[ \t]+#.*)?[ \t]*$/;
const KEY_RE = /^( *)((?:-[ \t]+)*)(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_.-]+))[ \t]*:(?:[ \t]+(.*))?$/;
const EVENT_RE = /^[a-z_]+$/;

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const clip = (s) => (s.length > MAX_LINE_CHARS ? s.slice(0, MAX_LINE_CHARS) : s);
const stripBom = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
const splitLines = (text) => stripBom(text).split(/\r?\n/);

// ---- YAML scalars -------------------------------------------------------------------------

// The value of a scalar on one line: quotes removed from a fully quoted value, " #" comment cut
// from a plain one. A quoted value that does not close on the line gives the text after the quote.
function scalarValue(raw) {
  const v = raw.trim();
  const q = v[0];
  if (q !== '"' && q !== "'") return v.replace(/\s+#.*$/, '').trim();
  let out = '';
  for (let i = 1; i < v.length; i += 1) {
    const c = v[i];
    if (q === '"' && c === '\\' && i + 1 < v.length) {
      const next = v[i + 1];
      out += next === '"' || next === '\\' ? next : c + next;
      i += 1;
    } else if (q === "'" && c === "'" && v[i + 1] === "'") {
      out += "'";
      i += 1;
    } else if (c === q) {
      const rest = v.slice(i + 1).trim();
      return rest === '' || rest.startsWith('#') ? out : v.replace(/\s+#.*$/, '').trim();
    } else {
      out += c;
    }
  }
  return out;
}

// ---- workflow and action files -------------------------------------------------------------

// Joins lines that end with a backslash. Feed lines in order; call flush at the end of a block.
function makeJoiner(emit) {
  let pending = null;
  return {
    add(lineNo, text) {
      const cont = /\\$/.test(text);
      const body = cont ? text.slice(0, -1).trimEnd() : text;
      if (pending) {
        pending.text = pending.text ? pending.text + ' ' + body : body;
      } else {
        pending = { line: lineNo, text: body };
      }
      if (!cont) this.flush();
    },
    flush() {
      if (pending && pending.text.trim()) emit(pending.line, clip(pending.text.trim()));
      pending = null;
    },
  };
}

// A folded block (">"): YAML joins consecutive lines of the same indentation with a space, so
// they are one command. A blank line ends the paragraph (the caller flushes). A line that is
// indented more than the first content line keeps its own line.
function makeFolder(emit) {
  let pending = null;
  let base = null;
  return {
    add(lineNo, text, indent) {
      if (base === null) base = indent;
      if (indent > base) {
        this.flush();
        emit(lineNo, clip(text));
        return;
      }
      const body = text.replace(/\\$/, '').trimEnd();
      if (pending) pending.text += ' ' + body;
      else pending = { line: lineNo, text: body };
    },
    flush() {
      if (pending && pending.text.trim()) emit(pending.line, clip(pending.text.trim()));
      pending = null;
    },
  };
}

export function yamlLines(text) {
  const out = [];
  const stack = []; // list items that are open: { dash, key } columns, and step: an item of "steps:"
  const keys = []; // mapping keys that are open: { col, name }
  let block = null; // { col, joiner } for a block scalar that is open
  splitLines(text).forEach((raw, i) => {
    const lineNo = i + 1;
    const t = raw.trim();
    if (block) {
      if (!t) {
        block.joiner?.flush();
        return;
      }
      const indent = raw.length - raw.trimStart().length;
      if (indent > block.col) {
        // In a folded block a "#" line folds into the command, where the shell reads it as a
        // comment that runs to the end of the folded line; stripNonCommands cuts it there.
        if (block.joiner && (block.folded || !t.startsWith('#'))) block.joiner.add(lineNo, t, indent);
        return;
      }
      block.joiner?.flush();
      block = null;
    }
    if (!t || t.startsWith('#')) return;
    const lead = /^( *)((?:-[ \t]+)*)/.exec(raw);
    const n = lead[1].length;
    const keyCol = n + lead[2].length;
    if (lead[2]) {
      while (stack.length && stack[stack.length - 1].dash >= n) stack.pop();
      // The key that owns this list is the nearest open key at or left of the dash. Only an item
      // of a "steps:" list is a step; an item of "matrix.include:" or of a "with:" list is data.
      while (keys.length && keys[keys.length - 1].col > n) keys.pop();
      const owner = keys[keys.length - 1];
      stack.push({ dash: n, key: keyCol, step: owner !== undefined && owner.name === 'steps' });
    } else {
      while (stack.length && stack[stack.length - 1].key > n) stack.pop();
    }
    const m = KEY_RE.exec(raw);
    if (!m) return;
    const name = m[3] ?? m[4] ?? m[5];
    const value = (m[6] ?? '').trim();
    while (keys.length && keys[keys.length - 1].col >= keyCol) keys.pop();
    const top = stack[stack.length - 1];
    const atStepKey = top !== undefined && top.step && (Boolean(lead[2]) || top.key === n);
    // A job that calls a reusable workflow: "uses:" directly under jobs.<id>, outside any list.
    const jobCall = stack.length === 0 && keys.length === 2 && keys[0].name === 'jobs' && keys[0].col === 0;
    keys.push({ col: keyCol, name });
    const wanted = (name === 'run' && atStepKey) || (name === 'uses' && (atStepKey || jobCall));
    if (BLOCK_HEADER_RE.test(value)) {
      const folded = value[0] === '>';
      const emit = (line, text2) => out.push({ line, text: text2, kind: 'run' });
      const joiner = wanted && name === 'run' ? (folded ? makeFolder(emit) : makeJoiner(emit)) : null;
      block = { col: keyCol, joiner, folded };
      return;
    }
    if (!wanted || !value) return;
    const v = scalarValue(value);
    if (v) out.push({ line: lineNo, text: clip(v), kind: name });
  });
  block?.joiner?.flush();
  return out;
}

// ---- on: events ----------------------------------------------------------------------------

// Splits a flow collection body at commas of bracket depth 0 and returns the entries, or null
// when brackets or quotes do not balance.
function flowEntries(body) {
  const entries = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      if (c === '\\' && quote === '"') i += 1;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '[' || c === '{') {
      depth += 1;
    } else if (c === ']' || c === '}') {
      depth -= 1;
      if (depth < 0) return null;
    } else if (c === ',' && depth === 0) {
      entries.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (quote || depth !== 0) return null;
  entries.push(body.slice(start));
  return entries.map((e) => e.trim()).filter((e) => e !== '');
}

function unquote(s) {
  const v = s.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) return v.slice(1, -1);
  return v;
}

// The key of a flow mapping entry: the text before the first colon outside quotes.
function flowKey(entry) {
  let quote = null;
  for (let i = 0; i < entry.length; i += 1) {
    const c = entry[i];
    if (quote) {
      if (c === '\\' && quote === '"') i += 1;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ':' && (i + 1 === entry.length || /[ \t]/.test(entry[i + 1]))) {
      return unquote(entry.slice(0, i));
    }
  }
  return unquote(entry);
}

function checkedEvents(names) {
  if (names === null || !names.every((n) => EVENT_RE.test(n))) return null;
  return [...new Set(names)].sort(byCode);
}

function blockEvents(lines, from) {
  let indent = -1;
  const names = [];
  let sequence = null;
  for (let i = from; i < lines.length; i += 1) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t || t.startsWith('#')) continue;
    const n = raw.length - raw.trimStart().length;
    if (n === 0) break;
    if (indent === -1) {
      indent = n;
      sequence = t.startsWith('-') && (t.length === 1 || /[ \t]/.test(t[1]));
    }
    if (n < indent) return null;
    if (n > indent) continue;
    if (sequence) {
      if (!(t.startsWith('-') && /[ \t]/.test(t[1] ?? ''))) return null;
      names.push(unquote(t.slice(1).replace(/\s+#.*$/, '')));
    } else {
      const km = /^(?:"([^"]*)"|'([^']*)'|([^\s:#"'&*][^:]*?))[ \t]*:(?:[ \t]|$)/.exec(t);
      if (!km) return null;
      names.push(km[1] ?? km[2] ?? km[3]);
    }
  }
  return indent === -1 ? null : checkedEvents(names);
}

export function workflowEvents(text) {
  const lines = splitLines(text);
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(?:on|"on"|'on'|true)[ \t]*:(?:[ \t]+(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const value = (m[1] ?? '').replace(/(^|\s)#.*$/, '').trim();
    if (value === '') return blockEvents(lines, i + 1);
    if (/^[&*!|>]/.test(value)) return null;
    if (value[0] === '[') {
      if (value[value.length - 1] !== ']') return null;
      const entries = flowEntries(value.slice(1, -1));
      return checkedEvents(entries === null ? null : entries.map(unquote));
    }
    if (value[0] === '{') {
      if (value[value.length - 1] !== '}') return null;
      const entries = flowEntries(value.slice(1, -1));
      return checkedEvents(entries === null ? null : entries.map(flowKey));
    }
    return checkedEvents([unquote(value)]);
  }
  return null;
}

// ---- local task sources --------------------------------------------------------------------

// Every non-blank line that does not start with "#", with backslash continuations joined.
function plainLines(text) {
  const out = [];
  const joiner = makeJoiner((line, t) => out.push({ line, text: t, kind: 'task' }));
  splitLines(text).forEach((raw, i) => {
    const t = raw.trim();
    if (!t) joiner.flush();
    else if (!t.startsWith('#')) joiner.add(i + 1, t);
  });
  joiner.flush();
  return out;
}

function packageLines(text) {
  let data;
  try {
    data = JSON.parse(stripBom(text));
  } catch {
    return null;
  }
  const scripts = data && typeof data === 'object' && !Array.isArray(data) ? data.scripts : null;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
  const lines = splitLines(text);
  const scriptsAt = Math.max(0, lines.findIndex((l) => /"scripts"\s*:/.test(l)));
  const out = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== 'string') continue;
    const key = JSON.stringify(name);
    const hasKey = (l) => {
      const idx = l.indexOf(key);
      return idx !== -1 && /^\s*:/.test(l.slice(idx + key.length));
    };
    let at = lines.findIndex((l, i) => i >= scriptsAt && hasKey(l));
    if (at === -1) at = lines.findIndex(hasKey);
    out.push({ line: at === -1 ? 1 : at + 1, text: clip(command), kind: 'task' });
  }
  return out;
}

function taskKind(path) {
  const base = baseName(path);
  if (base === 'package.json') return 'package';
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  if (TASK_BASENAMES.has(base) || (base.endsWith('.mk') && base.length > 3)) return 'text';
  if (dir === '.husky' || dir.endsWith('/.husky')) return 'text';
  if (!/\.(?:sh|bash)$/.test(base)) return null;
  const segments = path.split('/');
  if (segments.length > 1 && !SHELL_DIRS.has(segments[0])) return null;
  if (TEST_SCRIPT_RE.test(base) || segments.slice(0, -1).some((s) => TEST_DIRS.has(s))) return null;
  return 'shell';
}

// ---- collect -------------------------------------------------------------------------------

export function collectSources(root, files) {
  const sorted = [...new Set(files)].sort(byCode);
  const result = {
    workflows: [],
    other_ci: sorted.filter((p) => OTHER_CI.includes(p)),
    workflow_lines: [],
    task_lines: [],
    unread: [],
    warnings: [],
  };
  const unread = new Set();
  const read = (path) => {
    const { text, skipped } = readCapped(root, path);
    if (text === null) {
      unread.add(path);
      result.warnings.push(path + ': not read (' + skipped + ')');
    }
    return text;
  };
  const add = (target, path, lines) => {
    for (const l of lines) target.push({ path, line: l.line, text: l.text, kind: l.kind });
  };
  const shell = [];
  for (const path of sorted) {
    if (WORKFLOW_RE.test(path)) {
      const text = read(path);
      result.workflows.push({ path, events: text === null ? null : workflowEvents(text) });
      if (text !== null) add(result.workflow_lines, path, yamlLines(text));
    } else if (ACTION_RE.test(path)) {
      const text = read(path);
      if (text !== null) add(result.task_lines, path, yamlLines(text));
    } else {
      const kind = taskKind(path);
      if (kind === 'shell') shell.push(path);
      else if (kind !== null) {
        const text = read(path);
        if (text === null) continue;
        let lines = kind === 'package' ? packageLines(text) : plainLines(text);
        if (lines === null) {
          unread.add(path);
          result.warnings.push(path + ': not valid JSON');
          lines = [];
        }
        add(result.task_lines, path, lines);
      }
    }
  }
  for (const path of shell.slice(0, MAX_SHELL_SCRIPTS)) {
    const text = read(path);
    if (text !== null) add(result.task_lines, path, plainLines(text));
  }
  // The scripts beyond the limit were not read: they go to unread, so that a tool that only one
  // of them runs reads "unknown" and the report is incomplete.
  for (const path of shell.slice(MAX_SHELL_SCRIPTS)) unread.add(path);
  if (shell.length > MAX_SHELL_SCRIPTS) {
    result.warnings.push((shell.length - MAX_SHELL_SCRIPTS) + ' shell scripts beyond the first ' + MAX_SHELL_SCRIPTS + ' were not read');
  }
  result.unread = [...unread].sort(byCode);
  return result;
}

// ---- stripNonCommands ----------------------------------------------------------------------

// Text that names a tool without running it: a shell comment, echo and printf spans, package installs,
// "command -v X", "which X", "type X", "hash X", a command from NON_RUNNING (a "for x in a b" word
// list, cp, mv, grep, git and similar) and a command that asks a tool for "--version", "-V" or
// "--help". A span runs to the next unquoted ";", "&", "|" or newline. Redirects such as "2>&1" and "&>" are not separators. Quotes and backslashes are
// tracked; command substitution, here documents and subshells are not.
const PREFIX_WORDS = new Set([
  'sudo', 'time', 'exec', 'nohup', 'env', 'builtin', 'if', 'then', 'else', 'elif', 'do', 'while',
  'until', '!', '{', '(',
]);
const INSTALL_FORMS = new Set(['install', 'add', 'i']);
const INSTALLERS = new Set([
  'apt', 'apt-get', 'brew', 'dnf', 'yum', 'apk', 'pip', 'pip3', 'pipx', 'uv', 'npm', 'pnpm', 'yarn',
  'bun', 'cargo', 'gem', 'go',
]);
const NOT_INSTALL_WORDS = new Set(['run', 'run-script', 'exec', 'x', 'dlx', 'test']);
// Commands that name a tool without running it: a word list ("for tool in shellcheck jq"), a file
// operation ("cp x scripts/check.sh"), a search ("grep shellcheck x"), a test of a path, and git
// ("git add scripts/check.sh").
const NON_RUNNING = new Set([
  'for', 'select', 'case', 'git', 'cp', 'mv', 'ln', 'ls', 'cat', 'head', 'tail', 'wc', 'diff', 'cmp', 'rm',
  'rmdir', 'mkdir', 'touch', 'chmod', 'chown', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'test', '[', '[[',
  'export', 'unset', 'local', 'readonly', 'declare', 'cd', 'pushd', 'popd', 'read',
]);
// An argument that asks a tool to describe itself and not to run: "shellcheck --version".
const PROBE_ARGS = new Set(['--version', '-V', '--help']);

function splitSegments(text) {
  const parts = [];
  let quote = null;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i += 1;
      else if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      i += 1;
      continue;
    }
    const redirect = c === '&' && (text[i - 1] === '>' || text[i - 1] === '<' || text[i + 1] === '>');
    if ((c === ';' || c === '|' || c === '&' || c === '\n') && !redirect) {
      let end = i + 1;
      while (end < text.length && /[;|&\n]/.test(text[end]) && !(text[end] === '&' && text[end + 1] === '>')) end += 1;
      parts.push({ text: text.slice(start, i), sep: text.slice(i, end) });
      start = end;
      i = end;
      continue;
    }
    i += 1;
  }
  parts.push({ text: text.slice(start), sep: '' });
  return parts;
}

function words(segment) {
  const out = [];
  let cur = '';
  let quote = null;
  let any = false;
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < segment.length) cur += segment[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      any = true;
    } else if (c === '\\' && i + 1 < segment.length) {
      cur += segment[++i];
      any = true;
    } else if (/\s/.test(c)) {
      if (any || cur) out.push(cur);
      cur = '';
      any = false;
    } else {
      cur += c;
    }
  }
  if (any || cur) out.push(cur);
  return out;
}

function isInstall(word, args) {
  if (!INSTALLERS.has(word)) return false;
  for (const a of args) {
    if (a === '--') return false;
    if (a.startsWith('-')) continue;
    if (INSTALL_FORMS.has(a)) return true;
    if (NOT_INSTALL_WORDS.has(a)) return false;
  }
  return false;
}

function isNonCommand(segment) {
  const toks = words(segment);
  let i = 0;
  while (i < toks.length) {
    const w = toks[i].replace(/^[@+-]+(?=[A-Za-z])/, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || PREFIX_WORDS.has(w)) i += 1;
    else if (i > 0 && toks[i - 1] === 'sudo' && toks[i].startsWith('-')) i += 1;
    else break;
  }
  if (i >= toks.length) return false;
  const word = baseName(toks[i].replace(/^[@+-]+(?=[A-Za-z])/, ''));
  const args = toks.slice(i + 1);
  if (word === 'echo' || word === 'printf' || word === 'which' || word === 'type' || word === 'hash') return true;
  if (NON_RUNNING.has(word) || args.some((a) => PROBE_ARGS.has(a))) return true;
  if (word === 'command') return /^-[A-Za-z]*[vV][A-Za-z]*$/.test(args[0] ?? '');
  if (/^python3?(?:\.\d+)?$/.test(word)) return args[0] === '-m' && isInstall(args[1], args.slice(2));
  return isInstall(word, args);
}

// Cuts an unquoted shell comment: a "#" at the start of a word, up to the end of the line. A "#"
// inside quotes, after a backslash or inside a word ("$#", "a#b", a URL fragment) stays.
function stripComments(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\' && quote === '"' && i + 1 < text.length) out += text[++i];
      else if (c === quote) quote = null;
    } else if (c === '\\' && i + 1 < text.length) {
      out += c + text[++i];
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) {
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length) out += '\n';
    } else {
      out += c;
    }
  }
  return out;
}

export function stripNonCommands(text) {
  return splitSegments(stripComments(text)).map((p) => (isNonCommand(p.text) ? '' : p.text) + p.sep).join('');
}
