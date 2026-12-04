// @vitest-environment jsdom
/**
 * The real gadget (src/gadget-ui/src/main.ts) booted in jsdom against a scripted deletion server. Proves that an administrator can finish a
 * deletion that was interrupted (connection lost, PARTIAL, page reload) through the ordinary UI, without a second destructive confirmation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const FIRST_RUN = {
  envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE',
  error: { code: 'FT_SNAPSHOT_INVALID', message: 'x', details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING', reason: 'No evidence snapshot has been collected yet.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};
/** The scripted server: every deletion call is recorded and answered by the current script. */
const srv = vi.hoisted(() => ({ calls: [] as any[], handler: (_p: any): any => ({ ok: false }) }));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string, payload: any) => {
    if (resolver === 'ft_deleteSnapshots_v1') { srv.calls.push(payload); const r = srv.handler(payload); if (r instanceof Error) throw r; return r; }
    return resolver === 'ft_getDashboardState_v1' ? FIRST_RUN : { ok: true };
  }),
  view: { getContext: vi.fn(async () => ({})) },
  requestJira: vi.fn(),
}));

async function boot() {
  vi.resetModules();
  document.head.innerHTML = '';
  document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 25)); if (document.getElementById('ft-delete-preview-btn')) break; }
  await new Promise((r) => setTimeout(r, 100));
}
const el = (id: string) => document.getElementById(id) as any;
const status = () => (el('ft-delete-status')?.textContent || '').replace(/\s+/g, ' ');
const click = async (id: string) => { el(id).click(); await new Promise((r) => setTimeout(r, 120)); };
const settle = () => new Promise((r) => setTimeout(r, 150));

