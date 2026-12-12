import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_SHELL_SCRIPTS, collectSources, stripNonCommands, workflowEvents, yamlLines } from './sources.mjs';

const BOM = '\u{feff}';
const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// Builds a temp tree from { path: content } and returns the root and the file list.
function tree(entries) {
  const root = mkdtempSync(join(tmpdir(), 'factory-audit-sources-'));
  dirs.push(root);
  for (const [path, content] of Object.entries(entries)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return { root, files: Object.keys(entries) };
}

const texts = (lines) => lines.map((l) => l.text);
const wf = (body) => 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n' + body;

// ---- run: and uses: values --------------------------------------------------------------

test('reads every run: scalar form', () => {
  const lines = yamlLines(wf([
    '      - run: npm test',
    '      - run: "npm run lint"',
    "      - run: 'cargo test'",
    '      - run: eslint . # trailing comment',
    '      - run: "tsc --noEmit" # quoted, then a comment',
    '      - name: Build',
    '        run: make build',
    '      - "run": ruff check .',
    '',
  ].join('\n')));
  assert.deepEqual(texts(lines), [
    'npm test', 'npm run lint', 'cargo test', 'eslint .', 'tsc --noEmit', 'make build', 'ruff check .',
  ]);
  assert.ok(lines.every((l) => l.kind === 'run'));
  assert.equal(lines[0].line, 6);
});

test('reads the value of a quoted run: with escapes and keeps a "#" inside the quotes', () => {
  const lines = yamlLines(wf('      - run: "echo \\"a #b\\" && npm test"\n      - run: \'echo it\'\'s\'\n'));
  assert.deepEqual(texts(lines), ['echo "a #b" && npm test', "echo it's"]);
});

test('reads uses: values, with the comment cut, and a job-level uses:', () => {
  const lines = yamlLines([
    'on: push',
    'jobs:',
    '  call:',
    '    uses: ./.github/workflows/reusable.yml',
    '  build:',
    '    steps:',
    '      - uses: actions/checkout@v4 # v4.1.1',
    '      - uses: "actions/setup-node@abc"',
    '',
  ].join('\n'));
  assert.deepEqual(lines.map((l) => [l.kind, l.text]), [
    ['uses', './.github/workflows/reusable.yml'],
    ['uses', 'actions/checkout@v4'],
    ['uses', 'actions/setup-node@abc'],
  ]);
});

test('reads every block scalar header of run:', () => {
  for (const header of ['|', '>', '|-', '|+', '>-', '|2', '|-2', '|2-', '|+1', '> # comment', '|- # comment']) {
    const lines = yamlLines(wf('      - run: ' + header + '\n          eslint .\n          tsc\n      - run: after\n'));
    // A literal block ("|") is one command per line. A folded block (">") joins the lines.
    const folded = header[0] === '>';
    assert.deepEqual(texts(lines), folded ? ['eslint . tsc', 'after'] : ['eslint .', 'tsc', 'after'], 'header ' + header);
    assert.equal(lines[0].line, 7);
    assert.equal(lines[1].line, folded ? 9 : 8);
  }
});

test('ends a block at the first non-blank line indented no more than the key; drops blanks and comments', () => {
  const lines = yamlLines(wf([
    '      - name: x',
    '        run: |',
    '          # a comment',
    '          eslint .',
    '',
    '          tsc',
    '        shell: bash',
    '      - run: |',
    '          last',
  ].join('\n')));
  assert.deepEqual(texts(lines), ['eslint .', 'tsc', 'last']);
});

test('joins a backslash continuation in a block and keeps the first line number', () => {
  const lines = yamlLines(wf('      - run: |\n          pip install \\\n            shellcheck-py\n          shellcheck x.sh\n'));
  assert.deepEqual(texts(lines), ['pip install shellcheck-py', 'shellcheck x.sh']);
  assert.equal(lines[0].line, 7);
  assert.equal(lines[1].line, 9);
});

test('a command with an env prefix on a continued line is cited at its first line, by design', () => {
  const lines = yamlLines(wf('      - run: |\n          PROMTOOL="$x/promtool" \\\n          node --test a.test.mjs\n'));
  assert.deepEqual(texts(lines), ['PROMTOOL="$x/promtool" node --test a.test.mjs']);
  assert.equal(lines[0].line, 7);
});

// ---- what is not a line -----------------------------------------------------------------

test('a step name that names a tool is not a line', () => {
  const lines = yamlLines(wf('      - name: Run eslint and shellcheck\n        run: npm test\n'));
  assert.deepEqual(texts(lines), ['npm test']);
});

test('if, env, with, paths and prompt text are not lines', () => {
  const lines = yamlLines([
    'on:',
    '  push:',
    '    paths:',
    '      - "scripts/shellcheck.sh"',
    'jobs:',
    '  build:',
    '    if: github.event.head_commit.message == \'run eslint\'',
    '    steps:',
    '      - name: Review',
    '        uses: anthropics/claude-code-action@v1',
    '        env:',
    '          run: eslint .',
    '          uses: tsc',
    '        with:',
    '          run: vitest',
    '          prompt: |',
    '            run: npm run lint',
    '            uses: foo/bar@v1',
    '          other: |2-',
    '            run: ruff check',
    '      - run: npm test',
    '',
  ].join('\n'));
  assert.deepEqual(lines.map((l) => [l.kind, l.text]), [
    ['uses', 'anthropics/claude-code-action@v1'],
    ['run', 'npm test'],
  ]);
});

test('a job id named like a prose key does not hide its steps', () => {
  for (const id of ['label', 'summary', 'comment', 'title', 'message', 'text', 'body', 'tags', 'types']) {
    const lines = yamlLines('on: [pull_request]\njobs:\n  ' + id + ':\n    steps:\n      - run: npm run lint\n');
    assert.deepEqual(texts(lines), ['npm run lint'], 'job id ' + id);
  }
});

test('name: "Lint" # comment does not hide the run: that follows', () => {
  const lines = yamlLines(wf('      - name: "Lint" # eslint\n        run: npm run lint\n      - name: \'Test\' # vitest\n        run: npm test\n'));
  assert.deepEqual(texts(lines), ['npm run lint', 'npm test']);
});

test('a top-level run: key outside a list item is not a line', () => {
  assert.deepEqual(yamlLines('run: eslint .\nenv:\n  run: x\n'), []);
});

test('reads CRLF line endings and a BOM', () => {
  const lines = yamlLines(BOM + wf('      - run: npm test\r\n      - run: |\r\n          tsc\r\n'));
  assert.deepEqual(texts(lines), ['npm test', 'tsc']);
});

// ---- on: events -------------------------------------------------------------------------

test('workflowEvents reads each understood shape', () => {
  assert.deepEqual(workflowEvents('on:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:\njobs: {}\n'), ['pull_request', 'push', 'workflow_dispatch']);
  assert.deepEqual(workflowEvents('on: [push, pull_request]\n'), ['pull_request', 'push']);
  assert.deepEqual(workflowEvents('on: ["push", \'pull_request\'] # trigger\n'), ['pull_request', 'push']);
  assert.deepEqual(workflowEvents('on: push\n'), ['push']);
  assert.deepEqual(workflowEvents('on: {push: {branches: [main]}, schedule: [{cron: "0 0 * * *"}]}\n'), ['push', 'schedule']);
  assert.deepEqual(workflowEvents('"on":\n  merge_group:\n'), ['merge_group']);
  assert.deepEqual(workflowEvents("'on': push\n"), ['push']);
  assert.deepEqual(workflowEvents('true:\n  release:\n    types: [published]\n'), ['release']);
  assert.deepEqual(workflowEvents('name: x\non:\n  # comment\n  push:\n\n  pull_request:\njobs:\n  on:\n    steps: []\n'), ['pull_request', 'push']);
  assert.deepEqual(workflowEvents('on: []\n'), []);
});

test('workflowEvents reads a block sequence', () => {
  assert.deepEqual(workflowEvents('on:\n  - push\n  - pull_request # c\n'), ['pull_request', 'push']);
});

test('workflowEvents: an input named push does not count as an event', () => {
  const text = 'on:\n  workflow_dispatch:\n    inputs:\n      push:\n        description: x\n';
  assert.deepEqual(workflowEvents(text), ['workflow_dispatch']);
  assert.deepEqual(workflowEvents('on: {workflow_dispatch: {inputs: {push: {type: boolean}}}}\n'), ['workflow_dispatch']);
});

test('workflowEvents returns null for every shape it does not understand', () => {
  const cases = {
    'a multi-line flow sequence': 'on: [\n  push,\n  pull_request\n]\n',
    'a multi-line flow mapping': 'on: {\n  pull_request: {}\n}\n',
    'a flow sequence that does not close': 'on: [workflow_dispatch,\n  pull_request]\n',
    'no on key': 'name: x\njobs: {}\n',
    'an empty on': 'on:\njobs: {}\n',
    'an anchor': 'on: &trigger\n  push:\n',
    'an alias': 'on: *trigger\n',
    'a merge key': 'on:\n  <<: *base\n',
    'an event with a capital': 'on: [Push]\n',
    'a scalar list': 'on: push, pull_request\n',
    'an expression': 'on: ${{ inputs.event }}\n',
    'an unbalanced flow mapping': 'on: {push: {branches: [main]}\n',
    'a key that is not an event name': 'on:\n  workflow-dispatch:\n',
    'a mixed block': 'on:\n  push:\n  - pull_request\n',
  };
  for (const [name, text] of Object.entries(cases)) assert.equal(workflowEvents(text), null, name);
});

// ---- collectSources ---------------------------------------------------------------------

test('collectSources reads workflows in sorted order and sends action files to task_lines', () => {
  const { root, files } = tree({
    '.github/workflows/z.yml': 'on: [push]\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n      - run: pytest\n',
    '.github/workflows/a.yaml': 'on: weird {\njobs:\n  a:\n    steps:\n      - run: ruff check .\n',
    '.github/workflows/notes.md': '- run: nope\n',
    '.github/actions/setup/action.yml': 'runs:\n  using: composite\n  steps:\n    - run: npm ci\n      shell: bash\n    - uses: actions/cache@v4\n',
    '.gitlab-ci.yml': 'lint:\n  script: eslint .\n',
    'Jenkinsfile': 'pipeline {}\n',
  });
  const s = collectSources(root, [...files].reverse());
  assert.deepEqual(s.workflows, [
    { path: '.github/workflows/a.yaml', events: null },
    { path: '.github/workflows/z.yml', events: ['push'] },
  ]);
  assert.deepEqual(s.other_ci, ['.gitlab-ci.yml', 'Jenkinsfile']);
  assert.deepEqual(s.workflow_lines.map((l) => [l.path, l.line, l.kind, l.text]), [
    ['.github/workflows/a.yaml', 5, 'run', 'ruff check .'],
    ['.github/workflows/z.yml', 5, 'uses', 'actions/checkout@v4'],
    ['.github/workflows/z.yml', 6, 'run', 'pytest'],
  ]);
  assert.deepEqual(s.task_lines.map((l) => [l.path, l.kind, l.text]), [
    ['.github/actions/setup/action.yml', 'run', 'npm ci'],
    ['.github/actions/setup/action.yml', 'uses', 'actions/cache@v4'],
  ]);
  assert.deepEqual(s.unread, []);
  assert.deepEqual(s.warnings, []);
});

test('collectSources gives the same result for any file order', () => {
  const { root, files } = tree({
    'package.json': '{"scripts":{"lint":"eslint ."}}',
    'a/package.json': '{"scripts":{"test":"vitest"}}',
    'Makefile': 'check:\n\tshellcheck x.sh\n',
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: make check\n',
  });
  assert.deepEqual(collectSources(root, files), collectSources(root, [...files].reverse()));
});

test('package.json: every script is a Line, with its key line, and a BOM is stripped', () => {
  const { root, files } = tree({
    'package.json': BOM + '{\n  "name": "x",\n  "scripts": {\n    "lint": "eslint .",\n    "test": "vitest run",\n    "n": 5\n  },\n  "devDependencies": {"lint": "1"}\n}\n',
    'packages/web/package.json': '{"scripts":{"build":"tsc -b"}}',
    'packages/none/package.json': '{"name":"none"}',
  });
  const s = collectSources(root, files);
  assert.deepEqual(s.task_lines.map((l) => [l.path, l.line, l.kind, l.text]), [
    ['package.json', 4, 'task', 'eslint .'],
    ['package.json', 5, 'task', 'vitest run'],
    ['packages/web/package.json', 1, 'task', 'tsc -b'],
  ]);
  assert.deepEqual(s.unread, []);
});

test('an invalid package.json gives one warning without the parser message and goes to unread', () => {
  const { root, files } = tree({ 'package.json': '{bad', 'sub/package.json': '{"scripts":{"a":"b"}}' });
  const s = collectSources(root, files);
  assert.deepEqual(s.warnings, ['package.json: not valid JSON']);
  assert.deepEqual(s.unread, ['package.json']);
  assert.deepEqual(texts(s.task_lines), ['b']);
});

test('a file that readCapped skips goes to unread with a fixed warning', () => {
  const { root, files } = tree({
    '.github/workflows/big.yml': 'on: push\n' + '#'.repeat(300000) + '\n',
    '.github/workflows/ok.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: npm test\n',
    'Makefile': 'all:\n\tnpm test\n',
    'justfile': 'a\0b',
  });
  const s = collectSources(root, files);
  assert.deepEqual(s.unread, ['.github/workflows/big.yml', 'justfile']);
  assert.deepEqual(s.workflows.map((w) => [w.path, w.events]), [
    ['.github/workflows/big.yml', null],
    ['.github/workflows/ok.yml', ['push']],
  ]);
  assert.equal(s.warnings.length, 2);
  assert.match(s.warnings[0], /^\.github\/workflows\/big\.yml: not read \(larger than 262144 bytes/);
  assert.equal(s.warnings[1], 'justfile: not read (binary file)');
  assert.deepEqual(texts(s.workflow_lines), ['npm test']);
});

test('a workflow that is a symlink goes to unread', () => {
  const { root, files } = tree({ 'real.yml': 'on: push\n', '.github/workflows/.keep': '' });
  symlinkSync(join(root, 'real.yml'), join(root, '.github/workflows/link.yml'));
  const s = collectSources(root, [...files, '.github/workflows/link.yml']);
  assert.deepEqual(s.unread, ['.github/workflows/link.yml']);
});

test('task text sources: every non-blank, non-comment line, with continuations joined', () => {
  const { root, files } = tree({
    'Makefile': '# comment\nlint:\n\t@eslint . \\\n\t  --max-warnings 0\n\n\t# note\ntest:\n\tvitest\n',
    'mise.toml': '[tools]\nnode = "22"\n\n[tasks.check]\nrun = "tsc"\n',
    'sub/rules.mk': 'x:\n\techo hi\n',
    'tox.ini': '[testenv]\ncommands = pytest\n',
    '.pre-commit-config.yaml': 'repos:\n  - repo: local\n',
    'lefthook.yml': 'pre-commit:\n  commands:\n    lint:\n      run: eslint .\n',
    '.lefthook.yaml': 'a: b\n',
    'Taskfile.yml': 'tasks:\n  t:\n    cmds: [x]\n',
    '.justfile': 'default:\n  just --list\n',
    'notes.txt': 'eslint\n',
    'package.json.bak': 'eslint\n',
  });
  const s = collectSources(root, files);
  const byPath = (p) => s.task_lines.filter((l) => l.path === p).map((l) => [l.line, l.text]);
  assert.deepEqual(byPath('Makefile'), [[2, 'lint:'], [3, '@eslint . --max-warnings 0'], [7, 'test:'], [8, 'vitest']]);
  assert.deepEqual(byPath('mise.toml'), [[1, '[tools]'], [2, 'node = "22"'], [4, '[tasks.check]'], [5, 'run = "tsc"']]);
  for (const p of ['sub/rules.mk', 'tox.ini', '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yaml', 'Taskfile.yml', '.justfile']) {
    assert.ok(byPath(p).length > 0, p);
  }
  assert.ok(s.task_lines.every((l) => l.kind === 'task'));
  assert.ok(!s.task_lines.some((l) => l.path === 'notes.txt' || l.path === 'package.json.bak'));
});

test('husky files are task sources; files below .husky/_/ are not', () => {
  const { root, files } = tree({
    '.husky/pre-commit': '#!/bin/sh\n. "$(dirname "$0")/_/husky.sh"\nnpx lint-staged\n',
    '.husky/_/husky.sh': 'echo internal\n',
    'web/.husky/pre-push': 'npm test\n',
  });
  const s = collectSources(root, files);
  assert.deepEqual(s.task_lines.map((l) => [l.path, l.text]), [
    ['.husky/pre-commit', '. "$(dirname "$0")/_/husky.sh"'],
    ['.husky/pre-commit', 'npx lint-staged'],
    ['web/.husky/pre-push', 'npm test'],
  ]);
});

test('shell scripts: root and the named directories are read, test scripts and other places are not', () => {
  const entries = {
    'build.sh': 'shellcheck a\n',
    'scripts/lint.sh': 'shfmt -d .\n',
    'bin/run.bash': 'bats t\n',
    '.github/ci.sh': 'x\n',
    'hack/dev.sh': 'y\n',
    'src/helper.sh': 'not read\n',
    'docs/setup.sh': 'not read\n',
    'scripts/test_unit.sh': 'skipped\n',
    'scripts/test-unit.sh': 'skipped\n',
    'scripts/check.test.sh': 'skipped\n',
    'scripts/check_test.sh': 'skipped\n',
    'scripts/tests/run.sh': 'skipped\n',
    'scripts/test/run.sh': 'skipped\n',
    'scripts/__tests__/run.sh': 'skipped\n',
    'scripts/testing.sh': 'read\n',
  };
  const s = collectSources(tree(entries).root, Object.keys(entries));
  assert.deepEqual([...new Set(s.task_lines.map((l) => l.path))], [
    '.github/ci.sh', 'bin/run.bash', 'build.sh', 'hack/dev.sh', 'scripts/lint.sh', 'scripts/testing.sh',
  ]);
});

test('reads at most 300 shell scripts in sorted order, warns, and puts the rest in unread', () => {
  const entries = {};
  for (let i = 0; i < MAX_SHELL_SCRIPTS + 3; i += 1) {
    entries['scripts/s' + String(i).padStart(4, '0') + '.sh'] = 'echo ' + i + '\n';
  }
  const { root, files } = tree(entries);
  const s = collectSources(root, [...files].reverse());
  assert.equal(s.task_lines.length, MAX_SHELL_SCRIPTS);
  assert.equal(s.task_lines.at(-1).path, 'scripts/s0299.sh');
  assert.deepEqual(s.warnings, ['3 shell scripts beyond the first 300 were not read']);
  assert.deepEqual(s.unread, ['scripts/s0300.sh', 'scripts/s0301.sh', 'scripts/s0302.sh']);
});

test('collectSources follows no reference and a Line holds only four fields', () => {
  const { root, files } = tree({
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: npm run lint\n',
    'package.json': '{"scripts":{"lint":"eslint ."}}',
  });
  const s = collectSources(root, files);
  assert.deepEqual(texts(s.workflow_lines), ['npm run lint']);
  for (const l of [...s.workflow_lines, ...s.task_lines]) {
    assert.deepEqual(Object.keys(l).sort(), ['kind', 'line', 'path', 'text']);
  }
});

// ---- stripNonCommands -------------------------------------------------------------------

test('stripNonCommands removes echo and printf spans up to the next separator', () => {
  assert.equal(stripNonCommands('echo "run shellcheck; later" && shfmt -d .'), '&& shfmt -d .');
  assert.equal(stripNonCommands('echo Run npm run lint | tee x; eslint .'), '| tee x; eslint .');
  assert.equal(stripNonCommands('printf "%s\\n" shellcheck > f'), '');
  assert.equal(stripNonCommands('@echo "Linting with ruff"'), '');
  const guarded = stripNonCommands('make generate --check || { echo "Run npm run codegen"; exit 1; }');
  assert.ok(guarded.includes('make generate --check'));
  assert.ok(!guarded.includes('codegen'));
});

test('stripNonCommands removes package installs and their arguments', () => {
  const installs = [
    'sudo apt-get install -y shellcheck shfmt',
    'apt install shellcheck',
    'brew install shellcheck',
    'dnf install -y shellcheck',
    'yum install shellcheck',
    'apk add --no-cache shellcheck',
    'pip install ruff mypy',
    'pip3 install -r requirements.txt ruff',
    'pipx install ruff',
    'python3 -m pip install --upgrade pytest',
    'uv pip install ruff',
    'uv tool install ruff',
    'npm install -g eslint',
    'npm i eslint',
    'pnpm add -D prettier',
    'yarn add vitest',
    'bun add eslint',
    'cargo install cargo-audit',
    'cargo +nightly install taplo-cli',
    'gem install rubocop',
    'go install honnef.co/go/tools/cmd/staticcheck@latest',
  ];
  for (const cmd of installs) assert.equal(stripNonCommands(cmd).trim(), '', cmd);
  assert.equal(stripNonCommands('npm install -g eslint && eslint .').trim(), '&& eslint .');
});

test('a multi-line install that the reader joined is one text', () => {
  const { root, files } = tree({
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: |\n          sudo apt-get install -y \\\n            shellcheck \\\n            shfmt\n          eslint .\n',
  });
  const s = collectSources(root, files);
  assert.deepEqual(texts(s.workflow_lines), ['sudo apt-get install -y shellcheck shfmt', 'eslint .']);
  assert.equal(stripNonCommands(s.workflow_lines[0].text).trim(), '');
  assert.equal(stripNonCommands(s.workflow_lines[1].text), 'eslint .');
});

test('stripNonCommands keeps commands that only look like installs', () => {
  const keep = [
    'npm run install-hooks', 'npm run add', 'npm test', 'npx eslint .', 'go test ./...', 'cargo test',
    'uv run pytest', 'pnpm run lint', 'pip list', 'apt list --installed',
  ];
  for (const cmd of keep) assert.equal(stripNonCommands(cmd), cmd, cmd);
});

test('stripNonCommands removes "command -v", which, type and hash spans only', () => {
  assert.equal(stripNonCommands('command -v shellcheck >/dev/null && shellcheck x.sh'), '&& shellcheck x.sh');
  assert.ok(!stripNonCommands('if ! command -v shellcheck; then echo missing; fi').includes('shellcheck'));
  assert.equal(stripNonCommands('which shellcheck || exit 1').trim(), '|| exit 1');
  assert.ok(!stripNonCommands('type shfmt; hash tsc 2>&1').includes('shfmt'));
  assert.ok(!stripNonCommands('hash tsc 2>&1').includes('tsc'));
  assert.equal(stripNonCommands('command shellcheck x.sh'), 'command shellcheck x.sh');
});

test('stripNonCommands removes word lists, file operations, searches, git and version probes', () => {
  assert.ok(!stripNonCommands('for tool in shellcheck jq; do').includes('shellcheck'));
  assert.ok(!stripNonCommands('for tool in shellcheck jq; do command -v "$tool"; done').includes('jq'));
  assert.ok(!stripNonCommands('cp "$CHECK" "$1/scripts/check.sh"').includes('check.sh'));
  assert.ok(!stripNonCommands('grep -rn shellcheck docs && git add scripts/check.sh').includes('shellcheck'));
  assert.ok(!stripNonCommands('git add scripts/check.sh').includes('check.sh'));
  assert.ok(!stripNonCommands('[ -x scripts/check.sh ] && test -f eslint').includes('eslint'));
  assert.equal(stripNonCommands('shellcheck --version >/dev/null 2>&1 && shellcheck x.sh').trim(), '&& shellcheck x.sh');
  assert.ok(!stripNonCommands('FORCE=1 tsc -V').includes('tsc'));
  assert.ok(!stripNonCommands('ruff --help').includes('ruff'));
  // a command that runs the tool stays, also behind a pipe or a loop body
  assert.equal(stripNonCommands('git ls-files | xargs shellcheck').trim(), '| xargs shellcheck');
  assert.equal(stripNonCommands('for f in a b; do shellcheck "$f"; done').includes('shellcheck "$f"'), true);
  assert.equal(stripNonCommands('cat x | shfmt -d').includes('shfmt -d'), true);
});

test('stripNonCommands does not split a redirect "2>&1" or "&>" and keeps quoted separators', () => {
  assert.equal(stripNonCommands('shellcheck x.sh 2>&1 | tee out'), 'shellcheck x.sh 2>&1 | tee out');
  assert.equal(stripNonCommands('eslint . &> out.txt'), 'eslint . &> out.txt');
  assert.equal(stripNonCommands('sh -c "echo a; shellcheck x.sh"'), 'sh -c "echo a; shellcheck x.sh"');
});

test('only an item of a "steps:" list is a step: matrix data and nested lists give no line', () => {
  const lines = yamlLines([
    'on: [push]',
    'jobs:',
    '  a:',
    '    strategy:',
    '      matrix:',
    '        include:',
    '          - run: "eslint ."',
    '            uses: actions/checkout@v4',
    '    steps:',
    '      - run: echo ok',
    '        with:',
    '          list:',
    '            - run: prettier --check .',
    '      - uses: actions/setup-node@v4',
    '  same-column:',
    '    steps:',
    '    - run: npm test',
    '    services:',
    '    - run: not-a-step',
    '  call:',
    '    uses: org/repo/.github/workflows/ci.yml@main',
    '    with:',
    '      uses: not-a-call',
  ].join('\n'));
  assert.deepEqual(lines.map((l) => l.kind + ' ' + l.text), [
    'run echo ok',
    'uses actions/setup-node@v4',
    'run npm test',
    'uses org/repo/.github/workflows/ci.yml@main',
  ]);
});

test('stripNonCommands cuts an unquoted shell comment and keeps a "#" that is not one', () => {
  assert.doesNotMatch(stripNonCommands('true # TODO: enable eslint and prettier'), /eslint|prettier/);
  assert.doesNotMatch(stripNonCommands('# eslint .'), /eslint/);
  assert.match(stripNonCommands('eslint . # run the linter'), /^eslint \. *$/);
  assert.match(stripNonCommands('true;# eslint\nprettier --check .'), /prettier --check/);
  assert.doesNotMatch(stripNonCommands('true;# eslint\nprettier --check .'), /eslint/);
  const kept = ['grep -c "# eslint" x && eslint .', "node -e 'x # y' && eslint .", 'curl http://x/#frag && eslint .', 'n=$# eslint .', 'x a#b && eslint .', 'x a\\# eslint .'];
  for (const text of kept) assert.match(stripNonCommands(text), /eslint \./, text);
});

test('a folded run: block is one command per paragraph; a literal block is one command per line', () => {
  const folded = yamlLines(['jobs:', '  a:', '    steps:', '      - run: >-', '          npm install', '          eslint', '          prettier', '', '          npm test', '            --deeper'].join('\n'));
  assert.deepEqual(folded.map((l) => l.line + ' ' + l.text), ['5 npm install eslint prettier', '9 npm test', '10 --deeper']);
  assert.doesNotMatch(stripNonCommands(folded[0].text), /eslint|prettier/);
  const literal = yamlLines(['jobs:', '  a:', '    steps:', '      - run: |', '          npm install', '          eslint .'].join('\n'));
  assert.deepEqual(literal.map((l) => l.text), ['npm install', 'eslint .']);
  const comment = yamlLines(['jobs:', '  a:', '    steps:', '      - run: >', '          true', '          # eslint .', '          prettier'].join('\n'));
  assert.deepEqual(comment.map((l) => l.text), ['true # eslint . prettier']);
  assert.doesNotMatch(stripNonCommands(comment[0].text), /eslint|prettier/);
});
