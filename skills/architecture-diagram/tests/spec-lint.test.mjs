// Local test (see docs/third-party-skills.md): upstream's spec.js must keep
// reading the template that carries our local edits. Needs only Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fillTemplate, readTemplate, skillDir } from './fill-template.mjs';

const spec = createRequire(import.meta.url)(path.join(skillDir, 'references', 'spec.js'));
const problems = html => spec.lint(html).filter(f => f.severity !== 'info').map(f => f.code);

test('the filled template lints clean', () => {
  assert.deepEqual(problems(fillTemplate(readTemplate())), []);
});

test('the raw template fails on its placeholders', () => {
  assert.ok(problems(readTemplate()).includes('AD020'));
});

test('a grounded diagram asks for evidence on a planned node until it is marked', () => {
  const grounded = fillTemplate(readTemplate()).replace('commit: ""', 'commit: "abc1234"');
  const planned = grounded.replace('data-id="orch"', 'data-id="orch" data-status="planned"');
  const orch = html => spec.lint(html).filter(f => f.code === 'AD040' && f.message.includes('"orch"')).length;
  assert.equal(orch(planned), 1);
  assert.equal(orch(planned.replace('data-id="orch" data-status="planned"', '$& data-assumed="planned, not built"')), 0);
});
