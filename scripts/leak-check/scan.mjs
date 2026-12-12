#!/usr/bin/env node
// Scan the tracked files of a git work tree for private data.
//
//   node scripts/leak-check/scan.mjs <repo-root> <digest-file>
//
// Rules, each reported as "path:line: rule" without the matched text:
//   home-path      /Users/<name>/ or /home/<name>/ where <name> is not a
//                  placeholder in HOME_PLACEHOLDERS
//   op-reference   a 1Password secret reference (op://...)
//   slack-id       a Slack ID shape: C, U, D or F, then 0, then 8 to 10
//                  upper-case letters or digits
//   tailnet-host   a *.ts.net host name
//   session-link   a Claude Code web session link (claude.ai, then code/session_)
//   email          an e-mail address outside ALLOWED_EMAIL_DOMAINS and
//                  ALLOWED_EMAILS; a "domain" that ends in a file extension
//                  such as .md is not an address
//   private-name   a word token whose lowercased SHA-256 digest is listed in
//                  the digest file; the token is never printed. The
//                  in-repository digest file holds no digests, because an
//                  unsalted digest of a short word can be found by guessing;
//                  scripts/leak-check.sh passes the owner's private file when
//                  LEAK_CHECK_DIGESTS names it
//
// Binary files (a NUL byte in the first 8 KiB) are skipped.
// Exit 0: no finding. Exit 1: findings. Exit 2: an operational error or a
// missing argument.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOME_PLACEHOLDERS = new Set([
  'a', 'alice', 'bob', 'ci', 'dev', 'example', 'jane', 'john', 'me', 'name',
  'op', 'person', 'runner', 'shared', 'someone', 'u', 'user', 'username', 'x', 'you',
]);
export const ALLOWED_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net', 'example', 'invalid', 'test', 'localhost', 'github.com'];
export const ALLOWED_EMAILS = new Set(['a@b.com', 'api@arkm.com', 'founders@cmux.com']);
const FILE_EXTENSIONS = /\.(md|mdx|mjs|cjs|js|json|sh|py|ts|tsx|yml|yaml|toml|txt|html|css)$/i;

const RULES = [
  ['op-reference', /\bop:\/\/[A-Za-z0-9]/g],
  ['slack-id', /\b[CUDF]0[A-Z0-9]{8,10}\b/g],
  ['tailnet-host', /\b[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.ts\.net\b/gi],
  ['session-link', /claude\.ai\/code\/session_/gi],
];
const HOME_RE = /\/(?:Users|home)\/([A-Za-z0-9._-]+)\//g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
const TOKEN_RE = /[A-Za-z0-9]+/g;

function emailAllowed(address, domain) {
  const d = domain.toLowerCase();
  if (FILE_EXTENSIONS.test(d)) return true;
  if (ALLOWED_EMAILS.has(address.toLowerCase())) return true;
  return ALLOWED_EMAIL_DOMAINS.some((a) => d === a || d.endsWith('.' + a));
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function loadDigests(text) {
  const set = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (!/^[0-9a-f]{64}$/.test(line)) throw new Error('not a SHA-256 hex digest: ' + line);
    set.add(line);
  }
  return set;
}

// The findings of one line, as rule names.
export function scanLine(line, digests, cache = new Map()) {
  const found = [];
  for (const [rule, re] of RULES) if (line.match(re)) found.push(rule);
  for (const m of line.matchAll(HOME_RE)) {
    if (!HOME_PLACEHOLDERS.has(m[1].toLowerCase())) { found.push('home-path'); break; }
  }
  for (const m of line.matchAll(EMAIL_RE)) {
    if (!emailAllowed(m[0], m[1])) { found.push('email'); break; }
  }
  for (const m of line.matchAll(TOKEN_RE)) {
    const token = m[0].toLowerCase();
    let hit = cache.get(token);
    if (hit === undefined) { hit = digests.has(sha256(token)); cache.set(token, hit); }
    if (hit) { found.push('private-name'); break; }
  }
  return found;
}

export function scanText(text, digests, cache = new Map()) {
  const findings = [];
  text.split('\n').forEach((line, i) => {
    for (const rule of scanLine(line, digests, cache)) findings.push({ line: i + 1, rule });
  });
  return findings;
}

function main(root, digestFile) {
  if (!root || !digestFile) {
    console.error('usage: node scan.mjs <repo-root> <digest-file>');
    return 2;
  }
  let digests;
  let listing;
  try {
    digests = loadDigests(readFileSync(digestFile, 'utf8'));
    listing = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch (err) {
    console.error('leak-check: ' + err.message);
    return 2;
  }
  const cache = new Map();
  let count = 0;
  let files = 0;
  for (const path of listing.split('\0').filter(Boolean)) {
    let buf;
    try {
      buf = readFileSync(join(root, path));
    } catch (err) {
      console.error('leak-check: cannot read ' + path + ': ' + err.code);
      return 2;
    }
    if (buf.subarray(0, 8192).includes(0)) continue;
    files += 1;
    for (const f of scanText(buf.toString('utf8'), digests, cache)) {
      console.log(path + ':' + f.line + ': ' + f.rule);
      count += 1;
    }
  }
  console.log('leak-check: ' + count + ' finding(s) in ' + files + ' text file(s)');
  return count === 0 ? 0 : 1;
}

// Compare real paths, not URL strings: a path through a symlink or one that
// holds "#" or "%" gives another URL string for the same file, and a guard
// that never matches would exit 0 without scanning a file.
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exit(main(process.argv[2], process.argv[3]));
}
