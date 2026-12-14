# Rust playbook

Purpose: the toolchain, mise tasks and detection rules for the `rust` shape.

Versions below are examples; `versions.mjs` resolves the real ones at run time with the 14-day rule. Rust, cargo-nextest and cargo-deny versions come from GitHub releases (`ghrelease:` keys). The cargo-nextest key reads only the tags that start with `cargo-nextest-` (`ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-`), because that repository also tags its library crates, and it skips prereleases such as `cargo-nextest-0.9.152-b.1`.

## Detection

- Shape `rust`: a `Cargo.toml` anywhere in the repo, or `*.rs` files when no other language has a manifest.
- This version builds CI only for a repo with a root `Cargo.toml` that holds a `[package]` or a `[workspace]` table, and a committed `Cargo.lock`. Otherwise discover reports `unsupported` (exit 3) and offers the docs-only CI. It also stops for:
  - a `Cargo.lock` that is missing, not tracked, or matched by a `.gitignore` rule: every cargo command passes `--locked`;
  - a legacy `rust-toolchain` file (rename it to `rust-toolchain.toml`), a toolchain `path`, a `beta` or `nightly` channel (dated or not), or another channel form such as `stable-2026-01-01`;
  - an exact channel in `rust-toolchain.toml` without `clippy` and `rustfmt` in `components` (unless `profile = "default"`), or below the floor (see "Toolchain");
  - a `build.target` other than `x86_64-unknown-linux-gnu` in `.cargo/config.toml` (or `.cargo/config`);
  - a registry other than crates.io: `[registries]` or `registry.default` in the cargo config, `registry` or `registry-index` on a dependency, or another registry source in `Cargo.lock`. CI has no credentials for it;
  - source replacement (`[source.*]` in the cargo config), for example vendored sources;
  - a path dependency outside the repo, in any dependency table, `[workspace.dependencies]`, `[patch.*]` or `[replace]`: CI checks out this repo only;
  - a Rust file that discover's TOML reader (`scripts/lib/toml-lite.mjs`) cannot parse. Discover never runs cargo; it reads the files as text.
- Workspace members: discover expands `[workspace].members` (`*` stays in one path component) minus `exclude`, and adds the root package. It records per member the name, a lib target that `cargo test --doc` can test (crate type `lib`, `rlib` or `proc-macro`; no `crate-type` means `lib`), `autotests`, `[features]`, `[[test]]` targets with `harness = false`, the edition and `rust-version`. Inherited values (`{ workspace = true }`) are resolved. It does not add in-repo path dependencies that Cargo adds as implicit members.
- Discover records `lint` (`clippy`), `tests` (`nextest`) and `workspace` in `discovery.facts`, and the Rust facts in `discovery.facts.rust`.
- Rust beside TypeScript or Python is polyglot and stops, also as a Declared stack (any two of `typescript`, `python` and `rust`).
- An empty repo with a Declared stack of `rust` gets the Rust CI as a dormant stack. The Classifier's `requires` rule keeps the `code` flag off while no `Cargo.toml` exists, and the `deps` flag off while no `Cargo.lock` exists. As in the other shapes, it forces a flag off only when the base of the comparison lacks the file too (`requires_base`), so a pull request that removes `Cargo.toml` or `Cargo.lock` from an active stack keeps the flag on and gets a `::warning`.
- A re-run keeps the recorded stack and never switches it, also in a repo that is still empty, and also with `--declared rust`. A repo recorded as `docs-repo` that now holds Rust keeps docs-repo, with the `needs_review` decisions `unchecked_code` and `stack_migration`. A repo recorded as `python` or `typescript` that now holds Rust stops, and so does a recorded `rust` stack whose code is gone. This version does not switch an existing setup to another stack (issue 14 in chapati23/skills).

## Toolchain

