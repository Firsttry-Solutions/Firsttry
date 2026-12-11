// @vitest-environment jsdom
/** R76f: the customer-visible health block of the monitoring panel (render only, text never markup, every state has a label; STALE is a visible state). */
import { describe, it, expect } from 'vitest';
import { renderMonitoringSwitches } from '../../../../src/gadget-ui/src/components/MonitoringSwitchesPanel';
import { monitoringView } from '../../../../src/infra/enterprise/pumpStatus';
import { DEFAULT_FLAGS } from '../../../../src/domain/enterprise/collection/controlFlags';
import { buildMonitoringHealth, MONITORING_HEALTH_STATES, LICENCE_UNKNOWN_CODE } from '../../../../src/domain/enterprise/collection/monitoringHealth';

const NOW = Date.UTC(2026, 12 - 1, 8);
const view = (health: unknown) => ({ ...monitoringView(DEFAULT_FLAGS, { v: 1, updatedAtUtc: new Date(0).toISOString(), deferred: [], steps: {} }), health });
const base = { nowMs: NOW, scheduleEnabled: true, collectionEnabled: true, everOptedIn: true, licence: 'ENTITLED' as const, scheduler: { state: 'OK', lastSuccessAtUtc: '2026-12-08T00:00:00.000Z', nextExpectedSlotUtc: '2026-12-09T00:00:00Z', consecutiveFailures: 0 }, evidenceStale: false, conditions: [] };
describe('monitoring health block', () => {
  it('renders state, last success, blockage reason, next action and unresolved conditions (STALE included)', () => {
    const h = buildMonitoringHealth({ ...base, evidenceStale: true, conditions: [{ step: 'L.licenceContext', code: LICENCE_UNKNOWN_CODE, count: 4, firstSeenUtc: '2026-12-01T00:00:00.000Z', lastSeenUtc: '2026-12-05T00:00:00.000Z', essential: false }] });
    const stale = buildMonitoringHealth({ ...base, evidenceStale: true });
    const r = renderMonitoringSwitches(view(stale), { onChange: () => undefined })!; const box = r.root.querySelector('[data-ft-mon-health]')!;
    expect(box.getAttribute('data-ft-mon-health')).toBe('STALE'); expect(box.textContent).toMatch(/Needs attention: results are stale/); expect(r.root.querySelector('[data-ft-mon-blockage]')!.textContent).toMatch(/older than its freshness rule/);
    expect(box.textContent).toMatch(/Last successful collection: 2026-12-08/); expect(r.root.querySelector('[data-ft-mon-next]')!.textContent).toMatch(/Next action:/);
    const u = renderMonitoringSwitches(view(h), { onChange: () => undefined })!;
    expect(u.root.querySelector('[data-ft-mon-health]')!.getAttribute('data-ft-mon-health')).toBe('LICENCE_UNAVAILABLE');
    expect(u.root.querySelector('[data-ft-mon-conditions]')!.textContent).toMatch(/LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT; first seen 2026-12-01.*last seen 2026-12-05.*recorded 4 time/);
  });
  it('every state renders a label (no "Unknown" fallback) and only HEALTHY reads as Healthy', () => {
    for (const s of MONITORING_HEALTH_STATES) {
      const r = renderMonitoringSwitches(view({ state: s, healthy: s === 'HEALTHY', lastSuccessfulCollectionAtUtc: null, nextExpectedSlotUtc: null, blockageCode: null, blockageReason: null, nextAction: 'x', conditions: [] }), { onChange: () => undefined })!;
      const t = r.root.querySelector('[data-ft-mon-health]')!.textContent!; expect(t, s).not.toMatch(/Unknown/); expect(/Status: Healthy|status: Healthy/.test(t), s).toBe(s === 'HEALTHY');
    }
  });
  it('hostile text is rendered as text; a malformed health block is ignored; an older server answer without health still renders', () => {
    const r = renderMonitoringSwitches(view({ state: 'FAILING', healthy: false, lastSuccessfulCollectionAtUtc: '<img src=x onerror=alert(1)>', nextExpectedSlotUtc: null, blockageCode: null, blockageReason: '<script>x</script>', nextAction: '<b>do</b>', conditions: [] }), { onChange: () => undefined })!;
    expect(r.root.querySelector('img,script,b')).toBeNull();
    expect(renderMonitoringSwitches(view({ state: 5 }), { onChange: () => undefined })!.root.querySelector('[data-ft-mon-health]')).toBeNull();
    const { health: _h, ...old } = view(null) as any; expect(renderMonitoringSwitches(old, { onChange: () => undefined })).not.toBeNull();
  });
});
