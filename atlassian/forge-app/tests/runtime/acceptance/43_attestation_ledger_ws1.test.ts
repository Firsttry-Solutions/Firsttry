/**
 * R77 WS1 G11 / P10 acceptance through the REAL registry with SYNTHETIC actors (SYN_ accounts): seal a committed run against the policy in force, attest by a DIFFERENT person, export the ledger as the companion
 * of the format 5 pack, verify offline, tamper. Hostile cases: self-attestation (central hook and domain), identity persistence OFF, licence lapse (read and export stay), non-administrator, stale run (expired raw evidence),
 * stale policy (a new selection), forged and replayed requests, installation isolation, no pseudonym or nonce in any export, only the declared storage prefix written.
 * Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof).
 */
import { describe, it, expect, vi } from 'vitest';
// The harness has no hosted chain, so the real anchor reads ANCHOR_UNVERIFIABLE. `anchorMode` 'REAL' uses it (limited-seal tests); 'VERIFIED' simulates a verified chain for the happy paths.
const anchor = vi.hoisted(() => ({ mode: 'VERIFIED' as 'VERIFIED' | 'REAL' }));
vi.mock('../../../src/infra/enterprise/chainAdapter', async (orig) => { const real: any = await orig(); return { ...real, readRunAnchor: async (...a: unknown[]) => (anchor.mode === 'VERIFIED' ? { state: 'ANCHOR_VERIFIED', reasons: [] } : real.readRunAnchor(...a)) }; });
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { verifyAttestationExport, verifyAttestationLedger, sealMatchesPack } from '../../../src/domain/enterprise/attestation/ledger';

