# Craft floor

Load this after direction is settled; build without announcing it. A pinned brief or committed visual world overrides anything here except a ban. When the design hook is active, act on its mechanical findings instead of re-auditing them.

## Verify

Check these together in each batched look at the render (web: `.agents/skills/impeccable/scripts/impeccable shot <page or url>`). When the app cannot run, start with committed visual-regression goldens or screenshot fixtures; verify target and freshness against current tokens, CSS, components, or assets, resolve conflicts, and compare theme/variant captures.

- **Contrast:** body/placeholder ≥4.5:1, large text ≥3:1. On colored surfaces, tint secondary text from that hue or foreground; never gray.
- **Depth:** shadows carry an offset and soft blur; zero-offset colored halos are decoration.
- **Spacing:** tight groups, generous separation, more space above a heading than below it. Check computed values.
- **Type:** body measure 65-75ch, display max 6rem, tracking floor -0.04em, balanced headings, clear scale/weight steps. Test real copy at every breakpoint and fix overflow.
- **Motion:** one authored moment, not scattered effects or identical section fades. Exponential ease-out from a visible default. Reach past transform/opacity: blur, backdrop-filter, clip-path, mask, and shadow belong when smooth.
- **States:** hover, disabled, loading, error, empty, plus real content, working controls, responsive layout, keyboard focus.
- **Browser surfaces:** theme text selection, caret, scrollbars, focus rings, underline offset, and tabular numerals from the palette instead of shipping browser defaults.
- **Copy:** the product's own language; controls name their action; errors name problem and recovery. Ask before replacing factual copy or adding claims.
- **Coverage:** every brief requirement present and findable within seconds.

## Refuse

Category defaults, not bans (except where marked ban): the brief can earn them; unchosen, rewrite the element.

Page scaffolds:

- Same-size icon+heading+text card grids as page structure; nested cards are always wrong.
- Hero-metric template: big number, small label, supporting stats, accent.
- Kicker or eyebrow above a heading (ban: no brief earns it back; delete the label).
- Section numbers (01 / 02 / 03) unless sequence carries needed information.
- Modals for tasks needing neither interruption nor protected focus.

Surface habits:

- Gradient text (use weight or size).
- Glass and blur as decoration rather than a specific effect.
- A bar down one side of a rounded box (one-sided border, inset shadow, or pseudo-element), any color or state. Use a full border, tint, or leading icon/label.
- Hard offset shadows (`box-shadow: 4px 4px 0`) outside a genuinely neobrutalist world.
- Sparklines, progress rings, and soft-shadowed rounded rectangles standing in for content.
- Monospace as a "technical" costume rather than for code, data, or measurement.
- System display faces (Impact, Arial Black, platform sans) as an own-world display voice. Source and self-host a matching face (Google: `.agents/skills/impeccable/scripts/impeccable font-fetch <Family>`); closest installed font is a failure.
- Unicode glyphs or emoji standing in for icons. Draw icons from a real library or authored SVG in one consistent stroke and weight.
- Geometric masks (circle, polygon, radial-gradient cutout) approximating an organic photographic contour; derive an alpha matte or produce a cut-out asset.
- Loaded symbols as ornament (ban): emblems tied to militarism, supremacy, or hate movements (e.g. Rising Sun rays, Confederate battle flag, Nazi-era insignia or stylised variants); reach for neutral forms instead. Factual documentation stays as is.
- Light or dark picked by category instead of the physical use scene (who, where, ambient light).

- Tracking stops at -0.04em (-0.02 to -0.03em usually reads better).
- Declare elevation once: border or shadow (no 1px border under a wide soft shadow). Card radii 12-16px; pills for small controls.
- Real illustration or none. No sketch-style SVG scenes, `loose-sketch`/`doodle` classes, or `feTurbulence` grain. Crisp geometric vector shapes, diagrams, animated linework, and shaders stay allowed; shaded, perspectived, or figure-bearing illustrations are pictures, not geometry.
- Backgrounds are surfaces textured only from the subject's world; `repeating-linear-gradient` stripes and two-axis grids need an actual canvas, map, blueprint, or measuring tool under them.
- Claims and configuration come from supplied truth; label illustrative values honestly. Naming a concept and then ironizing it is not a claim.

The floor holds mechanics, not direction. With every check green, spend the page on the committed world; when torn between refined and committed, commit.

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
