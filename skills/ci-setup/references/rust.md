# Rust playbook

Purpose: the toolchain, mise tasks and detection rules for the `rust` shape.

Versions below are examples; `versions.mjs` resolves the real ones at run time with the 14-day rule. Rust, cargo-nextest and cargo-deny versions come from GitHub releases (`ghrelease:` keys). The cargo-nextest key reads only the tags that start with `cargo-nextest-` (`ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-`), because that repository also tags its library crates, and it skips prereleases such as `cargo-nextest-0.9.152-b.1`.

## Detection

- Shape `rust`: a `Cargo.toml` anywhere in the repo, or `*.rs` files when no other language has a manifest.
- This version builds CI only for a repo with a root `Cargo.toml` that holds a `[package]` or a `[workspace]` table, and a committed `Cargo.lock`. Otherwise discover reports `unsupported` (exit 3) and offers the docs-only CI. It also stops for:
  - a `Cargo.lock` that is missing or not tracked by git (when a `.gitignore` rule matches it, the reason says so): every cargo command passes `--locked`. A tracked `Cargo.lock` passes also when a `.gitignore` rule matches it, because CI checks it out;
  - a legacy `rust-toolchain` file (rename it to `rust-toolchain.toml`), a toolchain `path`, a `beta` or `nightly` channel (dated or not), or another channel form such as `stable-2026-01-01`;
  - an exact channel in `rust-toolchain.toml` without `clippy` and `rustfmt` in `components` (unless `profile = "default"`), or below the floor (see "Toolchain");
  - a `build.target` other than `x86_64-unknown-linux-gnu` in `.cargo/config.toml` (or `.cargo/config`);
  - a registry other than crates.io: `[registries]` or `registry.default` in the cargo config, `registry` or `registry-index` on a dependency, or another registry source in `Cargo.lock`. CI has no credentials for it. The name `crates-io` is crates.io itself: `[registries.crates-io]` (for example `protocol = "sparse"`), `registry.default = "crates-io"` and `registry = "crates-io"` on a dependency do not stop the run;
  - a git source over SSH in `Cargo.lock` (`git+ssh://`, or the form `user@host:path`): the runner has no SSH key. Any other git source gets the `needs_review` decision `git_dependencies`: CI fetches it without credentials, so a private repository fails at the install task;
  - source replacement (`[source.*]` in the cargo config), for example vendored sources;
  - a path dependency outside the repo, in any dependency table, `[workspace.dependencies]`, `[patch.*]` or `[replace]` of the root, a member or a path dependency inside the repo, or in `paths = [...]` or `[patch.*]` of the root `.cargo/config.toml` (Cargo resolves those paths against the repo root): CI checks out this repo only;
  - in a crate inside the repo that a `[patch.*]` (root manifest or cargo config) or `[replace]` entry names and that is no member and no path dependency: Cargo reads such a crate without making it a member. It parses the manifest of a patch target also when `Cargo.lock` lists the patch under `[[patch.unused]]`, so a `registry` name other than `crates-io` in any of its dependency tables stops the run. When `Cargo.lock` uses the patch (or records the replacement), Cargo resolves the crate's dependencies and build-dependencies, not its dev-dependencies, so a path outside the repo there stops the run, also one reached through a path dependency inside the repo. An unused `[replace]` target is not read (runs of cargo 1.100.1);
  - a `[workspace].members` pattern that cargo cannot expand either, such as a `[` without a closing `]`;
  - a Rust file that discover's TOML reader (`scripts/lib/toml-lite.mjs`) cannot parse. Discover never runs cargo; it reads the files as text, and phase 5 checks that reading against Cargo ("Cargo check").