| Layer | Default | Notes |
|---|---|---|
| Setup | `jdx/mise-action` installs Rust (through rustup), cargo-nextest, cargo-deny, Node (for markdownlint-cli2 and the `.github/ci` scripts) and the lint tools from `mise.toml` | No `dtolnay/rust-toolchain`, `actions-rust-lang/setup-rust-toolchain` or `Swatinem/rust-cache` step |
| Install | `cargo fetch --locked` | Task `install`. It fails when `Cargo.lock` does not match the manifests, and it never writes `Cargo.lock` |
| Lint | `cargo clippy --locked --workspace --all-features --all-targets -- -D warnings`, then `cargo fmt --all -- --check` | Task `lint`. clippy compiles every target, so the shape has no `typecheck` task. When clippy fails, rustfmt does not run |
| Unit | `cargo nextest run ... -E 'not kind(test)'`, then `cargo test --doc` when a member has a lib target | Task `test`; JUnit to `reports/junit-unit.xml` |
| Integration | `cargo nextest run ... -E 'kind(test)'` | Task `test-integration`; the test targets (`tests/*.rs` and `[[test]]`); JUnit to `reports/junit-integration.xml` |
| Test baseline | `node .github/ci/test-baseline.mjs reports/` | Task `test-baseline`; reads the nextest JUnit reports |
| Audit | `node .github/ci/cargo-unaudited.mjs --locked --all-features`, then `cargo deny --locked --workspace --all-features --exclude-dev check advisories` | Task `audit`; runs when the `deps` flag is true and nightly |

Every cargo command in a task passes `--locked`, and every cargo command that selects packages or features passes the same selection: `--workspace --all-features` (`RUST_SELECTION` in `scripts/lib/render-files.mjs`). The generator invariants check the run commands of the tasks in `mise.toml`:

- `cargo-locked`: each cargo command that can resolve dependencies passes `--locked` or `--frozen`;
- `cargo-selection`: each command that selects packages or features passes exactly the selection, and clippy passes `--all-targets`;
- `cargo-clippy-deny`: clippy ends with `-- -D warnings`;
- `cargo-refused`: no `cargo install`, `cargo binstall`, `cargo update` or `cargo generate-lockfile`, no `cargo +<toolchain>`, no `rustup` and no `RUSTUP_TOOLCHAIN=`;
- `nextest-report`: the test tasks pass `--config-file .github/ci/nextest.toml`, `--profile ci-setup` and `--no-tests=pass`, remove both reports before the run, and keep nextest's exit code;
- `rust-toolchain-source`: exactly one toolchain source (below);
- `rust-tool-backends`: cargo-nextest and cargo-deny come only from their `aqua:` keys with an exact version, and cargo-nextest is 0.9.143 or later (the first release with `report-skipped`).

Toolchain source, one of three:

- No `rust-toolchain.toml`: `mise.toml` pins `rust = { version = "X.Y.Z", profile = "minimal", components = ["clippy", "rustfmt"] }`, the newest stable release that the 14-day rule admits.
- `rust-toolchain.toml` with an exact channel (`X.Y.Z` or `X.Y`): render writes `idiomatic_version_file_enable_tools = ["rust"]` under `[settings]` and no `rust` entry. mise reads the channel, the profile and the components from the file, and resolves an `X.Y` channel to the newest `X.Y.Z` (`mise.lock` records `X.Y.Z`).
- `rust-toolchain.toml` with `channel = "stable"` or no channel: render pins `X.Y.Z` in `mise.toml` as in the first case and adds the `needs_review` decision `toolchain_file`. mise sets `RUSTUP_TOOLCHAIN`, which rustup ranks above the file, so CI and the Gate use the pinned release. A cargo command outside mise uses the channel of the file.

Floor: the pinned Rust must be at least the newest `rust-version` of the members and the floor of the newest edition (2024 needs 1.85). Render fails when the newest Rust that the 14-day rule admits is below it; discover stops when an exact channel in `rust-toolchain.toml` is below it (an `X.Y` channel counts by major and minor). CI and the Gate build with the pinned Rust only, so the MSRV (`rust-version`) is not checked: render adds the `needs_review` decision `rust_version`.

mise installs Rust with rustup. `mise.lock` records the Rust version and its options (`components`, `profile`) and no checksum. rustup's security page says that it "performs all downloads over HTTPS, but does not yet validate signatures of downloads". cargo-nextest and cargo-deny come from the aqua backend, so `mise.lock` holds a sha256 checksum and a URL per platform for each. This pin of Rust is weaker than the uv pin of the Python shape.

The bootstrap `.gitignore` lists `target/`. An existing `.gitignore` without `target/` (or `/target`) gets the `needs_review` decision `.gitignore` in a Rust repo. The Classifier sets `code` for `target/` paths.

## Cache

CI caches `~/.local/share/mise` and the Cargo download caches `~/.cargo/registry/index`, `~/.cargo/registry/cache` and `~/.cargo/git/db` with `actions/cache`. The key hashes `mise.toml`, `mise.lock`, `Cargo.lock` and `rust-toolchain.toml`. Every job restores the cache. Only `lint` (private layout: `check`) saves it, and only on a push to the default branch. The Rust shape has no prune step.

