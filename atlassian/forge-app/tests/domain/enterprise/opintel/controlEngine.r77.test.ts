import { describe, it, expect } from 'vitest';
import { derivePseudonym, SYSTEM_JOB_ACTOR, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac, RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';
import {
  approve, buildRecommendation, countsAsRemediation, expireIfDue, handoffOf, isFail, markHandedOff, recordExecution, recordMonitoring, recordProof, recordVerification, reject,
  summarise, verifyRecommendation, CONTROL_STAGES, STAGE_OF_STATE, STATES, type Recommendation,
} from '../../../../src/domain/enterprise/opintel/controlEngine';

const A = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac()), B = derivePseudonym(RAW_ACCOUNT_IDS[1], testHmac());
const H = 'a'.repeat(64), H2 = 'b'.repeat(64);
const T0 = '2026-12-01T00:00:00.000Z', T1 = '2026-12-02T00:00:00.000Z', T2 = '2026-12-03T00:00:00.000Z', T3 = '2026-12-04T00:00:00.000Z', T4 = '2026-12-05T00:00:00.000Z';
const mk = (over: Record<string, unknown> = {}): Recommendation => {
  const r = buildRecommendation({ kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: 'fields', id: 'customfield_1', name: 'Budget' }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: H, fromRef: 'inv:1', toRef: 'inv:2' },
    rationale: 'r', evidence: ['e'], limitations: ['l'], proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T0, ...over } as never);
  if (isFail(r)) throw new Error(r.code); return r.rec;
};
const ok = <T extends { ok: boolean }>(x: T): T & { ok: true } => { if (!x.ok) throw new Error(JSON.stringify(x)); return x as never; };

