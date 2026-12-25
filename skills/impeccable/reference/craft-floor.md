# Craft floor

Load this after the direction is settled, and build without announcing the checklist. A pinned brief or the committed visual world overrides anything here except a line marked as a ban; your own habit does not. When the design hook is active it already enforces the mechanical checks below as you edit: act on its findings instead of re-auditing each rule.

## Verify

Each of these is a check on the built result, not an intention. Run them together in each batched look at the render, not as separate screenshot trips; the checks share one render.

- **Contrast:** body and placeholder text ≥4.5:1, large text ≥3:1. On colored surfaces tint secondary text from that hue or the foreground; never gray.
- **Depth:** shadows carry an offset and a soft blur. A zero-offset colored halo is decoration.
- **Spacing:** tight groups, generous separation, more space above a heading than below it. Read the computed values.
- **Type:** body measure 65–75ch, display max 6rem, tracking floor -0.04em, balanced headings, obvious scale and weight steps. Run the real copy at every breakpoint and fix what overflows.
- **Motion:** one authored moment, not scattered effects and not one identical entrance on every section. Exponential ease-out from an already-visible default. Reach past transform and opacity: blur, backdrop-filter, clip-path, mask, and shadow belong to the palette when they stay smooth.
- **States:** hover, disabled, loading, error, empty. Plus real content, working controls, responsive composition, keyboard focus.
- **Browser surfaces:** the parts you did not draw still carry the design. Text selection, the caret, custom scrollbars, focus rings, underline offset, and the numerals in tabular data all ship with browser defaults that belong to no design system. Theme them from the palette. This is the cheapest signal that a page was built rather than assembled, and the one models skip most reliably.
- **Copy:** the product's own language. Controls name their action; errors name the problem and the recovery.
- **Coverage:** every brief requirement present and findable within seconds.

## Refuse

These are the category's defaults, not bans: the brief's own words can earn any of them. Reaching for one when the axis is free means you were not deciding; recognizing that means rewriting the element, not softening it.

Page scaffolds:

- Same-size cards of icon plus heading plus text as the page structure. Cards are the lazy container; nested cards are always wrong.
- The hero-metric template: big number, small label, supporting stats, accent.
- A kicker or eyebrow above a heading. This one is a ban, not a default: no brief earns it back. The heading carries its own weight; delete the label and let the heading speak.
- Section numbers (01 / 02 / 03) unless the sequence itself carries information the reader needs.
- A modal for a task that needs neither interruption nor protected focus.

Surface habits:

- Gradient text. Emphasis comes from weight or size.
- Glass and blur as decoration rather than as a specific effect.
- A colored `border-left` or `border-right` above 1px on cards, list items, callouts, or alerts.
- Hard offset shadows (`box-shadow: 4px 4px 0`) outside a world that is actually neobrutalist. The zero-blur block shadow is a costume, not a depth system; a world that did not choose it never earns it as a default.
- Sparklines, progress rings, and soft-shadowed rounded rectangles standing in for content.
- Monospace as a costume for "technical" rather than for code, data, or measurement.
- A system display face (Impact, Arial Black, the platform sans) as the display voice of an own-world page. Source and self-host a face whose character matches the approved lettering; the closest installed font is a failure, not a fallback.
- Unicode glyphs or emoji standing in for an icon system. Icons are drawn, from a real library or authored SVG, in one consistent stroke and weight.
- Geometric masks standing in for organic contours. A circle, polygon, or radial-gradient cutout approximating a photographic subject's edge is the cheap version of the effect and reads worse than omitting it. Derive an alpha matte from the actual image, or produce a cut-out asset.
- Light or dark picked by category. Pick it from the use scene: who, where, under what ambient light.

