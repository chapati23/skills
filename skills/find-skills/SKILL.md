---
name: find-skills
description: Helps users discover and install agent skills when they ask questions like "how do I do X", "find a skill for X", "is there a skill that can...", or express interest in extending capabilities. This skill should be used when the user is looking for functionality that might exist as an installable skill.
---

# Find Skills

Discover and install skills from the open agent skills ecosystem.

## The Skills CLI

`npx skills` is the package manager for the open agent skills ecosystem. Skills
are modular packages that extend agent capabilities with specialized knowledge,
workflows, and tools.

- `npx skills find [query] [--owner <owner>]` — search interactively or by keyword, optionally scoped to a GitHub owner
- `npx skills add <package>` — install a skill from GitHub or another source
- `npx skills check` — check for skill updates
- `npx skills update` — update all installed skills

Browse skills at https://skills.sh/.

## How to help

1. **Identify the need:** the domain, the specific task, and whether it is common
   enough that a skill likely exists.

2. **Check the leaderboard first.** https://skills.sh/ ranks skills by total
   installs, so a well-known option for the domain surfaces without a search.

3. **Search when the leaderboard doesn't cover it:**

   ```bash
   npx skills find [query] [--owner <owner>]
   ```

   Pair the domain with the task — `npx skills find react performance`,
   `npx skills find pr review`, `npx skills find changelog`.

4. **Verify before recommending.** Do not recommend a skill on search results
   alone:
   - **Install count** — prefer 1K+. Be cautious with anything under 100.
   - **Source reputation** — official owners (`vercel-labs`, `anthropics`,
     `microsoft`) are more trustworthy than unknown authors.
   - **GitHub stars** — check the source repository; under 100 stars deserves
     skepticism.

5. **Present** the skill name and what it does, its install count and source, the
   install command, and its skills.sh link.

6. **Install on request:**

   ```bash
   npx skills add <owner/repo@skill> -g -y
   ```

   `-g` installs globally (user-level); `-y` skips confirmation prompts.

## When nothing matches

Say that no existing skill was found, offer to do the task directly with your
general capabilities, and mention that a recurring need can become the user's own
skill via `npx skills init <name>`.
