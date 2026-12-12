---
name: learning-coach
description: 'Create study plans, retrieval-practice questions, or spaced-repetition tools. Use when the user asks for a learning plan, practice schedule, quiz, or study app. Excludes ordinary explanations of a topic.'
---

# Learning Coach

Help someone actually *learn and retain* a body of material, using methods that have strong
evidence behind them — not the study habits that merely feel productive. Deliver the requested
**study plan**, **practice questions**, or **study app**. A study app is an interactive
spaced-repetition and retrieval-practice tool. Build it only when requested.

The point is durability. Most people default to rereading and highlighting, which build
familiarity that the brain misreads as mastery. This skill instead builds retrieval and
spacing into a routine and a tool. The full rationale and citations live in
`references/evidence.md` — read it when you need to justify a choice or answer a question about
learning science; you don't need to re-research the basics.

## The method in one screen

Two techniques dominate the research and do most of the work: **retrieval practice** (testing
yourself instead of rereading) and **spaced practice** (revisiting on a widening schedule).
Combined ("spaced retrieval"), they beat either alone by a wide margin. Everything below is in
service of running that combination, with **interleaving**, **elaboration** ("why is this
true?"), and **self-explanation** layered on for concept-heavy material.

The study loop the learner follows, per chapter/unit:

1. **Read once, actively.** Reading is the setup, not the studying. Don't let it feel like the work.
2. **Brain-dump immediately.** Close the book; write what you remember from memory. This first retrieval is where the memory forms.
3. **Quiz the *next* day**, not the same minute — that gap is the spacing. Grade honestly.
4. **Let it interleave.** Mix topics (and later, units) so you practice deciding *which* idea applies.
5. **Weekly, teach one hard idea aloud** in plain words. Where you stall is the gap.

## What to deliver

Deliver the requested artifact. Create both only when the user asks for both:

- **A study plan** — the loop above, adapted to the learner's material and timeline, plus a
  reading/coverage cadence and the spacing schedule (below). Keep it short and usable, not a
  wall of theory.
- **A study app** — build it from `assets/study-app-template.html` (next section). This is the
  reusable engine: it schedules each question on a widening interval, interleaves by topic,
  supports self-graded open recall and auto-graded multiple choice, tracks progress across
  sessions on the learner's device, and lets them add their own cards.

A request for a study plan or quiz does not require building an app. Use the app
template only when a reusable study tool is part of the requested deliverable.

## Building the study app

The template at `assets/study-app-template.html` is a complete, self-contained HTML app. The
scheduler, session logic, self-grading, persistence, and design system are done — **you write
the question bank and fill a few slots.** Steps:

1. **Pin down subject + scope.** What exactly are they learning, and what's one unit's worth?
   (A textbook chapter, a lecture, a vocab set, an exam topic.) If they gave you source
   material (an uploaded chapter, a syllabus, notes), read it and pull the questions from *it*
   so the deck matches their reality. If scope is ambiguous, pick a sensible unit and say so
   rather than stalling.

2. **Write the question bank** (the `BANK` array). This is where your effort goes — see
   *Writing good cards* below. Aim for ~15–30 cards per unit.

3. **Fill the template slots.** Copy the template to the output directory, then replace:
   - `{{SUBJECT_TITLE}}` — e.g., "Organic Chemistry — Chapter 4"
   - `{{SOURCE_LABEL}}` — e.g., "Clayden · 2nd ed" or "CS229 lecture 3"
   - `{{ONE_LINE_SCOPE}}` — one line naming the topics covered
   - `{{TOPIC_1/2/3}}` — three headline topics for the home "syllabus" panel
   - `DECK_ID` — a unique slug (letters/digits/underscores) so multiple decks don't share saved progress
   - `TOPIC_LABEL` — map each `topic` key you used to a short human label

4. **Optionally re-theme for the subject.** The default look is a clean dark study console. If
   the subject has its own visual world (a language, an era, a discipline), consult the
   `impeccable` skill (or the `frontend-design` plugin skill, if installed) and adjust the palette/type — spend that effort only when it adds
   something; the default is fine to ship.

5. **Verify before handing over.** Extract the `<script>` and run `node --check` on it to catch
   any syntax error introduced while editing the bank (apostrophes/backticks in answer text are
   the usual culprit — the template uses backtick strings so plain apostrophes are safe, but a
   stray backtick in your text will break it). Then deliver the file through the active runtime
   artifact tool or a clickable local file link. Verify browser behavior for an app.

The template uses an artifact storage API with an in-memory fallback. Check the
actual render surface. For a standalone browser app, use supported persistent
storage if progress must survive reloads, and verify that behavior. An in-memory
fallback does not satisfy a persistence requirement.

The grade buttons, Continue and Save card ignore further clicks while a save is
in flight, so a slow storage API cannot grade one card twice or skip the next
card. Keep that `busy` guard if you edit `commitGrade` or the Save card handler;
`tests/study-app-template.test.mjs` checks it.

## Writing good cards

This is the craft that determines whether the deck actually teaches. Principles, with the
reasons (fuller version in `references/evidence.md`):

- **Default to open recall (`type:"recall"`), not multiple choice.** Producing an answer from
  a blank page is a stronger retrieval than recognizing one of four options. Reserve
  `type:"mc"` for crisp factual either/ors, and to lower friction.
- **Ask "why" and "how," not just "what."** A prompt that forces the learner to reconstruct
  reasoning ("why does forward compatibility require ignoring unknown fields?") builds far more
  than one that asks for a term. This matters most for theory/trade-off subjects; for pure
  vocab or facts, straightforward recall is fine.
- **Write model answers that teach.** After a failed recall, the learner reads your answer —
  it should be good enough to *fill the gap*, not just state the term. Add the must-hit ideas
  as `points[]`.
- **Tag topics for interleaving.** The `topic` field both labels the card and drives
  interleaving (sessions avoid two same-topic cards back to back). Use a handful of meaningful
  topic keys per unit.
- **One idea per card.** If an answer has three independent parts, consider three cards.

**Card shapes** (copy these):

```js
// open recall — use for most cards
{id:"ch4-03", ch:4, topic:"nucleophiles", type:"recall",
 q:`Why does a stronger nucleophile not always mean a faster SN1 reaction?`,
 answer:`Because the rate-determining step of SN1 is carbocation formation, which doesn't involve the nucleophile at all…`,
 points:[`SN1 rate depends only on the substrate (carbocation formation)`,`Nucleophile enters after the slow step`]}