const sA = { accountId: 'SYN_sealer' }, sB = { accountId: 'SYN_attestor' }, admin = { accountId: 'SYN_admin' };
const spec = () => customSpec('small', { name: 'att', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never;
async function setup(o: Record<string, unknown> = {}) {
  const a = makeAcceptance({ identity: 'ON', tenant: spec(), ...o } as never);
  let n = 0;
  const collect = async (): Promise<string> => { const req = `att-collect-${String(++n).padStart(4, '0')}`; await a.rt.world.advance(25 * 3_600_000); let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  const get = (p: Record<string, unknown> = {}, who: any = admin) => a.call('ft_getAttestationLedger_v1', p, who);
  const seal = (runId: string, expectedSeq: number, who: any = sA) => a.call('ft_sealReview_v1', { runId, expectedSeq }, who);
  const decide = (sealSeq: number, outcome: string, expectedSeq: number, who: any = sB) => a.call('ft_attestSeal_v1', { sealSeq, outcome, expectedSeq }, who);
  return { a, collect, get, seal, decide };
}
const policyKeys = (a: any) => a.rt.world.kvs.rawKeys('ft:gov:v1:policy:');

describe('G11 attestation ledger: seal, attest, export, verify', () => {
  it('empty ledger is EMPTY (not an all-clear); seal binds the run content hash that the format 5 export plan carries; a different person attests; every state is readable', async () => {
    const { a, collect, get, seal, decide } = await setup();
    const run = await collect();
    expect((await get()).data).toMatchObject({ status: 'EMPTY', total: 0, seals: [] }); expect(JSON.stringify((await get()).data.display)).toMatch(/says nothing about whether a review took place/);
    const s = await seal(run, 0); expect(s, JSON.stringify(s).slice(0, 400)).toMatchObject({ ok: true, data: { status: 'APPLIED', seal: { seq: 1, runId: run } } });
    const open = await a.call('ft_exportOpen_v1', { runRef: run }, admin); const plan = open.data.plan ?? open.data;
    expect(s.data.seal.runContentHash).toBe(plan.runContentSha256);   // the SAME value the format 5 pack carries as run.contentHash
    expect(s.data.seal.policy).toMatchObject({ policyId: 'firsttry-default-risk', source: 'DEFAULT' }); expect(s.data.seal.runAnchorState).toMatch(/^ANCHOR_/);
    const g1 = (await get()).data; expect(g1).toMatchObject({ status: 'OK', total: 1, seals: [{ sealSeq: 1, state: 'OPEN', bindingNow: { runReadable: true, runHashMatches: true, policyHashMatches: true } }] });
    expect(await decide(1, 'ATTEST', 1)).toMatchObject({ ok: true, data: { status: 'APPLIED', decision: { seq: 2, sealSeq: 1, action: 'ATTEST' } } });
    expect((await get()).data).toMatchObject({ total: 2, seals: [{ sealSeq: 1, state: 'ATTESTED', decisionSeq: 2 }] });
    expect(a.errors).toEqual([]);
  }, 300000);

  it('separation of duties, central and domain: the sealer cannot attest or reject (SELF_APPROVAL_PROHIBITED, nothing written); one decision per seal; replay is idempotent; stale and forged requests refused', async () => {
    const { a, collect, get, seal, decide } = await setup();
    const run = await collect(); await seal(run, 0);
    const w0 = policyKeys(a).length;
    for (const outcome of ['ATTEST', 'REJECT']) expect(await decide(1, outcome, 1, sA), outcome).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED' });
    expect(policyKeys(a).length).toBe(w0);
    // a different person under a different account cannot reuse the sealer's commitment: the sealer's SECOND session is still the sealer
    expect(await decide(1, 'ATTEST', 1, { accountId: 'SYN_sealer' })).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED' });
    expect(await decide(1, 'REJECT', 2)).toMatchObject({ ok: false, code: 'CONFLICT' });   // stale expectedSeq
    expect(await decide(9, 'ATTEST', 1)).toMatchObject({ ok: false });   // unknown seal: separation UNKNOWN is a refusal, never an allow
    expect(await decide(1, 'REJECT', 1)).toMatchObject({ ok: true, data: { status: 'APPLIED', decision: { action: 'REJECT' } } });
    expect(await decide(1, 'REJECT', 1)).toMatchObject({ ok: true, data: { status: 'REPLAY' } });   // same person, same request: idempotent, nothing new written
    expect(policyKeys(a).length).toBe(w0 + 1);
    expect(await decide(1, 'ATTEST', 2, { accountId: 'SYN_third' })).toMatchObject({ ok: false, code: 'SEAL_ALREADY_DECIDED' });
    for (const bad of [{ sealSeq: 0, outcome: 'ATTEST', expectedSeq: 1 }, { sealSeq: 1, outcome: 'MAYBE', expectedSeq: 1 }, { sealSeq: 1, outcome: 'ATTEST', expectedSeq: 1, actor: 'x' }, { sealSeq: '1', outcome: 'ATTEST', expectedSeq: 1 }, { sealSeq: 1, outcome: 'ATTEST' }])
      expect(await a.call('ft_attestSeal_v1', bad as never, sB), JSON.stringify(bad)).toMatchObject({ ok: false });
    for (const bad of [{ runId: '../x', expectedSeq: 0 }, { runId: run }, { runId: run, expectedSeq: -1 }, { runId: run, expectedSeq: 0, extra: 1 }, { runId: 'job_doesnotexist', expectedSeq: 2 }])
      expect(await a.call('ft_sealReview_v1', bad as never, sA), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect((await get()).data.total).toBe(2);
    expect(a.errors).toEqual([]);
  }, 300000);

  it('stored data carries no pseudonym, no account id and no nonce in any export; only the declared prefix is written; the ledger entry holds a per-seal commitment', async () => {
    const { a, collect, seal, decide } = await setup();
    const run = await collect(); await seal(run, 0); await decide(1, 'ATTEST', 1);
    expect(policyKeys(a)).toEqual(['ft:gov:v1:policy:_review-attestation:0000000001', 'ft:gov:v1:policy:_review-attestation:0000000002']);
    const e1: any = a.rt.world.kvs.rawGet(policyKeys(a)[0]), e2: any = a.rt.world.kvs.rawGet(policyKeys(a)[1]);
    expect(e1.nonce).toMatch(/^[0-9a-f]{32}$/); expect(e2.nonce).toBeNull(); expect(e1.actorCommitment).not.toBe(e2.actorCommitment);
    for (const e of [e1, e2]) expect(JSON.stringify(e)).not.toMatch(/ap1_|SYN_/);
    const ex = await a.call('ft_exportAttestationLedger_v1', {}, admin);
    expect(ex).toMatchObject({ ok: true, data: { selfCheck: { ok: true, reasons: [] }, document: { schema: 'firsttry-attestation-ledger/1', ledger: { entryCount: 2, verification: { ok: true } } } } });
    expect(ex.data.text).not.toMatch(/ap1_|SYN_|nonce/); expect(ex.data.filename).toMatch(/^firsttry-attestation-ledger-[0-9a-f]{12}$/);
    expect(verifyAttestationExport(JSON.parse(ex.data.text))).toEqual({ ok: true, reasons: [] });
    expect(sealMatchesPack(ex.data.document, run, (await a.call('ft_exportOpen_v1', { runRef: run }, admin)).data.plan?.runContentSha256 ?? (await a.call('ft_exportOpen_v1', { runRef: run }, admin)).data.runContentSha256)).toBe('MATCH');
  }, 300000);

  it('tamper: a modified, truncated, re-ordered or forged stored entry makes the ledger LEDGER_INVALID (read says so, writes refuse) and the export carries the failed verification', async () => {
    const { a, collect, get, seal, decide } = await setup();
    const run = await collect(); await seal(run, 0); await decide(1, 'ATTEST', 1);
    const keys = policyKeys(a); const orig = keys.map((k: string) => [k, JSON.parse(JSON.stringify(a.rt.world.kvs.rawGet(k)))]);
    const restore = () => { for (const [k, v] of orig) a.rt.world.kvs.rawSet(k as string, v); };
    // 1 edited bound field
    a.rt.world.kvs.rawSet(keys[0], { ...(orig[0][1] as object), runContentHash: 'f'.repeat(64) });
    expect((await get()).data).toMatchObject({ status: 'LEDGER_INVALID' }); const d1 = await decide(1, 'REJECT', 2, { accountId: 'SYN_third' }), s1 = await seal(run, 2, { accountId: 'SYN_third' }); expect(JSON.stringify([d1, s1])).toMatch(/ATTESTATION_STORE_INVALID|LEDGER_INVALID/); expect([d1.ok, s1.ok], JSON.stringify([d1, s1])).toEqual([false, false]);
    const ex = await a.call('ft_exportAttestationLedger_v1', {}, admin); expect(ex.ok ? ex.data.document.ledger.verification.ok : false).toBe(false); if (!ex.ok) expect(ex.code).toBe('ATTESTATION_STORE_INVALID');
    restore(); expect((await get()).data.status).toBe('OK');
    // 2 truncation of the first entry (gap) and 3 a key that does not match its entry
    a.rt.world.kvs.rawDelete?.(keys[0]); expect((await get()).data.status).toBe('LEDGER_INVALID'); restore();
    a.rt.world.kvs.rawSet(keys[0].replace('0000000001', '0000000007'), orig[0][1]); a.rt.world.kvs.rawDelete?.(keys[0]); expect((await get()).data.status).toBe('LEDGER_INVALID'); a.rt.world.kvs.rawDelete?.(keys[0].replace('0000000001', '0000000007')); restore();
    // 4 forged self-attestation with every hash recomputed is still flagged
    const { createAttestationEntry } = await import('../../../src/domain/enterprise/attestation/ledger');
    const s: any = orig[0][1]; const forged = createAttestationEntry({ seq: 2, action: 'ATTEST', sealSeq: 1, runId: s.runId, runContentHash: s.runContentHash, policy: s.policy, runAnchorState: s.runAnchorState, actorCommitment: s.actorCommitment, atUtc: (orig[1][1] as any).atUtc, nonce: null }, s);
    a.rt.world.kvs.rawSet(keys[1], forged); expect((await get()).data).toMatchObject({ status: 'LEDGER_INVALID', reasons: ['SELF_ATTESTATION'] }); restore();
    expect((await get()).data.status).toBe('OK'); expect(verifyAttestationLedger(orig.map(([, v]) => v)).ok).toBe(true);
  }, 300000);

  it('stale evidence: expired raw run evidence leaves the seal OPEN and flagged, and an attestation of it is refused; a changed policy selection also refuses it', async () => {
    const A = await setup(); const run = await collect2(A);
    await A.seal(run, 0);
    for (const k of A.a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:')) A.a.rt.world.kvs.rawDelete?.(k);
    const g = (await A.get()).data; expect(g.seals[0]).toMatchObject({ state: 'OPEN', bindingNow: { runReadable: false } }); expect(JSON.stringify(g.display)).toMatch(/NOT READABLE/);
    expect((await A.decide(1, 'ATTEST', 1))).toMatchObject({ ok: false }); expect((await A.get()).data.total).toBe(1);
    const B = await setup(); const run2 = await collect2(B); await B.seal(run2, 0);
    const RULES = [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: { minSeverity: 'HIGH' } }];
    expect((await B.a.call('ft_createPolicyVersion_v1', { policyId: 'cust', expectedVersion: 0, rules: RULES }, admin)).ok).toBe(true);
    expect((await B.a.call('ft_selectEvaluationPolicy_v1', { policyId: 'cust', policyVersion: 1, expectedSelection: 0 }, admin)).ok).toBe(true);
    expect((await B.get()).data.seals[0].bindingNow).toMatchObject({ runReadable: true, policyHashMatches: false });
    expect(await B.decide(1, 'ATTEST', 1)).toMatchObject({ ok: false, code: 'POLICY_CHANGED_SINCE_SEAL' });
    const re = await B.seal(run2, 1); expect(re, JSON.stringify(re).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', seal: { seq: 2, policy: { policyId: 'cust', source: 'AUTHORED' } } } });   // a new seal binds the new policy; the old one stays as it was
    expect(await B.decide(2, 'ATTEST', 2)).toMatchObject({ ok: true });
  }, 600000);

  it('gates: identity persistence OFF refuses both writes before any storage access; a licence lapse refuses the writes but reading and exporting stay available; a non-administrator is refused everywhere', async () => {
    const off = await setup({ identity: 'OFF' }); const r0 = await off.collect();
    const sr = await off.seal(r0, 0); expect(sr.ok).toBe(false); expect(JSON.stringify(sr)).toMatch(/IDENTITY_PERSISTENCE_NOT_APPROVED|NO_PERSON_ACTOR/); expect(policyKeys(off.a)).toEqual([]);
    const { a, collect, get, seal, decide } = await setup(); const run = await collect(); await seal(run, 0);
    const lapsed = (w: any) => ({ ...w, license: { active: false } });
    expect(await seal(run, 1, lapsed(sB))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); expect(await decide(1, 'ATTEST', 1, lapsed(sB))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    expect(await get({}, lapsed(admin))).toMatchObject({ ok: true, data: { total: 1 } }); expect(await a.call('ft_exportAttestationLedger_v1', {}, lapsed(admin))).toMatchObject({ ok: true });
    a.transport.script = 'NOT_ADMIN';
    for (const [k, p] of [['ft_getAttestationLedger_v1', {}], ['ft_sealReview_v1', { runId: run, expectedSeq: 1 }], ['ft_attestSeal_v1', { sealSeq: 1, outcome: 'ATTEST', expectedSeq: 1 }], ['ft_exportAttestationLedger_v1', {}]] as Array<[string, any]>) expect(await a.call(k, p, { accountId: 'SYN_user' }), k).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    a.transport.script = 'ADMIN'; expect((await get()).data.total).toBe(1);
  }, 300000);

  it('installation isolation: a ledger in one installation is invisible in another, and an empty ledger exports as NOTHING_TO_EXPORT', async () => {
    const A = await setup(), B = await setup(); const ra = await A.collect(); await B.collect(); await A.seal(ra, 0);
    expect((await B.get()).data.total).toBe(0); expect(await B.a.call('ft_exportAttestationLedger_v1', {}, admin)).toMatchObject({ ok: false, code: 'NOTHING_TO_EXPORT' }); expect(await B.seal('job_doesnotexist', 0)).toMatchObject({ ok: false }); expect(policyKeys(B.a)).toEqual([]);
  }, 300000);
});
describe('LIMITED seals: an unverified chain anchor permits a provisional seal, never an attestation or a verified claim; reject and read stay possible', () => {
  it('real (unverifiable) anchor: seal is LIMITED and flagged in response, ledger read, display and export; attest refused ANCHOR_NOT_VERIFIED; reject works; pack match is never a verified MATCH', async () => {
    anchor.mode = 'REAL';
    try {
      const { a, collect, get, seal, decide } = await setup(); const run = await collect();
      const s = await seal(run, 0);
      expect(s, JSON.stringify(s).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', limited: true, seal: { runAnchorState: 'ANCHOR_UNVERIFIABLE', anchorAssurance: 'LIMITED' } } });
      expect(s.data.limitedNote).toMatch(/LIMITED[\s\S]*cannot be attested/);
      const g = (await get()).data; expect(g.seals[0]).toMatchObject({ state: 'OPEN', anchorAssurance: 'LIMITED', decisionAssurance: null });
      expect(JSON.stringify(g.display)).toMatch(/Open, LIMITED[\s\S]*not a verified-provenance claim/);
      const w = policyKeys(a).length;
      expect(await decide(1, 'ATTEST', 1)).toMatchObject({ ok: false, code: 'ANCHOR_NOT_VERIFIED' }); expect(policyKeys(a).length).toBe(w);
      const exOpen = (await a.call('ft_exportAttestationLedger_v1', {}, admin)).data; expect(exOpen.document.seals[0]).toMatchObject({ anchorAssurance: 'LIMITED' }); expect(exOpen.text).toMatch(/LIMITED/);
      expect(sealMatchesPack(exOpen.document, run, exOpen.document.seals[0].runContentHash)).toBe('MATCH_LIMITED');
      const r = await decide(1, 'REJECT', 1); expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', decision: { action: 'REJECT', runAnchorState: 'ANCHOR_UNVERIFIABLE', anchorAssurance: 'LIMITED' } } });
      expect((await get()).data.seals[0]).toMatchObject({ state: 'REJECTED' });
      const ex = (await a.call('ft_exportAttestationLedger_v1', {}, admin)).data; expect(verifyAttestationExport(JSON.parse(ex.text))).toEqual({ ok: true, reasons: [] });
      expect(sealMatchesPack(ex.document, run, ex.document.seals[0].runContentHash)).toBe('MATCH_LIMITED');   // rejected and limited is never a verified match
    } finally { anchor.mode = 'VERIFIED'; }
  }, 300000);
  it('verified anchor: seal is not limited, attest works, the verified attestation matches the pack as MATCH', async () => {
    const { a, collect, seal, decide } = await setup(); const run = await collect();
    expect(await seal(run, 0)).toMatchObject({ ok: true, data: { limited: false, limitedNote: null, seal: { anchorAssurance: 'VERIFIED' } } });
    expect(await decide(1, 'ATTEST', 1)).toMatchObject({ ok: true, data: { decision: { anchorAssurance: 'VERIFIED' } } });
    const ex = (await a.call('ft_exportAttestationLedger_v1', {}, admin)).data; expect(sealMatchesPack(ex.document, run, ex.document.seals[0].runContentHash)).toBe('MATCH');
  }, 300000);
});
async function collect2(s: Awaited<ReturnType<typeof setup>>) { return s.collect(); }
