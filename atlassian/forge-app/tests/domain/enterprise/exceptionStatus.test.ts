/**
 * Lane 1 / exception expiry semantics: an expired exception never suppresses a risk; ACCEPTED is not RESOLVED; RESOLVED_VERIFIED requires a
 * sufficient, fresh, identity-matched verification EvidenceRef.
 */
import { describe, it, expect } from 'vitest';
import { effectiveRiskStatus, DEFAULT_VERIFICATION_MAX_AGE_MS, RISK_STATUSES, type ExceptionTerm, type VerificationInput } from '../../../src/domain/enterprise/exceptionStatus';
import { mkRef, coverageWith, completeCoverage } from '../../__mocks__/enterprise-fixtures';

const DAY = 86_400_000;
const OBSERVED = mkRef({ snapshotId: '100', collectedAtUtc: '2026-11-01T10:00:00.000Z' });
const finding = { findingId: 'ANYONE_BROWSE', projectId: '10001', observedIn: OBSERVED };
const exc = (over: Partial<ExceptionTerm> = {}): ExceptionTerm => ({
  exceptionId: 'exc-1', findingId: 'ANYONE_BROWSE', projectId: '10001', acceptedAtUtc: '2026-11-02T00:00:00.000Z', expiresAtUtc: '2026-12-02T00:00:00.000Z', ...over,
});
const verif = (over: Record<string, unknown> = {}): VerificationInput => ({
  state: 'RESOLVED_VERIFIED', projectId: '10001', evidence: mkRef({ snapshotId: '200', contentHash: 'b'.repeat(64), collectedAtUtc: '2026-11-20T10:00:00.000Z' }), ...over,
} as VerificationInput);
const ASOF = '2026-11-25T00:00:00.000Z';

describe('no exception, no verification', () => {
  it('is RISK_OPEN', () => {
    expect(effectiveRiskStatus(finding, [], ASOF, null)).toMatchObject({ status: 'RISK_OPEN', reasons: ['NO_ACTIVE_EXCEPTION'] });
  });
});

describe('exception lifecycle', () => {
  it('an unexpired exception gives RISK_ACCEPTED_ACTIVE, which is NOT resolved', () => {
    const r = effectiveRiskStatus(finding, [exc()], ASOF, null);
    expect(r.status).toBe('RISK_ACCEPTED_ACTIVE');
    expect(r.status).not.toBe('RESOLVED_VERIFIED');
    expect(r.activeExceptionIds).toEqual(['exc-1']);
  });
  it('the instant of expiry is already expired (asOf >= expiresAt)', () => {
    expect(effectiveRiskStatus(finding, [exc()], '2026-12-02T00:00:00.000Z', null).status).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
    expect(effectiveRiskStatus(finding, [exc()], '2026-12-01T23:59:59.999Z', null).status).toBe('RISK_ACCEPTED_ACTIVE');
  });
  it('an expired exception NEVER suppresses: the risk is open and says it expired', () => {
    const r = effectiveRiskStatus(finding, [exc()], '2027-06-01T00:00:00.000Z', null);
    expect(r.status).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
    expect(r.expiredExceptionIds).toEqual(['exc-1']);
    expect(r.activeExceptionIds).toEqual([]);
    expect(r.reasons).toContain('EXCEPTION_EXPIRED');
  });
  it('a renewal (second exception) covering asOf makes the risk accepted again; the expired one stays listed as expired', () => {
    const renewed = exc({ exceptionId: 'exc-2', acceptedAtUtc: '2026-12-01T00:00:00.000Z', expiresAtUtc: '2027-03-01T00:00:00.000Z' });
    const r = effectiveRiskStatus(finding, [exc(), renewed], '2026-12-10T00:00:00.000Z', null);
    expect(r.status).toBe('RISK_ACCEPTED_ACTIVE');
    expect(r.activeExceptionIds).toEqual(['exc-2']);
    expect(r.expiredExceptionIds).toEqual(['exc-1']);
  });
  it('an exception that is not yet in force (accepted in the future) does not suppress', () => {
    const r = effectiveRiskStatus(finding, [exc({ acceptedAtUtc: '2026-12-01T00:00:00.000Z', expiresAtUtc: '2027-01-01T00:00:00.000Z' })], ASOF, null);
    expect(r.status).toBe('RISK_OPEN');
    expect(r.reasons).toContain('EXCEPTION_NOT_YET_IN_FORCE');
  });
  it('an exception for another finding or another project (same key is irrelevant: identity is the project id) is ignored', () => {
    expect(effectiveRiskStatus(finding, [exc({ findingId: 'OTHER' })], ASOF, null).status).toBe('RISK_OPEN');
    expect(effectiveRiskStatus(finding, [exc({ projectId: '99999' })], ASOF, null).status).toBe('RISK_OPEN');
  });
  it.each([
    ['no expiry', { expiresAtUtc: undefined }],
    ['expiry before acceptance', { expiresAtUtc: '2026-10-01T00:00:00.000Z' }],
    ['expiry equal to acceptance', { expiresAtUtc: '2026-11-02T00:00:00.000Z' }],
    ['garbage expiry', { expiresAtUtc: 'never' }],
    ['non-UTC expiry', { expiresAtUtc: '2027-01-01T00:00:00+02:00' }],
    ['empty id', { exceptionId: '' }],
  ])('a malformed exception (%s) never suppresses and is reported', (_n, over) => {
    const r = effectiveRiskStatus(finding, [exc(over as any)], ASOF, null);
    expect(r.status).toBe('RISK_OPEN');
    expect(r.reasons).toContain('EXCEPTION_INVALID');
  });
  it('a malformed exception does not hide a valid one next to it', () => {
    const r = effectiveRiskStatus(finding, [exc({ expiresAtUtc: 'never' } as any), exc({ exceptionId: 'exc-9' })], ASOF, null);
    expect(r.status).toBe('RISK_ACCEPTED_ACTIVE');
    expect(r.reasons).toContain('EXCEPTION_INVALID');
  });
  it('non-array exception input fails closed to open', () => {
    expect(effectiveRiskStatus(finding, null as any, ASOF, null).status).toBe('RISK_OPEN');
  });
  it('does not mutate its inputs', () => {
    const ex = [exc()]; const snap = JSON.stringify([finding, ex]);
    effectiveRiskStatus(finding, ex, ASOF, verif());
    expect(JSON.stringify([finding, ex])).toBe(snap);
  });
});

