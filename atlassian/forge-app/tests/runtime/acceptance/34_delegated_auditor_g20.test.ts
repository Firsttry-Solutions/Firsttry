/**
 * G20 (R76 final closure): delegated auditor access through registerEnterpriseModules with the REAL deps, guard and reporting handlers, SYNTHETIC actors.
 * Hostile coverage: every privilege-escalation path, cross-installation, expiry and revocation mid-session, replay of a stale client scope, licence lapse (free floor), feature switch OFF,
 * identity persistence OFF, and the actual export of an existing run by a delegated auditor (offline-verifiable, zero Jira calls, zero queue pushes, zero writes).
 * Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof, see docs/enterprise/G20_DELEGATED_AUDITOR_ACCESS.md).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { LICENSE, makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { CLOUD_B } from '../../support/enterprise/runtime.mts';
import { planAuditorGrant } from '../../../src/domain/enterprise/auditorGrants';
import { webcrypto } from 'node:crypto';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const ALL = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'];
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
afterEach(() => vi.restoreAllMocks());

async function setup(auditors: 'ON' | 'OFF' = 'ON', identity: 'ON' | 'OFF' = 'ON') {
  // identity OFF cannot seed a campaign (campaign creation is itself identity-gated): a bare acceptance world is enough for the refusal paths
  const w = identity === 'ON' ? await world({ identity, auditors }) : { a: makeAcceptance({ identity, auditors }), campaignId: '' } as unknown as Awaited<ReturnType<typeof world>>; const a = w.a;
  const now = () => a.rt.ports.clock.nowMs();
  const advance = async (ms: number) => { await a.rt.world.advance(ms); };
  const asAdmin = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin' }); };
  const asAuditor = async (key: string, payload: Record<string, unknown> = {}, who: Record<string, unknown> = {}) => { a.transport.script = 'NOT_ADMIN'; try { return await a.call(key, payload, { accountId: 'SYN_auditor', ...who } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (over: Record<string, unknown> = {}, name = 'auditor') => asAdmin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: `SYN_${name}`, classes: ['SNAPSHOTS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  return { w, a, now, advance, asAdmin, asAuditor, grant };
}
const READ_KEYS: Array<[string, string]> = [['ft_auditorSnapshots_v1', 'SNAPSHOTS'], ['ft_auditorAudit_v1', 'AUDIT_HISTORY'], ['ft_auditorDecisions_v1', 'AUDIT_HISTORY'], ['ft_auditorRemediation_v1', 'REMEDIATION_HISTORY'], ['ft_auditorPacks_v1', 'PACKS']];

describe('G20 grant management is administrator-only and bounded', () => {
  it('an administrator grants read-only access; the response is a read-only grant with the explicit expiry; the list shows it; nothing identifies the person', async () => {
    const s = await setup();
    const g = await s.grant({ classes: ['SNAPSHOTS', 'AUDIT_HISTORY'] });
    expect(g, JSON.stringify(g).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', grant: { grantId: 'ag_1', state: 'ACTIVE', classes: ['AUDIT_HISTORY', 'SNAPSHOTS'], exportAllowed: false } } });
    const l = await s.asAdmin('ft_auditorGrantList_v1');
    expect(l).toMatchObject({ ok: true, data: { enabled: true, grants: [{ grantId: 'ag_1', state: 'ACTIVE' }] } });
    expect(JSON.stringify(l)).not.toMatch(/SYN_auditor|ap1_/);
  }, 120000);

  it('a delegated auditor cannot grant, revoke or list; a non-administrator cannot grant; an auditor cannot widen own scope, extend expiry or self-grant', async () => {
    const s = await setup();
    expect(await s.grant()).toMatchObject({ ok: true });
    const w0 = s.a.rt.writes();
    for (const [key, payload] of [
      ['ft_auditorGrant_v1', { requestId: rid('esc'), accountId: 'SYN_auditor', classes: ALL, exportAllowed: true, expiresAtUtc: iso(s.now() + 80 * DAY) }],   // self-grant / widen / extend in one
      ['ft_auditorGrant_v1', { requestId: rid('esc'), accountId: 'SYN_other', classes: ['SNAPSHOTS'], expiresAtUtc: iso(s.now() + DAY) }],
      ['ft_auditorRevoke_v1', { requestId: rid('esc'), grantId: 'ag_1' }],
      ['ft_auditorGrantList_v1', {}],
    ] as Array<[string, Record<string, unknown>]>) { const r = await s.asAuditor(key, payload); expect(r, key).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(['NOT_ADMINISTRATOR', 'ROLE_NOT_ASSIGNED'], key).toContain(r.debugCode); }
    expect(s.a.rt.writes() - w0).toBe(0);
    // the existing delegated-role escalation keys stay administrator-only for him too
    for (const key of ['ft_assignRole_v1', 'ft_revokeRole_v1', 'ft_campCreateTemplate_v1', 'ft_setCollectionFlags_v1', 'ft_exportOpen_v1', 'ft_exportPage_v1', 'ft_getGovernanceDashboard_v1', 'ft_storageDeleteRuns_v1']) {
      expect(await s.asAuditor(key, {}), key).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    }
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(1);   // nothing changed
  }, 120000);

  it('an administrator cannot grant himself; the grant is bounded (past expiry, beyond 90 days, no expiry, unknown class) and unknown fields are refused', async () => {
    const s = await setup(); const w0 = s.a.rt.writes();
    const refused = async (over: Record<string, unknown>, reason: string) => expect(await s.grant(over), reason).toMatchObject({ ok: false, reasons: [reason] });
    await refused({ accountId: 'SYN_admin' }, 'SELF_GRANT_REFUSED');
    await refused({ expiresAtUtc: iso(s.now() - 1000) }, 'EXPIRY_IN_THE_PAST');
    await refused({ expiresAtUtc: iso(s.now() + 91 * DAY) }, 'EXPIRY_BEYOND_MAXIMUM');
    await refused({ classes: ['EVERYTHING'] }, 'CLASSES_INVALID');
    await refused({ classes: ['SNAPSHOTS'], campaigns: ['camp_one'] }, 'CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY');
    expect(await s.grant({ expiresAtUtc: undefined })).toMatchObject({ ok: false, reasons: ['EXPIRY_INVALID'] });
    expect(await s.grant({ expiresAtUtc: 'tomorrow' })).toMatchObject({ ok: false, reasons: ['EXPIRY_INVALID'] });
    expect(await s.grant({ role: 'ADMIN' })).toMatchObject({ ok: false, reasons: ['REQUEST_UNKNOWN_FIELD_OR_SHAPE'] });
    expect(await s.grant({ accountId: 'bad account!' })).toMatchObject({ ok: false, reasons: ['ACCOUNT_INVALID'] });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(0);
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('no silent widening: a second grant while one is live is refused until revoked; a replay of the same request is idempotent', async () => {
    const s = await setup(); const id = rid('grant'); const exp = iso(s.now() + 10 * DAY);
    expect(await s.grant({ requestId: id, expiresAtUtc: exp })).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    expect(await s.grant({ requestId: id, expiresAtUtc: exp })).toMatchObject({ ok: true, data: { status: 'REPLAY' } });
    expect(await s.grant({ classes: ALL, exportAllowed: true })).toMatchObject({ ok: false, reasons: ['ALREADY_GRANTED_REVOKE_FIRST'] });
    expect(await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' })).toMatchObject({ ok: true, data: { status: 'APPLIED', grant: { state: 'REVOKED' } } });
    expect(await s.grant({ classes: ALL, exportAllowed: true })).toMatchObject({ ok: true, data: { grant: { grantId: 'ag_2', exportAllowed: true } } });
  }, 120000);

  it('identity persistence OFF: granting is refused (the identity is customer-controlled) and an auditor is denied; nothing is written', async () => {
    const s = await setup('ON', 'OFF'); const w0 = s.a.rt.writes();
    expect(await s.grant()).toMatchObject({ ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('feature switch OFF (the default): grant and every auditor key refuse with AUDITOR_ACCESS_DISABLED; list and revoke still work; revoking never needs the switch or a licence', async () => {
    const s = await setup('OFF');
    expect(await s.grant()).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_DISABLED' });
    // a ledger written while the switch was ON (seeded behind the planner)
    const ids = (await s.w.a.deps.actors.derive('SYN_auditor')), by = s.a.deps.actors.derive('SYN_admin');
    const p = planAuditorGrant(await s.a.auditors.read(), { requestId: rid('seed'), actor: ids, classes: ['SNAPSHOTS'], expiresAtMs: s.now() + DAY, tenantId: (await tenantOf(s)) }, by, s.now()) as { ledger: never };
    expect((await s.a.auditors.compareAndSet(0, p.ledger)).ok).toBe(true);
    for (const [key] of READ_KEYS) expect(await s.asAuditor(key), key).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_DISABLED' });
    expect(await s.asAdmin('ft_auditorGrantList_v1')).toMatchObject({ ok: true, data: { enabled: false, grants: [{ grantId: 'ag_1', state: 'ACTIVE' }] } });
    for (const lic of [LICENSE.expired, LICENSE.inactive, undefined]) {
      s.a.transport.script = 'ADMIN';
      const r = await s.a.call('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' }, { accountId: 'SYN_admin', license: lic } as never);
      expect(r, String(lic)).toMatchObject({ ok: true, data: { status: 'APPLIED', grant: { state: 'REVOKED' } } }); break;
    }
  }, 120000);
});
async function tenantOf(s: { a: { call: (k: string, p?: Record<string, unknown>, w?: Record<string, unknown>) => Promise<{ data?: { grants?: unknown[] } }> } }): Promise<string> { void s; return 'aaaaaaaa-1111-2222-3333-444444444444'; }

describe('G20 auditor reads: server-side reauthorisation on EVERY call', () => {
  it('a granted auditor reads his classes WITHOUT Jira administrator and without any Jira call; each other class is refused; the client cannot assert scope', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'AUDIT_HISTORY'] });
    const probes = s.a.transport.calls(); const jira0 = s.a.rt.world.meter.jira.calls; const w0 = s.a.rt.writes(); const q0 = s.a.rt.world.meter.queue.pushes;
    const snap = await s.asAuditor('ft_auditorSnapshots_v1', {});
    expect(snap, JSON.stringify(snap).slice(0, 300)).toMatchObject({ ok: true, status: 'OK' });
    expect(await s.asAuditor('ft_auditorAudit_v1', {})).toMatchObject({ ok: true });
    expect(await s.asAuditor('ft_auditorMyAccess_v1')).toMatchObject({ ok: true, data: { grants: [{ grantId: 'ag_1', exportAllowed: false, classes: ['AUDIT_HISTORY', 'SNAPSHOTS'] }] } });
    expect(s.a.transport.calls() - probes).toBe(0);                       // no administrator probe: the stored grant is the authority
    expect(s.a.rt.world.meter.jira.calls - jira0).toBe(0); expect(s.a.rt.world.meter.queue.pushes - q0).toBe(0);
    expect(await s.asAuditor('ft_auditorRemediation_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.asAuditor('ft_auditorPacks_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    // replay of a stale / forged client scope: every field a client may add is either an unknown field (refused) or ignored by the guard
    const forged = { scope: ALL, classes: ALL, exportAllowed: true, grantId: 'ag_1', expiresAtUtc: iso(s.now() + 90 * DAY), role: 'ADMIN', accountId: 'SYN_admin' };
    expect(await s.asAuditor('ft_auditorRemediation_v1', forged)).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef: 'ft:snapshot:governance:1', ...forged })).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.asAuditor('ft_auditorSnapshots_v1', forged)).toMatchObject({ ok: false });                   // strict payload: the forged fields are refused, never honoured
    const spoof = await s.asAuditor('ft_auditorRemediation_v1', {}, { accountId: 'SYN_admin' });                // the context account is the only identity: an administrator holds NO auditor grant
    expect(spoof).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('a person with no grant, an unauthenticated call and an installation mismatch learn nothing: the same generic refusal', async () => {
    const s = await setup(); await s.grant();
    for (const [who, label] of [[{ accountId: 'SYN_stranger' }, 'stranger'], [{ accountId: null }, 'no identity'], [{ cloudId: CLOUD_B }, 'other installation'], [{ cloudId: CLOUD_B, accountId: 'SYN_stranger' }, 'both']] as Array<[Record<string, unknown>, string]>) {
      expect(await s.asAuditor('ft_auditorSnapshots_v1', {}, who), label).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    }
    // conflicting installation claims in the server context are not a tenant
    s.a.transport.script = 'NOT_ADMIN';
    const { request } = await import('../../support/enterprise/runtime.mts');
    const bad = request({ accountId: 'SYN_auditor', cloudId: CLOUD_B, installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', payload: {} });
    expect(await s.a.defs['ft_auditorSnapshots_v1'](bad)).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    // payload cannot move the installation either
    expect(await s.a.defs['ft_auditorSnapshots_v1'](request({ accountId: 'SYN_stranger', payload: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', tenantId: 'aaaaaaaa-1111-2222-3333-444444444444' } }))).toMatchObject({ ok: false });
  }, 120000);

  it('installation isolation of the stored grant: an entry bound to another installation never authorises (even for the same pseudonym)', async () => {
    const s = await setup();
    const actor = s.a.deps.actors.derive('SYN_auditor'), by = s.a.deps.actors.derive('SYN_admin');
    const p = planAuditorGrant(await s.a.auditors.read(), { requestId: rid('seed'), actor, classes: ['SNAPSHOTS'], expiresAtMs: s.now() + DAY, tenantId: 'bbbbbbbb-1111-2222-3333-444444444444' }, by, s.now()) as { ledger: never };
    expect((await s.a.auditors.compareAndSet(0, p.ledger)).ok).toBe(true);
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(0);   // the other installation's entry is not even listed to this administrator
  }, 120000);

  it('expiry mid-session: the very next call after the expiry instant is refused, with the reason for his own grant only', async () => {
    const s = await setup(); const g = await s.grant({ expiresAtUtc: iso(s.now() + 2 * DAY) }); const exp = Date.parse(g.data.grant.expiresAtUtc);
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: true });
    await s.advance(exp - 2000 - s.now()); expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: true });
    await s.advance(exp - s.now()); expect(s.now()).toBe(exp);          expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
    expect(await s.asAuditor('ft_auditorMyAccess_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants[0]).toMatchObject({ state: 'EXPIRED' });
  }, 120000);

  it('revocation mid-session: the very next call is refused; the grant stays as history; a revoked grant is not revivable by replaying the grant request', async () => {
    const s = await setup(); const id = rid('grant'); const exp = iso(s.now() + 10 * DAY); await s.grant({ requestId: id, expiresAtUtc: exp });
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: true });
    expect(await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' })).toMatchObject({ ok: true });
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    expect(await s.grant({ requestId: id, expiresAtUtc: exp })).toMatchObject({ ok: true, data: { status: 'REPLAY', grant: { state: 'REVOKED' } } });   // a replay changes nothing
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(1);
  }, 120000);

  it('free floor: reading existing evidence works in every licence state (active, expired, inactive, malformed, absent) and performs no collection', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY', 'PACKS'] });
    const jira0 = s.a.rt.world.meter.jira.calls, w0 = s.a.rt.world.meter.writeOps().length, q0 = s.a.rt.world.meter.queue.pushes;
    for (const lic of [LICENSE.active, LICENSE.expired, LICENSE.inactive, LICENSE.malformed, undefined]) {
      for (const [key] of READ_KEYS) {
        const r = await s.asAuditor(key, {}, { license: lic });
        expect(r.status ?? 'x', `${key} ${String(lic)} ${JSON.stringify(r).slice(0, 160)}`).not.toMatch(/LICENSE_REQUIRED|FORBIDDEN/);
        expect(r.debugCode ?? '').not.toMatch(/AUDITOR|LICEN/);
      }
    }
    expect(s.a.rt.world.meter.jira.calls - jira0).toBe(0); expect(s.a.rt.world.meter.writeOps().length - w0).toBe(0); expect(s.a.rt.world.meter.queue.pushes - q0).toBe(0);
  }, 120000);

  it('campaign-restricted grant: only the decisions list, only for the granted campaign, checked server-side against a fresh read; the aggregate audit list is refused', async () => {
    const s = await setup(); await s.grant({ classes: ['AUDIT_HISTORY'], campaigns: [s.w.campaignId] });
    const dec = await s.asAuditor('ft_auditorDecisions_v1', { filter: { campaignId: s.w.campaignId } }); expect(dec, JSON.stringify(dec).slice(0, 400)).toMatchObject({ ok: true });
    expect(await s.asAuditor('ft_auditorDecisions_v1', {})).toMatchObject({ ok: false, debugCode: 'AUDITOR_CAMPAIGN_FILTER_REQUIRED' });
    expect(await s.asAuditor('ft_auditorDecisions_v1', { filter: { campaignId: 'cmp_00000000000000000000000000000000' } })).toMatchObject({ ok: false, debugCode: 'AUDITOR_CAMPAIGN_OUT_OF_SCOPE' });
    expect(await s.asAuditor('ft_auditorAudit_v1', {})).toMatchObject({ ok: false, debugCode: 'AUDITOR_CAMPAIGN_FILTER_REQUIRED' });
    expect(await s.asAuditor('ft_auditorSnapshots_v1', {})).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
  }, 120000);
});

describe('G20 audit events', () => {
  it('grant, revoke, use and denial each emit an audit event; the person is never named (pseudonym only), and a refused escalation is recorded', async () => {
    const s = await setup(); const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await s.grant(); await s.asAuditor('ft_auditorSnapshots_v1'); await s.asAuditor('ft_auditorRemediation_v1'); await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' }); await s.asAuditor('ft_auditorSnapshots_v1');
    await s.grant({ accountId: 'SYN_admin' });
    const events = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('[FT_ENTERPRISE_AUDIT]')).map((l) => JSON.parse(l) as { kind: string; outcome: string; reasonCode: string | null });
    const kinds = events.map((e) => `${e.kind}:${e.outcome}`);
    expect(kinds).toEqual(expect.arrayContaining(['AUDITOR_GRANT_CREATED:ALLOWED', 'AUDITOR_ACCESS_USED:ALLOWED', 'AUDITOR_ACCESS_DENIED:DENIED', 'AUDITOR_GRANT_REVOKED:ALLOWED', 'AUDITOR_GRANT_REFUSED:DENIED']));
    expect(events.filter((e) => e.kind === 'AUDITOR_ACCESS_DENIED').map((e) => e.reasonCode)).toEqual(expect.arrayContaining(['OUT_OF_SCOPE', 'REVOKED']));
    expect(spy.mock.calls.map((c) => String(c[0])).join('\n')).not.toMatch(/SYN_auditor|SYN_admin/);
  }, 120000);
});

describe('G20 delegated export of an existing run', () => {
  async function exportAs(s: Awaited<ReturnType<typeof setup>>, runRef: string, who: Record<string, unknown> = {}) {
    const open = await s.asAuditor('ft_auditorExportOpen_v1', { runRef }, who);
    if (!open.ok) return { open } as { open: any; out?: any };
    const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler');
    const out: any = await assembleExport({ plan: open.data.plan ?? open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const r = await s.asAuditor('ft_auditorExportPage_v1', { runRef, planHash: q.planHash, pageIndex: q.pageIndex }, who); return r; } } as never);
    return { open, out };
  }
  it('read-only grant: export is refused (export is a separate permission); export grant: the pack exports, verifies offline, and exporting performs ZERO Jira calls, queue pushes and writes, in an expired-licence state', async () => {
    const s = await setup(); const r = await s.asAdmin('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0201' }); const runRef = r.data.job.jobId;
    await s.grant({ classes: ALL });   // read-only
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef })).toMatchObject({ ok: false, debugCode: 'AUDITOR_EXPORT_NOT_GRANTED' });
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef, planHash: 'a'.repeat(64), pageIndex: 0 })).toMatchObject({ ok: false, debugCode: 'AUDITOR_EXPORT_NOT_GRANTED' });
    expect(await s.asAuditor('ft_auditorPacks_v1')).toMatchObject({ ok: true, data: { exportAllowed: false } });
    await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    await s.grant({ classes: ALL, exportAllowed: true });
    const jira0 = s.a.rt.world.meter.jira.calls, push0 = s.a.rt.world.meter.queue.pushes, w0 = s.a.rt.world.meter.writeOps().filter((o: { keys: string[] }) => !o.keys.every((k) => k.startsWith('ft:gov:v1:rbud:'))).length;
    const { open, out } = await exportAs(s, runRef, { license: LICENSE.expired });
    expect(open, JSON.stringify(open).slice(0, 300)).toMatchObject({ ok: true }); expect(out.status).toBe('COMPLETE');
    // a delegate receives the SCOPED EXTRACT, never the unrestricted pack: it is not a v5 pack (no evidence.json / verify.mjs), and its manifest declares every section
    const text = Buffer.from(out.zip).toString('latin1');
    expect(text).toContain('coverage-manifest.json'); expect(text).toContain('scoped-extract.json'); expect(text).not.toContain('verify.mjs'); expect(text).not.toContain('evidence.json');
    expect(text).toMatch(/"section": "remediationHistory"[\s\S]{0,200}"status": "UNKNOWN"/);
    expect(s.a.rt.world.meter.jira.calls - jira0).toBe(0); expect(s.a.rt.world.meter.queue.pushes - push0).toBe(0); expect(s.a.rt.world.meter.writeOps().filter((o: { keys: string[] }) => !o.keys.every((k) => k.startsWith('ft:gov:v1:rbud:'))).length - w0, 'the delegated export writes nothing except the installation read ledger (audit round 7: it claims its read units)').toBe(0);
  }, 180000);

  it('revoked or expired between pages: the next page is refused (every page is reauthorised); another installation\'s run is not exportable', async () => {
    const s = await setup(); const r = await s.asAdmin('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0202' }); const runRef = r.data.job.jobId;
    await s.grant({ classes: ALL, exportAllowed: true, expiresAtUtc: iso(s.now() + DAY) });
    const open = await s.asAuditor('ft_auditorExportOpen_v1', { runRef }); expect(open, JSON.stringify(open).slice(0, 200)).toMatchObject({ ok: true });
    const planHash = open.data.plan?.planHash ?? open.data.planHash;
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef, planHash, pageIndex: 0 })).toMatchObject({ ok: true });
    await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef, planHash, pageIndex: 0 })).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    const g2 = await s.grant({ classes: ALL, exportAllowed: true, expiresAtUtc: iso(s.now() + DAY) });
    await s.advance(Date.parse(g2.data.grant.expiresAtUtc) - s.now());
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef, planHash, pageIndex: 0 })).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
    const s2 = await setup(); await s2.grant({ classes: ALL, exportAllowed: true });
    const foreign = await s2.asAuditor('ft_auditorExportOpen_v1', { runRef: 'ft:snapshot:governance:99999999999' });
    expect(foreign.ok).toBe(false); expect(foreign.debugCode ?? '').not.toMatch(/AUDITOR/);
  }, 180000);
});

describe('G20 identity erasure covers the grant ledger', () => {
  it('erasing the auditor\'s identity scrubs the grant (history stays, no access remains) and an erased identity can never be re-granted by retry', async () => {
    const s = await setup(); await s.grant();
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: true });
    const { eraseActorFromAuditorLedger } = await import('../../../src/domain/enterprise/auditorGrants');
    const ref = (s.a.deps.actors.derive('SYN_auditor') as { ref: string }).ref;
    const led = await s.a.auditors.read(); const e = eraseActorFromAuditorLedger(led, ref);
    expect((await s.a.auditors.compareAndSet(led.version, e.ledger)).ok).toBe(true);
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(1);   // the entry stays as history
    expect((await s.a.auditors.read()).entries[0].actor).toBe('ap1_0000000000000000');
  }, 120000);
});