describe('control engine: lifecycle DISCOVER..MONITOR with typed outcomes', () => {
  it('stages and states are fixed vocabularies and every state maps to a stage', () => {
    expect(CONTROL_STAGES).toEqual(['DISCOVER', 'ANALYSE', 'RECOMMEND', 'APPROVE', 'EXECUTE', 'VERIFY', 'PROVE', 'MONITOR']);
    for (const s of STATES) expect(CONTROL_STAGES).toContain(STAGE_OF_STATE[s]);
  });
  it('happy path: propose -> approve (different person) -> handoff -> execution -> independent read-back -> proof -> monitoring; counts as remediation only from VERIFIED', () => {
    let r = mk(); expect(r.lifecycle.state).toBe('PROPOSED'); expect(r.lifecycle.remediation.claimed).toBe(false); expect(countsAsRemediation(r)).toBe(false);
    r = ok(approve(r, A, T1)).rec; expect(r.lifecycle.state).toBe('APPROVED'); expect(r.lifecycle.approval?.boundTo).toBe(r.proposalHash); expect(countsAsRemediation(r)).toBe(false);
    const h = ok(handoffOf(r, T1)).handoff; expect(h).toMatchObject({ intent: 'RESTORE', scopeClass: 'WRITE_CONFIGURATION', requiresIndependentApproval: true, target: { section: 'fields', id: 'customfield_1' } });
    r = ok(markHandedOff(r, T1)).rec; expect(r.lifecycle.state).toBe('HANDED_OFF'); expect(countsAsRemediation(r)).toBe(false);
    r = ok(recordExecution(r, { proposalHash: r.proposalHash, outcome: 'APPLIED', receiptRef: 'wc_1', executedAtUtc: T2 }, T2)).rec; expect(r.lifecycle.state).toBe('EXECUTED_UNVERIFIED'); expect(countsAsRemediation(r)).toBe(false);
    r = ok(recordVerification(r, { observedEvidenceHash: H2, observedAtUtc: T3, independent: true, conditionHolds: true }, T3)).rec; expect(r.lifecycle.state).toBe('VERIFIED'); expect(countsAsRemediation(r)).toBe(true); expect(r.lifecycle.remediation.claimed).toBe(true);
    r = ok(recordProof(r, 'pack_1', T3)).rec; expect(r.lifecycle.state).toBe('PROVEN'); expect(countsAsRemediation(r)).toBe(true);
    r = ok(recordMonitoring(r, { conditionStillHolds: true, observedAtUtc: T4 }, T4)).rec; expect(r.lifecycle.state).toBe('MONITORING'); expect(countsAsRemediation(r)).toBe(true);
    r = ok(recordMonitoring(r, { conditionStillHolds: false, observedAtUtc: T4 }, T4)).rec; expect(r.lifecycle.state).toBe('REGRESSED'); expect(countsAsRemediation(r)).toBe(false); expect(r.lifecycle.remediation.claimed).toBe(false);
    expect(r.lifecycle.history.map((h) => h.to)).toEqual(['APPROVED', 'HANDED_OFF', 'EXECUTED_UNVERIFIED', 'VERIFIED', 'PROVEN', 'MONITORING', 'REGRESSED']);
  });
  it('NEGATIVE: identification, approval, handoff and an unverified execution never count as remediation (summary keeps them apart)', () => {
    const p = mk(), a = ok(approve(mk({ subject: { section: 'fields', id: 'customfield_2', name: null } }), A, T1)).rec;
    const h = ok(markHandedOff(ok(approve(mk({ subject: { section: 'fields', id: 'customfield_3', name: null } }), A, T1)).rec, T1)).rec;
    const e = ok(recordExecution(h, { proposalHash: h.proposalHash, outcome: 'APPLIED', receiptRef: 'wc_2', executedAtUtc: T2 }, T2)).rec;
    const s = summarise([p, a, h, e]); expect(s).toMatchObject({ identified: 4, approved: 3, executedUnverified: 1, remediatedVerified: 0 }); expect(s.statement).toMatch(/never remediation/);
  });
  it('NEGATIVE: self-approval, non-person approver, NONE proposer, expired approval and wrong state are refused with named codes', () => {
    const byA = mk({ proposedBy: A }); expect(approve(byA, A, T1)).toMatchObject({ ok: false, code: 'SELF_APPROVAL_REFUSED' });
    expect(approve(mk(), SYSTEM_JOB_ACTOR, T1)).toMatchObject({ code: 'APPROVER_NOT_A_PERSON' }); expect(approve(mk(), NO_ACTOR, T1)).toMatchObject({ code: 'APPROVER_NOT_A_PERSON' });
    expect(buildRecommendation({ kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: 'fields', id: 'x', name: null }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: H, fromRef: null, toRef: null }, rationale: 'r', evidence: [], limitations: [], proposedBy: NO_ACTOR, nowUtc: T0 })).toMatchObject({ code: 'PROPOSER_ABSENT' });
    expect(approve(mk({ ttlDays: 1 }), A, '2026-12-05T00:00:00.000Z')).toMatchObject({ code: 'PROPOSAL_EXPIRED' });
    expect(approve(mk(), A, 'not-a-time')).toMatchObject({ code: 'TIME_INVALID' });
    const ap = ok(approve(mk(), A, T1)).rec; expect(approve(ap, B, T1)).toMatchObject({ code: 'STATE_NOT_ALLOWED' }); expect(handoffOf(mk(), T1)).toMatchObject({ code: 'STATE_NOT_ALLOWED' });
  });
  it('NEGATIVE: a review-only recommendation is approvable (acknowledged) but never handed off', () => {
    const r = mk({ kind: 'DRIFT_REVIEW', intent: 'REVIEW_ONLY' }); expect(r.proposal).toMatchObject({ executable: false, scopeClass: 'NONE' });
    const ap = ok(approve(r, A, T1)).rec; expect(handoffOf(ap, T1)).toMatchObject({ ok: false, code: 'NOT_EXECUTABLE' }); expect(markHandedOff(ap, T1)).toMatchObject({ ok: false, code: 'NOT_EXECUTABLE' });
    expect(buildRecommendation({ kind: 'DRIFT_REVIEW', intent: 'REVIEW_ONLY', subject: { section: 'fields', id: 'x', name: null }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: H, fromRef: null, toRef: null }, change: { op: 'X' }, rationale: 'r', evidence: [], limitations: [], proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T0 })).toMatchObject({ code: 'CHANGE_ON_REVIEW_ONLY' });
  });
  it('NEGATIVE: a tampered proposal is detected (hash re-verified on every transition) and cannot be approved or handed off', () => {
    const r = mk(); const t = { ...r, proposal: { ...r.proposal, subject: { ...r.proposal.subject, id: 'customfield_999' } } };
    expect(verifyRecommendation(t)).toMatchObject({ ok: false, code: 'PROPOSAL_TAMPERED' }); expect(approve(t, A, T1)).toMatchObject({ code: 'PROPOSAL_TAMPERED' });
    const ap = ok(approve(r, A, T1)).rec; const forged = { ...ap, lifecycle: { ...ap.lifecycle, approval: { ...ap.lifecycle.approval!, boundTo: 'f'.repeat(64) } } };
    expect(handoffOf(forged, T1)).toMatchObject({ code: 'APPROVAL_NOT_BOUND' });
  });
  it('NEGATIVE: receipt for another proposal, earlier than approval, or with a hostile reference is refused; a FAILED receipt can never verify', () => {
    const h = ok(markHandedOff(ok(approve(mk(), A, T1)).rec, T1)).rec;
    expect(recordExecution(h, { proposalHash: 'c'.repeat(64), outcome: 'APPLIED', receiptRef: 'wc_1', executedAtUtc: T2 }, T2)).toMatchObject({ code: 'RECEIPT_FOR_OTHER_PROPOSAL' });
    expect(recordExecution(h, { proposalHash: h.proposalHash, outcome: 'APPLIED', receiptRef: 'wc_1', executedAtUtc: T0 }, T2)).toMatchObject({ code: 'RECEIPT_TIME_INVALID' });
    expect(recordExecution(h, { proposalHash: h.proposalHash, outcome: 'APPLIED', receiptRef: 'a b;drop', executedAtUtc: T2 }, T2)).toMatchObject({ code: 'RECEIPT_REF_INVALID' });
    const f = ok(recordExecution(h, { proposalHash: h.proposalHash, outcome: 'FAILED', receiptRef: 'wc_1', executedAtUtc: T2 }, T2)).rec; expect(f.lifecycle.state).toBe('EXECUTION_FAILED');
    expect(recordVerification(f, { observedEvidenceHash: H2, observedAtUtc: T3, independent: true, conditionHolds: true }, T3)).toMatchObject({ code: 'STATE_NOT_ALLOWED' });
  });
  it('NEGATIVE: verification needs an INDEPENDENT read AFTER the execution whose condition holds, and a PARTIAL execution can only fail', () => {
    const e = (outcome: 'APPLIED' | 'PARTIAL') => { const h = ok(markHandedOff(ok(approve(mk(), A, T1)).rec, T1)).rec; return ok(recordExecution(h, { proposalHash: h.proposalHash, outcome, receiptRef: 'wc_1', executedAtUtc: T2 }, T2)).rec; };
    expect(recordVerification(e('APPLIED'), { observedEvidenceHash: H2, observedAtUtc: T2, independent: true, conditionHolds: true }, T3)).toMatchObject({ code: 'READBACK_NOT_AFTER_EXECUTION' });
    expect(recordVerification(e('APPLIED'), { observedEvidenceHash: 'zz', observedAtUtc: T3, independent: true, conditionHolds: true }, T3)).toMatchObject({ code: 'EVIDENCE_HASH_INVALID' });
    const notIndep = ok(recordVerification(e('APPLIED'), { observedEvidenceHash: H2, observedAtUtc: T3, independent: false, conditionHolds: true }, T3)).rec; expect(notIndep.lifecycle.state).toBe('VERIFICATION_FAILED'); expect(countsAsRemediation(notIndep)).toBe(false); expect(notIndep.lifecycle.history.at(-1)?.code).toBe('READ_BACK_NOT_INDEPENDENT');
    const notHold = ok(recordVerification(e('APPLIED'), { observedEvidenceHash: H2, observedAtUtc: T3, independent: true, conditionHolds: false }, T3)).rec; expect(notHold.lifecycle.state).toBe('VERIFICATION_FAILED');
    const partial = ok(recordVerification(e('PARTIAL'), { observedEvidenceHash: H2, observedAtUtc: T3, independent: true, conditionHolds: true }, T3)).rec; expect(partial.lifecycle.state).toBe('VERIFICATION_FAILED'); expect(countsAsRemediation(partial)).toBe(false);
  });
  it('NEGATIVE: person data (account id, e-mail) cannot enter a proposal; unknown kind/intent/source mismatch/bad hash/bad subject/bad ttl are refused', () => {
    const base = { kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: 'fields', id: 'customfield_1', name: 'Budget' }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: H, fromRef: null, toRef: null }, rationale: 'r', evidence: [] as string[], limitations: [] as string[], proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T0 };
    const b = (o: Record<string, unknown>) => buildRecommendation({ ...base, ...o } as never);
    expect(b({ rationale: 'owner is jane.doe@example.com' })).toMatchObject({ code: 'PERSON_DATA_REFUSED' }); expect(b({ evidence: [RAW_ACCOUNT_IDS[1]] })).toMatchObject({ code: 'PERSON_DATA_REFUSED' });
    expect(b({ subject: { section: 'fields', id: 'x', name: RAW_ACCOUNT_IDS[0] } })).toMatchObject({ code: 'PERSON_DATA_REFUSED' }); expect(b({ change: { holder: 'jane.doe@example.com' }, intent: 'RESTORE' })).toMatchObject({ code: 'PERSON_DATA_REFUSED' });
    expect(b({ kind: 'NOPE' })).toMatchObject({ code: 'KIND_UNKNOWN' }); expect(b({ intent: 'CLEAN_UP' })).toMatchObject({ code: 'INTENT_NOT_ALLOWED_FOR_KIND' });
    expect(b({ basis: { ...base.basis, source: 'ACCESS_DRIFT' } })).toMatchObject({ code: 'BASIS_SOURCE_MISMATCH' }); expect(b({ basis: { ...base.basis, evidenceHash: 'x' } })).toMatchObject({ code: 'EVIDENCE_HASH_INVALID' });
    expect(b({ subject: { section: 'fields', id: '../../etc', name: null } })).toMatchObject({ code: 'SUBJECT_INVALID' }); expect(b({ ttlDays: 0 })).toMatchObject({ code: 'TTL_INVALID' }); expect(b({ nowUtc: 'x' })).toMatchObject({ code: 'TIME_INVALID' });
  });
  it('reject and lazy expiry reach terminal states; terminal states accept nothing', () => {
    const r = ok(reject(mk(), A, T1, 'NOT_WANTED')).rec; expect(r.lifecycle.state).toBe('REJECTED'); expect(approve(r, B, T1)).toMatchObject({ code: 'STATE_NOT_ALLOWED' });
    expect(reject(mk(), A, T1, 'bad code')).toMatchObject({ code: 'REASON_CODE_INVALID' });
    const e = ok(expireIfDue(mk({ ttlDays: 1 }), '2026-12-09T00:00:00.000Z')); expect(e.changed).toBe(true); expect(e.rec.lifecycle.state).toBe('EXPIRED'); expect(ok(expireIfDue(mk(), T1)).changed).toBe(false);
  });
  it('deterministic: same input gives the same id and hash; the module imports no infra, forge or write verb', async () => {
    expect(mk().recId).toBe(mk().recId); expect(mk({ nowUtc: T1 }).recId).not.toBe(mk().recId);
    const { readFileSync } = await import('node:fs');
    for (const f of ['controlEngine', 'driftRecommendations', 'changeImpact', 'duplicateUnused', 'accessRemediation', 'recertification', 'licenceInactivity']) {
      const src = readFileSync(new URL(`../../../../src/domain/enterprise/opintel/${f}.ts`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(src, f).not.toMatch(/@forge|infra\/|requestJira|fetch\(|\.put\(|\.post\(|asUser|asApp|writes\/|Date\.now|new Date\(\)/);
    }
  });
});
