// @vitest-environment jsdom
/**
 * R76d on the REAL gadget (main.ts) against a scripted deletion server that returns a REAL signed receipt (domain builders + Ed25519 signing): the terminal answer offers the receipt as a download,
 * shows the signing key fingerprint with the out-of-band comparison text, the downloaded file verifies (content hash + signature), and an unsigned receipt says so. No receipt is offered before a terminal answer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildCompleteDeletionReceipt, signDeletionReceipt, verifyDeletionReceipt } from '../../src/domain/enterprise/deletionReceipt';
import { signingKeyInfo, verifyReceiptSignature } from '../../src/domain/enterprise/receiptSignature';

const SEED = '11'.repeat(32);
const mk = (signed: boolean) => { const r = buildCompleteDeletionReceipt({ before: { families: { SNAPSHOTS: 3 } }, after: { families: { SNAPSHOTS: 0 } }, nowMs: Date.UTC(2026, 11, 8) }); return signed ? signDeletionReceipt(r, { seedHex: SEED, generation: 1 }) : r; };
const FIRST_RUN = {
  envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE',
  error: { code: 'FT_SNAPSHOT_INVALID', message: 'x', details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING', reason: 'No evidence snapshot has been collected yet.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};
const srv = vi.hoisted(() => ({ receipt: null as any, calls: [] as any[] }));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string, payload: any) => {
    if (resolver === 'ft_deleteSnapshots_v1') {
      srv.calls.push(payload.action);
      if (payload.action === 'PREVIEW') return { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, confirmationToken: 'a'.repeat(32), expiresInMinutes: 10 };
      if (payload.action === 'CONFIRM') return { ok: true, status: 'DELETED', deleted: 3, remaining: 0, note: 'Storage deletion is processed by Atlassian asynchronously.', receipt: srv.receipt };
      return { ok: false };
    }
    return resolver === 'ft_getDashboardState_v1' ? FIRST_RUN : { ok: true };
  }),
  view: { getContext: vi.fn(async () => ({})) }, requestJira: vi.fn(),
}));
async function boot() {
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>'; await import('../../src/gadget-ui/src/main');
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 25)); if (document.getElementById('ft-delete-preview-btn')) break; }
  await new Promise((r) => setTimeout(r, 100));
}
const el = (id: string) => document.getElementById(id) as any;
const click = async (id: string) => { el(id).click(); await new Promise((r) => setTimeout(r, 150)); };
const blobText = (b: Blob) => new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsText(b); });
beforeEach(() => { srv.calls.length = 0; (URL as any).createObjectURL = vi.fn(() => 'blob:x'); (URL as any).revokeObjectURL = vi.fn(); });

describe('deletion receipt on the real gadget', () => {
  it('signed receipt: download offered only after the terminal answer, fingerprint shown for out-of-band comparison, the downloaded file verifies', async () => {
    srv.receipt = mk(true); await boot();
    expect(el('ft-delete-receipt-btn').hidden).toBe(true); expect(el('ft-delete-fingerprint').hidden).toBe(true);
    await click('ft-delete-preview-btn'); expect(el('ft-delete-receipt-btn').hidden).toBe(true);
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(el('ft-delete-receipt-btn').hidden).toBe(false);
    const fp = signingKeyInfo(SEED, 1).fingerprint; const shown = (fp.slice(0, 32).match(/.{8}/g) ?? []).join(' ');
    expect(el('ft-delete-fingerprint').hidden).toBe(false); expect(el('ft-delete-fingerprint').textContent).toContain(shown); expect(el('ft-delete-fingerprint').textContent).toMatch(/Compare it out of band/);
    await click('ft-delete-receipt-btn'); const blob = (URL as any).createObjectURL.mock.calls.at(-1)[0] as Blob; const doc = JSON.parse(await blobText(blob));
    expect(verifyDeletionReceipt(doc)).toEqual({ ok: true }); expect(doc.signature.fingerprint).toBe(fp); expect(verifyReceiptSignature(doc.contentHash, doc.signature, { trustedFingerprint: fp.slice(0, 32) }).ok).toBe(true);
  });
  it('unsigned receipt: still downloadable, and the panel says it is not signed', async () => {
    srv.receipt = mk(false); await boot(); await click('ft-delete-preview-btn'); el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(el('ft-delete-receipt-btn').hidden).toBe(false); expect(el('ft-delete-fingerprint').textContent).toMatch(/not signed/);
  });
});
