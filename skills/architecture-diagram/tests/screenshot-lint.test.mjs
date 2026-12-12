// End-to-end check of references/screenshot.js (local edit, see
// docs/third-party-skills.md): the filled template exits 0, and the same page
// with two overlapping tiles exits 2. Skips when puppeteer-core or Chrome is
// unavailable (screenshot.js reports that as a run failure, exit 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTemplate, fillTemplate, placeNode, skillDir } from './fill-template.mjs';

const script = path.join(skillDir, 'references', 'screenshot.js');

function shoot(html) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'arch-shot-'));
  try {
    const file = path.join(dir, 'architecture.html');
    writeFileSync(file, html);
    return spawnSync(process.execPath, [script, file, path.join(dir, 'out')], {
      // SIGKILL: a hung driver may ignore SIGTERM. Chrome runs in its own
      // process group and can outlive a killed driver; the deadline is a guard.
      encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', cwd: dir,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const unavailable = r => r.status === 1 && /puppeteer-core not found|No Chrome\/Chromium found/.test(r.stderr);

test('screenshot.js: a clean layout exits 0; overlaps and status errors exit 2', (t) => {
  const clean = fillTemplate(readTemplate());
  const ok = shoot(clean);
  if (unavailable(ok)) { t.skip('puppeteer-core or Chrome unavailable'); return; }
  assert.equal(ok.status, 0, `clean layout:\n${ok.stdout}\n${ok.stderr}`);

  // embed moves onto orch's spot on the mainline.
  const bad = shoot(placeNode(clean, 'embed', 27, 40));
  assert.equal(bad.status, 2, `overlapping layout:\n${bad.stdout}\n${bad.stderr}`);
  assert.match(bad.stdout, /"orch" and "embed" overlap/);

  // Only the per-mode rerun sees this one: embed shows only in the second
  // mode, so the lint at load (first mode) hides it.
  const modeOnly = placeNode(clean, 'embed', 27, 40)
    .replace('data-id="embed"', 'data-id="embed" data-modes="online"');
  const late = shoot(modeOnly);
  assert.equal(late.status, 2, `second-mode overlap:\n${late.stdout}\n${late.stderr}`);
  assert.match(late.stdout, /"orch" and "embed" overlap .*\(mode online, 1480px\)/);

  // 21% apart: clear at 1480px and 390px, overlapping only on the 680px
  // minimum stage beside the side panel (the 1200px probe).
  const tight = shoot(placeNode(clean, 'embed', 47, 38));
  assert.equal(tight.status, 2, `minimum-stage overlap:\n${tight.stdout}\n${tight.stderr}`);
  assert.match(tight.stdout, /"orch" and "embed" overlap .*\(mode offline, 1200px\)/);

  const status = shoot(clean.replace('data-id="orch"', 'data-id="orch" data-status="beta"'));
  assert.equal(status.status, 2, `unknown status:\n${status.stdout}\n${status.stderr}`);
  assert.match(status.stdout, /data-status "beta" is not a known status/);

  const noLegend = shoot(clean.replace('data-id="orch"', 'data-id="orch" data-status="planned"'));
  assert.equal(noLegend.status, 2, `planned without legend:\n${noLegend.stdout}\n${noLegend.stderr}`);
  assert.match(noLegend.stdout, /legend has no data-legend="planned" item/);
});
