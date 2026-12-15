// Markdown report for a factory-audit report. Pure: report in, text out.
//
//   renderMarkdown(report) -> string
//
// Everything that came from the audited repository (paths, notes, warnings) is data. A path goes
// into a code span whose fence is longer than any run of backticks inside it, and a pipe is
// escaped, so that it cannot end the span or the table cell. That holds for a path inside a
// warning too: a warning that has the form "<path>: <fixed message>" shows its path in a code span.
// Free text goes through plain(), which escapes Markdown characters. Control characters and
// Unicode format characters are removed first. The report holds no line of repository text, so
// the evidence is a path and a line number, the kind of place ("workflow" or "task") and a note
// that the audit composed itself.

import { cleanText } from './evaluate.mjs';

const clean = (value) => cleanText(value, 500);

// A value in a code span that survives a table cell. Also used by lib/github.mjs.
export function code(value) {
  const text = clean(value);
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + text.replace(/\|/g, '\\|') + pad + fence;
}

// Plain text with the Markdown characters escaped.
export function plain(value) {
  return clean(value).replace(/([\\`*_{}\[\]<>|~&])/g, '\\$1');
}

// "<path>: <message>" where the message is one of the fixed messages of this audit.
const PATH_WARNING = /^(.+): (not read \(.*\)|not valid JSON|the top level is not an object|a value that starts at line \d+ never closes|\d+ uses: lines? neither .*)$/s;

function warningText(warning) {
  const m = PATH_WARNING.exec(clean(warning));
  return m ? code(m[1]) + ': ' + plain(m[2]) : plain(warning);
}

const CI_SYSTEMS = /^(CI systems other than GitHub Actions:) (.+)$/;

function notReadText(item) {
  const m = CI_SYSTEMS.exec(clean(item));
  return m ? plain(m[1]) + ' ' + m[2].split(', ').map((p) => code(p)).join(', ') : plain(item);
}

function evidenceText(e) {
  if (e.kind === 'dep') return (e.note === undefined ? '' : code(e.note) + ' in ') + code(e.path);
  const at = code(e.line === undefined ? e.path : e.path + ':' + e.line);
  const detail = [e.where, e.note].filter((x) => x !== undefined && x !== '').map(plain);
  return detail.length > 0 ? at + ' (' + detail.join('; ') + ')' : at;
}

const SHOWN = 3;
const GUIDE_CLASSES = 10;

function evidenceCell(check) {
  if (check.evidence.length === 0) return '';
  const shown = check.evidence.slice(0, SHOWN).map(evidenceText);
  const more = check.evidence.length - SHOWN + (check.evidence_omitted ?? 0);
  return shown.join('; ') + (more > 0 ? '; and ' + more + ' more' : '');
}

function statusCell(check) {
  if (!check.per_language) return check.status;
  return check.status + ' (' + check.per_language.map((p) => p.language + ': ' + p.status).join(', ') + ')';
}

function groupTable(group) {
  const rows = group.checks.map((c) => '| ' + [plain(c.title), c.tier, statusCell(c), evidenceCell(c)].join(' | ') + ' |');
  return ['## ' + plain(group.title), '', '| Check | Tier | Status | Evidence |', '| --- | --- | --- | --- |', ...rows, ''];
}

function workflowLines(report) {
  const workflows = report.workflows ?? [];
  if (workflows.length === 0) return ['No GitHub Actions workflow files.', ''];
  const lines = workflows.map((w) => '- ' + code(w.path) + ': '
    + (w.events === null ? 'events not understood' : w.events.length > 0 ? 'events ' + w.events.map(plain).join(', ') : 'no events'));
  return [...lines, ''];
}

const GAP_INTRO = 'These baseline checks are not visibly run by a workflow line. Open the files that the evidence names '
  + 'and confirm whether a workflow reaches each tool through a task runner or a script.';

function gapLines(gaps) {
  if (gaps.length === 0) return ['No baseline checks to confirm.', ''];
  return [GAP_INTRO, '', ...gaps.map((g) => {
    const where = g.per_language
      ? g.per_language.map((p) => p.language + ' ' + p.status).join(', ')
      : (g.languages.length > 0 ? g.languages.join(', ') + ' ' : '') + g.status;
    return '- ' + plain(g.id) + ': ' + where + '. ' + plain(g.catches);
  }), ''];
}

function historyLines(h) {
  if (!h.available) {
    const lines = ['History is unavailable: ' + plain(h.reason) + '.', ''];
    // The review guide needs no git, so it is shown whenever the audit looked for it.
    return 'review_guide' in h ? [...lines, ...guideLines(h.review_guide)] : lines;
  }
  const lines = [
    h.commits_read + ' non-merge commits read (limit ' + h.max_commits + (h.truncated ? ', more exist' : '') + '); '
      + h.fixes + ' fixes, of which ' + h.reverts + ' reverts.',
  ];
  if (h.shallow) lines.push('The clone is shallow, so the history is cut short.');
  lines.push('');
  if (h.hot_files.length > 0) {
    lines.push('Files changed by the most fix commits:', '', '| File | Fix commits |', '| --- | --- |');
    for (const f of h.hot_files) lines.push('| ' + code(f.path) + ' | ' + f.fix_commits + ' |');
    lines.push('');
  }
  return [...lines, ...guideLines(h.review_guide)];
}

function guideLines(guide) {
  if (!guide) return ['No review guide found.', ''];
  if (guide.skipped) return ['Review guide ' + code(guide.path) + ' was not read (' + plain(guide.skipped) + ').', ''];
  const shown = guide.classes.slice(0, GUIDE_CLASSES).map((c) => plain(c.class) + ' (' + c.bullets + ')').join(', ');
  const more = guide.classes.length > GUIDE_CLASSES ? ', and ' + (guide.classes.length - GUIDE_CLASSES) + ' more classes' : '';
  return ['Review guide ' + code(guide.path) + ', bullets per class: ' + (shown || 'no class tags') + more + '.', ''];
}

const KIND_LIMIT = 4;

function kindsText(kinds) {
  const list = Object.entries(kinds).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const shown = list.slice(0, KIND_LIMIT).map(([k, n]) => plain(k) + ' ' + n);
  return shown.join(', ') + (list.length > KIND_LIMIT ? ', and ' + (list.length - KIND_LIMIT) + ' more kinds' : '');
}

function suppressionLines(s) {
  if (!s) return [];
  const lines = [s.total + ' suppression comments in ' + s.files_with_suppressions + ' of ' + s.files_scanned + ' source files scanned'
    + ' (lint ' + s.by_category.lint + ', types ' + s.by_category.types + ')' + (s.complete ? '.' : '; incomplete, so the counts are a floor.'), ''];
  if (s.total === 0) return lines;
  lines.push('By kind: ' + s.by_kind.map((k) => plain(k.kind) + ' ' + k.count).join(', ') + '.', '');
  lines.push('| File | Suppressions | Kinds |', '| --- | --- | --- |');
  for (const f of s.top_files) lines.push('| ' + code(f.path) + ' | ' + f.total + ' | ' + kindsText(f.kinds) + ' |');
  lines.push('');
  if (s.hot_overlap === null) lines.push('Hot files: history not read.', '');
  else if (s.hot_overlap.length === 0) lines.push('No hot file of the history has a suppression.', '');
  else {
    lines.push('Hot files with suppressions:', '', '| File | Fix commits | Suppressions |', '| --- | --- | --- |');
    for (const f of s.hot_overlap) lines.push('| ' + code(f.path) + ' | ' + f.fix_commits + ' | ' + f.suppressions + ' |');
    lines.push('');
  }
  return lines;
}

function rulePathLines(r) {
  if (!r) return [];
  const lines = [r.names_checked + ' paths and package scripts named in ' + r.files_checked + ' rule files checked; '
    + (r.missing.length + r.missing_omitted) + ' missing'
    + (r.files_omitted > 0 ? '; ' + r.files_omitted + ' more rule files not checked (the agent-rules evidence limit)' : '') + '.', ''];
  for (const m of r.missing) lines.push('- ' + code(m.path + ':' + m.line) + ': ' + plain(m.kind) + ' missing');
  if (r.missing_omitted > 0) lines.push('- and ' + r.missing_omitted + ' more');
  for (const n of r.not_read) lines.push('- ' + code(n.path) + ': not read (' + plain(n.reason) + ')');
  if (r.missing.length > 0 || r.not_read.length > 0) lines.push('');
  return lines;
}

export function renderMarkdown(report) {
  const s = report.summary;
  const unread = report.repo.unread ?? [];
  const out = ['# Factory audit', ''];
  out.push('Languages: ' + (report.languages.length > 0 ? report.languages.join(', ') : 'none detected') + '.');
  out.push(report.repo.files_scanned + ' files scanned (' + report.repo.source + ')' + (report.repo.truncated ? ', truncated: absent checks read unknown' : '')
    + (unread.length > 0 ? ', ' + unread.length + ' needed files unread: absent checks read unknown' : '') + '.');
  out.push('');
  out.push('Summary: ' + Object.entries(s).filter(([, n]) => n > 0).map(([k, n]) => n + ' ' + k.replace(/_/g, '-')).join(', ') + '.', '');
  out.push('## Workflows', '', ...workflowLines(report));
  out.push('## Not read', '');
  for (const item of report.coverage.not_read) out.push('- ' + notReadText(item));
  for (const item of report.coverage.warnings) out.push('- Warning: ' + warningText(item));
  out.push('');
  for (const group of report.groups) out.push(...groupTable(group));
  out.push('## Baseline checks to confirm', '', ...gapLines(report.gaps));
  out.push('## History', '', ...historyLines(report.history));
  if (report.suppressions) out.push('## Suppressions', '', ...suppressionLines(report.suppressions));
  if (report.rule_paths) out.push('## Names in rule files', '', ...rulePathLines(report.rule_paths));
  return out.join('\n').replace(/\n+$/, '') + '\n';
}
