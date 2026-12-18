/**
 * PAID-LICENSING READINESS HARNESS (R77, D14). Evidence class LOCAL_PROVEN on the SIMULATED platform only (harness world: FakeJira, FakeKvs, real resolver registry, real central authorisation). Nothing here
 * is hosted evidence: whether `context.license` exists outside production, its date formats and its casing are the UNVERIFIED items of docs/enterprise/LICENCE_CONTRACT.md and need the owner-run
 * non-production validation (docs/enterprise/PAID_LICENSING_READINESS_R77.md, section 5). Nothing activates paid mode: production manifest.yml stays FREE.
 *
 * It does NOT repeat the existing suites (licenceR72 mapping, licenceFreshnessR76 freshness/policy table, licenceFallbackR75 adapter, hardenR76g evidence-state x key matrix, upgrade/v300_* store compat). It adds what they
 * do not: (1) an independent, hand-written oracle for the state -> typed refusal-code mapping at the REAL registry for every NEW_PAID_WORK and CONTINUE_AUTHORISED_WORK key with REAL handlers, with a zero-write assertion;
 * (2) a totality check over EVERY registered key (refused for the licence <=> its lapse class says so; the free floor is never refused); (3) a licensed -> lapsed -> never-licensed -> resubscribed lifecycle over real
 * collected evidence proving reads and the verifiable export stay byte-stable and nothing is lost; (4) manifest A vs B differ only by the licensing flag, on the recorded fingerprint shape.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import YAML from 'yaml';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { storeBytes, diffBytes } from '../upgrade/fixtures/seed.mts';
import { classifyEntitlement, readLicenseSnapshot, paidFeaturesAllowed } from '../../src/domain/enterprise/entitlement';
import { platformContextEvidence, LICENCE_WORK_CLASSES, licenceWorkDecision } from '../../src/domain/enterprise/licenceFreshness';
import { KEY_LAPSE_CLASS, LICENCE_DENIAL_TEXT, lapseClassOfKey, licenceDenialCode } from '../../src/domain/enterprise/licenceLapsePolicy';
import { runExport, webHasher } from '../../src/gadget-ui/src/components/ExportAction';
import { canonicalJson, sha256Hex } from '../../src/domain/enterprise/canonical';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const PAST = '2026-11-01T00:00:00Z', FUTURE = '2027-02-01T00:00:00Z';
const who = { accountId: 'SYN_admin' };
const assess = (raw: unknown, now = NOW) => classifyEntitlement(readLicenseSnapshot(raw), now, platformContextEvidence(raw).status);

// ---- (A) only `active === true` is paid: independent oracle, hostile shapes -------------------------------------------------------------------------------------------------------------------------------
describe('A. entitlement mapping is fail-closed: only a boolean active:true is paid', () => {
  // [label, raw licence, expected state, expected reason]
  const TABLE: Array<[string, unknown, string, string]> = [
    ['pre-licensing install (no licence object)', undefined, 'UNLICENSED', 'LICENSE_UNDEFINED'],
    ['active paid', { active: true, isEvaluation: false }, 'LICENSED', 'ACTIVE_PAID'],
    ['active evaluation (trial)', { active: true, isEvaluation: true, trialEndDate: FUTURE }, 'TRIAL', 'ACTIVE_EVALUATION'],
    ['inactive', { active: false }, 'UNLICENSED', 'INACTIVE'],
    ['inactive, subscription end in the past', { active: false, subscriptionEndDate: PAST }, 'UNLICENSED', 'EXPIRED'],
    ['trial lapsed (inactive, trial end in the past)', { active: false, isEvaluation: true, trialEndDate: PAST }, 'UNLICENSED', 'EXPIRED'],
    ['inactive but end date in the future', { active: false, subscriptionEndDate: FUTURE }, 'UNLICENSED', 'INACTIVE'],
    ['active flag missing, other fields present', { type: 'COMMERCIAL', isEvaluation: false }, 'UNKNOWN', 'ACTIVE_FLAG_MISSING'],
    ['deprecated isActive alone is not an authority', { isActive: true }, 'UNKNOWN', 'ACTIVE_FLAG_MISSING'],
    ['isActive true cannot override active false', { active: false, isActive: true }, 'UNLICENSED', 'INACTIVE'],
    ['edition marker cannot override active false', { active: false, capabilitySet: 'capabilityAdvanced' }, 'UNLICENSED', 'INACTIVE'],
    ['unknown authority-looking fields are ignored', { active: false, paid: true, licensed: true, edition: 'advanced' }, 'UNLICENSED', 'INACTIVE'],
    ['active as string "true"', { active: 'true' }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['active as number 1', { active: 1 }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['active null', { active: null }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['active as string "yes"', { active: 'yes' }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['unrecognised capabilitySet', { active: true, capabilitySet: 'capabilityEnterprise' }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['invalid end date', { active: true, subscriptionEndDate: 'not-a-date' }, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['licence is a string', 'active', 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['licence is an array', [{ active: true }], 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['licence is a number', 1, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['licence is null', null, 'UNKNOWN', 'MALFORMED_LICENSE'],
    ['prototype key', JSON.parse('{"active":true,"__proto__":{"active":true}}'), 'UNKNOWN', 'MALFORMED_LICENSE'],
  ];
  it.each(TABLE)('%s', (_label, raw, state, reason) => {
    const a = assess(raw);
    expect([a.state, a.reason]).toEqual([state, reason]);
    expect(paidFeaturesAllowed(a)).toBe(state === 'LICENSED' || state === 'TRIAL');
  });
  it('the paid states are exactly two rows of the table (negative control against a table that grants everywhere)', () => {
    expect(TABLE.filter(([, raw]) => paidFeaturesAllowed(assess(raw))).map(([l]) => l)).toEqual(['active paid', 'active evaluation (trial)']);
  });
  it('a date in the past while active:true does not revoke the platform answer (active is the sole authority) but is surfaced as an anomaly, never silently', () => {
    const a = assess({ active: true, isEvaluation: false, subscriptionEndDate: PAST });
    expect(a.state).toBe('LICENSED'); expect(a.anomalies).toContain('END_DATE_IN_PAST_WHILE_ACTIVE');
  });
  it('trial -> lapse -> resubscribe at an injected clock: no sticky lapse, no sticky grant', () => {
    const trial = { active: true, isEvaluation: true, trialEndDate: '2026-12-12T00:00:00Z' };
    const seq = [
      ['day 1: trial running', trial, NOW, 'TRIAL'],
      ['platform flips active=false at trial end', { active: false, isEvaluation: true, trialEndDate: '2026-12-12T00:00:00Z' }, Date.parse('2026-12-12T00:00:01Z'), 'UNLICENSED'],
      ['same lapsed answer a month later', { active: false, isEvaluation: true, trialEndDate: '2026-12-12T00:00:00Z' }, Date.parse('2027-01-12T00:00:00Z'), 'UNLICENSED'],
      ['customer subscribes', { active: true, isEvaluation: false, subscriptionEndDate: '2028-01-01T00:00:00Z' }, Date.parse('2027-01-13T00:00:00Z'), 'LICENSED'],
      ['subscription ends', { active: false, isEvaluation: false, subscriptionEndDate: '2028-01-01T00:00:00Z' }, Date.parse('2028-01-02T00:00:00Z'), 'UNLICENSED'],
    ] as const;
    expect(seq.map(([, raw, now]) => assess(raw, now).state)).toEqual(seq.map((s) => s[3]));
  });
  it('STALE or MISSING or UNAVAILABLE evidence of an ACTIVE answer is never paid (mapping level; the registry matrix is tests/domain/enterprise/hardenR76g)', () => {
    for (const status of ['STALE', 'MISSING', 'UNAVAILABLE'] as const) expect(paidFeaturesAllowed(classifyEntitlement(readLicenseSnapshot(LICENSE.active), NOW, status))).toBe(false);
    expect(paidFeaturesAllowed(classifyEntitlement(readLicenseSnapshot(LICENSE.active), NOW, 'FRESH'))).toBe(true);
  });
});

// ---- (B)+(C) real registry, real handlers, every key --------------------------------------------------------------------------------------------------------------------------------------------------
const world = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'licreadiness', users: 30, projects: 5, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
// hand-written oracle (NOT derived from licenceDenialCode): raw licence -> the code the administrator sees
const REFUSAL: Array<[string, unknown, string, 'RETRY' | 'CHECK_SUBSCRIPTION']> = [
  ['pre-licensing install (4 existing installs)', undefined, 'LICENSE_REQUIRED', 'CHECK_SUBSCRIPTION'],
  ['inactive', LICENSE.inactive, 'LICENCE_INACTIVE', 'CHECK_SUBSCRIPTION'],
  ['expired', LICENSE.expired, 'LICENCE_EXPIRED', 'CHECK_SUBSCRIPTION'],
  ['trial lapsed', { active: false, isEvaluation: true, trialEndDate: PAST }, 'LICENCE_EXPIRED', 'CHECK_SUBSCRIPTION'],
  ['malformed (active "yes")', LICENSE.malformed, 'LICENCE_MALFORMED', 'RETRY'],
  ['active flag missing', { type: 'COMMERCIAL' }, 'LICENCE_UNKNOWN', 'RETRY'],
  ['active as string "true"', { active: 'true' }, 'LICENCE_MALFORMED', 'RETRY'],
];
describe('B. every gated key through the REAL registry: refused with a typed licence reason, zero writes; entitled states pass the gate', () => {
  const w = world(); const keys = w.keys as string[];
  const gated = keys.filter((k) => ['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK'].includes(lapseClassOfKey(k)));
  it('there are gated keys of both classes and every registered key has an explicit lapse row (negative control against an empty or unclassified table)', () => {
    expect(gated.filter((k) => lapseClassOfKey(k) === 'NEW_PAID_WORK').length).toBeGreaterThanOrEqual(15);
    expect(gated.filter((k) => lapseClassOfKey(k) === 'CONTINUE_AUTHORISED_WORK').length).toBeGreaterThanOrEqual(5);
    expect(keys.filter((k) => !(k in KEY_LAPSE_CLASS))).toEqual([]);
  });
  it.each(REFUSAL)('%s: every gated key is refused LICENSE_REQUIRED with the expected bounded code and recovery, and NOTHING is written', async (_n, raw, code, recovery) => {
    const before = storeBytes(w.rt.world as never); const wrong: string[] = [];
    for (const k of gated) {
      const r = await w.call(k, {}, { ...who, license: raw });
      if (!(r.ok === false && r.status === 'LICENSE_REQUIRED' && r.licenceCode === code && r.recoveryCode === recovery && typeof r.reason === 'string' && r.reason.length > 0 && typeof r.nextStep === 'string')) wrong.push(`${k}:${r.status}:${r.licenceCode}`);
    }
    expect(wrong).toEqual([]);
    expect(diffBytes(before, storeBytes(w.rt.world as never))).toEqual({ changed: [], added: [], removed: [] });
    expect(LICENCE_DENIAL_TEXT[code as keyof typeof LICENCE_DENIAL_TEXT].recovery).toBe(recovery);   // the customer text table agrees with the oracle
  });
  it('the refusal text never claims data loss and always says stored evidence, collection, export and deletion remain available (free floor wording)', () => {
    for (const [code, t] of Object.entries(LICENCE_DENIAL_TEXT)) { expect(t.reason, code).toMatch(/Stored evidence, collection, export and deletion remain available/); expect(`${t.reason} ${t.nextStep}`, code).not.toMatch(/\b(deleted|lost|removed)\b/i); }
  });
  it.each([['active', LICENSE.active], ['trial', LICENSE.trial]])('POSITIVE CONTROL, %s: no gated key is refused for the licence (the gate is observable, so the refusals above are the gate and not a broken fixture)', async (_n, raw) => {
    const refused: string[] = [];
    for (const k of gated) { const r = await w.call(k, {}, { ...who, license: raw }); if (r.status === 'LICENSE_REQUIRED' || r.licenceCode !== undefined) refused.push(k); }
    expect(refused).toEqual([]);
  });
  it('every code the registry can emit is a member of the bounded LicenceDenialCode set and maps from exactly one assessment reason', () => {
    const reasons = ['LICENCE_STALE', 'LICENCE_MISSING', 'LICENCE_UNAVAILABLE', 'EXPIRED', 'INACTIVE', 'MALFORMED_LICENSE', 'ACTIVE_FLAG_MISSING', 'LICENSE_UNDEFINED', 'ACTIVE_PAID', 'ACTIVE_EVALUATION'] as const;
    const codes = reasons.map((r) => licenceDenialCode({ reason: r })); expect(new Set(codes)).toEqual(new Set(Object.keys(LICENCE_DENIAL_TEXT)));
    for (const c of codes) expect(c).toMatch(/^LICEN[CS]E_?[A-Z_]*$/);
  });
});

describe('C. totality over EVERY registered key (real handlers, empty payload): refused for the licence only where the lapse class says so; the free floor is never refused', () => {
  const w = world(); const keys = w.keys as string[];
  const NEVER = ['FREE_FLOOR', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION', 'INTEGRITY_CRITICAL'];
  const GATED = ['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK'];
  // R77-L2: the former exception (ft_getSharingInventory_v1: table EVIDENCE_ACCESS, handler NEW_PAID_WORK) is gone: the table says NEW_PAID_WORK, the registry says ADMIN_LICENSED, the central decision refuses it. No key is exempt from this totality check.
  const LIVE_ANALYSIS: string[] = [];
  it.each(REFUSAL.map((r) => [r[0], r[1]] as const))('%s', async (_n, raw) => {
    const floorRefused: string[] = [], gatedPassed: string[] = [], exportOdd: string[] = [], untyped: string[] = [], liveNotRefused: string[] = []; let seen = 0;
    for (const k of keys.filter((x) => !/^ft_auditor/.test(x))) {   // auditor-audience keys need a grant, not an administrator (tests/runtime/acceptance/34, 36, 38)
      const cls = lapseClassOfKey(k); const r = await w.call(k, {}, { ...who, license: raw }); seen++;
      const refusedForLicence = r?.status === 'LICENSE_REQUIRED' || r?.code === 'LICENSE_REQUIRED';   // central gate (status) OR an in-handler licence refusal (code)
      if (refusedForLicence && !(r.ok === false && typeof r.licenceCode === 'string' && (r.licenceCode in LICENCE_DENIAL_TEXT))) untyped.push(k);   // every licence refusal, wherever it is made, is typed
      if (LIVE_ANALYSIS.includes(k)) { if (!refusedForLicence) liveNotRefused.push(k); continue; }
      if (NEVER.includes(cls) && refusedForLicence) floorRefused.push(`${k}:${r.licenceCode}`);
      if (GATED.includes(cls) && !refusedForLicence) gatedPassed.push(k);
      if (cls === 'EVIDENCE_EXPORT' && refusedForLicence && raw !== undefined) exportOdd.push(k);   // export of existing evidence survives every lapse; only a never-licensed install may be refused by the class rule
    }
    expect(seen).toBeGreaterThan(90);
    expect(floorRefused).toEqual([]); expect(gatedPassed).toEqual([]); expect(exportOdd).toEqual([]); expect(untyped, 'every licence refusal carries a bounded licenceCode (R77-L1)').toEqual([]); expect(liveNotRefused).toEqual([]);
  });
  it('every lapse class used by a key is a known work class and licenceWorkDecision agrees with the table for each lapsed state (class-level cross-check of the registry result)', () => {
    for (const k of keys) expect(LICENCE_WORK_CLASSES as readonly string[]).toContain(lapseClassOfKey(k));
    for (const [, raw] of REFUSAL) { const a = assess(raw); for (const cls of GATED) expect(licenceWorkDecision(a, cls as never).allowed, `${cls} ${a.reason}`).toBe(false); for (const cls of NEVER) expect(licenceWorkDecision(a, cls as never).allowed, `${cls} ${a.reason}`).toBe(true); }
  });
});

// ---- (D) lifecycle over real collected evidence ------------------------------------------------------------------------------------------------------------------------------------------------------
// reads that DESCRIBE the licence state by design (checklist/support wording, the monitoring entitlement dimension) or are live Jira analysis (refused, typed, with the stored review report as the free counterpart)
const AFTER_EXPORT = ['ft_getFirstResultChecklist_v1'];
const LICENCE_WORDING = ['ft_getCollectionStatus_v1', 'ft_getFirstRunGuide_v1', 'ft_getCollectionPreflight_v1', 'ft_getSupportDetails_v1', 'ft_getSharingInventory_v1'];
const norm = (v: unknown): string => JSON.stringify(v).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<T>').replace(/"entitlement":"(VALID|NOT_VALID)"/g, '"entitlement":"<E>"');
describe('D. licensed -> lapsed -> never-licensed view -> resubscribed over real collected evidence: floor retained, nothing lost', () => {
  it('collects while licensed; after a lapse every stored-evidence read answers the same (modulo timestamps and the entitlement dimension), the verifiable export is byte-identical, paid work is refused, free-floor collection still commits, and resubscribing resumes paid work with the earlier evidence intact', async () => {
    const a = world(); const hasher = webHasher(webcrypto.subtle as unknown as SubtleCrypto);
    let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lic-life-0001', collectionKind: 'FULL' }, { ...who, license: LICENSE.trial }); if (r.data.job.terminal) break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state).toBe('COMMITTED');   // collected under a TRIAL licence
    const runRef = (await a.call('ft_getFirstRunGuide_v1', {}, { ...who, license: LICENSE.active })).data.exportRunId as string; expect(runRef).toBe(r.data.job.jobId);
    const readKeys = (a.keys as string[]).filter((k) => ['EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION'].includes(lapseClassOfKey(k)) && !/^ft_auditor/.test(k));
    const licensed: Record<string, string> = {}; for (const k of readKeys) { const x = await a.call(k, {}, { ...who, license: LICENSE.active }); if (x.ok === true) licensed[k] = norm(x); }
    const okKeys = Object.keys(licensed); expect(okKeys.length).toBeGreaterThanOrEqual(30); expect(okKeys.filter((k) => !LICENCE_WORDING.includes(k)).length).toBeGreaterThanOrEqual(30);
    const exp = (lic: unknown) => runExport({ invoke: (k, p) => a.call(k, p, { ...who, license: lic }), runRef, hasher }) as Promise<any>;
    const e0 = await exp(LICENSE.active); expect(e0.ok).toBe(true);
    const verify: any = await import('../../tools/verify_evidence_pack.mjs'); expect(verify.verifyPack(Buffer.from(e0.bytes)).ok).toBe(true);
    const stored = storeBytes(a.rt.world as never);

    for (const [label, lic] of [['expired', LICENSE.expired], ['inactive', LICENSE.inactive], ['malformed', LICENSE.malformed], ['never licensed', undefined]] as const) {
      const differ: string[] = []; for (const k of okKeys) { const x = await a.call(k, {}, { ...who, license: lic }); const want = AFTER_EXPORT.includes(k) ? norm(await a.call(k, {}, { ...who, license: LICENSE.active })) : licensed[k]; if (norm(x) !== want && !LICENCE_WORDING.includes(k)) differ.push(k); }   // AFTER_EXPORT keys read the audit trail, which the export above appended to: compared with a fresh licensed read, still licence-independent
      expect(differ, `${label}: reads must equal the licensed answer`).toEqual([]);
      const live = await a.call('ft_getSharingInventory_v1', {}, { ...who, license: lic }); expect(live).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); expect(typeof live.licenceCode).toBe('string');
      const pre = (await a.call('ft_getCollectionPreflight_v1', {}, { ...who, license: lic })).data; expect(pre.canStart, `${label}: collection can still start`).toBe(true);
      const lapsedStatus = (await a.call('ft_getCollectionStatus_v1', {}, { ...who, license: lic })).data;   // the status read keeps working and is the one place the entitlement dimension is allowed to change
      expect(lapsedStatus.monitoring.health.dimensions.entitlement).not.toBe('VALID'); expect(['NOT_VALID', 'UNKNOWN']).toContain(lapsedStatus.monitoring.health.dimensions.entitlement);
      const e = await exp(lic); expect(e.ok, `${label} export`).toBe(true); expect(e.sha256, `${label}: export bytes`).toBe(e0.sha256); expect(verify.verifyPack(Buffer.from(e.bytes)).ok).toBe(true);
      expect(diffBytes(stored, storeBytes(a.rt.world as never)), `${label}: reads and export must not change stored evidence`).toEqual({ changed: [], added: [], removed: [] });
    }
    // paid work refused (typed), still nothing written
    expect((await a.call('ft_campCreateCampaign_v1', {}, { ...who, license: LICENSE.expired })).licenceCode).toBe('LICENCE_EXPIRED');
    expect(diffBytes(stored, storeBytes(a.rt.world as never)).changed).toEqual([]);
    // free floor under the lapse: a NEW collection still commits and the earlier run's bytes do not change
    await a.rt.world.advance(24 * 3_600_000);   // past the collection cooldown (a non-licence refusal), so the next start is decided by the licence alone
    let r2: any; for (let i = 0; i < 60; i++) { r2 = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lic-life-0002', collectionKind: 'FULL' }, { ...who, license: LICENSE.expired }); if (!r2.ok || !r2.data?.job || r2.data.job.terminal) break; await a.rt.world.advance(30_000); }
    expect(r2.data?.job, JSON.stringify(r2).slice(0, 600)).toBeDefined(); expect(r2.data.job.state).toBe('COMMITTED'); expect(r2.data.job.jobId).not.toBe(runRef);
    expect((await exp(LICENSE.expired)).sha256).toBe(e0.sha256);   // the first run is still exportable and byte-identical
    const after = storeBytes(a.rt.world as never); const lostRecords = [...stored.keys()].filter((k) => !after.has(k)); expect(lostRecords).toEqual([]);
    // resubscribe: paid work is no longer refused for the licence; nothing from before changed shape
    const resumed = await a.call('ft_campCreateCampaign_v1', {}, { ...who, license: LICENSE.active }); expect(resumed.status).not.toBe('LICENSE_REQUIRED');
    expect((await exp(LICENSE.active)).sha256).toBe(e0.sha256);
  }, 300_000);
});

// ---- (E) manifest A (production, FREE) vs B (non-production licence variant) on the recorded fingerprint shape --------------------------------------------------------------------------
describe('E. manifest A vs B differ only by the licensing flag (reuses the manifest_fingerprint shape and recorded hash)', () => {
  const ROOT = join(__dirname, '../..');
  const A: any = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8')); const B: any = YAML.parse(readFileSync(join(ROOT, 'manifest.nonprod-licence.yml'), 'utf8'));
  // the SAME shape function as tests/ci/manifest_fingerprint.test.ts
  const shapeOf = (m: any, licensing: unknown) => ({
    scopes: [...m.permissions.scopes].sort(), external: m.permissions.external ?? null,
    modules: Object.fromEntries(Object.entries(m.modules).map(([k, v]) => [k, (v as any[]).map((e) => ({ key: e.key, function: e.function ?? null, queue: e.queue ?? null, interval: e.interval ?? null, handler: e.handler ?? null, timeoutSeconds: e.timeoutSeconds ?? null, resource: e.resource ?? null })).sort((x, y) => (x.key < y.key ? -1 : 1))])),
    entities: (m.app.storage.entities as any[]).map((e) => ({ name: e.name, attributes: e.attributes, indexes: e.indexes ?? [] })).sort((x, y) => (x.name < y.name ? -1 : 1)),
    licensing, runtime: m.app.runtime.name,
  });
  const recorded = JSON.parse(readFileSync(join(ROOT, 'docs/enterprise/MANIFEST_FINGERPRINT.json'), 'utf8'));
  it('A is FREE (no licensing) and its fingerprint equals the recorded one; B is A plus app.licensing.enabled:true and nothing else', () => {
    expect(A.app.licensing ?? null).toBeNull(); expect(B.app.licensing).toEqual({ enabled: true });
    expect(sha256Hex(canonicalJson(shapeOf(A, A.app.licensing ?? null)))).toBe(recorded.sha256);
    expect(sha256Hex(canonicalJson(shapeOf(B, null)))).toBe(recorded.sha256);                      // B with the licensing flag masked has the recorded shape: scopes, modules, entities, runtime identical
    expect(sha256Hex(canonicalJson(shapeOf(B, B.app.licensing)))).not.toBe(recorded.sha256);        // negative control: the flag alone is what moves the fingerprint
    const strip = (m: any) => { const c = JSON.parse(JSON.stringify(m)); delete c.app.licensing; return c; };
    expect(strip(B)).toEqual(strip(A));                                                            // whole document, not only the fingerprint shape
  });
  it('B adds no scope and no egress, and the production allowance (three scopes) is unchanged by the licence variant', () => {
    expect(B.permissions.scopes).toEqual(A.permissions.scopes); expect(B.permissions.scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(B.permissions.external ?? null).toBeNull();
  });
});