- Workspace members: discover expands `[workspace].members` minus `exclude`, and adds the root package. A pattern uses the glob syntax that Cargo uses: `*`, `?` and a `[...]` class (`[!...]` negates, `a-b` is a range) stay in one path component. `**` is a whole path component that crosses components: `crates/**/foo` and `**/foo` also match zero directories (`crates/foo`, `foo`), and a trailing `crates/**` matches every directory below `crates`, not `crates` itself. Cargo stops when a matched directory has no `Cargo.toml`, so a trailing `crates/**` also stops on each crate's `src/`; discover skips such a directory, and the Cargo check below exits 3 on it. A pattern such as `crates/**foo` stops the run, as it stops cargo. Cargo also adds each path dependency inside the repo of a member to the workspace, unless `exclude` covers it; discover follows these too, also through a dev-dependency, a target-specific table, an inherited `[workspace.dependencies]` entry and another implicit member (runs of `cargo metadata`, cargo 1.100.1). A path dependency that is no member (in a single package, or reached only through an excluded crate) is read for the stops above, not added as a member. It records per member the name, a lib target that `cargo test --doc` can test (crate type `lib`, `rlib` or `proc-macro`; no `crate-type` means `lib`), `autotests`, `[features]`, `[[test]]` targets with `harness = false`, the edition and `rust-version`. Inherited values (`{ workspace = true }`) are resolved.
- Discover also searches the text of every `*.rs` file, without line comments; it parses no Rust. It records the files that hold a test attribute (`#[test]`, `#[tokio::test]`) and a `cfg` or `cfg_attr` attribute that names `target_os`, `target_family`, `target_arch`, `unix` or `windows`, anywhere in the same file (`platform_tests`); the files with `#![feature(...)]`, or `#![cfg_attr(...)]` whose condition names a Cargo feature and that turns on `feature(...)` (`nightly_features`); and the Markdown files that rustdoc compiles (`doc_markdown`, see "Tests").
- Discover records `lint` (`clippy`), `tests` (`nextest`) and `workspace` in `discovery.facts`, and the Rust facts in `discovery.facts.rust`.
- Rust beside TypeScript or Python is polyglot and stops, also as a Declared stack (any two of `typescript`, `python` and `rust`).
- An empty repo with a Declared stack of `rust` gets the Rust CI as a dormant stack. The Classifier's `requires` rule keeps the `code` flag off while no `Cargo.toml` exists, and the `deps` flag off while no `Cargo.lock` exists. As in the other shapes, it forces a flag off only when the base of the comparison lacks the file too (`requires_base`), so a pull request that removes `Cargo.toml` or `Cargo.lock` from an active stack keeps the flag on and gets a `::warning`.
- A re-run keeps the recorded stack and never switches it, also in a repo that is still empty, and also with `--declared rust`. A repo recorded as `docs-repo` that now holds Rust keeps docs-repo, with the `needs_review` decisions `unchecked_code` and `stack_migration`. A repo recorded as `python` or `typescript` that now holds Rust stops, and so does a recorded `rust` stack whose code is gone. This version does not switch an existing setup to another stack (issue 14 in chapati23/skills).

## Cargo check

Discover reads `Cargo.toml`, `Cargo.lock` and the cargo config with its own TOML reader and its own copy of Cargo's rules (`scripts/lib/rust-facts.mjs`); it never runs cargo. So its facts can differ from what Cargo builds. Phase 5 checks that reading against Cargo after `mise install`:

```
node <skill>/scripts/rust-cargo-check.mjs --discovery <state>/discovery.json
```

- It runs `mise exec -- cargo metadata --no-deps --format-version 1` at the repo root, so cargo comes from the toolchain that the tasks use. It compares the set of member directories and, per member, a lib target that `cargo test --doc` can test, `autotests`, the edition (no edition is 2015, as Cargo reads it) and `rust-version`, and the floor that render used.
- `autotests` shows in the metadata only through the test targets. The check reports a member whose `autotests` fact is true while a `tests/*.rs` (or `tests/<dir>/main.rs`) file has no test target, neither at its path nor under its name (Cargo drops an inferred test whose name a `[[test]]` table already has, and keeps `autotests` on). It cannot see the other direction: a fact that is false while Cargo discovers the files looks like a `[[test]]` table for each file.
- `cargo metadata --no-deps` reads manifests only (runs of cargo 1.100.1): with an unreachable proxy and an empty `CARGO_HOME` it needed no network, it made no call to `RUSTC`, it ran no build script and no test, and it wrote no `Cargo.lock` and no `target/`. It honours `.cargo/config.toml` (`build.target-dir` there changes its `target_directory`).
- Exit 0: every fact agrees, and one line says how many members it compared. A stack other than `rust`, or a dormant Rust stack (no root `Cargo.toml`), also exits 0, with a line that says nothing was compared.
- Exit 1: a fact differs. Each difference prints as `<member>: <field>: discover <value>, cargo <value>`. The generated CI may then miss a crate, a doc test or the canary tests. Stop and report the output as a defect of this skill; do not edit the generated files to match.
- Exit 2: mise or cargo cannot start (a missing tool, as for the other phase-5 commands). Stop and report the missing tool.
- Exit 3: Cargo does not load the manifest; the line holds Cargo's message. Stop and report that message. A manifest that Cargo rejects after discover accepted it is a defect of this skill, as for exit 1.
- Known reader limit that the check catches: discover's file scan skips every `vendor/` and `target/` directory, so a member below one is missing from the facts (a run of cargo 1.100.1 with `members = ["vendor/*"]`).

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

