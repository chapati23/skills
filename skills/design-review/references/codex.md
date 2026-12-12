# Codex tool mapping

The skill entry owns the workflow and completion contract.

- Use the runtime's native agent tool when available. With `spawn_agent`, select
  `fork_turns: "none"` when that parameter is supported. Pass only the review
  packet, the skill path, and the **review worker** role. Do not use a full-history
  fork or an existing author/research agent as a fresh reviewer.
- Follow the current model policy. Set a model explicitly when that policy
  requires it. A model override does not establish available tools.
- Use the native wait/result mechanism and retain the agent handle until its
  report completes. Use available browser tools for rendering and interaction,
  or image-viewing tools for explicitly limited screenshot coverage.
- A nested Codex CLI may be unavailable. Do not bypass that restriction, launch
  a replacement paid API, or treat the author's own inspection as independent.
- Skill discovery metadata permits implicit invocation; it does not prove
  activation. Verify explicit and natural-language selection in the target
  runtime after installation. See [Build skills](https://learn.chatgpt.com/docs/build-skills).
