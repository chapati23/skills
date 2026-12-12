# Later stacks

Purpose: what this version does not build for Python, Rust, polyglot and other ecosystems, and where the research for them is.

Versions named here are the state on 2026-11-25 and must be resolved again.

## Status in this version

| Shape | Status | Skill behavior |
|---|---|---|
| `python` | In the v1 scope; ships in a follow-up change | Discover sets `supported: false` and exits 3; the skill prints the stop message and changes nothing |
| `rust` | In the v1 scope; ships in a follow-up change | Same |
| `polyglot` (two or more of typescript, python, rust) | Not built | Same |
| Declared stack with `python` or `rust` | Not built | Same |
| A repo that is not empty and stops as `unsupported` (`python`, `rust`, `polyglot`, TypeScript without a root `package.json` or on yarn or bun, or no known stack), with a Declared stack of `docs` | Docs checks only | Discover builds the repo as `docs-repo` (`/ci-setup docs`); no job checks the code |
| Rust inside TypeScript or Python (PyO3, napi-rs, wasm) | Not researched | Treated as the host language in a later version |

## Not built yet

- Python: uv (`uv sync --locked`), ruff format and lint, one blocking type checker (mypy by default), pytest with an `integration` marker, `pip-audit` through `uv export`, `setup-uv` cache rules.
- Python agent and LLM code: network-blocked unit tests with dummy keys, cassette filters and the cassette lint, `live.yml` behind the environments `live-llm` and `llm-scheduled`, `evals.yml`, the environment steps in the settings plan, and provider spend caps.
- Rust: `rust-toolchain.toml`, rustfmt, clippy with `-D warnings`, cargo-nextest, cargo-deny as the `audit` task, `setup-rust-toolchain` cache rules.
- Playbook references `python.md` and `rust.md`.

The Classifier already warns about these languages. A Python or Rust file in a TypeScript or docs repo prints a non-failing `::warning` that names the language and the `/ci-setup` re-run.

## Appendix A ecosystems

No CI and no reference in v1: Go, Gradle and JVM, Maven, .NET, Ruby, PHP, Swift and Android, Solidity (Foundry), containers, Terraform and OpenTofu, Kubernetes and Helm. The skill stops when one of them is the main stack. When one appears beside a v1 stack, the Classifier warning says "not supported by ci-setup v1".
