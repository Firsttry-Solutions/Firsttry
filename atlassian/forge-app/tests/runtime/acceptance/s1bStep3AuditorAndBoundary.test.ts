/**
 * S1b step 3/4: the auditor path (an existing, explicitly granted scope; known authority is metadata, never an entitlement), runtime validation of authority values, no optional
 * bypass of the reader check, and installation partitioning, all through the real registry and guards (no test of a slot against itself is counted as isolation).
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { disclosureDecision, disclosureForReader, isKnownAuthority, isPrivilegedAuthority, COLLECTION_AUTHORITIES, authorityOfRef } from '../../../src/domain/enterprise/collection/authority';
import { readerKindOfCall, runDisclosure } from '../../../src/infra/enterprise/disclosureGuard';
import { legacySnapshot } from '../../domain/enterprise/runtimeC/harness.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;

async function setup() {
  const w: any = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a;
  const now = () => a.rt.ports.clock.nowMs();
  const asAdmin = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin' }); };
  const asAuditor = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'NOT_ADMIN'; try { return await a.call(key, payload, { accountId: 'SYN_auditor' } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (over: Record<string, unknown> = {}) => asAdmin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'PACKS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  return { w, a, now, asAdmin, asAuditor, grant };
}
/** Make the seeded legacy snapshot readable by the evidence reader (a stored index entry needs its creation time, as every shipped entry has). */
function indexLegacy(a: any, nowMs: number) {
  const idx = a.rt.world.kvs.rawGet('ft:snapshot:index:v1');
  a.rt.world.kvs.rawSet('ft:snapshot:index:v1', { ...idx, entries: idx.entries.map((e: any) => ({ ...e, createdAtUtc: iso(nowMs - DAY) })) });
}

describe('S1b: authority values are validated at runtime before they are classed known or privileged', () => {
  const FORGED = [undefined, null, '', 'GOD', 'app_scheduled', 'APP_SCHEDULED ', 'ADMIN_INITIATED_USER\n', 7, {}, [], true, 'constructor', '__proto__'];
  it.each(FORGED.map((v) => [String(JSON.stringify(v)), v]))('forged authority %s is never known, never privileged', (_n, v) => {
    expect(isKnownAuthority(v as never)).toBe(false); expect(isPrivilegedAuthority(v as never)).toBe(false);
  });
  it('every genuine label keeps its meaning; the enumeration is closed', () => {
    expect(COLLECTION_AUTHORITIES.filter((x) => isKnownAuthority(x))).toEqual(['APP_SCHEDULED', 'APP_IN_ADMIN_RUN', 'ADMIN_INITIATED_USER']);
  });
  it.each(FORGED.map((v) => [String(JSON.stringify(v)), v]))('disclosureDecision with forged authority %s: SENSITIVE is refused, a non-administrator is refused, an administrator is qualified only', (_n, v) => {
    const base = { authority: v as never, observationSlot: 'slotA', readerSlot: 'slotA' };
    expect(disclosureDecision({ ...base, readerIsVerifiedAdmin: true, sensitivity: 'SENSITIVE' })).toEqual({ allow: false, reason: 'AUTHORITY_UNVERIFIED' });
    expect(disclosureDecision({ ...base, readerIsVerifiedAdmin: false, sensitivity: 'AGGREGATE' })).toMatchObject({ allow: false });
    expect(disclosureDecision({ ...base, readerIsVerifiedAdmin: 'true' as never, sensitivity: 'AGGREGATE' })).toMatchObject({ allow: false });
    expect(disclosureDecision({ ...base, readerIsVerifiedAdmin: true, sensitivity: 'AGGREGATE' })).toEqual({ allow: true, qualified: true });
  });
  it('readers: only the literal classes count; slots must be present and equal; a known authority never makes a reader an administrator', () => {
    for (const bad of [undefined, null, '', 'verified_admin', 'VERIFIED_ADMIN ', 1, {}, 'ADMIN'])
      expect(disclosureForReader({ authority: 'APP_SCHEDULED', observationSlot: 's', readerSlot: 's', reader: bad, sensitivity: 'AGGREGATE' })).toMatchObject({ allow: false });
    expect(disclosureForReader({ authority: 'APP_SCHEDULED', observationSlot: 's', readerSlot: 'other', reader: 'VERIFIED_ADMIN', sensitivity: 'AGGREGATE' })).toEqual({ allow: false, reason: 'TENANT_MISMATCH' });
    expect(disclosureForReader({ authority: 'APP_SCHEDULED', observationSlot: undefined, readerSlot: undefined, reader: 'GRANTED_AUDITOR', sensitivity: 'AGGREGATE' })).toEqual({ allow: false, reason: 'TENANT_MISMATCH' });
    expect(runDisclosure('NONE', 'APP_SCHEDULED', 'slot')).toMatchObject({ allow: false });
    expect(runDisclosure('VERIFIED_ADMIN', 'APP_SCHEDULED', null)).toEqual({ allow: false, reason: 'TENANT_MISMATCH' });
  });
  it('readerKindOfCall: payload-shaped fields, an unverified probe string or a delegated capability never make an administrator; only the sealed shapes count', () => {
    expect(readerKindOfCall({ authz: { adminCheck: 'VERIFIED_ADMIN ' } as never } as never)).toBe('NONE');
    expect(readerKindOfCall({ authz: { adminCheck: 'NOT_ADMIN' }, auth: { capabilities: ['VIEW_CAMPAIGNS'] }, capability: 'VIEW_CAMPAIGNS' } as never)).toBe('NONE');   // delegated capability: not admin-only
    expect(readerKindOfCall({ payload: { reader: 'VERIFIED_ADMIN', auditor: true, adminCheck: 'VERIFIED_ADMIN' } } as never)).toBe('NONE');
    expect(readerKindOfCall(null)).toBe('NONE'); expect(readerKindOfCall('VERIFIED_ADMIN' as never)).toBe('NONE');
  });
});

