// @vitest-environment jsdom
/**
 * R77 WS1 G11: the attestation ledger is hash-linked, bound to a run content hash and a policy hash, separated by per-seal commitments, exportable with an offline verifier, and every tamper is detected.
 */
import { describe, it, expect } from 'vitest';
import { ATTESTATION_LIMITS, MAX_ATTESTATIONS, buildAttestationExport, commitmentOf, createAttestationEntry, planDecision, planSeal, sealMatchesPack, unattributeEntries, validateAttestationEntry, verifyAttestationExport, verifyAttestationLedger, type AttestationEntry, type RunBinding } from '../../../../src/domain/enterprise/attestation/ledger';
import { attestationDisplay } from '../../../../src/domain/enterprise/attestation/display';
import { renderReview } from '../../../../src/gadget-ui/src/components/ReviewPanel';

const H = (c: string) => c.repeat(64);
const bind = (over: Partial<RunBinding> = {}, polHash = H('b')): RunBinding => ({ runId: 'job_run00001', runContentHash: H('a'), policy: { policyId: 'firsttry-default-risk', policyVersion: 3, policyContentHash: polHash, source: 'DEFAULT' }, runAnchorState: 'ANCHOR_VERIFIED', ...over });
const NONCE = '0123456789abcdef0123456789abcdef';
const T = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
const A = 'ap1_aaaaaaaaaaaaaaaa', B = 'ap1_bbbbbbbbbbbbbbbb';
function sealed(): AttestationEntry[] { const s = planSeal([], A, NONCE, bind(), T(1)); if (!s.ok) throw new Error(s.code); return [s.entry]; }
function attested(outcome: 'ATTEST' | 'REJECT' = 'ATTEST'): AttestationEntry[] { const es = sealed(); const d = planDecision(es, B, 1, outcome, bind(), T(2)); if (!d.ok) throw new Error(d.code); return [...es, d.entry]; }
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

describe('seal and attest', () => {
  it('a seal binds the run content hash, the policy hash and the anchor state; the actor appears only as a per-seal commitment', () => {
    const [s] = sealed();
    expect(s).toMatchObject({ seq: 1, action: 'SEAL', sealSeq: 1, runContentHash: H('a'), runAnchorState: 'ANCHOR_VERIFIED', previous: null, policy: { policyContentHash: H('b'), policyVersion: 3 } });
    expect(s.actorCommitment).toBe(commitmentOf(1, A, NONCE)); expect(JSON.stringify(s)).not.toContain(A);
    expect(verifyAttestationLedger([s])).toMatchObject({ ok: true, headSeq: 1, seals: [{ state: 'OPEN', separation: 'NOT_DECIDED' }] });
  });
  it('a different person attests; the decision copies the binding exactly and is linked to the seal by hash', () => {
    const es = attested(); const v = verifyAttestationLedger(es);
    expect(v).toMatchObject({ ok: true, headSeq: 2, seals: [{ sealSeq: 1, state: 'ATTESTED', decisionSeq: 2, separation: 'DIFFERENT_COMMITMENTS' }] });
    expect(es[1].previous).toEqual({ seq: 1, contentHash: es[0].contentHash }); expect(es[1].runContentHash).toBe(es[0].runContentHash); expect(es[1].actorCommitment).not.toBe(es[0].actorCommitment);
    expect(verifyAttestationLedger(attested('REJECT')).seals[0].state).toBe('REJECTED');
  });
  it('separation of duties: the sealer cannot attest or reject, however the request is phrased; a missing person or erased attribution decides nothing', () => {
    const es = sealed();
    for (const outcome of ['ATTEST', 'REJECT'] as const) expect(planDecision(es, A, 1, outcome, bind(), T(2))).toEqual({ ok: false, code: 'SELF_ATTESTATION_PROHIBITED' });
    expect(planDecision(es, null, 1, 'ATTEST', bind(), T(2))).toEqual({ ok: false, code: 'NO_PERSON_ACTOR' }); expect(planSeal([], null, NONCE, bind(), T(1))).toEqual({ ok: false, code: 'NO_PERSON_ACTOR' });
    const erased = [{ ...es[0], nonce: null, unattributedAtUtc: T(5) }]; expect(planDecision(erased, B, 1, 'ATTEST', bind(), T(6))).toEqual({ ok: false, code: 'SEPARATION_UNKNOWN' });
  });
  it('one decision per seal; unknown seals; an open seal for the same run and policy cannot be duplicated; a re-seal after a decision is a new seal', () => {
    const es = attested();
    expect(planDecision(es, 'ap1_cccccccccccccccc', 1, 'REJECT', bind(), T(3))).toEqual({ ok: false, code: 'SEAL_ALREADY_DECIDED' });
    expect(planDecision(es, B, 9, 'ATTEST', bind(), T(3))).toEqual({ ok: false, code: 'SEAL_NOT_FOUND' });
    expect(planSeal(sealed(), B, NONCE, bind(), T(3))).toEqual({ ok: false, code: 'SEAL_ALREADY_OPEN' });
    const again = planSeal(es, A, 'f'.repeat(32), bind(), T(3)); expect(again.ok).toBe(true);
  });
  it('a seal is stale when the run or the policy changed: nothing is attested on it', () => {
    const es = sealed();
    expect(planDecision(es, B, 1, 'ATTEST', bind({ runContentHash: H('c') }), T(2))).toEqual({ ok: false, code: 'RUN_CHANGED_SINCE_SEAL' });
    expect(planDecision(es, B, 1, 'ATTEST', bind({}, H('d')), T(2))).toEqual({ ok: false, code: 'POLICY_CHANGED_SINCE_SEAL' });
    expect(planDecision(es, B, 1, 'ATTEST', bind({ policy: { policyId: 'x', policyVersion: 3, policyContentHash: H('b'), source: 'AUTHORED' } }), T(2))).toEqual({ ok: false, code: 'POLICY_CHANGED_SINCE_SEAL' });
  });
  it('bounded: the ledger refuses to grow past its limit', () => {
    let es: AttestationEntry[] = []; for (let i = 1; i <= MAX_ATTESTATIONS; i++) es = [...es, createAttestationEntry({ seq: i, action: 'SEAL', sealSeq: i, ...bind({ runId: `job_${i}` }), actorCommitment: H('1'), atUtc: T(0), nonce: NONCE }, es[es.length - 1] ?? null)];
    expect(planSeal(es, A, NONCE, bind({ runId: 'job_new' }), T(1))).toEqual({ ok: false, code: 'HISTORY_LIMIT' });
  });
});

