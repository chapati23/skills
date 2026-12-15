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
// "@", has no ".." segment, and ends with a file extension or a "/". A link target is a path under
// the same conditions, after its "#fragment" is dropped; a target with a scheme is not. A path
// exists when the file or directory is on disk, either from the root or from the directory of
// the rule file. A path whose first part looks like a host name (docs.example.com/x.md) and is
// not on disk is skipped. A path into a directory that the scan skips (.git, node_modules and the
// like) is skipped.
// A package script is the name after "npm run", "pnpm run", "yarn run" or "bun run" in a code
// span without a workspace flag (-w, --workspace, --filter, -C, --prefix, --dir). It is missing
// when the root package.json, read as JSON, has a "scripts" object without that name. Without a
// readable root package.json, no package script is checked.
// Limits: a generated path (build output, a file that a script writes) is missing until it is
// built; a gitignored file that exists on disk is found. The agent reads each line before it
// writes "delete".

import { lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { SKIP_DIRS } from '../../../ci-setup/scripts/lib/signals.mjs';
import { readCapped } from './read.mjs';

export const MAX_MISSING = 50;

const PATH_CHARS = /^[A-Za-z0-9_.@+-][A-Za-z0-9_./@+-]*$/;
const HAS_EXT = /\.[A-Za-z0-9]{1,10}$/;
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
  if (!w.endsWith('/') && !HAS_EXT.test(w)) return null;
  if (parts.some((p) => SKIP_DIRS.includes(p))) return null;
  return w;
}

// The names on one line: [{ kind: 'path', value } | { kind: 'package script', value }].
export function namesOnLine(line) {
  const out = [];
  for (const m of line.matchAll(CODE_SPAN)) {
    const span = m[2].trim();
    const run = RUN.exec(span);
    if (run && !WORKSPACE_FLAG.test(span)) out.push({ kind: 'package script', value: run[1] });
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

function pathMissing(root, ruleFile, value) {
  if (onDisk(root, value)) return false;
  const dir = posix.dirname(ruleFile);
  if (dir !== '.' && onDisk(root, posix.normalize(dir + '/' + value))) return false;
  // A host name, as in docs.example.com/page.md, is not a repository path.
  if (HOST.test(value.split('/')[0])) return false;
  return true;
}

export function checkRulePaths(root, ruleFiles) {
  const scripts = packageScripts(root);
  const missing = [];
  const notRead = [];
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
          if (pathMissing(root, ruleFile, name.value)) missing.push({ path: ruleFile, line: i + 1, kind: name.kind });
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