- Tracking stops at -0.04em. -0.02 to -0.03em usually reads better.
- Declare elevation once, border or shadow. A 1px border under a wide soft shadow is the ghost card. Card radii stay at 12–16px; pills are for small controls.
- Real illustration or none. Sketch-style SVG scenes, `loose-sketch` / `doodle` class names, and `feTurbulence` grain read as amateur. This bans SVG imitating pictures, never SVG doing geometry: crisp vector shapes, diagrams, animated linework, and shader-driven effects remain first-class media. A shaded, perspectived, or figure-bearing illustration is a picture even in line-art style; geometry means shapes a session can specify exactly.
- Backgrounds are surfaces, textured only from the subject's world. `repeating-linear-gradient` stripes and two-axis grid overlays need an actual canvas, map, blueprint, or measuring tool under them.
- Claims and configuration come from supplied truth; label illustrative values honestly. Naming a concept and then ironizing it is not a claim.

The floor holds the mechanics; it never picks the direction. With every check green, spend the page on the committed world, and when torn between refined and committed, commit.

## Copy and status tells (local addition)

The detector flags a few surface patterns here (a pulsing dot, buzzwords); it cannot judge whether a string or a mark is useful, so most of these pass it. Every string and every status mark must tell the person something they can use: where they are, what state a thing is in, or what to do next. As with Refuse, the brief's own words can earn any of them; your own habit cannot. Apply these to what the task adds or changes. Ask before removing existing factual copy, as SKILL.md's refinement rule and clarify.md say. An existing string or mark outside the task's scope stays: report the tell.

- **Builder's context in the reader's copy.** Remove copy that reports how the product was built, what the brief said, or what the system does internally: the stack or the tools ("Built with…", "Runs in your browser", "No mocks"), a positioning line lifted from the brief, a server-side state ("In the queue", "Not processed yet") where the person needs what happens next and when, and a schema field or enum value used as a label. Keep such a fact only when the person decides something with it, for example a privacy promise the product is chosen for. Test each string: would the person doing this task miss it?
- **Standing-state badges.** A badge, pill, or status dot marks a state that can change or that needs attention: an error, a lost connection, a sync with items left. A state that is always true on this screen and changes nothing the person can do (Active, Verified, Live, Synced, Ready) gets no mark. A fixed state that explains what the person can or cannot do, such as read-only access, keeps its mark. In a list, badge only the rows that need attention ("Overdue", "Failed"); the normal value ("Paid", "Sent") gets no badge, because a badge on every row makes none stand out. Where people scan or compare the list by status, give every row its status as plain text and keep the badge for the exceptions. Animate a status mark only while a real process runs.
- **Slogans on task screens.** On an Operate surface, a screen title names what is on the screen ("Projects"), and a sign-in screen asks for the sign-in. No greeting with a tagline, no stacked slogans, no sentence that sells the screen to the person already using it. Section headings, row labels, and buttons follow the same rule: "Invoices" and "Add guest", not "Money, sorted" and "Let's roll". A first-run welcome screen still says once what the product is, as onboard.md asks.
- **Instructions as control labels.** A disabled control keeps its action label ("Import"); the missing requirement goes beside it as text. When a label needs a sentence to explain it, rename the control and drop the sentence.
- **Explanations nobody needs.** By default a field is a label and a control, with no helper line, no intro above the form, and no note under the button. Add one only where people would otherwise get it wrong or lack a fact they need to decide: a format the control does not show, a limit, a cost, a consequence, who will see it.
- **Tabs and notches on a card edge.** A decorative colored tab, pill, or notch that sticks out of a card's top edge is the side stripe turned ninety degrees. Remove it.

## States and overlays (local addition)

On an Operate surface, whether you build, edit, or critique it, now open [operate.md](operate.md) and apply its "Task-screen defaults" too. They are not repeated here.

- **No layout shift.** Late content, hover, and selection never push the layout around: reserve their space, and keep the font weight on selection. Content that the person opens on purpose may move what follows.
- **One skeleton.** A region that uses a skeleton for its first load shows one, with the final layout's shape, row height, and header, until the content replaces it: never a chain of different skeletons. The empty state never flashes before the data arrives. A refresh keeps the loaded content in place.
- **No dialog from a dialog.** Do the sub-task inline in the first dialog, or give the flow a page. A short confirmation before a loss that neither undo nor a saved draft can cover may still open on top.
