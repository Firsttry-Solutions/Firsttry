/**
 * R76f LICFRESH: the licence evidence is fail closed (value + freshness + provenance; absent / throwing / rejecting / malformed = UNAVAILABLE, never FRESH), and the queue / continuation policy
 * (NEW_PREMIUM / CONTINUATION / RECOVERY / ESSENTIAL) is decided on a durable scoped original authorisation. Pure domain tests plus source-level pins of the call sites.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { classifyEntitlement, readLicenseSnapshot } from '../../../../src/domain/enterprise/entitlement';
import { LICENCE_WORK_CLASSES, licenceWorkDecision, normaliseLicenceEvidence, resolveLicenceEvidence, missingEvidence, unavailableEvidence, platformContextEvidence, type LicenceEvidence } from '../../../../src/domain/enterprise/licenceFreshness';
import { LICENCE_DENIAL_TEXT, licenceDenialCode } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { authorisationBinding, decideQueuedWork, mintOriginalAuthorisation, type QueuedJobFacts } from '../../../../src/domain/enterprise/collection/queuedAuthorisation';
import { authorize, type AuthorizationInputs } from '../../../../src/domain/enterprise/assurance/authorize';

const NOW = Date.UTC(2026, 11, 8, 12);
const ACTIVE = { active: true, isEvaluation: false }; const TRIAL = { active: true, isEvaluation: true }; const INACTIVE = { active: false }; const EXPIRED = { active: false, subscriptionEndDate: '2026-11-01T00:00:00Z' };
const ev = (raw: unknown, status: LicenceEvidence['status'] = 'FRESH', source: LicenceEvidence['source'] = 'PLATFORM_CONTEXT'): LicenceEvidence => ({ raw, status, source, observedAtMs: null, anomalies: [] });

describe('resolveLicenceEvidence: there is no FRESH default', () => {
  it.each([
    ['no port', undefined], ['null port', null], ['port without evidence()', {}], ['evidence is not a function', { evidence: 'x' }],
    ['a throwing port', { evidence: () => { throw new Error('boom'); } }], ['a rejecting port', { evidence: () => Promise.reject(new Error('boom')) }],
    ['a null answer', { evidence: () => null }], ['an array answer', { evidence: () => [] }], ['a string answer', { evidence: () => 'FRESH' }],
    ['an answer with an unknown status', { evidence: () => ({ raw: ACTIVE, status: 'FRESHER', source: 'PLATFORM_CONTEXT' }) }], ['an answer with an unknown source', { evidence: () => ({ raw: ACTIVE, status: 'FRESH', source: 'CLIENT' }) }],
    ['a non-finite observation time', { evidence: () => ({ raw: ACTIVE, status: 'FRESH', source: 'PLATFORM_CONTEXT', observedAtMs: Number.NaN }) }],
  ])('%s is UNAVAILABLE', async (_n, port) => {
    const e = await resolveLicenceEvidence(port, {});
    expect(e.status).toBe('UNAVAILABLE'); expect(e.source).toBe('NONE'); expect(e.raw).toBeUndefined();
    expect(classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status)).toMatchObject({ state: 'UNKNOWN', reason: 'LICENCE_UNAVAILABLE' });
  });
  it('a well-formed answer is passed through (sync or async) and frozen', async () => {
    const e = await resolveLicenceEvidence({ evidence: async () => ev(ACTIVE) }, {}); expect(e).toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT', raw: ACTIVE }); expect(Object.isFrozen(e)).toBe(true);
    expect((await resolveLicenceEvidence({ evidence: () => ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION') }, {})).status).toBe('STALE');
  });
  it('normalise never trusts a client-shaped object: anomalies are bounded strings', () => {
    const n = normaliseLicenceEvidence({ raw: ACTIVE, status: 'FRESH', source: 'PLATFORM_CONTEXT', anomalies: [1, 'a', {}, ...Array(20).fill('x')] }); expect(n.anomalies.length).toBeLessThanOrEqual(8); expect(n.anomalies.every((a) => typeof a === 'string')).toBe(true);
  });
});

describe('classification: MISSING / STALE / UNAVAILABLE / MALFORMED / INACTIVE / EXPIRED are distinct and explicit', () => {
  const rows: Array<[string, LicenceEvidence, string, string]> = [
    ['active fresh', ev(ACTIVE), 'LICENSED', 'ACTIVE_PAID'], ['trial fresh', ev(TRIAL), 'TRIAL', 'ACTIVE_EVALUATION'],
    ['active stale', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'), 'UNKNOWN', 'LICENCE_STALE'],
    ['missing', missingEvidence('x'), 'UNKNOWN', 'LICENCE_MISSING'], ['missing even with an active value attached', { ...ev(ACTIVE), status: 'MISSING' }, 'UNKNOWN', 'LICENCE_MISSING'],
    ['unavailable', unavailableEvidence('x'), 'UNKNOWN', 'LICENCE_UNAVAILABLE'], ['unavailable even with an active value attached', { ...ev(ACTIVE), status: 'UNAVAILABLE' }, 'UNKNOWN', 'LICENCE_UNAVAILABLE'],
    ['malformed value', ev({ active: 'yes' }), 'UNKNOWN', 'MALFORMED_LICENSE'], ['inactive', ev(INACTIVE), 'UNLICENSED', 'INACTIVE'], ['expired', ev(EXPIRED), 'UNLICENSED', 'EXPIRED'],
    ['undefined (never licensed)', ev(undefined), 'UNLICENSED', 'LICENSE_UNDEFINED'], ['an unrecognised status string', { ...ev(ACTIVE), status: 'WHATEVER' as never }, 'UNKNOWN', 'LICENCE_UNAVAILABLE'],
  ];
  it.each(rows)('%s', (_n, e, state, reason) => { expect(classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status)).toMatchObject({ state, reason }); });
  it('each reason has its own bounded denial code and customer text', () => {
    const codes = Object.fromEntries(rows.map(([n, e]) => [n, licenceDenialCode(classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status))]));
    expect(codes['missing']).toBe('LICENCE_MISSING'); expect(codes['unavailable']).toBe('LICENCE_UNAVAILABLE'); expect(codes['active stale']).toBe('LICENCE_STALE'); expect(codes['malformed value']).toBe('LICENCE_MALFORMED'); expect(codes['inactive']).toBe('LICENCE_INACTIVE'); expect(codes['expired']).toBe('LICENCE_EXPIRED');
    for (const c of ['LICENCE_MISSING', 'LICENCE_UNAVAILABLE'] as const) { expect(LICENCE_DENIAL_TEXT[c].reason).toMatch(/Stored evidence/); expect(LICENCE_DENIAL_TEXT[c].recovery).toBe('RETRY'); }
  });
});

describe('DECISION MATRIX: licence state x work class (resolver / pump policy, licenceWorkDecision)', () => {
  type Cell = boolean; const ALLOW = true, DENY = false;
  // columns: NEW_PAID_WORK, CONTINUE_AUTHORISED_WORK, INTEGRITY_CRITICAL, EVIDENCE_ACCESS, EVIDENCE_VERIFICATION, EVIDENCE_DELETION, EVIDENCE_EXPORT, FREE_FLOOR
  const M: Array<[string, LicenceEvidence, Cell[]]> = [
    ['ACTIVE', ev(ACTIVE), [ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['TRIAL', ev(TRIAL), [ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['STALE', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'), [DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['MISSING', missingEvidence('x'), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['UNAVAILABLE', unavailableEvidence('x'), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['MALFORMED', ev({ active: 'yes' }), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['INACTIVE', ev(INACTIVE), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['EXPIRED', ev(EXPIRED), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]],
    ['NEVER LICENSED', ev(undefined), [DENY, DENY, ALLOW, ALLOW, ALLOW, ALLOW, DENY, ALLOW]],
  ];
  it('columns are exactly the work classes', () => { expect([...LICENCE_WORK_CLASSES]).toEqual(['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION', 'EVIDENCE_EXPORT', 'FREE_FLOOR']); });
  it.each(M)('%s', (_n, e, row) => {
    const a = classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status);
    LICENCE_WORK_CLASSES.forEach((w, i) => expect(licenceWorkDecision(a, w).allowed, `${_n} x ${w}`).toBe(row[i]));
  });
  it('an unrecognised work class is refused', () => { expect(licenceWorkDecision({ state: 'LICENSED', reason: 'ACTIVE_PAID' }, 'ANYTHING' as never).allowed).toBe(false); });
});

describe('central authorize(): the evidence provider decides; a failing provider never grants', () => {
  const base = (licence: AuthorizationInputs['licence'], extra: Partial<AuthorizationInputs> = {}): AuthorizationInputs => ({
    actor: { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } as never, installation: { contextInstallation: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', resourceInstallation: null }, permissions: { administrator: () => 'GRANTED' }, roleSlots: [],
    license: undefined, nowMs: NOW, policy: { roleDelegationEnabled: false }, separation: null, licence, workClass: 'NEW_PAID_WORK', ...extra,
  });
  it.each([
    ['fresh active', () => ev(ACTIVE), true], ['stale active', () => ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'), false], ['missing', () => missingEvidence('x'), false], ['unavailable', () => unavailableEvidence('x'), false],
    ['a throw', () => { throw new Error('x'); }, false], ['a rejection', () => Promise.reject(new Error('x')), false], ['garbage', () => ({ status: 'FRESH' }) as never, false], ['a non-function provider', 'FRESH' as never, false],
  ])('COLLECT (paid, new work) with %s', async (_n, licence, allow) => { expect((await authorize('MANAGE_CAMPAIGNS', base(licence as never))).allow).toBe(allow); });
  it('without a provider the raw value is by construction the platform context value (an ACTIVE context licence allows; absent does not)', async () => {
    expect((await authorize('MANAGE_CAMPAIGNS', base(undefined, { license: ACTIVE }))).allow).toBe(true); expect((await authorize('MANAGE_CAMPAIGNS', base(undefined, { license: undefined }))).allow).toBe(false);
  });
  it('the provider is not called for a non-administrator (the licence is read only after the administrator check)', async () => {
    let calls = 0; const d = await authorize('MANAGE_CAMPAIGNS', base(() => { calls++; return ev(ACTIVE); }, { permissions: { administrator: () => 'DENIED' } })); expect(d.allow).toBe(false); expect(calls).toBe(0);
  });
});

describe('queue / continuation policy (decideQueuedWork)', () => {
  const T = 't_a', SLOT = '2026-12-08T03:00:00Z';
  const auth = (over: Record<string, unknown> = {}) => { const m = mintOriginalAuthorisation({ evidence: ev(ACTIVE), entitlement: { state: 'LICENSED' }, tenantSlot: T, slotStartUtc: SLOT, collectionKind: 'SHALLOW', nowMs: NOW - 60_000 }); if (!m.ok) throw new Error('mint'); return { ...m.value, ...over }; };
  const job = (over: Partial<QueuedJobFacts> = {}): QueuedJobFacts => ({ tenantSlot: T, trigger: { kind: 'SCHEDULED', slotStartUtc: SLOT }, collectionKind: 'SHALLOW', authorisation: auth(), chainPushes: 0, deadlineAtMs: NOW + 3_600_000, terminal: false, finished: false, ...over });
  const asm = (e: LicenceEvidence) => classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status);
  const d = (j: QueuedJobFacts | null, e: LicenceEvidence, slot = T) => decideQueuedWork({ requested: 'JOB_WAKE', installationSlot: slot, job: j, nowMs: NOW, assessment: asm(e) });

  describe('minting (NEW_PREMIUM) needs FRESH evidence of an active entitlement from a real source', () => {
    const mint = (e: LicenceEvidence, state = 'LICENSED') => mintOriginalAuthorisation({ evidence: e, entitlement: { state }, tenantSlot: T, slotStartUtc: SLOT, collectionKind: 'FULL', nowMs: NOW });
    it('fresh platform context and fresh installation observation mint; the binding verifies', () => {
      for (const src of ['PLATFORM_CONTEXT', 'INSTALLATION_OBSERVATION'] as const) { const m = mint(ev(ACTIVE, 'FRESH', src)); expect(m.ok).toBe(true); if (m.ok) expect(m.value.binding).toBe(authorisationBinding({ tenantSlot: T, slotStartUtc: SLOT, collectionKind: 'FULL', authorisedAtMs: NOW, continuationLimit: m.value.continuationLimit })); }
    });
    it.each([['stale', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION')], ['missing', missingEvidence('x')], ['unavailable', unavailableEvidence('x')], ['fresh but source NONE', ev(ACTIVE, 'FRESH', 'NONE')]])('%s mints nothing', (_n, e) => { expect(mint(e).ok).toBe(false); });
    it('a fresh but not entitled state mints nothing', () => { for (const s of ['UNLICENSED', 'UNKNOWN']) expect(mint(ev(INACTIVE), s).ok).toBe(false); });
  });

  describe('CONTINUATION of an authorised job (per licence state)', () => {
    it.each([
      ['ACTIVE', ev(ACTIVE), true, 'CONTINUATION_ALLOWED'], ['TRIAL', ev(TRIAL), true, 'CONTINUATION_ALLOWED'], ['STALE', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'), true, 'CONTINUATION_ALLOWED'],
      ['MISSING (the consumer context carries no licence)', missingEvidence('x'), true, 'CONTINUATION_ALLOWED'], ['UNAVAILABLE', unavailableEvidence('x'), true, 'CONTINUATION_ALLOWED'],
      ['INACTIVE (revoked)', ev(INACTIVE), false, 'REFUSED_LICENCE_INACTIVE'], ['EXPIRED', ev(EXPIRED), false, 'REFUSED_LICENCE_EXPIRED'], ['MALFORMED', ev({ active: 'yes' }), false, 'REFUSED_LICENCE_MALFORMED'], ['NEVER LICENSED', ev(undefined), false, 'REFUSED_LICENCE_UNDEFINED'],
    ])('%s', (_n, e, allowed, code) => { expect(d(job(), e)).toMatchObject({ allowed, code, workClass: 'CONTINUATION' }); });
  });
  describe('RECOVERY (only the commit of sealed evidence remains) survives every licence state', () => {
    it.each([['ACTIVE', ev(ACTIVE)], ['STALE', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION')], ['MISSING', missingEvidence('x')], ['UNAVAILABLE', unavailableEvidence('x')], ['MALFORMED', ev({ active: 'yes' })], ['INACTIVE', ev(INACTIVE)], ['EXPIRED', ev(EXPIRED)], ['NEVER LICENSED', ev(undefined)]])('%s: with and without an authorisation, past the limit and the deadline', (_n, e) => {
      for (const j of [job({ finished: true }), job({ finished: true, authorisation: undefined }), job({ finished: true, chainPushes: 10_000_000 }), job({ finished: true, deadlineAtMs: NOW - 1 })]) expect(d(j, e)).toMatchObject({ allowed: true, workClass: 'RECOVERY', code: 'RECOVERY_ALLOWED' });
    });
    it('but never across installations, scopes or a forged binding, and never for a terminal job', () => {
      expect(d(job({ finished: true }), ev(INACTIVE), 't_other')).toMatchObject({ allowed: false, code: 'REFUSED_INSTALLATION_MISMATCH' });
      expect(d(job({ finished: true, authorisation: auth({ collectionKind: 'FULL' }) }), ev(INACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_SCOPE_MISMATCH' });
      expect(d(job({ finished: true, authorisation: auth({ binding: 'f'.repeat(64) }) }), ev(INACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
      expect(d(job({ finished: true, terminal: true }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_TERMINAL' });
    });
  });
  describe('ESSENTIAL maintenance is allowed in every licence state', () => {
    it.each([['ACTIVE', ev(ACTIVE)], ['MISSING', missingEvidence('x')], ['UNAVAILABLE', unavailableEvidence('x')], ['EXPIRED', ev(EXPIRED)], ['NEVER LICENSED', ev(undefined)]])('%s', (_n, e) => {
      expect(decideQueuedWork({ requested: 'ESSENTIAL_MAINTENANCE', installationSlot: T, job: null, nowMs: NOW, assessment: asm(e) })).toMatchObject({ allowed: true, workClass: 'ESSENTIAL' });
    });
  });
  describe('NEW_PREMIUM can never start in the consumer; replay, scope expansion, cross-installation and unbounded continuation are refused', () => {
    it('no authorisation (a job that predates it, a forged job, an unknown job) is refused in EVERY licence state, including an active one', () => {
      for (const e of [ev(ACTIVE), ev(TRIAL), ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'), missingEvidence('x'), unavailableEvidence('x')]) { expect(d(job({ authorisation: undefined }), e)).toMatchObject({ allowed: false, code: 'REFUSED_NO_AUTHORISATION' }); expect(d(job({ authorisation: null }), e).allowed).toBe(false); }
      expect(d(null, ev(ACTIVE))).toMatchObject({ allowed: false, workClass: 'NEW_PREMIUM' });
    });
    it('cross-installation: a job (and its authorisation) of another installation', () => { expect(d(job(), ev(ACTIVE), 't_other')).toMatchObject({ allowed: false, code: 'REFUSED_INSTALLATION_MISMATCH' }); });
    it('cross-installation by copy: an authorisation minted for installation A pasted on a job of installation B does not verify', () => {
      const a = auth(); expect(d(job({ tenantSlot: 't_b', authorisation: a }), ev(ACTIVE), 't_b')).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
    });
    it('replay: an authorisation copied onto another schedule slot does not verify', () => { expect(d(job({ trigger: { kind: 'SCHEDULED', slotStartUtc: '2026-12-09T03:00:00Z' } }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' }); });
    it('scope expansion: authorised SHALLOW, job FULL (with a recomputed binding for the wrong kind is still refused: the binding covers the kind)', () => {
      expect(d(job({ collectionKind: 'FULL' }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_SCOPE_MISMATCH' });
      expect(d(job({ trigger: { kind: 'MANUAL' } }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_SCOPE_MISMATCH' });
    });
    it('tampered fields: raised limit or moved authorisation time break the binding; a malformed authorisation is refused', () => {
      expect(d(job({ authorisation: auth({ continuationLimit: 999_999 }) }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
      expect(d(job({ authorisation: auth({ authorisedAtMs: NOW }) }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_BINDING_INVALID' });
      for (const bad of ['yes', 7, {}, { v: 2 }, auth({ class: 'CONTINUATION' }), auth({ operation: 'EXPORT' })]) expect(d(job({ authorisation: bad }), ev(ACTIVE)).allowed).toBe(false);
    });
    it('indefinite continuation: past the chain limit or the job deadline is refused (the limit itself is still allowed)', () => {
      const a = auth(); expect(d(job({ chainPushes: a.continuationLimit }), ev(ACTIVE)).allowed).toBe(true); expect(d(job({ chainPushes: a.continuationLimit + 1 }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_CONTINUATION_LIMIT' });
      expect(d(job({ deadlineAtMs: NOW }), ev(ACTIVE))).toMatchObject({ allowed: false, code: 'REFUSED_AUTHORISATION_EXPIRED' }); expect(d(job({ chainPushes: -1 as never }), ev(ACTIVE)).allowed).toBe(false);
    });
  });
});

describe('source pins: no production decision point can default to FRESH', () => {
  const SRC = join(__dirname, '../../../../src');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? (n === 'gadget-ui' || n === 'build' ? [] : walk(p)) : /\.ts$/.test(n) ? [p] : []; });
  const files = walk(SRC);
  it('the optional freshness port, its FRESH default and its throw-to-FRESH catch are gone', () => {
    const all = files.map((f) => [f, readFileSync(f, 'utf8')] as const);
    for (const [f, s] of all) { expect(s, f).not.toMatch(/license\.freshness\?\.\(/); expect(s, f).not.toMatch(/freshness\?\(request: unknown\)/); expect(s, f).not.toMatch(/catch \{ return 'FRESH'/); expect(s, f).not.toMatch(/licenceFreshness\?: 'FRESH' \| 'STALE'/); }
  });
  it('every classifyEntitlement / scheduledRunGate call outside the pure mapper passes the evidence status explicitly', () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (f.endsWith('domain/enterprise/entitlement.ts') || f.endsWith('licenseRuntime.ts')) continue;   // licenseRuntime.assessRequestLicense is the unused pure helper
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/classifyEntitlement\(([^\n]*)\)/g)) if (!/(ev|evidence|e)\.status|freshness|'STALE'|'FRESH'/.test(m[1])) offenders.push(`${f}: ${m[0].slice(0, 90)}`);
      for (const m of s.matchAll(/scheduledRunGate\(\{([^\n]*)\}\)/g)) if (!/freshness/.test(m[1])) offenders.push(`${f}: ${m[0].slice(0, 90)}`);
    }
    expect(offenders).toEqual([]);
  });
  it('the production authoriser builds its inputs with the evidence provider, and the shipped deps expose a required evidence port', () => {
    expect(readFileSync(join(SRC, 'infra/enterprise/authContext.ts'), 'utf8')).toMatch(/licence: evidence/);
    expect(readFileSync(join(SRC, 'resolvers/enterprise/registry.ts'), 'utf8')).toMatch(/evidence\(request: unknown\): Promise<LicenceEvidence> \| LicenceEvidence;/);
  });
  it('consumer.ts attaches the licence evidence through the same composition as the pump', () => {
    const c = readFileSync(join(SRC, 'enterprise/consumer.ts'), 'utf8'); expect(c).toMatch(/withLicenceFallback\(forgeCollectionPorts\(context\), context, LICENCE_FALLBACK_BUILD/); expect(c).toMatch(/createConsumerEntry\(composeConsumerPorts/);
  });
});

describe('owner directive: revoking delegated access and reducing optional activity works in ANY licence state', () => {
  it('every revoke / withdraw key is FREE_FLOOR and allowed in every evidence state, including a full lapse and unavailable evidence', async () => {
    const { KEY_LAPSE_CLASS } = await import('../../../../src/domain/enterprise/licenceLapsePolicy');
    const keys = Object.keys(KEY_LAPSE_CLASS).filter((k) => /revoke|withdraw/i.test(k)); expect(keys).toEqual(expect.arrayContaining(['ft_revokeRole_v1', 'ft_revokeException_v1']));
    for (const k of keys) { expect(KEY_LAPSE_CLASS[k], k).toBe('FREE_FLOOR'); for (const e of [ev(INACTIVE), ev(EXPIRED), ev({ active: 'yes' }), ev(undefined), missingEvidence('x'), unavailableEvidence('x'), ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION')]) expect(licenceWorkDecision(classifyEntitlement(readLicenseSnapshot(e.raw), NOW, e.status), KEY_LAPSE_CLASS[k]).allowed, `${k} ${e.status}`).toBe(true); }
  });
});
