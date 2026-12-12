# OpenClaw tool mapping

The skill entry owns the workflow and completion contract.

- Dispatch the reviewer with `sessions_spawn`, `context: "isolated"` and
  `collect: true`, so it starts with no inherited conversation and returns its
  report to this turn. Leave `visible` unset: a review worker is a hidden
  helper, not a session the user steers. Pass only the **review worker** role,
  the skill path, and the review packet in `task`; give it a `label`.
- When `agents_wait` is not available or the spawn refuses `collect`, spawn
  the same isolated hidden worker without `collect` and end the turn with
  `sessions_yield`; its completion event returns the report.
- Select the model under the current model policy and set `model` only when that
  policy requires it. A model override does not establish available tools; the
  child inherits this session's tool ceiling.
- For a collector, keep the returned run id and wait for it explicitly with
  `agents_wait` (`ids: [<run id>]`, `awaitResults: true`). Collector children
  send no completion event, so do not end a collector's wait with
  `sessions_yield`. Do not poll `subagents` in either mode.
- The OpenClaw `browser` tool refuses `file://` URLs. Supply a loopback URL
  (`http://127.0.0.1:<port>/…`) or another reachable target in the packet, and
  keep that server running until the report is collected, then stop it.
- An unreachable target or source mid-review follows the entry's "Inspect"
  section; a server kept alive until collection makes that rare.
- If `sessions_spawn` is unavailable or refused, report independent coverage as
  incomplete under the skill entry's rule; do not substitute a different
  service. See the
  [subagent tool reference](https://docs.openclaw.ai/tools/subagents/tool-reference).