describe('RESOLVED_VERIFIED only from a sufficient, fresh, identity-matched verification', () => {
  it('positive control: complete, newer, same project, fresh', () => {
    const r = effectiveRiskStatus(finding, [], ASOF, verif());
    expect(r).toMatchObject({ status: 'RESOLVED_VERIFIED', reasons: ['VERIFIED_BY_SUFFICIENT_FRESH_EVIDENCE'] });
  });
  it('resolution overrides an active exception (the risk is gone), and the exception is not reported as the reason', () => {
    expect(effectiveRiskStatus(finding, [exc()], ASOF, verif()).status).toBe('RESOLVED_VERIFIED');
  });
  it.each([
    ['no verification at all', null, 'RISK_OPEN'],
  ])('%s never yields resolved', (_n, v, expected) => {
    expect(effectiveRiskStatus(finding, [], ASOF, v as any).status).toBe(expected);
  });
  const hostile: Array<[string, any, string]> = [
    ['partial coverage', verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: coverageWith('projects', 'PARTIAL') }) }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['legacy evidence', verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: { ...coverageWith('accounts', 'UNKNOWN'), legacy: true } }) }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['truncated history', verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: completeCoverage({ historyTruncated: true }) }) }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['no project identity', verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: completeCoverage({ projectIdentityPresent: false }) }) }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['scheduled app evidence with unknown projects', verif({ evidence: mkRef({ snapshotId: '200', collectionContext: 'SCHEDULED_APP', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: coverageWith('projects', 'UNKNOWN', { projectsBasis: 'APP_LISTING_ONLY' }) }) }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['malformed evidence reference', verif({ evidence: { snapshotId: '200' } }), 'VERIFICATION_EVIDENCE_INSUFFICIENT'],
    ['evidence collected before the finding was observed', verif({ evidence: mkRef({ snapshotId: '50', collectedAtUtc: '2026-10-01T10:00:00.000Z' }) }), 'VERIFICATION_NOT_AFTER_OBSERVATION'],
    ['evidence collected at the same instant as the observation', verif({ evidence: mkRef({ snapshotId: '51', collectedAtUtc: OBSERVED.collectedAtUtc }) }), 'VERIFICATION_NOT_AFTER_OBSERVATION'],
    ['evidence from the future relative to asOf', verif({ evidence: mkRef({ snapshotId: '300', collectedAtUtc: '2026-12-25T10:00:00.000Z' }) }), 'VERIFICATION_FROM_FUTURE'],
    ['stale evidence', verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z' }) }), 'VERIFICATION_STALE'],
    ['different project id (key reuse)', verif({ projectId: '20002' }), 'PROJECT_IDENTITY_MISMATCH'],
    ['empty project id', verif({ projectId: '' }), 'PROJECT_IDENTITY_MISMATCH'],
  ];
  it.each(hostile)('%s => NOT_VERIFIABLE, never RESOLVED_VERIFIED', (_n, v, code) => {
    const asOf = _n === 'stale evidence' ? new Date(Date.parse('2026-11-20T10:00:00.000Z') + DEFAULT_VERIFICATION_MAX_AGE_MS + DAY).toISOString() : ASOF;
    const r = effectiveRiskStatus(finding, [], asOf, v);
    expect(r.status).toBe('NOT_VERIFIABLE');
    expect(r.reasons).toContain(code);
  });
  it('freshness window is configurable but cannot be disabled by a non-positive or non-finite value', () => {
    const v = verif();
    expect(effectiveRiskStatus(finding, [], ASOF, v, { verificationMaxAgeMs: 1 * DAY }).reasons).toContain('VERIFICATION_STALE');
    expect(effectiveRiskStatus(finding, [], ASOF, v, { verificationMaxAgeMs: 30 * DAY }).status).toBe('RESOLVED_VERIFIED');
    for (const bad of [0, -1, NaN, Infinity]) expect(effectiveRiskStatus(finding, [], ASOF, v, { verificationMaxAgeMs: bad }).status).toBe('NOT_VERIFIABLE');
  });
  it('an unverifiable resolution claim stays visible even when an exception is active (no silent downgrade to accepted)', () => {
    const bad = verif({ evidence: mkRef({ snapshotId: '200', collectedAtUtc: '2026-11-20T10:00:00.000Z', coverage: coverageWith('projects', 'PARTIAL') }) });
    expect(effectiveRiskStatus(finding, [exc()], ASOF, bad).status).toBe('NOT_VERIFIABLE');
  });
  it('RISK_REMAINS verification keeps the exception logic', () => {
    const v = verif({ state: 'RISK_REMAINS' });
    expect(effectiveRiskStatus(finding, [exc()], ASOF, v).status).toBe('RISK_ACCEPTED_ACTIVE');
    expect(effectiveRiskStatus(finding, [], ASOF, v).status).toBe('RISK_OPEN');
    expect(effectiveRiskStatus(finding, [exc()], '2027-06-01T00:00:00.000Z', v).status).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
  });
  it.each(['NOT_VISIBLE', 'VERIFICATION_FAILED', 'COVERAGE_INCOMPLETE'] as const)('lifecycle state %s without an exception is NOT_VERIFIABLE, with an expired exception is EXPIRED_OPEN, with an active one is ACCEPTED_ACTIVE', (state) => {
    const v = verif({ state });
    expect(effectiveRiskStatus(finding, [], ASOF, v)).toMatchObject({ status: 'NOT_VERIFIABLE' });
    expect(effectiveRiskStatus(finding, [], ASOF, v).reasons).toContain(`VERIFICATION_STATE_${state}`);
    expect(effectiveRiskStatus(finding, [exc()], '2027-06-01T00:00:00.000Z', v).status).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
    expect(effectiveRiskStatus(finding, [exc()], ASOF, v).status).toBe('RISK_ACCEPTED_ACTIVE');
  });
  it('an unknown verification state is not trusted', () => {
    expect(effectiveRiskStatus(finding, [], ASOF, verif({ state: 'FIXED' }) as any).status).toBe('NOT_VERIFIABLE');
  });
});

