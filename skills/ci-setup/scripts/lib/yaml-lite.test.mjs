import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, readWorkflow, YamlLiteError } from './yaml-lite.mjs';

test('parses mappings, sequences, scalars and flow collections', () => {
  const doc = parseYaml([
    '# comment',
    'name: ci',
    'on:',
    '  pull_request:',
    '    types: [opened, synchronize]',
    '  push:',
    '    branches: [main]',
    '  workflow_dispatch: {}',
    'permissions: {}',
    'jobs:',
    '  a:',
    '    timeout-minutes: 5   # trailing comment',
    '    if: always()',
    '    needs: [b, c]',
    '    permissions:',
    '      contents: read',
    '    steps:',
    '      - uses: actions/checkout@v7.0.1',
    '        with:',
    '          persist-credentials: false',
    '          fetch-depth: 0',
    "      - run: echo 'hi'",
    '      - name: "quoted: value"',
    "        cron: '17 3 * * *'",
    '',
  ].join('\n'));
  assert.equal(doc.name, 'ci');
  assert.deepEqual(doc.on.pull_request.types, ['opened', 'synchronize']);
  assert.deepEqual(doc.on.workflow_dispatch, {});
  assert.deepEqual(doc.permissions, {});
  const a = doc.jobs.a;
  assert.equal(a['timeout-minutes'], 5);
  assert.equal(a.if, 'always()');
  assert.deepEqual(a.needs, ['b', 'c']);
  assert.equal(a.steps[0].uses, 'actions/checkout@v7.0.1');
  assert.equal(a.steps[0].with['persist-credentials'], false);
  assert.equal(a.steps[0].with['fetch-depth'], 0);
  assert.equal(a.steps[1].run, "echo 'hi'");
  assert.equal(a.steps[2].name, 'quoted: value');
  assert.equal(a.steps[2].cron, '17 3 * * *');
});

test('keeps expressions and literal block scalars intact', () => {
  const doc = parseYaml([
    'jobs:',
    '  a:',
    "    if: ${{ !cancelled() && needs.x.outputs.code == 'true' }}",
    '    steps:',
    '      - run: |',
    '          echo "# not a comment"',
    '',
    '            indented',
    '          done',
    '      - run: |-',
    '          one',
    '      - name: after',
    '',
  ].join('\n'));
  assert.equal(doc.jobs.a.if, "${{ !cancelled() && needs.x.outputs.code == 'true' }}");
  assert.equal(doc.jobs.a.steps[0].run, 'echo "# not a comment"\n\n  indented\ndone\n');
  assert.equal(doc.jobs.a.steps[1].run, 'one');
  assert.equal(doc.jobs.a.steps[2].name, 'after');
});

test('reads "on" as a string key and scalar sequences', () => {
  const doc = parseYaml('on:\n  schedule:\n    - cron: "5 1 * * *"\nlist:\n  - a\n  - 2\n  - true\n');
  assert.equal(doc.on.schedule[0].cron, '5 1 * * *');
  assert.deepEqual(doc.list, ['a', 2, true]);
});

const unsupported = {
  anchor: 'a: &x 1\n',
  alias: 'a: *x\n',
  tag: 'a: !!str 1\n',
  folded: 'a: >\n  text\n',
  document: '---\na: 1\n',
  merge: 'a:\n  <<: {}\n',
  duplicate: 'a: 1\na: 2\n',
  nestedFlow: 'a: [[1]]\n',
  multiLineFlow: 'a: [1,\n  2]\n',
  tab: 'a:\n\tb: 1\n',
  seqAtKeyIndent: 'a:\n- 1\n',
  badIndent: 'a:\n    b: 1\n  c: 2\n',
  complexKey: '? a\n',
  notMapping: '- a\n',
  unterminatedQuote: 'a: "x\n',
};
for (const [name, text] of Object.entries(unsupported)) {
  test(`throws a clear error on unsupported shape: ${name}`, () => {
    assert.throws(() => parseYaml(text, { file: 'x.yml' }), (e) => e instanceof YamlLiteError && /^x\.yml:\d+: yaml-lite: /.test(e.message));
  });
}

test('readWorkflow requires a jobs mapping and step sequences', () => {
  assert.throws(() => readWorkflow('name: x\n'), /needs a "jobs" mapping/);
  assert.throws(() => readWorkflow('jobs:\n  a:\n    steps: 1\n'), /must be a sequence/);
  assert.ok(readWorkflow('jobs:\n  a:\n    steps:\n      - run: x\n').jobs.a);
});
