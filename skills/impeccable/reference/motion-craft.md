# Motion craft for components and gestures (local addition)

Read this with [animate.md](animate.md) when the task is a component interaction (a button, popover, tooltip, toast, drawer, or sheet) or a drag or swipe gesture. animate.md decides whether motion has a job and sets the thesis; this file holds the mechanics. Where they differ, animate.md, craft-floor.md and the mode decide. Web only; native targets follow ios.md or android.md.

## Decide by frequency

- Seen a hundred times a day or triggered from the keyboard (a command palette, a shortcut, list navigation): no animation.
- Seen tens of times a day (hover, routine toggles): remove it or keep it very short.
- Occasional (a modal, a drawer, a toast): a standard transition.
- Rare (first run, a completed milestone): room for an authored moment.

## Easing and duration

- Entering or exiting: ease-out. Moving or morphing on screen: ease-in-out, for example `cubic-bezier(0.77, 0, 0.175, 1)`. Hover and color: `ease`. Constant motion such as a progress bar: `linear`.
- Do not use ease-in on interface elements; the slow start reads as lag at the moment the person watches most closely.
- Press feedback 100–160 ms; tooltips and small popovers 125–200 ms; dropdowns 150–250 ms; modals and drawers 200–500 ms. Keep routine component motion under 300 ms.
- A slow, deliberate press (hold to delete) pairs with a fast release.

## Component details

- Show press feedback on pointer-down: a pressable element scales to about 0.97 on `:active`. Run the action on release, and cancel it when the pointer leaves the target.
- Never enter from `scale(0)`. Start near `scale(0.95)` with opacity 0.
- A popover, menu, or tooltip scales from its trigger: set `transform-origin` to the trigger side. A modal stays centered.
- Tooltips wait before the first one opens; while one is open, the next opens at once with no transition.
- Use CSS transitions, not keyframes, for anything triggered rapidly (toasts, toggles): a transition retargets from its current value, a keyframe animation restarts.
- Name the properties in `transition`; do not write `transition: all`.
- Enter and exit along the same path, and exit faster than the entrance.
- Gate hover motion behind `@media (hover: hover) and (pointer: fine)`.
- `@starting-style` animates an element's entry without a mount effect; keep a fallback where support is missing.
- When a crossfade between two states looks like two objects, a blur of about 2px during the change hides the seam. Keep blur small; it is costly in Safari.

## Springs

Use a spring for anything the person can grab or interrupt: drags, sheets, elements that follow the pointer. A spring starts from the current on-screen value and keeps velocity when its target changes; a fixed-duration animation does neither.

- Default to no bounce (critically damped): in Motion, `{ type: 'spring', bounce: 0, duration: 0.4 }` for a spring that starts at rest.
- For a release that hands over velocity, check in the library's documentation that the spring form you use takes an initial velocity; where the duration form does not, set stiffness, damping, and mass.
- Add a little bounce (0.1–0.3) only when the gesture itself carried momentum, such as a flick or a throw. A menu that fades in does not overshoot.
- Animate X and Y with separate springs.
- Under `prefers-reduced-motion`, drop the bounce and the rubber-band travel and replace slides with a cross-fade; animate.md sets the general rule.

## Drag and swipe

- Record the grab offset on pointer-down, capture the pointer (`setPointerCapture`) once the movement threshold below commits to a drag, so a tap on a control inside still clicks, and then track the pointer 1:1 for the whole gesture.
- On touch screens, set `touch-action` for the drag axis only (`pan-y` on a horizontal swipe), so the page still scrolls the other way, and end the drag cleanly on `pointercancel` as well as on release; harden.md covers interrupted gestures.
- Wait for about 10px of movement before committing to a direction. Ignore further touch points once a drag has started.
- Never lock out input during a transition. On an interruption, start from the element's live transform, not from the old target.
- Keep the last few pointer positions with timestamps to compute the release velocity (px/ms from event timestamps; multiply by 1000 for px/s), and pass it to the spring as its initial velocity so the hand-off has no seam.
- Dismiss on velocity as well as distance: a quick flick in the closing direction (about 0.11 px/ms or more) dismisses even when it is short. A flick the other way moves toward the open position.
- Choose the snap point from where the gesture is going, not from the release point: `projected = position + (velocity / 1000) * rate / (1 - rate)`, with velocity in px/s and `rate` about 0.998.
- Past a boundary, resist progressively instead of stopping: `offset = (overshoot * size * 0.55) / (size + 0.55 * Math.abs(overshoot))`.

## Performance notes

- During a drag, set `transform` on the moving element. Updating a CSS variable on a parent recalculates styles for every child.
- A predetermined CSS or Web Animations API animation of a composited property (transform, opacity) keeps running while the main thread is busy; an animation driven from JavaScript frames, or one that changes layout, can drop frames then. Measure before choosing.

## Check the result

Play the motion at a fraction of its speed, or step through it in the browser's animation inspector: look for two states visibly overlapping, a wrong transform origin, and properties that fall out of sync. Test touch gestures with device emulation, and report gesture feel on real hardware as unverified.
