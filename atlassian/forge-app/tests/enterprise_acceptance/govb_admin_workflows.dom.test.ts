// @vitest-environment jsdom
/**
 * R76 final closure (GOVB): DOM tests of the customer-facing governance administration workflows (role management, remediation plans, evaluation policy, governance records reads), driven through the REAL
 * registry (central guard, authorisation, licence, identity gating, handler, in-memory governance store). The gadget's invoke here ADDS the same `ui_req_id` / `correlation_id` envelope the shipped
 * safeInvoke adds, so the registry's envelope handling is exercised too. Harness proof (LOCALLY_REACHABLE / CI_PROVEN class): NOT hosted and NOT a real Jira iframe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { world as govWorld } from '../support/runtime/governanceWorld.mts';
import { LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { request } from '../support/enterprise/runtime.mts';
import { registerEnterpriseModules } from '../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../src/resolvers/enterprise/modules';
import { roleAdminModule } from '../../src/resolvers/enterprise/modules/roleAdmin';
import { mountGovernanceAdmin } from '../../src/gadget-ui/src/governance';
import { mountRolesPanel } from '../../src/gadget-ui/src/governance/rolesPanel';
import { mountRemediationPlanPanel } from '../../src/gadget-ui/src/governance/remediationPlanPanel';
import { mountPolicyPanel, UI_RISK_RULE_IDS, UI_RISK_RULE_VERSION } from '../../src/gadget-ui/src/governance/policyPanel';
import { mountEvidencePanel } from '../../src/gadget-ui/src/governance/evidencePanel';
import { VERIFICATION_POLICY_ID } from '../../src/domain/enterprise/verificationPolicy';
import { RISK_RULE_IDS, RISK_RULE_VERSION } from '../../src/domain/enterprise/policy/riskRules';

const DAY = 86_400_000;
const flush = async () => { for (let i = 0; i < 40; i++) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); } };
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);

async function world(o: { identity?: 'ON' | 'OFF' } = { identity: 'ON' }) {
  const g = await govWorld(o); const a = g.a;
  const extra: Record<string, (r: unknown) => Promise<any>> = {};
  registerEnterpriseModules({ define: (k: string, f: any) => { extra[k] = f; } }, [declareWiring(roleAdminModule)], a.deps);
  const viewer = { name: 'admin', probe: 'ADMIN' as 'ADMIN' | 'NOT_ADMIN', license: LICENSE.active as unknown };
  const calls: string[] = []; let loseNext = false;
  /** The gadget's invoke: bound to the real registry for one viewer; adds the SAME envelope the shipped safeInvoke adds. */
  const invoke = async (key: string, payload: Record<string, unknown>, env = true) => {
    calls.push(key); const fn = a.defs[key] ?? extra[key]; if (!fn) return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' };
    a.transport.script = viewer.probe;
    const r = await a.rt.world.runUi(() => fn(request({ payload: env ? { ...payload, ui_req_id: 'ui-test-1', correlation_id: 'corr-test-1' } : payload, accountId: `SYN_${viewer.name}`, license: viewer.license })), { limitMs: 25_000 });
    if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`);
    if (loseNext && /^ft_(assign|revoke|save|create|select)/.test(key)) { loseNext = false; return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' }; }   // the write was applied; the response was lost
    return r.value;
  };
  const rid = (n: string) => `govb-${n}-request-${Math.random().toString(36).slice(2, 8)}`;
  const decide = async (name: string, over: Record<string, unknown> = {}) => g.gcall('ft_recordDecision_v1', name, { reviewItemId: g.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: g.base.canonicalHash, proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY), ...over });
  const now = () => a.rt.ports.clock.nowMs();
  return { g, a, invoke, viewer, calls, loseNextResponse: () => { loseNext = true; }, rid, decide, id: g.itemId as string, now };
}
type W = Awaited<ReturnType<typeof world>>;
const host = () => { document.body.innerHTML = ''; const h = document.createElement('div'); document.body.appendChild(h); return h; };
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string): T => { const e = root.querySelector<T>(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
const setv = (root: ParentNode, sel: string, v: string) => { const e = q<HTMLInputElement | HTMLSelectElement>(root, sel); e.value = v; e.dispatchEvent(new Event('input')); };
const submit = async (f: Element) => { f.dispatchEvent(new Event('submit', { cancelable: true })); await flush(); };
const click = async (e: Element) => { (e as HTMLElement).click(); await flush(); };
const confirm = async (root: ParentNode) => click(q(root, '[data-ft-confirm-btn]'));
const roleCount = async (x: W) => ((await x.a.roles.read()).entries as unknown[]).length;
const syncDate = (x: W) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(x.now()); };
afterEach(() => { vi.useRealTimers(); });

/** Assigns the item to alice, grants alice REVIEWER, bob APPROVER and carol EXCEPTION_MANAGER by the real keys, and records the chain as those delegates (no administrator probe for them). */
async function chain(x: W, upTo: 'DECISION' | 'EXCEPTION', over: Record<string, unknown> = {}) {
  const { a, g } = x; const adm = (key: string, payload: Record<string, unknown>) => { a.transport.script = 'ADMIN'; return a.call(key, payload, g.who('admin')); };
  const asg = await adm('ft_campAssign_v1', { campaignId: g.campaignId, requestId: x.rid('assign'), assignments: [{ itemId: g.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_alice' }, expectedSeq: 1 }] }); expect(asg.ok).toBe(true);
  for (const [n, slot] of [['alice', 'REVIEWER'], ['bob', 'APPROVER'], ['carol', 'EXCEPTION_MANAGER']] as const) expect((await adm('ft_assignRole_v1', { requestId: x.rid('grant'), accountId: `SYN_${n}`, slot })).ok, n).toBe(true);
  const as = async (key: string, name: string, payload: Record<string, unknown>) => { a.transport.script = 'NOT_ADMIN'; try { return await g.gcall(key, name, payload); } finally { a.transport.script = 'ADMIN'; } };
  const d: any = await as('ft_recordDecision_v1', 'alice', { reviewItemId: g.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: g.base.canonicalHash, proposedExpiresAtUtc: iso(x.now() + 60 * DAY), ...over });
  expect(d.ok, JSON.stringify(d).slice(0, 300)).toBe(true); if (upTo === 'DECISION') return { d };
  const ap: any = await as('ft_recordApproval_v1', 'bob', { subjectKind: 'ITEM', subjectId: g.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' }); expect(ap.ok).toBe(true);
  const ex: any = await as('ft_createException_v1', 'carol', { reviewItemId: g.itemId, decisionRecordId: d.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(x.now() + 30 * DAY), reviewByUtc: iso(x.now() + 10 * DAY) });
  expect(ex.ok, JSON.stringify(ex).slice(0, 300)).toBe(true); return { d, ap, ex };
}

describe('registry envelope: the shipped gadget adds ui_req_id/correlation_id to every payload', () => {
  it('a strict key accepts exactly those envelope names (short strings), and still refuses any other unknown field and a non-string envelope value', async () => {
    const x = await world();
    expect((await x.invoke('ft_listRoles_v1', {})).ok).toBe(true);
    expect((await x.invoke('ft_getEvaluationPolicy_v1', {})).ok).toBe(true);
    expect((await x.invoke('ft_listRemediation_v1', { limit: 5 })).ok).toBe(true);
    const direct = (payload: Record<string, unknown>) => x.invoke('ft_getItemStatus_v1', payload, false);
    expect((await direct({ reviewItemId: x.id })).ok).toBe(true);
    expect(await direct({ reviewItemId: x.id, actor: 'SYN_x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await direct({ reviewItemId: x.id, ui_req_id: { a: 1 } })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await direct({ reviewItemId: x.id, ui_req_id: 'a'.repeat(129) })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await direct({ reviewItemId: x.id, ui_req_id: 'ok', license: { active: true } })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });   // an envelope name never excuses a smuggled field
    expect((await direct({ reviewItemId: x.id, ui_req_id: 'ok', correlation_id: 'c' })).ok).toBe(true);
  }, 120000);
});

describe('W-roles: role management through the real registry (real central authorisation, identity ON)', () => {
  it('lists an empty ledger, grants with review-then-confirm (nothing written before confirm), shows the new row; the grant is attributed to the administrator and carries the chosen duration', async () => {
    const x = await world(); const base = await roleCount(x); const h = host(); mountRolesPanel(h, x.invoke); await flush();
    expect(q(h, '[data-ft-state="EMPTY"]')).toBeTruthy(); expect(h.textContent).toMatch(/No role has been delegated/); expect(h.textContent).toMatch(/Reviewer: records review decisions/);
    const form = q(h, 'form[data-ft-roles-form="grant"]'); setv(form, '#ft-roles-grant-account', 'SYN_erin'); setv(form, '#ft-roles-grant-slot', 'REVIEWER'); setv(form, '#ft-roles-grant-days', '30');
    await submit(form); expect(q(form, '[data-ft-confirm]').textContent).toMatch(/Grant REVIEWER to Jira account SYN_erin/); expect(q(form, '[data-ft-confirm]').textContent).toMatch(/Nothing is sent until you confirm/);
    expect(await roleCount(x)).toBe(base); expect(x.calls.filter((c) => c === 'ft_assignRole_v1')).toHaveLength(0);
    await confirm(h);
    const led = await x.a.roles.read(); expect(led.entries).toHaveLength(base + 1); const e = led.entries[led.entries.length - 1]; expect(e.slot).toBe('REVIEWER'); expect(e.expiresAtMs - e.grantedAtMs).toBe(30 * DAY);
    expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/Role granted \(assignment ra_\d+\)/); expect(q(h, 'tr[data-ft-status="ACTIVE"]').textContent).toMatch(/REVIEWER/);
    expect(h.textContent).not.toMatch(/SYN_erin|ap1_/);   // no account id, no pseudonym is shown
  }, 120000);

  it('cancel changes nothing; invalid input never reaches the server; a double click on confirm writes once', async () => {
    const x = await world(); const base = await roleCount(x); const h = host(); mountRolesPanel(h, x.invoke); await flush();
    const form = q(h, 'form[data-ft-roles-form="grant"]'); const before = x.calls.length;
    setv(form, '#ft-roles-grant-account', 'bad name@x.com'); await submit(form); expect(q(form, '[data-ft-roles-error]').textContent).toMatch(/Jira account id/); expect(x.calls.length).toBe(before);
    setv(form, '#ft-roles-grant-account', 'SYN_erin'); setv(form, '#ft-roles-grant-days', '91'); await submit(form); expect(q(form, '[data-ft-roles-error]').textContent).toMatch(/1 to 90/); expect(x.calls.length).toBe(before);
    setv(form, '#ft-roles-grant-days', '10'); await submit(form); await click(q(form, '[data-ft-cancel-btn]')); expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/Nothing was changed/); expect(await roleCount(x)).toBe(base);
    await submit(form); const ok = q<HTMLButtonElement>(form, '[data-ft-confirm-btn]'); ok.click(); ok.click(); await flush(); expect(await roleCount(x)).toBe(base + 1);
  }, 120000);

  it('a lost response then a repeated confirm is a REPLAY: one assignment, and the panel says so', async () => {
    const x = await world(); const base = await roleCount(x); const h = host(); mountRolesPanel(h, x.invoke); await flush();
    const form = q(h, 'form[data-ft-roles-form="grant"]'); setv(form, '#ft-roles-grant-account', 'SYN_erin'); setv(form, '#ft-roles-grant-slot', 'EXCEPTION_MANAGER'); await submit(form);
    x.loseNextResponse(); await confirm(h);
    expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/You can confirm again: a repeat will not grant twice/); expect(await roleCount(x)).toBe(base + 1);
    await confirm(h); expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/already applied; nothing changed/); expect(await roleCount(x)).toBe(base + 1);
  }, 120000);

  it('separation of duties and a duplicate grant are refused in words by the server; revoke works and a second revoke is refused', async () => {
    const x = await world(); const h = host(); mountRolesPanel(h, x.invoke); await flush(); const base = await roleCount(x);
    const grantUi = async (acct: string, slot: string) => { const f = q(h, 'form[data-ft-roles-form="grant"]'); setv(f, '#ft-roles-grant-account', acct); setv(f, '#ft-roles-grant-slot', slot); await submit(f); await confirm(h); };
    await grantUi('SYN_erin', 'REVIEWER'); await grantUi('SYN_erin', 'APPROVER');
    expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/Separation of duties/); expect(await roleCount(x)).toBe(base + 1);
    await grantUi('SYN_erin', 'REVIEWER'); expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/already holds this role/);
    await grantUi('SYN_gus', 'EXCEPTION_MANAGER');
    const rv = q(h, 'form[data-ft-roles-form="revoke"]'); setv(rv, '#ft-roles-revoke-account', 'SYN_gus'); setv(rv, '#ft-roles-revoke-slot', 'EXCEPTION_MANAGER'); await submit(rv); await confirm(h);
    expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/Role revoked/); expect(q(h, 'tr[data-ft-status="REVOKED"]')).toBeTruthy(); expect(q(h, '[data-ft-roles-count]').textContent).toMatch(/1 active/);   // erin's REVIEWER only
    const rv2 = q(h, 'form[data-ft-roles-form="revoke"]'); setv(rv2, '#ft-roles-revoke-account', 'SYN_gus'); setv(rv2, '#ft-roles-revoke-slot', 'EXCEPTION_MANAGER'); await submit(rv2); await confirm(h); expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/no active assignment/);
  }, 180000);

  it('a non-administrator sees the refusal and no forms and a forged call is refused; a lapsed licence refuses a grant but the list and a revoke still work', async () => {
    const x = await world(); const base = await roleCount(x); x.viewer.probe = 'NOT_ADMIN'; let h = host(); mountRolesPanel(h, x.invoke); await flush();
    expect(h.querySelector('form')).toBeNull(); expect(q(h, '[role=alert]').getAttribute('data-ft-state')).toBe('UNAUTHORISED_OR_REFUSED'); expect(await x.invoke('ft_assignRole_v1', { requestId: 'forged-req-0001', accountId: 'SYN_z', slot: 'REVIEWER' })).toMatchObject({ ok: false }); expect(await roleCount(x)).toBe(base);
    x.viewer.probe = 'ADMIN'; h = host(); mountRolesPanel(h, x.invoke); await flush(); let f = q(h, 'form[data-ft-roles-form="grant"]'); setv(f, '#ft-roles-grant-account', 'SYN_erin'); setv(f, '#ft-roles-grant-slot', 'REVIEWER'); await submit(f); await confirm(h); expect(await roleCount(x)).toBe(base + 1);
    x.viewer.license = LICENSE.expired; h = host(); mountRolesPanel(h, x.invoke); await flush(); expect(h.querySelector('tr[data-ft-status="ACTIVE"]')).not.toBeNull();   // the list is the free floor
    f = q(h, 'form[data-ft-roles-form="grant"]'); setv(f, '#ft-roles-grant-account', 'SYN_fred'); setv(f, '#ft-roles-grant-slot', 'REVIEWER'); await submit(f); await confirm(h); expect(await roleCount(x)).toBe(base + 1); expect(q(h, '[data-ft-roles-status]').textContent.length).toBeGreaterThan(10);
    const rv = q(h, 'form[data-ft-roles-form="revoke"]'); setv(rv, '#ft-roles-revoke-account', 'SYN_erin'); setv(rv, '#ft-roles-revoke-slot', 'REVIEWER'); await submit(rv); await confirm(h); const said = q(h, '[data-ft-roles-status]').textContent;
    const entries = (await x.a.roles.read()).entries; expect(entries[entries.length - 1].revokedAtMs, `revocation reduces authority and stays available when the licence lapsed; the panel said: ${said}`).not.toBeNull();
  }, 180000);

  it('with identity persistence NOT approved a grant is refused with the consent sentence and nothing is written (the list still reads)', async () => {
    const { makeAcceptance } = await import('../support/runtime/acceptanceWorld.mts');
    const a = makeAcceptance({ identity: 'OFF' }); const extra: Record<string, (r: unknown) => Promise<any>> = {};
    registerEnterpriseModules({ define: (k: string, f: any) => { extra[k] = f; } }, [declareWiring(roleAdminModule)], a.deps);
    const invoke = async (key: string, payload: Record<string, unknown>) => { a.transport.script = 'ADMIN'; const r = await a.rt.world.runUi(() => (a.defs[key] ?? extra[key])(request({ payload: { ...payload, ui_req_id: 'u', correlation_id: 'c' }, accountId: 'SYN_admin', license: LICENSE.active })), { limitMs: 25_000 }); return r.value; };
    const h = host(); mountRolesPanel(h, invoke); await flush(); expect(h.querySelector('[data-ft-state="EMPTY"]')).not.toBeNull();
    const f = q(h, 'form[data-ft-roles-form="grant"]'); setv(f, '#ft-roles-grant-account', 'SYN_erin'); setv(f, '#ft-roles-grant-slot', 'REVIEWER'); await submit(f); await confirm(h);
    expect(q(h, '[data-ft-roles-status]').textContent).toMatch(/Recording who performed this action is not enabled/); expect((await a.roles.read()).entries).toHaveLength(0);
  }, 120000);

  it('the list resolver exposes no pseudonym or account id; an unavailable list shows an error with retry', async () => {
    const x = await world(); const h = host(); mountRolesPanel(h, x.invoke); await flush(); const g = q(h, 'form[data-ft-roles-form="grant"]'); setv(g, '#ft-roles-grant-account', 'SYN_erin'); setv(g, '#ft-roles-grant-slot', 'REVIEWER'); await submit(g); await confirm(h);
    const raw = JSON.stringify(await x.invoke('ft_listRoles_v1', {})); expect(raw).not.toMatch(/ap1_|SYN_/); expect(raw).toMatch(/"personRef":"p-[0-9a-f]{8}"/);
    const bad = async (k: string, p: Record<string, unknown>) => (k === 'ft_listRoles_v1' ? { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' } : x.invoke(k, p));
    const h2 = host(); mountRolesPanel(h2, bad); await flush(); expect(q(h2, '[data-ft-state="ERROR"]')).toBeTruthy(); expect(h2.querySelector('button')!.textContent).toBe('Try again');
  }, 120000);
});

describe('W-remediation: plans through the real registry', () => {
  const fill = (f: Element, o: Record<string, string>) => { for (const [k, v] of Object.entries(o)) setv(f, k, v); };
  const baseFields = (x: W, extra: Record<string, string> = {}) => ({ '#ft-plan-item': x.id, '#ft-plan-owner': 'owner-platform', '#ft-plan-priority': 'HIGH', '#ft-plan-due': day(x.now() + 10 * DAY), '#ft-plan-instr': 'remediation.anyone-browse.v1', ...extra });

  it('creates a first plan (review then confirm), shows it, then updates the status; an identical save changes nothing and says so', async () => {
    const x = await world(); await chain(x, 'DECISION', { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined }); syncDate(x); const h = host(); mountRemediationPlanPanel(h, x.invoke); await flush();
    expect(q(h, '[data-ft-state="EMPTY"]')).toBeTruthy(); await click(q(h, '[data-ft-plan-new]'));
    const f = q(h, 'form[data-ft-plan-form="NEW"]'); fill(f, baseFields(x)); await submit(f);
    expect(q(f, '[data-ft-confirm]').textContent).toMatch(/Owner owner-platform, due /); expect(x.calls.filter((c) => c === 'ft_saveRemediation_v1')).toHaveLength(0);
    await confirm(h);
    expect(q(h, '[data-ft-plans-status]').textContent).toMatch(/Plan saved for rvw_/); const row = q(h, `tr[data-ft-plan-item="${x.id}"]`); expect(row.getAttribute('data-ft-state')).toBe('OPEN'); expect(row.textContent).toMatch(/owner-platform/);
    await click(q(h, `[data-ft-plan-edit="${x.id}"]`)); const u = q(h, 'form[data-ft-plan-form="UPDATE"]'); fill(u, { '#ft-plan-status': 'IN_PROGRESS' }); await submit(u); await confirm(h);
    expect(q(h, `tr[data-ft-plan-item="${x.id}"]`).getAttribute('data-ft-state')).toBe('IN_PROGRESS');
    await click(q(h, `[data-ft-plan-edit="${x.id}"]`)); const same = q(h, 'form[data-ft-plan-form="UPDATE"]'); await submit(same); await confirm(h); expect(q(h, '[data-ft-plans-status]').textContent).toMatch(/Nothing differs from the current plan/);
    const hist = await x.invoke('ft_queryHistory_v1', { reviewItemId: x.id, limit: 25 }); expect(hist.data.items.filter((e: any) => e.kind === 'REMEDIATION')).toHaveLength(2);
    const f2 = await x.invoke('ft_listRemediation_v1', { state: 'IN_PROGRESS' }); expect(f2.data.page.items).toHaveLength(1);
  }, 180000);

  it('refuses in words and writes nothing: owner that is an email, past date (client side), no planned decision, deadline beyond the maximum', async () => {
    const x = await world(); const { a, g } = x; a.transport.script = 'ADMIN'; syncDate(x); const h = host(); mountRemediationPlanPanel(h, x.invoke); await flush();
    await click(q(h, '[data-ft-plan-new]')); const f = q(h, 'form[data-ft-plan-form="NEW"]'); const n0 = x.calls.length;
    fill(f, baseFields(x, { '#ft-plan-owner': 'jo@example.com' })); await submit(f); expect(q(f, '[data-ft-plan-error]').textContent).toMatch(/team or role label/); expect(x.calls.length).toBe(n0);
    fill(f, baseFields(x, { '#ft-plan-due': day(x.now() - 2 * DAY) })); await submit(f); expect(q(f, '[data-ft-plan-error]').textContent).toMatch(/in the future/); expect(x.calls.length).toBe(n0);
    fill(f, baseFields(x)); await submit(f); await confirm(h); expect(q(h, '[data-ft-plans-status]').textContent).toMatch(/Record that decision|Nothing was saved/);   // the item has no "remediation planned" decision yet
    await chain(x, 'DECISION', { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined });
    fill(f, baseFields(x, { '#ft-plan-due': day(x.now() + 200 * DAY) })); await submit(f); await confirm(h); expect(q(h, '[data-ft-plans-status]').textContent).toMatch(/further away than the maximum/);
    expect((await x.invoke('ft_listRemediation_v1', {})).data.page.items).toHaveLength(0); void g;
  }, 180000);

  it('a lost response then a repeated confirm saves once (REPLAY); a plan changed by someone else meanwhile is a conflict and nothing is overwritten; a lapsed licence refuses the write but reads; a non-administrator is refused', async () => {
    const x = await world(); await chain(x, 'DECISION', { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined }); syncDate(x); const h = host(); mountRemediationPlanPanel(h, x.invoke); await flush(); await click(q(h, '[data-ft-plan-new]'));
    const f = q(h, 'form[data-ft-plan-form="NEW"]'); fill(f, baseFields(x)); await submit(f); x.loseNextResponse(); await confirm(h); expect(q(h, '[data-ft-plans-status]').textContent).toMatch(/Confirm again to retry/);
    await confirm(h); expect((await x.invoke('ft_queryHistory_v1', { reviewItemId: x.id, limit: 25 })).data.items.filter((e: any) => e.kind === 'REMEDIATION')).toHaveLength(1);
    const h2 = host(); mountRemediationPlanPanel(h2, x.invoke); await flush(); await click(q(h2, `[data-ft-plan-edit="${x.id}"]`)); const u = q(h2, 'form[data-ft-plan-form="UPDATE"]'); fill(u, { '#ft-plan-status': 'PENDING_VERIFICATION' }); await submit(u);
    const other = await x.invoke('ft_saveRemediation_v1', { reviewItemId: x.id, status: 'IN_PROGRESS', ownerSlot: 'owner-platform', priority: 'HIGH', deadlineUtc: `${day(x.now() + 10 * DAY)}T23:59:59.000Z`, instructionsKey: 'remediation.anyone-browse.v1', expectedHeadVersion: (await x.invoke('ft_getItemStatus_v1', { reviewItemId: x.id })).data.recordCount + 0, idempotencyKey: x.rid('other') });
    expect(other.ok, JSON.stringify(other).slice(0, 200)).toBe(true);
    await confirm(h2); expect(q(h2, '[data-ft-plans-status]').textContent).toMatch(/changed while you were working/); expect((await x.invoke('ft_listRemediation_v1', {})).data.page.items[0].storedStatus).toBe('IN_PROGRESS');
    x.viewer.license = LICENSE.expired; const h3 = host(); mountRemediationPlanPanel(h3, x.invoke); await flush(); expect(h3.querySelector('tr[data-ft-plan-item]')).not.toBeNull();   // reading is free
    await click(q(h3, `[data-ft-plan-edit="${x.id}"]`)); const u3 = q(h3, 'form[data-ft-plan-form="UPDATE"]'); fill(u3, { '#ft-plan-status': 'OPEN' }); await submit(u3); await confirm(h3); expect(q(h3, '[data-ft-plans-status]').textContent).not.toMatch(/Plan saved/);
    x.viewer.license = LICENSE.active; x.viewer.probe = 'NOT_ADMIN'; x.viewer.name = 'nobody'; const h4 = host(); mountRemediationPlanPanel(h4, x.invoke); await flush(); expect(h4.querySelector('tr[data-ft-plan-item]')).toBeNull(); expect(q(h4, '[role=alert]').getAttribute('data-ft-state')).toBe('UNAUTHORISED_OR_REFUSED');
  }, 240000);

  it('another panel can open a plan for an item with the ft-plan-remediation event; a malformed id is ignored', async () => {
    const x = await world(); const h = host(); mountRemediationPlanPanel(h, x.invoke); await flush();
    h.dispatchEvent(new CustomEvent('ft-plan-remediation', { detail: { reviewItemId: x.id } })); expect((q(h, '#ft-plan-item') as HTMLInputElement).value).toBe(x.id);
    h.dispatchEvent(new CustomEvent('ft-plan-remediation', { detail: { reviewItemId: '../x' } })); expect((q(h, '#ft-plan-item') as HTMLInputElement).value).toBe(x.id);
  }, 120000);
});

describe('W-policy: evaluation policy versions and selection through the real registry', () => {
  it('shows the default, creates a version (review then confirm), selects it with the re-evaluation notice, and refuses a stale selection and a reserved id', async () => {
    const x = await world(); const h = host(); mountPolicyPanel(h, x.invoke); await flush();
    expect(q(h, '[data-ft-pol-current="DEFAULT"]').textContent).toMatch(/firsttry-default-risk version/); expect(h.textContent).toMatch(/No policy version of your own/);
    const f = q(h, 'form[data-ft-pol-form]'); (q(f, '#ft-pol-r-TEAM_MANAGED_INDICATIVE') as HTMLInputElement).checked = false; setv(f, '#ft-pol-min', '3'); await submit(f);
    expect(q(f, '[data-ft-confirm]').textContent).toMatch(/Direct-grant threshold 3/); expect(x.calls.filter((c) => c === 'ft_createPolicyVersion_v1')).toHaveLength(0); await confirm(h);
    expect(q(h, '[data-ft-pol-status]').textContent).toMatch(/Version 1 created/); expect(q(h, 'tr[data-ft-pol-version="1"]').textContent).not.toMatch(/TEAM_MANAGED_INDICATIVE/);
    await click(q(h, '[data-ft-pol-use="1"]')); expect(q(h, '[data-ft-confirm]').textContent).toMatch(/never rewritten/); await confirm(h);
    expect(q(h, '[data-ft-pol-status]').textContent).toMatch(/Version 1 selected/); expect(q(h, '[data-ft-pol-current="AUTHORED"]').textContent).toMatch(/version 1/);
    expect((await x.invoke('ft_getEvaluationPolicy_v1', {})).data).toMatchObject({ source: 'AUTHORED', policyVersion: 1 });
    expect((await x.invoke('ft_selectEvaluationPolicy_v1', { policyId: 'firsttry-default-risk', policyVersion: 1, expectedSelection: 0 })).data.status).toBe('REPLAY');   // the identical selection repeated is a replay, never a second selection
    const f2 = q(h, 'form[data-ft-pol-form]'); await submit(f2); await confirm(h); expect(q(h, '[data-ft-pol-status]').textContent).toMatch(/Version 2 created/);
    const stale = await x.invoke('ft_selectEvaluationPolicy_v1', { policyId: 'firsttry-default-risk', policyVersion: 2, expectedSelection: 0 }); expect(stale).toMatchObject({ ok: false, code: 'CONFLICT' });   // acting on a selection that has since changed
    expect((await x.invoke('ft_createPolicyVersion_v1', { policyId: VERIFICATION_POLICY_ID, expectedVersion: 0, rules: [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: {} }] })).ok).toBe(false);
  }, 240000);
  it('input validation stays client side (no call); the UI rule catalogue equals the domain catalogue; a non-administrator gets no form', async () => {
    expect([...UI_RISK_RULE_IDS]).toEqual([...RISK_RULE_IDS]); expect(UI_RISK_RULE_VERSION).toBe(RISK_RULE_VERSION);
    const x = await world(); const h = host(); mountPolicyPanel(h, x.invoke); await flush(); const f = q(h, 'form[data-ft-pol-form]'); const n = x.calls.length;
    for (const r of UI_RISK_RULE_IDS) (q(f, `#ft-pol-r-${r}`) as HTMLInputElement).checked = false; await submit(f); expect(q(f, '[data-ft-pol-error]').textContent).toMatch(/at least one rule/); expect(x.calls.length).toBe(n);
    (q(f, '#ft-pol-r-PUBLIC_PROJECT_ACCESS') as HTMLInputElement).checked = true; setv(f, '#ft-pol-min', '0'); await submit(f); expect(q(f, '[data-ft-pol-error]').textContent).toMatch(/1 to 1000/); expect(x.calls.length).toBe(n);
    x.viewer.probe = 'NOT_ADMIN'; const h2 = host(); mountPolicyPanel(h2, x.invoke); await flush(); expect(h2.querySelector('form')).toBeNull(); expect(q(h2, '[role=alert]').getAttribute('data-ft-state')).toBe('UNAUTHORISED_OR_REFUSED');
  }, 120000);
});

