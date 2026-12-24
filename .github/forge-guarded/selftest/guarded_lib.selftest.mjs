import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, claim, receipt, readClaim, deployGate, opRecord, claimRef, receiptRef, REF } from '../guarded_lib.mjs';

const V = 'a'.repeat(40), C = 'b'.repeat(40), A = 'c'.repeat(40), H = 'd'.repeat(64), B = 'e'.repeat(64);
const ID = 'dev-stg-89d1026a-20261224a';
const req = (o = {}) => JSON.stringify({ mode: 'dry_run', candidate_sha: C, approval_commit: A, approval_path: 'atlassian/forge-app/tools/release/approvals/dev-staging-89d1026a.json', approval_id: ID, ...o });
const op = (o = {}) => ({ approvalId: ID, approvalCommit: A, approvalSha256: H, candidate: C, buildOutputsSha256: B, validationCommit: V, runId: '1001', runAttempt: '1', approveRule: 'MAJOR_VERSION_RULE', ...o });
// In-memory GitHub with the documented create-only ref semantics (201 created, 422 already exists) and annotated tag objects; every call yields so concurrent callers interleave.
function fakeGh({ fail } = {}) {
  const refs = new Map(), tags = new Map(), calls = []; let n = 0;
  const gh = async (method, path, body) => {
    calls.push([method, path]); await new Promise((r) => setImmediate(r));
    if (fail === 'network') throw new Error('socket hang up');
    if (typeof fail === 'number') return { status: fail, json: {} };
    if (method === 'GET' && path.includes('/git/ref/')) { const k = 'refs/' + path.split('/git/ref/')[1]; return refs.has(k) && fail !== 'get404' ? { status: 200, json: { object: refs.get(k) } } : { status: 404, json: {} }; }
    if (method === 'GET' && path.includes('/git/tags/')) { const t = tags.get(path.split('/git/tags/')[1]); return t ? { status: 200, json: t } : { status: 404, json: {} }; }
    if (method === 'POST' && path.endsWith('/git/tags')) { const sha = (++n).toString(16).padStart(40, '0'); tags.set(sha, { message: body.message, object: { sha: body.object } }); return { status: 201, json: { sha } }; }
    if (method === 'POST' && path.endsWith('/git/refs')) {
      if (fail === 'post422-unconfirmed') return { status: 422, json: {} };
      if (refs.has(body.ref)) return { status: 422, json: { message: 'Reference already exists' } };
      refs.set(body.ref, { sha: body.sha, type: tags.has(body.sha) ? 'tag' : 'commit' }); return { status: 201, json: {} };
    }
    return { status: 404, json: {} };
  };
  return { gh, refs, tags, calls };
}
// A simulated deploy attempt: exactly what the workflow does, in order. `forge` is a counter so "a second Forge deployment" is observable.
async function attempt(g, forge, o, { claimIt = true } = {}) {
  const out = {};
  if (claimIt) { if (String(o.runAttempt) !== '1') out.claim = 'RERUN_REFUSED'; else out.claim = (await claim(g.gh, 'o/r', opRecord(o))).reason || 'CLAIMED'; }
  const gate = await deployGate(g.gh, 'o/r', o); out.gate = gate.ok ? 'PASS' : gate.reason;
  if (gate.ok) forge.count++; // credentials and forge deploy exist only after the gate
  return out;
}

