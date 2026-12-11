// @vitest-environment jsdom
/**
 * R76d END-TO-END reachability: gadget entry point -> real registry guard (central authorisation) -> handler -> persisted evidence (the opt-in pump wrote the ledger and the briefing) -> visible outcome in the
 * gadget DOM. Covers the exceptions view, the management briefing (view + download, licence lapse, non-administrator), and the verification policy (read, licensed attributed edit, floors refused, stale refused).
 * Harness proof only (FakeKvs, fake clock, simulated Jira, jsdom): NOT hosted and NOT a real Jira iframe.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { randomBytes, createHash } from 'node:crypto';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { descriptorOfRun } from '../../../src/infra/enterprise/collectionEvaluation';
import { validateEvidenceRef } from '../../../src/domain/enterprise/evidenceRef';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { governanceViewsModule } from '../../../src/resolvers/enterprise/modules/governanceViews';
import { reportingModule } from '../../../src/resolvers/enterprise/modules/reporting';
import { verificationPolicyModule } from '../../../src/resolvers/enterprise/modules/verificationPolicy';
import { mountGovernanceSections } from '../../../src/gadget-ui/src/governanceSections';
import { request } from '../../support/enterprise/runtime.mts';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const who = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 40; i++) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); } };
const perm = (o: Partial<{ anyone: boolean; anyLoggedIn: boolean }> = {}) => ({ anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0, ...o });
const EXPOSED: Record<string, 'anyone' | 'loggedin'> = { '10000': 'anyone', '10001': 'loggedin' };
function describeWith() {
  return async (kv: any, runId: string, nowIso: string) => {
    const d: any = await descriptorOfRun(kv, runId, nowIso); if (!d) return d;
    const states = Object.fromEntries(Object.keys(d.ref.coverage.datasets).map((k) => [k, 'COMPLETE']));
    const ref = validateEvidenceRef({ ...d.ref, coverage: { ...d.ref.coverage, overall: 'COMPLETE', datasets: states, projectsBasis: 'TEST_COMPLETE_GRANTS' } }); if (!ref.ok) throw new Error('TEST_REF_INVALID');
    const ids = d.subset.projects.map((p: any) => p.projectId).sort();
    const subset = { ...d.subset, projectAccess: ids.map((id: string) => ({ projectId: id, browse: perm({ anyone: EXPOSED[id] === 'anyone', anyLoggedIn: EXPOSED[id] === 'loggedin' }), administer: perm() })) };
    return { ...d, ref: ref.value, subset, datasets: Object.fromEntries(Object.keys(d.datasets).map((k) => [k, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: d.ref.collectedAtUtc }])) };
  };
}
async function world() {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'govviews', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world;
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  const h = createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => runPumpMaintenance({ ...(mode ? { mode } : {}), system: createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation:govviews') as never, clock: ports.clock } as never), kv: ports.kv, clock: ports.clock, governance: a.governance as never, campaigns: createCampaignKv(ports.kv), entitlement, describeRun: describeWith() as never } as never) as never);
  for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'gv-collect-0001', collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); }
  expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who)).ok).toBe(true);
  await a.rt.world.advance(2 * HOUR);
  const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}`);
  expect(out.value.maintenance.find((m: any) => m.step === 'E.evaluateExceptions').status).toBe('DONE'); expect(out.value.maintenance.find((m: any) => m.step === 'B.generateBriefings').detail).toMatch(/^GENERATED brf-admin-i000000/);
  // The gadget's invoke, bound to the REAL registry (guard, central authorisation, handler) for one viewer.
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(governanceViewsModule), declareWiring(verificationPolicyModule), declareWiring(reportingModule)], a.deps);
  const viewer = { probe: 'ADMIN' as 'ADMIN' | 'NOT_ADMIN', license: LICENSE.active as unknown, account: 'SYN_admin' };
  const call = async (key: string, payload: Record<string, unknown>) => { a.transport.script = viewer.probe; const r = await a.rt.world.runUi(() => defs[key](request({ payload, accountId: viewer.account, license: viewer.license })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value; };
  return { a, call, viewer, defs };
}
const mount = async (call: (k: string, p: any) => Promise<any>) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountGovernanceSections(host, call); await flush(); return host; };

describe('R76d reachability end to end (gadget -> registry -> storage -> visible outcome)', () => {
  it('governance dashboard: the real reporting resolver answers an administrator with server-built tiles (no composite score, no fixture note); a non-administrator gets the refusal and no tiles; the stored evidence run is offered for export', async () => {
    const w = await world(); const host = await mount(w.call); const d = host.querySelector('#ft-governance-dashboard-mount')!;
    expect(d.querySelector('#ft-ent-dashboard')).not.toBeNull(); expect(d.textContent).not.toMatch(/Synthetic fixture/); expect(d.querySelectorAll('section[id^="ft-ent-tile-"]').length).toBeGreaterThan(0); expect(d.textContent).toMatch(/no combined rating/);
    expect(d.textContent).toMatch(/can be exported in the enterprise pack format|export/i);
    // paging: the list resolver behind a tile answers through the real registry (licensed administrator) with tiles the gadget can swap in
    const lp = await w.call('ft_listGovernanceRisks_v1', {}); expect(lp.ok).toBe(true); expect(Array.isArray(lp.data.tiles)).toBe(true);
    w.viewer.license = LICENSE.expired; expect(await w.call('ft_listGovernanceRisks_v1', {})).toMatchObject({ ok: true }); w.viewer.license = LICENSE.active;   // R76d lapse policy: reads of stored evidence survive a lapse
    w.viewer.probe = 'NOT_ADMIN'; const blind = await mount(w.call); expect(blind.querySelector('#ft-governance-dashboard-mount #ft-ent-dashboard')).toBeNull(); expect(blind.querySelector('#ft-governance-dashboard-mount')!.textContent).toMatch(/^Not available to you: .*administrator|^Error: /i);
  }, 300000);

  it('exceptions view: the pump-written ledger is visible to an administrator (severity order, derived escalation fields, delivery state, coverage); a non-administrator gets the refusal and no data; a lapsed licence still reads (free floor)', async () => {
    const w = await world(); const raw = await w.call('ft_getExceptionsView_v1', {});
    expect(raw.ok).toBe(true); expect(raw.data.available).toBe(true); expect(raw.data.items.length).toBeGreaterThan(0);
    const sev = raw.data.items.map((i: any) => i.severity); expect(sev[0]).toBe('HIGH'); expect(raw.data.items.every((i: any) => 'escalation' in i && Array.isArray(i.escalationReasons) && i.delivery !== undefined)).toBe(true);
    expect(raw.data.items.some((i: any) => i.delivery && i.delivery.state === 'GENERATED')).toBe(true); expect(['COMPLETE', 'PARTIAL', 'UNKNOWN']).toContain(raw.data.coverage.state); expect(raw.data.coverage.text).toMatch(/Coverage/);
    const host = await mount(w.call); const ex = host.querySelector('#ft-exceptions-mount')!;
    expect(ex.querySelector('[data-ft-exceptions]')).not.toBeNull(); expect(ex.querySelector('li[data-ft-severity="HIGH"]')!.textContent).toMatch(/PUBLIC_PROJECT_ACCESS on project 10000/); expect(ex.querySelector('[data-ft-delivery]')!.textContent).toMatch(/Notification prepared, not yet sent/); expect(ex.querySelector('[data-ft-exv-coverage]')).not.toBeNull();
    w.viewer.license = LICENSE.expired; expect((await w.call('ft_getExceptionsView_v1', {})).ok, 'a stored read is the free floor').toBe(true);
    w.viewer.license = LICENSE.active; w.viewer.probe = 'NOT_ADMIN'; expect(await w.call('ft_getExceptionsView_v1', {})).toMatchObject({ ok: false }); expect(JSON.stringify(await w.call('ft_getExceptionsView_v1', {}))).not.toMatch(/PUBLIC_PROJECT_ACCESS/);
    const blind = await mount(w.call); expect(blind.querySelector('#ft-exceptions-mount')!.textContent).not.toMatch(/PUBLIC_PROJECT_ACCESS|HIGH/); expect(blind.querySelector('#ft-exceptions-mount [role=alert]')).not.toBeNull();
    w.viewer.probe = 'ADMIN'; expect(await w.call('ft_getExceptionsView_v1', { junk: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 300000);

  it('briefing: view per current authority, verified download (sha256 and file list), licence lapse keeps free statements only, non-administrator refused, forged id refused, a download is audited', async () => {
    const w = await world(); const v = await w.call('ft_getBriefing_v1', {});
    expect(v.ok).toBe(true); expect(v.data.status).toBe('OK'); expect(v.data.briefing.briefingId).toBe('brf-admin-i000000'); expect(v.data.briefing.sections.map((s: any) => s.id)).toContain('WHAT_MATTERS_NOW');
    const host = await mount(w.call); const br = host.querySelector('#ft-briefing-mount')!; expect(br.querySelector('[data-ft-briefing="OK"]')).not.toBeNull(); expect(br.textContent).toMatch(/Management briefing/); expect(br.textContent).toMatch(/Not covered:/);
    const logs: string[] = []; const spy = vi.spyOn(console, 'log').mockImplementation((m: unknown) => { logs.push(String(m)); });
    const d = await w.call('ft_downloadBriefing_v1', { briefingId: 'brf-admin-i000000' }); spy.mockRestore();
    expect(d.data.status).toBe('OK'); const zip = Buffer.from(d.data.zipBase64, 'base64'); expect(createHash('sha256').update(zip).digest('hex')).toBe(d.data.sha256); expect(d.data.files).toEqual(['briefing.json', 'briefing.txt', 'manifest.json']); expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(logs.some((l) => /"kind":"BRIEFING_DOWNLOADED".*"outcome":"ALLOWED"/.test(l))).toBe(true);
    (URL as any).createObjectURL = vi.fn(() => 'blob:x'); (URL as any).revokeObjectURL = vi.fn(); br.querySelector<HTMLButtonElement>('button')!.click(); await flush();
    expect((URL as any).createObjectURL).toHaveBeenCalled(); expect(host.querySelector('[data-ft-brf-status]')!.textContent).toMatch(/Briefing downloaded \(brf-admin-i000000\.zip, SHA-256 /);
    w.viewer.license = LICENSE.expired; const lapsed = await w.call('ft_getBriefing_v1', {}); expect(lapsed.ok).toBe(true); expect(['OK', 'DENIED']).toContain(lapsed.data.status); if (lapsed.data.status === 'OK') expect(lapsed.data.briefing.omittedForViewer).toBeGreaterThanOrEqual(0);
    w.viewer.license = LICENSE.active; expect(await w.call('ft_downloadBriefing_v1', { briefingId: '../x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect((await w.call('ft_downloadBriefing_v1', { briefingId: 'brf-admin-i000009' })).data.status).toBe('NOT_FOUND');
    w.viewer.probe = 'NOT_ADMIN'; expect(await w.call('ft_getBriefing_v1', {})).toMatchObject({ ok: false }); expect(await w.call('ft_downloadBriefing_v1', { briefingId: 'brf-admin-i000000' })).toMatchObject({ ok: false });
  }, 300000);

  it('verification policy: read shows DEFAULT; a floor-respecting edit saves as version 1 (attributed, audited) and the panel shows it; a stale edit, a floor violation and a lapsed licence are refused in words; a non-administrator sees the refusal', async () => {
    const w = await world(); const host = await mount(w.call); const vp = () => host.querySelector('#ft-verification-policy-mount')!;
    expect(vp().querySelector('[data-ft-vp-source="DEFAULT"]')).not.toBeNull(); expect(vp().querySelector('#ft-vp-h-CRITICAL')).not.toBeNull();
    const submit = async () => { vp().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flush(); };
    (vp().querySelector('#ft-vp-h-MEDIUM') as HTMLInputElement).checked = true; (vp().querySelector('#ft-vp-i-MEDIUM') as HTMLInputElement).checked = true;
    await submit(); expect(vp().querySelector('[data-ft-vp-source]')!.textContent).toMatch(/Your saved policy, version 1/); expect(vp().querySelector('[data-ft-vp-status]')!.textContent).toMatch(/Policy saved as version 1/);
    const read = await w.call('ft_getVerificationPolicy_v1', {}); expect(read.data.effective).toMatchObject({ source: 'CUSTOMER', version: 1 }); expect(read.data.effective.params.independentPriorities).toContain('MEDIUM');
    // a floor violation is refused by the server even if a client sends it (the panel cannot)
    expect(await w.call('ft_setVerificationPolicy_v1', { expectedVersion: 1, params: { humanRequiredPriorities: ['HIGH'], independentPriorities: ['HIGH'], independentFindingIds: [], machineAllowedControlClasses: [] } })).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: expect.arrayContaining(['MANDATORY_FLOOR_CRITICAL_HUMAN']) });
    expect(await w.call('ft_setVerificationPolicy_v1', { expectedVersion: 0, params: { ...read.data.effective.params, independentFindingIds: ['DIRECT_USER_GRANTS'] } })).toMatchObject({ ok: false, code: 'CONFLICT' });   // stale: the version is 1
    w.viewer.license = LICENSE.expired; const lapsed = await w.call('ft_setVerificationPolicy_v1', { expectedVersion: 1, params: read.data.effective.params }); expect(lapsed.ok).toBe(false); expect((await w.call('ft_getVerificationPolicy_v1', {})).ok).toBe(true);
    const lapsedHost = await mount(w.call); const lvp = lapsedHost.querySelector('#ft-verification-policy-mount')!; (lvp.querySelector('#ft-vp-h-LOW') as HTMLInputElement | null)?.click();
    lvp.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await flush(); expect(lvp.querySelector('[data-ft-vp-status]')!.textContent).not.toMatch(/Saving\.\.\.$|saved as version/); expect((lvp.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(false);
    w.viewer.license = LICENSE.active; w.viewer.probe = 'NOT_ADMIN'; const blind = await mount(w.call); expect(blind.querySelector('#ft-verification-policy-mount')!.textContent).not.toMatch(/Save policy/);
  }, 300000);
});
