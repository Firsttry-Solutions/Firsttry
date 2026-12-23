// @vitest-environment jsdom
/**
 * R76f END-TO-END governance workflows W3-W6, DOM-driven: the gadget's workflow views (src/gadget-ui/src/governance/*) are clicked and typed into in jsdom and every call goes through the REAL
 * resolver registry (guard, central authorisation, entitlement, handlers) over the in-memory governance store and FakeKvs, for one viewer at a time. The assertions read the persisted state back
 * through the registry (not the DOM) and the visible outcome from the DOM. Negative paths: validation, cancel at the confirmation, unauthorised viewer, expired licence (new work refused, stored
 * reads fine), identity persistence disabled, unknown identity, stale (conflict), double submit, lost answer then retry (replay, one record).
 * Harness proof only (FakeKvs, fake clock, simulated Jira, jsdom): NOT hosted and NOT a real Jira iframe.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { createHash } from 'node:crypto';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { seedSnapshot, world as govWorld } from '../../support/runtime/governanceWorld.mts';
import { legacySnapshot } from '../../domain/enterprise/runtimeC/harness.mts';
import { composeMaintenance } from '../../../src/enterprise/scheduled';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { createRemediationModule } from '../../../src/resolvers/enterprise/modules/remediation';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { mountGovernanceWorkflows } from '../../../src/gadget-ui/src/governance/workflows';
import { request, counterRandom } from '../../support/enterprise/runtime.mts';
import { createForgeEnterpriseDeps } from '../../../src/infra/enterprise/deps';
import { WhereConditions } from '@forge/kvs';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { loadLedger, payloadOf, verificationModeOf, type VerificationPayload } from '../../../src/domain/enterprise/decisions';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const DAY = 86_400_000; const HOUR = 3_600_000;
void createHash;

// ---- DOM helpers --------------------------------------------------------------------------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 20_000): Promise<void> { for (let i = 0; i < ms / 20 && !cond(); i++) await sleep(20); if (!cond()) throw new Error(`timeout waiting for: ${what}\n${document.body.textContent?.replace(/\s+/g, ' ').slice(-1800)}`); }
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string): T => { const e = root.querySelector<T>(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
const text = (e: Element | null) => (e?.textContent || '').replace(/\s+/g, ' ');
function set(e: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }
const tick = (e: HTMLInputElement) => { if (!e.checked) e.click(); };
const untick = (e: HTMLInputElement) => { if (e.checked) e.click(); };
const confirmBtn = (root: ParentNode, which: 'yes' | 'no') => root.querySelector<HTMLButtonElement>(`[data-ft-confirm] [data-ft-confirm-${which}]`);

type Viewer = { account: string | null; license: unknown; probe: 'ADMIN' | 'NOT_ADMIN' };
type Defs = Record<string, (r: unknown) => Promise<any>>;
const remModule = () => createRemediationModule(() => ({ async projectKey(pid: string) { return `K${pid}`; }, async search() { return { outcome: 'OK' as const, issues: [], nextCursor: null }; }, async getIssue() { return { outcome: 'NOT_VISIBLE_OR_GONE' as const }; } }) as never);
/** The registry of one installation: the acceptance modules plus the remediation module, over the given deps. */
function registry(a: ReturnType<typeof makeAcceptance>, deps = a.deps): Defs { const defs: Defs = {}; registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [...a.modules, declareWiring(remModule())], deps); return defs; }
/** The SAME stored installation seen with identity persistence switched OFF (a different deps over the same kv / governance / clock). */
function identityOffDeps(a: ReturnType<typeof makeAcceptance>) {
  return createForgeEnterpriseDeps({ kvs: (a.rt.world.kvs as any).kvs, kvStore: a.rt.kv, governance: a.governance as any, roleStore: a.roles, beginsWith: (p: string) => WhereConditions.beginsWith(p), requestMyPermissionsAsUser: () => a.transport.run(), random: counterRandom('acceptance-off'), clock: a.rt.ports.clock, env: {} } as never);
}
function ui(a: ReturnType<typeof makeAcceptance>, defs: Defs = registry(a)) {
  const viewer: Viewer = { account: 'SYN_admin', license: LICENSE.active, probe: 'ADMIN' };
  const log: Array<{ key: string; ok: boolean }> = []; const hooks: { afterCall?: (key: string, r: any) => void } = {};
  const invoke = async (key: string, payload: Record<string, unknown>) => {
    a.transport.script = viewer.probe;
    const fn = defs[key]; if (!fn) throw new Error(`no resolver ${key}`);
    const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: viewer.account, license: viewer.license })), { limitMs: 25_000 });
    if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`);
    log.push({ key, ok: !!r.value?.ok }); hooks.afterCall?.(key, r.value); return r.value;
  };
  const read = (key: string, payload: Record<string, unknown> = {}, as: string = 'SYN_admin') => { const prev = viewer.account; viewer.account = as; viewer.license = LICENSE.active; viewer.probe = 'ADMIN'; return invoke(key, payload).finally(() => { viewer.account = prev; }); };
  const mount = () => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountGovernanceWorkflows(host, invoke); return host; };
  return { viewer, invoke, read, mount, log, hooks };
}
const phase = async (a: ReturnType<typeof makeAcceptance>, name: string) => { await a.rt.world.advance(1); void name; };

// ---- worlds -----------------------------------------------------------------------------------------------------------------------------------
async function collected(identity: 'ON' | 'OFF' = 'ON') {
  const a = makeAcceptance({ identity, tenant: customSpec('small', { name: 'r76f', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world;
  const baseMs = a.rt.ports.clock.nowMs() - DAY; seedSnapshot(a, legacySnapshot(), baseMs);
  return a;
}

describe('W3/W4 entry: campaign creation through the gadget', () => {
  it('template then campaign: validation message, cancel creates nothing, confirm creates exactly one campaign (double press and a lost answer replay), items are listed and assigned, state change confirmed', async () => {
    const a = await collected(); const u = ui(a); const host = u.mount();
    const cf = () => q(host, '#ft-gov-campaigns-mount');
    await until(() => !!cf().querySelector('[data-ft-campaign-form]') && !!cf().querySelector('[data-ft-campaign-list] [data-ft-state="EMPTY"]'), 'initial empty states');
    expect(text(cf().querySelector('[data-ft-campaign-form] [data-ft-state="EMPTY"]'))).toMatch(/no campaign template/i);
    // validation: an empty form is refused in words and nothing is sent
    const before = u.log.length; q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => /Check this: .*choose a template/.test(text(cf().querySelector('[data-ft-campaign-result]'))), 'validation text');
    expect(u.log.length).toBe(before);
    // template through the UI (confirmed)
    set(q<HTMLInputElement>(cf(), '#ft-tpl-id'), TEMPLATE.templateId); set(q<HTMLInputElement>(cf(), '#ft-tpl-name'), TEMPLATE.name);
    for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="tpl-outcome"]')) { if (['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE'].includes(c.value)) tick(c); else untick(c); }
    q<HTMLButtonElement>(cf(), '#ft-tpl-submit').click(); await until(() => !!confirmBtn(cf(), 'yes'), 'template confirmation'); confirmBtn(cf(), 'yes')!.click();
    await until(() => !!cf().querySelector('#ft-camp-template option'), 'template offered');
    expect((await u.read('ft_campListTemplates_v1', { limit: 10 })).data.items.map((t: any) => t.templateId)).toEqual([TEMPLATE.templateId]);
    // fill the campaign form
    set(q(cf(), '#ft-camp-key'), 'q4-ui-review'); set(q(cf(), '#ft-camp-start'), '2026-12-01'); set(q(cf(), '#ft-camp-end'), '2027-03-01');
    for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="grant"]')) { if (['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE'].includes(c.value)) tick(c); else untick(c); }
    for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="finding"]')) { if (c.value === 'PUBLIC_PROJECT_ACCESS') tick(c); else untick(c); }
    const campaigns = async () => (await u.read('ft_campList_v1', { limit: 10 })).data.items as any[];
    // cancel at the confirmation: nothing is created
    q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => !!confirmBtn(cf(), 'no'), 'create confirmation'); expect(text(cf().querySelector('[data-ft-confirm]'))).toMatch(/Create campaign q4-ui-review\?/);
    confirmBtn(cf(), 'no')!.click(); await until(() => /Cancelled\. Nothing was created/.test(text(cf())), 'cancel text'); expect(await campaigns()).toHaveLength(0);
    // double press while the confirmation is open: a single confirmation, a single campaign
    const btn = q<HTMLButtonElement>(cf(), '#ft-camp-create'); btn.click(); btn.click(); await until(() => !!confirmBtn(cf(), 'yes'), 'create confirmation 2'); expect(cf().querySelectorAll('[data-ft-confirm]').length).toBe(1);
    // the answer to the first send is lost (the call is made, the response never reaches the page): the retry replays and still yields ONE campaign
    let dropOnce = true; const realInvoke = u.invoke; const origHooks = u.hooks;
    origHooks.afterCall = (key) => { if (key === 'ft_campCreateCampaign_v1' && dropOnce) { dropOnce = false; throw new Error('network lost'); } };
    confirmBtn(cf(), 'yes')!.click(); await until(() => /The request did not complete, so it is not known whether it was saved/.test(text(cf().querySelector('[data-ft-campaign-result]'))), 'lost-answer error shown');
    void realInvoke;
    expect(await campaigns()).toHaveLength(1);                                                       // the call did reach the server
    await until(() => !(q<HTMLButtonElement>(cf(), '#ft-camp-create').disabled), 'button re-enabled');
    q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => !!confirmBtn(cf(), 'yes'), 'create confirmation 3'); confirmBtn(cf(), 'yes')!.click();
    await until(() => /already created with the same request/.test(text(cf().querySelector('[data-ft-campaign-result]'))), 'replay text');
    expect(await campaigns()).toHaveLength(1);
    // the list shows it as a draft; activation asks first
    await until(() => !!cf().querySelector('[data-campaign][data-status="DRAFT"]'), 'draft listed'); const row = q(cf(), '[data-campaign]');
    expect(text(row)).toMatch(/q4-ui-review · DRAFT/); expect(text(row)).toMatch(/Evidence collected/);
    q<HTMLButtonElement>(row, '[data-ft-transition="ACTIVE"]').click(); await until(() => !!confirmBtn(row, 'yes'), 'activate confirmation'); confirmBtn(row, 'yes')!.click();
    await until(() => !!cf().querySelector('[data-campaign][data-status="ACTIVE"]'), 'active listed');
    // items: listed with their state, assigned to a role slot with confirmation (a role slot records no person)
    q<HTMLButtonElement>(cf(), '[data-ft-open-items]').click(); await until(() => !!cf().querySelector('[data-ft-campaign-items] [data-item]'), 'items listed');
    const item = q(cf(), '[data-ft-campaign-items] [data-item]'); const itemId = item.getAttribute('data-item')!; expect(text(item)).toMatch(/not assigned/);
    q<HTMLButtonElement>(item, '[data-ft-assign-item]').click(); await until(() => !!item.querySelector('[data-ft-assign-form]'), 'assign form');
    q<HTMLButtonElement>(item, '[data-ft-assign-form] button[type=submit]').click(); await until(() => /Enter the role slot/.test(text(item)), 'assign validation');
    set(q<HTMLInputElement>(item, '[data-ft-assign-who]'), 'REVIEWER'); await until(() => !q<HTMLButtonElement>(item, '[data-ft-assign-form] button[type=submit]').disabled, 'assign enabled'); q<HTMLButtonElement>(item, '[data-ft-assign-form] button[type=submit]').click();
    await until(() => !!confirmBtn(item, 'yes'), 'assign confirmation'); confirmBtn(item, 'yes')!.click(); await until(() => /slot REVIEWER/.test(text(cf().querySelector('[data-ft-campaign-items]'))), 'assignment shown');
    const items = (await u.read('ft_campListItems_v1', { campaignId: q(cf(), '[data-campaign]').getAttribute('data-campaign')!, limit: 50 })).data.items as any[];
    expect(items.find((i) => i.itemId === itemId).assignee).toEqual({ kind: 'ROLE_SLOT', ref: 'REVIEWER' });
  }, 300000);

  it('negative paths: identity persistence disabled refuses template and campaign creation in words (stored campaigns still read); expired licence refuses NEW campaign work while the stored list reads; a non-administrator sees the refusal and no data', async () => {
    const a = await collected('ON'); await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, { accountId: 'SYN_admin' }); const created = await a.call('ft_campCreateCampaign_v1', createReq(), { accountId: 'SYN_admin' }); expect(created.ok).toBe(true);
    const off = ui(a, registry(a, identityOffDeps(a))); const host = off.mount(); const cf = () => q(host, '#ft-gov-campaigns-mount');
    await until(() => !!cf().querySelector('[data-campaign]') && !!cf().querySelector('#ft-camp-template option'), 'stored campaign listed with identity persistence off');
    const fill = (key: string) => { set(q(cf(), '#ft-camp-key'), key); set(q(cf(), '#ft-camp-start'), '2026-12-01'); set(q(cf(), '#ft-camp-end'), '2027-03-01'); for (const c of cf().querySelectorAll<HTMLInputElement>('input[name="finding"]')) { if (c.value === 'PUBLIC_PROJECT_ACCESS') tick(c); } };
    const submit = async () => { await until(() => !q<HTMLButtonElement>(cf(), '#ft-camp-create').disabled, 'enabled'); q<HTMLButtonElement>(cf(), '#ft-camp-create').click(); await until(() => !!confirmBtn(cf(), 'yes'), 'confirm'); confirmBtn(cf(), 'yes')!.click(); };
    fill('no-identity'); await submit();
    await until(() => /Unavailable: .*not enabled for this installation/.test(text(cf().querySelector('[data-ft-campaign-result]'))), 'identity refusal sentence'); expect((await off.read('ft_campList_v1', { limit: 10 })).data.items).toHaveLength(1);
    // expired licence on the normal installation: new work is refused (unavailable, licence sentence), nothing is written
    const u = ui(a); const h2 = u.mount(); const c2 = () => q(h2, '#ft-gov-campaigns-mount'); u.viewer.license = LICENSE.expired;
    await until(() => !!c2().querySelector('[data-campaign]') && !!c2().querySelector('#ft-camp-template option'), 'stored read after lapse'); expect(text(c2().querySelector('[data-campaign]'))).toMatch(/q4-2026/);
    set(q(c2(), '#ft-camp-key'), 'after-lapse'); set(q(c2(), '#ft-camp-start'), '2026-12-01'); set(q(c2(), '#ft-camp-end'), '2027-03-01'); for (const c of c2().querySelectorAll<HTMLInputElement>('input[name="finding"]')) { if (c.value === 'PUBLIC_PROJECT_ACCESS') tick(c); }
    q<HTMLButtonElement>(c2(), '#ft-camp-create').click(); await until(() => !!confirmBtn(c2(), 'yes'), 'confirm'); confirmBtn(c2(), 'yes')!.click();
    await until(() => /Unavailable: .*subscription/.test(text(c2().querySelector('[data-ft-campaign-result]'))), 'licence refusal sentence'); expect((await u.read('ft_campList_v1', { limit: 10 })).data.items).toHaveLength(1);
    // not an administrator: refusal, no data
    u.viewer.license = LICENSE.active; u.viewer.probe = 'NOT_ADMIN'; u.mount(); await until(() => /Not available to you: /.test(text(document.querySelector('#ft-gov-campaigns-mount [data-ft-campaign-list]'))), 'unauthorised list'); expect(document.querySelector('[data-campaign]')).toBeNull();
  }, 300000);
});

describe('W6: decisions, approvals and exceptions through the gadget', () => {
  // KNOWN DEFECT (reported, not fixed here: licence-lapse policy is outside this slice): licenceLapsePolicy classifies ft_getItemStatus_v1 / ft_getOutcomeEvidenceRow_v1 / ft_queryHistory_v1 as EVIDENCE_ACCESS (stored reads stay free after a
  // lapse) but the decisions module authorises them with the PAID capability VIEW_AUDIT_HISTORY, so an administrator is refused AUTH_DENIED / ROLE_NOT_ASSIGNED after a lapse. This test states the policy; it is expected to FAIL until that is fixed.
  it('stored item status stays readable for an administrator after a licence lapse (licenceLapsePolicy EVIDENCE_ACCESS)', async () => {
    const w = await govWorld(); H.world = w.a.rt.world;
    for (const k of ['ft_getItemStatus_v1', 'ft_getOutcomeEvidenceRow_v1']) expect(await w.a.call(k, { reviewItemId: w.itemId }, { accountId: 'SYN_admin', license: LICENSE.expired }), k).toMatchObject({ ok: true });
  }, 120000);

  it('decision (validation, double press, personal-data refusal), independent approval (self-approval refused), exception (request, register, revoke, system expiry) and a stale write, each persisted and read back', async () => {
    const w = await govWorld(); const a = w.a; H.world = a.rt.world; const u = ui(a); const itemId = w.itemId;
    await a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-f001', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    const status = async (as = 'SYN_admin') => (await u.read('ft_getItemStatus_v1', { reviewItemId: itemId }, as)).data;
    const host = u.mount();
    // entry: campaign list -> open items -> review this item (as the assigned reviewer)
    u.viewer.account = 'SYN_reviewer';
    const ws = () => q(host, '#ft-gov-workspace-mount');
    await until(() => !!host.querySelector('[data-campaign]'), 'campaign listed'); q<HTMLButtonElement>(host, '[data-ft-open-items]').click(); await until(() => !!host.querySelector(`[data-item="${itemId}"] [data-ft-review-item]`), 'item listed');
    q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="decision"]'), 'workspace loaded');
    expect(text(ws().querySelector('[data-ft-ws-summary]'))).toMatch(/PUBLIC_PROJECT_ACCESS · project 10001/); expect(text(ws())).toMatch(/No decision is recorded yet/);
    // validation (client side, nothing sent) and the server's own refusal of an account id in the justification
    const dec = () => q(ws(), '[data-ft-ws-form="decision"]'); const sendDecision = async (why: string, outcome = 'ACCEPT_RISK') => { set(q<HTMLSelectElement>(dec(), '#ft-dec-outcome'), outcome); set(q<HTMLInputElement>(dec(), '#ft-dec-expiry'), '2027-02-01'); set(q<HTMLTextAreaElement>(dec(), '#ft-dec-why'), why); await until(() => !q<HTMLButtonElement>(dec(), '#ft-dec-submit').disabled, 'dec enabled'); q<HTMLButtonElement>(dec(), '#ft-dec-submit').click(); };
    const n0 = u.log.length; await sendDecision('short'); await until(() => /at least 10 characters/.test(text(dec())), 'short justification text'); expect(u.log.length).toBe(n0);
    await sendDecision('Contact someone@example.com about this access.'); await until(() => !!confirmBtn(ws(), 'yes'), 'decision confirm'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Not available|Error: |Check|account id or e-mail/i.test(text(dec())) && /account id or e-mail/.test(text(dec())), 'identifier refusal sentence'); expect((await status()).decision).toBeNull();
    // the real decision, double pressed: one confirmation, one record
    await until(() => !q<HTMLButtonElement>(dec(), '#ft-dec-submit').disabled, 'enabled'); await sendDecision('Documented business need until the migration finishes.');
    q<HTMLButtonElement>(dec(), '#ft-dec-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'decision confirm 2'); expect(ws().querySelectorAll('[data-ft-confirm]').length).toBe(1); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Decision recorded\./.test(text(ws())), 'decision recorded text');
    const st1 = await status(); expect(st1).toMatchObject({ decision: { outcome: 'ACCEPT_RISK' }, recordCount: 1, headVersion: 1 }); const st1Decision = st1.decision.recordId as string;
    // approval: the reviewer cannot approve their own decision (server sentence); a different person can
    const apr = () => q(ws(), '[data-ft-ws-form="approval"]');
    q<HTMLButtonElement>(apr(), '#ft-apr-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'approval confirm'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /different person/.test(text(ws())), 'self approval sentence'); expect((await u.read('ft_getOutcomeEvidenceRow_v1', { reviewItemId: itemId })).data.approval).toBeNull();
    u.viewer.account = 'SYN_approver'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="approval"]') && /Decision: ACCEPT_RISK/.test(text(ws())), 'workspace reloaded as approver');
    await until(() => !q<HTMLButtonElement>(apr(), '#ft-apr-submit').disabled, 'enabled'); q<HTMLButtonElement>(apr(), '#ft-apr-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'approval confirm 2'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Recorded: approved\./.test(text(ws())), 'approved text'); expect((await u.read('ft_getOutcomeEvidenceRow_v1', { reviewItemId: itemId })).data.approval).toMatchObject({ outcome: 'APPROVED' });
    // stale: someone else writes after this page loaded; the page's write is refused as a conflict, the item reloads, nothing is overwritten
    const exc = () => q(ws(), '[data-ft-ws-form="exception"]'); const fillExc = (days: number) => { set(q<HTMLTextAreaElement>(exc(), '#ft-exc-why'), 'Time-boxed exception while the migration completes.'); set(q<HTMLInputElement>(exc(), '#ft-exc-expiry'), new Date(a.rt.ports.clock.nowMs() + days * DAY).toISOString().slice(0, 10)); set(q<HTMLInputElement>(exc(), '#ft-exc-reviewby'), new Date(a.rt.ports.clock.nowMs() + 10 * DAY).toISOString().slice(0, 10)); };
    u.viewer.account = 'SYN_excmgr'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="exception"]'), 'exception form');
    const injected = await a.call('ft_createException_v1', { reviewItemId: itemId, decisionRecordId: st1Decision, approvalRecordId: (await u.read('ft_getOutcomeEvidenceRow_v1', { reviewItemId: itemId })).data.approval.recordId, justification: 'Entered elsewhere while this page was open.', expiresAtUtc: new Date(a.rt.ports.clock.nowMs() + 30 * DAY).toISOString(), reviewByUtc: new Date(a.rt.ports.clock.nowMs() + 10 * DAY).toISOString(), expectedHeadVersion: (await status()).headVersion, idempotencyKey: 'stale-inject-0001' }, w.who('excmgr')); expect(injected.ok, JSON.stringify(injected)).toBe(true);
    fillExc(30); q<HTMLButtonElement>(exc(), '#ft-exc-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'exception confirm'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Out of date: /.test(text(ws())) && /changed since you opened/i.test(text(ws())), 'stale conflict shown'); expect((await status()).exception, 'the page wrote nothing; the other write stands').toMatchObject({ lifecycle: 'ACTIVE' }); expect((await u.read('ft_queryHistory_v1', { reviewItemId: itemId })).data.items.filter((r: any) => r.kind === 'EXCEPTION')).toHaveLength(1);
    // the register shows it in force; revoke it (confirmed); the register shows it revoked
    const xr = () => q(host, '#ft-gov-exceptions-mount'); await until(() => !!xr().querySelector('[data-ft-exception-state="ACTIVE"]'), 'register: in force'); expect(text(xr())).toMatch(/In force · PUBLIC_PROJECT_ACCESS · project 10001/);
    q<HTMLButtonElement>(ws(), '#ft-rev-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'revoke confirm'); confirmBtn(ws(), 'yes')!.click(); await until(() => /Exception revoked\./.test(text(ws())), 'revoked text');
    await until(() => !!xr().querySelector('[data-ft-exception-state="REVOKED"]'), 'register: revoked');
    // renewing a revoked exception without a new decision is refused in words (the server's rule), nothing is written
    await until(() => !!ws().querySelector('[data-ft-ws-form="exception"]'), 'form after revoke'); fillExc(20); q<HTMLButtonElement>(exc(), '#ft-exc-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'renew confirm'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Check this: .*new decision and a new independent approval/.test(text(exc().parentElement)), 'renewal refusal sentence');
    // a new decision (reviewer) and approval (a different person), then the renewal succeeds
    u.viewer.account = 'SYN_reviewer'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="decision"]') && /Exception: REVOKED/.test(text(ws())), 'workspace as reviewer'); await sendDecision('A new decision after the revocation, for the renewal.');
    await until(() => !!confirmBtn(ws(), 'yes'), 'decision confirm 3'); confirmBtn(ws(), 'yes')!.click(); await until(() => /Decision recorded\./.test(text(ws())), 'new decision recorded');
    u.viewer.account = 'SYN_approver'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="approval"]') && /No approval is recorded yet/.test(text(ws())), 'workspace as approver 2');
    q<HTMLButtonElement>(apr(), '#ft-apr-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'approval confirm 3'); confirmBtn(ws(), 'yes')!.click(); await until(() => /Recorded: approved\./.test(text(ws())), 'approved 2');
    u.viewer.account = 'SYN_excmgr'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => !!ws().querySelector('[data-ft-ws-form="exception"]') && /Approval: APPROVED/.test(text(ws())), 'workspace as exception manager'); fillExc(20); q<HTMLButtonElement>(exc(), '#ft-exc-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'renew confirm 2'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Exception renewed\./.test(text(ws())), 'exception renewed'); expect((await status()).exception).toMatchObject({ lifecycle: 'ACTIVE' });
    await a.rt.world.advance(25 * DAY); q<HTMLButtonElement>(xr(), 'button:not([data-ft-manage-exception])').click(); await until(() => !!xr().querySelector('[data-ft-exception-state="ACCEPTED_EXPIRED_OPEN"]'), 'register: expired, risk open again');
    expect(text(xr())).toMatch(/Expired: the risk is open again/);
    // expired licence: the register (stored evidence) and the campaign list still read; the item workspace still reads the stored status (LICFRESH fixed the post-lapse read; the lapse policy keeps it free); new work is refused when submitted
    u.viewer.account = 'SYN_admin'; u.viewer.license = LICENSE.expired; q<HTMLButtonElement>(xr(), 'button:not([data-ft-manage-exception])').click(); await until(() => !!xr().querySelector('[data-ft-exception-state="ACCEPTED_EXPIRED_OPEN"]'), 'register still reads under a lapsed licence');
    q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => /Approval: APPROVED/.test(text(ws())) && !!ws().querySelector('[data-ft-ws-form]'), 'workspace still reads under lapse'); expect(text(ws())).not.toMatch(/Not available to you: /); u.viewer.license = LICENSE.active;
    u.viewer.account = 'SYN_admin'; u.viewer.probe = 'NOT_ADMIN'; q<HTMLButtonElement>(host, `[data-item="${itemId}"] [data-ft-review-item]`).click(); await until(() => /Not available to you: /.test(text(ws())), 'unauthorised workspace'); expect(ws().querySelector('[data-ft-ws-form]')).toBeNull();
  }, 300000);

  it('identity persistence disabled: a decision is refused in words and nothing is recorded; a licence lapse refuses the new decision while the item stays readable', async () => {
    const w = await govWorld(); const a = w.a; H.world = a.rt.world; const u = ui(a, registry(a, identityOffDeps(a)));
    const host = u.mount(); await until(() => !!host.querySelector('[data-campaign]'), 'campaign'); q<HTMLButtonElement>(host, '[data-ft-open-items]').click(); await until(() => !!host.querySelector(`[data-item="${w.itemId}"]`), 'items');
    q<HTMLButtonElement>(host, `[data-item="${w.itemId}"] [data-ft-review-item]`).click(); const ws = () => q(host, '#ft-gov-workspace-mount'); await until(() => !!ws().querySelector('[data-ft-ws-form="decision"]'), 'form');
    set(q<HTMLSelectElement>(ws(), '#ft-dec-outcome'), 'REMEDIATION_PLANNED'); set(q<HTMLTextAreaElement>(ws(), '#ft-dec-why'), 'Remove the anyone grant from the permission scheme.'); q<HTMLButtonElement>(ws(), '#ft-dec-submit').click();
    await until(() => !!confirmBtn(ws(), 'yes'), 'confirm'); confirmBtn(ws(), 'yes')!.click(); await until(() => /Unavailable: .*not enabled for this installation/.test(text(ws())), 'identity sentence');
    expect((await u.read('ft_getItemStatus_v1', { reviewItemId: w.itemId })).data).toMatchObject({ decision: null, recordCount: 0 });
    // a lapsed licence: the new decision is refused in words, the stored item still reads
    u.viewer.license = LICENSE.expired; await until(() => !q<HTMLButtonElement>(ws(), '#ft-dec-submit').disabled, 'enabled'); q<HTMLButtonElement>(ws(), '#ft-dec-submit').click(); await until(() => !!confirmBtn(ws(), 'yes'), 'confirm 2'); confirmBtn(ws(), 'yes')!.click();
    await until(() => /Unavailable: .*subscription/.test(text(ws().querySelector('[data-ft-ws-form="decision"]'))), 'licence sentence');
    expect((await u.read('ft_getItemStatus_v1', { reviewItemId: w.itemId })).data).toMatchObject({ decision: null, recordCount: 0 }); void phase;
  }, 300000);
});

// ---- W5 human step: independent verification (the heavy fixture of 30_human_verification_list: real collections, pump, fresh evidence) ------------------
async function verifySetup() {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r76fver', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never }); H.world = a.rt.world;
  const who = (n: string) => ({ accountId: `SYN_${n}` });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); };
  await collect('ver-collect-0001');
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const c = await a.call('ft_campCreateCampaign_v1', createReq({ scope: { projectIds: null, grantKinds: ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] } }), who('admin')); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS');
  const itemId = item.itemId as string, projectId = item.projectId as string; let n = 0; const versions = new Map<string, number>();
  const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `ver-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-f101', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
  expect(await g('ft_recordDecision_v1', 'reviewer', { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' })).toMatchObject({ ok: true });
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: new Date(a.rt.ports.clock.nowMs() + 30 * DAY).toISOString(), priority: 'CRITICAL', instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  const schemes = () => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;
  for (const sc of schemes()) sc.permissions = sc.permissions.filter((p: any) => p.holder?.type !== 'anyone');            // the condition is gone in the next collection
  await a.rt.world.advance(25 * HOUR); await collect('ver-collect-0002');
  const run = composeMaintenance(a.rt.ports as never, { cloudId: CLOUD }, a.governance as never);
  for (let i = 0; i < 4; i++) { const o: any = await a.rt.world.runAsync(() => run('LICENSED' as never), { limitMs: 55_000 }); if (o.value === undefined) throw new Error(`pump ${o.status}`); const v = o.value.find((x: any) => x.step === 'V.recordObservedVerification'); if (!/^MORE/.test(v?.detail ?? '')) break; await a.rt.world.advance(61_000); }
  return { a, itemId, campaigns: createCampaignKv(a.rt.kv) };
}

describe('W5 human step: independent verification through the gadget', () => {
  it('the person who planned the correction is not offered the action; an independent person verifies after a confirmation (one HUMAN_ATTESTED record, replay-safe); an unknown identity is refused; the list then clears', async () => {
    const s = await verifySetup(); const a = s.a; const u = ui(a); u.viewer.account = 'SYN_verifier';
    const host = u.mount(); const vh = () => q(host, '#ft-gov-verification-mount');
    await until(() => !!vh().querySelector('[data-item]') || (!!vh().querySelector('[data-ft-state]') && !vh().querySelector('[data-ft-state="LOADING"]')), 'verification list');
    expect(vh().querySelector(`[data-item="${s.itemId}"]`), text(vh())).not.toBeNull(); expect(text(vh())).toMatch(/machine observation is not an independent attestation/);
    expect(text(q(vh(), `[data-item="${s.itemId}"] [data-ft-ver-why]`))).toMatch(/independent|different/i);
    // the person who planned the correction cannot attest it: the server told the page (canAttest false), the page offers no action and says why
    u.viewer.account = 'SYN_remmgr'; q<HTMLButtonElement>(vh(), 'button:not([data-ft-submit-verification])').click(); await until(() => !!vh().querySelector('[data-ft-ver-cannot]'), 'the planner is told why');
    expect(vh().querySelector('[data-ft-submit-verification]'), 'the planner is not offered the action').toBeNull(); expect(text(q(vh(), '[data-ft-ver-you]'))).toMatch(/planned|owned|confirmed|cannot/i);
    // an independent person: confirm, submit, one record
    u.viewer.account = 'SYN_verifier'; q<HTMLButtonElement>(vh(), 'button:not([data-ft-submit-verification])').click(); await until(() => !!vh().querySelector('[data-ft-submit-verification]'), 'action offered to the independent person');
    const go = () => q<HTMLButtonElement>(vh(), '[data-ft-submit-verification]'); go().click(); await until(() => !!confirmBtn(vh(), 'no'), 'verification confirmation'); expect(text(vh().querySelector('[data-ft-confirm]'))).toMatch(/You attest, on the prepared evidence/);
    confirmBtn(vh(), 'no')!.click(); await until(() => /Cancelled\. Nothing was recorded/.test(text(vh())), 'cancel'); let l = await loadLedger(a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error('ledger'); expect(l.ledger.records.filter((r) => r.kind === 'VERIFICATION')).toHaveLength(0);
    // unknown identity (no account in the request): refused by the server, in words, nothing recorded
    u.viewer.account = null; await until(() => !go().disabled, 'enabled'); go().click(); await until(() => !!confirmBtn(vh(), 'yes'), 'confirm 2'); confirmBtn(vh(), 'yes')!.click();
    await until(() => /Not available to you: |Unavailable: |Error: /.test(text(vh().querySelector('[data-ft-submit-verification]')?.parentElement ?? vh())), 'unknown identity refused'); l = await loadLedger(a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error('ledger'); expect(l.ledger.records.filter((r) => r.kind === 'VERIFICATION')).toHaveLength(0);
    // the independent person verifies; double press is a single confirmation and a single record
    u.viewer.account = 'SYN_verifier'; await until(() => !go().disabled, 'enabled 2'); go().click(); go().click(); await until(() => !!confirmBtn(vh(), 'yes'), 'confirm 3'); expect(vh().querySelectorAll('[data-ft-confirm]').length).toBe(1); confirmBtn(vh(), 'yes')!.click();
    await until(() => /Verification recorded/.test(text(vh())), 'recorded text');
    l = await loadLedger(a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error('ledger'); const ver = l.ledger.records.filter((r) => r.kind === 'VERIFICATION'); expect(ver).toHaveLength(1); expect(verificationModeOf(ver[0])).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED'); expect(payloadOf<VerificationPayload>(ver[0]).outcome).toBe('VERIFIED');
    await until(() => !!vh().querySelector('[data-ft-state="EMPTY"]'), 'the item left the list'); expect(text(vh())).toMatch(/no decision currently awaits independent verification/);
    // expired licence and non-administrator: the list refuses in words
    u.viewer.license = LICENSE.expired; u.mount(); await until(() => /Unavailable: |Nothing here yet/.test(text(document.querySelector('#ft-gov-verification-mount'))) || /Not available to you: /.test(text(document.querySelector('#ft-gov-verification-mount'))), 'lapsed list');
    u.viewer.license = LICENSE.active; u.viewer.probe = 'NOT_ADMIN'; u.mount(); await until(() => /Not available to you: /.test(text(document.querySelector('#ft-gov-verification-mount'))), 'unauthorised list');
  }, 300000);
});
