// @vitest-environment jsdom
/**
 * R77 WS1 G20 auditor UI path: the REAL gadget module (mountAuditorAccess) driven against the REAL resolver registry (guard, deps, handlers) with SYNTHETIC actors. The UI's `invoke` is the only seam; it
 * switches the simulated platform context (administrator or not) per caller exactly as the platform would. Proves: the administrator sees the grant form and grants; the auditor (not a Jira administrator)
 * sees a read-only workspace with no write control; the UI never sends a scope; revoke removes access (the workspace disappears, the registry refuses); an administrator without a grant sees no workspace.
 * Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof).
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { mountAuditorAccess } from '../../../src/gadget-ui/src/governance/auditorAccess';

const until = async (host: Element, sel: string, present = true): Promise<void> => { for (let i = 0; i < 400 && (!!host.querySelector(sel) !== present); i++) await new Promise((r) => setTimeout(r, 5)); };
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 2)); };

describe('G20 auditor UI path against the real registry', () => {
  it('admin grants through the form; the auditor opens a read-only workspace; no write control; no scope sent; revoke closes it', async () => {
    const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a;
    const sent: Array<{ who: string; key: string; payload: Record<string, unknown> }> = [];
    const as = (name: string, admin: boolean) => async (key: string, payload: Record<string, unknown>) => { a.transport.script = admin ? 'ADMIN' : 'NOT_ADMIN'; sent.push({ who: name, key, payload }); return a.call(key, payload, { accountId: `SYN_${name}` }) as Promise<any>; };

    // administrator view: grant form present, no auditor workspace (no grant of their own)
    const adminHost = document.createElement('div'); document.body.appendChild(adminHost); mountAuditorAccess(adminHost, as('admin', true));
    await until(adminHost, 'form'); expect(adminHost.querySelector('form')).not.toBeNull(); await settle(); expect(adminHost.querySelector('[data-ft-auditor-workspace]')).toBeNull();
    (adminHost.querySelector('#ft-aud-acct') as HTMLInputElement).value = 'SYN_auditor'; (adminHost.querySelector('#ft-aud-c-SNAPSHOTS') as HTMLInputElement).checked = true;
    adminHost.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(adminHost, '[data-ft-reduce],table button');
    expect(adminHost.textContent).toMatch(/Auditor access granted/); expect(adminHost.textContent).not.toMatch(/SYN_auditor|ap1_/);   // no person identifier is rendered back

    // auditor (NOT a Jira administrator): read-only workspace, and no grant management at all
    const audHost = document.createElement('div'); document.body.appendChild(audHost); mountAuditorAccess(audHost, as('auditor', false));
    await until(audHost, '[data-ft-auw-key]'); await settle();
    expect(audHost.querySelector('form')).toBeNull(); expect(audHost.querySelector('[data-ft-auw-export]')).toBeNull();
    expect([...audHost.querySelectorAll('[data-ft-auw-key]')].map((b) => b.getAttribute('data-ft-auw-key'))).toEqual(['ft_auditorSnapshots_v1']);
    expect(audHost.textContent).toMatch(/read-only/); expect(audHost.querySelector('input,textarea,select')).toBeNull();
    const before = a.rt.writes();
    (audHost.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]') as HTMLButtonElement).click();
    await until(audHost, '[data-ft-auw-out] *,[data-ft-auw-pack]'); await settle();
    expect(a.rt.writes()).toBe(before);   // opening evidence writes nothing
    // the UI never sends a scope or any identifier on an auditor read
    for (const s of sent.filter((x) => x.who === 'auditor')) expect(Object.keys(s.payload), s.key).toEqual([]);
    expect(sent.filter((x) => x.who === 'auditor').map((x) => x.key).sort()).toEqual(['ft_auditorGrantList_v1', 'ft_auditorMyAccess_v1', 'ft_auditorSnapshots_v1']);
    // the auditor's attempt at a write through the same invoke is refused by the registry (the UI has no such control; this is the server side of it)
    const inv = as('auditor', false);
    for (const [k, p] of [['ft_auditorGrant_v1', { requestId: 'ui-grant-esc00001', accountId: 'SYN_auditor', classes: ['SNAPSHOTS'], expiresAtUtc: new Date(a.rt.ports.clock.nowMs() + 86_400_000).toISOString() }], ['ft_auditorRevoke_v1', { requestId: 'ui-revoke-esc0001', grantId: 'ag_1' }]] as Array<[string, Record<string, unknown>]>) expect((await inv(k, p)).ok, k).toBe(false);

    // revoke from the administrator UI; the auditor workspace then renders nothing and the registry refuses a direct read
    (adminHost.querySelector('button[aria-label="Revoke grant ag_1"]') as HTMLButtonElement).click();
    await until(adminHost, '[data-ft-reduce],button[aria-label="Revoke grant ag_1"]', false); await settle();
    expect(adminHost.textContent).toMatch(/Auditor access withdrawn/);
    const audHost2 = document.createElement('div'); document.body.appendChild(audHost2); mountAuditorAccess(audHost2, as('auditor', false)); await settle();
    expect(audHost2.querySelector('[data-ft-auw-key]')).toBeNull(); expect((await inv('ft_auditorSnapshots_v1', {})).ok).toBe(false);
    expect(a.errors).toEqual([]);
  }, 120000);

  it('a person who is neither administrator nor grant holder sees nothing at all', async () => {
    const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; a.transport.script = 'NOT_ADMIN';
    const host = document.createElement('div'); document.body.appendChild(host); mountAuditorAccess(host, async (k, p) => a.call(k, p, { accountId: 'SYN_nobody' }) as Promise<any>); await settle();
    expect(host.querySelector('form,[data-ft-auw-key],button')).toBeNull();
  }, 60000);
});
