// @vitest-environment jsdom
/** HARDEN R76g: the six monitoring-health facts are separate fields; each reaches each of its values; a licence value supplied to one scheduled invocation does not make monitoring healthy; the panel renders all six. */
import { describe, it, expect } from 'vitest';
import { buildMonitoringHealth, LICENCE_UNKNOWN_CODE, type MonitoringHealthInput, type MonitoringHealthDimensions } from '../../../../src/domain/enterprise/collection/monitoringHealth';
import { renderMonitoringSwitches } from '../../../../src/gadget-ui/src/components/MonitoringSwitchesPanel';
import { monitoringView, noteLicenceContext, clearLicenceContext, readPumpStatus, healthConditionsOf } from '../../../../src/infra/enterprise/pumpStatus';
import { DEFAULT_FLAGS } from '../../../../src/domain/enterprise/collection/controlFlags';

const NOW = Date.UTC(2026, 11, 8, 12); const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const OK = { state: 'OK', lastSuccessAtUtc: iso(NOW - 3_600_000), nextExpectedSlotUtc: iso(NOW + DAY), consecutiveFailures: 0 };
const base: MonitoringHealthInput = { nowMs: NOW, scheduleEnabled: true, collectionEnabled: true, everOptedIn: true, licence: 'ENTITLED', scheduler: OK, evidenceStale: false, conditions: [] };
const d = (o: Partial<MonitoringHealthInput>) => buildMonitoringHealth({ ...base, ...o }).dimensions;
const cond = (code: string, step = 'L.licenceContext') => ({ step, code, count: 2, firstSeenUtc: iso(NOW - 5 * DAY), lastSeenUtc: iso(NOW - 3 * DAY), essential: false });

type Row = [keyof MonitoringHealthDimensions, string, Partial<MonitoringHealthInput>];
const ROWS: Row[] = [
  ['licenceAvailability', 'AVAILABLE', {}], ['licenceAvailability', 'AVAILABLE', { licence: 'EXPIRED' }], ['licenceAvailability', 'STALE', { licence: 'STALE' }], ['licenceAvailability', 'UNAVAILABLE', { licence: 'UNAVAILABLE' }], ['licenceAvailability', 'UNAVAILABLE', { licence: 'MALFORMED' }], ['licenceAvailability', 'UNAVAILABLE', { conditions: [cond(LICENCE_UNKNOWN_CODE)] }],
  ['entitlement', 'VALID', {}], ['entitlement', 'NOT_VALID', { licence: 'INACTIVE' }], ['entitlement', 'NOT_VALID', { licence: 'NEVER_LICENSED' }], ['entitlement', 'UNKNOWN', { licence: 'STALE' }], ['entitlement', 'UNKNOWN', { conditions: [cond(LICENCE_UNKNOWN_CODE)] }],
  ['configuration', 'ENABLED', {}], ['configuration', 'DISABLED', { scheduleEnabled: false, scheduler: null }], ['configuration', 'DISABLED', { collectionEnabled: false }], ['configuration', 'NEVER_OPTED_IN', { scheduleEnabled: false, everOptedIn: false, scheduler: null }],
  ['schedulerExecution', 'NOT_APPLICABLE', { scheduleEnabled: false, scheduler: null }], ['schedulerExecution', 'NOT_RUN_YET', { scheduler: { ...OK, state: 'NEVER_RUN', lastSuccessAtUtc: null } }], ['schedulerExecution', 'RUNNING_ON_TIME', {}], ['schedulerExecution', 'FAILING', { scheduler: { ...OK, state: 'BREAKER_OPEN' } }], ['schedulerExecution', 'FAILING', { scheduler: { ...OK, state: 'FAILING', consecutiveFailures: 2 } }], ['schedulerExecution', 'OVERDUE', { scheduler: { ...OK, state: 'OVERDUE' } }], ['schedulerExecution', 'UNKNOWN', { scheduler: null }],
  ['collectionCompletion', 'NONE', { scheduler: { ...OK, state: 'NEVER_RUN', lastSuccessAtUtc: null } }], ['collectionCompletion', 'COMPLETE', {}], ['collectionCompletion', 'PARTIAL', { scheduler: { ...OK, state: 'PARTIAL' } }], ['collectionCompletion', 'UNKNOWN', { scheduler: { ...OK, state: 'OVERDUE' } }],
  ['evidenceFreshness', 'CURRENT', {}], ['evidenceFreshness', 'STALE', { evidenceStale: true }], ['evidenceFreshness', 'STALE', { scheduler: { ...OK, lastSuccessAtUtc: iso(NOW - 9 * DAY) } }], ['evidenceFreshness', 'UNKNOWN', { scheduler: { ...OK, state: 'NEVER_RUN', lastSuccessAtUtc: null } }],
];
describe('each dimension reaches each of its values', () => {
  it.each(ROWS)('%s = %s', (dim, want, over) => { expect(d(over)[dim]).toBe(want); });
  it('no declared value is unreachable (the union of the values per dimension is covered by the rows)', () => { const got: Record<string, Set<string>> = {}; for (const [k, v] of ROWS) (got[k] ??= new Set()).add(v); expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.size]))).toEqual({ licenceAvailability: 3, entitlement: 3, configuration: 3, schedulerExecution: 6, collectionCompletion: 4, evidenceFreshness: 3 }); });
});

