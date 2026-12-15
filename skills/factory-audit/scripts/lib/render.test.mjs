import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from './render.mjs';

const check = (over) => ({
  id: 'lint', group: 'static-analysis', tier: 'baseline', kind: 'tool', title: 'Linter', catches: 'A bug.',
  applies: true, status: 'in-workflow', languages: [], evidence: [], ...over,
});

function report(over = {}) {
  return {
    schema: 3, tool: 'factory-audit',
    repo: { files_scanned: 12, source: 'walk', truncated: false, unread: [] },
    languages: ['typescript'],
    workflows: [],
    other_ci: [],
    coverage: { not_read: ['GitHub settings: branch protection and required checks'], warnings: [] },
    summary: { in_workflow: 1, in_task: 0, configured: 0, present: 0, absent: 0, unknown: 0, not_applicable: 0 },
    groups: [{ id: 'static-analysis', title: 'Static analysis', checks: [check()] }],
    gaps: [],
    history: { available: false, reason: 'not requested' },
    ...over,
  };
}

const B = String.fromCharCode(96);
const span = (s) => B + s + B;

test('renders the title, languages, workflows, a not-read list, a table per group, the checks to confirm and history', () => {
  const md = renderMarkdown(report({
    workflows: [{ path: '.github/workflows/ci.yml', events: ['pull_request', 'push'] }, { path: '.github/workflows/x.yml', events: null }, { path: '.github/workflows/y.yml', events: [] }],
    coverage: { not_read: ['CI run history'], warnings: ['package.json: not valid JSON'] },
    gaps: [{ id: 'lint', group: 'static-analysis', tier: 'baseline', status: 'absent', languages: ['python'], catches: 'A bug.' }],
  }));
  assert.match(md, /^# Factory audit\n\nLanguages: typescript\.\n12 files scanned \(walk\)\.\n\nSummary: 1 in-workflow\.\n/);
  assert.match(md, new RegExp('## Workflows\\n\\n- ' + B + '\\.github/workflows/ci\\.yml' + B + ': events pull\\\\_request, push\\n- ' + B + '\\.github/workflows/x\\.yml' + B + ': events not understood\\n- ' + B + '\\.github/workflows/y\\.yml' + B + ': no events\\n'));
  assert.match(md, new RegExp('## Not read\\n\\n- CI run history\\n- Warning: ' + B + 'package\\.json' + B + ': not valid JSON\\n'));
  assert.match(md, /## Static analysis\n\n\| Check \| Tier \| Status \| Evidence \|\n\| --- \| --- \| --- \| --- \|\n\| Linter \| baseline \| in-workflow \| {2}\|/);
  assert.match(md, /## Baseline checks to confirm\n\nThese baseline checks are not visibly run by a workflow line\.[^\n]*\n\n- lint: python absent\. A bug\./);
  assert.match(md, /## History\n\nHistory is unavailable: not requested\./);
  assert.ok(md.indexOf('## Workflows') < md.indexOf('## Not read') && md.indexOf('## Not read') < md.indexOf('## Static analysis'));
  assert.ok(md.indexOf('## Baseline checks to confirm') < md.indexOf('## History'));
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
});

test('no workflow, and no gap, are stated', () => {
  const md = renderMarkdown(report());
  assert.match(md, /## Workflows\n\nNo GitHub Actions workflow files\.\n/);
  assert.match(md, /## Baseline checks to confirm\n\nNo baseline checks to confirm\./);
});

test('evidence shows path:line with where and note, a dependency with its manifest, and the number left out', () => {
  const evidence = [
    { kind: 'command', label: 'x', path: '.github/workflows/ci.yml', line: 9, where: 'workflow' },
    { kind: 'command', label: 'x', path: 'package.json', line: 4, where: 'task' },
    { kind: 'dep', label: 'x', path: 'package.json', note: 'eslint' },
    { kind: 'file', label: 'x', path: 'AGENTS.md', note: '33 lines' },
    { kind: 'file', label: 'x', path: 'CLAUDE.md' },
  ];
  const md = renderMarkdown(report({ groups: [{ id: 'g', title: 'G', checks: [check({ evidence, evidence_omitted: 2 })] }] }));
  const row = md.split('\n').find((l) => l.startsWith('| Linter'));
  const cell = [span('.github/workflows/ci.yml:9') + ' (workflow)', span('package.json:4') + ' (task)', span('eslint') + ' in ' + span('package.json')].join('; ') + '; and 4 more';
  assert.equal(row, '| Linter | baseline | in-workflow | ' + cell + ' |');
  const notes = [
    { kind: 'file', label: 'x', path: 'AGENTS.md', note: '33 lines' },
    { kind: 'text', label: 'x', path: '.claude/settings.json', note: 'hooks: Stop (1)' },
    { kind: 'text', label: 'x', path: '.github/workflows/ci.yml', line: 3, note: 'not pinned to a commit' },
  ];
  const second = renderMarkdown(report({ groups: [{ id: 'g', title: 'G', checks: [check({ evidence: notes })] }] })).split('\n').find((l) => l.startsWith('| Linter'));
  assert.equal(second, '| Linter | baseline | in-workflow | ' + [span('AGENTS.md') + ' (33 lines)', span('.claude/settings.json') + ' (hooks: Stop \\(1\\))'.replace(/\\/g, ''), span('.github/workflows/ci.yml:3') + ' (not pinned to a commit)'].join('; ') + ' |');
});

test('per-language statuses appear next to the status, and a gap lists each language status', () => {
  const lint = check({ status: 'in-workflow', per_language: [{ language: 'typescript', status: 'in-workflow' }, { language: 'python', status: 'absent' }] });
  const gap = {
    id: 'lint', group: 'static-analysis', tier: 'baseline', status: 'absent', languages: ['python', 'rust'],
    per_language: [{ language: 'python', status: 'in-task' }, { language: 'rust', status: 'absent' }], catches: 'A bug.',
  };
  const md = renderMarkdown(report({ groups: [{ id: 'g', title: 'G', checks: [lint] }], gaps: [gap] }));
  assert.match(md, /\| in-workflow \(typescript: in-workflow, python: absent\) \|/);
  assert.match(md, /- lint: python in-task, rust absent\./);
});

test('a pipe or a backtick in a path cannot break the table or end the code span', () => {
  const path = 'a|b' + B + B + 'c' + B + 'd.ts';
  const evidence = [{ kind: 'file', label: 'x', path }];
  const md = renderMarkdown(report({ groups: [{ id: 'g', title: 'G', checks: [check({ evidence })] }] }));
  const row = md.split('\n').find((l) => l.startsWith('| Linter'));
  assert.equal(row.replace(/\\\|/g, '').split('|').length, 6, row);
  const fence = B + B + B;
  assert.ok(row.includes(fence + 'a\\|b' + B + B + 'c' + B + 'd.ts' + fence), row);
});

test('a path inside a warning is a code span, so that www.example.com/x is not an autolink', () => {
  const warnings = [
    'www.example.com/package.json: not valid JSON',
    'a@b.com/pyproject.toml: not read (larger than 262144 bytes (300000))',
    'a: b/Cargo.toml: the top level is not an object',
    'x/' + B + 'y/package.json: not valid JSON',
    '.github/workflows/ci.yml: 2 uses: lines neither a local path nor a remote action, not counted (first at line 20)',
  ];
  const md = renderMarkdown(report({ coverage: { not_read: [], warnings } }));
  const lines = md.split('\n').filter((l) => l.startsWith('- Warning:'));
  assert.deepEqual(lines, [
    '- Warning: ' + span('www.example.com/package.json') + ': not valid JSON',
    '- Warning: ' + span('a@b.com/pyproject.toml') + ': not read \\(larger than 262144 bytes \\(300000\\)\\)'.replace(/\\/g, ''),
    '- Warning: ' + span('a: b/Cargo.toml') + ': the top level is not an object',
    '- Warning: ' + B + B + 'x/' + B + 'y/package.json' + B + B + ': not valid JSON',
    '- Warning: ' + span('.github/workflows/ci.yml') + ': 2 uses: lines neither a local path nor a remote action, not counted \\(first at line 20\\)'.replace(/\\/g, ''),
  ]);
});

test('a warning of unknown form and a free-text item cannot add Markdown structure', () => {
  const md = renderMarkdown(report({
    coverage: { not_read: ['x/[link](http://evil.example)\n# heading <b>bold</b> *em* _u_'], warnings: ['x/[link](http://evil.example)\n# heading <b>bold</b> *em* _u_'] },
  }));
  const escaped = 'x/\\[link\\](http://evil.example)# heading \\<b\\>bold\\</b\\> \\*em\\* \\_u\\_';
  assert.ok(md.split('\n').includes('- ' + escaped));
  assert.ok(md.split('\n').includes('- Warning: ' + escaped));
  assert.ok(!md.includes('\n# heading'));
});

test('the files of other CI systems are code spans in the not-read list', () => {
  const md = renderMarkdown(report({ other_ci: ['.gitlab-ci.yml', 'Jenkinsfile'], coverage: { not_read: ['CI systems other than GitHub Actions: .gitlab-ci.yml, Jenkinsfile'], warnings: [] } }));
  assert.ok(md.split('\n').includes('- CI systems other than GitHub Actions: ' + span('.gitlab-ci.yml') + ', ' + span('Jenkinsfile')));
});

test('control characters, ANSI escapes and format characters are removed from everything that is printed', () => {
  const evidence = [{ kind: 'file', label: 'x', path: 'a\x1b[31m.ts\x1b' }, { kind: 'file', label: 'x', path: 'b\u{202e}.ts' }];
  const md = renderMarkdown(report({
    groups: [{ id: 'g', title: 'G', checks: [check({ evidence })] }],
    coverage: { not_read: [], warnings: ['bell\x07 here'] },
    workflows: [{ path: '.github/workflows/\x1bx.yml', events: ['push'] }],
  }));
  assert.doesNotMatch(md, /[\x00-\x08\x0b-\x1f\x7f]/);
  assert.ok(!md.includes('\u{202e}'));
  assert.ok(md.includes(span('a.ts')) && md.includes(span('b.ts')));
});

test('history: counts, hot files, a shallow clone, and the review guide', () => {
  const history = {
    available: true, reason: null, shallow: true, commits_read: 40, max_commits: 2000, truncated: false,
    reverts: 1, fixes: 6, hot_files: [{ path: 'src/a|b.ts', fix_commits: 4 }],
    review_guide: { path: 'docs/review.md', classes: Array.from({ length: 12 }, (_, i) => ({ class: 'c' + i, bullets: 12 - i })) },
  };
  const md = renderMarkdown(report({ history }));
  assert.match(md, /40 non-merge commits read \(limit 2000\); 6 fixes, of which 1 reverts\./);
  assert.match(md, /The clone is shallow/);
  assert.ok(md.includes('| ' + span('src/a\\|b.ts') + ' | 4 |'));
  assert.match(md, /bullets per class: c0 \(12\), c1 \(11\)/);
  assert.match(md, /, and 2 more classes\./);
  assert.ok(!md.includes('c11'));
});

test('history: a truncated read, no guide, a skipped guide and no class tags', () => {
  const base = { available: true, reason: null, shallow: false, commits_read: 5, max_commits: 5, truncated: true, reverts: 0, fixes: 0, hot_files: [] };
  assert.match(renderMarkdown(report({ history: { ...base, review_guide: null } })), /limit 5, more exist\)/);
  assert.match(renderMarkdown(report({ history: { ...base, review_guide: null } })), /No review guide found\./);
  const skipped = { path: 'docs/review.md', classes: [], skipped: 'larger than 262144 bytes' };
  assert.match(renderMarkdown(report({ history: { ...base, review_guide: skipped } })), /was not read \(larger than 262144 bytes\)/);
  assert.match(renderMarkdown(report({ history: { ...base, review_guide: { path: 'REVIEW.md', classes: [] } } })), /no class tags/);
});

test('history: the review guide is shown when git history is unavailable, and not when history was not requested', () => {
  const guide = { path: 'docs/review.md', classes: [{ class: 'foo-bar', bullets: 1 }] };
  const unavailable = renderMarkdown(report({ history: { available: false, reason: 'not a git work tree', commits_read: null, review_guide: guide } }));
  assert.match(unavailable, /History is unavailable: not a git work tree\.\n\nReview guide `docs\/review.md`, bullets per class: foo-bar \(1\)\./);
  const none = renderMarkdown(report({ history: { available: false, reason: 'not a git work tree', review_guide: null } }));
  assert.match(none, /History is unavailable: not a git work tree\.\n\nNo review guide found\./);
  const notRequested = renderMarkdown(report());
  assert.ok(!notRequested.includes('review guide'));
  assert.ok(!notRequested.includes('Review guide'));
});

test('a truncated scan, unread files and no language are stated', () => {
  const md = renderMarkdown(report({ languages: [], repo: { files_scanned: 3, source: 'walk', truncated: true, unread: ['a.json', 'b.json'] } }));
  assert.match(md, /Languages: none detected\./);
  assert.match(md, /truncated: absent checks read unknown, 2 needed files unread: absent checks read unknown\./);
});
