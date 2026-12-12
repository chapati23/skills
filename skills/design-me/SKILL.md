---
name: design-me
description: 'Create and finish explanatory HTML pages, visual reports, and interactive explanations. Use when the user asks for an HTML page to explain or visualize a topic, or another workflow selects HTML for that purpose. Includes browser verification and independent design review. Excludes inline diagrams, marketing sites, product redesigns, and throwaway prototypes.'
---

# Design me

Deliver a page that helps its reader understand the requested topic. Own the
HTML delivery subtask when another skill calls this one; preserve that caller's
content, destination, and completion requirements. Do not call the caller back.

## 1. Establish the brief

Infer the audience, question, required facts, uncertainty, and intended takeaway
from the request and available source material. Define two or three questions
the page should help the reader answer. Ask only when missing information would
materially change the result. A short task note is enough; no separate brief
file or course workspace is required.

Select a visual form that fits the explanation: comparison, causal flow,
timeline, worked example, or interactive scenario. Keep the main point visible.
Place visuals beside the text they support. Use clearly labelled drill-downs
for supporting detail, while keeping limitations that change the conclusion
beside that conclusion. Start architecture explanations with the broad structure
when the reader needs orientation.

## 2. Build the artifact

Use the project's existing destination, design system, and reusable assets.
Otherwise create a focused local HTML artifact with readable typography and
only the interaction needed for understanding. Do not overwrite unrelated work.
Keep the page useful without explaining its implementation to the reader.

Preserve facts, units, terminology, sources, and uncertainty. Label illustrative
data as illustrative. Check diagram arrows, ordering, scale, and visual emphasis
against the meaning they convey. Controls must update dependent values, labels,
and explanations consistently. Put a text explanation beside complex visuals.

Use specialist guidance only for a relevant subtask. Image generation needs a concrete asset need or an
explicit image-first request. Do not impose marketing layouts, animations, a
fixed palette, a theme framework, or a course setup on an ordinary explainer.

## 3. Verify in a real browser

Apply [browser verification](references/browser-verification.md) using the active
runtime's supported tools. Inspect the whole page at its primary viewport and
a narrow viewport. Exercise relevant controls, links, reset behavior, and
keyboard paths. Check readability, contrast, focus, overflow, non-color cues,
and reduced motion where relevant. Read error-level console output after the
representative interactions. Match checks to the artifact and repository rules.

Inventory the controls the page actually includes. For copy, download, export,
or print, inspect the resulting content against the source and the action's
label. A success message or an intermediate text buffer is not output proof.
Use a safe local paste or saved file; do not publish content to test delivery.
For print, inspect preview or a locally saved PDF without submitting a print job.
Check default state and a restrictive filter or expanded state when present.
Confirm output includes the intended rows, caveats, and units, identifies any
intentional filtering, and does not leave the screen state changed afterward.
Record unavailable output checks as incomplete coverage.

Verify source claims separately. Opening a file is not browser verification;
screenshots alone do not prove working controls or accessibility. If a browser
cannot inspect the target, finish independent work and report that coverage as
incomplete. Do not ask the user to perform the verification.

## 4. Obtain independent design review

Use [design-review](../design-review/SKILL.md) at the complete draft boundary.
Give it the brief, artifact, source references, and verification evidence using
its packet contract. It dispatches one reviewer without the author's conversation.
Do not edit the reviewed snapshot while that pass runs.

Reuse an existing completed pass only when its artifact, dependent assets/data,
brief, scope, and findings disposition match. Do not repeat the pass because
both this skill and its caller mention review. Record the reviewer, target,
coverage, and report. A self-review is not an independent pass.

## 5. Repair and hand off

Check each finding against the artifact and brief. Apply supported in-scope
fixes. Record important declined findings and reasons. Reinspect affected
states and check that repairs preserve previously correct content and behavior.
Repeat independent review for materially changed explanations or interactions,
or unresolved required coverage. Judge materiality by meaning, not edit size:
changed main claims, scenario caveats, recommendations, approval or cost
boundaries, and interaction meaning need a fresh independent pass over the
affected content and states. Supply the current snapshot and neutral scope;
do not supply the author's preferred verdict. Reuse unchanged coverage.
Typo, spacing, and clipping repairs that preserve meaning need focused browser
verification, not a complete repeat review. Record which final states each pass
covers. Do not rerun reviewers to obtain a preferred verdict.

Complete when the artifact works, required browser checks and independent
review cover the delivered state, and no confirmed must-fix issue remains.
Report genuine blockers and incomplete coverage; never call those a full pass.
Do not stop with fixable defects because of an invented time or round cap.
Optional taste changes do not prevent completion when the brief is met.

Return a clickable, verified preview link and a clickable artifact location.
An `open` command may supplement these links, but does not replace them. Verify
the delivered target, and state whether access is local or shared. If interactive
access is limited, provide an accessible screenshot with the artifact and state
the limit. Include preview lifetime or restart instructions when needed. State the
review method, important repairs, and remaining uncertainty briefly. Do not
claim accessibility conformance or measured human comprehension from this pass.

Artifact creation does not itself authorize deployment or external sharing.
Follow the caller's and repository's publication rules. This skill adds no
separate PR or deployment workflow.
