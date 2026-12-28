// Runs the REAL probe.mjs and claim_cli.mjs processes against a local mock of the GitHub refs API that implements create-only refs and denies update/delete (as the ruleset is expected to).
// This validates the probe logic; it does NOT replace the live probes, which establish GitHub's real behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync as wf, mkdirSync as mk, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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

// ---- F05: phase selection (real prepare step) and aggregation (real helper) over the real claim processes ----
const LIB = new URL('../probe_lib.mjs', import.meta.url).pathname;
const runCollect = async (id, runId) => { const dir = mkdtempSync(join(tmpdir(), 'res-')); const rs = await Promise.all(Array.from({ length: 10 }, async (_, i) => { const d = mkdtempSync(join(dir, 'probe-claim-' + (i + 1) + '-')); const r = await run(P, ['claim', String(i + 1)], { PROBE_ID: id, GITHUB_RUN_ID: runId }); const m = /"result":"([A-Z_]+)"/.exec(r.o); wf(join(d, 'claim-' + (i + 1) + '.json'), JSON.stringify({ result: m ? m[1] : 'ERR' })); return r; })); return dir; };
const agg = (phase, dir) => run(LIB, ['aggregate', phase, dir], {});
test('F05: initial phase = 1 winner + 9 duplicates; the SAME id in a later run = 0 winners + 10 duplicates; each phase rejects the other phase outcome', async () => {
  const id = 'probe-2026122402-PH1-A1'; const d1 = await runCollect(id, '11'); assert.equal((await agg('initial', d1)).code, 0); assert.equal((await agg('persistence', d1)).code, 1);
  const d2 = await runCollect(id, '12'); assert.equal((await agg('persistence', d2)).code, 0); assert.equal((await agg('initial', d2)).code, 1);
  const ps = await run(P, ['persist'], { PROBE_ID: id, GITHUB_RUN_ID: '13' }); assert.equal(ps.code, 0, ps.o);
  const fresh = await runCollect('probe-2026122402-PH2-A1', '14'); assert.equal((await agg('persistence', fresh)).code, 1, 'a never-used id cannot pass the persistence phase');
});
test('F05: the real prepare step selects the phase from the validated request and refuses malformed or non-synthetic requests', () => {
  const wfp = new URL('../../workflows/forge-guarded-probe.yml', import.meta.url).pathname, txt = readFileSync(wfp, 'utf8');
  const blk = /- id: p\n {8}name: .*\n(?: {8}env:\n(?: {10}.*\n)+)? {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(txt)[1].replace(/^ {10}/gm, '');
  const mkRun = (reqText, ref = 'refs/heads/forge-probe/run') => {
    const W = mkdtempSync(join(tmpdir(), 'pp-')), origin = join(W, 'o.git'); const g = (c, ...a) => execFileSync('git', a, { cwd: c, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
    execFileSync('git', ['init', '-q', '--bare', origin]); g(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true'); const w = join(W, 'w'); mk(w); g(w, 'init', '-q', '.'); for (const [k, v] of [['user.name', 'x'], ['user.email', 'x@x'], ['commit.gpgsign', 'false']]) g(w, 'config', k, v);
    mk(join(w, '.github/workflows'), { recursive: true }); cpSync(wfp, join(w, '.github/workflows/forge-guarded-probe.yml')); cpSync(new URL('..', import.meta.url).pathname, join(w, '.github/forge-guarded'), { recursive: true, filter: (x) => !x.includes('/selftest') });
    g(w, 'add', '-A'); g(w, 'commit', '-q', '-m', 'm'); g(w, 'push', '-q', origin, 'HEAD:refs/heads/main'); g(w, 'commit', '-q', '--allow-empty', '-m', 'r');
    g(w, 'push', '-q', origin, 'HEAD:refs/heads/forge-probe/run'); const sha = g(w, 'rev-parse', 'HEAD'); const out = join(W, 'out'); wf(out, ''); mk(join(W, 'rt'));
    const script = blk.replaceAll('https://github.com/${GITHUB_REPOSITORY}.git', 'file://' + origin).replace(/git fetch/g, 'git -c protocol.file.allow=always fetch');
    const r = spawnSync('bash', ['-ec', script], { encoding: 'utf8', cwd: W, env: { ...process.env, RUNNER_TEMP: join(W, 'rt'), GITHUB_OUTPUT: out, GITHUB_SHA: sha, GITHUB_REF: ref, REQUEST_JSON: reqText, GITHUB_REPOSITORY: 'o/r', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    return { code: r.status, out: readFileSync(out, 'utf8'), log: r.stdout + r.stderr };
  };
  const ok = mkRun('{"probe_id":"probe-2026122403-AAAA","phase":"persistence"}'); assert.equal(ok.code, 0, ok.log); assert.match(ok.out, /phase=persistence/); assert.match(ok.out, /probe_id=probe-2026122403-AAAA/);
  assert.match(mkRun('{"probe_id":"probe-2026122403-AAAA","phase":"initial"}').out, /phase=initial/);
  assert.notEqual(mkRun('{"probe_id":"probe-2026122403-AAAA","phase":"initial"}', 'refs/heads/main').code, 0, 'wrong ref fails closed');
  for (const bad of ['{"probe_id":"dev-stg-89d1026a-20261224a","phase":"initial"}', '{"probe_id":"probe-2026122403-AAAA","phase":"both"}', '{"probe_id":"probe-2026122403-AAAA"}']) { const r = mkRun(bad); assert.notEqual(r.code, 0, bad); assert.match(r.log, /PROBE REQUEST REFUSED/); }
});
test('stop mock', () => { server.close(); });
