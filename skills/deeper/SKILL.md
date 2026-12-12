---
name: deeper
disable-model-invocation: true
description: Rewrite a task request to the standard a top professional in its field would hold it to, before any work starts. Use when the user asks for a deeper version of a task or invokes /deeper on a draft prompt. Excludes doing the task, critiquing an existing plan, and divergent brainstorming.
metadata:
  short-description: Rewrite a task request at a professional's standard, before work starts
---

# Deeper

Answer this request about the user's task, and act on the answer:

> I want a deeper version of this task, not a bigger one. Before rewriting
> it: (1) say what a top professional in this field would do here that I'm
> not asking for; (2) name the rawest material they would start from instead
> of what has already been digested for me; (3) name the specific methods and
> tools they would use; (4) say what, other than you or me, would show the
> result is right. Then rewrite my prompt to ask for exactly that.

The task is the text passed with `/deeper`. With no text, use the user's
most recent task request. If neither exists, ask for the task and stop.

This skill sits at intake. It changes the request; it does not do the work.
Stop after the rewrite and wait for the user's approval.

## Name the field

State in one line which field the task belongs to and which professional
sets the standard. When a task spans fields, pick the one whose standard
decides whether the result is correct. A token-risk question is judged by
an auditor, not a marketer.

## Answer the four questions

Answer each question in five lines or fewer. Every item must name a concrete
thing: an action, a source, a method, a tool, a dataset, or a check. Reject
generic items such as "write tests", "consult experts", or "be thorough".
Drop any item that does not change the rewritten prompt.

1. **What the professional would do that the user is not asking for.**
   Name the step, comparison, or question the request skips.
2. **The rawest material.** Name the primary source in place of the
   summary: raw logs, chain state, upstream source code, the dataset, the
   specification, the original filing. Check that each source is reachable
   from this session when you can do so with a few read-only calls. Mark
   each source as checked, reachable but not checked, or not reachable.
3. **Methods and tools.** Name the specific technique and the tool that
   runs it, such as a query, a script, a tracer, or a statistical test.
4. **The independent check.** Name what, other than the agent or the user,
   shows the result is right: a reproduction, a test that fails before the
   change, on-chain state at a block, a primary document, a metric, a
   counterparty record. This becomes the acceptance criterion.

## Keep it deeper, not bigger

The rewrite keeps the same deliverable and the same decision it serves.
It may raise the standard of evidence; it may not add new deliverables.
When going deeper on one part makes another part unaffordable, narrow the
task and say what you cut.

## Rewrite the prompt

Write the rewritten prompt so that it stands alone: another session with no
context must be able to run it. It names the raw sources, the methods, the
acceptance check, and anything out of scope.

## Report

Use this shape:

```markdown
**Field:** <field> — judged by <professional>

1. **Not asked for:** …
2. **Rawest material:** … (checked / reachable but not checked / not reachable)
3. **Methods and tools:** …
4. **Independent check:** …

**Changed from the original:** added …; narrowed …; dropped …

**Rewritten prompt:**
<a fenced block the user can copy>

**Acceptance criteria:** <the independent check, stated as pass or fail>
```

Then offer the next step that fits the rewritten task: `research` for a
source question, plan mode for a change, or the matching domain skill. Do
not start it without the user's approval.