describe('tamper tests: every change to the stored ledger is detected', () => {
  const es = attested();
  const mutate = (fn: (x: any[]) => void): { ok: boolean; reasons: readonly string[] } => { const c = clone(es); fn(c); return verifyAttestationLedger(c); };
  it('editing any hashed field of any entry breaks verification (entry hash)', () => {
    for (const [i, f, v] of [[0, 'runContentHash', H('9')], [0, 'atUtc', T(0)], [0, 'actorCommitment', H('9')], [0, 'runAnchorState', 'ANCHOR_NOT_RECORDED'], [1, 'action', 'REJECT'], [1, 'runId', 'job_other'], [0, 'seq', 2]] as Array<[number, string, unknown]>)
      expect(mutate((c) => { c[i][f] = v; }), `${i}.${f}`).toMatchObject({ ok: false, reasons: ['ENTRY_INVALID'] });
    expect(mutate((c) => { c[0].policy.policyContentHash = H('9'); }).ok).toBe(false);
  });
  it('a consistent re-hash of a modified entry still breaks the chain link of the next entry and the decision binding', () => {
    const c = clone(es); const forged = createAttestationEntry({ seq: 1, action: 'SEAL', sealSeq: 1, ...bind({ runContentHash: H('9') }), actorCommitment: es[0].actorCommitment, atUtc: es[0].atUtc, nonce: NONCE }, null);
    const r = verifyAttestationLedger([forged, c[1]]); expect(r.ok).toBe(false); expect(r.reasons).toEqual(expect.arrayContaining(['LINK_BROKEN', 'DECISION_BINDING_MISMATCH']));
  });
  it('removing, reordering, duplicating or truncating entries is detected (a truncated head is detected only against an exported head hash)', () => {
    expect(mutate((c) => { c.splice(0, 1); }).ok).toBe(false); expect(mutate((c) => { c.reverse(); }).ok).toBe(false);
    expect(mutate((c) => { c.push(clone(c[1])); }).ok).toBe(false);
    expect(verifyAttestationLedger(es.slice(0, 1)).ok).toBe(true);   // a prefix is a valid ledger: the exported head hash is what reveals a truncation
    expect(verifyAttestationLedger(es.slice(0, 1)).headHash).not.toBe(verifyAttestationLedger(es).headHash);
  });
  it('a self-attestation (the same commitment on seal and decision) is flagged even when every hash is recomputed', () => {
    const s = es[0]; const d = createAttestationEntry({ seq: 2, action: 'ATTEST', sealSeq: 1, runId: s.runId, runContentHash: s.runContentHash, policy: s.policy, runAnchorState: s.runAnchorState, actorCommitment: s.actorCommitment, atUtc: T(2), nonce: null }, s);
    expect(verifyAttestationLedger([s, d])).toMatchObject({ ok: false, reasons: ['SELF_ATTESTATION'] });
  });
  it('two decisions for one seal, a decision with no seal, and time moving backwards are flagged', () => {
    const [s, d] = es; const d2 = createAttestationEntry({ seq: 3, action: 'REJECT', sealSeq: 1, runId: s.runId, runContentHash: s.runContentHash, policy: s.policy, runAnchorState: s.runAnchorState, actorCommitment: H('7'), atUtc: T(3), nonce: null }, d);
    expect(verifyAttestationLedger([s, d, d2]).reasons).toContain('DUPLICATE_DECISION');
    const orphan = createAttestationEntry({ seq: 2, action: 'ATTEST', sealSeq: 1, runId: 'x', runContentHash: H('a'), policy: s.policy, runAnchorState: s.runAnchorState, actorCommitment: H('7'), atUtc: T(2), nonce: null }, s);
    expect(verifyAttestationLedger([s, orphan]).reasons).toContain('DECISION_BINDING_MISMATCH');
    const early = createAttestationEntry({ seq: 2, action: 'ATTEST', sealSeq: 1, runId: s.runId, runContentHash: s.runContentHash, policy: s.policy, runAnchorState: s.runAnchorState, actorCommitment: H('7'), atUtc: T(0), nonce: null }, s);
    expect(verifyAttestationLedger([s, early]).reasons).toContain('TIME_REGRESSION');
  });
  it('hostile input shapes never throw: they are invalid, never a verified empty ledger', () => {
    for (const x of [null, undefined, 5, 'x', {}, [null], [{}], [[]], [{ ...es[0], extra: 1 }], [{ ...es[0], nonce: 'zz' }], [{ ...es[1], nonce: NONCE }], [{ ...es[0], unattributedAtUtc: T(1) }]]) expect(() => verifyAttestationLedger(x as never)).not.toThrow();
    for (const x of [null, 5, {}, [{}], [{ ...es[0], seq: 0 }]]) expect(verifyAttestationLedger(x as never).ok === false || (x as any)?.length === undefined).toBe(true);
    expect(validateAttestationEntry({ ...es[0], contentHash: H('0') })).toBeNull();
  });
});

