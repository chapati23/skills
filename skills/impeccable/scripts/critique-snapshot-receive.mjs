#!/usr/bin/env node
// Receives one static DOM snapshot for the annotated critique page. Local addition
// (docs/third-party-skills.md).
//
//   node critique-snapshot-receive.mjs --out <page.html> [--timeout <seconds>]
//
// Listens on 127.0.0.1 at a free port and writes <out>.eval.js: the function in
// critique-snapshot.js with this receiver's endpoint filled in. Pass that file's
// text to the browser's page-evaluate tool in the live, loaded tab. The page POSTs
// its HTML to the endpoint; the receiver writes it to --out and exits 0. The HTML
// never passes through the agent's context. Prints one JSON line when ready:
// {"endpoint", "evaluate", "out"}. Exits 1 when no snapshot arrives before the
// timeout (default 600 s), 2 on a usage error. Only a POST to the endpoint's
// random path is accepted, up to 64 MiB. Needs Node 18 or later and no packages.
// Run it in the background. See reference/critique.md, "Annotated Critique Page".
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SNAPSHOT_PATH = resolve(HERE, 'critique-snapshot.js');
const MAX_BYTES = 64 * 1024 * 1024;

// The evaluate-tool function: no arguments, the endpoint baked in.
export const evalSource = (endpoint, fn = readFileSync(SNAPSHOT_PATH, 'utf8')) => `async () => (\n${fn}\n)(${JSON.stringify(endpoint)})\n`;

function parseArgs(argv) {
  const out = { timeout: '600' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!['--out', '--timeout'].includes(k)) throw new Error(`unknown argument: ${k}`);
    if (argv[i + 1] == null) throw new Error(`${k} needs a value`);
    out[k.slice(2)] = argv[++i];
  }
  if (!out.out) throw new Error('--out is required');
  if (!/^\d+$/.test(out.timeout) || Number(out.timeout) < 1) throw new Error('--timeout must be a whole number of seconds');
  return out;
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv); } catch (e) {
    console.error(`critique-snapshot-receive: ${e.message}\nusage: node critique-snapshot-receive.mjs --out <page.html> [--timeout <seconds>]`);
    process.exitCode = 2; return;
  }
  const out = resolve(args.out), evalPath = `${out}.eval.js`, path = `/snapshot/${randomBytes(16).toString('hex')}`;
  mkdirSync(dirname(out), { recursive: true });
  // Any page may call 127.0.0.1; the random path is the only thing that admits the reviewed one.
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true' };
  let expired = false;
  const server = createServer((req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    if (req.method !== 'POST' || req.url !== path) { res.writeHead(404, cors).end('not found'); return; }
    const chunks = []; let size = 0, over = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BYTES) over = true; else chunks.push(c); });
    req.on('end', () => {
      if (expired) return;
      if (over) { res.writeHead(413, cors).end(`snapshot is over ${MAX_BYTES} bytes`); return; }
      writeFileSync(out, Buffer.concat(chunks));
      res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ wrote: out, bytes: size }));
      console.log(`wrote ${out} (${size} bytes)`);
      clearTimeout(timer); server.close();
    });
  });
  const timer = setTimeout(() => {
    console.error(`critique-snapshot-receive: no snapshot arrived in ${args.timeout} s; nothing written`);
    expired = true; process.exitCode = 1; server.close(); server.closeAllConnections(); // an upload in progress must not keep it alive
  }, Number(args.timeout) * 1000);
  server.on('error', (e) => { console.error(`critique-snapshot-receive: ${e.message}`); process.exitCode = 1; clearTimeout(timer); });
  server.listen(0, '127.0.0.1', () => {
    const endpoint = `http://127.0.0.1:${server.address().port}${path}`;
    writeFileSync(evalPath, evalSource(endpoint));
    console.log(JSON.stringify({ endpoint, evaluate: evalPath, out }));
  });
}

// Compare real paths: the skill is installed through symlinks (see critique-annotate.mjs).
const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };
if (process.argv[1] && realOrNull(resolve(process.argv[1])) === realOrNull(fileURLToPath(import.meta.url))) main();