/** A deletion job that needs `steps` CONTINUE calls to finish; PREVIEW on an open job answers IN_PROGRESS like the real resolver. */
function server(opts: { steps: number; partialOnce?: boolean; failNetworkAt?: number[] }) {
  let job = false, remaining = opts.steps, partialDone = false, continues = 0;
  srv.handler = (p: any) => {
    if (p.action === 'PREVIEW') return job ? { ok: true, status: 'IN_PROGRESS', deleted: 100 } : { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, confirmationToken: 'a'.repeat(32), expiresInMinutes: 10 };
    if (p.action === 'CONFIRM') {
      if (p.typedConfirmation !== 'DELETE') return { ok: false, status: 'FAILED', reasonCode: 'CONFIRMATION_REQUIRED', reason: 'Type DELETE and use the confirmation shown by the preview.' };
      job = true; return { ok: true, status: 'IN_PROGRESS', deleted: 100, remaining, jobStarted: true };
    }
    if (p.action === 'CONTINUE') {
      if (!job) return { ok: false, status: 'FAILED', reasonCode: 'NO_DELETION_IN_PROGRESS', reason: 'There is no deletion in progress.' };
      continues++;
      if (opts.failNetworkAt?.includes(continues)) return new Error('network');
      if (opts.partialOnce && !partialDone && continues >= 1) { partialDone = true; return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted: 100, remaining, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' }; }
      remaining--; if (remaining <= 0) { job = false; return { ok: true, status: 'DELETED', deleted: 263, remaining: 0, note: 'Storage deletion is processed by Atlassian asynchronously and can take up to 48 hours to complete.' }; }
      return { ok: true, status: 'IN_PROGRESS', deleted: 100 + continues, remaining };
    }
    return { ok: false };
  };
  return { openJob: () => job };
}

beforeEach(() => { srv.calls.length = 0; });

describe('Resume deletion on the real gadget', () => {
  it('interrupted by a lost connection: Resume deletion is offered, and after a full page reload the job is detected and finished without another confirmation', async () => {
    const s = server({ steps: 3, failNetworkAt: [1] });
    await boot();
    await click('ft-delete-preview-btn');
    expect(el('ft-delete-confirm-btn').hidden).toBe(false);
    el('ft-delete-confirm-input').value = 'DELETE';
    await click('ft-delete-confirm-btn'); await settle();
    // CONFIRM started the job; the first CONTINUE was lost to a network failure
    expect(s.openJob()).toBe(true);
    expect(status()).toMatch(/interrupted|not known/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);
    expect(el('ft-delete-confirm-btn').hidden).toBe(true);        // the spent confirmation is gone

    // The administrator closes the page and reopens it: a brand new boot, no state carried over.
    srv.calls.length = 0;
    await boot();
    expect(el('ft-delete-resume-btn').hidden).toBe(true);          // nothing is guessed before the server is asked
    await click('ft-delete-preview-btn');
    expect(status()).toMatch(/already in progress/i);
    expect(status()).toMatch(/cannot be collected|until it is finished/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);
    expect(el('ft-delete-confirm-btn').hidden).toBe(true);
    expect(el('ft-delete-confirm-input').hidden).toBe(true);        // no second destructive confirmation is asked for

    await click('ft-delete-resume-btn'); await settle();
    expect(status()).toMatch(/Atlassian asynchronously/);
    expect(status()).toMatch(/Reload this page/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(true);
    expect(s.openJob()).toBe(false);
    expect(srv.calls.map((c) => c.action)).toEqual(['PREVIEW', 'CONTINUE', 'CONTINUE', 'CONTINUE']);   // never a CONFIRM, never a new token
  });

  it('PARTIAL is reported as incomplete, keeps Resume deletion visible, and a retry can finish', async () => {
    const s = server({ steps: 2, partialOnce: true });
    await boot();
    await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE';
    await click('ft-delete-confirm-btn'); await settle();
    expect(status()).toMatch(/could not be deleted/i);
    expect(status()).not.toMatch(/Reload this page/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);
    await click('ft-delete-resume-btn'); await settle();
    expect(status()).toMatch(/Reload this page/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(true);
    expect(s.openJob()).toBe(false);
  });

  it('a Resume that fails on the network keeps Resume deletion available and does not claim completion', async () => {
    const s = server({ steps: 2, failNetworkAt: [1, 2] });
    await boot();
    await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE';
    await click('ft-delete-confirm-btn'); await settle();
    await click('ft-delete-resume-btn'); await settle();
    expect(status()).toMatch(/interrupted/i);
    expect(status()).not.toMatch(/Reload this page|deleted/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);
    expect(s.openJob()).toBe(true);
  });

  it('a job already finished elsewhere is reported plainly and no further deletion is attempted', async () => {
    server({ steps: 1 });
    srv.handler = (p: any) => (p.action === 'PREVIEW' ? { ok: true, status: 'IN_PROGRESS', deleted: 5 } : { ok: false, status: 'FAILED', reasonCode: 'NO_DELETION_IN_PROGRESS', reason: 'There is no deletion in progress.' });
    await boot();
    await click('ft-delete-preview-btn');
    await click('ft-delete-resume-btn'); await settle();
    expect(status()).toMatch(/no deletion in progress/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(true);
  });
});

describe('the confirmation token is never reused after a refusal', () => {
  it('a lowercase delete is refused, the spent confirmation is cleared and a fresh review is required', async () => {
    server({ steps: 1 });
    await boot();
    await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'delete';
    await click('ft-delete-confirm-btn'); await settle();
    expect(status()).toMatch(/Type DELETE/);
    expect(status()).toMatch(/Review what will be deleted/);
    expect(el('ft-delete-confirm-btn').hidden).toBe(true);
    expect(el('ft-delete-confirm-input').hidden).toBe(true);
    expect(el('ft-delete-resume-btn').hidden).toBe(true);
    const confirmsBefore = srv.calls.filter((c) => c.action === 'CONFIRM').length;
    await click('ft-delete-confirm-btn');                           // hidden button: nothing can be sent with the old token
    expect(srv.calls.filter((c) => c.action === 'CONFIRM').length).toBe(confirmsBefore);
    await click('ft-delete-preview-btn');                           // a fresh preview issues a fresh token
    expect(el('ft-delete-confirm-btn').hidden).toBe(false);
  });
});

describe('a confirmation never silently becomes a resume', () => {
  it('a CONFIRM refused because a job is already open triggers NO automatic CONTINUE and offers Resume deletion', async () => {
    srv.handler = (p: any) => {
      if (p.action === 'PREVIEW') return { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, confirmationToken: 'a'.repeat(32), expiresInMinutes: 10 };
      if (p.action === 'CONFIRM') return { ok: false, status: 'FAILED', reasonCode: 'DELETION_ALREADY_IN_PROGRESS', reason: 'A deletion is already in progress. Select "Resume deletion" to finish it.' };
      return { ok: false };
    };
    await boot(); await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE';
    await click('ft-delete-confirm-btn'); await settle();
    expect(srv.calls.map((c) => c.action)).toEqual(['PREVIEW', 'CONFIRM']);          // no CONTINUE was sent
    expect(status()).toMatch(/already in progress/i);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);
  });
  it('an IN_PROGRESS reply that does not say the confirmation started a job (jobStarted) is not followed by CONTINUE', async () => {
    srv.handler = (p: any) => {
      if (p.action === 'PREVIEW') return { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, confirmationToken: 'a'.repeat(32), expiresInMinutes: 10 };
      if (p.action === 'CONFIRM') return { ok: true, status: 'IN_PROGRESS', deleted: 100 };
      return { ok: false };
    };
    await boot(); await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE';
    await click('ft-delete-confirm-btn'); await settle();
    expect(srv.calls.map((c) => c.action)).toEqual(['PREVIEW', 'CONFIRM']);
    expect(el('ft-delete-resume-btn').hidden).toBe(false);                        // the administrator decides, explicitly
  });

  it('RECORDS_OUTSIDE_AUTHORISATION is reported as incomplete, never as success, and does not offer a Resume that has nothing to resume', async () => {
    server({ steps: 0 });
    srv.handler = (p: any) => p.action === 'PREVIEW'
      ? { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, confirmationToken: 'a'.repeat(32), expiresInMinutes: 10 }
      : { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: 6, remaining: 2, reason: '2 stored record(s) were not part of what you authorised and were kept.', jobStarted: true };
    await boot(); await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn'); await settle();
    expect(status()).toMatch(/not part of what you authorised/i); expect(status()).toMatch(/Review what will be deleted/i);
    expect(status()).not.toMatch(/Reload this page/i); expect(el('ft-delete-resume-btn').hidden).toBe(true);
    expect(srv.calls.filter((c) => c.action === 'CONTINUE')).toHaveLength(0);
  });
});
