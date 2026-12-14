# Python playbook

Purpose: the toolchain, mise tasks and detection rules for the `python` shape.

Versions below are examples; `versions.mjs` resolves the real ones at run time with the 14-day rule. PyPI versions come from the PyPI Simple API (`pypi:<name>` keys).

## Detection

- Shape `python`: a `pyproject.toml` or `requirements*.txt` file, or `*.py` files when no other language has a manifest.
- This version builds CI only for a repo with a root `pyproject.toml` and a committed root `uv.lock`. Otherwise discover reports `unsupported` (exit 3) and offers the docs-only CI:
  - no root `pyproject.toml`: add one, for example with `uv init`;
  - a lockfile of another manager (`poetry.lock`, `pdm.lock`, `Pipfile.lock`): this version builds Python CI for uv only;
  - no `uv.lock`: run `uv lock` and commit the file, because CI installs with `uv sync --locked`.
- Type checker: discover keeps a checker that the repo configures. It looks for mypy (`mypy.ini`, `.mypy.ini`, a `[tool.mypy]` table, or `[mypy]` in `setup.cfg`), then pyright (`pyrightconfig.json` or `[tool.pyright]`), then pyrefly (`pyrefly.toml` or `[tool.pyrefly]`). The first match wins, and discover warns when several match. Without a configured checker, render uses mypy. ty is in beta and is never the blocking checker.
- A `[tool.uv.workspace]` table sets `facts.workspace`; the install task then adds `--all-packages`.
- Python version: `mise.toml` sets `UV_PYTHON_PREFERENCE=only-managed` in `[env]`. So the Gate and CI use only a Python that uv manages, never the Python of the machine or the runner image. uv takes the version from `.python-version`, else the newest managed version that `requires-python` allows. ci-setup does not write `.python-version`. Without one, render adds the `needs_review` decision `python_version`: commit the file with `uv python pin <version>`, or the Gate and CI can run different versions.
- Discover records `python_manager`, `python_lockfile`, `typecheck`, `lint` (`ruff`), `tests` (`pytest`), `workspace` and `llm` in `discovery.facts`.
- An empty repo with a Declared stack of `python` gets the Python CI as a dormant stack: the Classifier keeps the `code` and `deps` jobs off until `pyproject.toml` and `uv.lock` exist. A Declared stack of `typescript` and `python` is polyglot and stops.

## Toolchain

| Layer | Default | Notes |
|---|---|---|
| Setup | `jdx/mise-action` installs uv, Node (for markdownlint-cli2) and the lint tools from `mise.toml` | uv is pinned in `mise.toml` and `mise.lock` like every other tool. No `astral-sh/setup-uv` step |
| Install | `uv sync --locked --all-extras --all-groups` | Task `install`. It fails when `uv.lock` does not match `pyproject.toml`. `--all-groups` installs a dev tool that a group other than `dev` names. A uv workspace adds `--all-packages` |
| Format and lint | ruff: `ruff format --check`, then `ruff check` | Task `lint`. Seeded `ruff.toml` (below) |
| Typecheck | `mypy .`; a kept checker runs `pyright` or `pyrefly check` | Task `typecheck` |
| Unit | `pytest -m "not integration" --junitxml=reports/junit-unit.xml` | Task `test` |
| Integration | `pytest -m integration --junitxml=reports/junit-integration.xml` | Task `test-integration` |
| Test baseline | `node .github/ci/test-baseline.mjs reports/` | Task `test-baseline`; reads the JUnit reports |
| Audit | `uv export` of the locked runtime dependencies with hashes, then `uvx pip-audit@<version> --require-hashes --disable-pip --strict` | Task `audit`; runs when the `deps` flag is true (`pyproject.toml` or `uv.lock` changed) and nightly |

Every Python tool in a task runs as `uv run --locked <tool>`. So the tool comes from `uv.lock`, and the task fails when the lockfile is out of date. The generator invariant `uv-locked` checks this, and also that `uv sync` passes `--locked`.

This version has no `build` task: it does not build or publish a package.

Dev dependencies: ruff, the type checker and pytest must be in the project environment. A tool that any dependency group names counts as present, because the install task syncs every group. When `pyproject.toml` does not name one of them, the render report lists it under `dev_dependencies` with the version from `versions.json`. Phase 4 adds each one to the `dev` dependency group with `uv add --dev <name>==<version>`, which also updates `uv.lock` (references/generate.md). For a dormant stack the list is empty.

