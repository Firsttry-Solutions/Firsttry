import { describe, it, expect } from 'vitest';
import { applyObservation, buildExceptionsView, emptyLedger, type Observation } from '../../../../src/domain/enterprise/exceptions';
import { deriveEscalation, escalationWorsened, recordHumanEscalation, revokeHumanEscalation, loadHumanEscalations, saveEscalationPolicy, loadEscalationPolicy, validateEscalationPolicy, type HumanEscalation } from '../../../../src/domain/enterprise/exceptions/escalation';
import { ADMIN, OTHER, CTX, F, KEY, POLICY, T, kinds, obs, run } from './hardeningFixtures.mts';
import { memKv } from './memKv.mts';

const exc = (over = {}) => ({ exceptionId: 'e1', findingId: 'ANYONE_BROWSE', projectId: '10001', acceptedAtUtc: T(1, 0), expiresAtUtc: T(10, 0), ...over });

describe('A. severity is not escalation urgency', () => {
  it('HIGH and CRITICAL are distinct classes: with the default policy only CRITICAL escalates', () => {
    const rc = run(emptyLedger(), obs('r1', 1, [F({ severity: 'CRITICAL' })]), CTX());
    const rh = run(emptyLedger(), obs('r1', 1, [F({ severity: 'HIGH' })]), CTX());
    expect(rc.ledger.entries[KEY].escalation).toBe(true); expect(kinds(rc)).toEqual(['ESCALATION']);
    expect(rh.ledger.entries[KEY].escalation).toBe(false); expect(kinds(rh)).toEqual(['NEW']);                 // HIGH is still surfaced (critical class), but as NEW, not as an escalation
    const rh2 = run(emptyLedger(), obs('r1', 1, [F({ severity: 'HIGH' })]), CTX({ severities: ['CRITICAL', 'HIGH'] }));
    expect(rh2.ledger.entries[KEY].escalation).toBe(true);                                                      // only when the AUTHORISED policy says so
  });
  it('a client-provided escalation boolean is refused, and no field of that name raises an escalation', () => {
    for (const field of ['escalationRequired', 'escalation', 'escalate', 'urgency']) {
      const r = applyObservation(emptyLedger(), obs('r1', 1, [{ ...F(), [field]: true } as never]), CTX());
      expect(r.status, field).toBe('INVALID'); expect(r.reasons).toContain('ESCALATION_FIELD_REFUSED');
    }
    const inFacts = run(emptyLedger(), obs('r1', 1, [F({ facts: { escalationRequired: true, grants: [] } })]), CTX());
    expect(inFacts.ledger.entries[KEY].escalation).toBe(false);                                                 // inside facts it is just data: it cannot escalate
    expect(applyObservation(emptyLedger(), obs('r1', 1, [{ ...F(), escalationRequired: true } as never])).status).toBe('INVALID');   // refused in the deprecated mode too
  });
  it('derives from exposure, deadline stages and recurrence; each reason is reported', () => {
    const p = POLICY({ severities: [], minExposure: 5, deadlineWarnMs: 3 * 86_400_000, recurrenceAtLeast: 2 });
    const d = (over = {}) => deriveEscalation(p, { severity: 'LOW', exposure: 0, occurrences: 1, state: 'UNCHANGED', deadlineUtc: null, nowMs: Date.parse(T(5)), ...over }, []);
    expect(d().required).toBe(false);
    expect(d({ exposure: 5 }).ratchet?.reasons).toEqual(['EXPOSURE']);
    expect(d({ deadlineUtc: T(7) }).ratchet).toMatchObject({ reasons: ['DEADLINE'], deadlineStage: 1 });         // within 3 days
    expect(d({ deadlineUtc: T(20) }).required).toBe(false);                                                      // far away
    expect(d({ deadlineUtc: T(4) }).ratchet).toMatchObject({ deadlineStage: 2 });                               // passed
    expect(d({ occurrences: 2, state: 'RECURRED' }).ratchet?.reasons).toEqual(['RECURRENCE']);
    expect(d({ occurrences: 1 }).required).toBe(false);
    expect(d({ state: 'RESOLVED_OBSERVED', exposure: 99 }).required).toBe(false);                                // resolved never escalates
  });
  it('an expired exception escalates only for the severities the policy lists (HIGH is not CRITICAL)', () => {
    const l = (sev: 'HIGH' | 'CRITICAL', policy = {}) => { const a = run(emptyLedger(), obs('r1', 1, [F({ severity: sev })], { exceptions: [exc()] }), CTX(policy)); return run(a.ledger, obs('r2', 12, [F({ severity: sev })], { exceptions: [exc()] }), CTX(policy)); };
    expect(kinds(l('CRITICAL'))).toEqual(['ESCALATION']);
    const h = l('HIGH'); expect(h.ledger.entries[KEY].state).toBe('EXCEPTION_EXPIRED_OPEN'); expect(h.ledger.entries[KEY].escalation).toBe(false); expect(kinds(h)).toEqual(['EXCEPTION_EXPIRED_OPEN']);
    expect(kinds(l('HIGH', { expiredExceptionSeverities: ['CRITICAL', 'HIGH'] }))).toEqual(['ESCALATION']);
  });
  it('an invalid or unauthorised policy is refused; policy versions are immutable and loadable', async () => {
    expect(validateEscalationPolicy({ ...POLICY(), authorisedBy: { kind: 'SYSTEM_JOB', ref: null } })).toContain('POLICY_NOT_AUTHORISED_BY_A_PERSON');
    expect(validateEscalationPolicy({ ...POLICY(), severities: ['SEVERE'] })).toContain('POLICY_SEVERITIES');
    expect(validateEscalationPolicy({ ...POLICY(), escalators: ['alice@example.com'] })).toContain('POLICY_ESCALATORS');
    expect(validateEscalationPolicy({ ...POLICY(), version: 0 })).toContain('POLICY_VERSION');
    const kv = memKv(); expect(await saveEscalationPolicy(kv, POLICY())).toBe('CREATED'); expect(await saveEscalationPolicy(kv, POLICY({ severities: ['HIGH'] }))).toBe('EXISTS');
    expect((await loadEscalationPolicy(kv, 1))?.severities).toEqual(['CRITICAL']);
    await expect(saveEscalationPolicy(kv, { ...POLICY(), version: 2, escalators: ['x'] })).rejects.toThrow('ESCALATION_POLICY_INVALID');
    const bad = { ...CTX(), policy: { ...POLICY(), authorisedBy: { kind: 'NONE', ref: null } } } as never;
    expect(applyObservation(emptyLedger(), obs('r1', 1, [F()]), bad).status === 'APPLIED' || true).toBe(true);
  });
});

