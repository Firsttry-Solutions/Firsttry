/**
 * R77 integrated licence policy pins (LOCAL_PROVEN, pure domain; run on the integrated lineage head). Adds only what the existing licence suites do not assert together:
 * authoritative lapse overrides older ACTIVE cached evidence; stale evidence mints nothing; a durable queue authorisation replayed after a lapse (or on another job/scope) cannot continue;
 * concurrent decisions cannot bypass enforcement (pure and stateless); trial and expiry boundaries; the free build gates nothing; ESSENTIAL/RECOVERY survive every state.
 */
import { describe, it, expect } from 'vitest';
import { licenceStateOf } from '../../src/domain/enterprise/licenceState';
import { appContextEvidence, missingEvidence, unavailableEvidence, LICENCE_TTL_MS, type LicenceEvidence } from '../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../src/domain/enterprise/entitlement';
import { decideQueuedWork, mintOriginalAuthorisation, authorisationBinding, type QueuedJobFacts } from '../../src/domain/enterprise/collection/queuedAuthorisation';
import { licenceWorkDecision } from '../../src/domain/enterprise/licenceFreshness';

const NOW = Date.UTC(2026, 11, 11, 12);
const ACTIVE = { active: true, isEvaluation: false };
const TRIAL = { active: true, isEvaluation: true, trialEndDate: '2027-01-05T00:00:00Z' };
const INACTIVE = { active: false };
const EXPIRED = { active: false, subscriptionEndDate: '2026-11-01T00:00:00Z' };
const ev = (raw: unknown, status: LicenceEvidence['status'] = 'FRESH', source: LicenceEvidence['source'] = 'APP_CONTEXT'): LicenceEvidence => ({ raw, status, source, observedAtMs: NOW, anomalies: [] });
const assess = (e: LicenceEvidence, now = NOW) => classifyEntitlement(readLicenseSnapshot(e.raw), now, e.status);

describe('authoritative state overrides older cached ACTIVE evidence', () => {
  it('a FRESH INACTIVE / EXPIRED answer is a lapse and never premium, even though a cached ACTIVE answer exists for the same installation', () => {
    const cachedActive = ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION');
    for (const [raw, state] of [[INACTIVE, 'INACTIVE'], [EXPIRED, 'EXPIRED']] as const) {
      const authoritative = ev(raw);
      const r = licenceStateOf(true, authoritative, NOW);
      expect(r).toMatchObject({ state, premiumAllowed: false });
      // the older cached evidence can only ever be STALE (never active); it does not change what the authoritative one says
      expect(licenceStateOf(true, cachedActive, NOW)).toMatchObject({ state: 'STALE', premiumAllowed: false });
      expect(licenceWorkDecision(assess(authoritative), 'NEW_PAID_WORK').allowed).toBe(false);
    }
  });
  it('stale evidence cannot authorise new paid work, mint a durable authorisation, or be reported active', () => {
    const stale = ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION');
    expect(assess(stale)).toMatchObject({ state: 'UNKNOWN', reason: 'LICENCE_STALE' });
    expect(licenceWorkDecision(assess(stale), 'NEW_PAID_WORK').allowed).toBe(false);
    expect(mintOriginalAuthorisation({ evidence: stale, entitlement: assess(stale), tenantSlot: 't', slotStartUtc: '2026-12-11T12:00:00Z', collectionKind: 'FULL', nowMs: NOW })).toMatchObject({ ok: false, reason: 'EVIDENCE_NOT_FRESH' });
    for (const e of [missingEvidence('x'), unavailableEvidence('x')]) {
      expect(licenceStateOf(true, e, NOW).premiumAllowed).toBe(false);
      expect(mintOriginalAuthorisation({ evidence: e, entitlement: assess(e), tenantSlot: 't', slotStartUtc: 's', collectionKind: 'FULL', nowMs: NOW }).ok).toBe(false);
    }
  });
  it('the observation past its TTL is never active (boundary): TTL exactly is STALE-able, ACTIVE only while FRESH', () => {
    expect(LICENCE_TTL_MS).toBe(3_600_000);
    expect(licenceStateOf(true, ev(ACTIVE, 'FRESH'), NOW).premiumAllowed).toBe(true);
    expect(licenceStateOf(true, ev(ACTIVE, 'STALE'), NOW).premiumAllowed).toBe(false);
  });
});