Floor: the pinned Rust must be at least the newest `rust-version` of the members and the floor of the newest edition (2024 needs 1.85). Only the value that a member sets or inherits counts: a `[workspace.package]` `rust-version` or `edition` that no member inherits does not raise the floor (`cargo metadata` reports `rust_version` null for such a member). Render stops with exit 3 (precondition not met) and writes no repo file when the newest Rust that the 14-day rule admits is below it (references/generate.md says what to do); discover stops when an exact channel in `rust-toolchain.toml` is below it (an `X.Y` channel counts by major and minor). CI and the Gate build with the pinned Rust only, so the MSRV (`rust-version`) is not checked: render adds the `needs_review` decision `rust_version`.

mise installs Rust with rustup. `mise.lock` records the Rust version and its options (`components`, `profile`) and no checksum. rustup's security page says that it "performs all downloads over HTTPS, but does not yet validate signatures of downloads". cargo-nextest and cargo-deny come from the aqua backend, so `mise.lock` holds a sha256 checksum and a URL per platform for each. This pin of Rust is weaker than the uv pin of the Python shape.

The bootstrap `.gitignore` lists `target/`. An existing `.gitignore` without `target/` (or `/target`) gets the `needs_review` decision `.gitignore` in a Rust repo. The Classifier sets `code` for `target/` paths.

## Cache

CI caches `~/.local/share/mise` and the Cargo download caches `~/.cargo/registry/index`, `~/.cargo/registry/cache` and `~/.cargo/git/db` with `actions/cache`. The key hashes `mise.toml`, `mise.lock`, `Cargo.lock` and `rust-toolchain.toml`. Every job restores the cache. Only `lint` (private layout: `check`) saves it, and only on a push to the default branch. The Rust shape has no prune step.

This version does not cache `target/`. So each job that compiles (lint and test, or `check`) builds every dependency again. It does not use `Swatinem/rust-cache`: by default its post step saves the cache in each job that uses it, which breaks the rule of one saving job.

The cache holds no rustup toolchain (`~/.rustup`). mise records an installed Rust as a link from its install directory to the cargo bin directory, which also exists on a hosted runner from its preinstalled rustup, so a restored `~/.local/share/mise` can name a Rust that rustup does not have. The core rust plugin of mise checks for that: `mise install` treats Rust as installed only when `rustup component list --installed --toolchain X` succeeds and lists every requested component and the components of the profile; otherwise it runs `rustup toolchain install` again. Render requires mise 2026.10.13 or later for a Rust repo, the first release with both checks. This is proven by reading the mise source (`is_install_satisfied` in `src/plugins/core/rust.rs`, and `mise install` calls it), not by a run on GitHub Actions. A live run must show that a job after a cache hit installs the toolchain with clippy and rustfmt.

The cache paths assume that `CARGO_HOME` is `~/.cargo` on the runner. That is not proven: when mise or the runner image moves `CARGO_HOME`, the cache misses without an error.

## Tests

