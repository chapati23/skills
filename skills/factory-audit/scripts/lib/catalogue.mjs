// The catalogue of factory-audit: the machine checks that stop a bad change before it reaches the
// default branch, and the feedback loops around them. This file holds data only. evaluate.mjs
// applies it. The groups follow a post by Lauren Tan (@poteto, 2026-12-07): codebase shape,
// static analysis, testing, formal methods, runtime, feedback loop, agent judgment.
//
//   GROUPS   [{ id, title }] in report order
//   CHECKS   [CheckDef] in report order
//   CheckDef { id, group, tier, kind, title, catches, languages, variants }
//     tier       'baseline' (a repository should have it) or 'advanced'
//     kind       'tool'     a command that someone can run; evaluate.mjs also reports where it is named
//                'property' a fact about the repository; it is present or absent
//     languages  a subset of 'typescript' (also JavaScript), 'python', 'rust', 'shell', or ['any']
//     variants   [{ label, language, ...detectors }]; language is one language or 'any'
//   Detectors of a variant (at least one):
//     deps      names, exact or with a trailing * for a prefix ('@sentry/*'); read from the
//               manifests of the variant's language ('any' reads all of them)
//     files     RegExp tested against repo-relative paths
//     commands  RegExp tested against the text of each "run:" and "uses:" line of a GitHub workflow
//               file and each line of a local task source (sources.mjs). A "uses:" line is tested
//               as "uses: <value>". A 'tool' check reports in-workflow or in-task from these. A
//               'property' check counts a match as present.
//     text      [{ file, match, section? }]: "match" tested on every line of every file whose path
//               matches "file". The patterns have no g or y flag. With "section", the match counts
//               only on a line inside a section whose header line matches "section" (an ini or
//               TOML header such as [tool.mypy]); a line before the first header is in no
//               section. matchTextLines applies a detector to the lines of one file.
//     trunk     { linters, commands }: the names of Trunk linters (the "lint: enabled:" list of
//               .trunk/trunk.yaml) that give this check, and the command patterns that run Trunk.
//               A match counts as configured; commands that match on a workflow line make it
//               in-workflow, and on a task line in-task.
//     pairs     [{ file, with }]: a path that matches "file" counts only when a path in its
//               directory or below matches "with", for a file name or extension that is too common
//               to count alone (a P project file with its .p files, an Isabelle ROOT with its .thy
//               files). The evidence is the "file" path.
//     probe     the name of a function in evaluate.mjs for a check that no pattern can express
//     countLines  true: the evidence of the variant's files carries each file's line count
// A 'typescript' variant also covers JavaScript. A variant of a language that the repository does
// not have is ignored.
// Tools and files in this list are well known. A tool that this list does not name is not
// detected. That is a limit of the audit, not proof that the repository lacks the check.
//
// What a command pattern means. A match says that a line names the tool in a form that runs it.
// It does not say that the invocation gates a change. A format command without a check flag
// ("prettier --write .", "cargo fmt", "ruff format", "black .") still matches the format check,
// and so does "shellcheck" with any arguments: the script reports where the tool is named, and
// the agent reads the line to see whether it fails the build. A pattern tests one line of text
// and does not follow a reference to another file, task or script.

export const GROUPS = [
  { id: 'codebase-shape', title: 'Codebase shape' },
  { id: 'static-analysis', title: 'Static analysis' },
  { id: 'testing', title: 'Testing' },
  { id: 'formal-methods', title: 'Formal methods' },
  { id: 'runtime', title: 'Runtime' },
  { id: 'feedback-loop', title: 'Feedback loop' },
  { id: 'agent-judgment', title: 'Agent judgment' },
];

// Directories whose files are fixtures or vendored code, not the project's own. The audit does
// not read them and does not count them as language signals. (The contract names fixtures,
// testdata, __fixtures__, vendor and node_modules. "fixture" is added for evals that keep one
// fixture tree per case.)
export const IGNORED_DIRS = ['fixture', 'fixtures', 'testdata', '__fixtures__', 'vendor', 'node_modules'];

