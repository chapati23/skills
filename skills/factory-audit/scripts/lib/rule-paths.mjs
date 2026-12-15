// Checks that the repository paths and package scripts that the rule files name exist. Step 6 of
// SKILL.md uses the result for the verdict "delete". Pure except for reads of the rule files
// through readCapped and an lstat of each named path. Nothing is executed. No text of a rule
// reaches the result: it holds the rule file, a line number and the kind of name that is missing.
//
//   checkRulePaths(root, ruleFiles)
//     ruleFiles   repo-relative paths: the evidence files of the agent-rules check, then the
//                 review guide
//   Result {
//     files_checked   rule files that were read
//     names_checked   names that were tested
//     missing         [{ path, line, kind }], kind 'path' or 'package script', in file and line
//                     order, at most MAX_MISSING items
//     missing_omitted the count of the rest
//     not_read        [{ path, reason }]: rule files that were not read
//   }
//
// What is a name. Only the text of inline code spans (`...`) and the targets of Markdown links,
// outside fenced code blocks, is read. A word of a code span is a path when it has a "/", has
// only path characters (no glob, variable, placeholder, "~" or ":"), does not start with "/" or
// "@", has no ".." segment, and ends with a known file extension (EXTENSIONS) or a "/". A link target is a path under
// the same conditions, after its "#fragment" is dropped; a target with a scheme is not. A path
// exists when the file or directory is on disk, either from the root or from the directory of
// the rule file. A path that a .gitignore file (at the root, or in a directory above the rule
// file) ignores is not missing: it is generated or local. A path whose first part looks like a host name (docs.example.com/x.md) and is
// not on disk is skipped. A path into a directory that the scan skips (.git, node_modules and the
// like) is skipped.
// A package script is the name after "npm run", "pnpm run", "yarn run" or "bun run" in a code
// span without a workspace flag (-w, --workspace, --filter, -C, --prefix, --dir). It is missing
// when the root package.json, read as JSON, has a "scripts" object without that name. Without a
// readable root package.json, no package script is checked.
// Limits: a generated path that no .gitignore names is missing until it is built. The agent reads each line before it
// writes "delete".

import { lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { SKIP_DIRS } from '../../../ci-setup/scripts/lib/signals.mjs';
import { guardPattern } from './evaluate.mjs';
import { readCapped } from './read.mjs';

export const MAX_MISSING = 50;

const PATH_CHARS = /^[A-Za-z0-9_.@+-][A-Za-z0-9_./@+-]*$/;
// File extensions that a rule names in practice. A dotted name with another ending, such as a
// cloud role (roles/logging.logWriter), is not a path.
const EXTENSIONS = new Set(('md mdx txt rst adoc json jsonc json5 yaml yml toml ini cfg conf env lock js mjs cjs ts mts cts tsx jsx '
  + 'vue svelte astro css scss html py pyi rs sh bash zsh fish go java kt rb php c h cc cpp hpp swift sql graphql gql proto tf '
  + 'hcl nix xml svg png jpg csv lean tla qnt als dfy v thy pproj p sol').split(' '));
const hasExtension = (w) => {
  const name = w.slice(w.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && EXTENSIONS.has(name.slice(dot + 1));
};
const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const RUN = /(?<![\w@.-])(?:npm|pnpm|yarn|bun)\s+run(?:-script)?\s+([A-Za-z0-9_:.-]+)(?![\w:.$<-])/;
// An inline code span: a run of backticks, text, and a run of the same length (CommonMark).
const CODE_SPAN = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
const WORKSPACE_FLAG = /(?:^|\s)(?:-w|--workspace(?:=|\s|$)|--filter|-F|-C|--prefix|--dir|--cwd)/;

function onDisk(root, rel) {
  if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) return false;
  try {
    lstatSync(join(root, ...rel.split('/').filter(Boolean)));
    return true;
  } catch {
    return false;
  }
}

// A candidate path from one word, or null.
export function pathCandidate(word) {
  let w = word.replace(/^[("'<]+|[)"'>,;:.!?]+$/g, '');
  w = w.replace(/^\.\//, '');
  if (!w.includes('/') || !PATH_CHARS.test(w)) return null;
  if (w.startsWith('/') || w.startsWith('@') || w.includes('//')) return null;
  const parts = w.split('/').filter(Boolean);
  if (parts.includes('..') || parts.includes('.')) return null;
  if (!w.endsWith('/') && !hasExtension(w)) return null;
  if (parts.some((p) => SKIP_DIRS.includes(p))) return null;
  return w;
}

// The names on one line: [{ kind: 'path', value } | { kind: 'package script', value }].
export function namesOnLine(line) {
  const out = [];
  for (const m of line.matchAll(CODE_SPAN)) {
    const span = m[2].trim();
    const run = RUN.exec(span);
    // A full stop or colon that ends a sentence is not part of the name.
    if (run && !WORKSPACE_FLAG.test(span)) out.push({ kind: 'package script', value: run[1].replace(/[.:]+$/, '') });
    for (const word of span.split(/\s+/)) {
      const p = pathCandidate(word);
      if (p !== null) out.push({ kind: 'path', value: p });
    }
  }
  const noCode = line.replace(CODE_SPAN, '');
  for (const m of noCode.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const target = m[1].replace(/#.*$/, '');
    if (target === '' || SCHEME.test(target)) continue;
    const p = pathCandidate(target);
    if (p !== null) out.push({ kind: 'path', value: p });
  }
  return out;
}

function packageScripts(root) {
  const { text } = readCapped(root, 'package.json');
  if (text === null) return null;
  try {
    const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    const scripts = data?.scripts;
    return scripts !== null && typeof scripts === 'object' && !Array.isArray(scripts) ? new Set(Object.keys(scripts)) : null;
  } catch {
    return null;
  }
}

// The ignore rules of the .gitignore files at the root and in each directory above the rule
// file: [{ base, matcher }]. A negation ("!") line is skipped, so a path reads as ignored more
// often, never less: an ignored name is generated or local, not missing.
function ignoreRules(root, ruleFile, cache) {
  const dirs = [''];
  const parts = ruleFile.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i += 1) dirs.push(parts.slice(0, i).join('/') + '/');
  const rules = [];
  for (const base of dirs) {
    if (!cache.has(base)) {
      const { text } = readCapped(root, base + '.gitignore');
      const list = [];
      for (const raw of (text ?? '').split(/\r?\n/)) {
        const line = raw.trim();
        if (line === '' || line.startsWith('#') || line.startsWith('!')) continue;
        const matcher = guardPattern(line, { dirContents: true });
        if (matcher !== null) list.push(matcher);
      }
      cache.set(base, list);
    }
    for (const matcher of cache.get(base)) rules.push({ base, matcher });
  }
  return rules;
}

// A directory name ("dist/") is ignored when a file inside it would be.
function ignored(rules, rel) {
  const path = rel.endsWith('/') ? rel + 'x' : rel;
  return rules.some(({ base, matcher }) => path.startsWith(base) && matcher.test(path.slice(base.length)));
}

function pathMissing(root, ruleFile, value, ignoreCache) {
  if (onDisk(root, value)) return false;
  const dir = posix.dirname(ruleFile);
  const local = dir === '.' ? value : posix.join(dir, value);
  if (dir !== '.' && onDisk(root, local)) return false;
  const rules = ignoreRules(root, ruleFile, ignoreCache);
  if (ignored(rules, value) || ignored(rules, local)) return false;
  // A host name, as in docs.example.com/page.md, is not a repository path.
  if (HOST.test(value.split('/')[0])) return false;
  return true;
}

export function checkRulePaths(root, ruleFiles) {
  const scripts = packageScripts(root);
  const missing = [];
  const notRead = [];
  const ignoreCache = new Map();
  let filesChecked = 0;
  let namesChecked = 0;
  for (const ruleFile of [...new Set(ruleFiles)]) {
    const { text, skipped } = readCapped(root, ruleFile);
    if (text === null) {
      notRead.push({ path: ruleFile, reason: skipped });
      continue;
    }
    filesChecked += 1;
    let fence = null;
    text.split(/\r?\n/).forEach((line, i) => {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (fence === null) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
        return;
      }
      if (fence !== null) return;
      const seen = new Set();
      for (const name of namesOnLine(line)) {
        const key = name.kind + '\0' + name.value;
        if (seen.has(key)) continue;
        seen.add(key);
        if (name.kind === 'package script') {
          if (scripts === null) continue;
          namesChecked += 1;
          if (!scripts.has(name.value)) missing.push({ path: ruleFile, line: i + 1, kind: name.kind });
        } else {
          namesChecked += 1;
          if (pathMissing(root, ruleFile, name.value, ignoreCache)) missing.push({ path: ruleFile, line: i + 1, kind: name.kind });
        }
      }
    });
  }
  return {
    files_checked: filesChecked,
    names_checked: namesChecked,
    missing: missing.slice(0, MAX_MISSING),
    missing_omitted: Math.max(0, missing.length - MAX_MISSING),
    not_read: notRead,
  };
}