This version does not cache `target/`. So each job that compiles (lint and test, or `check`) builds every dependency again. It does not use `Swatinem/rust-cache`: by default its post step saves the cache in each job that uses it, which breaks the rule of one saving job.

The cache paths assume that `CARGO_HOME` is `~/.cargo` on the runner. That is not proven: when mise or the runner image moves `CARGO_HOME`, the cache misses without an error.

## Tests

- nextest runs the tests with a config file that ci-setup owns: `.github/ci/nextest.toml`, passed with `--config-file`. nextest then does not read the repo's `.config/nextest.toml` (its setup scripts, test groups, timeouts, retries and profiles do not apply; render adds the `needs_review` decision `nextest_config` when that file exists). The `ci-setup` profile sets `fail-fast = false`, and writes JUnit to `target/nextest/ci-setup/junit.xml` under the workspace root (`[store] dir`), also when `build.target-dir` moves the build output. The tasks copy that file to `reports/`.
- The test tasks run from the repo root, mise's default task directory, because nextest resolves `--config-file` against the current directory.
- `test` runs every test outside the test targets (`not kind(test)`): unit tests in the lib and bin targets. `test-integration` runs the test targets (`kind(test)`): `tests/*.rs` and `[[test]]`. The two reports do not overlap.
- Both tasks pass `--no-tests=pass`, so a repo with no tests yet passes. nextest still writes a JUnit report with `tests="0"`. Phase 6 seeds with `--require-reports`, so a repo with no tests reaches the zero-test question (references/baseline-gate.md).
- Each test task first removes the nextest report and its copy under `reports/`. A failed build or test listing then leaves no old report for `test-baseline` in the local Gate.
- An `#[ignore]` test is written as a skipped test case (`report-skipped = "ignored"`), so `test-baseline` counts it under `max_skipped`.
- Doc tests: the `test` task runs `cargo test --doc` when at least one member has a lib target of the crate type `lib`, `rlib` or `proc-macro`, because `cargo test --doc` fails with exit 101 when no package has one. A lib target with only `cdylib`, `staticlib` or `dylib` does not count. Doc tests write no JUnit report: `test-baseline` does not count them and does not notice when they are deleted (`needs_review` decision `doc_tests`). After you add a lib target to a repo without one, add the doc-test command to the `test` task by hand; the decision text gives it.
- A `[[test]]` target with `harness = false` must answer libtest's `--list --format terse`. A binary that does not answer it fails `test-integration` with exit 104 ("creating test list failed"). Render adds the `needs_review` decision `custom_harness`. A harness that implements the list protocol, such as libtest-mimic, can work (not tested).

## Supply chain

- Dependabot gets a `cargo` entry with `cooldown: {default-days: 7}`, with all updates in one group. Dependabot does not list `cargo` among the ecosystems that take `dependency-type` in a group, so the entry groups by pattern. A repo with a Renovate config gets no `.github/dependabot.yml`.
- The audit runs only `cargo deny check advisories` against the RustSec advisory database, which cargo-deny downloads on each run. A failure to fetch the database fails the task; the owner can only re-run it. Every vulnerability advisory fails the task.
- `--exclude-dev` leaves out the dev-dependencies, also when a deny config sets `[graph] exclude-dev = false`. Other `[graph]` keys of a repo config (`targets`, `exclude`) can narrow the audit (not tested).
- Render seeds `deny.toml` with only an empty `[advisories] ignore` list, unless the repo has a cargo-deny config: `deny.toml`, `.deny.toml`, `.cargo/deny.toml` or `.config/deny.toml`. cargo-deny finds each of these without `--config`. A kept config gets the `needs_review` decision `deny_config`: the bans, licenses and sources sections are not checked. Without any config, cargo-deny runs on its defaults.
- To accept one advisory, add `{ id = "RUSTSEC-...", reason = "..." }` to the `ignore` list of `[advisories]` in the deny config. `deny.toml` and the other deny configs are protected paths, so the owner reviews that change.
- `cargo-unaudited.mjs` reads `cargo metadata` and walks the dependency graph from every workspace member, without the edges that are dev-only. It prints `::warning title=audit::not audited: <name> <version> (<source>)` for each reachable git dependency, dependency from another registry, and path dependency outside the repo: no advisory covers them. Path crates inside the repo are the repo's own code, and it skips them. The task status does not change.
- A `.cargo/audit.toml` or a `supply-chain/` directory (cargo-audit or cargo vet) is not read: `needs_review` decision `other_audit_configs`.
- Build scripts and proc macros of the dependencies run in every job that compiles. Discover lists `-sys` crates of `Cargo.lock` in the `needs_review` decision `native_deps`, because the runner image may lack their native libraries.

