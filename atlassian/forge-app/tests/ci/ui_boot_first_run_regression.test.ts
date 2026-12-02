// @vitest-environment jsdom
/**
 * Regression for a live customer-facing failure on the development demo site (2026-12-02):
 * the backend correctly returned the NOT_AVAILABLE / INITIALIZING envelope for a new installation, but the REAL gadget boot
 * (src/gadget-ui/src/main.ts) threw "ECL mount missing" because the governance mount only exists in the AVAILABLE layout, and the
 * generic catch rendered "Service temporarily unavailable. Please refresh this page."
 * This test boots main.ts itself with the bridge returning the exact envelope captured from the failed invocation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const CAPTURED_ENVELOPE = {
  envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE',
  error: { code: 'FT_SNAPSHOT_INVALID', message: 'Dashboard state: FT_SNAPSHOT_INVALID',
    details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING',
      reason: 'No evidence snapshot has been collected yet. Select "Refresh now" to collect the first one, or it will be collected by the next scheduled check.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};

let envelope: any = CAPTURED_ENVELOPE;
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string) => (resolver === 'ft_getDashboardState_v1' ? envelope : { ok: true })),
  view: { getContext: vi.fn(async () => ({})) },
  requestJira: vi.fn(),
}));

async function boot(): Promise<string> {
  vi.resetModules();
  document.head.innerHTML = '';
  document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 25)); if (!/Loading/i.test(document.body.textContent || '') && (document.body.textContent || '').length > 40) break; }
  await new Promise(r => setTimeout(r, 200));
  return (document.body.textContent || '').replace(/\s+/g, ' ');
}

beforeEach(() => { envelope = CAPTURED_ENVELOPE; });

describe('real gadget boot with the captured first-run envelope', () => {
  it('shows the first-run explanation and Refresh now guidance, never the generic outage message', async () => {
    const text = await boot();
    expect(text).not.toMatch(/Service temporarily unavailable/);
    expect(text).toMatch(/Refresh now/);
  });
  it('STALLED and hard-error envelopes also never collapse into the generic outage message', async () => {
    envelope = { ...CAPTURED_ENVELOPE, error: { ...CAPTURED_ENVELOPE.error, details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'STALLED', reason: 'No evidence has been collected for over 24 hours.' } } } };
    expect(await boot()).not.toMatch(/Service temporarily unavailable/);
    envelope = { envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'HARD_ERROR', data: null, error: { code: 'TENANT_CONTEXT_MISSING', message: 'x' } };
    expect(await boot()).not.toMatch(/Service temporarily unavailable/);
  });
});
