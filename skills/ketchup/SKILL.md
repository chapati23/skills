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
5. Check each number that you report against its source. Say so when you correct one.

An action item is a decision or a step that only the user can take: a product choice, an approval, an irreversible or production action, or access that you do not have. Include every action item that still waits on the user, also one raised before their last message. Work that you can still do yourself is not an action item. Do not invent a decision to fill the report: a step that the user did not ask for and that the work does not need is an action item only when it is irreversible and waits on the user.

## Write

1. Open with one sentence that gives the number of action items, or says that there are none. If nothing happened, nothing waits on the user and nothing still runs (agents, CI, background commands), say so and stop.
2. Report what happened, the most important result first. For each result, say what it means for the user, and whether it is done, waiting on the user, still running, failed or not checked. Do not call a result done while it waits on the user. Leave out steps that changed nothing.
   When the work already produced a screenshot or video of a visible change, show it here if the chat can display it. Do not make new ones for this report.
3. In one line, name the work that you can still do yourself.
4. Give each action item a brief with these five parts:
   - The decision to make.
   - Why it matters now.
   - The options and the cost of each.
   - Your recommendation, the evidence for it and its risk. Name anything that must happen first and anything that cannot be undone.
   - What happens if the user does not answer.

   When one decision covers several items, such as five PRs that wait for a merge, write the decision and your recommendation once. Then list every item, the riskiest first, with its link, what it changes for the user, the evidence and its risk. When your recommendation for one item differs, say so at that item. Do not replace the list with a count or a link, however long it is.

   If you do not know a part, say so. Do not guess. Link the detail when it exists, but write the brief so that the user can decide without opening it.

Name each PR, branch and agent the way the user knows it: a PR by its number and title, an agent by the task that the user gave it. Do not use a label that you or a subagent made up during the work. Use plain words and short sentences. Leave out commit hashes, file paths, commands and test counts, unless the user needs one to act.