- nextest runs the tests with a config file that ci-setup owns: `.github/ci/nextest.toml`, passed with `--config-file`. nextest then does not read the repo's `.config/nextest.toml` (its setup scripts, test groups, timeouts, retries and profiles do not apply; render adds the `needs_review` decision `nextest_config` when that file exists). The `ci-setup` profile sets `fail-fast = false`, and writes JUnit to `target/nextest/ci-setup/junit.xml` under the workspace root (`[store] dir`), also when `build.target-dir` moves the build output. The tasks copy that file to `reports/`.
- The test tasks run from the repo root, mise's default task directory, because nextest resolves `--config-file` against the current directory.
- `test` runs every test outside the test targets (`not kind(test)`): unit tests in the lib and bin targets. `test-integration` runs the test targets (`kind(test)`): `tests/*.rs` and `[[test]]`. The two reports do not overlap.
- Both tasks pass `--no-tests=pass`, so a repo with no tests yet passes. nextest still writes a JUnit report with `tests="0"`. Phase 6 seeds with `--require-reports`, so a repo with no tests reaches the zero-test question (references/baseline-gate.md).
- Each test task first removes the nextest report and its copy under `reports/`. A failed build or test listing then leaves no old report for `test-baseline` in the local Gate. When the copy to `reports/` fails, the task fails too (exit 1 after passing tests; a failing run keeps nextest's exit code), so the seed never counts only part of the suite.
- Tests behind a platform `cfg`: CI runs on `x86_64-unknown-linux-gnu`, and phase 6 seeds `min_tests` and `max_skipped` on the operator's machine. On macOS or Windows the seed can count tests that the Linux runner does not build, or run tests that the Linux runner skips (`cfg_attr(target_os = ..., ignore)`), and the Setup PR then fails `test-baseline`. Render adds the `needs_review` decision `platform_tests` with the files that discover found: seed the baseline on Linux, or set `min_tests` and `max_skipped` by hand to the executed and skipped counts of a Linux run (references/baseline-gate.md). The search is a text match in one file; a gate in another file (for example `#[cfg(unix)] mod tests;` in a parent module) is not found.
- An `#[ignore]` test is written as a skipped test case (`report-skipped = "ignored"`), so `test-baseline` counts it under `max_skipped`.
- Doc tests: the `test` task runs `cargo test --doc` when at least one member has a lib target of the crate type `lib`, `rlib` or `proc-macro`, because `cargo test --doc` fails with exit 101 when no package has one. A lib target with only `cdylib`, `staticlib` or `dylib` does not count. Doc tests write no JUnit report: `test-baseline` does not count them and does not notice when they are deleted (`needs_review` decision `doc_tests`). A repo whose only tests are doc tests reaches the zero-test question of phase 6; references/baseline-gate.md says how to seed it. After you add a lib target to a repo without one, add the doc-test command to the `test` task by hand; the decision text gives it.
- Markdown that rustdoc compiles: `#![doc = include_str!("../README.md")]`, `#[doc = include_str!(...)]` or a `doc = include_str!(...)` inside `cfg_attr`, with a path (a plain or raw string literal) relative to the file or `concat!(env!("CARGO_MANIFEST_DIR"), "/...")`, and `*.md` files under `src/` of a member other than the root (the root `src/**` is code already). Their code blocks are doc tests, and a missing included file breaks the build. Render adds each such file that exists to the `code` patterns of the seeded `.github/ci/classify.json` (decision `doc_markdown`), so a pull request that changes only that file runs the code jobs. A fixture row of `.github/ci/classify.fixtures.json` that expects no `code` flag for such a file loses that path, and render drops a row with no path left, so the seeded fixtures still pass. Limit: render lists the files that exist at setup time, and it never changes an existing `classify.json`. After a crate includes another file, add its path to the `code` list under `flags` in `classify.json` by hand. A re-run keeps the file, tests each Markdown file that rustdoc compiles with the Classifier's own matcher, and makes `doc_markdown` a `needs_review` decision that names each file without the `code` flag and the exact pattern to add.
- A `[[test]]` target with `harness = false` must answer libtest's `--list --format terse`. A binary that does not answer it fails `test-integration` with exit 104 ("creating test list failed"). Render adds the `needs_review` decision `custom_harness`. A harness that implements the list protocol, such as libtest-mimic, can work (not tested).

## Supply chain

- Dependabot gets a `cargo` entry with `cooldown: {default-days: 7}`, with all updates in one group. Dependabot does not list `cargo` among the ecosystems that take `dependency-type` in a group, so the entry groups by pattern. A repo with a Renovate config gets no `.github/dependabot.yml`.
- The audit runs only `cargo deny check advisories` against the RustSec advisory database, which cargo-deny downloads on each run. A failure to fetch the database fails the task; the owner can only re-run it. With the cargo-deny defaults, every vulnerability and notice advisory fails the task, and so does an unmaintained or unsound advisory on a direct dependency of a workspace crate (the cargo-deny documentation: `unmaintained` and `unsound` default to `workspace`; a run of cargo-deny 0.22.2 failed on `ansi_term` as a direct dependency and passed with it as a transitive one). A yanked crate only warns.
- `--exclude-dev` leaves out the dev-dependencies, also when a deny config sets `[graph] exclude-dev = false`. Other `[graph]` keys of a repo config (`targets`, `exclude`) can narrow the audit (not tested).
- Render seeds `deny.toml` with only an empty `[advisories] ignore` list, unless the repo has a cargo-deny config: `deny.toml`, `.deny.toml`, `.cargo/deny.toml` or `.config/deny.toml`. cargo-deny finds each of these without `--config`. A kept config gets the `needs_review` decision `deny_config`: the bans, licenses and sources sections are not checked. Without any config, cargo-deny runs on its defaults. On a re-run, a deny config that `seeded_files` of `.github/ci-setup.json` lists is the seed of the first run, not the repo's own config: it gets no `deny_config` review.
- To accept one advisory, add `{ id = "RUSTSEC-...", reason = "..." }` to the `ignore` list of `[advisories]` in the deny config. The entry also accepts an unmaintained or unsound advisory (a run of cargo-deny 0.22.2 passed with `RUSTSEC-2021-0139` in the list). `deny.toml` and the other deny configs are protected paths, so the owner reviews that change.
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
- `deny_config`, `other_audit_configs`, `nextest_config`, `custom_harness`, `native_deps`, `git_dependencies`, `platform_tests`: see above.
- `nightly_features`: a source file has a crate-level feature attribute. The pinned stable Rust rejects it (E0554, a run of Rust 1.100.1: `#![feature(test)]` in a bench fails `cargo clippy --all-targets`, and so does `#![cfg_attr(feature = "x", feature(...))]` under `--all-features`). `#![cfg_attr(docsrs, feature(...))]` does not count: CI does not set `docsrs`.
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
