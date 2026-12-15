// Counts the comments that silence a linter, a type checker or the compiler, per file and per
// kind. Pure except for reads of repository files through readCapped. Nothing is executed. No line
// of the audited repository reaches the result: it holds paths and counts only.
//
//   countSuppressions(root, files, { hotFiles, truncated, maxFiles, timeoutMs, now })
//     files          repo-relative project paths (the caller has dropped the ignored paths)
//     hotFiles       history.hot_files ([{ path, fix_commits }]), or null when the history was
//                    not read
//     truncated      true when the file scan stopped at its limit
//     maxFiles       read at most this many source files (default MAX_SUPPRESSION_FILES)
//     timeoutMs      one deadline for all reads together (default SUPPRESSION_TIMEOUT_MS); no read
//                    starts after it
//     now            replaces Date.now; tests use it
//   Result {
//     complete           false when a source file was not scanned, or the file scan was truncated
//     files_scanned      source files read
//     files_with_suppressions
//     total              suppression comments counted
//     by_category        { lint, types }: lint holds linter and compiler suppressions, types the
//                        type checker ones
//     by_kind            [{ kind, category, count }] in KINDS order, kinds with a count only
//     top_files          the TOP_FILES files with the most suppressions: [{ path, total, kinds }],
//                        kinds as { <kind>: count }; ties go to the path that sorts first
//     hot_overlap        the hot files with at least one suppression: [{ path, fix_commits,
//                        suppressions }], in the order of hotFiles; null without history
//     not_scanned        { too_large, unreadable, over_limit, after_deadline }: counts of source
//                        files that were not scanned, and why
//   }
//
// What counts. One line counts once per kind, and only in a file of the language of the kind, so
// that a string in a test of another language does not count. A JavaScript or TypeScript kind
// counts after "//" or "/*"; a Python or shell kind after "#". The match is on text: a comment
// marker inside a string literal still counts. Kinds:
//   lint:  the kinds eslint-disable (also -line and -next-line), biome-ignore (also -all and
//          -start), oxlint-disable (also -line and -next-line), noqa (also "ruff: noqa" and
//          "flake8: noqa"), rust-allow (#[allow(...)] and #![allow(...)]), shellcheck-disable
//   types: the kinds ts-ignore, ts-expect-error, ts-nocheck, type-ignore ("type: ignore") and
//          pyright-ignore
// (This comment names each kind after a word, so that it does not count itself.)
// A file that is not read (too large, binary, a symlink, unreadable) is counted under not_scanned.
// It is not added to repo.unread: a check status does not depend on it, and the audit's exit code
// does not change.

import { readCapped } from './read.mjs';

export const MAX_SUPPRESSION_FILES = 20000;
export const SUPPRESSION_TIMEOUT_MS = 20000;
export const TOP_FILES = 10;

const JS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'astro'];
const PY = ['py', 'pyi'];
const RS = ['rs'];
const SH = ['sh', 'bash', 'zsh'];

const SLASH = '(?:\\/\\/|\\/\\*+)\\s*';
const HASH = '#\\s*';
const slash = (body) => new RegExp(SLASH + body);
const hash = (body, flags = '') => new RegExp(HASH + body, flags);

