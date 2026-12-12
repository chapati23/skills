# Browser verification

Use this procedure when rendered UI or browser behavior changes. A documentation,
metadata, or backend-only edit does not need browser testing merely because the
repository contains UI code. Repository-specific UI checks still apply.

Use an available real-browser tool that can reach the target. Prefer the tool
required by the active browser skill or runtime. Chrome DevTools, the in-app
browser, and an authorized existing Chrome session have different capabilities;
do not assume the same commands work in all of them.

With Chrome DevTools:

1. Use targeted `evaluate_script` checks for the changed behavior.
2. Read error-level console messages after navigation or interactions.
3. Exercise relevant interactions and inspect the resulting state.
4. Save snapshots to a file and search it when a full inline tree is unnecessary.
5. Capture screenshots when visual evidence is required.
6. Run an accessibility or performance audit when relevant to the change or a
   repository gate. Do not run a full audit after every small edit.

With another browser tool, perform equivalent checks using its supported API.
Report the browser and evidence actually used. If Chrome DevTools is unavailable,
say so; another available browser can still provide real verification. If no tool
can verify the target, complete independent checks and report browser coverage as
unverified. Do not ask the user to perform the verification or claim it passed.
