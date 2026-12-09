/** Lane 3B: verified remediation (kind VERIFICATION). VERIFIED only from fresh, sufficient, identity-matched evidence showing the risky condition gone. */
import { describe, it, expect } from 'vitest';
import { PAYLOAD_VALIDATORS, evaluateVerification } from '../../../../src/domain/enterprise/decisions';
import { createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { ACTOR_A, BASELINE, DAY, FRESH, ITEM_1, ctx, harness, iso, item, resolvedObs, type Harness } from '../../../__mocks__/decisions-fixtures';
import { completeCoverage, coverageWith, mkRef } from '../../../__mocks__/enterprise-fixtures';

/** decision REMEDIATION_PLANNED -> remediation OPEN -> PENDING_VERIFICATION, 5 days before the fresh evidence */
async function ready(h: Harness) {
  await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
  h.clock.t += 1000;
  await h.plan();
  h.clock.t += 1000;
  await h.plan({ status: 'PENDING_VERIFICATION' });
  h.clock.t += 1000;
}
const risk = async (h: Harness) => (await h.svc.getItemStatus(ctx(), ITEM_1)).data!;
const kinds = (h: Harness, k: string) => h.store.keys().filter(x => x.includes(`:${k}:`));

describe('VERIFIED', () => {
  it('is recorded only with sufficient, fresh, identity-matched evidence; the remediation record is appended in the SAME transaction', async () => {
    const h = harness(); await ready(h);
    const tx = h.store.stats.committed;
    const r = await h.verify(resolvedObs());
    expect(r.status).toBe('APPLIED');
    expect(r.primary!.kind).toBe('VERIFICATION');
    expect(r.primary!.payload).toMatchObject({ outcome: 'VERIFIED', reasonCodes: [], lifecycleState: 'RESOLVED_VERIFIED', projectId: '10001', candidateSnapshotId: '200', observedIn: { snapshotId: '100' } });
    expect((r.primary!.payload as any).evidence).toMatchObject({ snapshotId: '200', contentHash: 'b'.repeat(64) });
    expect(r.records.map(x => x.kind)).toEqual(['VERIFICATION', 'REMEDIATION']);
    expect(h.store.stats.committed).toBe(tx + 1);                                          // ONE transaction for both records
    expect(r.records[1].payload).toMatchObject({ status: 'VERIFIED', statusReasonCode: 'VERIFICATION_VERIFIED', verification: { recordId: r.primary!.recordId, contentHash: r.primary!.contentHash } });
    expect(r.audit).toHaveLength(2);
    expect(r.reevaluationTriggers).toEqual(['VERIFICATION_VERIFIED']);
    expect(h.observeCalls[0]).toEqual({ reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', baselineSnapshotId: '100', candidateSnapshotId: '200' });
    const s = await risk(h);
    expect(s.riskStatus).toBe('RESOLVED_VERIFIED');
    expect(s.remediation!.state).toBe('VERIFIED');
    expect(s.verification).toMatchObject({ outcome: 'VERIFIED' });
  });
  it('with no remediation record independence is UNDETERMINABLE under the default policy (R76b), so a verification alone is refused', async () => {
    const h = harness();
    await h.decide({ outcome: 'CONFIRM_ACCESS', proposedExpiresAtUtc: null }); h.clock.t += 1000;
    const r = await h.verify(resolvedObs());
    // R76b: the default policy needs an INDEPENDENT reviewer (priority unknown = safe side); with nobody on record as having acted, independence cannot be established, so it is refused, never counted
    expect(r).toMatchObject({ status: 'REFUSED', code: 'INDEPENDENCE_UNDETERMINABLE', reasons: ['NO_INVOLVED_PERSON_ON_RECORD'] });
  });
  it('a manual remediation update after VERIFIED is refused', async () => {
    const h = harness(); await ready(h); await h.verify(resolvedObs());
    expect(await h.plan({ status: 'OPEN' })).toMatchObject({ code: 'REMEDIATION_ALREADY_VERIFIED' });
  });
});

describe('NOT_VERIFIABLE with reason codes, never VERIFIED', () => {
  const cases: Array<[string, any, string[]]> = [
    ['evidence missing', { availability: 'MISSING' }, ['EVIDENCE_MISSING']],
    ['evidence inaccessible', { availability: 'INACCESSIBLE' }, ['EVIDENCE_INACCESSIBLE']],
    ['malformed evidence reference', resolvedObs({ evidenceRef: { snapshotId: '200' } }), ['EVIDENCE_MALFORMED']],
    ['evidence of the wrong type', resolvedObs({ evidenceRef: 'oops' as any }), ['EVIDENCE_MALFORMED']],
    ['unknown availability', { availability: 'WHATEVER' } as any, ['EVIDENCE_MALFORMED']],
    ['legacy snapshot', resolvedObs({ evidenceRef: FRESH({ coverage: completeCoverage({ legacy: true, overall: 'UNKNOWN', datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } }) }) }), ['EVIDENCE_LEGACY', 'DATASET_NOT_COMPLETE_ACCOUNTS', 'DATASET_NOT_COMPLETE_PROJECTS', 'DATASET_NOT_COMPLETE_PROJECT_SCHEME_MAPPING', 'DATASET_NOT_COMPLETE_PROJECT_ROLES', 'DATASET_NOT_COMPLETE_PERMISSION_SCHEMES']],
    ['partial dataset', resolvedObs({ evidenceRef: FRESH({ coverage: coverageWith('projectRoles', 'PARTIAL') }) }), ['DATASET_NOT_COMPLETE_PROJECT_ROLES']],
    ['unknown dataset', resolvedObs({ evidenceRef: FRESH({ coverage: coverageWith('permissionSchemes', 'UNKNOWN') }) }), ['DATASET_NOT_COMPLETE_PERMISSION_SCHEMES']],
    ['failed dataset', resolvedObs({ evidenceRef: FRESH({ coverage: coverageWith('projectSchemeMapping', 'FAILED') }) }), ['DATASET_NOT_COMPLETE_PROJECT_SCHEME_MAPPING']],
    ['truncated history', resolvedObs({ evidenceRef: FRESH({ coverage: completeCoverage({ historyTruncated: true }) }) }), ['EVIDENCE_TRUNCATED']],
    ['missing project identity', resolvedObs({ evidenceRef: FRESH({ coverage: completeCoverage({ projectIdentityPresent: false }) }) }), ['PROJECT_IDENTITY_MISSING']],
    ['scheduled app evidence with an incomplete dataset', resolvedObs({ evidenceRef: FRESH({ collectionContext: 'SCHEDULED_APP', coverage: coverageWith('projects', 'PARTIAL', { projectsBasis: 'APP_LISTING_ONLY' }) }) }), ['DATASET_NOT_COMPLETE_PROJECTS', 'EVIDENCE_SCHEDULED_APP_INCOMPLETE']],
    ['stale evidence', resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-11-20T10:00:00.000Z' }) }), ['EVIDENCE_STALE']],
    ['evidence from the future', resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-12-07T10:00:00.000Z' }) }), ['EVIDENCE_FROM_FUTURE']],
    ['evidence older than the baseline', resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-10-01T10:00:00.000Z' }) }), ['EVIDENCE_NOT_AFTER_OBSERVATION', 'EVIDENCE_STALE']],
    ['the baseline snapshot itself', resolvedObs({ evidenceRef: BASELINE }), ['EVIDENCE_NOT_AFTER_OBSERVATION', 'EVIDENCE_NOT_A_NEW_OBSERVATION', 'EVIDENCE_STALE']],
    ['same content under another snapshot id (no observed change)', resolvedObs({ evidenceRef: FRESH({ contentHash: BASELINE.contentHash }) }), ['EVIDENCE_NOT_A_NEW_OBSERVATION']],
    ['project ID mismatch (key reuse by another project)', resolvedObs({ projectId: '10002' }), ['PROJECT_IDENTITY_MISMATCH']],
    ['finding mismatch', resolvedObs({ findingId: 'OTHER_FINDING' }), ['FINDING_IDENTITY_MISMATCH']],
    ['unknown lifecycle state', resolvedObs({ lifecycleState: 'DONE' }), ['LIFECYCLE_STATE_UNKNOWN']],
    ['project no longer visible', resolvedObs({ lifecycleState: 'NOT_VISIBLE' }), ['PROJECT_NOT_VISIBLE']],
    ['classifier says verification failed', resolvedObs({ lifecycleState: 'VERIFICATION_FAILED' }), ['LIFECYCLE_VERIFICATION_FAILED']],
    ['classifier says coverage incomplete', resolvedObs({ lifecycleState: 'COVERAGE_INCOMPLETE' }), ['LIFECYCLE_COVERAGE_INCOMPLETE']],
  ];
  it.each(cases)('%s', async (_name, obs, codes) => {
    const h = harness(); await ready(h);
    const r = await h.verify(obs);
    expect(r.status).toBe('APPLIED');
    expect((r.primary!.payload as any).outcome).toBe('NOT_VERIFIABLE');
    expect((r.primary!.payload as any).reasonCodes).toEqual([...codes].sort());
    expect(r.records.map(x => x.kind)).toEqual(['VERIFICATION']);                       // remediation untouched
    const s = await risk(h);
    expect(s.riskStatus).not.toBe('RESOLVED_VERIFIED');
    expect(s.remediation!.state).toBe('PENDING_VERIFICATION');
  });
  it('the stored record never claims VERIFIED even when only one condition fails', async () => {
    const h = harness(); await ready(h);
    const r = await h.verify(resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-11-20T10:00:00.000Z' }) }));
    expect(JSON.stringify(r.primary)).not.toContain('"outcome":"VERIFIED"');
    expect((await risk(h)).riskStatus).toBe('NOT_VERIFIABLE');
  });
  it('freshness window is injected configuration', async () => {
    const h = harness({ config: { verificationMaxAgeMs: 30 * DAY } }); await ready(h);
    const r = await h.verify(resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-11-20T10:00:00.000Z' }) }));
    expect((r.primary!.payload as any).outcome).toBe('VERIFIED');
    expect(() => harness({ config: { verificationMaxAgeMs: 0 } })).toThrow('DECISION_CONFIG_INVALID');
  });
  it('a port failure other than MISSING/INACCESSIBLE propagates and writes nothing', async () => {
    const h = harness(); await ready(h);
    const before = h.store.snapshot();
    await expect(h.verify(new Error('EVIDENCE_PORT_DOWN'))).rejects.toThrow('EVIDENCE_PORT_DOWN');
    expect(h.store.snapshot()).toEqual(before);
  });
});

describe('STILL_PRESENT and REGRESSED', () => {
  it('risk still present: STILL_PRESENT, remediation FAILED_VERIFICATION, never resolved', async () => {
    const h = harness(); await ready(h);
    const r = await h.verify(resolvedObs({ lifecycleState: 'RISK_REMAINS' }));
    expect((r.primary!.payload as any).outcome).toBe('STILL_PRESENT');
    expect(r.records[1].payload).toMatchObject({ status: 'FAILED_VERIFICATION', statusReasonCode: 'VERIFICATION_STILL_PRESENT' });
    const s = await risk(h);
    expect(s.riskStatus).toBe('RISK_OPEN'); expect(s.remediation!.state).toBe('FAILED_VERIFICATION');
    // and it may be reworked manually
    h.clock.t += 1000;
    expect((await h.plan({ status: 'IN_PROGRESS' })).status).toBe('APPLIED');
  });
  it('regression after VERIFIED appends REGRESSED, reopens the remediation and never mutates the earlier records', async () => {
    const h = harness(); await ready(h);
    const v = await h.verify(resolvedObs());
    const verifiedKey = h.store.keys().find(k => k.endsWith(v.primary!.recordId))!;
    const frozen = JSON.stringify(h.store.snapshot()[verifiedKey]);
    h.clock.t += 2 * DAY;
    const later = FRESH({ snapshotId: '300', contentHash: 'c'.repeat(64), collectedAtUtc: iso(h.clock.t - 1000) });
    const r = await h.verify(resolvedObs({ evidenceRef: later, lifecycleState: 'RISK_REMAINS' }), { candidateSnapshotId: '300' });
    expect(r.status).toBe('APPLIED');
    expect(r.primary!.payload).toMatchObject({ outcome: 'REGRESSED', lifecycleState: 'RISK_REMAINS', priorVerification: { recordId: v.primary!.recordId } });
    expect(r.primary!.supersedes!.recordId).toBe(v.primary!.recordId);
    expect(r.records[1].payload).toMatchObject({ status: 'OPEN', statusReasonCode: 'VERIFICATION_REGRESSED' });
    expect(r.reevaluationTriggers).toEqual(['VERIFICATION_REGRESSED']);
    expect(JSON.stringify(h.store.snapshot()[verifiedKey])).toBe(frozen);
    const s = await risk(h);
    expect(s.riskStatus).toBe('RISK_OPEN');
    expect(s.remediation!.state === 'OPEN' || s.remediation!.state === 'OVERDUE').toBe(true);
    expect(s.verification!.outcome).toBe('REGRESSED');
  });
  it('regression evidence that is not newer than the verified evidence is NOT_VERIFIABLE, and VERIFIED stands', async () => {
    const h = harness(); await ready(h);
    await h.verify(resolvedObs());
    h.clock.t += DAY;
    const older = FRESH({ snapshotId: '250', contentHash: 'c'.repeat(64), collectedAtUtc: '2026-12-05T09:00:00.000Z' });
    const r = await h.verify(resolvedObs({ evidenceRef: older, lifecycleState: 'RISK_REMAINS' }), { candidateSnapshotId: '250' });
    expect((r.primary!.payload as any)).toMatchObject({ outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_NOT_AFTER_PRIOR_VERIFICATION'] });
    expect((await risk(h)).riskStatus).toBe('RESOLVED_VERIFIED');
  });
  it('a verified outcome goes stale: after the freshness window the status falls back to NOT_VERIFIABLE', async () => {
    const h = harness(); await ready(h);
    await h.verify(resolvedObs());
    h.clock.t += 20 * DAY;
    expect((await risk(h)).riskStatus).toBe('NOT_VERIFIABLE');
  });
});

describe('verification idempotency, authorisation and stored-record integrity', () => {
  it('replay returns the stored verification; a different candidate under the same key conflicts', async () => {
    const h = harness(); await ready(h);
    const a = await h.verify(resolvedObs(), { idempotencyKey: 'verification-key1' });
    const calls = h.observeCalls.length;
    const b = await h.verify(resolvedObs(), { idempotencyKey: 'verification-key1', expectedHeadVersion: 3 });
    expect(b.status).toBe('REPLAY'); expect(b.primary).toEqual(a.primary);
    expect(h.observeCalls.length).toBe(calls);                                     // replay does not re-observe
    expect(await h.verify(resolvedObs(), { idempotencyKey: 'verification-key1', candidateSnapshotId: '999', expectedHeadVersion: 3 })).toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
  it('is restricted to the REMEDIATION_MANAGER slot and a forged context is denied', async () => {
    const h = harness(); await ready(h);
    expect(await h.verify(resolvedObs(), {}, ctx(ACTOR_A, ['REVIEWER']))).toMatchObject({ code: 'AUTH_DENIED' });
    expect(await h.verify(resolvedObs(), {}, { actor: ACTOR_A, roles: ['REMEDIATION_MANAGER'] })).toMatchObject({ code: 'AUTH_DENIED' });
    expect(h.observeCalls).toHaveLength(0);
  });
  it('rejects a hand-crafted VERIFIED record without sufficient evidence (validator re-checks on every record)', () => {
    const base = { reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', candidateSnapshotId: '200', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-11-01T10:00:00.000Z' }, policyVersion: { policyId: 'p', version: 1, contentHash: 'd'.repeat(64) }, priorVerification: null, remediation: null };
    const mk = (over: Record<string, unknown>) => createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: 'crafted-key-0001', createdAtUtc: '2026-12-06T10:00:00.000Z', actor: ACTOR_A, payload: { payloadVersion: 1, outcome: 'VERIFIED', reasonCodes: [], lifecycleState: 'RESOLVED_VERIFIED', evidence: FRESH(), requestFingerprint: '0'.repeat(64), ...base, ...over } }, { payloadValidators: PAYLOAD_VALIDATORS });
    const noEvidence = mk({ evidence: null });
    expect(noEvidence.ok).toBe(false);
    expect(noEvidence.errors).toContain('CONCLUSIVE_OUTCOME_REQUIRES_SUFFICIENT_EVIDENCE');
    expect(mk({ evidence: FRESH({ coverage: coverageWith('projects', 'PARTIAL') }) }).errors).toContain('CONCLUSIVE_OUTCOME_REQUIRES_SUFFICIENT_EVIDENCE');
    expect(mk({ evidence: BASELINE }).errors).toEqual(expect.arrayContaining(['VERIFICATION_EVIDENCE_NOT_AFTER_OBSERVATION', 'VERIFICATION_EVIDENCE_NOT_A_NEW_OBSERVATION']));
    expect(mk({ lifecycleState: 'RISK_REMAINS' }).errors).toContain('VERIFIED_REQUIRES_OBSERVED_CHANGE');
    expect(mk({ reasonCodes: ['EVIDENCE_STALE'] }).errors).toContain('CONCLUSIVE_OUTCOME_MUST_NOT_CARRY_REASON_CODES');
    expect(mk({ outcome: 'NOT_VERIFIABLE', reasonCodes: [] }).errors).toContain('NOT_VERIFIABLE_REQUIRES_REASON_CODES');
    expect(mk({ outcome: 'REGRESSED', lifecycleState: 'RISK_REMAINS' }).errors).toContain('REGRESSED_REQUIRES_PRIOR_VERIFICATION');
  });
  it('a stored VERIFIED record tampered to drop its evidence fails the ledger load closed', async () => {
    const h = harness(); await ready(h);
    const v = await h.verify(resolvedObs());
    const key = h.store.keys().find(k => k.endsWith(v.primary!.recordId))!;
    const cell = JSON.parse(h.store.snapshot()[key].value);
    cell.payload.evidence = null;
    await h.store.transact([{ key, expectVersion: 1, value: JSON.stringify(cell) }]);
    const s = await h.svc.getItemStatus(ctx(), ITEM_1);
    expect(s).toMatchObject({ status: 'REFUSED', code: 'LEDGER_RECORD_INVALID' });
    expect(await h.plan({ status: 'OPEN' })).toMatchObject({ status: 'REFUSED', code: 'LEDGER_RECORD_INVALID' });
  });
});

describe('evaluateVerification (pure)', () => {
  const base = (over: Record<string, unknown> = {}) => ({ item: item(), observation: resolvedObs(), prior: null, nowMs: Date.parse('2026-12-06T10:00:00.000Z'), maxAgeMs: 14 * DAY, ...over }) as any;
  it('is a pure function of its inputs', () => {
    expect(evaluateVerification(base())).toEqual(evaluateVerification(base()));
    expect(evaluateVerification(base()).outcome).toBe('VERIFIED');
  });
  it('a non-finite or non-positive freshness window never yields VERIFIED', () => {
    for (const maxAgeMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(evaluateVerification(base({ maxAgeMs })).outcome).toBe('NOT_VERIFIABLE');
  });
  it('missing observation object is NOT_VERIFIABLE', () => {
    expect(evaluateVerification(base({ observation: null }))).toMatchObject({ outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_MISSING'] });
  });
  it('mkRef sanity: fresh fixture is itself sufficient', () => {
    expect(mkRef().coverage.overall).toBe('COMPLETE');
  });
});