// Paths that hold sample data or templates that the repository copies elsewhere: the cases and
// answer keys of an eval package, and asset templates. Their package.json, config and workflow
// files describe other projects, not this one. Tool detection skips them like IGNORED_DIRS.
export const IGNORED_PATHS = [
  { re: /^evals\/[^/]+\/cases\//, text: 'evals/<name>/cases' },
  { re: /^evals\/[^/]+\/keys\//, text: 'evals/<name>/keys' },
  { re: /(?:^|\/)assets\/templates\//, text: 'assets/templates' },
];

// True for a path that the audit does not read: a file under an ignored directory (the file name
// itself does not count) or under an ignored path.
export function isIgnoredPath(path) {
  return path.split('/').slice(0, -1).some((d) => IGNORED_DIRS.includes(d)) || IGNORED_PATHS.some((p) => p.re.test(path));
}

// A line that opens a section in an ini or TOML file: [name], [[name]], with an optional comment.
// A line of a multi-line array that holds a comma is not a header.
const SECTION_HEADER = /^\s*\[\[?[^\],\n]+\]\]?\s*(?:[#;].*)?$/;

// The 1-based numbers of the lines that a "text" detector matches. "lines" are the lines of one
// file, split at \r?\n; the caller has checked that the file name matches detector.file. Without
// detector.section, every matching line counts. With it, a line counts only while the most
// recent header line matches detector.section.
// Blanks the comments of JSON with comments: "//" to the end of the line and "/* */", which can
// span lines, so the state is kept across lines. A "//" or "/*" inside a string is text. Each
// comment character becomes a space, so line numbers and columns stay the same.
export function stripJsonc(lines) {
  let inBlock = false;
  return lines.map((line) => {
    let out = '';
    let inString = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (inBlock) {
        if (c === '*' && line[i + 1] === '/') {
          inBlock = false;
          out += '  ';
          i += 1;
        } else {
          out += ' ';
        }
      } else if (inString) {
        out += c;
        if (c === '\\' && i + 1 < line.length) out += line[++i];
        else if (c === '"') inString = false;
      } else if (c === '"') {
        inString = true;
        out += c;
      } else if (c === '/' && line[i + 1] === '/') {
        break;
      } else if (c === '/' && line[i + 1] === '*') {
        inBlock = true;
        out += '  ';
        i += 1;
      } else {
        out += c;
      }
    }
    return out;
  });
}

export function matchTextLines(detector, lines) {
  const hits = [];
  const text = detector.jsonc ? stripJsonc(lines) : lines;
  let inSection = detector.section === undefined;
  for (let i = 0; i < lines.length; i += 1) {
    if (detector.section !== undefined && SECTION_HEADER.test(lines[i])) {
      inSection = detector.section.test(lines[i]);
      continue;
    }
    if (inSection && detector.match.test(text[i])) hits.push(i + 1);
  }
  return hits;
}

// The ignored set in words, for the "Not read" list and the documents.
export const IGNORED_TEXT = 'directories named ' + IGNORED_DIRS.slice(0, -1).join(', ') + ' or ' + IGNORED_DIRS.at(-1)
  + ', and paths under ' + IGNORED_PATHS.slice(0, -1).map((p) => p.text).join(', ') + ' or ' + IGNORED_PATHS.at(-1).text;

// Dependency manifests that each language reads. Bats comes from npm, so shell reads the
// JavaScript manifests. A variant with "deps" in a language that has no entry here never matches;
// catalogue.test.mjs fails on it.
export const DEP_ECOSYSTEMS = {
  typescript: ['js'], python: ['python'], rust: ['rust'], shell: ['js'], any: ['js', 'python', 'rust'],
};

export const LANGUAGES = ['typescript', 'python', 'rust', 'shell'];

// A command word: not part of a longer name ("eslint-plugin-x", "@scope/jest-dom", "foo.tsc") and
// not a config file name ("eslint.config.js", "mypy.ini"). A full stop that ends a sentence is fine.
const word = (source) => new RegExp('(?<![\\w@.-])(?:' + source + ')(?![\\w-]|\\.\\w)');

// Cargo with an optional toolchain word: "cargo +nightly fmt". cargo(source) matches the command
// "cargo [+toolchain] <source>"; the source ends at a word boundary.
const CARGO = 'cargo(?:\\s+\\+[\\w.-]+)?';
const cargo = (source) => new RegExp('(?<![\\w@.-])' + CARGO + '\\s+(?:' + source + ')(?![\\w-])');

// A tool name in command position: at the start of a command, after a separator or one of the
// words then, do, else, exec, sudo, env or npx, after an optional Make recipe prefix (@, -, +), with
// an optional directory. Not a task name after
// "make", and not a directory part such as "proofs/cbmc/". "source" is a regular expression source.
const atCommand = (source) => new RegExp('(?:^|[;&|({"\'`]|\\brun:|\\b(?:then|do|else|exec|sudo|env|npx))\\s*[@+-]*(?:[^\\s;&|"\'`]*\\/)?(?:'
  + source + ')(?=$|[\\s"\'`;&|)])');

// Trunk (trunk.io) runs the linters that .trunk/trunk.yaml enables. "trunk check" runs linters and
// formatters; "trunk fmt" runs formatters only.
const TRUNK_CHECK = [/(?<![\w@.-])trunk\s+check(?![\w-])/, /\btrunk-io\/trunk-action\b/];
const TRUNK_FMT = [...TRUNK_CHECK, /(?<![\w@.-])trunk\s+fmt(?![\w-])/];

const ESLINT_CONFIG = /(?:^|\/)(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.[a-z]+)?)$/;

const MYPY_STRICT = /^\s*strict\s*=\s*(?:true|yes|1)\s*(?:[#;].*)?$/i;

// tsconfig files are JSON with comments. A detector with "jsonc: true" is matched after the
// comments are blanked (stripJsonc), so a setting inside a comment does not count.
const TSCONFIG = /(?:^|\/)tsconfig[^/]*\.json$/;

// A pin of a tool version in mise ([tools] of mise.toml or .mise.toml) or in .tool-versions.
// "names" is a regular expression source, such as 'node|nodejs'. A mise.toml with only [tasks]
// has no [tools] section and pins nothing.
const MISE_FILE = /(?:^|\/)\.?mise\.toml$/;
const TOOLS_SECTION = /^\s*\[tools\]\s*(?:[#;].*)?$/;
const toolPins = (names) => [
  { file: MISE_FILE, section: TOOLS_SECTION, match: new RegExp('^\\s*["\']?(?:' + names + ')["\']?\\s*=') },
  { file: /(?:^|\/)\.tool-versions$/, match: new RegExp('^\\s*(?:' + names + ')\\s+\\S') },
];

export const CHECKS = [
  // ---------------------------------------------------------------------------------- codebase shape
  {
    id: 'strict-types', group: 'codebase-shape', tier: 'baseline', kind: 'property',
    title: 'Strict type checking',
    catches: 'A change that passes only because the type checker is told to accept loose or missing types.',
    languages: ['typescript', 'python'],
    variants: [
      {
        // "strict": true outside a comment, or an extended base that names @tsconfig/strictest
        // (the string alone on a line of an "extends" array counts too)
        label: 'tsconfig strict', language: 'typescript',
        text: [
          { file: TSCONFIG, jsonc: true, match: /"strict"\s*:\s*true/ },
          { file: TSCONFIG, jsonc: true, match: /"@tsconfig\/strictest(?:\/[^"]*)?"/ },
        ],
      },
      {
        // only the global mypy section: [tool.mypy] in pyproject.toml, [mypy] in mypy.ini and
        // setup.cfg; not [mypy-module] sections, overrides or another tool's "strict" key
        label: 'mypy strict', language: 'python',
        text: [
          { file: /(?:^|\/)pyproject\.toml$/, section: /^\s*\[tool\.mypy\]\s*(?:#.*)?$/, match: MYPY_STRICT },
          { file: /(?:^|\/)(?:mypy\.ini|setup\.cfg)$/, section: /^\s*\[mypy\]\s*(?:[#;].*)?$/, match: MYPY_STRICT },
        ],
      },
      { label: 'pyright strict', language: 'python', text: [{ file: /(?:^|\/)(?:pyrightconfig\.json|pyproject\.toml)$/, match: /["']?typeCheckingMode["']?\s*[:=]\s*["']strict["']/ }] },
      {
        label: 'ty or pyrefly config', language: 'python',
        files: [/(?:^|\/)(?:ty|pyrefly)\.toml$/],
        text: [{ file: /(?:^|\/)pyproject\.toml$/, match: /^\s*\[tool\.(?:ty|pyrefly)(?:[.\]])/ }],
      },
    ],
  },
  {
    id: 'codemods', group: 'codebase-shape', tier: 'advanced', kind: 'property',
    title: 'Codemod tooling',
    catches: 'A repeated migration that people do by hand and get wrong in a few places.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'ast-grep config', language: 'any', files: [/(?:^|\/)sgconfig\.ya?ml$/] },
      { label: 'ast-grep', language: 'typescript', deps: ['@ast-grep/cli'] },
      { label: 'ast-grep', language: 'python', deps: ['ast-grep-cli'] },
      { label: 'jscodeshift or ts-morph', language: 'typescript', deps: ['jscodeshift', 'ts-morph'] },
      { label: 'libcst', language: 'python', deps: ['libcst'] },
      { label: 'comby', language: 'any', files: [/(?:^|\/)\.comby\/|\.comby$/] },
    ],
  },
  // ---------------------------------------------------------------------------------- static analysis
  {
    id: 'typecheck', group: 'static-analysis', tier: 'baseline', kind: 'tool',
    title: 'Type check',
    catches: 'A change that calls code with the wrong types or breaks a signature.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      {
        label: 'tsc and similar', language: 'typescript', deps: ['typescript'],
        commands: [word('tsc|vue-tsc|tsgo'), /(?<![\w@.-])astro\s+check(?![\w-])/, word('svelte-check')],
      },
      {
        label: 'Python type checker', language: 'python', deps: ['mypy', 'pyright', 'basedpyright', 'ty', 'pyrefly'],
        commands: [word('mypy|pyright|basedpyright|pyrefly'), /(?<![\w@.-])ty\s+check(?![\w-])/],
      },
      { label: 'Trunk', language: 'python', trunk: { linters: ['mypy', 'pyright'], commands: TRUNK_CHECK } },
      {
        label: 'cargo (the compiler checks types)', language: 'rust', files: [/(?:^|\/)Cargo\.toml$/],
        commands: [cargo('check|build|clippy|test|nextest')],
      },
    ],
  },
  {
    id: 'lint', group: 'static-analysis', tier: 'baseline', kind: 'tool',
    title: 'Linter',
    catches: 'A change with a known bug pattern, an unused variable or a banned construct.',
    languages: ['typescript', 'python', 'rust', 'shell'],
    variants: [
      {
        label: 'ESLint, Biome or Oxlint', language: 'typescript', deps: ['eslint', '@biomejs/biome', 'oxlint'],
        files: [/(?:^|\/)(?:eslint\.config\.[cm]?[jt]s|biome\.jsonc?|\.oxlintrc\.json)$/],
        commands: [word('eslint|oxlint'), /(?<![\w@.-])biome\s+(?:check|lint|ci)(?![\w-])/],
      },
      {
        label: 'Ruff, flake8 or pylint', language: 'python', deps: ['ruff', 'flake8', 'pylint'],
        commands: [
          /(?<![\w@.-])ruff\s+check(?![\w-])/, /(?<![\w@.-])ruff\s+\.(?![\w-])/, word('flake8|pylint'),
          // the ruff-pre-commit hook, which "pre-commit run" runs, and the Ruff action
          /\bid:\s*ruff(?:-check)?\s*(?:#.*)?$/, /\buses:\s*astral-sh\/ruff-action\b/,
        ],
      },
      { label: 'Clippy', language: 'rust', commands: [cargo('clippy')] },
      {
        label: 'ShellCheck', language: 'shell', files: [/(?:^|\/)\.shellcheckrc$/],
        commands: [word('shellcheck'), /\buses:\s*ludeeus\/action-shellcheck\b/],
      },
      { label: 'Trunk', language: 'typescript', trunk: { linters: ['eslint', 'oxlint', 'biome'], commands: TRUNK_CHECK } },
      { label: 'Trunk', language: 'python', trunk: { linters: ['ruff', 'flake8', 'pylint'], commands: TRUNK_CHECK } },
      { label: 'Trunk', language: 'rust', trunk: { linters: ['clippy'], commands: TRUNK_CHECK } },
      { label: 'Trunk', language: 'shell', trunk: { linters: ['shellcheck'], commands: TRUNK_CHECK } },
    ],
  },
  {
    id: 'format', group: 'static-analysis', tier: 'baseline', kind: 'tool',
    title: 'Formatter',
    catches: 'A change that mixes style edits into the diff and hides the real change.',
    languages: ['typescript', 'python', 'rust', 'shell'],
    variants: [
      {
        label: 'Prettier, Biome, dprint or oxfmt', language: 'typescript', deps: ['prettier', '@biomejs/biome', 'dprint', 'oxfmt'],
        files: [/(?:^|\/)(?:\.prettierrc[^/]*|prettier\.config\.[cm]?[jt]s|dprint\.jsonc?)$/],
        commands: [word('prettier|dprint|oxfmt'), /(?<![\w@.-])biome\s+(?:format|check|ci)(?![\w-])/],
      },
      {
        label: 'Ruff format or Black', language: 'python', deps: ['ruff', 'black'],
        commands: [/(?<![\w@.-])ruff\s+format(?![\w-])/, word('black'), /\bid:\s*ruff-format\s*(?:#.*)?$/],
      },
      {
        label: 'rustfmt', language: 'rust', files: [/(?:^|\/)\.?rustfmt\.toml$/],
        commands: [cargo('fmt'), word('rustfmt')],
      },
      { label: 'shfmt', language: 'shell', commands: [word('shfmt')] },
      { label: 'Trunk', language: 'typescript', trunk: { linters: ['prettier', 'biome', 'dprint', 'oxfmt'], commands: TRUNK_FMT } },
      { label: 'Trunk', language: 'python', trunk: { linters: ['ruff', 'black'], commands: TRUNK_FMT } },
      { label: 'Trunk', language: 'rust', trunk: { linters: ['rustfmt'], commands: TRUNK_FMT } },
      { label: 'Trunk', language: 'shell', trunk: { linters: ['shfmt'], commands: TRUNK_FMT } },
    ],
  },
  {
    id: 'custom-lint-rules', group: 'static-analysis', tier: 'advanced', kind: 'property',
    title: 'Custom lint rules',
    catches: 'A mistake that only this codebase makes, which no general linter knows.',
    languages: ['any'],
    variants: [
      {
        label: 'local ESLint rules', language: 'typescript',
        deps: ['eslint-plugin-local', 'eslint-plugin-local-rules', 'eslint-plugin-rulesdir'],
        files: [/^(?:tools\/)?eslint-rules\//, /(?:^|\/)eslint-local-rules\./],
      },
      { label: 'ast-grep rules', language: 'any', files: [/(?:^|\/)sgconfig\.ya?ml$/] },
      { label: 'Semgrep rules', language: 'any', files: [/(?:^|\/)\.semgrep\.ya?ml$/, /(?:^|\/)\.semgrep\//, /(?:^|\/)semgrep\.ya?ml$/] },
      { label: 'Biome GritQL plugin', language: 'any', files: [/\.grit$/] },
      { label: 'Clippy disallowed lists', language: 'rust', text: [{ file: /(?:^|\/)\.?clippy\.toml$/, match: /disallowed-/ }] },
      { label: 'Dylint', language: 'rust', text: [{ file: /(?:^|\/)Cargo\.toml$/, match: /\bdylint\b/ }] },
      { label: 'home-made lint script', language: 'any', files: [/^scripts\/.*lint.*\.(?:mjs|js|ts|py|sh)$/] },
    ],
  },
  {
    id: 'import-boundaries', group: 'static-analysis', tier: 'advanced', kind: 'tool',
    title: 'Import boundaries',
    catches: 'A change that imports across a layer or package boundary the design forbids.',
    languages: ['typescript', 'python'],
    variants: [
      {
        label: 'dependency-cruiser or madge', language: 'typescript', deps: ['dependency-cruiser', 'madge'],
        files: [/(?:^|\/)\.dependency-cruiser\.[cm]?js(?:on)?$/],
        commands: [word('depcruise|dependency-cruiser|madge')],
      },
      {
        label: 'ESLint boundary rules', language: 'typescript', deps: ['eslint-plugin-boundaries'],
        text: [{ file: new RegExp(ESLINT_CONFIG.source + '|(?:^|\\/)nx\\.json$'), match: /no-restricted-imports|no-restricted-paths|enforce-module-boundaries/ }],
      },
      { label: 'import-linter', language: 'python', deps: ['import-linter'], files: [/(?:^|\/)\.importlinter$/], commands: [word('lint-imports')] },
      { label: 'tach', language: 'python', deps: ['tach'], files: [/(?:^|\/)tach\.toml$/], commands: [/(?<![\w@.-])tach\s+check(?![\w-])/] },
    ],
  },
  {
    id: 'unused-code', group: 'static-analysis', tier: 'advanced', kind: 'tool',
    title: 'Unused code detection',
    catches: 'Dead code and dead dependencies that pile up after every refactor.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      {
        label: 'knip and similar', language: 'typescript', deps: ['knip', 'ts-prune', 'ts-unused-exports', 'unimported'],
        files: [/(?:^|\/)knip\.(?:jsonc?|[cm]?[jt]s)$/],
        commands: [word('knip|ts-prune|ts-unused-exports|unimported')],
      },
      { label: 'vulture', language: 'python', deps: ['vulture'], commands: [word('vulture')] },
      {
        label: 'cargo-machete or cargo-udeps', language: 'rust',
        commands: [new RegExp('(?<![\\w@.-])(?:' + CARGO + '\\s+|cargo-)(?:machete|udeps)(?![\\w-])')],
      },
    ],
  },
  // ---------------------------------------------------------------------------------- testing
  {
    id: 'tests', group: 'testing', tier: 'baseline', kind: 'tool',
    title: 'Automated tests',
    catches: 'A change that breaks behavior the tests pin down.',
    languages: ['typescript', 'python', 'rust', 'shell'],
    variants: [
      {
        label: 'JavaScript test runner', language: 'typescript', deps: ['vitest', 'jest', 'mocha', 'ava'],
        commands: [
          word('vitest|jest|mocha|ava'),
          // node [flags] --test; a flag may take a separate value: --import tsx, -r x, --loader x
          // Each token before --test has one reading only (a value flag with its value, or another
          // flag), so that a long run of flags cannot make the match backtrack.
          /(?<![\w@.-])node(?:\s+(?:(?:--(?:import|require|loader|experimental-loader|conditions|env-file)|-[rC])\s+[^\s;&|]+|(?!--test(?![\w-]))(?!(?:--(?:import|require|loader|experimental-loader|conditions|env-file)|-[rC])\s)-[^\s;&|]*))*\s+--test(?![\w-])/,
          /(?<![\w@.-])bun\s+test(?![\w-])/, /(?<![\w@.-])playwright\s+test(?![\w-])/,
        ],
      },
      {
        label: 'Python test runner', language: 'python', deps: ['pytest', 'tox', 'nox'],
        files: [/(?:^|\/)test_[^/]+\.py$/, /_test\.py$/],
        commands: [
          word('pytest|tox|nox'), /(?<![\w@.-])python3?\s+-m\s+unittest(?![\w-])/,
          // a test file only: python test_x.py, python x_test.py, python tests/run.py
          // (not python scripts/fetch_latest.py)
          /(?<![\w@.-])python3?\s+(?:-\S+\s+)*["']?(?:[^\s"']*\/)?(?:test_[^\s/"']*|[^\s/"']*_test)\.py(?=$|[\s"';&|)])/,
          /(?<![\w@.-])python3?\s+(?:-\S+\s+)*["']?(?:[^\s"']*\/)?tests?\/[^\s"']*\.py(?=$|[\s"';&|)])/,
        ],
      },
      { label: 'cargo test', language: 'rust', commands: [cargo('test|nextest')] },
      {
        label: 'Bats or *.test.sh scripts', language: 'shell', deps: ['bats'], files: [/\.bats$/, /\.test\.sh$/],
        commands: [
          word('bats'),
          // an invocation: bash x.test.sh, or ./x.test.sh at the start of a command. A command that
          // only names the file (shellcheck, shfmt, chmod, git add) or a glob is not one.
          /(?<![\w@.-])(?:bash|sh|zsh|dash)\s+(?:-\S+\s+)*["']?[^\s"';&|()]*\.test\.sh(?![\w.-])/,
          /(?:^|[;&|({]|\brun:|\b(?:then|do|else))\s*[@+-]*["']?\.{1,2}\/[^\s"';&|()]*\.test\.sh(?![\w.-])/,
        ],
      },
    ],
  },
  {
    id: 'e2e', group: 'testing', tier: 'advanced', kind: 'tool',
    title: 'End-to-end tests',
    catches: 'A change that passes unit tests but breaks the product in a real browser or process.',
    languages: ['typescript', 'python'],
    variants: [
      {
        label: 'Playwright', language: 'typescript', deps: ['@playwright/test', 'playwright'],
        files: [/(?:^|\/)playwright\.config\.[cm]?[jt]s$/], commands: [/(?<![\w@.-])playwright\s+test(?![\w-])/],
      },
      // "playwright install" only downloads browsers, so it is not a detector. Tests run under pytest.
      { label: 'Playwright', language: 'python', deps: ['pytest-playwright', 'playwright'] },
      { label: 'Cypress', language: 'typescript', deps: ['cypress'], files: [/(?:^|\/)cypress\.config\.[cm]?[jt]s$/], commands: [/(?<![\w@.-])cypress\s+run(?![\w-])/] },
    ],
  },
  {
    id: 'snapshot', group: 'testing', tier: 'advanced', kind: 'property',
    title: 'Snapshot tests',
    catches: 'An unplanned change in rendered or serialized output.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'snapshot files', language: 'any', files: [/(?:^|\/)__snapshots__\//, /\.snap$/] },
      { label: 'snapshot library', language: 'python', deps: ['syrupy', 'pytest-snapshot', 'inline-snapshot'] },
      { label: 'insta', language: 'rust', deps: ['insta'] },
    ],
  },
  {
    id: 'property-based', group: 'testing', tier: 'advanced', kind: 'property',
    title: 'Property-based tests',
    catches: 'An input that nobody thought to write an example for.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'fast-check', language: 'typescript', deps: ['fast-check', '@fast-check/*'] },
      { label: 'Hypothesis', language: 'python', deps: ['hypothesis'] },
      { label: 'proptest or quickcheck', language: 'rust', deps: ['proptest', 'quickcheck'] },
    ],
  },
  {
    id: 'fuzz', group: 'testing', tier: 'advanced', kind: 'property',
    title: 'Fuzzing',
    catches: 'A crash or hang that only unusual or hostile input triggers.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'cargo-fuzz', language: 'rust', deps: ['libfuzzer-sys', 'afl'], files: [/^fuzz\/Cargo\.toml$/] },
      { label: 'Jazzer.js', language: 'typescript', deps: ['@jazzer.js/core'] },
      { label: 'Atheris', language: 'python', deps: ['atheris'] },
    ],
  },
  {
    id: 'contract', group: 'testing', tier: 'advanced', kind: 'property',
    title: 'Contract tests',
    catches: 'A change that breaks the API that another service or client relies on.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'Pact, Schemathesis or Dredd', language: 'typescript', deps: ['@pact-foundation/pact', 'dredd'] },
      { label: 'Pact or Schemathesis', language: 'python', deps: ['pact-python', 'schemathesis'] },
      { label: 'Pact', language: 'rust', deps: ['pact_consumer'] },
    ],
  },
  {
    id: 'mutation', group: 'testing', tier: 'advanced', kind: 'tool',
    title: 'Mutation testing',
    catches: 'A test suite that runs the code but would not notice if the code were wrong.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      {
        label: 'Stryker', language: 'typescript', deps: ['@stryker-mutator/core'],
        files: [/(?:^|\/)(?:stryker\.conf\.[cm]?[jt]s(?:on)?|\.stryker\.[a-z]+)$/], commands: [/(?<![\w@.-])stryker\s+run(?![\w-])/],
      },
      { label: 'mutmut or cosmic-ray', language: 'python', deps: ['mutmut', 'cosmic-ray'], commands: [/(?<![\w@.-])mutmut\s+run(?![\w-])/, word('cosmic-ray')] },
      { label: 'cargo-mutants', language: 'rust', files: [/(?:^|\/)\.cargo\/mutants\.toml$/], commands: [cargo('mutants')] },
    ],
  },
  {
    id: 'coverage-threshold', group: 'testing', tier: 'advanced', kind: 'property',
    title: 'Coverage threshold',
    catches: 'A change that removes tests and lets the covered share of the code fall.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      {
        label: 'JavaScript coverage threshold', language: 'typescript',
        text: [
          { file: /(?:^|\/)(?:vitest|vite|jest)\.config\.[cm]?[jt]s$/, match: /\bthresholds\b|\bcoverageThreshold\b/ },
          { file: /(?:^|\/)package\.json$/, match: /"coverageThreshold"/ },
        ],
      },
      {
        label: 'Python coverage floor', language: 'python',
        text: [{ file: /(?:^|\/)(?:\.coveragerc|pyproject\.toml|setup\.cfg|tox\.ini)$/, match: /^\s*fail_under\s*[=:]/ }],
        // "--fail-under" alone is not enough: pylint and interrogate take it too
        commands: [/--cov-fail-under(?![\w-])/, /(?<![\w@.-])coverage\s+report(?![\w-])[^\n]*--fail-under(?![\w-])/],
      },
      {
        label: 'Rust coverage floor', language: 'rust',
        commands: [new RegExp('(?<![\\w@.-])' + CARGO + '\\s+llvm-cov(?![\\w-])[^\\n]*--fail-under(?:-\\w+)?(?![\\w-])')],
      },
    ],
  },
  // ---------------------------------------------------------------------------------- formal methods
  // A model or proof file alone gives configured: nothing shows that it is checked, and a model that
  // nothing runs drifts from the code. A line that runs the checker gives in-task or in-workflow.
  {
    id: 'model-checking', group: 'formal-methods', tier: 'advanced', kind: 'tool',
    title: 'Model checking',
    catches: 'A bug that appears only in one order of events, such as a restart between a step and its save.',
    languages: ['any'],
    variants: [
      {
        label: 'TLA+, Quint or Alloy models', language: 'any', files: [/\.tla$/, /\.qnt$/, /\.als$/],
        commands: [
          // A Make recipe may start with "@", "-" or "+", which Make removes before the shell runs
          // the line, so the patterns of this check accept them; "@" after a word is an npm scope.
          // TLC: the tlc wrapper in command position (not "make tlc", a task name that this module
          // does not follow), the tlc2.TLC class, or "java -jar tla2tools.jar", whose main class is
          // TLC. Not a download of the jar, and not another class of it such as tlc2.SANY (parser).
          atCommand('tlc'),
          /(?<![\w.-]|[\w.]@)tlc2\.TLC(?![\w.-])/, /(?<![\w.-]|[\w.]@)java\s(?:[^\n]*\s)?-jar\s+(?:[^\s;&|]*\/)?tla2tools\.jar(?![\w.-])/,
          /(?<![\w.-]|[\w.]@)apalache(?:-mc)?\s+(?:check|simulate)(?![\w-])/,
          /(?<![\w.-]|[\w.]@)quint\s+(?:verify|run|test)(?![\w-])/,
        ],
      },
      {
        // ".p" alone is too common (Pascal, Prolog, gnuplot), so a P model counts only as a P
        // project file with a .p file in its directory or below. "p check" runs the checker;
        // "p compile" only compiles.
        label: 'P models', language: 'any', pairs: [{ file: /(?:^|\/)[^/]+\.pproj$/, with: /\.p$/ }],
        commands: [atCommand('p\\s+check')],
      },
      {
        // Kani, a bounded model checker for Rust: its metadata table or the kani cfg in
        // Cargo.toml, "cargo kani", "kani <file>.rs", or the Kani action
        label: 'Kani', language: 'rust',
        text: [{ file: /(?:^|\/)Cargo\.toml$/, match: /^\s*\[(?:package|workspace)\.metadata\.kani\b|cfg\(kani\)/ }],
        commands: [cargo('kani'), /(?<![\w.-]|[\w.]@)kani\s+(?:-\S+\s+)*[^\s;&|]+\.rs(?![\w-])/, /\buses:\s*model-checking\/kani-github-action\b/],
      },
      // CBMC, a bounded model checker for C and C++, in command position (not a "cbmc/" path)
      { label: 'CBMC', language: 'any', commands: [atCommand('cbmc')] },
    ],
  },
  {
    id: 'proofs', group: 'formal-methods', tier: 'advanced', kind: 'tool',
    title: 'Machine-checked proofs',
    catches: 'A claim about the code, such as a cap that is never exceeded, that is true only by assertion.',
    languages: ['any'],
    variants: [
      {
        label: 'Lean, Rocq (Coq) or Dafny', language: 'any',
        files: [/(?:^|\/)lakefile\.(?:lean|toml)$/, /\.lean$/, /(?:^|\/)_(?:Coq|Rocq)Project$/, /\.dfy$/],
        commands: [
          // "lake exe cache get" downloads Mathlib build files; it checks nothing
          /(?<![\w.-]|[\w.]@)lake\s+(?:build|test|exe\s+(?!cache(?![\w-]))[\w-]+)(?![\w-])/, /\buses:\s*leanprover\/lean-action(?:@|\s|$)/,
          /(?<![\w.-]|[\w.]@)lean\s+(?:-\S+\s+)*[^\s;&|]+\.lean(?![\w-])/,
          // "rocq compile" (short "rocq c") checks a file; "rocq makefile" only writes a Makefile
          /(?<![\w.-]|[\w.]@)coqc(?![\w-]|\.\w)/, /(?<![\w.-]|[\w.]@)rocq\s+(?:compile|c)(?![\w-])/, /(?<![\w.-]|[\w.]@)dafny\s+(?:verify|build|test)(?![\w-])/,
        ],
      },
      {
        // "ROOT" is a common file name, so an Isabelle session counts only as a ROOT file with a
        // .thy theory in its directory or below
        label: 'Isabelle', language: 'any', pairs: [{ file: /(?:^|\/)ROOT$/, with: /\.thy$/ }],
        commands: [/(?<![\w.-]|[\w.]@)isabelle\s+build(?![\w-])/],
      },
      {
        // Verus proves Rust code: the vstd crate, "cargo verus", or "verus <file>.rs"
        label: 'Verus', language: 'rust', deps: ['vstd'],
        commands: [cargo('verus'), /(?<![\w.-]|[\w.]@)verus\s+(?:-\S+\s+)*[^\s;&|]+\.rs(?![\w-])/],
      },
    ],
  },
  {
    id: 'smt', group: 'formal-methods', tier: 'advanced', kind: 'property',
    title: 'SMT solver',
    catches: 'A constraint or rule set whose cases cannot all be listed by hand.',
    languages: ['any'],
    variants: [
      { label: 'z3', language: 'typescript', deps: ['z3-solver'] },
      { label: 'z3, pysmt or cvc5', language: 'python', deps: ['z3-solver', 'pysmt', 'cvc5'] },
      { label: 'z3', language: 'rust', deps: ['z3'] },
    ],
  },
  {
    id: 'contracts', group: 'formal-methods', tier: 'advanced', kind: 'property',
    title: 'Design by contract',
    catches: 'A function that is called, or returns, outside the conditions it was written for.',
    languages: ['any'],
    variants: [
      { label: 'icontract or deal', language: 'python', deps: ['icontract', 'deal'] },
      { label: 'contracts or Prusti', language: 'rust', deps: ['contracts', 'prusti-contracts'] },
    ],
  },
  // ---------------------------------------------------------------------------------- runtime
  {
    id: 'runtime-validation', group: 'runtime', tier: 'advanced', kind: 'property',
    title: 'Runtime validation',
    catches: 'Data from outside the program that has the wrong shape and is trusted anyway.',
    languages: ['typescript', 'python'],
    variants: [
      {
        label: 'schema library', language: 'typescript',
        deps: ['zod', 'valibot', 'arktype', 'io-ts', '@sinclair/typebox', 'ajv', 'yup', 'superstruct', 'effect'],
      },
      { label: 'validation library', language: 'python', deps: ['pydantic', 'msgspec', 'beartype', 'typeguard', 'attrs', 'marshmallow'] },
    ],
  },
  {
    id: 'simulation', group: 'runtime', tier: 'advanced', kind: 'property',
    title: 'Deterministic simulation',
    catches: 'A concurrency or network bug that appears only under one rare timing.',
    languages: ['any'],
    variants: [
      { label: 'Rust simulation', language: 'rust', deps: ['turmoil', 'madsim', 'shuttle', 'loom', 'antithesis-sdk', 'antithesis_sdk'] },
      { label: 'Antithesis', language: 'typescript', deps: ['@antithesishq/antithesis-sdk'] },
    ],
  },
  {
    id: 'record-replay', group: 'runtime', tier: 'advanced', kind: 'property',
    title: 'Record and replay',
    catches: 'A test that depends on a live network service and fails when the service changes.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'HTTP mocking', language: 'typescript', deps: ['nock', 'msw', '@pollyjs/core'] },
      { label: 'HTTP recording', language: 'python', deps: ['vcrpy', 'pytest-recording', 'responses', 'respx'] },
      { label: 'HTTP mocking', language: 'rust', deps: ['wiremock', 'rvcr'] },
    ],
  },
  {
    id: 'observability', group: 'runtime', tier: 'advanced', kind: 'property',
    title: 'Observability',
    catches: 'A fault in production that nobody sees until a user reports it.',
    languages: ['any'],
    variants: [
      { label: 'error and trace SDK', language: 'typescript', deps: ['@sentry/*', '@opentelemetry/*', 'dd-trace', 'pino'] },
      { label: 'error and trace SDK', language: 'python', deps: ['sentry-sdk', 'opentelemetry-*', 'ddtrace', 'structlog'] },
      { label: 'error and trace SDK', language: 'rust', deps: ['sentry', 'opentelemetry', 'tracing'] },
    ],
  },
  {
    id: 'feature-flags', group: 'runtime', tier: 'advanced', kind: 'property',
    title: 'Feature flags',
    catches: 'A risky change that can only be rolled back by a new deployment.',
    languages: ['any'],
    variants: [
      {
        label: 'flag SDK', language: 'typescript',
        deps: ['launchdarkly-*', '@launchdarkly/*', '@growthbook/*', 'unleash-client', 'unleash-proxy-client', 'flagsmith', '@openfeature/*', 'posthog-js', 'posthog-node', 'flags'],
      },
      { label: 'flag SDK', language: 'python', deps: ['launchdarkly-*', 'growthbook', 'unleashclient', 'flagsmith', 'openfeature-sdk', 'posthog'] },
      { label: 'flag SDK', language: 'rust', deps: ['launchdarkly-server-sdk', 'flagsmith'] },
    ],
  },
  // ---------------------------------------------------------------------------------- feedback loop
  {
    id: 'ci', group: 'feedback-loop', tier: 'baseline', kind: 'property',
    title: 'Continuous integration',
    catches: 'A change that reaches the default branch without any shared machine running on it.',
    languages: ['any'],
    variants: [
      { label: 'GitHub Actions', language: 'any', files: [/^\.github\/workflows\/[^/]+\.ya?ml$/] },
      { label: 'GitLab CI (not read)', language: 'any', files: [/^\.gitlab-ci\.yml$/] },
      { label: 'CircleCI (not read)', language: 'any', files: [/^\.circleci\/config\.yml$/] },
      { label: 'Buildkite (not read)', language: 'any', files: [/^\.buildkite\/pipeline\.yml$/] },
      { label: 'Azure Pipelines (not read)', language: 'any', files: [/^azure-pipelines\.yml$/] },
      { label: 'Jenkins (not read)', language: 'any', files: [/^Jenkinsfile$/] },
      { label: 'Travis CI (not read)', language: 'any', files: [/^\.travis\.yml$/] },
      { label: 'Bitbucket Pipelines (not read)', language: 'any', files: [/^bitbucket-pipelines\.yml$/] },
    ],
  },
  {
    id: 'gate-command', group: 'feedback-loop', tier: 'baseline', kind: 'tool',
    title: 'One command that runs the checks',
    catches: 'A change that was never checked locally because nobody knew which commands to run.',
    languages: ['any'],
    variants: [
      {
        label: 'check script or task', language: 'any',
        files: [/^scripts\/check\.sh$/],
        text: [
          { file: /(?:^|\/)package\.json$/, match: /"(?:check|ci|verify|validate)"\s*:\s*"(?![\^~><=*]?\d|workspace:|npm:|file:|link:|latest|\*)/ },
          { file: /(?:^|\/)\.?mise\.toml$/, match: /^\s*\[tasks\.(?:check|ci)\]|^\s*(?:check|ci)\s*=/ },
          { file: /(?:^|\/)(?:Makefile|makefile|GNUmakefile)$/, match: /^(?:check|ci)\s*:(?!=)/ },
          { file: /(?:^|\/)(?:justfile|Justfile|\.justfile)$/, match: /^(?:check|ci)(?:\s+\S+)*\s*:(?!=)/ },
        ],
        commands: [
          // "npm ci" and "bun ci" install from the lockfile: they need "run" to name a script
          /(?<![\w@.-])(?:npm|bun)\s+run(?:-script)?\s+(?:-\S+\s+)*(?:check|ci|verify|validate)(?![\w:-])/,
          /(?<![\w@.-])bun\s+(?:check|verify|validate)(?![\w:-])/,
          /(?<![\w@.-])(?:pnpm|yarn)\s+(?:-\S+\s+)*(?:run\s+(?:-\S+\s+)*)?(?:check|ci|verify|validate)(?![\w:-])/,
          /(?<![\w@.-])turbo\s+run\s+(?:-\S+\s+)*(?:check|ci|verify|validate)(?![\w:-])/,
          /(?<![\w@.-])mise\s+(?:tasks\s+run\s+|run\s+)?(?:check|ci)(?![\w:-])/,
          /(?<![\w@.-])make\s+(?:-\S+\s+(?:\d+\s+)?)*(?:check|ci)(?![\w:-])/,
          /(?<![\w@.-])just\s+(?:-\S+\s+)*(?:check|ci)(?![\w:-])/,
          // scripts/check.sh in any invocation form: bash scripts/check.sh, ./scripts/check.sh,
          // "$ROOT/scripts/check.sh"
          /(?:^|[\s/"'=(])scripts\/check\.sh(?![\w-]|\.\w)/,
        ],
      },
    ],
  },
  {
    id: 'lockfile', group: 'feedback-loop', tier: 'baseline', kind: 'property',
    title: 'Lockfile',
    catches: 'A build that changes because a dependency released a new version.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      { label: 'JavaScript lockfile', language: 'typescript', files: [/(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/] },
      // A requirements file counts only when it holds "--hash=" lines: pip installs it with
      // --require-hashes, which fixes every version and file. A requirements file without hashes
      // pins nothing that a transitive dependency cannot move, so it does not count.
      {
        label: 'Python lockfile', language: 'python', files: [/(?:^|\/)(?:uv\.lock|poetry\.lock|pdm\.lock|Pipfile\.lock)$/],
        text: [{ file: /(?:^|\/)requirements(?:[^/]*\.txt|\/[^/]+\.txt)$/, match: /^(?:\s*|[^#]*\s)--hash=\w+:/ }],
      },
      { label: 'Cargo.lock', language: 'rust', files: [/(?:^|\/)Cargo\.lock$/] },
    ],
  },
  {
    id: 'pinned-toolchain', group: 'feedback-loop', tier: 'baseline', kind: 'property',
    title: 'Pinned toolchain',
    catches: 'A failure that appears only on a machine with a different language or tool version.',
    languages: ['typescript', 'python', 'rust'],
    variants: [
      // Pins only. A range ("engines", "requires-python") and "packageManager" do not pin the
      // toolchain, so they are not detected.
      {
        label: 'Node pin', language: 'typescript', files: [/(?:^|\/)(?:\.nvmrc|\.node-version)$/],
        text: [...toolPins('node|nodejs'), { file: /(?:^|\/)package\.json$/, match: /"volta"\s*:/ }],
      },
      { label: 'Python pin', language: 'python', files: [/(?:^|\/)\.python-version$/], text: toolPins('python') },
      { label: 'Rust toolchain pin', language: 'rust', files: [/(?:^|\/)rust-toolchain(?:\.toml)?$/], text: toolPins('rust') },
    ],
  },
  {
    id: 'pinned-actions', group: 'feedback-loop', tier: 'advanced', kind: 'property', maxEvidence: 10,
    title: 'Actions pinned to a commit',
    catches: 'A workflow that runs code from a moving tag that someone else can change.',
    languages: ['any'],
    variants: [{ label: 'uses: lines in workflows', language: 'any', probe: 'pinned-actions' }],
  },
  {
    id: 'dev-environment', group: 'feedback-loop', tier: 'advanced', kind: 'property',
    title: 'Reproducible dev environment',
    catches: 'A bug that appears only on one developer machine.',
    languages: ['any'],
    variants: [
      { label: 'dev container, Dockerfile, Nix or Devbox', language: 'any', files: [/^\.devcontainer\//, /^Dockerfile$/, /^flake\.nix$/, /^devbox\.json$/] },
    ],
  },
  {
    id: 'pre-commit', group: 'feedback-loop', tier: 'advanced', kind: 'property',
    title: 'Git hooks',
    catches: 'A commit that fails a cheap check, which CI then finds minutes later.',
    languages: ['any'],
    variants: [
      { label: 'hook manager', language: 'any', files: [/^\.pre-commit-config\.ya?ml$/, /^lefthook\.ya?ml$/, /^\.husky\//] },
      {
        label: 'Trunk git hooks', language: 'any',
        text: [{ file: /^\.trunk\/trunk\.ya?ml$/, match: /^\s*-\s*(?:trunk-fmt-pre-commit|trunk-check-pre-commit|trunk-check-pre-push|commitlint)\b/ }],
      },
      {
        label: 'package.json hooks', language: 'typescript',
        text: [{ file: /(?:^|\/)package\.json$/, match: /"prepare"\s*:\s*"[^"]*(?:husky|lefthook)|"simple-git-hooks"/ }],
      },
    ],
  },
  {
    id: 'check-integrity', group: 'feedback-loop', tier: 'advanced', kind: 'property',
    title: 'Checks guarded from the change they judge',
    catches: 'A change that passes because it also weakened the test, workflow or config that judges it.',
    languages: ['any'],
    variants: [
      { label: 'CODEOWNERS', language: 'any', probe: 'codeowners-guard' },
      { label: 'Claude Code deny rules', language: 'any', probe: 'claude-deny' },
    ],
  },
  {
    id: 'evals', group: 'feedback-loop', tier: 'advanced', kind: 'property',
    title: 'Evals for AI behavior',
    catches: 'A prompt, model or agent change that makes the output worse and nobody measures it.',
    languages: ['any'],
    variants: [
      { label: 'eval files', language: 'any', files: [/^(?:docs\/)?evals\//, /(?:^|\/)promptfooconfig\.(?:ya?ml|[cm]?js|ts|json)$/] },
      { label: 'eval library', language: 'typescript', deps: ['promptfoo', 'braintrust', 'evalite', 'langsmith'] },
      { label: 'eval library', language: 'python', deps: ['inspect-ai', 'deepeval', 'braintrust', 'langsmith'] },
    ],
  },
  // ---------------------------------------------------------------------------------- agent judgment
  {
    id: 'agent-rules', group: 'agent-judgment', tier: 'advanced', kind: 'property', maxEvidence: 10, shallowFirst: true,
    title: 'Agent rules file',
    catches: 'An agent change that breaks a convention that nobody wrote down where the agent reads it.',
    languages: ['any'],
    variants: [
      {
        label: 'agent rules', language: 'any', countLines: true,
        files: [
          /(?:^|\/)AGENTS\.md$/, /(?:^|\/)AGENTS\.override\.md$/, /(?:^|\/)CLAUDE\.md$/, /^\.claude\/rules\/.+\.md$/,
          /^\.cursor\/rules\//, /^\.cursorrules$/, /^\.github\/copilot-instructions\.md$/, /^\.github\/instructions\/.+\.instructions\.md$/,
        ],
      },
    ],
  },
  {
    id: 'agent-hooks', group: 'agent-judgment', tier: 'advanced', kind: 'property',
    title: 'Agent hooks',
    catches: 'An agent action that a deterministic hook could have blocked or corrected.',
    languages: ['any'],
    variants: [
      { label: 'Claude Code hooks', language: 'any', probe: 'claude-hooks' },
      { label: 'Codex hooks', language: 'any', files: [/^\.codex\/hooks\.json$/] },
    ],
  },
  {
    id: 'agent-skills', group: 'agent-judgment', tier: 'advanced', kind: 'property',
    title: 'Agent skills and commands',
    catches: 'A repeated task that the agent redoes differently each time.',
    languages: ['any'],
    variants: [
      { label: 'skills and commands', language: 'any', files: [/(?:^|\/)\.claude\/(?:skills\/[^/]+\/SKILL\.md|commands\/[^/]+\.md)$/, /^\.agents\/skills\//, /^[^/]+\/SKILL\.md$/, /(?:^|\/)skills\/[^/]+\/SKILL\.md$/] },
    ],
  },
  {
    id: 'agent-verify', group: 'agent-judgment', tier: 'advanced', kind: 'property',
    title: 'Agent can run the app',
    catches: 'A change that passes the tests but breaks a state that only a person who runs the app would see.',
    languages: ['any'],
    variants: [
      {
        label: 'verify skill or command', language: 'any',
        // "verify" as a word of the name: verify, verify-app, ui-verify; not unverified or verifying
        files: [
          /(?:^|\/)\.claude\/(?:skills\/(?:[^/]*[-_])?verify(?:[-_][^/]*)?\/SKILL\.md|commands\/(?:[^/]+\/)*(?:[^/]*[-_])?verify(?:[-_][^/]*)?\.md)$/i,
          /^\.agents\/skills\/(?:[^/]*[-_])?verify(?:[-_][^/]*)?\/SKILL\.md$/i,
        ],
      },
    ],
  },
  {
    id: 'review-guide', group: 'agent-judgment', tier: 'advanced', kind: 'property',
    title: 'Review guide',
    catches: 'A defect class that reviewers find again and again because the review prompt does not name it.',
    languages: ['any'],
    variants: [
      { label: 'review guide or prompt', language: 'any', files: [/^docs\/review\.md$/, /^REVIEW\.md$/, /^docs\/REVIEW\.md$/, /^\.github\/claude\/review-prompt\.md$/] },
    ],
  },
];