describe('S1b auditor path through the real registry (existing grant scope; refusals are generic)', () => {
  it('auditor risk list: legacy evidence of unknown authority is refused (AUDITOR_EVIDENCE_AUTHORITY_UNVERIFIED), the administrator keeps the qualified view; scope and expiry rules still apply first', async () => {
    const s = await setup(); indexLegacy(s.a, s.now());
    expect(authorityOfRef({ hashKind: 'CANONICAL_HASH' } as never)).toBe('LEGACY_UNKNOWN');
    expect(await s.grant()).toMatchObject({ ok: true });
    const r: any = await s.asAuditor('ft_auditorSnapshots_v1', {});
    expect(r).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'AUDITOR_EVIDENCE_AUTHORITY_UNVERIFIED' });
    expect(JSON.stringify(r)).not.toMatch(/PUBLIC_PROJECT_ACCESS|ANY_LOGGED_IN|K10001|snapshot:governance/);   // nothing about the underlying evidence leaks through the refusal
    const adm: any = await s.asAdmin('ft_listGovernanceRisks_v1', {});
    expect(adm.ok).toBe(true); expect(JSON.stringify(adm)).toMatch(/collection authority not established|could not be independently established/);
  }, 120000);
  it('an auditor without the SNAPSHOTS class gets the existing scope refusal (the authority gate never widens a grant); a revoked grant is refused on replay', async () => {
    const s = await setup(); indexLegacy(s.a, s.now());
    expect(await s.grant({ classes: ['PACKS'] })).toMatchObject({ ok: true });
    expect(await s.asAuditor('ft_auditorSnapshots_v1', {})).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef: 'run-00000001' })).toMatchObject({ ok: false });   // export not granted (existing scope), whatever the run's authority
    await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    expect(await s.asAuditor('ft_auditorSnapshots_v1', {})).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef: 'run-00000001', planHash: 'a'.repeat(64), pageIndex: 0 })).toMatchObject({ ok: false });
  }, 120000);
  it('administrator-only keys remain closed to every auditor and to a forged payload (reader class is never read from the request)', async () => {
    const s = await setup(); expect(await s.grant({ classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'], exportAllowed: true })).toMatchObject({ ok: true });
    for (const key of ['ft_exportOpen_v1', 'ft_exportPage_v1', 'ft_getGovernanceDashboard_v1', 'ft_getEffectiveAccess_v1', 'ft_getAccessCoverage_v1', 'ft_compareAccessConfig_v1'])
      expect(await s.asAuditor(key, { reader: 'VERIFIED_ADMIN', auditor: true, adminCheck: 'VERIFIED_ADMIN', authority: 'APP_SCHEDULED' }), key).toMatchObject({ ok: false });
  }, 120000);
});
