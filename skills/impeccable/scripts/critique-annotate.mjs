#!/usr/bin/env node
// Builds an annotated critique page. Local addition (docs/third-party-skills.md).
//
//   node critique-annotate.mjs --page <page.html> --data <critique.annotate.js> --out <page.annotated.html> [--base-url <url>]
//
// Writes one self-contained HTML file: the page, critique-annotate-engine.js and
// the critique data, in that order, before the page's last </body>. Checks the
// data first and exits 1 with every error it found. Needs Node 18 or later and
// no packages. See reference/critique.md, "Annotated critique page".
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ENGINE_PATH = resolve(HERE, 'critique-annotate-engine.js');
export const SEVERITIES = ['P0', 'P1', 'P2', 'P3', 'Minor'];
export const POSITIONS = ['right', 'top', 'top-right', 'left', 'inside-right'];

// The data script as the page runs it: `annotate` is the engine's entry point.
export const wrapData = (source) => `(function (annotate) {\n${source}\n})(window.__impeccableAnnotate);`;

// A script body must not end its own <script> element early: escape "</script", and
// "<!--", which with a later "<script" puts the parser in a state that skips the end tag.
// Both escapes mean the same characters inside a JavaScript string, template or regex (\x21 is "!").
const scriptSafe = (s) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\x21--');

// Runs the data script in a VM with stand-in finders and returns the data object.
// Nothing in the data touches the DOM until the page asks a finder for an element.
export function loadData(source, filename = 'data.js') {
  const calls = [];
  const finder = (name) => (...args) => { const f = () => null; f.helper = name; f.args = args; return f; };
  const helpers = { sel: finder('sel'), text: finder('text'), aria: finder('aria'), overflowing: finder('overflowing') };
  const api = (input) => { calls.push(typeof input === 'function' ? input(helpers) : input); };
  api.helpers = helpers;
  const ctx = vm.createContext({ window: { __impeccableAnnotate: api }, console });
  vm.runInContext(wrapData(source), ctx, { filename, timeout: 2000 });
  if (calls.length !== 1) throw new Error(`the data script must call annotate(...) exactly once; it called it ${calls.length} times`);
  return calls[0];
}

const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Returns { errors, warnings }. An error stops the build; a warning is printed.
export function validateData(d) {
  const errors = [], warnings = [];
  if (!d || typeof d !== 'object') return { errors: ['annotate(...) received no data object'], warnings };
  const issues = Array.isArray(d.issues) ? d.issues : [];
  const pins = Array.isArray(d.pins) ? d.pins : [];
  if (!issues.length) errors.push('issues: give at least one issue');
  if (!pins.length) errors.push('pins: give at least one pin');

  const ids = new Set();
  for (const [i, is] of issues.entries()) {
    const at = `issues[${i}]`;
    if (!isObj(is)) { errors.push(`${at}: must be an object`); continue; }
    if (!isStr(is.id)) errors.push(`${at}: id must be a non-empty string`);
    else if (ids.has(is.id)) errors.push(`${at}: duplicate id "${is.id}"`);
    else ids.add(is.id);
    if (!SEVERITIES.includes(is.severity)) errors.push(`${at}: severity must be one of ${SEVERITIES.join(', ')}`);
    if (!isStr(is.title)) errors.push(`${at}: title must be a non-empty string`);
    for (const k of ['why', 'fix', 'cmd']) if (is[k] != null && typeof is[k] !== 'string') errors.push(`${at}: ${k} must be a string`);
  }

  const views = d.views && Array.isArray(d.views.list) ? d.views.list : [];
  if (d.views && !Array.isArray(d.views.list)) errors.push('views.list must be an array');
  const viewIds = new Set();
  for (const [i, v] of views.entries()) {
    const at = `views.list[${i}]`;
    if (!isObj(v)) { errors.push(`${at}: must be an object`); continue; }
    if (!isStr(v.id)) errors.push(`${at}: id must be a non-empty string`);
    else if (viewIds.has(v.id)) errors.push(`${at}: duplicate id "${v.id}"`);
    else viewIds.add(v.id);
    if (!isStr(v.label)) errors.push(`${at}: label must be a non-empty string`);
    if (v.click != null && typeof v.click !== 'function') errors.push(`${at}: click must be a finder`);
    if (v.hash != null && typeof v.hash !== 'string') errors.push(`${at}: hash must be a string such as "view=${v.id}"`);
    if (v.click == null && v.hash == null) errors.push(`${at}: give click (a finder for the control) or hash, so the engine can switch to it`);
  }
  if (d.views && d.views.current != null && typeof d.views.current !== 'function') errors.push('views.current must be a function that returns a view id');
  if (d.views && d.views.default != null && !viewIds.has(d.views.default)) errors.push(`views.default "${d.views.default}" is not a view id`);
  if (views.length && d.views.current == null && !views.some((v) => isObj(v) && v.hash)) warnings.push('views: no view has a hash and views.current is missing, so the engine always reads the current view as the default');

  const labels = new Set(), pinned = new Set();
  for (const [i, p] of pins.entries()) {
    if (!isObj(p)) { errors.push(`pins[${i}]: must be an object`); continue; }
    const at = `pins[${i}]${isStr(p.label) ? ` (${p.label})` : ''}`;
    if (!isStr(p.label)) errors.push(`${at}: label must be a non-empty string`);
    else {
      if (labels.has(p.label)) errors.push(`${at}: duplicate label`);
      labels.add(p.label);
      if (p.label.length > 3) errors.push(`${at}: label is ${p.label.length} characters; a circle holds 2, at most 3`);
      else if (p.label.length === 3) warnings.push(`${at}: a 3-character label is tight in a circle; 2 fit`);
    }
    if (!ids.has(p.issue)) errors.push(`${at}: issue "${p.issue}" is not an issue id`);
    else pinned.add(p.issue);
    if (typeof p.find !== 'function') errors.push(`${at}: find must be a finder or a function that returns an element`);
    if (!isStr(p.text)) errors.push(`${at}: text must say what is wrong at this element`);
    if (p.at != null && !POSITIONS.includes(p.at)) errors.push(`${at}: at must be one of ${POSITIONS.join(', ')}`);
    if (p.views != null) {
      if (!Array.isArray(p.views) || !p.views.every(isStr)) errors.push(`${at}: views must be an array of view ids or "*"`);
      else if (!views.length && !(p.views.length === 1 && p.views[0] === '*')) errors.push(`${at}: views names views, but the data has no views.list`);
      else for (const v of p.views) if (v !== '*' && !viewIds.has(v)) errors.push(`${at}: view "${v}" is not a view id`);
    } else if (views.length) warnings.push(`${at}: no views given, so it shows on every view`);
  }
  for (const id of ids) if (!pinned.has(id)) warnings.push(`issue "${id}" has no pin; it shows in the panel without a chip`);

  if (d.score != null) {
    const s = d.score;
    if (!isNum(s.now) || !isNum(s.max) || s.max <= 0 || s.now < 0 || s.now > s.max) errors.push('score: now and max must be finite numbers with 0 <= now <= max');
    if (s.wasMax != null && (!isNum(s.wasMax) || s.wasMax <= 0)) errors.push('score: wasMax must be a positive finite number');
    if (s.was != null && (!isNum(s.was) || s.was < 0 || s.was > (s.wasMax || s.max))) errors.push('score: was must be a finite number within its maximum (wasMax, or max)');
  }
  if (d.header != null && !isStr(d.header)) errors.push('header must be a CSS selector string');
  return { errors, warnings };
}

