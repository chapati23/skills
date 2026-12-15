// Keeps SKILL.md, references/techniques.md and README.md in step with the code they describe:
// the statuses of lib/evaluate.mjs, the check ids and tiers of lib/catalogue.mjs, and the exit
// codes, EXIT constant and help text of audit.mjs and remote.mjs, the report sections, and the
// step numbers that the references name. It also fails when a document still names a part of the
// first design that the code no longer has.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, main } from './audit.mjs';
import { EXIT as REMOTE_EXIT, main as remoteMain } from './remote.mjs';
import { CHECKS, GROUPS } from './lib/catalogue.mjs';
import { STATUSES } from './lib/evaluate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL = readFileSync(join(HERE, '..', 'SKILL.md'), 'utf8');
const TECHNIQUES = readFileSync(join(HERE, '..', 'references', 'techniques.md'), 'utf8');
const README = readFileSync(join(HERE, '..', '..', '..', 'README.md'), 'utf8');
const RULE_SWEEP = readFileSync(join(HERE, '..', 'references', 'rule-sweep.md'), 'utf8');
const AUDIT = readFileSync(join(HERE, 'audit.mjs'), 'utf8');
const REMOTE = readFileSync(join(HERE, 'remote.mjs'), 'utf8');
const GITHUB_FACTS = readFileSync(join(HERE, '..', 'references', 'github-facts.md'), 'utf8');
const MAX_ENTRY_WORDS = 90;

// The leading comment block of a script, without the comment markers.
function header(source) {
  const lines = [];
  for (const line of source.split('\n')) {
    if (line.startsWith('#!')) continue;
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines;
}

const auditHeader = () => header(AUDIT);

// The text that "--help" of a script prints.
function helpText(run = main, name = 'audit.mjs') {
  let out = '';
  const sink = { write: (s) => { out += s; } };
  const code = run(['--help'], { stdout: sink, stderr: sink });
  assert.equal(code, 0, name + ' --help failed: ' + out);
  return out;
}

// The lines of one "## " section of a Markdown text, without its heading.
export function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === '## ' + title);
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

// The status names that the Terms section defines: the code span that starts each item of the
// list under "**Status**", in document order.
export function definedStatuses(skillText) {
  const terms = section(skillText, 'Terms');
  const start = terms.findIndex((l) => l.startsWith('- **Status**'));
  if (start === -1) return [];
  const out = [];
  for (const line of terms.slice(start + 1)) {
    if (/^- /.test(line)) break;
    const m = /^\s+- `([^`]+)`:/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

// The text of numbered step n of the Steps section: from the line "n. " to the next step.
export function stepText(skillText, n) {
  const steps = section(skillText, 'Steps');
  const start = steps.findIndex((l) => l.startsWith(n + '. '));
  if (start === -1) return '';
  const end = steps.findIndex((l, i) => i > start && /^[0-9]+\. /.test(l));
  return steps.slice(start, end === -1 ? undefined : end).join('\n');
}

// Pointers such as "Step 6 of `SKILL.md` reads": the step number and the words after the pointer.
export function stepPointers(text) {
  return [...text.replace(/\s+/g, ' ').matchAll(/\b[Ss]tep ([0-9]+) of `SKILL\.md`/g)].map((m) => Number(m[1]));
}

// The check ids of the ranking order in the Steps section: the code spans after "in this order:"
// up to the full stop that ends the list.
export function rankingOrder(skillText) {
  const steps = section(skillText, 'Steps').join(' ').replace(/\s+/g, ' ');
  const m = /in this order: ((?:`[^`]+`,? ?)+)\./.exec(steps);
  return m ? [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]) : [];
}

