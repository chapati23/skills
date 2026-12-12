// Thin wrapper around the `gh` CLI. Every other script takes a Gh object, so tests inject a
// fake runner and never touch the network.
//
//   const gh = makeGh();                       // real gh (or $CI_SETUP_GH)
//   const gh = makeGh({ run: fakeRun });       // tests: run(args, input) -> {status, stdout, stderr}
//   const { status, data } = gh.api('GET', '/repos/o/r');
//   const out = gh.cli(['pr', 'view', '3', '--json', 'state']);   // {code, stdout, stderr}
//
// Every call runs under a deadline: DEFAULT_TIMEOUT_MS, or `timeoutMs` on makeGh, api or cli.
// A call that passes it is killed with SIGKILL and throws a GhError with `timedOut` true.

import { spawnSync } from 'node:child_process';
import { API_VERSION } from './constants.mjs';

export const DEFAULT_TIMEOUT_MS = 60000;

export class GhError extends Error {
  constructor(message, { status = null, stderr = '', args = [], timedOut = false } = {}) {
    super(message);
    this.name = 'GhError';
    this.status = status;
    this.stderr = stderr;
    this.args = args;
    this.timedOut = timedOut;
  }
}

export function defaultRun(bin) {
  return (args, input, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) => {
    const r = spawnSync(bin, args, {
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    if (r.error?.code === 'ETIMEDOUT') {
      throw new GhError(`${bin} ${args.slice(0, 4).join(' ')} timed out after ${timeoutMs} ms`, { args, timedOut: true });
    }
    if (r.error) throw new GhError(`cannot run ${bin}: ${r.error.message}`, { args });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

// `gh api --include` prints the status line, the headers, a blank line, then the body.
export function parseIncluded(stdout) {
  const normalized = stdout.replace(/\r\n/g, '\n');
  const split = normalized.indexOf('\n\n');
  const head = split === -1 ? normalized : normalized.slice(0, split);
  const bodyText = split === -1 ? '' : normalized.slice(split + 2);
  const match = /^HTTP\/[\d.]+\s+(\d{3})/.exec(head);
  const status = match ? Number(match[1]) : null;
  let data = null;
  if (bodyText.trim() !== '') {
    try { data = JSON.parse(bodyText); } catch { data = bodyText; }
  }
  return { status, data };
}

export function makeGh({ bin = process.env.CI_SETUP_GH || 'gh', run, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const exec = run || defaultRun(bin);
  const runGh = (args, input, ms) => exec(args, input, { timeoutMs: ms ?? timeoutMs });

  // method, path (starting with /), options:
  //   body        object sent as JSON
  //   paginate    follow Link headers; pages are flattened when each page is an array
  //   allow       extra HTTP statuses that do not throw (for example [404, 409])
  //   timeoutMs   deadline for this call (default: the makeGh deadline)
  function api(method, path, { body, paginate = false, allow = [], timeoutMs: ms } = {}) {
    const args = ['api', '-X', method, path,
      '-H', 'Accept: application/vnd.github+json',
      '-H', `X-GitHub-Api-Version: ${API_VERSION}`];
    let input;
    if (body !== undefined) { args.push('--input', '-'); input = JSON.stringify(body); }
    if (paginate) {
      args.push('--paginate', '--slurp');
    } else {
      args.push('--include');
    }
    const r = runGh(args, input, ms);
    if (paginate) {
      if (r.status !== 0) throw new GhError(`gh api ${method} ${path} failed: ${r.stderr.trim()}`, { stderr: r.stderr, args });
      let pages;
      try { pages = JSON.parse(r.stdout || '[]'); } catch { throw new GhError(`gh api ${method} ${path}: unreadable pages`, { args }); }
      const data = Array.isArray(pages) && pages.every(Array.isArray) ? pages.flat() : pages;
      return { status: 200, data };
    }
    const { status, data } = parseIncluded(r.stdout);
    if (status === null) {
      throw new GhError(`gh api ${method} ${path} failed: ${r.stderr.trim() || 'no HTTP status'}`, { stderr: r.stderr, args });
    }
    if (status >= 400 && !allow.includes(status)) {
      const detail = data && typeof data === 'object' && data.message ? data.message : r.stderr.trim();
      throw new GhError(`gh api ${method} ${path} returned ${status}: ${detail}`, { status, stderr: r.stderr, args });
    }
    return { status, data };
  }

  // Any other gh subcommand. Does not throw on a non-zero exit; callers check `code`.
  // It throws a GhError when gh cannot start or passes its deadline.
  function cli(args, { input, timeoutMs: ms } = {}) {
    const r = runGh(args, input, ms);
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  return { api, cli };
}
