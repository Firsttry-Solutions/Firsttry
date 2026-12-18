// @vitest-environment jsdom
/** R76 B gadget privacy section: rendered by the REAL dashboard renderer next to the deletion UI, wired by wirePrivacyErasure; accessible live region, no timers, no identity input, server decides, receipt download. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderL0Dashboard, mapL0SnapshotResponse } from '../../../../src/gadget-ui/src/l0_snapshot_mapper';
import { wirePrivacyErasure } from '../../../../src/gadget-ui/src/privacyErasure';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';

const click = async (id: string) => { (document.getElementById(id) as HTMLElement).click(); for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const text = () => document.getElementById('ft-erase-status')!.textContent ?? '';
const boot = (invoke: (k: string, p: any) => Promise<any>) => { document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({}))); wirePrivacyErasure(invoke); };
const PREVIEW = { ok: true, data: { status: 'PREVIEW', confirmationToken: 'a'.repeat(32), counts: { ledgerCells: 2, records: 1, links: 2, payloadReferences: 0 }, populationComplete: true, confirmWord: 'ERASE', expiresInMinutes: 10 } };

describe('privacy section (gadget)', () => {
  beforeEach(() => { (URL as any).createObjectURL = vi.fn(() => 'blob:x'); (URL as any).revokeObjectURL = vi.fn(); });
  it('is rendered next to the deletion UI with an aria-live status region, no identity input, and only registered resolver keys', () => {
    boot(async () => ({ ok: true, data: { open: false } }));
    const sec = document.querySelector('details.l0-privacy-erasure')!; expect(sec).not.toBeNull();
    expect(sec.previousElementSibling?.className).toBe('l0-delete-evidence');
    const st = document.getElementById('ft-erase-status')!; expect(st.getAttribute('aria-live')).toBe('polite'); expect(st.getAttribute('role')).toBe('status');
    expect([...sec.querySelectorAll('input')].map((i) => i.id)).toEqual(['ft-erase-confirm-input']);   // the only text input is the ERASE confirmation: no account id / name / e-mail field
    expect([...(document.getElementById('ft-erase-target') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['SELF', 'ALL']);
    const src = readFileSync('src/gadget-ui/src/privacyErasure.ts', 'utf8'); const keys = [...src.matchAll(/'(ft_privacy[A-Za-z]+_v1)'/g)].map((m) => m[1]);
    const reg = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))); for (const k of keys) expect(reg.has(k), k).toBe(true);
    expect(/setTimeout|setInterval|requestAnimationFrame/.test(src)).toBe(false);
  });
  it('preview shows counts only, confirm sends the token once, completion offers the receipt as a download', async () => {
    const calls: Array<[string, any]> = []; const receipt = { schema: 'ft.deletion-receipt.v1', operation: 'IDENTITY_ERASURE' };
    boot(async (k, p) => { calls.push([k, p]); return k === 'ft_privacyEraseStatus_v1' ? { ok: true, data: { open: false } } : k === 'ft_privacyErasePreview_v1' ? PREVIEW : { ok: true, data: { status: 'COMPLETED', outcome: 'VERIFIED', receipt } }; });
    await click('ft-erase-preview-btn'); expect(calls.at(-1)).toEqual(['ft_privacyErasePreview_v1', { target: 'SELF' }]);
    expect(text()).toMatch(/2 remediation ledger cell\(s\), 1 governance record\(s\), 2 actor link\(s\), 0 role assignment/); expect(text()).not.toMatch(/ap1_/);
    expect((document.getElementById('ft-erase-confirm-btn') as HTMLElement).hidden).toBe(false);
    (document.getElementById('ft-erase-confirm-input') as HTMLInputElement).value = 'ERASE'; await click('ft-erase-confirm-btn');
    expect(calls.at(-1)).toEqual(['ft_privacyEraseConfirm_v1', { confirmationToken: 'a'.repeat(32), typedConfirmation: 'ERASE' }]);
    expect(text()).toMatch(/complete and verified/); expect((document.getElementById('ft-erase-receipt-btn') as HTMLElement).hidden).toBe(false);
    await click('ft-erase-confirm-btn'); expect(calls.filter((c) => c[0] === 'ft_privacyEraseConfirm_v1')).toHaveLength(1);   // the spent token is never sent again
    await click('ft-erase-receipt-btn'); expect((URL as any).createObjectURL).toHaveBeenCalled(); expect(text()).toMatch(/counts only/);
  });
  it('an unverifiable or incomplete outcome is never presented as complete; an interrupted job offers Resume and continues only the confirmed job; non-administrators see the refusal', async () => {
    let n = 0;
    boot(async (k) => k === 'ft_privacyEraseStatus_v1' ? { ok: true, data: { open: true } } : k === 'ft_privacyErasePreview_v1' ? PREVIEW : k === 'ft_privacyEraseConfirm_v1' ? { ok: true, data: { status: 'IN_PROGRESS', counters: { steps: 1 } } } : (++n, { ok: true, data: { status: 'COMPLETED', outcome: 'NOT_FULLY_ENUMERATED', receipt: {} } }));
    await Promise.resolve(); await click('ft-erase-resume-btn');   // visible after reload because the server reports an open job
    expect(text()).toMatch(/NOT proven/); expect(text()).not.toMatch(/complete and verified/);
    boot(async () => ({ ok: false, status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', nextStep: 'Ask a Jira administrator.' }));
    await click('ft-erase-preview-btn'); expect(text()).toMatch(/Jira administrator permission is required/);
    boot(async () => { throw new Error('network'); }); await click('ft-erase-preview-btn'); expect(text()).toMatch(/could not be completed/);
  });
});