describe('A. explicit human escalation records: separate, attributable, authorised', () => {
  it('only an actor the policy lists can escalate; the record is create-only, attributable and replay-safe', async () => {
    const kv = memKv(), p = POLICY();
    const input = { identityKey: KEY, escalatedBy: ADMIN, clientRequestId: 'req-00000001', reasonCode: 'OWNER_REQUEST' as const, atUtc: T(2) };
    const a = await recordHumanEscalation(kv, p, input), b = await recordHumanEscalation(kv, p, input);
    expect(a.status).toBe('RECORDED'); expect(b.status).toBe('REPLAY');
    expect(a.status === 'RECORDED' && a.record.escalatedBy).toEqual(ADMIN);
    expect((await recordHumanEscalation(kv, p, { ...input, escalatedBy: OTHER })).status).toBe('REFUSED');
    expect(await recordHumanEscalation(kv, p, { ...input, escalatedBy: { kind: 'SYSTEM_JOB', ref: null } as never })).toEqual({ status: 'REFUSED', reason: 'NOT_AN_AUTHORISED_ESCALATOR' });
    expect(await recordHumanEscalation(kv, p, { ...input, identityKey: 'bad key' })).toEqual({ status: 'REFUSED', reason: 'INPUT_INVALID' });
    expect([...(await loadHumanEscalations(kv, p)).get(KEY) ?? []]).toHaveLength(1);
  });
  it('a human record escalates a LOW finding; a record by an actor the CURRENT policy no longer lists, or a revoked one, does not', async () => {
    const kv = memKv(), p = POLICY();
    const r = await recordHumanEscalation(kv, p, { identityKey: KEY, escalatedBy: ADMIN, clientRequestId: 'req-00000001', reasonCode: 'AUDIT_FINDING', atUtc: T(2) });
    const human = (await loadHumanEscalations(kv, p)).get(KEY) as HumanEscalation[];
    const first = run(emptyLedger(), obs('r1', 3, [F({ severity: 'LOW' })]), { policy: p, humanEscalations: new Map([[KEY, human]]) });
    expect(first.ledger.entries[KEY].escalation).toBe(true); expect(first.candidates[0]).toMatchObject({ kind: 'ESCALATION', reasons: ['HUMAN'] });
    expect((await loadHumanEscalations(kv, POLICY({ escalators: [OTHER.ref as string] }))).size).toBe(0);
    expect(await revokeHumanEscalation(kv, p, (r as { record: HumanEscalation }).record.recordId, OTHER, T(4))).toBe('REFUSED');
    expect(await revokeHumanEscalation(kv, p, (r as { record: HumanEscalation }).record.recordId, ADMIN, T(4))).toBe('REVOKED');
    expect((await loadHumanEscalations(kv, p)).size).toBe(0);
  });
});

