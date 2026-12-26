# Operate mode depth (and Read notes)

When design SERVES the product: app UIs, admin dashboards, settings panels, data tables, tools, authenticated surfaces, anything where the user is in a task. Mode is per surface, not per project: a tool's landing page is still Persuade; a fashion house's documentation is still Read; a docs index is Read, not Persuade. The essentials live in SKILL.md's modes and [craft-floor.md](craft-floor.md); this file is extended depth, written for Operate surfaces. Read surfaces (docs, guides, long-form) take SKILL.md's Read mode plus this file's typography and consistency rules; their prose measure and navigation matter more than component density.

## The product slop test

Familiarity is often a feature here. The test is whether a category-fluent user can trust the interface immediately or must pause at every subtly-off component.

Product UI's failure mode isn't flatness, it's strangeness without purpose: over-decorated buttons, mismatched form controls, gratuitous motion, display fonts where labels should be, invented affordances for standard tasks. The bar is earned familiarity. The tool should disappear into the task.

## Typography

- **One family is often right.** Product UIs don't need display/body pairing. A well-tuned sans carries headings, buttons, labels, body, data.
- **Fixed rem scale, not fluid.** Clamp-sized headings don't serve product UI. Users view at consistent DPI, and a fluid h1 that shrinks in a sidebar looks worse, not better.
- **Tighter scale ratio.** 1.125–1.2 between steps is typical. More type elements here than on brand surfaces; exaggerated contrast creates noise.
- **Line length still applies for prose** (65–75ch). Data and compact UI can run denser; tables at 120ch+ are fine.

## Color

Product defaults to Restrained. A single surface can earn Committed (a dashboard where one category color carries a report, an onboarding flow with a drenched welcome screen), but Restrained is the floor.

- State-rich semantic vocabulary: hover, focus, active, disabled, selected, loading, error, warning, success, info. Standardize these.
- Accent color used for primary actions, current selection, and state indicators only, not decoration.
- A second neutral layer for sidebars, toolbars, and panels (slightly cooler or warmer than the content surface).

## Layout

- Responsive behavior is structural (collapse sidebar, responsive table, breakpoint-driven columns), not fluid typography.

## Components

Every interactive component has: default, hover, focus, active, disabled, loading, error. Don't ship with half of these.

- Skeleton states for loading, not spinners in the middle of content.
- Empty states that teach the interface, not "nothing here."
- Consistent affordances across the surface. Same button shape. Same form-control vocabulary. Same icon style.
- Overlays escape their container. An absolutely positioned dropdown inside an `overflow: hidden` or `overflow: auto` ancestor gets clipped; reach for `<dialog>`, the popover API, `position: fixed`, or a portal.

## Motion

- 150–250 ms on most transitions. Users are in flow; don't make them wait for choreography.
- Motion conveys state, not decoration. State change, feedback, loading, reveal: nothing else.
- No orchestrated page-load sequences. Product loads into a task; users don't want to watch it load.

## Product constraints

- Decorative motion that doesn't convey state.
- Inconsistent component vocabulary across screens. If the "save" button looks different in two places, one is wrong.
- Display fonts in UI labels, buttons, data.
- Reinventing standard affordances for flavor (custom scrollbars, weird form controls, non-standard modals).
- Heavy color or full-saturation accents on inactive states.
- Modal as first thought. Modals are usually laziness. Exhaust inline / progressive alternatives first.

## Task-screen defaults (local addition)

Read this section with [craft-floor.md](craft-floor.md) before every UI edit on an Operate surface. These are defaults: the brief, the design system in place, or the task can earn an exception. They apply to what the task adds or changes; elsewhere, report what you see.

- **Row targets.** Where opening the item is a list row's main action, the whole row is the target, not a small "View" link at its end. Use one real link or button named after the item, with visible keyboard focus and a cue, such as a chevron, that shows before hover. The row's other controls sit outside that link. A data table keeps its table markup: the link stays in its cell, and its hit area covers the row only where it hides no other control and people can still select text they copy, such as an invoice number.
- **Delete before you show the work.** In the rendered result, take out each thing you added that the task works without: a welcome line, a number tile nobody acts on, filters over a short list, a count, a timestamp, a second copy of a fact the page already shows. Remove its dead code with it. Look again in the next batched check, because the first cut exposes the next one. What the brief requires, states, recovery paths, and accessible names stay.
- **Quiet copy.** Labels, buttons, and column headings use sentence case, not all caps; codes and acronyms keep theirs. Background that only some people want goes in a tooltip or a disclosure, not in a line under each label; it opens by keyboard and touch, and never holds anything the task needs. Separate pieces of metadata with space, alignment, or a second line, not with a middle dot or a pipe; breadcrumbs and running text keep their marks.
- **Icons and logos.** An icon stays when it helps people recognize an action or an object. Choose it by meaning: sparkles name no action. Show a brand or an integration by its real logo beside its name.
- **Sections that do not apply.** Hide a section that cannot apply to this person or item. An empty state offers an action only when this person can take it; no results, a failure, and a missing permission still say so.
- **First screen.** The main content starts within the first screen of a 14-inch laptop (about 1500 × 800 CSS px), and one element leads it. A view has one filled primary button; an open dialog counts as its own view. Each control sits next to what it changes, and controls side by side share one height.
- **Width and boxes.** Use the app's shared page container. A label, heading, or table cell takes the free width before it wraps or truncates; prose keeps its measure. Separate groups with space first, then one divider; no bordered box inside a bordered box.
- **Long content.** An overview leads with the summary and cuts a long list to the first few items with "Show more". A list people work through, or a data table, keeps pagination or virtual scrolling.
- **Views in the URL.** On the web, the selected tab, filters, sort, and page live in the URL, so a reload, the Back button, and a shared link restore the view. Personal or secret values stay out of it.
- **Sibling screens.** Reuse the component the app already has. When your change makes sibling screens differ, change the ones in scope and name the others in your report.
- **Charts.** In a line chart, a data point that no line segment reaches gets a visible marker; otherwise it does not show.

## Product permissions

Product can afford things brand surfaces can't.

- System fonts and familiar sans defaults.
- Standard navigation patterns: top bar + side nav, breadcrumbs, tabs, command palettes.
- Density. Tables with many rows, panels with many labels, dense information when users need it.
- Consistency over surprise. The same visual vocabulary screen to screen is a virtue; delight is saved for moments, not pages.