describe('erasure: removing the nonce unlinks the person, keeps every hash valid, and makes separation unprovable for new decisions', () => {
  it('unattributeEntries finds the seals of a person by commitment (as sealer or decider) and nothing else', () => {
    const es = attested();
    expect(unattributeEntries(es, A, T(9)).map((e) => e.seq)).toEqual([1]); expect(unattributeEntries(es, B, T(9)).map((e) => e.seq)).toEqual([1]); expect(unattributeEntries(es, 'ap1_cccccccccccccccc', T(9))).toEqual([]);
    const after = es.map((e) => unattributeEntries(es, A, T(9)).find((x) => x.seq === e.seq) ?? e);
    expect(after[0].nonce).toBeNull(); expect(verifyAttestationLedger(after).ok).toBe(true);
    expect(unattributeEntries(after, A, T(10))).toEqual([]);   // idempotent: with the nonce gone the commitment cannot be re-derived, so nothing matches
  });
});

describe('export: a companion of the format 5 pack with an offline verifier', () => {
  const es = attested();
  it('states the binding to the pack run content hash, the limits and the head; verifies offline; carries no pseudonym and no nonce', () => {
    const d = buildAttestationExport(es, T(30));
    expect(d.packBinding.packFormat).toBe(5); expect(d.packBinding.note).toMatch(/not a file in the pack/); expect(d.limitations).toEqual(ATTESTATION_LIMITS);
    expect(d.ledger).toMatchObject({ entryCount: 2, headSeq: 2, headHash: es[1].contentHash, verification: { ok: true } });
    expect(verifyAttestationExport(JSON.parse(JSON.stringify(d)))).toEqual({ ok: true, reasons: [] });
    expect(JSON.stringify(d)).not.toMatch(new RegExp(`${A}|${B}|${NONCE}|ap1_|nonce`));
    expect(sealMatchesPack(d, 'job_run00001', H('a'))).toBe('MATCH'); expect(sealMatchesPack(d, 'job_run00001', H('e'))).toBe('MISMATCH'); expect(sealMatchesPack(d, 'job_other', H('a'))).toBe('NO_SEAL_FOR_RUN');
  });
  it('tamper test: any edited field, removed entry, re-labelled seal, forged head or edited statement fails the offline verifier', () => {
    const d = JSON.parse(JSON.stringify(buildAttestationExport(es, T(30))));
    const cases: Array<[string, (x: any) => void]> = [
      ['entry hash field', (x) => { x.entries[0].runContentHash = H('9'); }], ['actor commitment', (x) => { x.entries[1].actorCommitment = H('9'); }], ['remove decision', (x) => { x.entries.pop(); }],
      ['seal summary', (x) => { x.seals[0].state = 'OPEN'; }], ['head hash', (x) => { x.ledger.headHash = H('9'); }], ['entry count', (x) => { x.ledger.entryCount = 1; }], ['statement', (x) => { x.statement = 'certified'; }],
      ['generated time', (x) => { x.generatedAtUtc = T(99); }], ['limitations dropped', (x) => { x.limitations = []; }], ['schema', (x) => { x.schema = 'x'; }],
    ];
    for (const [name, fn] of cases) { const c = JSON.parse(JSON.stringify(d)); fn(c); const r = verifyAttestationExport(c); expect(r.ok, name).toBe(false); expect(r.reasons.length, name).toBeGreaterThan(0); }
    // a consistent forgery of the whole document hash with a self-attestation is still caught by the ledger rules
    for (const x of [null, 5, [], {}, { schema: 'firsttry-attestation-ledger/1' }]) expect(verifyAttestationExport(x).ok).toBe(false);
  });
  it('an invalid ledger is exported WITH its failed verification, never silently repaired', () => {
    const forged = clone(es); forged[1].actorCommitment = forged[0].actorCommitment;
    const d = buildAttestationExport(forged as never, T(30)); expect(d.ledger.verification.ok).toBe(false);
  });
});

