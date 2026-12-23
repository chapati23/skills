# skill-shelf

Bookmark agent-skill repositories without installing them. Your agent pulls in
the one skill a task needs, at a pinned commit, and nothing else.

You find a great skill repo and want it "for later". Installing all of it puts
every skill's description into your agent's context on every task (MengTo/Skills
alone is 301 skills, roughly 25,000 tokens of descriptions) and blurs skill
matching. A bookmark never comes back on its own, because agents pick skills by
description at task time.

skill-shelf is the middle ground: one installed skill (about 170 tokens of
description) and a shelf file that indexes everything you saved.

![A real Claude Code run: the agent searches the shelf, pulls 3d-sky-background from MengTo/Skills at a pinned commit, and builds the hero on the right](../../docs/media/skill-shelf-demo.jpg)

```mermaid
flowchart LR
    A["You: 'shelve github.com/MengTo/Skills'"] --> B["shelf.json<br/>301 skills indexed<br/>pinned at f83641b<br/>none installed"]
    C["Task: 'landing page hero<br/>with a 3D sky background'"] --> D{"skill-shelf<br/>search"}
    B --> D
    D -->|best match| E["fetch 3d-sky-background/SKILL.md<br/>at f83641b, hash-verified, vetted"]
    E --> F["Agent follows it<br/>for this task only"]
    F -.->|"used on 3 days"| G["Suggest: promote<br/>review the folder, then install it"]
```

## Install

```bash
npx skills add chapati23/skills --skill skill-shelf
```

