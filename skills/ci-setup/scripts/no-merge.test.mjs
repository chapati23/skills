// The ci-setup skill never merges a PR, never enables auto-merge and never force-pushes.
// This test scans every .mjs file under ci-setup/scripts and ci-setup/assets (test files
// excluded) and fails with the file and line of each forbidden pattern. Lines that start with
// a comment are skipped: comments document behavior and run nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['scripts', 'assets'];

// Each rule names what it forbids. A rule with `strict: true` ignores the allowed list.
const FORBIDDEN = [
  { id: 'pr-merge', re: /pr merge/ },
  { id: 'pr-merge-argv', re: /['"`]pr['"`]\s*,\s*['"`]merge['"`]/, strict: true },
  { id: 'admin', re: /--admin/ },
  { id: 'admin-argv', re: /['"`]--admin['"`]/, strict: true },
  { id: 'auto', re: /--auto/ },
  { id: 'enable-auto-merge', re: /enable-auto-merge|enablePullRequestAutoMerge/ },
  { id: 'merge-mutation', re: /mergePullRequest/ },
  { id: 'merge-method', re: /merge_method/ },
  { id: 'force', re: /--force/ },
  { id: 'force-short', re: /['"`]push['"`].*['"`]-f['"`]/, strict: true },
  { id: 'force-refspec', re: /['"`]\+[^'"`\s]*:refs\//, strict: true },
  // The merge REST endpoint: PUT /repos/{o}/{r}/pulls/{n}/merge. `refs/pull/<n>/merge` (the
  // merge ref that cleanup clears caches for) does not match, because it has no `pulls`.
  { id: 'merge-endpoint', re: /pulls\/[^\s'"`]*\/merge(?![a-z_-])/, strict: true },
];

// Allowed occurrences. Each entry matches one rule on a line and gives the reason.
const ALLOWED = [
  {
    rule: 'force', re: /--force-remove/,
    reason: 'git update-index --force-remove drops a path from a temporary index (canary.mjs); it pushes nothing',
  },
  {
    rule: 'merge-method', re: /allowed_merge_methods/,
    reason: 'the ruleset pull_request parameter limits the merge methods; setting it merges nothing',
  },
  {
    rule: 'pr-merge', re: /`gh pr merge --admin`/,
    reason: 'the settings plan documents the owner bypass in prose (backticked); no script runs it',
  },
  {
    rule: 'admin', re: /`gh pr merge --admin`/,
    reason: 'the settings plan documents the owner bypass in prose (backticked); no script runs it',
  },
];

function isCommentLine(line) {
  const t = line.trimStart();
  return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
}

export function scanText(text, file) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    if (isCommentLine(line)) return;
    for (const rule of FORBIDDEN) {
      if (!rule.re.test(line)) continue;
      if (!rule.strict && ALLOWED.some((a) => a.rule === rule.id && a.re.test(line))) continue;
      hits.push(`${file}:${i + 1}: ${rule.id}: ${line.trim()}`);
    }
  });
  return hits;
}

function mjsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mjsFiles(p));
    else if (e.name.endsWith('.mjs') && !e.name.endsWith('.test.mjs')) out.push(p);
  }
  return out;
}

test('no ci-setup script merges, enables auto-merge or force-pushes', () => {
  const files = ROOTS.flatMap((r) => mjsFiles(path.join(SKILL, r)));
  assert.ok(files.some((f) => f.endsWith(path.join('scripts', 'canary.mjs'))), 'the scan sees canary.mjs');
  const hits = files.flatMap((f) => scanText(fs.readFileSync(f, 'utf8'), path.relative(SKILL, f)));
  assert.deepEqual(hits, [], `forbidden patterns:\n${hits.join('\n')}`);
});

test('every allowed entry gives a reason', () => {
  for (const a of ALLOWED) {
    assert.ok(FORBIDDEN.some((r) => r.id === a.rule && !r.strict), `${a.rule} is a non-strict rule`);
    assert.ok(a.reason.length > 20, `${a.rule} has a reason`);
  }
});

test('the scanner catches each forbidden form', () => {
  const bad = [
    "gh.cli(['pr', 'merge', String(n), '--squash']);",
    "run('gh pr merge 7 --squash');",
    "args.push('--admin');",
    "gh.cli(['pr', 'merge', '7', '--auto']);",
    "gh.api('PUT', `/repos/${repo}/pulls/${n}/merge`);",
    "gh.api('PUT', '/repos/o/r/pulls/7/merge', { body: { merge_method: 'squash' } });",
    "git(['push', '--force', remote, ref]);",
    "git(['push', '--force-with-lease', remote, ref]);",
    "git(['push', '-f', remote, ref]);",
    "git(['push', remote, '+HEAD:refs/heads/x']);",
    "const q = 'mutation { enablePullRequestAutoMerge(input: $i) { clientMutationId } }';",
    "gh.cli(['repo', 'edit', '--enable-auto-merge']);",
  ];
  for (const line of bad) assert.notDeepEqual(scanText(line, 'x.mjs'), [], line);
  const fine = [
    "gh.cli(['cache', 'delete', '--all', '--ref', `refs/pull/${n}/merge`]);",
    "git(['update-index', '--force-remove', '--', p]);",
    "const text = 'The owner merges with the admin bypass (`gh pr merge --admin`).';",
    "// gh pr merge --admin is the owner's command",
    "{ allowed_merge_methods: ['squash'] }",
  ];
  for (const line of fine) assert.deepEqual(scanText(line, 'x.mjs'), [], line);
  // The prose allowance never covers an argument array.
  assert.notDeepEqual(scanText("gh.cli(['pr', 'merge', '--admin']); // `gh pr merge --admin`", 'x.mjs'), []);
});
