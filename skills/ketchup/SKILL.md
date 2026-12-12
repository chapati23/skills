---
name: ketchup
description: Catch the user up on this chat since their last message. Open with the number of action items, report what happened, and give each action item a decision brief. Use only when the user invokes this skill explicitly (`/ketchup` in Claude Code, `$ketchup` in Codex).
disable-model-invocation: true
---

# Ketchup

Report what happened in this chat since the last message that the user wrote before invoking this skill. Task notifications, subagent results and tool output are not user messages. Assume that the user remembers their last message and nothing after it.

## Gather

Keep this turn read-only. Do not start, change or finish work.

1. Collect your own work, the subagent reports and the messages from other agents since that message.
2. Check the current state of each PR, CI run, branch and background agent that this chat touched. Use `gh`, `git` and the task list. Do not rely on what this chat said earlier.
3. When the current state differs from what this chat said, report the current state and the difference.
4. Say which items are still running, and which items you could not check and why.

An action item is a decision or a step that only the user can take: a product choice, an approval, an irreversible or production action, or access that you do not have. Include every action item that still waits on the user, also one raised before their last message. Work that you can still do yourself is not an action item.

## Write

1. Open with one sentence that gives the number of action items, or says that there are none. If nothing happened, nothing waits on the user and nothing still runs (agents, CI, background commands), say so and stop.
2. Report what happened, the most important result first. For each result, say what it means for the user. Leave out steps that changed nothing.
3. In one line, name the work that you can still do yourself.
4. Give each action item a brief with these five parts:
   - The decision to make.
   - Why it matters now.
   - The options and the cost of each.
   - Your recommendation.
   - What happens if the user does not answer.

   If you do not know a part, say so. Do not guess. Link the detail when it exists, but write the brief so that the user can decide without opening it.

Name each PR, branch and agent the way the user knows it: a PR by its number and title, an agent by the task that the user gave it. Do not use a label that you or a subagent made up during the work. Use plain words and short sentences.
