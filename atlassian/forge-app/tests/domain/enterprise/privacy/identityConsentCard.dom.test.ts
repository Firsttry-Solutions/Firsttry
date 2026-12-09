// @vitest-environment jsdom
/** R76 IDENT gadget consent card: rendered by the REAL dashboard renderer, wired by wireIdentityConsent; the text comes from the server, the card sends back the hash it showed, default OFF, turning off is always offered, no timers, no identity input. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderL0Dashboard, mapL0SnapshotResponse } from '../../../../src/gadget-ui/src/l0_snapshot_mapper';
import { wireIdentityConsent } from '../../../../src/gadget-ui/src/governance/identityConsent';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { CONSENT_TEXT, CONSENT_TEXT_HASH } from '../../../../src/domain/enterprise/identityConsent';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const click = async (id: string) => { (document.getElementById(id) as HTMLElement).click(); await flush(); };
const status = () => document.getElementById('ft-idc-status')!.textContent ?? '';
const view = (over: Record<string, unknown> = {}) => ({ ok: true, data: { enabled: false, reason: 'NEVER_ENABLED', textHash: CONSENT_TEXT_HASH, text: CONSENT_TEXT, ...over } });
const boot = async (invoke: (k: string, p: any) => Promise<any>) => { document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({}))); wireIdentityConsent(invoke); await flush(); };
const tick = (id: string, v: boolean) => { (document.getElementById(id) as HTMLInputElement).checked = v; };

describe('identity consent card (gadget)', () => {
  it('renders after the privacy section, default OFF, shows the server text, an aria-live status, no identity input, only registered keys, no timers', async () => {
    await boot(async () => view());
    const card = document.querySelector('details.l0-identity-consent')!; expect(card).not.toBeNull();
    expect(card.previousElementSibling?.className).toBe('l0-privacy-erasure');
    expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^Off\./);
    expect(document.getElementById('ft-idc-purpose')!.textContent).toContain(CONSENT_TEXT.purpose);
    expect([...document.querySelectorAll('#ft-idc-consequences li')].map((l) => l.textContent)).toContain(CONSENT_TEXT.consequences[0]);
    const st = document.getElementById('ft-idc-status')!; expect(st.getAttribute('aria-live')).toBe('polite'); expect(st.getAttribute('role')).toBe('status');
    expect([...card.querySelectorAll('input')].map((i) => `${i.type}:${i.id}`)).toEqual(['checkbox:ft-idc-ack-purpose', 'checkbox:ft-idc-ack-consequences', 'text:ft-idc-confirm']);
    expect((document.getElementById('ft-idc-enable-box') as HTMLElement).hidden).toBe(false); expect((document.getElementById('ft-idc-disable-btn') as HTMLElement).hidden).toBe(true);
    const src = readFileSync('src/gadget-ui/src/governance/identityConsent.ts', 'utf8'); const keys = [...src.matchAll(/'(ft_identity[A-Za-z]+_v1)'/g)].map((m) => m[1]);
    expect([...new Set(keys)].sort()).toEqual(['ft_identityConsentGet_v1', 'ft_identityConsentSet_v1']);
    const reg = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))); for (const k of keys) expect(reg.has(k), k).toBe(true);
    expect(/setTimeout|setInterval|requestAnimationFrame|innerHTML/.test(src)).toBe(false);
  });
  it('enabling sends the hash that was displayed, the acknowledgements and the typed word; a refusal is shown and nothing is claimed; success flips to ON with a turn-off button', async () => {
    const calls: Array<[string, any]> = [];
    let on = false;
    await boot(async (k, p) => { calls.push([k, p]); if (k === 'ft_identityConsentGet_v1') return view(); if (!(p.acknowledgePurpose && p.acknowledgeConsequences)) return { ok: false, code: 'PURPOSE_NOT_ACKNOWLEDGED', message: 'Confirm that you have read the purpose. Nothing was changed.' }; on = true; return { ok: true, data: { status: 'APPLIED', ...view({ enabled: true, reason: 'ENABLED' }).data } }; });
    await click('ft-idc-enable-btn');
    expect(calls.at(-1)).toEqual(['ft_identityConsentSet_v1', { action: 'ENABLE', acknowledgedTextHash: CONSENT_TEXT_HASH, acknowledgePurpose: false, acknowledgeConsequences: false, typedConfirmation: '' }]);
    expect(status()).toMatch(/Nothing was changed/); expect(on).toBe(false); expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^Off\./);
    tick('ft-idc-ack-purpose', true); tick('ft-idc-ack-consequences', true); (document.getElementById('ft-idc-confirm') as HTMLInputElement).value = ' ENABLE ';
    await click('ft-idc-enable-btn');
    expect(calls.at(-1)).toEqual(['ft_identityConsentSet_v1', { action: 'ENABLE', acknowledgedTextHash: CONSENT_TEXT_HASH, acknowledgePurpose: true, acknowledgeConsequences: true, typedConfirmation: 'ENABLE' }]);
    expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^On\./); expect(status()).toMatch(/audit log/);
    expect((document.getElementById('ft-idc-enable-box') as HTMLElement).hidden).toBe(true); expect((document.getElementById('ft-idc-disable-btn') as HTMLElement).hidden).toBe(false);
  });
  it('turning off needs no acknowledgement and works; a failed or unreadable setting is shown as OFF; a non-administrator sees the refusal', async () => {
    const calls: Array<[string, any]> = [];
    await boot(async (k, p) => { calls.push([k, p]); return k === 'ft_identityConsentGet_v1' ? view({ enabled: true, reason: 'ENABLED' }) : { ok: true, data: { status: 'APPLIED', ...view({ enabled: false, reason: 'DISABLED' }).data } }; });
    expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^On\./);
    await click('ft-idc-disable-btn');
    expect(calls.at(-1)).toEqual(['ft_identityConsentSet_v1', { action: 'DISABLE' }]);
    expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^Off\./); expect(status()).toMatch(/Turned off/);
    await boot(async () => { throw new Error('network'); }); expect(document.getElementById('ft-idc-state')!.textContent).toMatch(/^Off\./); expect(status()).toMatch(/could not be loaded/);
    await boot(async () => ({ ok: false, status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', nextStep: 'Ask a Jira administrator.' })); expect(status()).toMatch(/administrator permission is required/);
  });
});