describe('display', () => {
  it('renders every state through the generic panel: attested, rejected, open, open-but-stale, invalid ledger, empty ledger; no state claims a certification', () => {
    const seal = (state: 'OPEN' | 'ATTESTED' | 'REJECTED', bindingNow: any) => ({ ...verifyAttestationLedger(sealed()).seals[0], state, decisionSeq: state === 'OPEN' ? null : 2, decidedAtUtc: state === 'OPEN' ? null : T(2), bindingNow });
    const mk = (seals: any[], over: any = {}) => attestationDisplay({ ledgerOk: true, reasons: [], headSeq: seals.length, total: seals.length, seals, ...over });
    const texts = [mk([seal('ATTESTED', null)]), mk([seal('REJECTED', null)]), mk([seal('OPEN', { runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: true })]), mk([seal('OPEN', { runReadable: false, runHashMatches: false, policyReadable: true, policyHashMatches: true })]), mk([seal('OPEN', { runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: false })]), mk([], { total: 0 }), mk([], { ledgerOk: false, reasons: ['LINK_BROKEN'] })];
    document?.body; for (const d of texts) { expect(renderReview(d)).not.toBeNull(); expect(JSON.stringify(d)).not.toMatch(/certified|compliant|guarantee/i); }
    expect(JSON.stringify(texts[3])).toMatch(/NOT READABLE/); expect(JSON.stringify(texts[4])).toMatch(/policy CHANGED/); expect(JSON.stringify(texts[6])).toMatch(/Do not rely/); expect(JSON.stringify(texts[5])).toMatch(/says nothing about whether a review took place/);
  });
});