Seeded `ruff.toml`: the rule sets `E`, `F`, `I`, `B`, `UP`, `ASYNC`, `S` and `RUF`, with `E501` off (the formatter cannot wrap every long line) and `S101` (assert) off in tests. ruff reads `ruff.toml` before a `[tool.ruff]` table in `pyproject.toml`. So render does not write `ruff.toml` when the repo configures ruff in `pyproject.toml` (a `needs_review` decision with key `ruff_config`), or when it has `ruff.toml` or `.ruff.toml`.

## Cache

CI caches `~/.local/share/mise` and the uv cache `~/.cache/uv` with `actions/cache`. The key hashes `mise.toml`, `mise.lock` and `uv.lock`. Every job restores the cache. Only `lint` (private layout: `check`) saves it, and only on a push to the default branch. Before the save, the same job runs `uv cache prune --ci`: uv keeps the wheels it built from source and drops the downloaded ones, which are cheap to fetch again. The invariants check the push condition and the job of both steps. The cache does not hold the managed Python that uv installs (under `~/.local/share/uv`), so each job downloads it.

This version does not use the `astral-sh/setup-uv` action. It applies the same cache rules (restore everywhere, save once from one job on a default-branch push, prune before the save), but mise installs uv. Reasons: the Gate and CI then run the same uv release, `mise.lock` holds its checksum, and the workflows need no further third-party action to pin and allow.

## Tests

- `test-integration` runs the tests marked `integration`; `test` runs every other test. Register the marker in the pytest config (`markers = ["integration: ..."]`), or a run with strict markers rejects it. A test under `tests/integration/` without the marker runs as a unit test.
- pytest exits 5 when it collects no test, for example while the repo has no integration test. Both test tasks accept exit code 5. Once phase 6 seeds `.github/ci/test-baseline.json`, `test-baseline` fails when tests are deleted.
- pytest writes a JUnit report also when it collects no test. Phase 6 seeds with `--require-reports`, so a repo with no tests reaches the zero-test question (references/baseline-gate.md).

## Supply chain

- Dependabot gets a `uv` entry with `cooldown: {default-days: 7}`, grouped into production and development updates. A repo with a Renovate config gets no `.github/dependabot.yml`.
- `pip-audit` runs through `uvx` at the version in `mise.toml`. Its own dependencies resolve when it runs; `uv.lock` does not pin them.
- The audit covers the runtime dependencies and every extra, not the dev group. It skips the project, its workspace members and local path dependencies, because they have no hash.
- Dependency manifests and lockfiles are not protected paths. So a `[tool.mypy]` or `[tool.pytest.ini_options]` table in `pyproject.toml` is not protected either: a PR can change those settings without the owner's review. The seeded `ruff.toml` wins over `[tool.ruff]`, so the lint rules stay protected unless the repo keeps its ruff config in `pyproject.toml`.

## Protected tool configs

`ruff.toml`, `.ruff.toml`, `mypy.ini`, `.mypy.ini`, `pytest.ini`, `.pytest.ini`, `pytest.toml`, `.pytest.toml`, `pyrightconfig.json`, `pyrefly.toml` and the markdownlint configs are in CODEOWNERS for a Python repo. The patterns are unanchored, because ruff also reads a nested config.

## Agent and LLM code

A Python repo that uses an LLM or agent SDK (`facts.llm`: for example `anthropic`, `openai`, `langchain` or `pydantic-ai` in `pyproject.toml`) gets the same core CI. Render adds the `needs_review` decision `llm_code`. This version does not build:

- unit tests with the network blocked and dummy API keys;
- recorded model responses and a check that they hold no key;
- a live-model workflow behind protected environments, or an eval workflow;
- the environment steps of the settings plan, and provider spend caps.

The secret scan (gitleaks) runs as in every repo. CI passes no model key, so a test that needs one cannot reach the model in CI.

## Canary cases

`a` clean (`src/ci_setup_canary.py`), `b` lint error (an unused import and bad formatting), `d` failing test (`tests/test_ci_setup_canary.py`), `e` docs-only, `f` workflow touch (owner session). Case `d` assumes that pytest collects `tests/test_*.py`, its default when the repo sets no `testpaths`. When the repo sets `testpaths` elsewhere, case `d` does not fail the `unit` step; report that result.