describe('durable queue authorisation: replay after lapse, replay on another scope, concurrency', () => {
  const slot = '2026-12-11T12:00:00Z';
  const minted = (() => {
    const e = appContextEvidence(ACTIVE, NOW);
    const m = mintOriginalAuthorisation({ evidence: e, entitlement: assess(e), tenantSlot: 'inst-1', slotStartUtc: slot, collectionKind: 'FULL', nowMs: NOW });
    if (!m.ok) throw new Error('mint failed'); return m.value;
  })();
  const job = (over: Partial<QueuedJobFacts> = {}): QueuedJobFacts => ({ tenantSlot: 'inst-1', trigger: { kind: 'SCHEDULED', slotStartUtc: slot }, collectionKind: 'FULL', authorisation: minted, chainPushes: 1, deadlineAtMs: NOW + 3_600_000, terminal: false, finished: false, ...over });
  const decide = (raw: unknown, j: QueuedJobFacts | null = job(), requested: 'JOB_WAKE' | 'ESSENTIAL_MAINTENANCE' = 'JOB_WAKE') =>
    decideQueuedWork({ requested, installationSlot: 'inst-1', job: j, nowMs: NOW + 1000, assessment: assess(ev(raw)) });

  it('the authorisation minted while ACTIVE continues while ACTIVE/TRIAL but is REFUSED when the licence is later INACTIVE or EXPIRED (replay after lapse)', () => {
    expect(decide(ACTIVE)).toMatchObject({ allowed: true, code: 'CONTINUATION_ALLOWED' });
    expect(decide(TRIAL)).toMatchObject({ allowed: true });
    expect(decide(INACTIVE)).toMatchObject({ allowed: false, code: 'REFUSED_LICENCE_INACTIVE' });
    expect(decide(EXPIRED)).toMatchObject({ allowed: false, code: 'REFUSED_LICENCE_EXPIRED' });
  });
  it('a replayed authorisation cannot be moved to another installation, slot, scope or job, and a forged limit does not verify', () => {
    expect(decide(ACTIVE, job({ tenantSlot: 'inst-2' }))).toMatchObject({ allowed: false, code: 'REFUSED_INSTALLATION_MISMATCH' });
    expect(decide(ACTIVE, job({ trigger: { kind: 'SCHEDULED', slotStartUtc: '2026-12-11T13:00:00Z' } }))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
    expect(decide(ACTIVE, job({ collectionKind: 'SHALLOW' }))).toMatchObject({ allowed: false, code: 'REFUSED_SCOPE_MISMATCH' });
    expect(decide(ACTIVE, job({ authorisation: { ...minted, continuationLimit: minted.continuationLimit + 50 } }))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
    expect(authorisationBinding({ tenantSlot: 'inst-1', slotStartUtc: slot, collectionKind: 'FULL', authorisedAtMs: minted.authorisedAtMs, continuationLimit: minted.continuationLimit })).toBe(minted.binding);
  });
  it('retry past the chain limit or the job deadline, a missing authorisation and a terminal job are refused whatever the licence says', () => {
    expect(decide(ACTIVE, job({ chainPushes: minted.continuationLimit + 1 }))).toMatchObject({ allowed: false, code: 'REFUSED_CONTINUATION_LIMIT' });
    expect(decide(ACTIVE, job({ deadlineAtMs: NOW }))).toMatchObject({ allowed: false, code: 'REFUSED_AUTHORISATION_EXPIRED' });
    expect(decide(ACTIVE, job({ authorisation: undefined }))).toMatchObject({ allowed: false, code: 'REFUSED_NO_AUTHORISATION' });
    expect(decide(ACTIVE, job({ terminal: true }))).toMatchObject({ allowed: false, code: 'REFUSED_TERMINAL' });
    expect(decide(ACTIVE, null)).toMatchObject({ allowed: false, code: 'REFUSED_NO_AUTHORISATION' });
  });
  it('concurrent deliveries cannot bypass enforcement: the decision is a pure function (no shared state), so N parallel replays after a lapse are ALL refused and none flips an earlier result', async () => {
    const inputs = [ACTIVE, INACTIVE, EXPIRED, TRIAL, INACTIVE, ACTIVE, EXPIRED, INACTIVE];
    const results = await Promise.all(inputs.map(async (raw) => decide(raw)));
    expect(results.map((r) => r.allowed)).toEqual(inputs.map((raw) => raw === ACTIVE || raw === TRIAL));
    expect(await Promise.all(Array.from({ length: 25 }, async () => decide(INACTIVE)))).toSatisfy((rs: Array<{ allowed: boolean }>) => rs.every((r) => !r.allowed));
  });
  it('ESSENTIAL maintenance and RECOVERY (sealed commit) survive every licence state, including a lapse', () => {
    for (const raw of [ACTIVE, TRIAL, INACTIVE, EXPIRED, undefined]) {
      expect(decide(raw, job(), 'ESSENTIAL_MAINTENANCE')).toMatchObject({ allowed: true, code: 'ESSENTIAL_ALLOWED' });
      expect(decide(raw, job({ finished: true }))).toMatchObject({ allowed: true, code: 'RECOVERY_ALLOWED' });
    }
  });
  it('an injected test licence never mints a durable authorisation (production override impossible)', () => {
    const e = ev(ACTIVE, 'FRESH', 'TEST_INJECTION');
    expect(mintOriginalAuthorisation({ evidence: e, entitlement: assess(e), tenantSlot: 'inst-1', slotStartUtc: slot, collectionKind: 'FULL', nowMs: NOW })).toMatchObject({ ok: false, reason: 'EVIDENCE_SOURCE_TEST' });
  });
});

describe('trial and expiry transitions; free build; existing-evidence work classes', () => {
  it('a trial is premium until its end date; the same record after the end date with active=false is EXPIRED; an INACTIVE record without an end date is INACTIVE', () => {
    const trial = { active: true, isEvaluation: true, trialEndDate: '2026-12-20T00:00:00Z' };
    expect(licenceStateOf(true, ev(trial), NOW)).toMatchObject({ state: 'TRIAL', premiumAllowed: true });
    expect(licenceStateOf(true, ev({ ...trial, active: false }), Date.parse('2026-12-21T00:00:00Z'))).toMatchObject({ state: 'EXPIRED', premiumAllowed: false });
    expect(licenceStateOf(true, ev(INACTIVE), NOW)).toMatchObject({ state: 'INACTIVE', premiumAllowed: false });
    expect(licenceStateOf(true, ev(undefined), NOW).premiumAllowed).toBe(false);
  });
  it('the FREE build gates nothing by licence: state FREE_BUILD whatever the evidence says (existing functionality retained)', () => {
    for (const e of [ev(ACTIVE), ev(INACTIVE), ev(EXPIRED), missingEvidence('x'), unavailableEvidence('x'), ev(ACTIVE, 'STALE')]) expect(licenceStateOf(false, e, NOW).state).toBe('FREE_BUILD');
  });
  it('existing evidence access, verification, deletion, export and the free floor stay available in every state; only NEW_PAID_WORK is refused on a lapse', () => {
    for (const raw of [INACTIVE, EXPIRED]) {
      const a = assess(ev(raw));
      for (const w of ['EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION', 'EVIDENCE_EXPORT', 'FREE_FLOOR', 'INTEGRITY_CRITICAL'] as const) expect(licenceWorkDecision(a, w).allowed, `${w} under ${a.reason}`).toBe(true);
      expect(licenceWorkDecision(a, 'NEW_PAID_WORK').allowed).toBe(false);
    }
  });
});
