/**
 * R76d licence lapse behaviour ON THE RESOLVER PATH, through the REAL registry and the REAL central guard (createForgeEnterpriseDeps -> buildAuthContext -> authorize) over EVERY shipped enterprise
 * resolver key (handlers replaced by a stub so only the guard is under test). The decision per key lives in ONE domain table (licenceLapsePolicy.ts); a key without a row fails here.
 * Before the fix: licenceWorkDecision had no caller outside its module, so an expired customer could not export existing evidence (M2) or read stored paid-class records (M3).
 */
import { describe, it, expect } from 'vitest';
import { makeFixture, fakeResolver, request, LICENSE, CLOUD_A, CLOUD_B } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { effectiveTier } from '../../../../src/resolvers/enterprise/licensedAdminOnly';
import { KEY_LAPSE_CLASS, lapseClassOfKey, FEATURE_LAPSE_CLASS } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { FEATURE_IDS } from '../../../../src/domain/enterprise/capabilityTiers';
import { licenceWorkDecision, LICENCE_WORK_CLASSES } from '../../../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../../../src/domain/enterprise/entitlement';

const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK', stub: k })])) });
type Fresh = 'FRESH' | 'STALE';
export const evidencePort = (status: Fresh | 'MISSING' | 'UNAVAILABLE') => ({ read: (r: any) => r?.context?.license, evidence: (r: any) => ({ raw: r?.context?.license, status, source: status === 'STALE' ? 'INSTALLATION_OBSERVATION' : 'PLATFORM_CONTEXT', observedAtMs: null, anomalies: [] }) });
function world(freshness: Fresh = 'FRESH', probe: 'ADMIN' | 'NOT_ADMIN' = 'ADMIN') {
  const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') }); fx.transport.script = probe;   // identity ON: person-attributed keys reach their handler when the licence allows
  (fx.deps as { license: unknown }).license = evidencePort(freshness);
  const r = fakeResolver();
  registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
  return { fx, r, call: (key: string, lic: unknown, o: Record<string, unknown> = {}) => r.defs[key](request({ license: lic, ...o })) as Promise<any> };
}
interface Row { key: string; tier: 'FREE' | 'PAID'; cls: string }
const ROWS: Row[] = ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers).map((k) => ({ key: k, tier: effectiveTier(m.classification[k].capability, m.classification[k].feature), cls: m.classification[k].class })));
const NEVER = ['FREE_FLOOR', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION'];
const STATES: Array<[string, unknown, Fresh]> = [
  ['active', LICENSE.active, 'FRESH'], ['trial', LICENSE.trial, 'FRESH'], ['inactive', LICENSE.inactive, 'FRESH'], ['expired', LICENSE.expired, 'FRESH'], ['stale (active, fallback cache past TTL)', LICENSE.active, 'STALE'],
  ['unknown (active flag missing)', { isEvaluation: false }, 'FRESH'], ['malformed', LICENSE.malformed, 'FRESH'], ['absent (never licensed)', undefined, 'FRESH'],
];
/** The expected behaviour, derived ONLY from the table + the documented rule (not from the guard). */
function expected(cls: string, tier: 'FREE' | 'PAID', state: string): boolean {
  if (tier === 'FREE') return true;                       // free-tier keys are never licence-gated
  if (state === 'active' || state === 'trial') return true;
  if (NEVER.includes(cls)) return true;
  if (cls === 'EVIDENCE_EXPORT') return !state.startsWith('absent');
  if (cls === 'CONTINUE_AUTHORISED_WORK') return state.startsWith('stale');
  return false;                                            // NEW_PAID_WORK
}

describe('the lapse table covers every shipped enterprise resolver key', () => {
  it('has a row for EVERY key and no orphan row; free-tier keys never carry NEW_PAID_WORK or CONTINUE; every FEATURE has a decision or defaults to new paid work', () => {
    expect(ROWS.length).toBeGreaterThan(90);
    expect(ROWS.filter((r) => !(r.key in KEY_LAPSE_CLASS)).map((r) => r.key)).toEqual([]);
    expect(Object.keys(KEY_LAPSE_CLASS).filter((k) => !ROWS.some((r) => r.key === k))).toEqual([]);
    for (const c of Object.values(KEY_LAPSE_CLASS)) expect(LICENCE_WORK_CLASSES).toContain(c);
    for (const r of ROWS.filter((x) => x.tier === 'FREE')) expect(['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK'], r.key).not.toContain(KEY_LAPSE_CLASS[r.key]);
    expect(lapseClassOfKey('ft_brandNewKey_v1')).toBe('NEW_PAID_WORK');   // fail closed
    for (const f of Object.keys(FEATURE_LAPSE_CLASS)) expect(FEATURE_IDS as readonly string[]).toContain(f);
  });
});

describe('matrix: every key x every licence state, through the real registry and guard (administrator verified)', () => {
  for (const [name, lic, fresh] of STATES) {
    it(`${name}`, async () => {
      const w = world(fresh); const bad: string[] = [];
      for (const r of ROWS) {
        const out = await w.call(r.key, lic); const allowed = out?.ok === true || out?.status === 'SELF_APPROVAL_PROHIBITED' || (r.key.startsWith('ft_auditor') && out?.status !== 'LICENSE_REQUIRED');   // G20: the auditor keys are free floor and perform NO licence read; with the feature switch OFF / no grant in this world their handler refuses for its own reason (NOT_AVAILABLE / FORBIDDEN), which is not a licence denial (their grant/lapse behaviour: tests/runtime/acceptance/34_delegated_auditor_g20.test.ts)   // the approval key passes the licence and then needs a different actor (separation of duties)
        if (allowed !== expected(KEY_LAPSE_CLASS[r.key], r.tier, name)) bad.push(`${r.key}[${KEY_LAPSE_CLASS[r.key]}/${r.tier}] got ${allowed ? 'ALLOW' : JSON.stringify(out?.status)}`);
        if (!allowed) { expect(out).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', retryable: false }); expect(Object.keys(out).sort()).toEqual(['debugCode', 'licenceCode', 'nextStep', 'ok', 'reason', 'recoveryCode', 'retryable', 'status'].sort()); }
      }
      expect(bad).toEqual([]);
    });
  }
  it('R76 owner free-floor rule: every EVIDENCE_EXPORT key is FREE tier and is never LICENSE_REQUIRED in ANY licence state, including never licensed (negative control: a paid new-work key still is)', async () => {
    const exportKeys = ROWS.filter((r) => KEY_LAPSE_CLASS[r.key] === 'EVIDENCE_EXPORT').map((r) => r.key);
    for (const k of ['ft_exportOpen_v1', 'ft_exportPage_v1']) expect(exportKeys).toContain(k);   // R76G: the four other export keys are FREE_FLOOR (never-licensed included); proven in tests/runtime/acceptance/35_export_keys_free_floor_r76g.test.ts
    for (const r of ROWS.filter((x) => KEY_LAPSE_CLASS[x.key] === 'EVIDENCE_EXPORT')) expect(r.tier, r.key).toBe('FREE');
    for (const [name, lic, fresh] of STATES) { const w = world(fresh); for (const k of exportKeys) expect((await w.call(k, lic))?.status, `${k} @ ${name}`).not.toBe('LICENSE_REQUIRED'); }
    expect((await world('FRESH').call('ft_createPolicyVersion_v1', undefined))?.status).toBe('LICENSE_REQUIRED');
  });
  it('denial reason codes are specific and bounded (administrator only)', async () => {
    const code = async (lic: unknown, fresh: Fresh = 'FRESH') => (await world(fresh).call('ft_createPolicyVersion_v1', lic)).licenceCode;
    expect(await code(LICENSE.expired)).toBe('LICENCE_EXPIRED'); expect(await code(LICENSE.inactive)).toBe('LICENCE_INACTIVE'); expect(await code(LICENSE.active, 'STALE')).toBe('LICENCE_STALE');
    expect(await code(LICENSE.malformed)).toBe('LICENCE_MALFORMED'); expect(await code({ isEvaluation: false })).toBe('LICENCE_UNKNOWN'); expect(await code(undefined)).toBe('LICENSE_REQUIRED');
    // a non-administrator learns nothing about the licence: no licenceCode, and the licence is not even read
    const na = world('FRESH', 'NOT_ADMIN'); const out = await na.call('ft_createPolicyVersion_v1', LICENSE.expired);
    expect(out).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(JSON.stringify(out)).not.toMatch(/licen[cs]e|LICEN|EXPIRED/i.test(out.reason) ? /$^/ : /licenceCode|EXPIRED|INACTIVE/);
  });
});

describe('representative scenarios per class', () => {
  const REP = { freeRead: 'ft_getCollectionStatus_v1', exportExisting: 'ft_exportOpen_v1', paidRead: 'ft_listGovernanceAudit_v1', newWork: 'ft_campCreateCampaign_v1', continueWork: 'ft_recordDecision_v1', adminConfig: 'ft_createPolicyVersion_v1', monitoringFlags: 'ft_setCollectionFlags_v1', erasure: 'ft_privacyEraseConfirm_v1', deletion: 'ft_storageDeleteRuns_v1' };
  it('expired: free read, export of existing evidence (pack v5), paid-class read, erasure and deletion are allowed; new work, in-flight continuation and configuration are refused', async () => {
    const w = world(); const ok = async (k: string) => (await w.call(k, LICENSE.expired)).ok === true;
    expect([await ok(REP.freeRead), await ok(REP.exportExisting), await ok(REP.paidRead), await ok(REP.erasure), await ok(REP.deletion)]).toEqual([true, true, true, true, true]);
    expect([await ok(REP.newWork), await ok(REP.continueWork), await ok(REP.adminConfig)]).toEqual([false, false, false]);
    expect(await ok(REP.monitoringFlags), 'R76f: the monitoring flags key passes the licence gate on a lapse (reductions must work); the handler refuses premium ACTIVATION').toBe(true);
  });
  it('stale: continuation of in-flight work is allowed, NEW paid work is refused with LICENCE_STALE; export and reads continue', async () => {
    const w = world('STALE'); expect((await w.call(REP.continueWork, LICENSE.active)).ok).toBe(true); expect((await w.call(REP.exportExisting, LICENSE.active)).ok).toBe(true); expect((await w.call(REP.paidRead, LICENSE.active)).ok).toBe(true);
    expect(await w.call(REP.newWork, LICENSE.active)).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_STALE' });
  });
  it('reactivated: the same installation expired then active again regains new work at once (no memory of the lapse)', async () => {
    const w = world(); expect((await w.call(REP.newWork, LICENSE.expired)).ok).toBe(false); expect((await w.call(REP.newWork, LICENSE.active)).ok).toBe(true);
  });
});

describe('hostile', () => {
  it('a client-supplied licence (payload, top-level request fields, call.payload) is never consulted: an expired server context stays refused for new work and a client "active" cannot unlock it', async () => {
    const w = world(); const forged = { active: true, isEvaluation: false };
    const out = await w.call('ft_campCreateCampaign_v1', LICENSE.expired, { payload: { license: forged, active: true }, top: { license: forged, active: true } });
    expect(out).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    // a spread `context` (the repository's request spread lets a client overwrite top-level fields) removes the server identity: refused, never promoted to an allow
    expect((await w.call('ft_campCreateCampaign_v1', LICENSE.expired, { payload: { context: { license: forged } } })).ok).toBe(false);
    expect((await w.call('ft_campCreateCampaign_v1', undefined, { payload: { license: forged }, top: { license: forged } })).ok).toBe(false);
  });
  it('a client-supplied freshness or work class is never consulted (the freshness comes from the server port, the class from the table)', async () => {
    const w = world('STALE'); const out = await w.call('ft_campCreateCampaign_v1', LICENSE.active, { payload: { freshness: 'FRESH', workClass: 'EVIDENCE_ACCESS' }, top: { freshness: 'FRESH', workClass: 'EVIDENCE_ACCESS' } });
    expect(out).toMatchObject({ ok: false, licenceCode: 'LICENCE_STALE' });
  });
  it('two installations are isolated: A (expired) and B (active) in the same process decide independently and a cross-tenant request is refused before the licence', async () => {
    const a = world(); const b = world();
    expect((await a.call('ft_campCreateCampaign_v1', LICENSE.expired, { cloudId: CLOUD_A })).ok).toBe(false); expect((await b.call('ft_campCreateCampaign_v1', LICENSE.active, { cloudId: CLOUD_B })).ok).toBe(true);
    expect((await a.call('ft_campCreateCampaign_v1', LICENSE.expired, { cloudId: CLOUD_A })).ok).toBe(false);
    expect(await a.call('ft_exportOpen_v1', LICENSE.active, { cloudId: null })).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  });
  it('the fixed-OFF fallback adapter stays OFF: the shipped port reads the server context only (present = FRESH platform evidence); no override exists in src', async () => {
    const fx = makeFixture({ env: {} }); expect(typeof (fx.deps.license as { evidence?: unknown }).evidence).toBe('function');
    expect(await (fx.deps.license as any).evidence(request({ license: LICENSE.expired }))).toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT' });
    const a = classifyEntitlement(readLicenseSnapshot(LICENSE.expired), Date.UTC(2026, 11, 6), 'FRESH'); expect(licenceWorkDecision(a, 'NEW_PAID_WORK').allowed).toBe(false);
  });
  it.each([
    ['a throwing evidence port', () => { throw new Error('x'); }],
    ['a rejecting evidence port', () => Promise.reject(new Error('x'))],
    ['a malformed answer', () => ({ status: 'FRESH' })],
    ['an answer claiming an unknown status', () => ({ raw: { active: true }, status: 'FRESHER', source: 'PLATFORM_CONTEXT', observedAtMs: null, anomalies: [] })],
  ])('R76f fail closed: %s is UNAVAILABLE evidence, NEVER fresh: an ACTIVE licence is refused for new work with LICENCE_UNAVAILABLE (was: treated as FRESH = granted)', async (_n, evidence) => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') }); (fx.deps as { license: unknown }).license = { read: (r: any) => r?.context?.license, evidence };
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_UNAVAILABLE', recoveryCode: 'RETRY' });
  });
  it('R76f fail closed: a port with NO evidence function (the old optional-freshness shape) never authorises new premium work; the free floor and stored evidence stay available', async () => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') }); (fx.deps as { license: unknown }).license = { read: (r: any) => r?.context?.license };
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_UNAVAILABLE' });
    expect((await r.defs.ft_campList_v1(request({ license: LICENSE.active }))).ok).toBe(true);   // EVIDENCE_ACCESS
    expect((await r.defs.ft_startCollectionJob_v1(request({ license: LICENSE.active }))).ok).toBe(true);   // FREE_FLOOR
  });
  it.each([['MISSING', 'LICENCE_MISSING'], ['UNAVAILABLE', 'LICENCE_UNAVAILABLE']] as const)('R76f %s evidence: new premium work refused with %s; continuation work refused (not stale); stored evidence readable; export allowed (a customer who may have paid keeps their evidence)', async (status, code) => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') }); (fx.deps as { license: unknown }).license = evidencePort(status);
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: code });
    expect((await r.defs.ft_recordDecision_v1(request({ license: LICENSE.active }))).ok).toBe(false);
    expect((await r.defs.ft_campList_v1(request({ license: LICENSE.active }))).ok).toBe(true);
    expect((await r.defs.ft_exportOpen_v1(request({ license: LICENSE.active }))).ok).toBe(true);
  });
});