// Relative asset URLs in the page: the copy, written elsewhere, cannot load them without --base-url.
export function relativeAssets(html) {
  const out = new Set();
  const attr = /<(?:link|script|img|source|iframe|video|audio)\b[^>]*?\s(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const m of html.matchAll(attr)) {
    const value = m[2] ?? m[3] ?? m[4];
    // srcset holds "url 2x, url 640w": every candidate's first token is a URL
    const urls = m[1].toLowerCase() === 'srcset' ? value.split(',').map((c) => c.trim().split(/\s+/)[0]) : [value.trim()];
    for (const u of urls) if (u && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u)) out.add(u);
  }
  return [...out];
}

// Returns the annotated page as a string.
export function buildAnnotated({ pageHtml, dataSource, engineSource = readFileSync(ENGINE_PATH, 'utf8'), baseUrl }) {
  let page = pageHtml;
  if (baseUrl) {
    const base = `<base href="${baseUrl.replace(/"/g, '&quot;')}">`;
    const head = /<head\b[^>]*>/i.exec(page);
    page = head ? page.slice(0, head.index + head[0].length) + base + page.slice(head.index + head[0].length) : base + page;
  }
  const scripts = `<script id="impeccable-annotate-engine">\n${scriptSafe(engineSource)}\n</script>\n`
    + `<script id="impeccable-annotate-data">\n${scriptSafe(wrapData(dataSource))}\n</script>\n`;
  const i = page.toLowerCase().lastIndexOf('</body>');
  return i >= 0 ? page.slice(0, i) + scripts + page.slice(i) : page + scripts;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!['--page', '--data', '--out', '--base-url'].includes(k)) throw new Error(`unknown argument: ${k}`);
    if (argv[i + 1] == null) throw new Error(`${k} needs a value`);
    out[k.slice(2)] = argv[++i];
  }
  for (const k of ['page', 'data', 'out']) if (!out[k]) throw new Error(`--${k} is required`);
  return out;
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv); } catch (e) {
    console.error(`critique-annotate: ${e.message}\nusage: node critique-annotate.mjs --page <page.html> --data <critique.annotate.js> --out <out.html> [--base-url <url>]`);
    return 2;
  }
  const dataSource = readFileSync(args.data, 'utf8');
  let data;
  try { data = loadData(dataSource, args.data); } catch (e) { console.error(`critique-annotate: ${args.data}: ${e.message}`); return 1; }
  const { errors, warnings } = validateData(data);
  for (const w of warnings) console.error(`warning: ${w}`);
  if (errors.length) { for (const e of errors) console.error(`error: ${e}`); return 1; }
  const pageHtml = readFileSync(args.page, 'utf8');
  const rel = args['base-url'] ? [] : relativeAssets(pageHtml);
  if (rel.length) console.error(`warning: the page loads ${rel.length} relative URL(s) (${rel.slice(0, 3).join(', ')}${rel.length > 3 ? ', …' : ''}); pass --base-url with the page's directory or server URL, or the copy loses them`);
  const html = buildAnnotated({ pageHtml, dataSource, baseUrl: args['base-url'] });
  mkdirSync(dirname(resolve(args.out)), { recursive: true });
  writeFileSync(args.out, html);
  const views = data.views && data.views.list ? data.views.list.length : 0;
  console.log(`wrote ${resolve(args.out)} (${html.length} bytes): ${data.issues.length} issues, ${data.pins.length} pins, ${views} views`);
  return 0;
}

// Run main() only when Node started this file. Compare real paths: the skill is
// installed through symlinks (~/.claude/skills/impeccable), and Node reports
// import.meta.url as the real path, so a plain comparison never matched there and
// the builder exited 0 having written nothing.
const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };
const isMain = (argv1, metaUrl = import.meta.url) => {
  const a = argv1 && realOrNull(resolve(argv1));
  return !!a && a === realOrNull(fileURLToPath(metaUrl));
};
if (isMain(process.argv[1])) process.exitCode = main();
