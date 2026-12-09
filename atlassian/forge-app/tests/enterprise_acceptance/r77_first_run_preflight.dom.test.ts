// @vitest-environment jsdom
/**
 * R77 D1 (XP18/P01): PRODUCTION-PATH DOM test of the first-run preflight on the new-installation screen. The REAL gadget entry (main.ts) is booted in jsdom with the first-run (no evidence yet) dashboard
 * state; its REAL safeInvoke calls @forge/bridge `invoke`, bound here to the REAL resolver registry (central guard, authorisation, handlers). Harness proof (LOCALLY_REACHABLE / CI_PROVEN): NOT hosted.
 * Measured: clicks from opening the page to starting the first evidence collection (MEASURED_LOCAL), and Jira calls added by the preflight (0).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
const H = vi.hoisted(() => ({ route: null as null | ((k: string, p: any) => Promise<any>), calls: [] as Array<{ key: string; payload: any }>, world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (key: string, payload: any) => { H.calls.push({ key, payload }); if (H.route) { const r = await H.route(key, payload); if (r !== undefined) return r; } return { ok: true }; }),
  view: { getContext: vi.fn(async () => ({})) }, requestJira: vi.fn(),
}));
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { request } from '../support/enterprise/runtime.mts';
import { registerEnterpriseModules } from '../../src/resolvers/enterprise/registry';
import { renderCollectionPreflight, renderPreflightState } from '../../src/gadget-ui/src/components/CollectionPreflightPanel';
import { classifyPreflightAnswer } from '../../src/gadget-ui/src/preflightLoad';
import { buildPreflight } from '../../src/domain/enterprise/collection/preflight';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean, what: string, ms = 20_000) { for (let i = 0; i < ms / 25 && !c(); i++) await sleep(25); if (!c()) throw new Error(`timeout: ${what}; body=${document.body.textContent?.slice(0, 200)}`); }
const FIRST_RUN = { envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE', error: { code: 'FT_SNAPSHOT_INVALID', message: 'x', details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING', reason: 'No evidence snapshot has been collected yet.' } } }, dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null } };
const mount = () => document.getElementById('ft-first-run-preflight-mount');

async function boot(opts: { probe: string; license?: unknown; override?: (k: string) => any }) {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r77d1', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world;
  const extra: Record<string, (r: unknown) => Promise<any>> = {};
  for (const m of a.modules) { const mine: Record<string, (r: unknown) => Promise<any>> = {}; try { registerEnterpriseModules({ define: (k: string, f: any) => { mine[k] = f; } }, [m], a.deps); } catch { continue; } for (const [k, f] of Object.entries(mine)) if (!extra[k]) extra[k] = f; }
  H.calls.length = 0;
  H.route = async (key, payload) => {
    if (key === 'ft_getDashboardState_v1') return FIRST_RUN;
    const o = opts.override?.(key); if (o !== undefined) { const v = typeof o === 'function' ? await o() : o; if (v !== undefined) return v; }
    const fn = extra[key]; if (!fn) return undefined;
    a.transport.script = opts.probe;
    const r = await a.rt.world.runUi(() => fn(request({ payload, accountId: 'SYN_admin', license: opts.license ?? LICENSE.active })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status);
    return r.value;
  };
  document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules(); await import('../../src/gadget-ui/src/main');
  return a;
}
beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('R77 D1 first-run preflight on the new-installation screen (real main.ts, real safeInvoke, real registry)', () => {
  it('administrator: disclosure, five kinds all NOT KNOWN before a collection, no Jira call added, ONE click to start the first collection', async () => {
    const a = await boot({ probe: 'ADMIN' });
    await until(() => !!mount()?.querySelector('[data-ft-disclosure]'), 'preflight rendered');
    const m = mount()!; const text = m.textContent ?? '';
    for (const s of ['read:jira-user', 'read:jira-work', 'storage:app', 'does not create, change or delete anything in Jira', 'does not verify that every project on a site was read']) expect(text, s).toContain(s);
    expect(text).not.toMatch(/\bnever (reads|stores|writes)\b/i);           // wording stays truthful: the app does write its own saved evidence (storage:app)
    const rows = [...m.querySelectorAll('li[data-ft-dataset]')]; expect(rows.map((r) => r.getAttribute('data-ft-dataset'))).toEqual(['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes']);
    for (const r of rows) { expect(r.getAttribute('data-ft-readability')).toBe('UNKNOWN'); expect(r.textContent).toMatch(/^\? Not known: /); }
    expect(m.querySelector('[role="status"][aria-live="polite"]')).toBeTruthy(); expect(m.querySelector('section')!.getAttribute('aria-labelledby')).toBe('ft-pf-title');
    // the preflight added no Jira call
    expect(a.rt.world.meter.jira.calls).toBe(0);
    // MEASURED_LOCAL: clicks to start the first evidence collection = 1 ("Refresh now"); the preflight and disclosure need none
    const btn = document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement; expect(btn).toBeTruthy();
    expect(m.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING, 'disclosure is shown before the button').toBeTruthy();
    let clicks = 0; H.calls.length = 0; btn.click(); clicks++;
    await until(() => H.calls.some((c) => c.key === 'ft_getDashboardState_v1' && c.payload?.action === 'RUN_ACCESS_REVIEW'), 'collection start');
    process.stdout.write(`\n[R77_D1_MEASURE] clicksToStartFirstEvidence=${clicks} preflightJiraCalls=0\n`);
    expect(clicks).toBe(1);
  }, 60000);

  it('non-administrator: an explicit UNAUTHORISED state, no checks and no disclosure of licence or datasets', async () => {
    await boot({ probe: 'NOT_ADMIN' });
    await until(() => mount()?.querySelector('[data-ft-preflight-state]')?.getAttribute('data-ft-preflight-state') === 'UNAUTHORISED', 'unauthorised rendered');
    const s = mount()!.querySelector('[data-ft-preflight-state]')!; expect(s.getAttribute('data-ft-preflight-state')).toBe('UNAUTHORISED'); expect(s.textContent).toMatch(/Ask a Jira administrator/);
    expect(mount()!.querySelector('li')).toBeNull(); expect(mount()!.querySelector('button')).toBeNull();
  }, 60000);

  it('licence lapsed (free floor): the preflight still renders and does not say collection is blocked', async () => {
    await boot({ probe: 'ADMIN', license: LICENSE.expired });
    await until(() => !!mount()?.querySelector('[data-ft-disclosure]'), 'rendered');
    expect(mount()!.textContent).toMatch(/Nothing blocks starting a collection/); expect(mount()!.querySelector('li[data-ft-state="ACTION_REQUIRED"]')).toBeNull();
  }, 60000);

  it('LOADING is announced first; an unavailable or malformed answer is an explicit UNAVAILABLE alert with a keyboard-reachable retry that works', async () => {
    let release: (v: unknown) => void = () => {}; let n = 0;
    await boot({ probe: 'ADMIN', override: (k) => (k === 'ft_getCollectionPreflight_v1' ? () => { n++; return n === 1 ? new Promise((r) => { release = r; }) : n === 2 ? { ok: true, data: { canStart: 'yes', checks: [] } } : undefined; } : undefined) });
    await until(() => mount()?.querySelector('[data-ft-preflight-state]')?.getAttribute('data-ft-preflight-state') === 'LOADING', 'loading');
    expect(mount()!.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('polite');
    release({ ok: false, status: 'ERROR' });
    await until(() => mount()?.querySelector('[data-ft-preflight-state]')?.getAttribute('data-ft-preflight-state') === 'UNAVAILABLE', 'unavailable');
    const alert = mount()!.querySelector('[role="alert"]')!; expect(alert.getAttribute('aria-live')).toBe('assertive'); expect(mount()!.textContent).toMatch(/Nothing was assumed/);
    const retry = mount()!.querySelector('button') as HTMLButtonElement; expect(retry.type).toBe('button'); expect(retry.tabIndex).toBe(0); retry.click();
    await until(() => n >= 2 && mount()?.querySelector('[data-ft-preflight-state]')?.getAttribute('data-ft-preflight-state') === 'UNAVAILABLE' && !!mount()!.querySelector('button'), 'malformed second answer is UNAVAILABLE');
    (mount()!.querySelector('button') as HTMLButtonElement).click();   // third answer is the real one
    await until(() => !!mount()?.querySelector('[data-ft-disclosure]'), 'real result after retry');
  }, 60000);
});

describe('R77 D1 panel and classifier hostile cases (render only)', () => {
  const base = buildPreflight({ adminVerified: true, entitlement: 'LICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false, datasets: [
    { kind: 'accounts', state: 'COMPLETE', freshness: 'FRESH', reason: null }, { kind: 'projects', state: 'PARTIAL', freshness: 'STALE', reason: null }, { kind: 'projectRoles', state: 'FAILED', freshness: 'FRESH', reason: 'X' }, { kind: 'permissionSchemes', state: 'BOGUS', freshness: 'FRESH', reason: null }] });
  it('maps READABLE / PARTLY_READABLE / NOT_READABLE / UNKNOWN (a malformed row and a missing kind are UNKNOWN, never READABLE) with a stale warning', () => {
    const by = Object.fromEntries(base.datasets.map((d) => [d.kind, d])); expect(base.datasets.length).toBe(5);
    expect(by.accounts.readability).toBe('READABLE'); expect(by.projects).toMatchObject({ readability: 'PARTLY_READABLE', stale: true }); expect(by.projects.detail).toMatch(/collect again/);
    expect(by.projectRoles.readability).toBe('NOT_READABLE'); expect(by.permissionSchemes.readability).toBe('UNKNOWN'); expect(by.projectSchemeMapping.readability).toBe('UNKNOWN');
    for (const bad of [null, undefined, 'x', 5, [null, 7, 'x'], [{ kind: 'accounts', state: 'COMPLETE' }].map(() => ({ kind: { toString() { return 'accounts'; } }, state: 'COMPLETE' }))]) expect(buildPreflight({ ...{ adminVerified: true, entitlement: 'LICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false }, datasets: bad as never }).datasets.every((d) => d.readability === 'UNKNOWN')).toBe(true);
  });
  it('hostile text is set as text; a malformed disclosure or dataset list is replaced by an explicit sentence, never rendered half-way', () => {
    const v = JSON.parse(JSON.stringify(base)); v.datasets[0].label = '<img src=x onerror=alert(1)>'; v.disclosure.reads[0] = '<script>alert(1)</script>';
    const n = renderCollectionPreflight(v)!; document.body.appendChild(n); expect(n.querySelector('img')).toBeNull(); expect(n.querySelector('script')).toBeNull(); expect(n.textContent).toContain('<img src=x onerror=alert(1)>');
    const bad = renderCollectionPreflight({ ...v, datasets: [{ kind: 1 }], disclosure: { reads: 'x' } })!; expect(bad.textContent).toMatch(/could not be shown/); expect(bad.querySelectorAll('li[data-ft-dataset]').length).toBe(0);
    for (const x of [null, {}, { canStart: true, statement: 's', checks: [] }]) expect(renderCollectionPreflight(x)).toBeNull();
  });
  it('classifier: result, refusal for a non-administrator, everything else unavailable', () => {
    expect(classifyPreflightAnswer({ ok: true, data: {} })).toBe('RESULT'); expect(classifyPreflightAnswer({ ok: true })).toBe('UNAVAILABLE'); expect(classifyPreflightAnswer({ ok: false, debugCode: 'NOT_ADMINISTRATOR' })).toBe('UNAUTHORISED');
    for (const x of [null, undefined, 'x', 3, {}, { ok: false, status: 'ERROR' }]) expect(classifyPreflightAnswer(x)).toBe('UNAVAILABLE');
    expect(renderPreflightState('LOADING').getAttribute('data-ft-preflight-state')).toBe('LOADING');
  });
});
