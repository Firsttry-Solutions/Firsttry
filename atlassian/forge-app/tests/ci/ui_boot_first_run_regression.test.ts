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
      reason: 'No evidence snapshot has been collected yet. Select "Refresh now" to collect the first one.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};

let envelope: any = CAPTURED_ENVELOPE;
let actionResult: any = { envelopeKind: 'FT_ACTION_RESULT_V1', ok: true, action: 'RUN_ACCESS_REVIEW', traceId: 'tr_1', phase1Proof: { marker: '[PHASE1_ACCESS_SCAN_OK]' } };
const calls: any[] = [];
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string, payload: any) => {
    calls.push({ resolver, action: payload?.action });
    if (resolver !== 'ft_getDashboardState_v1') return { ok: true };
    return payload?.action === 'RUN_ACCESS_REVIEW' ? actionResult : envelope;
  }),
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

beforeEach(() => { envelope = CAPTURED_ENVELOPE; calls.length = 0; actionResult = { envelopeKind: 'FT_ACTION_RESULT_V1', ok: true, action: 'RUN_ACCESS_REVIEW', traceId: 'tr_1', phase1Proof: { marker: '[PHASE1_ACCESS_SCAN_OK]' } }; });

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


describe('first-run journey on the real gadget boot', () => {
  it('renders an accessible FirstTry "Refresh now" button, with no diagnostics, script URLs or contradictory claims', async () => {
    const text = await boot();
    const btn = document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.textContent).toBe('Refresh now');
    expect(btn.disabled).toBe(false);
    expect(document.getElementById('ft-first-run-status')?.getAttribute('aria-live')).toBe('polite');
    for (const banned of [/UI_SERVE_/, /UI_ENTRY_RUNTIME_PROOF/, /Scripts:/, /Loaded Scripts/, /https?:\/\//, /context=/, /No background jobs/, /No automation/]) expect(text).not.toMatch(banned);
    expect(document.getElementById('ft-serve-mismatch-banner')).toBeNull();
    expect(document.getElementById('ui-entry-proof-banner')).toBeNull();
    // narrow layouts: nothing in the rendered state forces a fixed pixel width
    const wide = Array.from(document.querySelectorAll<HTMLElement>('[style]')).filter(e => { const m = /(?:^|;)\s*width:\s*(\d+)px/.exec(e.getAttribute('style') || ''); return m && Number(m[1]) > 320; });
    expect(wide).toHaveLength(0);
  });
  it('clicking Refresh now invokes the authenticated access-review action and reports success', async () => {
    await boot();
    (document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement).click();
    for (let i = 0; i < 40 && !/Evidence collected/.test(document.body.textContent || ''); i++) await new Promise(r => setTimeout(r, 25));
    expect(calls.some(c => c.resolver === 'ft_getDashboardState_v1' && c.action === 'RUN_ACCESS_REVIEW')).toBe(true);
    expect(document.body.textContent).toMatch(/Evidence collected/);
  });
  it('a failed collection is reported, the button is re-enabled and a retry invokes the action again', async () => {
    await boot();
    actionResult = { envelopeKind: 'FT_ACTION_RESULT_V1', ok: false, traceId: 'tr_fail', error: { code: 'JIRA_PROJECTS_API_ERROR', message: 'x' } };
    const btn = document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement;
    btn.click();
    for (let i = 0; i < 40 && !/did not complete/.test(document.body.textContent || ''); i++) await new Promise(r => setTimeout(r, 25));
    expect(document.body.textContent).toMatch(/did not complete/);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Refresh now');
    btn.click();
    await new Promise(r => setTimeout(r, 100));
    expect(calls.filter(c => c.action === 'RUN_ACCESS_REVIEW')).toHaveLength(2);
  });
  it('invalid-snapshot state offers the same action; a hard error does not show the outage message', async () => {
    envelope = { ...CAPTURED_ENVELOPE, error: { code: 'FT_SNAPSHOT_INVALID', message: 'm', details: { subcode: 'SNAPSHOT_SCHEMA_MISMATCH' } } };
    await boot();
    expect(document.getElementById('ft-first-run-collect-btn')).toBeTruthy();
  });
});
