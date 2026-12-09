/** Lane 3B: review decisions (kind DECISION). Hostile paths: idempotency, CAS, NOT_REVIEWABLE, identity, justification identifiers, clock regression, forged auth. */
import { describe, it, expect } from 'vitest';
import { validateGovernanceRecord, verifyLineage } from '../../../../src/domain/enterprise/governanceRecord';
import { DECISION_OUTCOMES, PAYLOAD_VALIDATORS } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, ACTOR_B, BASELINE, DAY, ITEM_1, ctx, harness, iso, item, POLICY } from '../../../__mocks__/decisions-fixtures';
import { completeCoverage, mkRef, RAW_ACCOUNT_IDS, RAW_EMAIL, coverageWith } from '../../../__mocks__/enterprise-fixtures';

describe('recordDecision: happy path', () => {
  it('binds the decision to the evidence reference, the project ID identity and the policy version, and emits audit data', async () => {
    const h = harness();
    const r = await h.decide();
    expect(r.status).toBe('APPLIED');
    const p = r.primary!.payload as any;
    expect(r.primary!.kind).toBe('DECISION');
    expect(p).toMatchObject({ reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'ACCEPT_RISK', sequence: 1, policyVersion: POLICY });
    expect(p.evidence).toMatchObject({ snapshotId: '100', contentHash: BASELINE.contentHash });
    expect(r.primary!.actor).toEqual(ACTOR_A);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ kind: 'DECISION_RECORD', capability: 'REVIEW', outcome: 'ALLOWED', subjectRef: r.primary!.recordId, evidenceContentHash: BASELINE.contentHash, reasonCode: null });
    expect(r.reevaluationTriggers).toEqual(['DECISION_ACCEPT_RISK']);
    expect(validateGovernanceRecord(r.primary, { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
  });
  it('accepts every outcome (non-ACCEPT_RISK outcomes carry no expiry)', async () => {
    for (const outcome of DECISION_OUTCOMES) {
      const h = harness();
      const r = await h.decide({ outcome, proposedExpiresAtUtc: outcome === 'ACCEPT_RISK' ? iso(Date.parse('2027-01-20T00:00:00.000Z')) : null });
      expect(r.status, outcome).toBe('APPLIED');
    }
  });
  it('a later decision supersedes the earlier one; history is preserved and the lineage verifies', async () => {
    const h = harness();
    const d1 = await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    h.clock.t += 1000;
    const d2 = await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
    expect(d2.status).toBe('APPLIED');
    expect(d2.primary!.supersedes).toEqual({ recordId: d1.primary!.recordId, contentHash: d1.primary!.contentHash });
    expect((d2.primary!.payload as any).sequence).toBe(2);
    const hist = await h.svc.queryHistory(ctx(ACTOR_A), ITEM_1, { cursor: null, limit: 10 });
    expect(hist.data!.items.map(i => i.kind)).toEqual(['DECISION', 'DECISION']);
    expect(verifyLineage([d1.primary, d2.primary], { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
  });
  it('returns a justification warning but still records', async () => {
    const h = harness();
    const r = await h.decide({ justification: 'Ask @platform-team about the migration plan.' });
    expect(r.status).toBe('APPLIED');
    expect(r.warnings).toEqual(['JUSTIFICATION_MAY_CONTAIN_PERSONAL_DATA']);
  });
});

describe('recordDecision: authorisation first', () => {
  it('a caller without the REVIEWER slot is denied and NOTHING is read or written', async () => {
    const h = harness();
    const r = await h.decide({}, ctx(ACTOR_A, ['APPROVER']));
    expect(r).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED', reasons: ['ROLE_NOT_ASSIGNED'] });
    expect(r.audit[0]).toMatchObject({ outcome: 'DENIED', reasonCode: 'AUTH_DENIED' });
    expect(h.store.stats.gets).toBe(0); expect(h.store.stats.transactions).toBe(0); expect(h.itemCalls.n).toBe(0);
  });
  it('a forged context (hand-built object, or a copy with an ALTERED field) is denied and its actor is not trusted; an identical copy of a genuine context is the same authority', async () => {
    const h = harness();
    const real = ctx(ACTOR_A, ['APPROVER']);
    for (const forged of [{ actor: ACTOR_A, roles: ['REVIEWER'] }, { ...real, roles: ['REVIEWER'] }, null, 0, 'REVIEWER']) {
      const r = await h.decide({}, forged);
      expect(r).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED' });
      expect(r.audit[0].actor).toEqual({ kind: 'NONE', ref: null });
    }
    expect(h.store.stats.gets).toBe(0);
    expect(await h.decide({}, { ...ctx(ACTOR_A, ['REVIEWER']) })).not.toMatchObject({ code: 'AUTH_DENIED' });   // identical copy inside its invocation: valid
  });
  it('an actor, roles or licence field smuggled into the request is refused, never honoured', async () => {
    const h = harness();
    for (const extra of [{ actor: ACTOR_B }, { roles: ['APPROVER'] }, { license: { active: true } }]) {
      const r = await h.decide(extra);
      expect(r).toMatchObject({ status: 'REFUSED', code: 'REQUEST_INVALID' });
      expect(r.reasons).toContain('REQUEST_UNKNOWN_FIELD');
    }
    expect(h.store.keys()).toEqual([]);
  });
});

describe('recordDecision: item and evidence gates', () => {
  it('a decision on a NOT_REVIEWABLE item is refused with the item reasons and writes nothing', async () => {
    const h = harness({ item: { state: 'NOT_REVIEWABLE', notReviewableReasons: ['BASELINE_COVERAGE_NOT_COMPLETE'] } });
    const r = await h.decide();
    expect(r).toMatchObject({ status: 'REFUSED', code: 'ITEM_NOT_REVIEWABLE', reasons: ['BASELINE_COVERAGE_NOT_COMPLETE'] });
    expect(h.store.keys()).toEqual([]);
  });
  it('an unknown item is refused', async () => {
    const h = harness();
    h.items.clear();
    expect(await h.decide()).toMatchObject({ status: 'REFUSED', code: 'ITEM_NOT_FOUND' });
  });
  it.each([
    ['partial dataset', mkRef({ coverage: coverageWith('projectRoles', 'PARTIAL') })],
    ['legacy snapshot', mkRef({ coverage: completeCoverage({ legacy: true, overall: 'UNKNOWN', datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } }) })],
    ['truncated history', mkRef({ coverage: completeCoverage({ historyTruncated: true }) })],
    ['missing project identity', mkRef({ coverage: completeCoverage({ projectIdentityPresent: false }) })],
  ])('baseline evidence insufficient (%s) is refused as EVIDENCE_INSUFFICIENT_FOR_DECISION (C12)', async (_n, ref) => {
    const h = harness({ item: { observedIn: ref } });
    const r = await h.decide({ expectedEvidenceContentHash: ref.contentHash });
    expect(r).toMatchObject({ status: 'REFUSED', code: 'EVIDENCE_INSUFFICIENT_FOR_DECISION' });
    expect(r.reasons.length).toBeGreaterThan(0);
    expect(h.store.keys()).toEqual([]);
  });
  it('a decision taken on a stale view (evidence hash changed) is refused', async () => {
    const h = harness();
    expect(await h.decide({ expectedEvidenceContentHash: 'f'.repeat(64) })).toMatchObject({ status: 'REFUSED', code: 'EVIDENCE_CHANGED' });
  });
  it('project key reuse: the same finding on a DIFFERENT project ID is a different item (identity mismatch), a rename keeps identity', async () => {
    const h = harness();
    expect(await h.decide({ projectId: '10002' })).toMatchObject({ status: 'REFUSED', code: 'ITEM_IDENTITY_MISMATCH' });
    expect(await h.decide({ findingId: 'OTHER_FINDING' })).toMatchObject({ status: 'REFUSED', code: 'ITEM_IDENTITY_MISMATCH' });
    // a renamed project keeps its ID: nothing about the key is part of the request or the record
    const ok = await h.decide();
    expect(ok.status).toBe('APPLIED');
    expect(JSON.stringify(ok.primary!.payload)).not.toMatch(/"(projectKey|key|keyLabel)"/);
  });
});

describe('recordDecision: justification and expiry', () => {
  it('refuses account ids and e-mail addresses in the justification, never echoing them into the result or audit', async () => {
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL]) {
      const h = harness();
      const r = await h.decide({ justification: `Agreed with ${bad} on the call` });
      expect(r).toMatchObject({ status: 'REFUSED', code: 'REQUEST_INVALID', reasons: ['JUSTIFICATION_CONTAINS_IDENTIFIER'] });
      expect(JSON.stringify(r)).not.toContain(bad);
      expect(h.store.keys()).toEqual([]);
    }
  });
  it('refuses too short and too long justification', async () => {
    const h = harness();
    expect((await h.decide({ justification: 'no' })).reasons).toEqual(['JUSTIFICATION_TOO_SHORT']);
    expect((await h.decide({ justification: 'x'.repeat(1001) })).reasons).toEqual(['JUSTIFICATION_TOO_LONG']);
  });
  it('ACCEPT_RISK needs an expiry inside the configured maximum; other outcomes must not carry one', async () => {
    const h = harness();
    expect((await h.decide({ proposedExpiresAtUtc: null })).reasons).toEqual(['EXPIRY_REQUIRED_FOR_ACCEPT_RISK']);
    expect((await h.decide({ proposedExpiresAtUtc: undefined })).reasons).toEqual(['EXPIRY_REQUIRED_FOR_ACCEPT_RISK']);
    expect(await h.decide({ proposedExpiresAtUtc: iso(h.clock.t + 91 * DAY) })).toMatchObject({ code: 'EXPIRY_EXCEEDS_MAXIMUM' });
    expect(await h.decide({ proposedExpiresAtUtc: iso(h.clock.t - 1) })).toMatchObject({ code: 'EXPIRY_NOT_IN_FUTURE' });
    expect((await h.decide({ proposedExpiresAtUtc: 'not-a-date' })).reasons).toEqual(['PROPOSED_EXPIRY_INVALID']);
    expect((await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: iso(h.clock.t + DAY) })).reasons).toEqual(['EXPIRY_ONLY_FOR_ACCEPT_RISK']);
    expect((await h.decide({ proposedExpiresAtUtc: iso(h.clock.t + 90 * DAY) })).status).toBe('APPLIED');
  });
  it('validates the request shape: outcome, ids, key and expected version', async () => {
    const h = harness();
    expect((await h.decide({ outcome: 'SHRUG' })).reasons).toContain('DECISION_OUTCOME_INVALID');
    expect((await h.decide({ reviewItemId: 'rvw_zz' })).reasons).toContain('REVIEW_ITEM_ID_INVALID');
    expect((await h.call('recordDecision', ctx(), { reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'DEFER', justification: 'Waiting for the vendor reply.', expectedEvidenceContentHash: BASELINE.contentHash, idempotencyKey: 'short', expectedHeadVersion: 0 })).reasons).toContain('IDEMPOTENCY_KEY_INVALID');
    expect((await h.decide({ expectedHeadVersion: -1, outcome: 'DEFER', proposedExpiresAtUtc: null })).reasons).toContain('EXPECTED_HEAD_VERSION_INVALID');
    expect((await h.svc.recordDecision(ctx(), null)).reasons).toContain('REQUEST_NOT_AN_OBJECT');
    expect(h.store.keys()).toEqual([]);
  });
});

