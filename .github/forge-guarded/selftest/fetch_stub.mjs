// Test preload for the REAL integration_results_gate.mjs process: replaces fetch with recorded answers (no network). FT_STUB_FILE = { routes: [{ match: "regex on the path", status, json | text | fail }] }; first match wins; an unmatched request is a 404.
// It also refuses a request without the bearer token, so a run that forgot the token cannot pass by accident.
import { readFileSync } from 'node:fs';
const cfg = JSON.parse(readFileSync(process.env.FT_STUB_FILE, 'utf8'));
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('https://api.github.com/', '');
  if (!String(url).startsWith('https://api.github.com/')) throw new Error('unexpected host ' + url);
  if (!/^Bearer \S+$/.test(init.headers?.authorization ?? '')) return new Response('{"message":"Requires authentication"}', { status: 401 });
  for (const r of cfg.routes) {
    if (new RegExp(r.match).test(path)) {
      if (r.fail) throw new TypeError('fetch failed');
      const body = r.text !== undefined ? r.text : JSON.stringify(r.json ?? {});
      return new Response(body, { status: r.status ?? 200, headers: { 'content-type': r.text !== undefined ? 'text/plain' : 'application/json' } });
    }
  }
  return new Response('{"message":"Not Found"}', { status: 404 });
};
