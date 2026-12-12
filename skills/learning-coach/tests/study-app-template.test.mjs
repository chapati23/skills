// Regression tests for assets/study-app-template.html: a slow save must not
// let a second click grade the same card twice or save the same card twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../assets/study-app-template.html", import.meta.url), "utf8");
const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

// Boot the app script with a stub DOM and a storage API whose writes take 20 ms.
async function boot() {
  const els = {};
  const el = (id) => (els[id] ??= { id, value: "", style: {}, innerHTML: "", disabled: false,
    classList: { add() {}, remove() {} } });
  const ctx = vm.createContext({ setTimeout, console });
  ctx.window = ctx;
  ctx.storage = { get: async () => null, set: () => new Promise((r) => setTimeout(r, 20)) };
  ctx.document = { getElementById: el, querySelectorAll: () => [] };
  vm.runInContext(script, ctx);
  await new Promise((r) => setTimeout(r, 0));
  return { run: (code) => vm.runInContext(code, ctx), el };
}

test("two clicks during a slow save grade the card once and skip no card", async () => {
  const app = await boot();
  app.run('session = ["a", "b", "c"].map((id) => ({ ...BANK[0], id })); pos = 0;');
  await app.run('Promise.all([commitGrade("a", "good"), commitGrade("a", "good")])');
  assert.equal(app.run("pos"), 1);
  assert.equal(app.run("sched.a.reps"), 1);
  assert.equal(app.run("stats.reviews"), 1);
  assert.equal(app.run("sched.b"), undefined);
});

test("two clicks during a slow save add one user card", async () => {
  const app = await boot();
  app.run("renderAdd()");
  app.el("q").value = "Why?";
  app.el("a").value = "Because.";
  const click = app.el("savecard").onclick;
  await Promise.all([click(), click()]);
  assert.equal(app.run("userCards.length"), 1);
});
