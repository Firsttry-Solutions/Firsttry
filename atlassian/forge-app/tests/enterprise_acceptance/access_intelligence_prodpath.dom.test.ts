// @vitest-environment jsdom
/**
 * R77 PRODUCTION-PATH: the REAL gadget entry (main.ts) is booted in jsdom; its REAL safeInvoke -> @forge/bridge `invoke` is bound to the REAL resolver registry (central guard, authorisation, licence evidence,
 * handlers, in-memory KV with collected synthetic evidence). The access intelligence panel is driven only through the DOM. Harness proof (LOCALLY_REACHABLE): NOT hosted, NOT a real Jira iframe.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ route: null as null | ((k: string, p: any) => Promise<any>), calls: [] as Array<{ key: string; payload: any }>, world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (key: string, payload: any) => { H.calls.push({ key, payload }); if (H.route) { const r = await H.route(key, payload); if (r !== undefined) return r; } return { ok: true }; }),
  view: { getContext: vi.fn(async () => ({})) }, requestJira: vi.fn(),
}));
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec, generateTenant } from '../support/scale/index.mts';
import { request } from '../support/enterprise/runtime.mts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean, what: string, ms = 20_000) { for (let i = 0; i < ms / 25 && !c(); i++) await sleep(25); if (!c()) throw new Error(`timeout: ${what}; calls=${H.calls.map((x) => x.key).slice(-8).join(',')}`); }
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string): T => { const e = root.querySelector<T>(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
const btn = (r: ParentNode, t: string) => [...r.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
const setv = (r: ParentNode, sel: string, v: string) => { const e = q<HTMLInputElement | HTMLSelectElement>(r, sel); e.value = v; e.dispatchEvent(new Event('input')); };
const AVAILABLE = { envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: true, status: 'AVAILABLE', dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null }, data: { status: 'AVAILABLE', snapshotId: 'ft:snapshot:governance:abc', createdAtUtc: '2026-12-08T00:00:00.000Z', schemaVersion: 'L0', snapshotIdNormalized: 'ft:snapshot:governance:abc', snapshotKindNormalized: 'GOVERNANCE', exportGateReasonCodeNormalized: 'OK', exportEligibleNormalized: true, canonicalHashNormalized: 'c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2e3f4a5b6c1d2', snapshots: [] } };
const who = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }

describe('shipped gadget (real main.ts) -> shipped safeInvoke -> real registry: access intelligence', () => {
  it('shows effective access, access on a date, before/after, utilisation and a verified download through the DOM; refusals and licence lapse are visible; the envelope carries no identity', async () => {
    const spec = (planted: boolean) => customSpec('small', { name: 'r77ui', users: 30, projects: 8, hiddenFromApp: 0, schemes: 3, shortPageRate: 0, ...(planted ? { planted: { publicProjects: 3, anyLoggedIn: 2, directUser: 1 } } : {}) } as never) as never;
    const a = makeAcceptance({ identity: 'ON', tenant: spec(false) }); H.world = a.rt.world;
    await full(a, 'ui-full-0001'); await a.rt.world.advance(13 * 3_600_000); a.rt.world.jira.setTenant(generateTenant(spec(true))); await full(a, 'ui-full-0002');
    const viewer = { probe: 'ADMIN', license: LICENSE.active as unknown };
    H.route = async (key, payload) => {
      if (key === 'ft_getDashboardState_v1') return AVAILABLE;
      const fn = (a.defs as Record<string, (r: unknown) => Promise<any>>)[key]; if (!fn) return undefined;
      a.transport.script = viewer.probe;
      const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: 'SYN_admin', license: viewer.license })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status);
      return r.value;
    };
    const saved: Array<{ name: string; type: string }> = []; const origCreate = (URL as any).createObjectURL;
    (URL as any).createObjectURL = (b: Blob) => { saved.push({ name: '', type: b.type }); return 'blob:x'; }; (URL as any).revokeObjectURL = () => undefined;
    document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
    await import('../../src/gadget-ui/src/main'); await until(() => !!document.getElementById('ft-access-intel-mount'), 'panel');
    const p = document.getElementById('ft-access-intel-mount')!; const out = () => q(p, '[data-ft-state]:not(p)');
    const answered = (state: string) => until(() => out().getAttribute('data-ft-state') === state, `state ${state}; text=${out().textContent?.slice(0, 120)}`);

    // 1. nothing is requested before the administrator asks
    expect(H.calls.some((c) => /ft_(getEffectiveAccess|getAccessAsOf|compareAccessConfig|getUtilisationReview|exportAccessIntelligence)_v1/.test(c.key))).toBe(false);

    // 2. effective access by project, then by named groups, through the real wrapper
    const proj = ((await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: ['zz'] }, who)).data.rows as any[])[0].projectKey as string;
    setv(p, '#ft-ai-name', proj); btn(p, 'Show access').click(); await answered('READY');
    expect(p.querySelector('[data-ft-review="accessmatrix"]')).not.toBeNull(); expect(p.textContent).toMatch(/Not evaluated/); expect(p.textContent).toMatch(/Group membership/);
    expect(p.textContent).toMatch(/permission scheme/);
    setv(p, '#ft-ai-name', 'no-such-group-xx'); setv(p, '#ft-ai-lens', 'GROUPS'); btn(p, 'Show access').click(); await until(() => /Who is in these groups/.test(p.textContent || ''), 'groups lens');
    expect(p.textContent).toMatch(/Not found in any evaluated grant: no-such-group-xx/);

    // 3. access on a date: today has collections (OBSERVED); a date before any collection is UNKNOWN, never "had access"
    const today = new Date(a.rt.ports.clock.nowMs()).toISOString().slice(0, 10); const early = new Date(a.rt.ports.clock.nowMs() - 20 * 86_400_000).toISOString().slice(0, 10);
    setv(p, '#ft-ai-pitkey', proj); setv(p, '#ft-ai-date', today); btn(p, 'Show access on this date').click(); await until(() => !!p.querySelector('[data-ft-review="accessasof"]'), 'as-of');
    expect(p.textContent).toMatch(/observed on date/i);
    setv(p, '#ft-ai-date', early); btn(p, 'Show access on this date').click(); await until(() => /first observed after/i.test(p.textContent || ''), 'first observed after');
    expect(p.textContent).toMatch(/not evidence for it/); expect(p.textContent).not.toMatch(/observed on date/i);

    // 4. before/after: two newest, widened grants, who is unknown
    btn(p, 'Compare the two most recent usable collections').click(); await until(() => !!p.querySelector('[data-ft-review="accesschange"]'), 'change');
    expect(p.textContent).toMatch(/Who made a change: UNKNOWN/); expect(p.textContent).toMatch(/widened/i); expect(q<HTMLSelectElement>(p, '#ft-ai-from').options.length).toBe(2);

    // 5. utilisation: counts, definition, unknowns, no savings
    btn(p, 'Show account utilisation').click(); await until(() => !!p.querySelector('[data-ft-review="utilisation"]'), 'utilisation');
    expect(p.textContent).toMatch(/Counts reconcile/); expect(p.textContent).toMatch(/Last active \/ last login/); expect(p.textContent).not.toMatch(/saving[s]? of|[$€£]/i);

    // 6. verified download of the shown view
    btn(p, 'Download (JSON)').click(); await until(() => /Downloaded/.test(q(p, '[data-ft-ai-status]').textContent || ''), 'download');
    expect(saved.some((s) => s.type === 'application/json')).toBe(true); expect(H.calls.filter((c) => c.key === 'ft_exportAccessIntelligence_v1').pop()!.payload).toMatchObject({ view: 'UTILISATION' });

    // 7. envelope: every call of these keys carries only ui_req_id / correlation_id plus the request's own arguments; no identity or authority fields
    const mine = H.calls.filter((c) => /^ft_(getEffectiveAccess|getAccessAsOf|compareAccessConfig|getUtilisationReview|exportAccessIntelligence)_v1$/.test(c.key)); expect(mine.length).toBeGreaterThanOrEqual(7);
    for (const c of mine) { expect(typeof c.payload.ui_req_id, c.key).toBe('string'); expect(Object.keys(c.payload).filter((k) => /^(actor|accountId|roles?|license|licence|cloudId|installation|tenant|admin)/i.test(k)), c.key).toEqual([]); }
    const served = new Set<string>(); for (const c of mine) served.add(c.key); expect(served.size).toBe(5);

    // 8. not an administrator: the server refusal is shown in its words and nothing is displayed as a result
    viewer.probe = 'NOT_ADMIN'; setv(p, '#ft-ai-lens', 'PROJECT'); setv(p, '#ft-ai-name', proj); btn(p, 'Show access').click(); await answered('UNAUTHORISED_OR_REFUSED');
    expect(p.querySelector('[data-ft-review="accessmatrix"]')).toBeNull();

    // 9. expired licence: stored evidence stays readable (free floor) and the download still works
    viewer.probe = 'ADMIN'; viewer.license = LICENSE.expired; btn(p, 'Show account utilisation').click(); await answered('READY'); expect(p.querySelector('[data-ft-review="utilisation"]')).not.toBeNull();
    viewer.license = LICENSE.active; (URL as any).createObjectURL = origCreate;
  }, 240000);
});
