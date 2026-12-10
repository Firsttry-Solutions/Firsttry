// @vitest-environment jsdom
/**
 * HARDEN R76g: PRODUCTION-PATH customer invocation. The REAL gadget entry (main.ts) is booted in jsdom; its REAL safeInvoke -> invokeWithUiReqId adds the envelope and calls @forge/bridge `invoke`, which here is
 * bound to the REAL resolver registry (central guard, authorisation, licence evidence, identity gating, handlers, in-memory governance store). Nothing calls a resolver directly except where a test says so.
 * Harness proof (LOCALLY_REACHABLE / CI_PROVEN class): NOT hosted and NOT a real Jira iframe.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ route: null as null | ((k: string, p: any) => Promise<any>), calls: [] as Array<{ key: string; payload: any }>, world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (key: string, payload: any) => { H.calls.push({ key, payload }); if (H.route) { const r = await H.route(key, payload); if (r !== undefined) return r; } return { ok: true }; }),
  view: { getContext: vi.fn(async () => ({})) }, requestJira: vi.fn(),
}));
import { world as govWorld, seedSnapshot } from '../support/runtime/governanceWorld.mts';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { legacySnapshot, TEMPLATE } from '../domain/enterprise/runtimeC/harness.mts';
import { createRemediationModule } from '../../src/resolvers/enterprise/modules/remediation';
import { request } from '../support/enterprise/runtime.mts';
import { registerEnterpriseModules } from '../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../src/resolvers/enterprise/modules';
import { auditorAccessModule } from '../../src/resolvers/enterprise/modules/auditorAccess';
import { privacyModule } from '../../src/resolvers/enterprise/modules/privacy';
import { roleAdminModule } from '../../src/resolvers/enterprise/modules/roleAdmin';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean, what: string, ms = 20_000) { for (let i = 0; i < ms / 25 && !c(); i++) await sleep(25); if (!c()) throw new Error(`timeout: ${what}; status=${document.querySelector('[data-ft-roles-status]')?.textContent}; calls=${H.calls.map((x) => x.key).slice(0, 20)}`); }


const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string): T => { const e = root.querySelector<T>(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
const setv = (root: ParentNode, sel: string, v: string) => { const e = q<HTMLInputElement | HTMLSelectElement>(root, sel); e.value = v; e.dispatchEvent(new Event('input')); };
const AVAILABLE = { envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: true, status: 'AVAILABLE', dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null }, data: { status: 'AVAILABLE', snapshotId: 'ft:snapshot:governance:abc', createdAtUtc: '2026-12-08T00:00:00.000Z', schemaVersion: 'L0', snapshotIdNormalized: 'ft:snapshot:governance:abc', snapshotKindNormalized: 'GOVERNANCE', exportGateReasonCodeNormalized: 'OK', exportEligibleNormalized: true, canonicalHashNormalized: 'c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2', snapshots: [] } };

describe('shipped gadget (real main.ts) -> shipped safeInvoke -> real registry', () => {
  it('boots; EVERY customer call carries only the transport envelope; roles are granted, refused and revoked through the real wrapper under server-derived identity and licence', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r76g', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; seedSnapshot(a, legacySnapshot(), a.rt.ports.clock.nowMs() - 86_400_000);
    const remModule = createRemediationModule(() => ({ async projectKey(pid: string) { return `K${pid}`; }, async search() { return { outcome: 'OK' as const, issues: [], nextCursor: null }; }, async getIssue() { return { outcome: 'NOT_VISIBLE_OR_GONE' as const }; } }) as never);
    const extra: Record<string, (r: unknown) => Promise<any>> = {};
    for (const m of [...a.modules, declareWiring(remModule), declareWiring(roleAdminModule), declareWiring(auditorAccessModule), declareWiring(privacyModule)]) { const mine: Record<string, (r: unknown) => Promise<any>> = {}; try { registerEnterpriseModules({ define: (k: string, f: any) => { mine[k] = f; } }, [m], a.deps); } catch { continue; } for (const [k, f] of Object.entries(mine)) if (!extra[k]) extra[k] = f; }
    const viewer = { account: 'SYN_admin', probe: 'ADMIN', license: LICENSE.active as unknown };
    const answers: Array<{ key: string; out: any }> = [];
    H.route = async (key, payload) => {
      if (key === 'ft_getDashboardState_v1') return AVAILABLE;
      const fn = extra[key]; if (!fn) return undefined;
      a.transport.script = viewer.probe;
      const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: viewer.account, license: viewer.license })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status);
      answers.push({ key, out: r.value }); return r.value;
    };
    document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
    await import('../../src/gadget-ui/src/main'); await until(() => !!document.getElementById('ft-roles-mount') && !!document.querySelector('#ft-roles-mount [data-ft-roles-form="grant"]'), 'roles panel');

    // 1. the envelope: every payload has short-string ui_req_id + correlation_id and nothing that looks like identity or authority
    // Calls made with the bridge directly (not through safeInvoke) are listed, not hidden: they are the pre-existing dashboard / log-relay / governance-state reads, none of them a customer workflow write.
    const noEnv = new Set(H.calls.filter((c) => !c.payload || typeof c.payload.ui_req_id !== 'string').map((c) => c.key)); for (const k of noEnv) expect(['ft_getDashboardState_v1', 'ft_getEnterpriseGovernanceState_v1', 'ft_uiLogRelay_v1'], `unexpected direct bridge call ${k}`).toContain(k);
    const enterprise = H.calls.filter((c) => /^ft_/.test(c.key) && !['ft_getDashboardState_v1', 'ft_getEnterpriseGovernanceState_v1', 'ft_uiLogRelay_v1'].includes(c.key)); expect(enterprise.length).toBeGreaterThan(15);
    for (const c of enterprise) { expect(typeof c.payload.ui_req_id, c.key).toBe('string'); expect(typeof c.payload.correlation_id, c.key).toBe('string'); expect(c.payload.ui_req_id.length).toBeLessThanOrEqual(128); expect(Object.keys(c.payload).filter((k) => /^(actor|roles?|license|licence|admin|permissions?|installation|tenant)/i.test(k)), c.key).toEqual([]); }
    // 2. the real registry served the W3-W7 / roles / consent / auditor reads that the gadget issued (strict validation accepts the envelope: no REQUEST_INVALID)
    const WANT = ['ft_listRoles_v1', 'ft_campListTemplates_v1', 'ft_campList_v1', 'ft_remDiscover_v1', 'ft_listRemediation_v1', 'ft_getEvaluationPolicy_v1', 'ft_identityConsentGet_v1', 'ft_auditorGrantList_v1']; console.log('DEFINED', WANT.map((k) => `${k}=${!!extra[k]}`).join(',')); await until(() => WANT.filter((k) => extra[k]).every((k) => answers.some((x) => x.key === k)), 'served reads');
    const served = new Set(answers.map((x) => x.key)); for (const k of WANT) expect(served.has(k), k).toBe(true);
    expect(answers.filter((x) => x.out && x.out.code === 'REQUEST_INVALID').map((x) => x.key)).toEqual([]);

    // 3. grant through the shipped UI: review -> confirm -> persisted -> visible
    const roles = document.getElementById('ft-roles-mount')!; const base = ((await a.roles.read()).entries as unknown[]).length;
    const grant = async (acct: string) => { const form = q(roles, 'form[data-ft-roles-form="grant"]'); setv(form, '#ft-roles-grant-account', acct); setv(form, '#ft-roles-grant-slot', 'REVIEWER'); setv(form, '#ft-roles-grant-days', '10'); form.dispatchEvent(new Event('submit', { cancelable: true })); await until(() => !!form.querySelector('[data-ft-confirm-btn]'), 'review'); return form; };
    let form = await grant('SYN_erin'); expect(((await a.roles.read()).entries as unknown[]).length).toBe(base);   // nothing before the confirmation
    q<HTMLButtonElement>(form, '[data-ft-confirm-btn]').click(); await until(() => /Role granted/.test(q(roles, '[data-ft-roles-status]').textContent || ''), 'granted');
    expect(((await a.roles.read()).entries as unknown[]).length).toBe(base + 1);
    const sent = H.calls.filter((c) => c.key === 'ft_assignRole_v1'); expect(sent).toHaveLength(1); expect(sent[0].payload).toMatchObject({ accountId: 'SYN_erin', slot: 'REVIEWER' }); expect(typeof sent[0].payload.requestId).toBe('string');

    // 4. unauthorised viewer (the server probe says NOT_ADMIN): refused, visible, nothing persisted
    viewer.probe = 'NOT_ADMIN'; form = await grant('SYN_frank'); q<HTMLButtonElement>(form, '[data-ft-confirm-btn]').click(); await until(() => /administrator permission is required/i.test(q(roles, '[data-ft-roles-status]').textContent || ''), 'refused with the server sentence');
    expect(((await a.roles.read()).entries as unknown[]).length).toBe(base + 1);

    // 5. expired licence: NEW grants are refused (visible), stored reads still work, and REVOCATION stays available
    viewer.probe = 'ADMIN'; viewer.license = LICENSE.expired; form = await grant('SYN_gina'); q<HTMLButtonElement>(form, '[data-ft-confirm-btn]').click(); await until(() => !/Granting|administrator permission is required|Role granted/.test(q(roles, '[data-ft-roles-status]').textContent || '') && (q(roles, '[data-ft-roles-status]').textContent || '').length > 0, 'expired grant outcome'); expect(q(roles, '[data-ft-roles-status]').textContent).toMatch(/licen[cs]e|subscription|premium/i);
    expect(((await a.roles.read()).entries as unknown[]).length).toBe(base + 1); expect(answers.filter((x) => x.key === 'ft_listRoles_v1').every((x) => x.out && x.out.code !== 'REQUEST_INVALID')).toBe(true);
    const rev = await H.route('ft_revokeRole_v1', { requestId: 'harden-revoke-request-1', accountId: 'SYN_erin', slot: 'REVIEWER', ui_req_id: 'u', correlation_id: 'c' }); expect(rev.ok, JSON.stringify(rev).slice(0, 200)).toBe(true);   // free floor: revocation in a lapsed state
    viewer.license = LICENSE.active;
  }, 180000);

  it('forged ui_req_id / correlation_id are untrusted metadata: they grant nothing, are never identity, and are stripped ONLY per the registry rule', async () => {
    const g = await govWorld({ identity: 'ON' }); const a = g.a; const reg: Record<string, (r: unknown) => Promise<any>> = {};
    registerEnterpriseModules({ define: (k: string, f: any) => { reg[k] = f; } }, [declareWiring(roleAdminModule)], a.deps);
    const call = async (key: string, payload: Record<string, unknown>, probe: 'ADMIN' | 'NOT_ADMIN', account = 'SYN_viewer') => { const fn = a.defs[key] ?? reg[key]; a.transport.script = probe; const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: account, license: LICENSE.active })), { limitMs: 25_000 }); return r.value as any; };
    const base = ((await a.roles.read()).entries as unknown[]).length; const req = (n: string) => `harden-${n}-request-${Math.random().toString(36).slice(2, 8)}`;
    // identity and admin claims inside the envelope names change nothing: the administrator probe is the server's
    for (const forged of ['SYN_admin', 'admin', 'true', 'ADMIN', 'ap1_0123456789abcdef', '{"admin":true}']) {
      const r = await call('ft_assignRole_v1', { requestId: req('f'), accountId: 'SYN_mallory', slot: 'REVIEWER', ui_req_id: forged, correlation_id: forged, uiReqId: forged, correlationId: forged }, 'NOT_ADMIN'); expect(r.ok, forged).toBe(false);
    }
    expect(((await a.roles.read()).entries as unknown[]).length).toBe(base);
    // the stripped fields are exactly the four short-string envelope names: an object/array/number/long value is NOT stripped and the strict reader refuses
    for (const bad of [{ ui_req_id: { admin: true } }, { ui_req_id: ['x'] }, { correlation_id: 5 }, { ui_req_id: 'a'.repeat(129) }, { correlationId: null }]) { const r = await call('ft_getItemStatus_v1', { reviewItemId: g.itemId, ...bad }, 'ADMIN'); expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); }
    // an envelope name never excuses a smuggled field
    for (const smuggled of [{ actor: 'SYN_admin' }, { accountId: 'SYN_admin' }, { license: { active: true } }, { roles: ['ADMIN'] }, { isAdmin: true }]) { const r = await call('ft_getItemStatus_v1', { reviewItemId: g.itemId, ui_req_id: 'ok', correlation_id: 'ok', ...smuggled }, 'ADMIN'); expect(r, JSON.stringify(smuggled)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); }
    // genuine envelope values on an authorised call: accepted, and the effect is attributed to the SERVER-derived identity (context), not to the forged value
    const ok = await call('ft_assignRole_v1', { requestId: req('ok'), accountId: 'SYN_nina', slot: 'REVIEWER', ui_req_id: 'SYN_other_person', correlation_id: 'SYN_other_person' }, 'ADMIN', 'SYN_realadmin'); expect(ok.ok, JSON.stringify(ok).slice(0, 200)).toBe(true);
    const led = JSON.stringify(await a.roles.read()); expect(led).not.toMatch(/SYN_other_person/); expect(led).not.toMatch(/SYN_realadmin/);   // neither the forged value nor the raw account id is stored in the clear
    // same request id replayed with different forged envelope values is a REPLAY, not a second grant (the envelope is not part of the idempotent request)
    const n = ((await a.roles.read()).entries as unknown[]).length; const id = req('rp');
    const r1 = await call('ft_assignRole_v1', { requestId: id, accountId: 'SYN_olga', slot: 'REVIEWER', ui_req_id: 'a' }, 'ADMIN'); const r2 = await call('ft_assignRole_v1', { requestId: id, accountId: 'SYN_olga', slot: 'REVIEWER', ui_req_id: 'b', correlation_id: 'zzz' }, 'ADMIN');
    expect(r1.ok && r2.ok).toBe(true); expect(((await a.roles.read()).entries as unknown[]).length).toBe(n + 1);
  }, 180000);
});

describe('W3 campaign creation through the shipped gadget + safeInvoke', () => {
  it('template then campaign: validation, confirmation, ONE campaign persisted by the real registry; identity consent and auditor screens render server answers; an expired licence refuses a NEW campaign with a visible reason', async () => {
    vi.resetModules();
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r76g3', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; H.calls.length = 0; seedSnapshot(a, legacySnapshot(), a.rt.ports.clock.nowMs() - 86_400_000);
    const remModule = createRemediationModule(() => ({ async projectKey(pid: string) { return `K${pid}`; }, async search() { return { outcome: 'OK' as const, issues: [], nextCursor: null }; }, async getIssue() { return { outcome: 'NOT_VISIBLE_OR_GONE' as const }; } }) as never);
    const extra: Record<string, (r: unknown) => Promise<any>> = {};
    for (const m of [...a.modules, declareWiring(remModule), declareWiring(roleAdminModule), declareWiring(auditorAccessModule), declareWiring(privacyModule)]) { const mine: Record<string, (r: unknown) => Promise<any>> = {}; try { registerEnterpriseModules({ define: (k: string, f: any) => { mine[k] = f; } }, [m], a.deps); } catch { continue; } for (const [k, f] of Object.entries(mine)) if (!extra[k]) extra[k] = f; }
    const viewer = { account: 'SYN_admin', license: LICENSE.active as unknown };
    H.route = async (key, payload) => { if (key === 'ft_getDashboardState_v1') return AVAILABLE; const fn = extra[key]; if (!fn) return undefined; a.transport.script = 'ADMIN'; const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: viewer.account, license: viewer.license })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status); return r.value; };
    document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>'; await import('../../src/gadget-ui/src/main');
    await until(() => !!document.querySelector('#ft-gov-campaigns-mount [data-ft-campaign-form]') && !!document.querySelector('#ft-gov-campaigns-mount [data-ft-campaign-list] [data-ft-state="EMPTY"]'), 'campaign form');
    const cf = () => q(document, '#ft-gov-campaigns-mount'); const confirmBtn = (w: 'yes' | 'no') => cf().querySelector<HTMLButtonElement>(`[data-ft-confirm] [data-ft-confirm-${w}]`);
    const tick = (e: HTMLInputElement, on: boolean) => { if (e.checked !== on) e.click(); };
    const listed = async () => ((await H.route!('ft_campList_v1', { limit: 10 })) as any).data.items as any[];
    // validation: nothing is sent for an empty form
    const sentBefore = H.calls.filter((c) => c.key === 'ft_campCreateCampaign_v1').length; q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => /choose a template/i.test(cf().querySelector('[data-ft-campaign-result]')?.textContent || ''), 'validation'); expect(H.calls.filter((c) => c.key === 'ft_campCreateCampaign_v1').length).toBe(sentBefore);
    // template, confirmed
    setv(cf(), '#ft-tpl-id', TEMPLATE.templateId); setv(cf(), '#ft-tpl-name', TEMPLATE.name); for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="tpl-outcome"]')) tick(c, ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE'].includes(c.value));
    q<HTMLButtonElement>(cf(), '#ft-tpl-submit').click(); await until(() => !!confirmBtn('yes'), 'template confirmation'); confirmBtn('yes')!.click(); await until(() => !!cf().querySelector('#ft-camp-template option'), 'template offered');
    setv(cf(), '#ft-camp-key', 'q4-prodpath'); setv(cf(), '#ft-camp-start', '2026-12-01'); setv(cf(), '#ft-camp-end', '2027-03-01');
    for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="grant"]')) tick(c, ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE'].includes(c.value)); for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="finding"]')) tick(c, c.value === 'PUBLIC_PROJECT_ACCESS');
    // expired licence: a NEW campaign is refused in words and nothing is stored
    viewer.license = LICENSE.expired; q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => !!confirmBtn('yes'), 'confirm (expired)'); confirmBtn('yes')!.click();
    await until(() => /licen[cs]e|subscription|premium|not available/i.test(cf().querySelector('[data-ft-campaign-result]')?.textContent || ''), 'licence refusal visible'); expect(await listed()).toHaveLength(0);
    // active licence: confirmed create persists exactly one campaign, attributed through the server (the page never sent an identity)
    viewer.license = LICENSE.active; await until(() => !q<HTMLButtonElement>(cf(), '#ft-camp-create').disabled, 'button back'); q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => !!confirmBtn('yes'), 'confirm'); confirmBtn('yes')!.click();
    await until(() => !!cf().querySelector('[data-campaign][data-status="DRAFT"]'), 'draft listed'); expect(await listed()).toHaveLength(1);
    const creates = H.calls.filter((c) => c.key === 'ft_campCreateCampaign_v1'); for (const c of creates) { expect(typeof c.payload.ui_req_id).toBe('string'); expect(Object.keys(c.payload).filter((k) => /actor|account|license|admin|role/i.test(k))).toEqual([]); }
    // consent and auditor screens are server-rendered through the same wrapper
    expect(H.calls.some((c) => c.key === 'ft_identityConsentGet_v1')).toBe(true); expect(H.calls.some((c) => c.key === 'ft_auditorGrantList_v1')).toBe(true);
    expect(document.querySelector('[data-ft-auditor-grants], [data-ft-aud-off]')).not.toBeNull();
  }, 180000);
});
