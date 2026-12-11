/**
 * R77 licensing fixes (defects R77-L2, L3, L5 of docs/enterprise/PAID_LICENSING_READINESS_R77.md), each with negative controls. LOCAL_PROVEN on the simulated platform only (no hosted claim).
 *   L2  the live sharing inventory is NEW_PAID_WORK in the lapse table, ADMIN_LICENSED in the registry, refused by the CENTRAL decision (typed, zero Jira calls); its stored counterpart stays free floor.
 *   L3  an INCREASE of the evidence / audit retention refused for the licence carries the bounded licenceCode, customer text and recovery (the same fields as the central refusal); reductions stay allowed.
 *   L5  the FREE build's preflight LICENCE row says nothing about paid features (the licensed variant keeps the wording: tests/licensing/licensingFixesLicensedVariantR77.test.ts).
 * L4 is in tests/migration/schemaNegativeControlsR77.test.ts, L6 in tests/release/prefreezeCheckR77.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { storeBytes, diffBytes } from '../upgrade/fixtures/seed.mts';
import { KEY_LAPSE_CLASS, LICENCE_DENIAL_TEXT, lapseClassOfKey, licenceRefusalFields } from '../../src/domain/enterprise/licenceLapsePolicy';
import { buildPreflight } from '../../src/domain/enterprise/collection/preflight';
import { CAPABILITY_TIER } from '../../src/domain/enterprise/capabilityTiers';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';

const who = { accountId: 'SYN_admin' };
const PAST = '2026-11-01T00:00:00Z';
const world = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'licfix', users: 30, projects: 5, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
// hand-written oracle (not derived from licenceDenialCode): raw licence -> bounded code and recovery
const NOT_ENTITLED: Array<[string, unknown, string, 'RETRY' | 'CHECK_SUBSCRIPTION']> = [
  ['never licensed', undefined, 'LICENSE_REQUIRED', 'CHECK_SUBSCRIPTION'],
  ['inactive', LICENSE.inactive, 'LICENCE_INACTIVE', 'CHECK_SUBSCRIPTION'],
  ['expired', LICENSE.expired, 'LICENCE_EXPIRED', 'CHECK_SUBSCRIPTION'],
  ['trial lapsed', { active: false, isEvaluation: true, trialEndDate: PAST }, 'LICENCE_EXPIRED', 'CHECK_SUBSCRIPTION'],
  ['malformed (active "yes")', LICENSE.malformed, 'LICENCE_MALFORMED', 'RETRY'],
  ['active flag missing', { type: 'COMMERCIAL' }, 'LICENCE_UNKNOWN', 'RETRY'],
];

describe('R77-L2: the live sharing inventory is classified by what it does (reads Jira now = new paid work), table and handler agree', () => {
  const KEY = 'ft_getSharingInventory_v1';
  it('the generated lapse table, the registry class and the capability tier all say NEW_PAID_WORK / ADMIN_LICENSED / PAID; its stored counterpart is free floor', () => {
    expect(KEY_LAPSE_CLASS[KEY]).toBe('NEW_PAID_WORK'); expect(lapseClassOfKey(KEY)).toBe('NEW_PAID_WORK');
    const c: any = ENTERPRISE_MODULES.map((m) => m.classification[KEY]).find(Boolean); expect(c).toMatchObject({ class: 'ADMIN_LICENSED' }); expect(CAPABILITY_TIER[c.capability as keyof typeof CAPABILITY_TIER]).toBe('PAID');
    expect(KEY_LAPSE_CLASS.ft_getReviewReport_v1).toBe('FREE_FLOOR');   // stored evidence: never licence-gated
  });
  it.each(NOT_ENTITLED)('%s: refused by the central decision with the typed reason, ZERO Jira calls, nothing written; the stored review report and stored inventory still answer', async (_n, raw, code, recovery) => {
    const a = world(); a.transport.script = 'ADMIN'; const before = storeBytes(a.rt.world as never); const j0 = a.rt.world.meter.jira.calls;
    const r = await a.call(KEY, {}, { ...who, license: raw });
    expect(r).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: code, recoveryCode: recovery }); expect(typeof r.reason).toBe('string'); expect(typeof r.nextStep).toBe('string');
    expect(a.rt.world.meter.jira.calls, 'no Jira call before the decision').toBe(j0); expect(diffBytes(before, storeBytes(a.rt.world as never))).toEqual({ changed: [], added: [], removed: [] });
    const rep = await a.call('ft_getReviewReport_v1', {}, { ...who, license: raw }); expect(rep.ok, JSON.stringify(rep).slice(0, 160)).toBe(true);   // existing evidence access is not tied to the licence
    for (const k of ['ft_getInventorySnapshot_v1', 'ft_listInventorySnapshots_v1']) expect((await a.call(k, {}, { ...who, license: raw })).status).not.toBe('LICENSE_REQUIRED');
  });
  it.each([['active', LICENSE.active], ['trial', LICENSE.trial]])('POSITIVE CONTROL, %s: the same key is allowed and DOES call Jira (so the refusals above are the gate, not a broken fixture)', async (_n, raw) => {
    const a = world(); a.transport.script = 'ADMIN'; const j0 = a.rt.world.meter.jira.calls; const r = await a.call(KEY, {}, { ...who, license: raw });
    expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true); expect(a.rt.world.meter.jira.calls).toBeGreaterThan(j0);
  });
  it('NEGATIVE CONTROL: no OTHER key is both a live-Jira reader and filed under a free class: every free-class key answers an entitled-or-not administrator with zero Jira calls on an empty store', async () => {
    const a = world(); const free = (a.keys as string[]).filter((k) => ['FREE_FLOOR', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION'].includes(lapseClassOfKey(k)) && !/^ft_auditor|^ft_startCollectionJob|^ft_collect|^ft_storage|^ft_writeRestoreField|^ft_privacy/.test(k));
    expect(free.length).toBeGreaterThan(50); const live: string[] = [];
    for (const k of free) { a.transport.script = 'ADMIN'; const j = a.rt.world.meter.jira.calls; await a.call(k, {}, { ...who, license: LICENSE.expired }); if (a.rt.world.meter.jira.calls > j) live.push(k); }
    expect(live, 'a free-class key that reads Jira live is the R77-L2 defect pattern').toEqual([]);
  });
});

describe('R77-L3: retention INCREASE refusals carry the bounded licence reason', () => {
  const ev = (a: any, p: Record<string, unknown>, lic: unknown) => { a.transport.script = 'ADMIN'; return a.call('ft_evidenceRetention_v1', p, { ...who, license: lic }); };
  const au = (a: any, p: Record<string, unknown>, lic: unknown) => { a.transport.script = 'ADMIN'; return a.call('ft_auditRetention_v1', p, { ...who, license: lic }); };
  it.each(NOT_ENTITLED)('%s: evidence retention increase is LICENSE_REQUIRED with licenceCode, text and recovery; nothing changes', async (_n, raw, code, recovery) => {
    const a = makeAcceptance({ identity: 'ON', evidenceRetention: true }); const r = await ev(a, { action: 'SET', days: 180, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }, raw);
    expect(r).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_ENTITLEMENT', status: 'LICENSE_REQUIRED', licenceCode: code, recoveryCode: recovery, reason: LICENCE_DENIAL_TEXT[code as keyof typeof LICENCE_DENIAL_TEXT].reason, nextStep: LICENCE_DENIAL_TEXT[code as keyof typeof LICENCE_DENIAL_TEXT].nextStep });
    expect((await ev(a, { action: 'GET' }, LICENSE.active)).data.settings.days).toBe(90);
  });
  it.each(NOT_ENTITLED)('%s: audit retention increase is LICENSE_REQUIRED with licenceCode, text and recovery; nothing changes', async (_n, raw, code, recovery) => {
    const a = makeAcceptance({ identity: 'ON', auditRetention: true }); expect((await au(a, { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 0 }, LICENSE.active)).ok).toBe(true);   // a reduction from the defaults, allowed
    const r = await au(a, { action: 'SET', ttlDays: 300, cap: 2000, expectedSeq: 1, acknowledgeProjectedCost: true }, raw);
    expect(r).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_ENTITLEMENT', status: 'LICENSE_REQUIRED', licenceCode: code, recoveryCode: recovery, reason: LICENCE_DENIAL_TEXT[code as keyof typeof LICENCE_DENIAL_TEXT].reason });
    expect((await au(a, { action: 'GET' }, LICENSE.active)).data.settings).toEqual({ ttlDays: 100, cap: 2000 });
  });
  it('POSITIVE CONTROLS: an entitled increase is not refused for the licence (it asks for the acknowledgement instead); a REDUCTION works in every non-entitled state and carries no licence fields', async () => {
    const a = makeAcceptance({ identity: 'ON', evidenceRetention: true });
    const r = await ev(a, { action: 'SET', days: 180, expectedSeq: 0 }, LICENSE.active); expect(r).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT' }); expect(r.licenceCode).toBeUndefined(); expect(r.status).not.toBe('LICENSE_REQUIRED');
    expect(await ev(a, { action: 'SET', days: 180, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }, LICENSE.trial)).toMatchObject({ ok: true });
    for (const [, raw] of NOT_ENTITLED) { const b = makeAcceptance({ identity: 'ON', evidenceRetention: true }); await ev(b, { action: 'SET', days: 180, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }, LICENSE.active); const red = await ev(b, { action: 'SET', days: 90, expectedSeq: 1 }, raw); expect(red, String(raw)).toMatchObject({ ok: true }); expect(red.licenceCode).toBeUndefined(); }
  });
  it('licenceRefusalFields is bounded: an unknown, missing or hostile code falls back to LICENSE_REQUIRED, never echoed (negative control)', () => {
    for (const bad of [undefined, null, 5, {}, 'LICENCE_DOES_NOT_EXIST', '__proto__', 'constructor', 'toString', '<script>']) expect(licenceRefusalFields(bad)).toMatchObject({ licenceCode: 'LICENSE_REQUIRED', recoveryCode: 'CHECK_SUBSCRIPTION' });
    for (const code of Object.keys(LICENCE_DENIAL_TEXT)) expect(licenceRefusalFields(code).licenceCode).toBe(code);
  });
});

describe('R77-L5: the FREE build preflight says nothing about paid features', () => {
  const OK = { adminVerified: true, entitlement: 'UNLICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false } as const;
  const PAID_WORDS = /paid|upgrade|subscri|manage apps|campaigns and policies|trial|purchase|price/i;
  const row = (p: ReturnType<typeof buildPreflight>) => p.checks.find((c) => c.id === 'LICENCE')!;
  it.each(['UNLICENSED', 'UNKNOWN', null] as const)('domain: licensing not enabled (absent or false) and entitlement %s: a neutral READY row, no next step, no paid wording', (ent) => {
    for (const flag of [undefined, false] as const) { const r = row(buildPreflight({ ...OK, entitlement: ent, licensingEnabled: flag } as never)); expect(r).toMatchObject({ state: 'READY', blocksStart: false, nextStep: null }); expect(`${r.title} ${r.detail}`).not.toMatch(PAID_WORDS); }
  });
  it('NEGATIVE CONTROL: with licensing enabled the original licence wording is kept (so the test above detects the wording, not an empty row)', () => {
    const r = row(buildPreflight({ ...OK, licensingEnabled: true } as never)); expect(`${r.title} ${r.detail} ${r.nextStep}`).toMatch(PAID_WORDS); expect(r.nextStep).toMatch(/Manage apps/);
  });
  it('through the real handler of the FREE build (build switch off), for a never-licensed install and every lapsed state, preflight, first-run guide and support text carry no paid wording', async () => {
    for (const lic of [undefined, LICENSE.expired, LICENSE.inactive, LICENSE.malformed]) {
      const a = world(); a.transport.script = 'ADMIN';
      for (const k of ['ft_getCollectionPreflight_v1', 'ft_getFirstRunGuide_v1', 'ft_getSupportDetails_v1']) {
        const r = await a.call(k, {}, { ...who, license: lic }); expect(r.ok, k).toBe(true);
        const text = JSON.stringify(r.data); expect(text, `${k}`).not.toMatch(/if you want paid features|Check the app licence|campaigns and policies, is refused/i);
        if (k === 'ft_getCollectionPreflight_v1') { const l = r.data.checks.find((c: any) => c.id === 'LICENCE'); expect(l).toMatchObject({ state: 'READY', nextStep: null, blocksStart: false }); expect(r.data.canStart).toBe(true); }
      }
    }
  });
});
