// Runs the REAL probe.mjs and claim_cli.mjs processes against a local mock of the GitHub refs API that implements create-only refs and denies update/delete (as the ruleset is expected to).
// This validates the probe logic; it does NOT replace the live probes, which establish GitHub's real behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const refs = new Map(), tags = new Map(); let n = 0; const log = [];
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const body = b ? JSON.parse(b) : {}; const u = req.url; log.push(req.method + ' ' + u); const send = (s, j = {}) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.method === 'POST' && u.endsWith('/git/tags')) { if (!/^[0-9a-f]{40}$/.test(body.object) || body.object === 'f'.repeat(40)) return send(422); const sha = (++n).toString(16).padStart(40, '0'); tags.set(sha, { message: body.message, object: { sha: body.object } }); return send(201, { sha }); }
    if (req.method === 'POST' && u.endsWith('/git/refs')) { if (body.sha === 'f'.repeat(40)) return send(422); if (refs.has(body.ref)) return send(422, { message: 'Reference already exists' }); refs.set(body.ref, { sha: body.sha, type: tags.has(body.sha) ? 'tag' : 'commit' }); return send(201); }
    if (req.method === 'GET' && u.includes('/git/ref/')) { const k = 'refs/' + u.split('/git/ref/')[1]; return refs.has(k) ? send(200, { object: refs.get(k) }) : send(404); }
    if (req.method === 'GET' && u.includes('/git/tags/')) { const t = tags.get(u.split('/git/tags/')[1]); return t ? send(200, t) : send(404); }
    if (req.method === 'PATCH' || req.method === 'DELETE') return send(403, { message: 'Cannot update or delete refs matching the ruleset' });
    send(404);
  });
});
const sha = 'a'.repeat(40);
const run = (script, args, env) => new Promise((resolve) => { const p = spawn('node', [script, ...args], { env: { ...process.env, GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port, GH_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: sha, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', FT_NAMESPACE: 'probe', ...env }, cwd: mkdtempSync(join(tmpdir(), 'pm-')) }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (code) => resolve({ code, o })); });
const P = new URL('../probe.mjs', import.meta.url).pathname;
const ID = 'probe-2026122401-A1';
test('start mock', async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); });
test('P1: 10 separate runner processes claim one id: exactly one winner, nine confirmed duplicates, ref persists', async () => {
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => run(P, ['claim', String(i + 1)], { PROBE_ID: ID })));
  const w = rs.filter((r) => /"CLAIMED"/.test(r.o)).length, d = rs.filter((r) => /ALREADY_CLAIMED/.test(r.o)).length; assert.deepEqual([w, d], [1, 9]);
});
test('persistence: a later separate process is refused', async () => { const r = await run(P, ['persist'], { PROBE_ID: ID, GITHUB_RUN_ID: '2' }); assert.equal(r.code, 0, r.o); });
test('protect: update/force-update/delete denied, ref unchanged', async () => { const r = await run(P, ['protect'], { PROBE_ID: ID }); assert.equal(r.code, 0, r.o); assert.equal((r.o.match(/"pass":true/g) || []).length, 5); });
test('invalid reference is not classed as a duplicate', async () => { const r = await run(P, ['invalid'], { PROBE_ID: ID + '-inv' }); assert.equal(r.code, 0, r.o); });
test('receipt replay refused', async () => { const r = await run(P, ['receipt'], { PROBE_ID: ID + '-rcpt' }); assert.equal(r.code, 0, r.o); });
test('crash then after-crash: claim persists, reclaim refused, no receipt', async () => { const c = await run(P, ['crash'], { PROBE_ID: ID + '-C1' }); assert.equal(c.code, 1); const a = await run(P, ['after-crash'], { PROBE_ID: ID + '-C1', GITHUB_RUN_ID: '1' }); assert.equal(a.code, 0, a.o); });
test('rerun: attempt 2 is refused by probe and by the claim CLI', async () => {
  assert.equal((await run(P, ['rerun-refusal'], { PROBE_ID: ID, GITHUB_RUN_ATTEMPT: '2' })).code, 1);
  const cc = new URL('../claim_cli.mjs', import.meta.url).pathname;
  const r = await run(cc, ['claim'], { APPROVAL_ID: 'dev-stg-89d1026a-20261224z', GITHUB_RUN_ATTEMPT: '2', FT_NAMESPACE: '', APPROVAL_COMMIT: sha, APPROVAL_SHA256: 'a'.repeat(64), CANDIDATE_SHA: sha, BUILD_OUTPUTS_SHA256: 'b'.repeat(64) });
  assert.equal(r.code, 1); assert.match(r.o, /RERUN_REFUSED_ATTEMPT_2/);
});
test('real claim CLI end to end against the mock: claim, gate PASS only for the same run, gate refuses a rerun and a different run', async () => {
  const cc = new URL('../claim_cli.mjs', import.meta.url).pathname; const base = { FT_NAMESPACE: '', APPROVAL_ID: 'dev-stg-89d1026a-20261224y', APPROVAL_COMMIT: sha, APPROVAL_SHA256: 'a'.repeat(64), CANDIDATE_SHA: sha, BUILD_OUTPUTS_SHA256: 'b'.repeat(64), GITHUB_RUN_ID: '77' };
  assert.equal((await run(cc, ['claim'], base)).code, 0); assert.equal((await run(cc, ['gate'], base)).code, 0);
  assert.match((await run(cc, ['gate'], { ...base, GITHUB_RUN_ATTEMPT: '2' })).o, /RERUN_REFUSED_ATTEMPT_2/);
  assert.match((await run(cc, ['gate'], { ...base, GITHUB_RUN_ID: '78' })).o, /CLAIM_DOES_NOT_MATCH_THIS_OPERATION/);
  assert.match((await run(cc, ['gate'], { ...base, BUILD_OUTPUTS_SHA256: 'c'.repeat(64) })).o, /CLAIM_DOES_NOT_MATCH_THIS_OPERATION/);
  assert.match((await run(cc, ['claim'], { ...base, GITHUB_RUN_ID: '79' })).o, /ALREADY_CLAIMED/);
});
test('stop mock', () => { server.close(); });