describe('a licence value is not health', () => {
  it('a licence seen by the scheduled invocation (condition recovered) with a never-run scheduler is AWAITING_FIRST_RUN: licence available + valid, but nothing ran, nothing collected, freshness unknown', () => {
    const h = buildMonitoringHealth({ ...base, scheduler: { state: 'NEVER_RUN', lastSuccessAtUtc: null, nextExpectedSlotUtc: iso(NOW + DAY), consecutiveFailures: 0 } });
    expect(h.healthy).toBe(false); expect(h.state).toBe('AWAITING_FIRST_RUN');
    expect(h.dimensions).toMatchObject({ licenceAvailability: 'AVAILABLE', entitlement: 'VALID', collectionCompletion: 'NONE', evidenceFreshness: 'UNKNOWN', schedulerExecution: 'NOT_RUN_YET' });
  });
  it('a valid licence with a failing scheduler / partial / stale evidence / overdue is never healthy', () => {
    for (const o of [{ scheduler: { ...OK, state: 'FAILING', consecutiveFailures: 3 } }, { scheduler: { ...OK, state: 'PARTIAL' } }, { evidenceStale: true }, { scheduler: { ...OK, state: 'OVERDUE' } }, { conditions: [cond('HISTORY_RECONCILE_FAILED', 'H.x')] }] as Partial<MonitoringHealthInput>[]) { const h = buildMonitoringHealth({ ...base, ...o }); expect(h.healthy, JSON.stringify(o)).toBe(false); expect(h.dimensions.licenceAvailability).toBe('AVAILABLE'); expect(h.dimensions.entitlement).toBe('VALID'); }
  });
  it('an admin-context ENTITLED licence does not hide an unresolved scheduled-context licence condition; only the recorded recovery clears it, and then the other dimensions still decide', async () => {
    const store = new Map<string, unknown>(); const kv = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: unknown) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } } as never;
    await noteLicenceContext(kv, NOW);
    let st = await readPumpStatus(kv);
    let h = buildMonitoringHealth({ ...base, conditions: healthConditionsOf(st) });
    expect(h.state).toBe('LICENCE_UNAVAILABLE'); expect(h.dimensions).toMatchObject({ licenceAvailability: 'UNAVAILABLE', entitlement: 'UNKNOWN' }); expect(h.conditions).toHaveLength(1);
    expect(await clearLicenceContext(kv, NOW + 1000)).toBe('RECOVERED');
    st = await readPumpStatus(kv); h = buildMonitoringHealth({ ...base, scheduler: { ...OK, state: 'OVERDUE' }, conditions: healthConditionsOf(st) });
    expect(h.conditions).toHaveLength(0); expect(h.state).toBe('OVERDUE'); expect(h.dimensions.licenceAvailability).toBe('AVAILABLE'); expect(h.healthy).toBe(false);
  });
  it('healthy requires ALL six: ENABLED, AVAILABLE, VALID, RUNNING_ON_TIME, COMPLETE, CURRENT (and nothing else is healthy)', () => {
    const h = buildMonitoringHealth(base); expect(h.healthy).toBe(true); expect(h.dimensions).toEqual({ licenceAvailability: 'AVAILABLE', entitlement: 'VALID', configuration: 'ENABLED', schedulerExecution: 'RUNNING_ON_TIME', collectionCompletion: 'COMPLETE', evidenceFreshness: 'CURRENT' });
    for (const [dim, , over] of ROWS) { const x = buildMonitoringHealth({ ...base, ...over }); if (x.healthy) expect(x.dimensions, dim).toEqual(h.dimensions); }
  });
});

describe('the panel renders all six facts, each separately, as text', () => {
  const view = (health: unknown) => ({ ...monitoringView(DEFAULT_FLAGS, { v: 1, updatedAtUtc: new Date(0).toISOString(), deferred: [], steps: {} }), health });
  it('six labelled items with the server values; hostile values are inert text', () => {
    const r = renderMonitoringSwitches(view(buildMonitoringHealth({ ...base, licence: 'STALE', evidenceStale: true })), { onChange: () => undefined })!;
    const items = [...r.root.querySelectorAll('[data-ft-mon-dim]')]; expect(items.map((e) => e.getAttribute('data-ft-mon-dim'))).toEqual(['licenceAvailability', 'entitlement', 'configuration', 'schedulerExecution', 'collectionCompletion', 'evidenceFreshness']);
    expect(items[0].textContent).toBe('Licence information: stale'); expect(items[1].textContent).toBe('Paid licence (needed only for scheduled monitoring; manual collection and export do not need it): unknown'); expect(items[5].textContent).toBe('Evidence freshness: stale');
    const evil = renderMonitoringSwitches(view({ ...buildMonitoringHealth(base), dimensions: { licenceAvailability: '<img src=x onerror=alert(1)>', entitlement: 'VALID', configuration: 'ENABLED', schedulerExecution: 'X', collectionCompletion: 'X', evidenceFreshness: 'X' } }), { onChange: () => undefined })!;
    expect(evil.root.querySelector('img')).toBeNull(); expect(evil.root.querySelector('[data-ft-mon-dim=licenceAvailability]')!.textContent).toBe('Licence information: unknown');
  });
  it('an older server answer without dimensions still renders (no invented values)', () => { const h: any = buildMonitoringHealth(base); delete h.dimensions; const r = renderMonitoringSwitches(view(h), { onChange: () => undefined })!; expect(r.root.querySelector('[data-ft-mon-dimensions]')).toBeNull(); });
});
