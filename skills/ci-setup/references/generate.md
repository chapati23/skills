# Phase 4: Generate

This file holds the steps of SKILL.md phase 4 ("4. Generate").

1. Copy only the paths that render wrote (`written` in the report):
   ```
   jq -r '.written[]' <report> | rsync -a --files-from=- <state>/render/ ./
   ```
2. A decision with key `.gitignore` names the entries that the existing
   `.gitignore` lacks. Append them to `.gitignore`. Then trust the mise
   config, because mise refuses to run in a clone whose config it does not
   trust ("Config files ... are not trusted") and every later mise call would
   stop the run. Read `mise.toml` first: render wrote it, or kept the repo's
   own file, and a mise config can run code through tasks and hooks. Run
   `mise trust` in the clone root only after that read. Do not trust a config
   you have not read. Then compare `mise --version` with `min_version` in
   `mise.toml`: render sets it to the mise release that `versions.mjs` chose,
   and an older local mise refuses every later mise call ("mise version ... is
   required"). Upgrade mise the way it was installed (for example
   `brew upgrade mise`); `mise self-update` is off in package-manager installs.
3. When the report has `dormant_stack: true` (an empty repo with a Declared
   stack: no `package.json` or `pyproject.toml` yet), `dev_dependencies` is
   empty. Install nothing and create no `package.json` or `pyproject.toml`:
   the Classifier keeps the stack jobs off until the user adds the stack files,
   and a manifest made here would turn them on for a repo with no code. The
   report lists the dev tools that the user adds with the manifest, with the
   versions from `versions.json`, under `dormant_dev_tools`; phase 10 reports them.
   Otherwise, when `dev_dependencies` is not empty, add each entry as an exact
   devDependency with the detected package manager. List the entries with
   `jq -r '.dev_dependencies[] | "\(.name)@\(.version)"' <report>`
   (Python: `jq -r '.dev_dependencies[] | "\(.name)==\(.version)"' <report>`).
   ```
   mise exec -- pnpm add --save-dev --save-exact <name>@<version> ...
   mise exec -- npm install --save-dev --save-exact <name>@<version> ...
   mise exec -- uv add --dev <name>==<version> ...
   ```
   Use the first line for pnpm, the second for npm and the third for a Python
   repo. `uv add --dev` adds each tool to the `dev` dependency group of
   `pyproject.toml` and updates `uv.lock`. The frozen or locked install in CI
   needs the updated manifest and lockfile. For a Python repo, render chose
   each version for the lower bound of `requires-python`; a `needs_review`
   decision `dev_dependency_python` names each tool whose version it could not
   check, and `uv add` can fail for such a tool.
4. Write `mise.lock` for the CI platform and the local platform (for example
   `macos-arm64`). It pins the exact release and checksum of each tool.
   ```
   mise lock --platform linux-x64,<local platform>
   ```
   The seeded `mise.toml` sets `lockfile = true`. So when step 3 ran
   `mise exec`, mise already installed the tools and wrote `mise.lock` and
   the sidecars below, with an entry for every platform that mise knows. This
   step then rewrites `mise.lock` and keeps those entries. The committed
   `mise.lock` then covers all of them, not only the two platforms that the
   command names. On 2026-12-14 that was `linux-arm64`, `linux-arm64-musl`,
   `linux-x64`, `linux-x64-musl`, `macos-arm64`, `macos-x64` and
   `windows-x64`. When step 3 ran nothing (a dormant stack, or no dev
   dependencies), this step writes the first `mise.lock`; which platforms it
   then holds was not checked live. CI reads the `linux-x64` entry.
   For each npm tool (`npm:markdownlint-cli2` in every repo) `mise lock` also
   writes a sidecar lockfile under `.mise/locks/<tool>/<version>/`. CI runs
   `mise install --locked`, which fails without it ("dependency sidecar ...: No
   such file or directory"). Commit `.mise/locks/` with `mise.lock` and never
   add it to `.gitignore`. When the repo already ignores it
   (`git check-ignore -q .mise/locks/x` exits 0), the commit would skip the
   sidecars silently: stop and report the ignore rule; the user decides.
5. Lockfile mode (the default): download the v0.4.1 release asset, check it,
   install that same file as the extension, and write the workflow lockfile.
   Stop when a check fails.
   ```
   gh release download v0.4.1 -R github/gh-actions-lock -p <asset> -O <state>/gh-actions-lock.asset --clobber
   gh attestation verify <state>/gh-actions-lock.asset --repo github/gh-actions-lock
   shasum -a 256 <state>/gh-actions-lock.asset
   ```
   `<asset>` is the release asset of the local platform. The asset names
   differ from mise's platform names: mise `macos-arm64` is `darwin-arm64`,
   `macos-x64` is `darwin-amd64`, `linux-x64` is `linux-amd64` and
   `linux-arm64` is `linux-arm64`. Only `darwin-arm64` ran live. For
   `linux-amd64` the sha256 must also equal `LOCK_EXTENSION_SHA256` in
   `scripts/lib/constants.mjs`, the digest that CI checks.

   Then check for an existing install before you write anything. When
   `gh extension list` already shows `actions-lock`, compare `shasum -a 256`
   of `${XDG_DATA_HOME:-$HOME/.local/share}/gh/extensions/gh-actions-lock/gh-actions-lock`
   with the asset's sha256. Equal: skip the install. Different: stop and
   report it, and never remove or overwrite an extension that this run did
   not install. With no existing install:
   ```
   mkdir -p <ext>
   install -m 0755 <state>/gh-actions-lock.asset <ext>/gh-actions-lock
   cd <ext> && gh extension install . && cd -
   ```
   Then run `gh actions-lock`. `<ext>` is
   `${XDG_DATA_HOME:-$HOME/.local/share}/ci-setup/gh-actions-lock-v0.4.1/gh-actions-lock`;
   `gh extension install .` links it, so `gh actions-lock` runs the checked
   file itself. The extension and `<ext>` stay installed after the run on
   purpose: the local Gate runs `gh actions-lock --verify` on every later
   `mise run check`. Name both in the report. Do not use
   `gh extension install --pin` here: it checks no
   signature, and on macOS it signs the installed copy ad hoc, so that copy has
   another sha256 and no attestation (seen on 2026-11-26). CI installs with
   `--pin` on linux-x64 and checks the sha256 against `LOCK_EXTENSION_SHA256`
   after each install.
   SHA mode (`render --pinning sha`) writes inline SHA pins and needs no
   lockfile. Use it only as the fallback in `references/security.md`.