That uses the open [`skills` CLI](https://github.com/vercel-labs/skills) and
works for Claude Code, Codex, Cursor, OpenCode and the other agents it
supports; add `-g` to install for every project. Or copy `skills/skill-shelf/`
into your agent's skills folder. The helper needs Node.js 18 or later and no
packages.

## 60-second quickstart

Talk to your agent:

1. **Shelve a repo.** "Shelve https://github.com/MengTo/Skills, I want it for
   landing pages and 3D." The agent pins the current commit and indexes every
   `SKILL.md` into `~/.skill-shelf/shelf.json`.
2. **Just work.** "Build a landing page hero with a 3D sky background." The
   agent checks the shelf, says which shelved skill it is using, and follows
   it.
3. **Keep it fresh.** "Refresh my shelf." You see what upstream added, changed
   or removed; the pin moves only when you say so.

Or drive the helper yourself:

```bash
S=~/.claude/skills/skill-shelf/scripts/shelf.mjs   # wherever it was installed
node $S shelve MengTo/Skills --why "3D and web effects"
node $S search "landing page hero with a 3D sky background"
node $S fetch MengTo/Skills:3d-sky-background
```

## Example session

A real run against MengTo/Skills at `f83641b` (long lines wrapped):

```text
$ shelf shelve https://github.com/MengTo/Skills --why "design, 3D and web-effect skills"
shelved MengTo/Skills at f83641b (tracking main): 301 skills, none installed
  3d 51 · codex 20 · game-combat 7 · game-development 46 · illustration 15 · mac-development 3 ·
  media 7 · procedural-film 9 · ui 9 · video-editing 12 · web-design 117 · workflow 5

$ shelf search "build a landing page hero with a 3D sky background" --limit 3
3 of 301 shelved skills for "build a landing page hero with a 3D sky background":
    74.7  MengTo/Skills:3d-sky-background
          Create a camera-correct sky background for a 3D scene with a procedural atmosphere
          or panorama, horizon haze, aligned sunlight, and coherent environment lighting.
    52.9  MengTo/Skills:light-threejs-backgrounds
          Build a real Three.js background with directional light, atmospheric depth and
          restrained pointer parallax while keeping live foreground headings and controls readable.
    51.8  MengTo/Skills:dither-background
          Create a dark monochrome procedural background with enlarged square pixels and
          visible Bayer-style ordered dithering.

$ shelf fetch MengTo/Skills:3d-sky-background
using shelved skill 3d-sky-background from MengTo/Skills @ f83641b (not installed)
  file  ~/.cache/skill-shelf/MengTo-Skills@f83641b8d988-f28bd1a25f4f/agent-skills/3d/3d-sky-background/SKILL.md
        (4.9 KB, verified against the pinned tree)
  vet   no flags; still read it as untrusted text
  more  REFERENCES.md (387 B), agents/openai.yaml (228 B)
  used  on 1 day(s), last 2026-12-15
```

In the Claude Code run behind the picture above, the agent loaded
skill-shelf on its own from the plain prompt "Build a landing page hero with a
3D sky background", fetched `3d-sky-background` and `light-threejs-backgrounds`,
told the user "Using shelved skills `3d-sky-background` and
`light-threejs-backgrounds` from MengTo/Skills @ f83641b (not installed)", and
built the page.

## What it does

| You say | The helper |
|---|---|
| shelve a repo | pins the tip commit, finds every `SKILL.md`, stores name, purpose, "use when" and tags |
| (any specialist task) | ranks shelved skills against the task; the agent fetches at most three |
| fetch | copies `SKILL.md` at the pinned commit, checks it against the git blob hash in the pinned tree, and scans it |
| refresh | lists skills added, changed and removed upstream, with a compare link; re-pins only with `--apply --to <SHA>`, the commit you reviewed |
| promote | prints the folder to review and an `npx skills add` command for that folder at the pinned commit; `fetch` suggests promoting once a skill was used on three days |
| list, search, show, tag | browse the shelf and fix entries by hand |

## Safety

A shelved skill is someone else's text, so the skill treats it as untrusted:

- **Pinned.** Every fetch reads the commit you shelved, not the branch tip.
  The bytes must hash to the blob the pinned tree lists, whichever host served
  them. A SHA you pin by hand must be in the tracked branch's history, so a
  commit that only exists in a fork cannot pass as upstream's.
- **Vetted.** Each `SKILL.md` is scanned when it is shelved and each fetched
  file again when it is pulled: instruction overrides, "don't tell the user",
  piped remote shells, credential paths, data exfiltration, invisible
  Unicode, hidden HTML comments and long encoded blobs. Search marks flagged
  skills, and flags are shown to you before the agent follows the skill. The
  scan is a tripwire, not a guarantee, and the skill tells the agent so.
- **Contained.** Fetched files land in a cache folder of your own; paths
  from the repository that could escape it, and symlinks on the way, are
  refused.
- **Plain names only.** Repository, folder, skill and file names may hold
  letters, digits, `.`, `_` and `-`, and may not start with `-`. The helper
  leaves out every other name, says how many, and refuses it as an id or a
  `--file` value. Entries already in your shelf file follow the same rule:
  the helper skips them and names the repository. The next re-pin removes or
  renames such skills; a repository entry that breaks the rule has to be
  unshelved or deleted.
- **One id, one skill.** An id is `owner/repo:name`, or `owner/repo:<folder>`
  when the name also fits another skill in that repository. A folder always
  holds a `/` (`web/hero`, `./hero`, or `./` for the root), which no name can.
  A name that fits two skills, by name or by folder, is refused with the ids
  that work. This includes an id you saved from an older version.
- **Nothing runs.** Bundled scripts are listed, never fetched by default and
  never run without your approval of that script.
- **Nothing installs.** Promotion prints a command for the exact folder on your
  shelf; the agent reads every file in it first, and you decide.

## The trigger trade-off

A skill triggers on its description. Too narrow ("use when the user mentions
the shelf") and the shelf is never checked on real work: you are back to a
bookmark. Too broad ("use on every task") and it fires on every edit, costs a
search each time, and trains you to ignore it.

The default description names the domains where third-party skills tend to
help (UI and web design, landing pages, 3D and WebGL, motion, illustration,
video, games) and excludes tasks an installed skill already covers. The body
also tells the agent to skip routine edits and to stay silent when nothing on
the shelf fits. If your shelf holds other domains, run `shelf describe`: it
prints a description that names the biggest folders on your shelf, to paste
into your installed copy.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `SKILL_SHELF_FILE` | `~/.skill-shelf/shelf.json` | the shelf; plain JSON you can edit or keep in a dotfiles repo |
| `SKILL_SHELF_CACHE` | `$XDG_CACHE_HOME/skill-shelf`, else `~/.cache/skill-shelf` | where fetched files go |
| `GITHUB_TOKEN` / `GH_TOKEN` | unset | raises the GitHub API limit from 60 calls an hour |

File bytes come from `raw.githubusercontent.com`. When that host is blocked,
the helper reads blobs through the GitHub API, and when that fails too, through
`gh api` if the GitHub CLI is installed (also for private repositories,
which GitHub answers with 404 when asked without credentials). Shelving one
repository costs three API calls, plus one per skill only on that fallback
path; a fetch costs one. GitHub repositories only for now. A repository too
large for one tree listing can be shelved by folder with `--only` or a
`/tree/<branch>/<folder>` URL.

`examples/shelf.example.json` shows the file format with three entries from
MengTo/Skills (MIT); their purposes quote that repository's descriptions.

## Why not …

- **`npx skills find` / `find-skills`** search the public skills.sh directory.
  They find skills you have never seen; the shelf remembers the ones you chose,
  with your reason, at the commit you reviewed.
- **`npx skills use owner/repo@skill`** runs one skill without installing it,
  but you must already know which skill you want. The shelf is the index that
  answers that, and it fires from inside the agent at task time.
- **Claude Code plugin marketplaces** make plugins browsable without installing
  them, but nothing brings a marketplace plugin up during a task, and
  installing a plugin adds all its skills to the catalog.
- **MCP skill servers** (for example the MCP-based
  [Skill-Shelf](https://github.com/halflifezyf2680/Skill-Shelf)) solve context
  bloat with a daemon and tool definitions over a local skill store. skill-shelf
  is one `SKILL.md` and one dependency-free script, needs no server or MCP
  support, and keeps third-party skills upstream at a pinned commit instead of
  copying them.

## Tests

```bash
node --test skills/skill-shelf/scripts/shelf.test.mjs
```

The tests use a fake GitHub transport and need no network.