describe('input validation', () => {
  it.each([
    ['bad asOf', finding, 'tomorrow'],
    ['non-UTC asOf', finding, '2026-11-25T00:00:00+01:00'],
    ['finding without project id', { ...finding, projectId: '' }, ASOF],
    ['finding without observation evidence', { ...finding, observedIn: null }, ASOF],
    ['null finding', null, ASOF],
  ])('%s => NOT_VERIFIABLE with INVALID_INPUT and no suppression', (_n, f, asOf) => {
    const r = effectiveRiskStatus(f as any, [exc()], asOf as any, null);
    expect(r.status).toBe('NOT_VERIFIABLE');
    expect(r.reasons).toContain('INVALID_INPUT');
  });
  it('the status vocabulary is closed and never includes a bare RESOLVED or ACCEPTED', () => {
    expect([...RISK_STATUSES].sort()).toEqual(['NOT_VERIFIABLE', 'RESOLVED_VERIFIED', 'RISK_ACCEPTED_ACTIVE', 'RISK_ACCEPTED_EXPIRED_OPEN', 'RISK_OPEN']);
  });
  it('is deterministic: reasons are sorted and de-duplicated', () => {
    const r = effectiveRiskStatus(finding, [exc({ expiresAtUtc: 'x' } as any), exc({ expiresAtUtc: 'y' } as any)], ASOF, null);
    expect(r.reasons).toEqual([...new Set(r.reasons)].sort());
  });
});
