# Python playbook

Purpose: the toolchain, mise tasks and detection rules for the `python` shape.

Versions below are examples; `versions.mjs` resolves the real ones at run time with the 14-day rule. PyPI versions come from the PyPI Simple API (`pypi:<name>` keys).

## Detection

- Shape `python`: a `pyproject.toml` or `requirements*.txt` file, or `*.py` files when no other language has a manifest.
- This version builds CI only for a repo with a root `pyproject.toml` and a committed root `uv.lock`. Otherwise discover reports `unsupported` (exit 3) and offers the docs-only CI:
  - no root `pyproject.toml`: add one, for example with `uv init`;
  - a lockfile of another manager (`poetry.lock`, `pdm.lock`, `Pipfile.lock`): this version builds Python CI for uv only;
  - no `uv.lock`: run `uv lock` and commit the file, because CI installs with `uv sync --locked`;
  - a `[tool.uv]` table with `conflicts` (extras or dependency groups that cannot be installed together), in the root `pyproject.toml` or in a workspace member (discover reads the top-level `conflicts` key that uv writes to `uv.lock` for both): the install task syncs every extra and group at once (`--all-extras --all-groups`), which uv rejects for conflicting ones. This version does not support such a repo yet.
- Type checker: discover keeps a checker that the repo configures. It looks for mypy (`mypy.ini`, `.mypy.ini`, a `[tool.mypy]` table, or `[mypy]` in `setup.cfg`), then pyright (`pyrightconfig.json` or `[tool.pyright]`), then basedpyright (`[tool.basedpyright]`; also a pyright config when `uv.lock` holds basedpyright and no pyright, because basedpyright reads pyright's config), then pyrefly (`pyrefly.toml` or `[tool.pyrefly]`), then ty (`ty.toml` or `[tool.ty]`). The first match wins, and discover warns when several match. The task runs the check command that each tool's documentation gives: `basedpyright`, `pyrefly check`, `ty check`. Without a configured checker, render uses `mypy .`. Render never chooses ty, which is in beta; it keeps a configured one.
- Default checker: `mypy .` without a mypy config does not check the bodies of functions that have no annotations (mypy's `check_untyped_defs` is off by default). The render decision `typecheck` says so. Set `check_untyped_defs = true` in a `[tool.mypy]` table to check them.
- Other linters: the lint task runs ruff. A repo that configures flake8 (`.flake8`, `[flake8]` in `setup.cfg` or `tox.ini`), black (`[tool.black]`), isort (`.isort.cfg`, `[tool.isort]`, `[isort]` in `setup.cfg` or `tox.ini`) or pylint (`pylintrc`, `.pylintrc`, `[tool.pylint.*]`, a `[pylint]` or `[pylint.*]` section in `setup.cfg` or `tox.ini`) keeps ruff as the lint task. ruff reads none of those configs, so render adds the `needs_review` decision `other_linters`, which names each one.
- A `[tool.uv.workspace]` table sets `facts.workspace`; the install task and each `uv run` in the tasks then add `--all-packages`.
- Python version: `mise.toml` sets `UV_PYTHON_PREFERENCE=only-managed` in `[env]`. So the Gate and CI use only a Python that uv manages, never the Python of the machine or the runner image. uv takes the version from `.python-version`, else the newest managed version that `requires-python` allows. ci-setup does not write `.python-version`. Without one, render adds the `needs_review` decision `python_version`: commit the file with `uv python pin <version>`, or the Gate and CI can run different versions. A dormant stack (no `pyproject.toml` yet) gets no `python_version` decision: its `dormant_stack` decision says to pin the version when the project exists.
- Discover records `python_manager`, `python_lockfile`, `typecheck`, `lint` (`ruff`), `tests` (`pytest`), `workspace`, `uv_conflicts`, `other_linters`, `pytest_addopts_marker` and `llm` in `discovery.facts`.
- An empty repo with a Declared stack of `python` gets the Python CI as a dormant stack. The Classifier's `requires` rule (`classify.json`) keeps the `code` flag off while no `pyproject.toml` exists, and the `deps` flag off while no `uv.lock` exists. It forces a flag off only when the base of the comparison lacks that file too (`requires_base` lists both flags). A pull request that removes `pyproject.toml` or `uv.lock` from an active stack keeps the flag on: the install fails, and the Classifier prints a `::warning` that names the file. A push to the default branch has no base (`--all`), so there only the head counts. A Declared stack of `typescript` and `python` is polyglot and stops.
- A repo that an earlier run set up as docs-repo (detected, or with a Declared stack of `docs`) keeps the docs-repo stack on a re-run, also when it now holds a `pyproject.toml` and `uv.lock`. No job checks the Python code: render adds the `needs_review` decisions `unchecked_code` and `stack_migration`. A repo that an earlier run set up with the `typescript` stack and that now holds only Python code stops as `unsupported`. A re-run never switches the recorded stack, also with `--declared python`. This version does not switch an existing setup to another stack (issue 14 in chapati23/skills).

## Toolchain

| Layer | Default | Notes |
|---|---|---|
| Setup | `jdx/mise-action` installs uv, Node (for markdownlint-cli2) and the lint tools from `mise.toml` | uv is pinned in `mise.toml` and `mise.lock` like every other tool. No `astral-sh/setup-uv` step |
| Install | `uv sync --locked --all-extras --all-groups` | Task `install`. It fails when `uv.lock` does not match `pyproject.toml`. `--all-groups` installs a dev tool that a group other than `dev` names. A uv workspace adds `--all-packages` |
| Format and lint | ruff: `ruff format --check`, then `ruff check` | Task `lint`. Seeded `ruff.toml` (below) |
| Typecheck | `mypy .`; a kept checker runs `pyright`, `basedpyright`, `pyrefly check` or `ty check` | Task `typecheck` |
| Unit | `pytest -m "not integration" --junitxml=reports/junit-unit.xml` | Task `test` |
| Integration | `pytest -m integration --junitxml=reports/junit-integration.xml` | Task `test-integration` |
| Test baseline | `node .github/ci/test-baseline.mjs reports/` | Task `test-baseline`; reads `reports/junit-unit.xml` and `reports/junit-integration.xml`, and fails when git tracks one of them |
| Audit | `uv export --no-default-groups --all-extras` of the locked runtime dependencies with hashes, then `uv run --locked --all-extras --all-groups pip-audit --require-hashes --disable-pip` | Task `audit`; runs when the `deps` flag is true (`pyproject.toml` or `uv.lock` changed) and nightly. A uv workspace adds `--all-packages` to the export and to the `uv run` |

Every Python tool in a task runs as `uv run --locked --all-extras --all-groups <tool>` (a uv workspace adds `--all-packages`). So the tool comes from `uv.lock`, and the task fails when the lockfile is out of date. `uv run` without these flags syncs only the default groups. Each task passes the same flags as the `install` task, so a task works from a clean checkout also when it runs before `install` (phase 6 runs the test tasks first, and the nightly audit job never runs `install`), and also when a group other than `dev`, an extra or a workspace member holds the tool. `uv run` does not remove packages that an earlier `install` added. The generator invariant `uv-locked` checks that each Python tool runs through `uv run --locked` with the flags of the `install` task's `uv sync`, and that `uv sync` passes `--locked`. It refuses a task line with `uvx` or `uv tool run`, which resolve a tool outside `uv.lock`.

One exception: the PyPI package `pyright` is a wrapper. When it runs, it installs the pyright npm package with npm (and Node, when none is on PATH) into its own cache. `uv.lock` pins the wrapper only. The checker that runs is in no lockfile, does not follow the 14-day rule, and the typecheck task fails when the npm registry is unreachable. Render keeps a configured pyright and adds the `needs_review` decision `pyright_download`. basedpyright is not such a wrapper: its PyPI package depends on `nodejs-wheel-binaries`, so `uv.lock` pins its Node too.

This version has no `build` task: it does not build or publish a package.

Dev dependencies: ruff, the type checker, pytest and pip-audit must be in the project environment. Render reads `uv.lock`, not `pyproject.toml`: a tool counts as present when `uv.lock` has a `[[package]]` entry with its name, because each task that runs a Python tool syncs every extra and group. A regex over `pyproject.toml` would also match a description or a comment. Render reads package names only. A tool that `uv.lock` holds only under an environment marker that excludes the CI runner (for example a macOS-only marker) is not listed as missing, and its task then fails in the first CI run. The render report lists each missing tool under `dev_dependencies`. Phase 4 adds each one to the `dev` dependency group with `uv add --dev <name>==<version>`, which also updates `uv.lock` (references/generate.md). For a dormant stack the list is empty, and `dormant_dev_tools` lists the four tools with the newest version that the 14-day rule admits: with no `pyproject.toml`, render has no `requires-python` bound to check them against.

uv locks for the whole `requires-python` range of the project, so each version must support its lower bound. Render reads the lower bound of `[project] requires-python` in the forms `>=X.Y`, `~=X.Y` and `==X.Y.*`, optionally with `<V` or `<=V` clauses. For each tool it picks the newest release that the 14-day rule admits and whose own `requires-python` (from the PyPI Simple API, per file) admits that bound. `versions.mjs` records these releases per `pypi:` key as `python_candidates`. When render cannot read the bound, or no release fits, it lists the newest version and adds the `needs_review` decision `dev_dependency_python`, which names each such tool.

Seeded `ruff.toml`: the rule sets `E`, `F`, `I`, `B`, `UP`, `ASYNC`, `S` and `RUF`, with `E501` off (the formatter cannot wrap every long line) and `S101` (assert) off in tests. ruff reads `ruff.toml` before a `[tool.ruff]` table in `pyproject.toml`. So render does not write `ruff.toml` when the repo configures ruff in `pyproject.toml` (a `needs_review` decision with key `ruff_config`), or when it has `ruff.toml` or `.ruff.toml`.

## Cache

CI caches `~/.local/share/mise` and the uv cache `~/.cache/uv` with `actions/cache`. The key hashes `mise.toml`, `mise.lock` and `uv.lock`. Every job restores the cache. Only `lint` (private layout: `check`) saves it, and only on a push to the default branch. Before the save, the same job runs `uv cache prune --ci`: uv keeps the wheels it built from source and drops the downloaded ones, which are cheap to fetch again. The invariants check the push condition and the job of both steps. The cache does not hold the managed Python that uv installs (under `~/.local/share/uv`), so each job downloads it.

This version does not use the `astral-sh/setup-uv` action. It applies the same cache rules (restore everywhere, save once from one job on a default-branch push, prune before the save), but mise installs uv. Reasons: the Gate and CI then run the same uv release, `mise.lock` holds its checksum, and the workflows need no further third-party action to pin and allow.

## Tests

- `test-integration` runs the tests marked `integration`; `test` runs every other test. Register the marker in the pytest config (`markers = ["integration: ..."]`), or a run with strict markers rejects it. A test under `tests/integration/` without the marker runs as a unit test.
- Discover reports `facts.integration_tests: true` for a Python repo when a test file (`test_*.py`, `*_test.py` or `conftest.py`, at any depth) applies the marker: a decorator (`@pytest.mark.integration`, `@mark.integration`), a `pytestmark` assignment that holds it, or an `add_marker(...)` call with it. A mention in a comment or a string (for example a registration help text) does not count, and a marker that the pytest config only registers does not count. A file under `tests/integration/` counts too. The fact is information only: no later step reads it, and the test tasks split on the marker whatever its value.
- pytest puts `addopts` before the command-line arguments, and the last `-m` wins. So the `-m` of the test tasks replaces a marker expression in `addopts`, and the tests that the repo deselects there (for example `-m "not slow"`) run in CI and in the Gate. Discover looks for `-m` in `addopts` in `pytest.toml`, `.pytest.toml`, `pytest.ini`, `.pytest.ini`, `[tool.pytest]` and `[tool.pytest.ini_options]` in `pyproject.toml`, `[pytest]` in `tox.ini` and `[tool:pytest]` in `setup.cfg`. Render then adds the `needs_review` decision `pytest_addopts`. It does not combine the expressions.
- pytest exits 5 when it collects no test, for example while the repo has no integration test. Both test tasks accept exit code 5. Once phase 6 seeds `.github/ci/test-baseline.json`, `test-baseline` fails when tests are deleted.
- pytest writes a JUnit report also when it collects no test. Phase 6 seeds with `--require-reports`, so a repo with no tests reaches the zero-test question (references/baseline-gate.md).

## Supply chain

- Dependabot gets a `uv` entry with `cooldown: {default-days: 14}`, the 14-day rule of `versions.mjs`, with all updates in one group. A dormant stack gets no `uv` entry: with no `pyproject.toml` and `uv.lock`, each Dependabot run of it fails with `dependency_file_not_found` (seen live on 2026-12-14). Render adds the `needs_review` decision `dependabot_dormant`, which says how to add the entry after the first manifest lands. Dependabot does not list `uv` among the ecosystems that take `dependency-type` in a group, so the entry groups by pattern. A repo with a Renovate config gets no `.github/dependabot.yml`.
- `pip-audit` is a dev dependency of the project, so `uv.lock` pins it and its dependencies. The task runs `uv run --locked --all-extras --all-groups pip-audit` (with `--all-packages` in a uv workspace).
- The audit covers the runtime dependencies and every extra, not the default dependency groups (`--no-default-groups`: `dev` and any group in `tool.uv.default-groups`). In a uv workspace it covers every member's dependencies (`--all-packages`). It skips the project, its workspace members and local path dependencies, because they have no hash.
- Limits of the audit:
  - `uv export` writes a git or direct-URL dependency without a hash or without a `==` pin, and `pip-audit --require-hashes` stops at such a requirement. The task leaves each one out of the audited file and prints `::warning title=audit::not audited: <name> ...` for it. Those dependencies are not audited; the task status does not change.
  - The task does not pass `--strict`. A package that is not on PyPI (from a private index) is listed under "Skip Reason" and not audited, and the task does not fail for it.
  - pip-audit skips a requirement whose environment marker does not match the Python and platform that pip-audit runs on (`marker.evaluate()` in its requirements source; its README does not document this). So a dependency that only an older supported Python or another platform installs is not audited.
- Severity: pip-audit has no severity threshold, so an advisory of any severity fails the task. The TypeScript audit fails only at `high` and above (`--audit-level high`). To accept one advisory, add `--ignore-vuln <ID>` to the `pip-audit` command of the `audit` task in the repo's `mise.toml` (the ID can be a PYSEC, GHSA or CVE ID). `mise.toml` is a protected path, so the owner reviews that change.
- Dependency manifests and lockfiles are not protected paths. So a `[tool.mypy]` or `[tool.pytest.ini_options]` table in `pyproject.toml` is not protected either: a PR can change those settings without the owner's review. The seeded `ruff.toml` wins over `[tool.ruff]`, so the lint rules stay protected unless the repo keeps its ruff config in `pyproject.toml`.

## Protected tool configs

`ruff.toml`, `.ruff.toml`, `mypy.ini`, `.mypy.ini`, `pytest.ini`, `.pytest.ini`, `pytest.toml`, `.pytest.toml`, `pyrightconfig.json`, `pyrefly.toml`, `ty.toml`, `setup.cfg`, `tox.ini` and the markdownlint configs are in CODEOWNERS for a Python repo. mypy reads `[mypy]` in `setup.cfg`; pytest reads `[tool:pytest]` in `setup.cfg` and `[pytest]` in `tox.ini`. The patterns are unanchored, because ruff also reads a nested config.

## Agent and LLM code

A Python repo that uses an LLM or agent SDK (`facts.llm`: for example `anthropic`, `openai`, `langchain` or `pydantic-ai` in `pyproject.toml`) gets the same core CI. Render adds the `needs_review` decision `llm_code`. This version does not build:

- unit tests with the network blocked and dummy API keys;
- recorded model responses and a check that they hold no key;
- a live-model workflow behind protected environments, or an eval workflow;
- the environment steps of the settings plan, and provider spend caps.

The secret scan (gitleaks) runs as in every repo. CI passes no model key, so a test that needs one cannot reach the model in CI.

## Canary cases

`a` clean (`src/ci_setup_canary.py`), `b` lint error (an unused import and bad formatting), `d` failing test (`tests/test_ci_setup_canary.py`, which calls `pytest.fail`), `e` docs-only, `f` workflow touch (owner session). Case `d` assumes that pytest collects `tests/test_*.py`, its default when the repo sets no `testpaths`. When the repo sets `testpaths` elsewhere, case `d` does not fail the `unit` step; report that result.

The files of cases `a` and `d` pass ruff with every rule set (`--select ALL`, without the conflicting `D203` and `D213` and the copyright rule `CPY001`) and strict type checkers (mypy `--strict`, basedpyright strict). They start with a PEP 723 script block (`# /// script`), which ruff's `INP001` (implicit namespace package) and `ERA001` (commented-out code) skip. Case `d` fails through `pytest.fail`, so it compares no constants.
