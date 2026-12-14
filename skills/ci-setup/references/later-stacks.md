# Later stacks

Purpose: what this version does not build for Rust, polyglot repos, agent and LLM code and other ecosystems, and where the research for them is.

Versions named here are the state on 2026-11-25 and must be resolved again.

## Status in this version

| Shape | Status | Skill behavior |
|---|---|---|
| `python` | Built: the core Python shape (references/python.md) | Discover sets `supported: true` for a repo with a root `pyproject.toml` and a committed `uv.lock`; any other Python repo stops as `unsupported`, and so does a uv repo that declares `[tool.uv] conflicts` |
| `rust` | In the v1 scope; ships in a follow-up change | Discover sets `supported: false` and exits 3; the skill prints the stop message and changes nothing |
| `polyglot` (two or more of typescript, python, rust) | Not built | Same |
| Declared stack with `rust`, or with `typescript` and `python` | Not built | Same |
| A repo that is not empty and stops as `unsupported` (`python` without uv, a root `pyproject.toml` or `uv.lock`, `rust`, `polyglot`, TypeScript without a root `package.json` or on yarn or bun, or no known stack), with a Declared stack of `docs` | Docs checks only | Discover builds the repo as `docs-repo` (`/ci-setup docs`); no job checks the code |
| Rust inside TypeScript or Python (PyO3, napi-rs, wasm) | Not researched | Treated as the host language in a later version |

## Built for Python

uv (`uv sync --locked`), ruff format and lint, one blocking type checker (mypy by default, or the configured mypy, pyright, basedpyright, pyrefly or ty), pytest with an `integration` marker, `pip-audit` through `uv export`, and the cache rules of the uv setup action applied to `actions/cache` with mise installing uv. references/python.md has the details.

## Not built yet

- Python agent and LLM code: network-blocked unit tests with dummy keys, cassette filters and the cassette lint, `live.yml` behind the environments `live-llm` and `llm-scheduled`, `evals.yml`, the environment steps in the settings plan, and provider spend caps. A Python repo with LLM code gets the core Python CI and the `needs_review` decision `llm_code`.
- Python beyond the core: other managers (Poetry, PDM, Pipenv, a `requirements.txt` only repo), a test matrix over several Python versions, package build and publish.
- Python with mutually exclusive extras or dependency groups (`[tool.uv] conflicts` in `pyproject.toml` or a workspace member; `uv.lock` records both): the install task syncs every extra and group at once, which uv rejects for conflicting ones. Support needs an explicit compatible selection per job; discover stops as `unsupported` and says why.
- Polyglot repos (for example TypeScript and Python in one repo).
- Rust: `rust-toolchain.toml`, rustfmt, clippy with `-D warnings`, cargo-nextest, cargo-deny as the `audit` task, `setup-rust-toolchain` cache rules.
- Playbook reference `rust.md`.

The Classifier already warns about these languages. A Rust file in a TypeScript, Python or docs repo, or a Python file in a TypeScript or docs repo, prints a non-failing `::warning` that names the language and the `/ci-setup` re-run.

## Appendix A ecosystems

No CI and no reference in v1: Go, Gradle and JVM, Maven, .NET, Ruby, PHP, Swift and Android, Solidity (Foundry), containers, Terraform and OpenTofu, Kubernetes and Helm. The skill stops when one of them is the main stack. When one appears beside a v1 stack, the Classifier warning says "not supported by ci-setup v1".
