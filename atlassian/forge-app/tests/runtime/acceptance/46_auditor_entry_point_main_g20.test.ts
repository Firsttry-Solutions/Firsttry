// @vitest-environment jsdom
/**
 * G20 entry point end to end (LOCAL_PROVEN; simulated platform, NOT hosted): the REAL gadget bundle entry (src/gadget-ui/src/main.ts, real bridge-ready check, real safeInvoke) booted as a
 * jira:globalPage module of the non-production variant, with every enterprise resolver call served by the REAL resolver registry as a NON-ADMINISTRATOR. The legacy administrator dashboard call is
 * answered as refused. Observed in the DOM: with a grant the auditor workspace appears without any dashboard call; without a grant, after expiry and after revocation nothing is shown. The same bundle
 * booted as a shipped module (dashboard gadget / admin page context) never shows the auditor page (the shipped path is unchanged).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ call: null as null | ((key: string, payload: Record<string, unknown>) => Promise<unknown>), ctx: {} as unknown, invoked: [] as string[], pending: new Set<Promise<unknown>>(), delayMs: 0 }));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn((key: string, payload: Record<string, unknown>) => {
    const p = (async () => {
      if (h.delayMs > 0) await new Promise((r) => setTimeout(r, h.delayMs));
      h.invoked.push(key);
      if (key === 'ft_getDashboardState_v1') return { envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'HARD_ERROR', error: { code: 'FORBIDDEN', message: 'Administrator access is required.' } };
      return h.call ? h.call(key, payload) : { ok: false };
    })();
    h.pending.add(p); void p.then(() => h.pending.delete(p), () => h.pending.delete(p)); return p;
  }),
  view: { getContext: vi.fn(async () => h.ctx), theme: { enable: vi.fn(async () => undefined) } },
  requestJira: vi.fn(),
}));

import { world } from '../../support/runtime/governanceWorld.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const GLOBAL_PAGE = { moduleKey: 'firsttry-auditor-page', extension: { type: 'jira:globalPage' } };
const SHIPPED_PAGE = { moduleKey: 'firsttry-evidence-admin-page', extension: { type: 'jira:adminPage' } };
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
const SEL = '[data-ft-auditor-workspace]';

async function setup() {
  const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const as = async (admin: boolean, accountId: string, key: string, payload: Record<string, unknown> = {}) => { a.transport.script = admin ? 'ADMIN' : 'NOT_ADMIN'; try { return await a.call(key, payload, { accountId } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (over: Record<string, unknown> = {}) => as(true, 'SYN_admin', 'ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  return { a, now, as, grant };
}
/** Boots the real entry as `who` in `ctx`; resolves when every resolver call the page made has completed and the UI has rendered its continuation (observed, not guessed). */
async function boot(s: Awaited<ReturnType<typeof setup>>, who: string, ctx: unknown, admin = false) {
  h.ctx = ctx; h.invoked.length = 0; h.call = (key, payload) => s.as(admin, who, key, payload);
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<p id="ft-boot-loading">Loading evidence status…</p><div id="root"></div>';
  await import('../../../src/gadget-ui/src/main');
  await settle();
}
async function settle() {
  let quiet = 0;
  for (let i = 0; i < 3000 && quiet < 8; i++) { if (h.pending.size > 0) { await Promise.allSettled([...h.pending]); quiet = 0; } else quiet++; await tick(); }
  if (h.pending.size > 0) throw new Error('UI did not settle');
}
beforeEach(() => { h.invoked.length = 0; h.pending.clear(); });

describe.each([0, 40])('G20 auditor page end to end through the real entry (resolver delay %i ms)', (delay) => {
  beforeEach(() => { h.delayMs = delay; });

  it('a granted non-administrator sees the workspace on the auditor page and the administrator dashboard is never requested', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'] });
    await boot(s, 'SYN_auditor', GLOBAL_PAGE);
    expect(document.querySelector('[data-ft-auditor-entry]')).not.toBeNull(); expect(document.querySelector(SEL)).not.toBeNull();
    expect(h.invoked).not.toContain('ft_getDashboardState_v1');
    expect(document.querySelector('[data-ft-auditor-grants]')).toBeNull();
    expect(document.getElementById('ft-boot-loading')).toBeNull();
    // the granted evidence is returned through the same page
    (document.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]') as HTMLElement).click(); await settle();
    expect(h.invoked).toContain('ft_auditorSnapshots_v1'); expect(document.querySelector('[data-ft-auw-out]')!.childNodes.length).toBeGreaterThan(0);
    expect(document.querySelector('[data-ft-auw-key="ft_auditorAudit_v1"]')).toBeNull();      // ungranted classes are not even offered
  }, 120000);

  it('default-deny: a person without a grant sees the explanatory line and no evidence; no dashboard call', async () => {
    const s = await setup(); await s.grant();
    await boot(s, 'SYN_someone_else', GLOBAL_PAGE);
    expect(document.querySelector('[data-ft-auditor-entry]')).not.toBeNull(); expect(document.querySelector(SEL)).toBeNull(); expect(document.querySelector('[data-ft-auditor-grants]')).toBeNull();
    expect(h.invoked).not.toContain('ft_getDashboardState_v1');
    expect(document.body.textContent).not.toMatch(/SYN_|ag_1/);
  }, 120000);

  it('expired and revoked grants: a fresh page load shows nothing', async () => {
    const s = await setup(); await s.grant({ expiresAtUtc: iso(s.now() + 2 * DAY) });
    await boot(s, 'SYN_auditor', GLOBAL_PAGE); expect(document.querySelector(SEL)).not.toBeNull();
    await s.a.rt.world.advance(3 * DAY);
    await boot(s, 'SYN_auditor', GLOBAL_PAGE); expect(document.querySelector(SEL)).toBeNull();
    const t = await setup(); await t.grant(); await boot(t, 'SYN_auditor', GLOBAL_PAGE); expect(document.querySelector(SEL)).not.toBeNull();
    expect(await t.as(true, 'SYN_admin', 'ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' })).toMatchObject({ ok: true });
    await boot(t, 'SYN_auditor', GLOBAL_PAGE); expect(document.querySelector(SEL)).toBeNull();
  }, 180000);

  it('an administrator on the auditor page sees grant management, not an auditor workspace', async () => {
    const s = await setup(); await s.grant();
    await boot(s, 'SYN_admin', GLOBAL_PAGE, true);
    expect(document.querySelector('[data-ft-auditor-grants]')).not.toBeNull(); expect(document.querySelector(SEL)).toBeNull();
  }, 120000);
});

describe('the shipped modules are unchanged', () => {
  beforeEach(() => { h.delayMs = 0; });
  it.each([['admin page', SHIPPED_PAGE], ['dashboard gadget', { moduleKey: 'governance-dashboard-gadget-v2', extension: { type: 'jira:dashboardGadget' } }], ['no usable context', {}]])('%s: the normal boot runs (dashboard requested) and the auditor entry marker is absent', async (_n, ctx) => {
    const s = await setup(); await s.grant();
    await boot(s, 'SYN_auditor', ctx);
    expect(h.invoked).toContain('ft_getDashboardState_v1'); expect(document.querySelector('[data-ft-auditor-entry]')).toBeNull();
  }, 120000);
  it('documented gap that motivated the dedicated path: on the SHIPPED boot a refused dashboard means the governance sections (and so the auditor workspace) are never mounted for a non-administrator', async () => {
    const s = await setup(); await s.grant();
    await boot(s, 'SYN_auditor', SHIPPED_PAGE);
    expect(document.querySelector(SEL)).toBeNull();
  }, 120000);
});
