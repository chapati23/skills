# Claude Code tool mapping

The skill entry owns the workflow and completion contract.

- Use the supported `Agent` tool with a fresh subagent context, rather than a
  conversation fork or a resumed author session. Supply the **review worker**
  role, skill path, and review packet. Use an available agent type with the
  reading and browser tools needed for the declared coverage.
- Select the model under the current model policy. Do not inherit a prohibited
  child model. Use read-only capabilities where available; browser interaction
  is limited to the supplied safe artifact/scenarios.
- Retain the task handle and collect its completed report with the runtime's
  supported wait/result mechanism. A worker must not delegate another review.
- If a subagent cannot use the browser, provide actual screenshots and the
  separately labelled author checks. Do not assume the parent and worker have
  identical tools or silently upgrade screenshot coverage to browser coverage.
- No global agent installation is required. See the official
  [subagent documentation](https://code.claude.com/docs/en/sub-agents) and
  [skill invocation rules](https://code.claude.com/docs/en/skills).