export const KINDS = [
  { kind: 'eslint-disable', category: 'lint', ext: JS, re: slash('eslint-disable(?:-next-line|-line)?(?![\\w-])') },
  { kind: 'biome-ignore', category: 'lint', ext: JS, re: slash('biome-ignore(?:-all|-start)?(?![\\w-])') },
  { kind: 'oxlint-disable', category: 'lint', ext: JS, re: slash('oxlint-disable(?:-next-line|-line)?(?![\\w-])') },
  { kind: 'ts-ignore', category: 'types', ext: JS, re: slash('@ts-ignore(?![\\w-])') },
  { kind: 'ts-expect-error', category: 'types', ext: JS, re: slash('@ts-expect-error(?![\\w-])') },
  { kind: 'ts-nocheck', category: 'types', ext: JS, re: slash('@ts-nocheck(?![\\w-])') },
  { kind: 'noqa', category: 'lint', ext: PY, re: hash('(?:(?:ruff|flake8)\\s*:\\s*)?noqa(?![\\w-])', 'i') },
  { kind: 'type-ignore', category: 'types', ext: PY, re: hash('type\\s*:\\s*ignore(?![\\w-])') },
  { kind: 'pyright-ignore', category: 'types', ext: PY, re: hash('pyright\\s*:\\s*ignore(?![\\w-])') },
  { kind: 'rust-allow', category: 'lint', ext: RS, re: /#!?\s*\[\s*allow\s*\(/ },
  { kind: 'shellcheck-disable', category: 'lint', ext: SH, re: hash('shellcheck\\s+(?:[\\w-]+=\\S*\\s+)*disable=') },
];

const EXTS = new Set(KINDS.flatMap((k) => k.ext));
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function extOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export const isSuppressionSource = (path) => EXTS.has(extOf(path));

// The suppressions of one file's text: { <kind>: count } with counted kinds only.
export function countText(text, path) {
  const ext = extOf(path);
  const kinds = KINDS.filter((k) => k.ext.includes(ext));
  const counts = {};
  if (kinds.length === 0) return counts;
  for (const line of text.split(/\r?\n/)) {
    for (const k of kinds) if (k.re.test(line)) counts[k.kind] = (counts[k.kind] ?? 0) + 1;
  }
  return counts;
}

const sum = (counts) => Object.values(counts).reduce((n, c) => n + c, 0);

export function countSuppressions(root, files, {
  hotFiles = null, truncated = false, maxFiles = MAX_SUPPRESSION_FILES, timeoutMs = SUPPRESSION_TIMEOUT_MS, now = Date.now,
} = {}) {
  const sources = files.filter(isSuppressionSource);
  const deadline = now() + timeoutMs;
  const notScanned = { too_large: 0, unreadable: 0, over_limit: Math.max(0, sources.length - maxFiles), after_deadline: 0 };
  const perFile = new Map();
  let scanned = 0;
  const list = sources.slice(0, maxFiles);
  for (let i = 0; i < list.length; i += 1) {
    if (now() >= deadline) {
      notScanned.after_deadline = list.length - i;
      break;
    }
    const path = list[i];
    const { text, skipped } = readCapped(root, path);
    if (text === null) {
      if (/^larger than /.test(skipped)) notScanned.too_large += 1; else notScanned.unreadable += 1;
      continue;
    }
    scanned += 1;
    const counts = countText(text, path);
    if (sum(counts) > 0) perFile.set(path, counts);
  }
  const byKind = new Map();
  for (const counts of perFile.values()) for (const [kind, n] of Object.entries(counts)) byKind.set(kind, (byKind.get(kind) ?? 0) + n);
  const by_kind = KINDS.filter((k) => byKind.has(k.kind)).map((k) => ({ kind: k.kind, category: k.category, count: byKind.get(k.kind) }));
  const by_category = { lint: 0, types: 0 };
  for (const k of by_kind) by_category[k.category] += k.count;
  const top_files = [...perFile.entries()]
    .map(([path, kinds]) => ({ path, total: sum(kinds), kinds }))
    .sort((a, b) => b.total - a.total || byCode(a.path, b.path))
    .slice(0, TOP_FILES);
  const hot_overlap = hotFiles === null ? null : hotFiles
    .filter((h) => perFile.has(h.path))
    .map((h) => ({ path: h.path, fix_commits: h.fix_commits, suppressions: sum(perFile.get(h.path)) }));
  const missed = Object.values(notScanned).reduce((n, c) => n + c, 0);
  return {
    complete: !truncated && missed === 0,
    files_scanned: scanned,
    files_with_suppressions: perFile.size,
    total: by_kind.reduce((n, k) => n + k.count, 0),
    by_category,
    by_kind,
    top_files,
    hot_overlap,
    not_scanned: notScanned,
  };
}
