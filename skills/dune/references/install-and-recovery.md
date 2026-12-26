# Install & Recovery

> **Prerequisite:** Read the [main skill](../SKILL.md) for authentication, global flags, and key concepts.

This reference covers CLI installation, authentication failure recovery, and version compatibility checks. These steps are only needed when a `dune` command fails.

---

## CLI Not Found Recovery

If the command fails because `dune` is not found on PATH (e.g. "command not found"), **stop and ask the user** to install the Dune CLI (https://github.com/duneanalytics/cli) in a separate terminal. Do not download or run an installer yourself, and do not edit the user's shell profile. Retry the original command once the user confirms the install.

---

## Authentication Failure Recovery

If a command fails with an authentication or authorization error (e.g. 401, "unauthorized", "missing API key"), the user needs to authenticate. **Stop and ask the user** to authenticate in a separate terminal:

1. On https://dune.com, open **Connect > API keys** in the side navigation and create an API key (if they don't have one)
2. Run `dune auth` in their terminal and follow the prompts
3. Come back to the conversation once done

Then retry the original command. If it still fails, inform the user their key appears invalid and ask them to retry. `dune whoami -o json` shows which account the current key belongs to.

Do **not** attempt to handle the API key yourself -- the user must authenticate outside of this session.

---

## Version Compatibility

Skills are written for the Dune CLI version specified by `cli_version` in each skill's frontmatter. Patch versions matter only for a missing command or flag: this skill documents CLI v0.1.24. <!-- local edit -->

**Do NOT check the version proactively.** Only run `dune --version` when a command fails and the error looks like a skill/CLI incompatibility, for example:

- Unknown subcommand or flag (e.g. "unknown command", "unknown flag")
- Unexpected output format (e.g. JSON fields the skill references are missing)
- A command documented in the skill doesn't exist

When you see such an error, run `dune --version`, parse the major.minor, and compare to the skill's `cli_version`:

- **Major version mismatch**: **Stop.** Tell the user the CLI version is incompatible and they must upgrade (or downgrade) it themselves.
- **Minor version mismatch**: **Warn** the user that versions differ and recommend upgrading the CLI or the skill. Continue attempting the task -- minor differences are usually non-breaking.
- **Major and minor match, but the patch version is below v0.1.24 and a command or flag is unknown**: Ask the user to update the CLI themselves. <!-- local addition -->
- **Versions match otherwise**: Not a version problem. Debug the error normally.

---

## See Also

- [Main skill](../SKILL.md) -- Command overview and key concepts