## Protected tool configs

`clippy.toml`, `.clippy.toml`, `rustfmt.toml`, `.rustfmt.toml`, `deny.toml`, `.deny.toml` and `rust-toolchain.toml` are unanchored in CODEOWNERS for a Rust repo, because clippy and rustfmt also read a nested config. `/rust-toolchain`, `/.cargo/` (the cargo config and `.cargo/deny.toml`) and `/.config/deny.toml` are anchored at the root, because the tasks run at the root. Other stacks do not get these paths. `Cargo.toml` and `Cargo.lock` are dependency manifests and not protected. So a `[lints]` or `[workspace.lints]` table, which can allow a lint and so pass it under `-D warnings`, is not protected either (`needs_review` decision `lints_table`).

## Decisions for review

Render adds these `needs_review` decisions when their fact holds:

- `toolchain_file`: `rust-toolchain.toml` selects `stable` or no channel; `mise.toml` pins the release.
- `doc_tests`: always, with the lib targets whose doc tests run, or the command to add when no lib target exists.
- `rust_version`: a member sets `rust-version`; the MSRV is not checked.
- `all_features`: a member defines `[features]`. `--all-features` fails on features that cannot be enabled together, and a build with the default features only is not checked.
- `deny_config`, `other_audit_configs`, `nextest_config`, `custom_harness`, `native_deps`: see above.
- `cargo_config`: `.cargo/config.toml` (or `.cargo/config`) applies to every cargo command of the tasks. A `build.warnings = "allow"` there does not weaken clippy's `-D warnings`.
- `lints_table`: a `[lints]` or `[workspace.lints]` table sets lint levels.
- `other_task_runners`: a `Makefile.toml` (cargo-make) defines tasks that CI and the Gate do not run.

## Canary cases

`a` clean (`tests/ci_setup_canary.rs`), `b` lint error (`tests/ci_setup_canary_lint.rs`: an unused import and bad formatting), `d` failing test (`tests/ci_setup_canary_fails.rs`: a test that returns `Err`), `e` docs-only, `f` workflow touch (owner session). Each case file is an integration test target, so case `d` passes the `unit` step and fails the `integration` step; in the Python shape the `unit` step fails.

- The files go under `tests/` of one crate: the root package, or else the first workspace member whose `autotests` fact is true. Cargo builds `tests/*.rs` unless the package sets `autotests = false`; in the 2015 edition (also when no edition is set) one `[[test]]` table turns that off too. With no such crate, `canary.mjs start` reports cases `a`, `b` and `d` as not run. `--crate DIR` overrides the crate; without `--discovery`, a Rust canary needs it.
- The files of cases `a` and `d` start with a crate doc and keep each test in `#[cfg(test)] mod ci_setup_canary { ... }`. They pass clippy with `-D warnings` and the `pedantic` and `nursery` groups, `clippy::tests_outside_test_module` and `clippy::panic`, and rustfmt (checked with Rust 1.100.1). A repo that denies the whole `restriction` group, or `clippy::implicit_return`, fails cases `a` and `d` at lint: `implicit_return` conflicts with the default lint `needless_return`. Report that result.

## Limits

- Not proven live: no run on GitHub Actions has run the Rust shape. Every command ran locally on macOS arm64 (Rust 1.100.1, cargo-nextest 0.9.152, cargo-deny 0.22.2). Linux behaviour, the hosted runner's preinstalled rustup, `CARGO_HOME`, cache hits, cold and warm job times, and `mise install --locked` of Rust from scratch are unproven.
- Whether rustup checks the sha256 of each component against the channel manifest is not proven.
- CI builds and tests on `x86_64-unknown-linux-gnu` only: code for other targets (`cfg(windows)`, `cfg(target_os = "macos")`) is not compiled.
- `--all-features` with features that cannot be enabled together (for example a `compile_error!`) fails every task (not tested).
- Local Gate in a sandbox: on macOS under the Claude Code sandbox, `mise install` of Rust fails (rustup-init's `mktemp -d` gets "Operation not permitted", and the sandbox proxy refuses `static.rust-lang.org`). Run that one command outside the sandbox. The aqua tools and the crates.io downloads work in the sandbox.