test('request: accepts exactly one well-formed request from the dedicated ref', () => {
  assert.equal(validateRequest(req(), REF, V).ok, true); assert.equal(validateRequest(req({ mode: 'execute' }), REF, V).ok, true);
});
test('request: refuses wrong ref, extra/missing keys, bad mode, bad shas, equal shas, traversal, short approval id, probe ids, injected fields', () => {
  assert.equal(validateRequest(req(), 'refs/heads/main', V).ok, false); assert.equal(validateRequest(req({ extra: 1 }), REF, V).ok, false);
  assert.equal(validateRequest(JSON.stringify({ mode: 'execute' }), REF, V).ok, false);
  for (const mode of ['EXECUTE', 'deploy', '', 'execute; id']) assert.equal(validateRequest(req({ mode }), REF, V).ok, false);
  for (const candidate_sha of ['', 'ABC', 'b'.repeat(39), 'B'.repeat(40), 'main']) assert.equal(validateRequest(req({ candidate_sha }), REF, V).ok, false);
  assert.equal(validateRequest(req({ candidate_sha: A }), REF, V).ok, false); assert.equal(validateRequest(req({ candidate_sha: V }), REF, V).ok, false);
  for (const approval_path of ['../x.json', '/etc/passwd', 'atlassian/forge-app/tools/release/approvals/../x.json', 'atlassian/forge-app/tools/release/approvals/a b.json', 'other/dir.json']) assert.equal(validateRequest(req({ approval_path }), REF, V).ok, false);
  for (const approval_id of ['short', 'a'.repeat(129), 'id with space xxxxxxxx', '$(id)xxxxxxxxxxxxxxxx', 'probe-123456789-A1']) assert.equal(validateRequest(req({ approval_id }), REF, V).ok, false);
  assert.equal(validateRequest('{bad', REF, V).ok, false); assert.equal(validateRequest(req(), REF, 'bad').ok, false);
});
test('claim: first wins; the duplicate is a CONFIRMED duplicate only because the ref reads back', async () => {
  const g = fakeGh(); assert.equal((await claim(g.gh, 'o/r', opRecord(op()))).ok, true);
  const again = await claim(g.gh, 'o/r', opRecord(op({ runId: '2002' }))); assert.deepEqual([again.ok, again.reason], [false, 'ALREADY_CLAIMED']);
});
test('claim: of 25 concurrent attempts exactly one wins', async () => {
  const g = fakeGh(); const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => claim(g.gh, 'o/r', opRecord(op({ runId: String(3000 + i) })))));
  assert.equal(rs.filter((r) => r.ok).length, 1); assert.equal(rs.filter((r) => r.reason === 'ALREADY_CLAIMED').length, 24);
});
test('claim: the record binds run, attempt, approval commit and sha, candidate, artifact digest, validation commit and lint acknowledgement; the ref name is a hash', async () => {
  const g = fakeGh(); await claim(g.gh, 'o/r', opRecord(op())); const c = await readClaim(g.gh, 'o/r', ID);
  assert.equal(c.ok, true); for (const k of ['approvalCommit', 'approvalSha256', 'candidate', 'buildOutputsSha256', 'validationCommit', 'runId', 'runAttempt', 'approveRule']) assert.equal(c.record[k], opRecord(op())[k]);
  assert.match(claimRef(ID), /^refs\/tags\/ft-claim\/[0-9a-f]{64}$/); assert.ok(!claimRef(ID).includes(ID));
});
test('claim: invalid records (attempt 2, bad sha, other lint rule) never claim and make no API call', async () => {
  for (const bad of [{ runAttempt: '2' }, { candidate: 'x' }, { approveRule: 'OTHER_RULE' }, { buildOutputsSha256: 'zz' }]) { const g = fakeGh(); const r = await claim(g.gh, 'o/r', opRecord(op(bad))); assert.equal(r.ok, false); assert.equal(g.calls.length, 0); }
});
test('claim: network error, 403 and 5xx are uncertain/refused, fail closed, exactly one attempt (no retry)', async () => {
  for (const fail of ['network', 403, 500, 502]) { const g = fakeGh({ fail }); const r = await claim(g.gh, 'o/r', opRecord(op())); assert.equal(r.ok, false); assert.equal(g.calls.length, 1); }
});
test('a 422 is a duplicate only when the claim ref reads back; otherwise it is an uncertain claim (fail closed, never retried)', async () => {
  const g = fakeGh({ fail: 'post422-unconfirmed' }); const r = await claim(g.gh, 'o/r', opRecord(op()));
  assert.equal(r.ok, false); assert.equal(r.reason, 'CLAIM_UNCERTAIN_422_NOT_CONFIRMED_DUPLICATE'); assert.equal(g.calls.filter((c) => c[1].endsWith('/git/refs')).length, 1);
});
test('NORMAL RUN: attempt 1, claim then gate pass, exactly one Forge deployment', async () => {
  const g = fakeGh(), f = { count: 0 }; assert.deepEqual(await attempt(g, f, op()), { claim: 'CLAIMED', gate: 'PASS' }); assert.equal(f.count, 1);
});
test('FAILED-JOB-ONLY RERUN (same run id, attempt 2) cannot deploy again', async () => {
  const g = fakeGh(), f = { count: 0 }; await attempt(g, f, op());
  const r = await attempt(g, f, op({ runAttempt: '2' }), { claimIt: false }); assert.equal(r.gate, 'RERUN_REFUSED_ATTEMPT_2'); assert.equal(f.count, 1);
});
test('ENTIRE WORKFLOW RERUN (attempt 2: claim job reruns too) cannot deploy again', async () => {
  const g = fakeGh(), f = { count: 0 }; await attempt(g, f, op());
  const r = await attempt(g, f, op({ runAttempt: '2' })); assert.equal(r.claim, 'RERUN_REFUSED'); assert.equal(r.gate, 'RERUN_REFUSED_ATTEMPT_2'); assert.equal(f.count, 1);
});
test('INTERRUPTED RUN: claim made, deploy cancelled before any receipt; a rerun or a brand-new run for the same approval cannot deploy', async () => {
  const g = fakeGh(), f = { count: 0 }; await claim(g.gh, 'o/r', opRecord(op())); // run 1001 claimed, then was cancelled: no deploy, no receipt
  assert.equal((await attempt(g, f, op({ runAttempt: '2' }), { claimIt: false })).gate, 'RERUN_REFUSED_ATTEMPT_2');
  const fresh = await attempt(g, f, op({ runId: '2002' })); assert.equal(fresh.claim, 'ALREADY_CLAIMED'); assert.equal(fresh.gate, 'CLAIM_DOES_NOT_MATCH_THIS_OPERATION'); assert.equal(f.count, 0);
});
test('NEW RUN after a completed deployment (receipt exists) cannot deploy', async () => {
  const g = fakeGh(), f = { count: 0 }; await attempt(g, f, op()); await receipt(g.gh, 'o/r', ID, A, { result: 'success' });
  assert.equal((await gateOnly(g, op())).reason, 'RECEIPT_EXISTS_ALREADY_EXECUTED'); assert.equal(f.count, 1);
});
const gateOnly = (g, o) => deployGate(g.gh, 'o/r', o);
test('GATE binds the exact operation: another run, artifact, candidate, approval commit or sha, validation commit or lint acknowledgement is refused even with a valid claim', async () => {
  const g = fakeGh(); await claim(g.gh, 'o/r', opRecord(op()));
  for (const other of [{ runId: '9999' }, { buildOutputsSha256: 'f'.repeat(64) }, { candidate: 'f'.repeat(40) }, { approvalCommit: 'f'.repeat(40) }, { approvalSha256: 'f'.repeat(64) }, { validationCommit: 'f'.repeat(40) }, { approveRule: '' }])
    assert.equal((await gateOnly(g, op(other))).reason, 'CLAIM_DOES_NOT_MATCH_THIS_OPERATION', JSON.stringify(other));
  assert.equal((await gateOnly(g, op())).ok, true);
});
test('GATE fails closed when the claim is missing, unreadable or the API is uncertain', async () => {
  assert.match((await gateOnly(fakeGh(), op())).reason, /^NO_CLAIM_FOUND/);
  for (const fail of ['network', 403, 500]) { const g = fakeGh({ fail }); assert.equal((await gateOnly(g, op())).ok, false); }
});
test('receipt: written as a record plus a create-only ref; a duplicate receipt is refused', async () => {
  const g = fakeGh(); assert.equal((await receipt(g.gh, 'o/r', ID, A, { result: 'success' })).ok, true); assert.equal((await receipt(g.gh, 'o/r', ID, A, { result: 'success' })).ok, false);
  assert.match(receiptRef(ID), /^refs\/tags\/ft-receipt\/[0-9a-f]{64}$/);
});