describe('recordDecision: idempotency', () => {
  const same = { outcome: 'DEFER', proposedExpiresAtUtc: null, idempotencyKey: 'decision-key-0001' };
  it('replay of the same key and payload returns the STORED record and writes nothing', async () => {
    const h = harness();
    const first = await h.decide(same);
    const before = h.store.snapshot(); const tx = h.store.stats.transactions;
    h.clock.t += 5 * DAY;
    const again = await h.decide({ ...same, expectedHeadVersion: 0 });   // a retrying client still holds version 0
    expect(again.status).toBe('REPLAY');
    expect(again.primary).toEqual(first.primary);
    expect(again.audit).toEqual([]); expect(again.records).toEqual([]);
    expect(h.store.snapshot()).toEqual(before); expect(h.store.stats.transactions).toBe(tx);
  });
  it('the same key with a DIFFERENT payload is refused and writes nothing', async () => {
    const h = harness();
    await h.decide(same);
    const before = h.store.snapshot();
    const r = await h.decide({ ...same, outcome: 'CONFIRM_ACCESS', expectedHeadVersion: 0 });
    expect(r).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
    const r2 = await h.decide({ ...same, justification: 'A different justification entirely.', expectedHeadVersion: 0 });
    expect(r2).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect(h.store.snapshot()).toEqual(before);
  });
  it('the same key replayed by another actor is refused (a record is never handed to a different identity)', async () => {
    const h = harness();
    await h.decide(same);
    const r = await h.decide({ ...same, expectedHeadVersion: 0 }, ctx(ACTOR_B));
    expect(r).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
  it('the same key used for a different item is refused', async () => {
    const h = harness();
    h.items.set('rvw_' + '2'.repeat(32), item({ reviewItemId: 'rvw_' + '2'.repeat(32) }));
    await h.decide(same);
    const r = await h.call('recordDecision', ctx(), { reviewItemId: 'rvw_' + '2'.repeat(32), findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'DEFER', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: BASELINE.contentHash, ...same });
    expect(r).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
});

describe('recordDecision: compare-and-set and clock', () => {
  it('a stale expected version is a CONFLICT and writes nothing', async () => {
    const h = harness();
    await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    const before = h.store.snapshot();
    const r = await h.decide({ outcome: 'CONFIRM_ACCESS', proposedExpiresAtUtc: null, expectedHeadVersion: 0 });
    expect(r).toMatchObject({ status: 'CONFLICT', code: 'VERSION_CONFLICT', headVersion: 1 });
    expect(h.store.snapshot()).toEqual(before);
  });
  it('a clock that moves backwards is refused (no record dated before its predecessor)', async () => {
    const h = harness();
    await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    h.clock.t -= 1;
    const before = h.store.snapshot();
    const r = await h.decide({ outcome: 'CONFIRM_ACCESS', proposedExpiresAtUtc: null });
    expect(r).toMatchObject({ status: 'REFUSED', code: 'CLOCK_REGRESSION' });
    expect(h.store.snapshot()).toEqual(before);
  });
  it('an invalid clock value is refused', async () => {
    const h = harness();
    const c = ctx(ACTOR_A);
    for (const bad of [Number.NaN, -1, 1.5, 3e15 * 1000]) {
      h.clock.t = bad;
      expect(await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null }, c)).toMatchObject({ status: 'REFUSED', code: 'CLOCK_INVALID' });
    }
    expect(h.store.keys()).toEqual([]);
  });
});