describe('W-records: governance reads that depend on the writes', () => {
  it('empty ledger says none recorded (never an all-clear); after the writes the register, the item record, the history and the control map show what was recorded', async () => {
    const x = await world(); let h = host(); mountEvidencePanel(h, x.invoke); await flush();
    expect(q(h, '[data-ft-register] [data-ft-state="EMPTY"]').textContent).toMatch(/No exception has been recorded/); expect(h.querySelector('li[data-ft-objective="REVIEW_DECISIONS"]')!.getAttribute('data-ft-state')).toBe('NO_EVIDENCE');
    await chain(x, 'EXCEPTION'); h = host(); mountEvidencePanel(h, x.invoke); await flush();
    const row = q(h, `tr[data-ft-register-item="${x.id}"]`); expect(row.getAttribute('data-ft-state')).toBe('ACTIVE'); expect(row.textContent).toMatch(/Established/);
    await click(q(h, `[data-ft-open-record="${x.id}"]`)); const out = q(h, '[data-ft-lookup-out]'); expect(out.querySelector('[data-ft-state="READY"]')).not.toBeNull(); expect(out.textContent).toMatch(/Risk accepted \(exception in force\)/);
    expect(out.querySelectorAll('table[aria-label="Record history"] tbody tr')).toHaveLength(3); expect(out.textContent).toMatch(/Justification text is internal/); expect(out.textContent).not.toMatch(/Documented business need|Time-boxed exception while/);
    expect(h.querySelector('li[data-ft-objective="REVIEW_DECISIONS"]')!.getAttribute('data-ft-state')).toBe('EVIDENCE_PRESENT'); expect(q(h, '[data-ft-controlmap-statement]').textContent).toMatch(/not a certification/);
  }, 240000);
  it('lookup validates the id, shows an unknown item as a refusal (not an empty record); a lapsed licence still reads the register and the stored control map (reads of stored evidence are free); a non-administrator gets no data', async () => {
    const x = await world(); await chain(x, 'EXCEPTION'); const h = host(); const p = mountEvidencePanel(h, x.invoke); await flush(); const n = x.calls.length;
    setv(h, '#ft-evd-item', 'nope'); await submit(q(h, 'form[data-ft-lookup-form]')); expect(q(h, '[data-ft-lookup-error]').textContent).toMatch(/rvw_/); expect(x.calls.length).toBe(n);
    await p.lookup('rvw_' + '0'.repeat(32)); expect(q(h, '[data-ft-lookup-out] [role=alert]')).toBeTruthy(); expect(q(h, '[data-ft-lookup-out]').querySelector('table')).toBeNull();
    x.viewer.license = LICENSE.expired; const h2 = host(); mountEvidencePanel(h2, x.invoke); await flush(); expect(h2.querySelector(`tr[data-ft-register-item="${x.id}"]`)).not.toBeNull(); expect(q(h2, '[data-ft-controlmap] [data-ft-controlmap-statement]').textContent).toMatch(/not a certification/);
    x.viewer.license = LICENSE.active; x.viewer.probe = 'NOT_ADMIN'; x.viewer.name = 'nobody'; const h3 = host(); mountEvidencePanel(h3, x.invoke); await flush(); expect(h3.textContent).not.toMatch(/FINDING|PUBLIC_PROJECT_ACCESS|rvw_[0-9a-f]{32}/); expect(h3.querySelectorAll('[role=alert]').length).toBeGreaterThanOrEqual(2);
  }, 240000);
});

describe('mount point', () => {
  it('mountGovernanceAdmin mounts the four sections and one failing section never blocks the others', async () => {
    const x = await world(); const h = host(); mountGovernanceAdmin(h, x.invoke); await flush();
    for (const id of ['ft-roles-mount', 'ft-remediation-plans-mount', 'ft-eval-policy-mount', 'ft-governance-records-mount']) expect(h.querySelector(`#${id}`), id).not.toBeNull();
    const broken = async (k: string, p: Record<string, unknown>) => { if (k === 'ft_listRoles_v1') throw new Error('boom'); return x.invoke(k, p); };
    const h2 = host(); mountGovernanceAdmin(h2, broken); await flush(); expect(q(h2, '#ft-roles-mount [data-ft-state="ERROR"]')).toBeTruthy(); expect(h2.querySelector('#ft-eval-policy-mount [data-ft-state="READY"]')).not.toBeNull();
  }, 120000);
});
