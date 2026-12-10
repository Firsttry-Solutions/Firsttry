// @vitest-environment jsdom
/**
 * G20 gadget side: grant management for an administrator and the read-only workspace of a grant holder. Render only: server-supplied text, XSS-as-text, self-hiding when the server refuses, no timers,
 * the client never sends a scope on a read, and every key the UI calls is a registered resolver key.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { mountAuditorAccess, renderAuditorGrants, renderAuditorWorkspace } from '../../../src/gadget-ui/src/governance/auditorAccess';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const until = async (host: Element, sel: string): Promise<void> => { for (let i = 0; i < 200 && !host.querySelector(sel); i++) await new Promise((r) => setTimeout(r, 5)); };
const G = { grantId: 'ag_1', state: 'ACTIVE', classes: ['SNAPSHOTS'], campaigns: [], exportAllowed: false, grantedAtUtc: 'x', expiresAtUtc: '2026-12-20T10:00:00.000Z', revokedAtUtc: null };
const LIST = (over: Record<string, unknown> = {}) => ({ ok: true, data: { enabled: true, available: true, grants: [G], ...over } });
beforeEach(() => { document.body.innerHTML = ''; });   // duplicate ids across tests would confuse jsdom's id lookup
const registered = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers)));

describe('auditor grant management (administrator)', () => {
  it('renders the form and the grant table, text only; revoke and grant call the handlers with a request id; refuses malformed input client-side without calling', () => {
    const onGrant = vi.fn(), onRevoke = vi.fn();
    const v = renderAuditorGrants(LIST({ grants: [{ ...G, classes: ['<img src=x onerror=alert(1)>'], expiresAtUtc: '<b>x</b>' }] }).data, { onGrant, onRevoke })!;
    document.body.appendChild(v.root);
    expect(v.root.querySelector('img,b,script')).toBeNull();
    (v.root.querySelector('button[aria-label="Revoke grant ag_1"]') as HTMLButtonElement).click();
    expect(onRevoke).toHaveBeenCalledWith({ requestId: expect.stringMatching(/^ui-revoke-/), grantId: 'ag_1' });
    const form = v.root.querySelector('form')!; form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(onGrant).not.toHaveBeenCalled(); expect(v.status.textContent).toMatch(/account id/);
    (v.root.querySelector('#ft-aud-acct') as HTMLInputElement).value = 'acct-123'; (v.root.querySelector('#ft-aud-c-SNAPSHOTS') as HTMLInputElement).checked = true;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(onGrant).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acct-123', classes: ['SNAPSHOTS'], exportAllowed: false, requestId: expect.stringMatching(/^ui-grant-/) }));
    const arg = onGrant.mock.calls[0][0]; expect(Date.parse(arg.expiresAtUtc) - Date.now()).toBeGreaterThan(29 * 86_400_000); expect(Date.parse(arg.expiresAtUtc) - Date.now()).toBeLessThanOrEqual(30 * 86_400_000);
  });
  it('switched off: no form, existing grants still listed with revoke; unavailable: plain sentence; malformed: nothing', () => {
    const off = renderAuditorGrants(LIST({ enabled: false }).data, { onGrant: vi.fn(), onRevoke: vi.fn() })!;
    expect(off.root.querySelector('form')).toBeNull(); expect(off.root.querySelector('[data-ft-aud-off]')).not.toBeNull(); expect(off.root.querySelector('button')).not.toBeNull();
    expect(renderAuditorGrants({ enabled: true, available: false, grants: [] }, { onGrant: vi.fn(), onRevoke: vi.fn() })!.root.textContent).toMatch(/not available/);
    expect(renderAuditorGrants({ enabled: 'yes' }, { onGrant: vi.fn(), onRevoke: vi.fn() })).toBeNull(); expect(renderAuditorGrants(null, { onGrant: vi.fn(), onRevoke: vi.fn() })).toBeNull();
  });
  it('a revoked grant has no revoke button', () => {
    const v = renderAuditorGrants(LIST({ grants: [{ ...G, state: 'REVOKED' }, { ...G, grantId: 'ag_2', state: 'EXPIRED' }] }).data, { onGrant: vi.fn(), onRevoke: vi.fn() })!;
    expect(v.root.querySelector('table button')).toBeNull();
  });
});

describe('auditor workspace (grant holder, no Jira administrator)', () => {
  it('shows only what the server says the grant covers; export only when authorised; renders nothing without a live grant', () => {
    const ro = renderAuditorWorkspace({ grants: [G] }, { onOpen: vi.fn(), onExport: vi.fn(), onReload: vi.fn() })!;
    expect([...ro.root.querySelectorAll('[data-ft-auw-key]')].map((b) => b.getAttribute('data-ft-auw-key'))).toEqual(['ft_auditorSnapshots_v1']);
    expect(ro.root.querySelector('[data-ft-auw-export]')).toBeNull(); expect(ro.root.textContent).toMatch(/read-only/);
    const full = renderAuditorWorkspace({ grants: [{ ...G, classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'], exportAllowed: true }] }, { onOpen: vi.fn(), onExport: vi.fn(), onReload: vi.fn() })!;
    expect(full.root.querySelectorAll('[data-ft-auw-key]').length).toBe(5); expect(full.root.querySelector('[data-ft-auw-export]')).not.toBeNull();
    expect(renderAuditorWorkspace({ grants: [] }, { onOpen: vi.fn(), onExport: vi.fn(), onReload: vi.fn() })).toBeNull(); expect(renderAuditorWorkspace({}, { onOpen: vi.fn(), onExport: vi.fn(), onReload: vi.fn() })).toBeNull();
  });
});

describe('mountAuditorAccess wiring', () => {
  it('a non-administrator without a grant sees nothing; a refusal hides both sections', async () => {
    const host = document.createElement('div'); const invoke = vi.fn(async () => ({ ok: false, status: 'FORBIDDEN', reason: 'no' }));
    mountAuditorAccess(host, invoke); await flush();
    expect(host.querySelector('[data-ft-auditor-grants],[data-ft-auditor-workspace]')).toBeNull(); expect(invoke.mock.calls.map((c) => c[0]).sort()).toEqual(['ft_auditorGrantList_v1', 'ft_auditorMyAccess_v1']);
  });
  it('an auditor opens a list: the read sends NO scope (empty payload), the tiles are shown, a refusal is shown in the server\'s words', async () => {
    const host = document.createElement('div'); document.body.appendChild(host);
    const calls: Array<[string, unknown]> = [];
    const invoke = vi.fn(async (k: string, p: Record<string, unknown>) => {
      calls.push([k, p]);
      if (k === 'ft_auditorGrantList_v1') return { ok: false, status: 'FORBIDDEN' };
      if (k === 'ft_auditorMyAccess_v1') return { ok: true, data: { grants: [{ ...G, classes: ['SNAPSHOTS', 'AUDIT_HISTORY'] }] } };
      if (k === 'ft_auditorSnapshots_v1') return { ok: true, generatedAtUtc: '2026-12-08T10:00:00.000Z', data: { tiles: [] } };
      return { ok: false, status: 'FORBIDDEN', reason: 'Your auditor access has expired.', nextStep: 'Ask a Jira administrator to issue a new grant.' };
    });
    mountAuditorAccess(host, invoke as never); await until(host, '[data-ft-auw-key]');
    (host.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]') as HTMLButtonElement).click(); await flush();
    expect(calls.find(([k]) => k === 'ft_auditorSnapshots_v1')![1]).toEqual({});
    expect(host.querySelector('[data-ft-auw-out] section')).not.toBeNull();
    (host.querySelector('[data-ft-auw-key="ft_auditorAudit_v1"]') as HTMLButtonElement).click(); await flush();
    expect(host.querySelector('[data-ft-auw-status]')!.textContent).toBe('Your auditor access has expired. Ask a Jira administrator to issue a new grant.');
  });
  it('an administrator grants and revokes through the registered keys, and the list reloads', async () => {
    const host = document.createElement('div'); document.body.appendChild(host); let grants: unknown[] = [];
    const invoke = vi.fn(async (k: string, p: Record<string, unknown>) => {
      if (k === 'ft_auditorGrantList_v1') return { ok: true, data: { enabled: true, available: true, grants } };
      if (k === 'ft_auditorGrant_v1') { grants = [G]; return { ok: true, data: { status: 'APPLIED' } }; }
      if (k === 'ft_auditorRevoke_v1') { grants = [{ ...G, state: 'REVOKED' }]; return { ok: true, data: { status: 'APPLIED' } }; }
      return { ok: false };
    });
    mountAuditorAccess(host, invoke as never); await until(host, '#ft-aud-acct');
    (host.querySelector('#ft-aud-acct') as HTMLInputElement).value = 'acct-9'; (host.querySelector('#ft-aud-c-SNAPSHOTS') as HTMLInputElement).checked = true;
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await until(host, '[data-ft-grant="ag_1"]');
    expect(host.querySelector('[data-ft-grant="ag_1"]')).not.toBeNull(); expect(host.querySelector('[data-ft-aud-status]')!.textContent).toBe('Auditor access granted.');
    (host.querySelector('button[aria-label="Revoke grant ag_1"]') as HTMLButtonElement).click(); await until(host, '[data-ft-grant-state="REVOKED"]');
    expect(host.querySelector('[data-ft-grant-state="REVOKED"]')).not.toBeNull();
  });
  it('every resolver key the UI calls is registered, and the source starts no timer', () => {
    const src = readFileSync('src/gadget-ui/src/governance/auditorAccess.ts', 'utf8');
    const keys = [...src.matchAll(/'(ft_[A-Za-z]+_v\d+)'/g)].map((m) => m[1]); expect(keys.length).toBeGreaterThan(5);
    for (const k of keys) expect(registered.has(k), k).toBe(true);
    expect(src).not.toMatch(/setInterval|setTimeout|innerHTML|insertAdjacentHTML/);
  });
});
