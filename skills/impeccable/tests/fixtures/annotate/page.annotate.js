// Synthetic critique data for tests/fixtures/annotate/page.html. It uses every
// finder and every pin position once, so one build exercises the whole engine.
annotate(({ sel, text, aria, overflowing }) => ({
  title: "Orchard Ledger",
  date: "2026-01-15",
  score: { now: 24, max: 40, was: 19, wasDate: "2026-01-02" },
  header: "header.bar",
  views: {
    default: "overview",
    list: [
      { id: "overview", label: "Overview", hash: "view=overview", click: sel("nav button", { text: /^Overview$/ }) },
      { id: "rows", label: "Rows", hash: "view=rows", click: sel("nav button", { text: /^Rows$/ }) },
    ],
  },
  issues: [
    { id: "1", severity: "P1", title: "Progress has no scale",
      why: "The picking bar shows 62 % of an unnamed total.", fix: "Label the bar with crates picked of crates expected.", cmd: "$impeccable clarify" },
    { id: "2", severity: "P2", title: "Text is cut without a hint",
      why: "Labels and the rows table hide their ends.", fix: "Wrap the label; let the table scroll with a visible edge.", cmd: "$impeccable adapt" },
    { id: "m", severity: "Minor", title: "Minor observations",
      why: "Smaller things worth fixing in the same pass.", cmd: "$impeccable polish" },
  ],
  pins: [
    { issue: "1", label: "1a", views: ["overview"], lift: true, find: aria(/^Picking progress/),
      text: "A thin bar with no number beside it." },
    { issue: "1", label: "1b", views: ["overview"], find: text(/^Status: pending review$/), tight: true, at: "top-right",
      text: "“Pending review” names no reviewer and no date." },
    { issue: "2", label: "2a", views: ["overview"], find: overflowing(".tile .label"),
      text: "The label is cut at 120 px: “Waiting on cold storage…”." },
    { issue: "2", label: "2b", views: ["rows"], find: overflowing(".wide"),
      text: "The table is 1,500 px wide inside a 1,052 px column, with no sign that it scrolls." },
    { issue: "2", label: "2c", views: ["rows"], find: () => document.querySelector("table th:last-child"), at: "top",
      text: "“Notes” is the last column, so it is off screen on most windows." },
    { issue: "m", label: "m1", views: ["*"], find: sel("nav"), at: "left",
      text: "Two views, but no count of what each holds." },
    { issue: "m", label: "m2", views: ["*"], find: sel("header.bar"), at: "inside-right",
      text: "The sticky header holds an Export button that exports only the current view." },
    { issue: "m", label: "m3", views: ["overview"], find: text(/^Nothing in this section is real/),
      text: "A note far below the first screen: clicking its chip scrolls the page." },
  ],
}));