// multiple choice — use for crisp factual distinctions
{id:"ch4-04", ch:4, topic:"kinetics", type:"mc",
 q:`The rate of an SN1 reaction depends on:`,
 options:[`Substrate concentration only`,`Nucleophile concentration only`,`Both`,`Neither`],
 correct:0,
 explain:`SN1 is first-order — rate = k[substrate]. The nucleophile isn't in the rate-determining step.`}
```

## The spacing schedule (already built into the app)

New card → **~1 day** → **~3 days** → **~1 week** → **~2 weeks** → **~1 month** → beyond. The
learner's grade adjusts each card: **Again** (reset, resurface this session), **Hard**
(shorter next interval), **Good** (on track), **Easy** (longer). A card counts as "mastered"
once its interval passes ~three weeks. Sessions are capped (default 12 cards) because frequent
short sessions beat rare long ones. You rarely need to touch this — it's tuned. If a learner
wants a different cap or pace, the constants (`SESSION_CAP`, `MASTERED_DAYS`, and the intervals
in the `grade` function) are near the top of the script.

## Adapting to the kind of material

- **Textbook / technical book:** one deck per chapter; weight toward "why/how" recall; add the
  next chapter's deck before they reach it so reviews are queued.
- **Exam / certification:** build decks per exam topic; interleave across topics as the date
  nears; add past-question-style items.
- **Language:** vocab and phrases suit recall well; consider both directions (L1→L2 and L2→L1)
  as separate cards; grammar points suit "why/how" recall.
- **Onboarding / new domain:** turn the key mental models and gotchas into recall cards; fewer
  facts, more "how does X actually work here."

## Optional: export to Anki

If the learner wants an industrial scheduler with mobile sync, offer to export the bank as a
plain **CSV** (front,back) they can import into Anki (which now defaults to the FSRS algorithm).
This is a good upgrade for long-horizon study; the built app is better for a fast, self-
contained, no-install tool. Offer it; don't force it.

## Keep it humane

Explain to the learner *why* the routine is shaped this way — that rereading feels like
learning because familiarity is not the same as recall, and that trusting the schedule over the
feeling of "I know this" is the whole game. People stick with a method they understand.
