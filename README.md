# skills

Agent skills for Claude Code, Codex and other runtimes that read the `SKILL.md` format. Each skill is a directory under `skills/` with a `SKILL.md` file and, for some skills, scripts, references and tests.

## Skills

- [architecture-diagram](skills/architecture-diagram/SKILL.md): Build an interactive, click-through architecture diagram as one self-contained HTML file, with a companion Markdown description.
- [arkham](skills/arkham/SKILL.md): Query the Arkham Intelligence API for address labels, entities, counterparties, transfers, balances and risk scores.
- [ci-setup](skills/ci-setup/SKILL.md): Build GitHub Actions CI and repository settings for a new GitHub repository, then prove them with a Setup PR and a Canary PR.
- [cmux-message](skills/cmux-message/SKILL.md): Send a message to another agent session in a cmux pane, addressed by the tab title.
- [cmux-workspace](skills/cmux-workspace/SKILL.md): Work inside the current cmux workspace and terminal without disturbing other panes.
- [cointracking](skills/cointracking/SKILL.md): Reconcile CoinTracking books, inspect import health, exports, duplicates and balances, and resolve unmatched deposits and withdrawals.
- [deeper](skills/deeper/SKILL.md): Rewrite a task request to the standard a top professional in the field would hold it to, before work starts.
- [design-me](skills/design-me/SKILL.md): Create and finish explanatory HTML pages and visual reports, with browser verification and an independent design review.
- [design-review](skills/design-review/SKILL.md): Review a rendered explanatory page for comprehension, factual fidelity, visual quality and usability.
- [dune](skills/dune/SKILL.md): Run DuneSQL queries and manage saved queries, visualizations and dashboards through the Dune CLI.
- [evm-token-due-diligence](skills/evm-token-due-diligence/SKILL.md): Run evidence-bounded diligence on one EVM token: privileged controls, liquidity custody, sellability, concentration and fee flows.
- [factory-audit](skills/factory-audit/SKILL.md): Audit a repository for the machine checks that stop a bad change before it reaches the default branch, and rank the next checks to add.
- [find-skills](skills/find-skills/SKILL.md): Help the user discover and install agent skills for a task.
- [fomo-dd](skills/fomo-dd/SKILL.md): Run due diligence on FOMO app tokens, traders and wallets across several chains.
- [impeccable](skills/impeccable/SKILL.md): Design, critique, audit and polish frontend interfaces, from web pages to native screens.
- [ketchup](skills/ketchup/SKILL.md): Catch the user up on a chat since their last message, with a decision brief for each action item.
- [learning-coach](skills/learning-coach/SKILL.md): Create study plans, retrieval-practice questions or spaced-repetition tools.
- [onchain-reconcile](skills/onchain-reconcile/SKILL.md): Cross-check crypto accounting records against on-chain balances and transactions.
- [prune-memory](skills/prune-memory/SKILL.md): Compact a Claude Code project memory store: drop stale entries, merge duplicates, and keep the index under the load caps.
- [show-me](skills/show-me/SKILL.md): Explain the current topic visually with diagrams, code-shape sketches and focused HTML pages.
- [teach](skills/teach/SKILL.md): Teach the user a new skill or concept over several sessions in a teaching workspace.
- [typefully](skills/typefully/SKILL.md): Create, schedule, list, edit and delete Typefully drafts, with media uploads.
- [wait-what](skills/wait-what/SKILL.md): Re-pitch the last message when it did not land.

## Install

Clone the repository:

```bash
git clone https://github.com/chapati23/skills.git ~/code/skills
```

Then use one of these two ways.

### Copy a skill

Copy one skill directory into the skills directory of your runtime, for example:

```bash
mkdir -p ~/.claude/skills
cp -R ~/code/skills/skills/wait-what ~/.claude/skills/
```

Some skills link to each other: `show-me`, `architecture-diagram`, `design-me`, `design-review`, `impeccable` and `teach`. Copy them together. The scripts of `factory-audit` import code from `ci-setup`: copy `ci-setup` with `factory-audit`.

A copy does not update itself. Copy the directory again after you pull.

### Link every skill

The `scripts/link-skills.sh` script of [mento-protocol/agents](https://github.com/mento-protocol/agents) links skills into the assembly directory `~/.agents/skills`. It reads source directories from `~/.agents/skill-sources`, one directory per line, and links every immediate child directory that holds a `SKILL.md`. It also points `~/.claude/skills` and `~/.codex/skills` at the assembly.

1. Add the `skills` directory of your clone to the sources file:

   ```bash
   mkdir -p ~/.agents
   printf '%s\n' ~/code/skills/skills >> ~/.agents/skill-sources
   ```

2. Clone `mento-protocol/agents` and run its link script:

   ```bash
   git clone https://github.com/mento-protocol/agents.git ~/code/agents
   bash ~/code/agents/scripts/link-skills.sh link
   ```

The link script adds its own `skills` directory to the sources file only when that file does not exist yet. To link that library's skills too, also add `~/code/agents/skills` to `~/.agents/skill-sources`.

Run `link-skills.sh check` to see the state of the sources and the assembly. Read that repository's README before the first run: the script changes `~/.claude/skills` and `~/.codex/skills`.

## Checks

Run `npm ci` once. Then run the checks that `AGENTS.md` lists, from the repository root. CI runs them on every pull request and on every push to `main`.

The leak check (`scripts/leak-check.sh`) runs generic rules for private-data shapes. Its private-name rule needs a digest list that this repository does not ship; set `LEAK_CHECK_DIGESTS` to the path of such a file to use the rule. CI runs the generic rules only.

## License

The repository is MIT-licensed; see `LICENSE`. A skill directory that holds its own `LICENSE` file is under that license instead:

- `cmux-workspace` is GPL-3.0-or-later.
- `impeccable` is Apache-2.0; see its `NOTICE.md`.
- `architecture-diagram`, `dune`, `find-skills`, `ketchup`, `teach`, `typefully` and `wait-what` are MIT, with their upstream copyright.
- `skills/impeccable/scripts/modern-screenshot.umd.js` is MIT (Copyright (c) 2021-present wxm); its license is in `skills/impeccable/scripts/modern-screenshot.LICENSE`.

`docs/third-party-skills.md` lists the upstream source of each third-party skill. The repository scripts copied from `mento-protocol/agents` are listed in `scripts/NOTICE.md`.