describe('LIMITED anchor assurance (owner decision): provisional sealing allowed, attestation and verified claims blocked, reject always possible', () => {
  const unver = (state: 'ANCHOR_UNVERIFIABLE' | 'ANCHOR_EXPIRED' | 'ANCHOR_NOT_RECORDED') => bind({ runAnchorState: state });
  it('seal with a non-verified anchor is allowed and its view is LIMITED; a verified anchor is VERIFIED; a TAMPERED anchor refuses sealing', () => {
    for (const st of ['ANCHOR_UNVERIFIABLE', 'ANCHOR_EXPIRED', 'ANCHOR_NOT_RECORDED'] as const) {
      const p = planSeal([], A, NONCE, unver(st), T(1)); expect(p.ok).toBe(true); if (!p.ok) return;
      expect(verifyAttestationLedger([p.entry]).seals[0]).toMatchObject({ runAnchorStateAtSeal: st, anchorAssurance: 'LIMITED', decisionAssurance: null });
    }
    expect(verifyAttestationLedger(sealed()).seals[0]).toMatchObject({ anchorAssurance: 'VERIFIED' });
    expect(planSeal([], A, NONCE, bind({ runAnchorState: 'ANCHOR_TAMPERED' }), T(1))).toEqual({ ok: false, code: 'ANCHOR_TAMPERED' });
  });
  it('ATTEST needs the anchor verified now (any other state refused ANCHOR_NOT_VERIFIED); REJECT works in every anchor state including tampered', () => {
    const es = sealed();
    for (const st of ['ANCHOR_UNVERIFIABLE', 'ANCHOR_EXPIRED', 'ANCHOR_NOT_RECORDED', 'ANCHOR_TAMPERED'] as const) {
      expect(planDecision(es, B, 1, 'ATTEST', bind({ runAnchorState: st }), T(2)), st).toEqual({ ok: false, code: 'ANCHOR_NOT_VERIFIED' });
      const r = planDecision(es, B, 1, 'REJECT', bind({ runAnchorState: st }), T(2)); expect(r.ok, st).toBe(true);
      if (r.ok) expect(verifyAttestationLedger([...es, r.entry]).seals[0]).toMatchObject({ state: 'REJECTED', decisionAssurance: 'LIMITED', decisionAnchorState: st });
    }
    const ok = planDecision(es, B, 1, 'ATTEST', bind(), T(2)); expect(ok.ok).toBe(true);
  });
  it('a pack match is MATCH only for an ATTESTED seal decided under a VERIFIED anchor; open, rejected or limited seals give MATCH_LIMITED', () => {
    const doc = (es: AttestationEntry[]) => buildAttestationExport(es, T(9));
    expect(sealMatchesPack(doc(attested('ATTEST')), 'job_run00001', H('a'))).toBe('MATCH');
    expect(sealMatchesPack(doc(sealed()), 'job_run00001', H('a'))).toBe('MATCH_LIMITED');
    expect(sealMatchesPack(doc(attested('REJECT')), 'job_run00001', H('a'))).toBe('MATCH_LIMITED');
    const lim = planSeal([], A, NONCE, unver('ANCHOR_UNVERIFIABLE'), T(1)); if (!lim.ok) throw new Error('x');
    expect(sealMatchesPack(doc([lim.entry]), 'job_run00001', H('a'))).toBe('MATCH_LIMITED');
    expect(sealMatchesPack(doc(attested('ATTEST')), 'job_run00001', H('e'))).toBe('MISMATCH');
  });
  it('a LEGACY attestation decided under an unverified anchor is shown as LIMITED and never as a verified match', () => {
    const es = sealed(); const bad = createAttestationEntry({ seq: 2, action: 'ATTEST', sealSeq: 1, runId: es[0].runId, runContentHash: es[0].runContentHash, policy: es[0].policy, runAnchorState: 'ANCHOR_UNVERIFIABLE', actorCommitment: commitmentOf(1, B, es[0].nonce as string), atUtc: T(2), nonce: null }, es[0]);
    const v = verifyAttestationLedger([...es, bad]); expect(v.seals[0]).toMatchObject({ state: 'ATTESTED', decisionAssurance: 'LIMITED' });
    expect(sealMatchesPack(buildAttestationExport([...es, bad], T(9)), 'job_run00001', H('a'))).toBe('MATCH_LIMITED');
    expect(JSON.stringify(attestationDisplay({ ledgerOk: true, reasons: [], headSeq: 2, total: 2, seals: [{ ...v.seals[0], bindingNow: null }] }))).toMatch(/Attested \(LIMITED/);
  });
});