// The verdict names of the rule sweep in the Steps section: the code spans of the sentence
// "Give each rule one verdict: ...".
export function stepVerdicts(skillText) {
  const steps = section(skillText, 'Steps').join(' ').replace(/\s+/g, ' ');
  const m = /one verdict: ((?:`[^`]+`(?:, | or )?)+)\./.exec(steps);
  return m ? [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]) : [];
}

// The verdict names that references/rule-sweep.md defines: the code span that starts each item
// of the list under "## Verdicts", in document order.
export function definedVerdicts(referenceText) {
  return section(referenceText, 'Verdicts').map((l) => /^- `([^`]+)`:/.exec(l)).filter(Boolean).map((m) => m[1]);
}

// The "## " headings inside the first fenced block after the heading "## Report format", in order.
// section() cannot be used: it stops at the first "## " line, which here is inside the block.
export function reportHeadings(skillText) {
  const lines = skillText.split('\n');
  const start = lines.indexOf('## Report format');
  if (start === -1) return [];
  const open = lines.findIndex((l, i) => i > start && l.startsWith('```'));
  if (open === -1) return [];
  const close = lines.findIndex((l, i) => i > open && l.startsWith('```'));
  return lines.slice(open + 1, close === -1 ? undefined : close).filter((l) => /^## /.test(l)).map((l) => l.slice(3));
}

// The exit codes of the "Exit codes:" paragraph: each number that starts a sentence.
export function documentedExitCodes(headerLines) {
  const start = headerLines.findIndex((l) => l.startsWith('Exit codes:'));
  if (start === -1) return new Set();
  const para = [];
  for (const line of headerLines.slice(start)) {
    if (line.trim() === '') break;
    para.push(line.trim());
  }
  const text = para.join(' ').replace(/^Exit codes:/, '.');
  return new Set([...text.matchAll(/[.:]\s+(\d+)\s/g)].map((m) => Number(m[1])));
}

// Exit codes that a text names as "exit N", "Exit N", "exits N" or "exit code N".
export function namedExitCodes(text) {
  return new Set([...text.matchAll(/\bexits?\s+(?:code\s+)?(\d+)\b/gi)].map((m) => Number(m[1])));
}

// Every long option that a text names, such as --repo-dir.
export function namedFlags(text) {
  return new Set([...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((m) => m[0]));
}

// Names of the first design that the code no longer has.
const RETIRED = [
  ['--out', /(?<![\w-])--out(?![\w-])/],
  ['in-ci', /(?<![\w-])in-ci(?![\w-])/],
  ['local-only', /(?<![\w-])local-only(?![\w-])/],
  ['ci-unread', /(?<![\w-])ci-unread(?![\w-])/],
  ['scheduled-only', /(?<![\w-])scheduled-only(?![\w-])/],
  ['closure', /\bclosure\b/i],
];

export function retiredNames(text) {
  return RETIRED.filter(([, re]) => re.test(text)).map(([name]) => name);
}

// The "## " sections of techniques.md and the "### " entries in each, with the entry bodies.
export function parseTechniques(text) {
  const groups = [];
  let entry = null;
  for (const line of text.split('\n')) {
    const group = /^## (.+?)\s*$/.exec(line);
    const check = /^### (.+?)\s*$/.exec(line);
    if (group) {
      groups.push({ title: group[1], entries: [] });
      entry = null;
    } else if (check) {
      if (groups.length === 0) groups.push({ title: null, entries: [] });
      entry = { id: check[1], body: [] };
      groups.at(-1).entries.push(entry);
    } else if (entry) {
      entry.body.push(line);
    }
  }
  return groups;
}

const wordCount = (lines) => lines.join(' ').split(/\s+/).filter(Boolean).length;

test('techniques.md has one entry per catalogue check id, in catalogue order, and no other', () => {
  const ids = parseTechniques(TECHNIQUES).flatMap((g) => g.entries.map((e) => e.id));
  assert.deepEqual(ids, CHECKS.map((c) => c.id));
});

test('techniques.md follows the catalogue: groups in order, each check under its group', () => {
  const groups = parseTechniques(TECHNIQUES);
  assert.deepEqual(groups.map((g) => g.title), GROUPS.map((g) => g.title));
  for (const [i, g] of groups.entries()) {
    const want = CHECKS.filter((c) => c.group === GROUPS[i].id).map((c) => c.id);
    assert.deepEqual(g.entries.map((e) => e.id), want, 'section ' + g.title);
  }
});

test('every techniques.md entry has "When it pays" and stays under the word limit', () => {
  for (const g of parseTechniques(TECHNIQUES)) {
    for (const e of g.entries) {
      assert.match(e.body.join(' '), /When it pays:/, e.id);
      const n = wordCount(e.body);
      assert.ok(n < MAX_ENTRY_WORDS, e.id + ': ' + n + ' words');
    }
  }
});

test('the statuses that SKILL.md defines under Terms are STATUSES, in the same order', () => {
  assert.ok(STATUSES.length > 0);
  assert.deepEqual(definedStatuses(SKILL), STATUSES);
});

test('the ranking order of SKILL.md names every baseline check once, and no other check', () => {
  const order = rankingOrder(SKILL);
  const baseline = CHECKS.filter((c) => c.tier === 'baseline').map((c) => c.id);
  assert.equal(new Set(order).size, order.length, 'an id is named twice: ' + order.join(', '));
  assert.deepEqual([...order].sort(), [...baseline].sort());
});

test('the exit codes of SKILL.md, the audit.mjs header and EXIT are the same set', () => {
  const documented = documentedExitCodes(auditHeader());
  const constant = new Set(Object.values(EXIT));
  assert.deepEqual([...documented].sort(), [...constant].sort(), 'header against EXIT');
  const named = namedExitCodes(stepText(SKILL, 1));
  assert.ok(named.size > 0, 'SKILL.md names no exit code');
  for (const code of named) {
    assert.ok(documented.has(code), 'SKILL.md handles exit ' + code + ', which the audit.mjs header does not document');
    assert.ok(constant.has(code), 'SKILL.md handles exit ' + code + ', which EXIT does not hold');
  }
  for (const code of constant) assert.ok(named.has(code), 'SKILL.md does not handle exit ' + code);
});

test('the exit codes of the GitHub step, the remote.mjs header and its EXIT are the same set', () => {
  const documented = documentedExitCodes(header(REMOTE));
  const constant = new Set(Object.values(REMOTE_EXIT));
  assert.deepEqual([...documented].sort(), [...constant].sort(), 'header against EXIT');
  const step = stepText(SKILL, 3);
  assert.match(step, /remote\.mjs/, 'step 3 does not run remote.mjs');
  const named = namedExitCodes(step);
  assert.deepEqual([...named].sort(), [...constant].sort(), 'step 3 against EXIT of remote.mjs');
});

test('SKILL.md names only flags that the --help of its scripts prints', () => {
  const auditHelp = namedFlags(helpText());
  const remoteHelp = namedFlags(helpText(remoteMain, 'remote.mjs'));
  const step1 = namedFlags(stepText(SKILL, 1));
  const step3 = namedFlags(stepText(SKILL, 3));
  assert.ok(step1.size > 0 && step3.size > 0, 'step 1 or step 3 names no flag');
  for (const flag of step1) assert.ok(auditHelp.has(flag), 'step 1 uses ' + flag + ', which audit.mjs --help lacks');
  for (const flag of step3) assert.ok(remoteHelp.has(flag), 'step 3 uses ' + flag + ', which remote.mjs --help lacks');
  // Step 3 reads the live facts once: one run with --format both, which --help must offer.
  assert.match(stepText(SKILL, 3), /remote\.mjs --repo OWNER\/REPO --format both`/, 'step 3 does not run remote.mjs once with --format both');
  assert.match(helpText(remoteMain, 'remote.mjs'), /--format json\|md\|both/, 'remote.mjs --help does not offer --format both');
  for (const flag of namedFlags(SKILL)) {
    assert.ok(auditHelp.has(flag) || remoteHelp.has(flag), 'SKILL.md uses ' + flag + ', which no --help prints');
  }
});

test('the references point at the steps that do what they say', () => {
  const titles = { 3: /^3\. Read the GitHub facts\./, 5: /^5\. Rank the recommendations\./, 6: /^6\. Sweep the rules\./ };
  for (const [name, text, want] of [['rule-sweep.md', RULE_SWEEP, 6], ['techniques.md', TECHNIQUES, 5], ['github-facts.md', GITHUB_FACTS, 3]]) {
    const pointers = stepPointers(text);
    assert.ok(pointers.includes(want), name + ' does not point at step ' + want + ': ' + pointers.join(', '));
    for (const n of pointers) {
      assert.notEqual(stepText(SKILL, n), '', name + ' points at step ' + n + ', which SKILL.md lacks');
      if (titles[n]) assert.match(stepText(SKILL, n), titles[n], name + ' points at step ' + n);
    }
  }
});

test('SKILL.md, techniques.md and README.md name nothing of the first design', () => {
  for (const [name, text] of [['SKILL.md', SKILL], ['techniques.md', TECHNIQUES], ['README.md', README]]) {
    assert.deepEqual(retiredNames(text), [], name);
  }
});

test('the rule-sweep verdicts of SKILL.md are those that references/rule-sweep.md defines, in order', () => {
  const defined = definedVerdicts(RULE_SWEEP);
  assert.ok(defined.length > 0, 'rule-sweep.md defines no verdict');
  assert.deepEqual(stepVerdicts(SKILL), defined);
});

test('the report format has the section "Rule sweep" after "Recommendations"', () => {
  const headings = reportHeadings(SKILL);
  const rec = headings.indexOf('Recommendations');
  assert.ok(rec !== -1, 'the report format has no "Recommendations" section');
  assert.equal(headings[rec + 1], 'Rule sweep', 'headings: ' + headings.join(', '));
});

test('the report format has the section "GitHub settings and CI runs" after "Scorecard"', () => {
  const headings = reportHeadings(SKILL);
  const card = headings.indexOf('Scorecard');
  assert.ok(card !== -1, 'the report format has no "Scorecard" section');
  assert.equal(headings[card + 1], 'GitHub settings and CI runs', 'headings: ' + headings.join(', '));
});

test('SKILL.md links references/rule-sweep.md in the step that sweeps the rules', () => {
  const steps = section(SKILL, 'Steps').join('\n');
  assert.match(steps, /Sweep the rules\. Read `references\/rule-sweep\.md`/);
});

test('the parsers see what they should', () => {
  assert.deepEqual([...documentedExitCodes(['Exit codes: 0 ok. 2 bad', 'usage. 1 other.', '', '9 not this'])], [0, 2, 1]);
  assert.deepEqual([...namedExitCodes('Exit 0: go. On exit code 2, stop. The script exits 3. exit-4 is not one.')], [0, 2, 3]);
  const groups = parseTechniques('# T\n\n## A\n\n### x\n\none two\n\n## B\n\nintro\n\n### y\n\nthree\n');
  assert.deepEqual(groups.map((g) => [g.title, g.entries.map((e) => [e.id, wordCount(e.body)])]), [['A', [['x', 2]]], ['B', [['y', 1]]]]);
  const skill = [
    '## Terms', '', '- **Check**: x', '- **Status**: y', '  - `a`: one', '    more `b`: not an item',
    '  - `c-d`: two', '- **Gap**: z', '  - `e`: not a status', '', '## Steps', '',
    '1. Rank in this order: `x`, `y-z`,', '   `w`. Then `v`.', '', '## Other', '- `f`: no',
  ].join('\n');
  assert.deepEqual(definedStatuses(skill), ['a', 'c-d']);
  assert.deepEqual(rankingOrder(skill), ['x', 'y-z', 'w']);
  assert.deepEqual(stepVerdicts('## Steps\n\n- Give each rule one verdict: `a`, `b-c` or\n  `d`. Then `e`.\n'), ['a', 'b-c', 'd']);
  assert.deepEqual(definedVerdicts('## Verdicts\n\n- `a`: one\n  `x`: no\n- `b`: two\n\n## Next\n- `c`: no\n'), ['a', 'b']);
  assert.deepEqual(reportHeadings('## Report format\n\n```markdown\n# T\n## A\n### s\n## B\n```\n\n## Limits\n'), ['A', 'B']);
  assert.deepEqual([...namedFlags('run `a --repo-dir x --format md`; not x--y or ---z; --json.')], ['--repo-dir', '--format', '--json']);
  assert.deepEqual(retiredNames('a --output b; in-ci-x; within-ci; Closure here; local-only'), ['local-only', 'closure']);
  assert.deepEqual(retiredNames('--out; in-ci; ci-unread; scheduled-only'), ['--out', 'in-ci', 'ci-unread', 'scheduled-only']);
  const steps = '## Steps\n\n1. One.\n   more\n2. Two `--x`.\n   - Exit 2: go.\n3. Three.\n\n## Next\n4. not a step\n';
  assert.equal(stepText(steps, 2), '2. Two `--x`.\n   - Exit 2: go.');
  assert.equal(stepText(steps, 3), '3. Three.\n');
  assert.equal(stepText(steps, 4), '');
  assert.deepEqual(stepPointers('Step 6 of `SKILL.md` reads; step\n2 of `SKILL.md` and step 3 of README'), [6, 2]);
});

test('the report format has "Suppressions" before "Recommendations", a Root example line and a column per verdict', () => {
  const headings = reportHeadings(SKILL);
  const supp = headings.indexOf('Suppressions');
  assert.ok(supp !== -1 && supp < headings.indexOf('Recommendations'), 'headings: ' + headings.join(', '));
  assert.match(SKILL, /\n {3}- Root example: </);
  const table = SKILL.split('\n').find((l) => l.startsWith('| Rule file | Rules |'));
  assert.ok(table, 'the rule-file table is missing');
  const columns = table.split('|').map((c) => c.trim()).filter(Boolean).slice(2);
  assert.deepEqual(columns, definedVerdicts(RULE_SWEEP));
  assert.match(SKILL, /\n### Ablation candidates\n/);
});