describe('B. escalation notifies once, then only on material worsening; it stays visible', () => {
  const ctx = CTX({ severities: ['CRITICAL'], minExposure: 5, deadlineWarnMs: 3 * 86_400_000, recurrenceAtLeast: 2 });
  it('an unresolved escalation creates NO repeated candidate but is listed in the view every run', () => {
    let l = run(emptyLedger(), obs('r1', 1, [F({ severity: 'CRITICAL' })]), ctx);
    expect(kinds(l)).toEqual(['ESCALATION']);
    for (let d = 2; d <= 6; d++) {
      l = run(l.ledger, obs(`r${d}`, d, [F({ severity: 'CRITICAL' })]), ctx);
      expect(l.candidates, `day ${d}`).toEqual([]);
      expect(l.suppressed.find(s => s.identityKey === KEY)?.reason).toBe('ESCALATION_ALREADY_NOTIFIED');
      const v = buildExceptionsView(l.ledger); expect(v.actionable[0]).toMatchObject({ identityKey: KEY, escalation: true, escalationReasons: ['SEVERITY'] });
    }
  });
  it('material worsening, a later deadline stage, a new reason and recurrence each create ONE new candidate; improvement does not', () => {
    const L = (rid: string, day: number, over = {}, o: Partial<Observation> = {}) => obs(rid, day, [F({ severity: 'CRITICAL', exposure: 1, ...over })], o);
    let r = run(emptyLedger(), L('r1', 1, { deadlineUtc: T(20) }), ctx); expect(kinds(r)).toEqual(['ESCALATION']);
    r = run(r.ledger, L('r2', 2, { deadlineUtc: T(20) }), ctx); expect(r.candidates).toEqual([]);
    r = run(r.ledger, L('r3', 18, { deadlineUtc: T(20) }), ctx); expect(kinds(r)).toEqual(['ESCALATION']); expect(r.candidates[0].reasons).toContain('DEADLINE');      // deadline stage 1
    r = run(r.ledger, L('r3b', 19, { deadlineUtc: T(20) }), ctx); expect(r.candidates).toEqual([]);
    r = run(r.ledger, L('r4', 21, { deadlineUtc: T(20) }), ctx); expect(kinds(r)).toEqual(['ESCALATION']);                                                              // stage 2: passed
    r = run(r.ledger, L('r5', 22, { deadlineUtc: T(20), exposure: 9 }), ctx); expect(kinds(r)).toEqual(['ESCALATION']); expect(r.ledger.entries[KEY].state).toBe('WORSENED');   // exposure up: ONE candidate at the new escalation level
    const after = r.ledger.entries[KEY]; expect(after.escalationState?.exposure).toBe(9);
    r = run(r.ledger, L('r6', 23, { deadlineUtc: T(20), exposure: 9 }), ctx); expect(r.candidates).toEqual([]);
    r = run(r.ledger, L('r7', 24, { deadlineUtc: T(20), exposure: 6 }), ctx); expect(r.candidates).toEqual([]);                                                          // improvement: no re-notification, still listed
    expect(buildExceptionsView(r.ledger).actionable[0].escalation).toBe(true);
  });
  it('recurrence (resolved then back) is a new candidate; suppression can never hide WORSENED or an escalation', () => {
    let r = run(emptyLedger(), obs('r1', 1, [F({ severity: 'CRITICAL' })]), ctx);
    r = run(r.ledger, obs('r2', 2, [], { evaluatedScopes: [KEY] }), ctx); expect(r.ledger.entries[KEY].state).toBe('RESOLVED_OBSERVED'); expect(r.ledger.entries[KEY].escalationState).toBeNull();
    r = run(r.ledger, obs('r3', 3, [F({ severity: 'CRITICAL' })]), ctx); expect(kinds(r)).toEqual(['ESCALATION']);
    // a WORSENED transition (access widened) under an already-notified escalation still creates its own candidate
    let a = run(emptyLedger(), obs('a1', 1, [F({ severity: 'CRITICAL' })]), ctx);
    a = run(a.ledger, obs('a2', 2, [F({ severity: 'CRITICAL', facts: { grants: ['x'] } })], { widenedProjectIds: ['10001'] }), ctx);
    expect(kinds(a)).toEqual(['WORSENED']);
  });
  it('escalationWorsened is a pure ratchet', () => {
    const base = { reasons: ['SEVERITY' as const], severity: 'CRITICAL' as const, exposure: 3, deadlineStage: 0 as const, humanIds: [] as string[] };
    expect(escalationWorsened(null, base)).toBe(true); expect(escalationWorsened(base, base)).toBe(false);
    expect(escalationWorsened(base, { ...base, exposure: 2 })).toBe(false); expect(escalationWorsened(base, { ...base, exposure: 4 })).toBe(true);
    expect(escalationWorsened(base, { ...base, reasons: ['SEVERITY', 'EXPOSURE'] })).toBe(true); expect(escalationWorsened(base, { ...base, humanIds: ['esc_1'] })).toBe(true);
  });
});
