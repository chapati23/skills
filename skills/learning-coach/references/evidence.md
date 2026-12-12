# The evidence base

This is the "why" behind the method. Read it when you need to justify a choice, answer a
learner's question about learning science, or decide a tradeoff (e.g., quiz format). You do
**not** need to re-research this for a normal request — it's settled enough to rely on. Do a
fresh search only if the learner explicitly asks for the latest work or a specific study.

## The one thing to remember

Two techniques dominate every serious review, and they are usually **not** what people
default to:

1. **Retrieval practice** (a.k.a. practice testing) — trying to *produce* an answer from
   memory, rather than re-reading it.
2. **Spaced practice** (a.k.a. distributed practice) — revisiting material on a widening
   schedule instead of massing it into one session.

Dunlosky et al. (2013), the landmark review of 10 study techniques, rated only these two as
**"high utility"** — effective across ages, abilities, materials, and real educational
settings. Hattie & Donoghue's later meta-analysis (≈242 studies, ≈169,000 participants)
independently reached the same top two. This is about as robust as findings in this field get.

**Combining them is the real win.** Pan & Rickard's (2018) meta-analysis found that *spaced
retrieval* — testing yourself on a spaced schedule — beats either technique alone by roughly
**25%**, with the largest gains in long-term retention and in *transfer* to new problems. The
study app is built to deliver exactly this combination.

## Why it works (mechanisms worth being able to explain)

- **Forgetting curve (Ebbinghaus):** memory decays over time without reinforcement. Spacing
  schedules reviews to interrupt that decay right as it starts to bite.
- **Testing effect:** the *effort* of retrieval strengthens the memory trace far more than
  re-exposure. Passive review feels productive but leaves a weaker trace.
- **Desirable difficulty (Bjork):** conditions that make learning feel harder in the moment
  (retrieval, spacing, interleaving) often produce *better* long-term retention. Struggle a
  little on recall is a feature, not a bug.
- **Consolidation:** spacing gives memories time to consolidate between exposures, which is
  part of why spaced retrieval optimizes both encoding *and* consolidation.

## The second tier (use, especially for conceptual material)

Dunlosky rated these **"moderate utility"** — promising, helpful, thinner evidence base:

- **Interleaving:** mix topics/problem types rather than blocking one kind at a time. Forces
  the learner to *choose which idea applies* — half the real skill in any domain. The app
  interleaves by topic tag automatically.
- **Elaborative interrogation:** ask *"why is this true?"* and answer it. Great for building
  a web of connected reasoning.
- **Self-explanation:** explain your own reasoning/steps aloud or on paper. The "teach it in
  plain words" weekly step is this.

These matter *most* for concept- and reasoning-heavy subjects (theory, trade-offs, proofs,
systems). For pure fact/vocabulary recall, the top two carry almost all the weight.

## What to stop doing

Dunlosky rated these **"low utility"** — they feel like studying but don't build durable
memory: **rereading, highlighting/underlining, summarization, keyword mnemonics, and imagery
for text.** The danger is the **fluency illusion**: rereading breeds *familiarity* that the
brain misreads as *mastery*. A large part of learning well is **metacognitive**, and learners
systematically overestimate how well they know something (Carpenter et al., 2022). This is the
core reason to trust an objective schedule and honest self-grading over the feeling of "yeah,
I know this."

## Consequences for how we build

- **Weight the question bank toward open recall, not multiple choice.** Producing an answer
  from blank is a harder, stronger retrieval than recognizing one of four options (the
  *generation effect*). Reserve multiple choice for crisp factual either/ors and for lowering
  friction. This is why the app's recall cards are self-graded and dominate the deck.
- **Ask "why/how," not just "what."** Recall prompts that force reconstruction of reasoning
  beat prompts that ask for a single term.
- **Keep sessions short and frequent.** Spacing benefits come from *distribution*; several
  short sessions beat one long one. The app caps sessions (default 12 cards) on purpose.
- **Expanding intervals.** Front-load reviews, then spread them out as a card is recalled
  successfully. The app's schedule: new → ~1 day → ~3 days → ~1 week → ~2 weeks → ~1 month →
  beyond, with the learner's Again/Hard/Good/Easy grade tuning each card.

## Modern tooling (context)

Dedicated spaced-repetition software automates this. Classic schedulers used the **SM-2**
algorithm (Anki's original); Anki now defaults to **FSRS** (Free Spaced Repetition Scheduler),
a data-driven model that predicts recall probability per card and schedules accordingly.
Learners using such apps have been shown to retain substantially more (often cited as ~2–3×)
than those relying on rereading. The app this skill produces is a lightweight, subject-specific
version of the same idea; for a learner who wants an industrial-strength scheduler and mobile
sync, exporting the deck to **Anki** is a reasonable upgrade (see SKILL.md).

## Key sources

- Dunlosky, Rawson, Marsh, Nathan & Willingham (2013). *Improving Students' Learning With
  Effective Learning Techniques.* Psychological Science in the Public Interest, 14(1).
- Hattie & Donoghue (2021 / Frontiers). *A Meta-Analysis of Ten Learning Techniques.*
- Pan & Rickard (2018). Meta-analysis of spaced retrieval practice.
- Carpenter, Pan & Butler (2022). *The science of effective learning with spacing and
  retrieval practice.* Nature Reviews Psychology.
