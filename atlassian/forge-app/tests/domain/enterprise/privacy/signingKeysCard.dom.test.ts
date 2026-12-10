// @vitest-environment jsdom
/** R76H gadget signing-key card: rendered by the REAL dashboard renderer, wired by wireSigningKeys; every value comes from the server as text, read only, no timers, only the registered key. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderL0Dashboard, mapL0SnapshotResponse } from '../../../../src/gadget-ui/src/l0_snapshot_mapper';
import { wireSigningKeys } from '../../../../src/gadget-ui/src/governance/signingKeys';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS } from '../../../../src/domain/enterprise/licenceLapsePolicy';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const text = (id: string) => document.getElementById(id)!.textContent ?? '';
const FP = 'c49a184ac62101087ceb5ba9dea5aaea4032e99bca81094590637d5a2cc43da5';
const view = (over: Record<string, unknown> = {}) => ({ ok: true, data: { state: 'READY', flagEnabled: true, environment: 'staging', activeKey: { keyId: 'rk_c49a184ac6210108', fingerprint: FP, fingerprintDisplay: 'c49a184a c6210108 7ceb5ba9 dea5aaea', generation: 2, algorithm: 'Ed25519', provisioning: 'OWNER_PROVISIONED' },
  history: [{ keyId: 'rk_0000000000000001', fingerprint: '1'.repeat(64), generation: 1, environment: 'staging', activatedAtUtc: '2026-12-01T00:00:00.000Z', retiredAtUtc: '2026-12-05T00:00:00.000Z', revokedAtUtc: '2026-12-06T00:00:00.000Z', revocationReason: 'hygiene', revocationStrict: true }, { keyId: 'rk_c49a184ac6210108', fingerprint: FP, generation: 2, environment: 'staging', activatedAtUtc: '2026-12-05T00:00:00.000Z', retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false }], historyReadable: true, statement: 'A signature proves unchanged files.', ...over } });
const boot = async (invoke: (k: string, p: any) => Promise<any>) => { document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({}))); wireSigningKeys(invoke); await flush(); };

describe('signing key card (gadget)', () => {
  it('shows the active key id, fingerprint, environment, source and the history with revocation standing; only the read key is invoked on load', async () => {
    const calls: Array<[string, any]> = [];
    await boot(async (k, p) => { calls.push([k, p]); return view(); });
    expect(document.querySelector('details.l0-signing-keys')).not.toBeNull(); expect(calls).toEqual([['ft_getSigningKeys_v1', {}]]);
    expect(text('ft-sgk-state')).toMatch(/Signed exports are on/); expect(text('ft-sgk-state')).toMatch(/Environment label: staging/);
    expect(text('ft-sgk-key')).toContain('rk_c49a184ac6210108'); expect(text('ft-sgk-key')).toContain(FP); expect(text('ft-sgk-key')).toContain('c49a184a c6210108 7ceb5ba9 dea5aaea'); expect(text('ft-sgk-key')).toMatch(/provided by the app owner/);
    expect(text('ft-sgk-history')).toMatch(/revoked at 2026-12-06T00:00:00.000Z \(strict: every document of this key fails verification\): hygiene/); expect(text('ft-sgk-history')).toMatch(/active/); expect(text('ft-sgk-history')).toMatch(/Key history: \d+ key\(s\); 1 revoked \(1 strict/);
    expect(text('ft-sgk-note')).toBe('A signature proves unchanged files.');
    const src = readFileSync('src/gadget-ui/src/governance/signingKeys.ts', 'utf8'); expect([...new Set([...src.matchAll(/'(ft_[A-Za-z]+_v1)'/g)].map((m) => m[1]))]).toEqual(['ft_getSigningKeys_v1', 'ft_manageSigningKey_v1']);
    expect(/setTimeout|setInterval|requestAnimationFrame|innerHTML|localStorage|sessionStorage|compareAndSet/.test(src)).toBe(false);
    expect(new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))).has('ft_getSigningKeys_v1')).toBe(true); expect(new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))).has('ft_manageSigningKey_v1')).toBe(true); expect(KEY_LAPSE_CLASS.ft_getSigningKeys_v1).toBe('FREE_FLOOR');
  });
  it('states every non-ready state explicitly (off, environment unset, no key yet, unreadable) and the empty history', async () => {
    for (const [state, re] of [['SIGNING_OFF', /switched off.*not signed/], ['ENVIRONMENT_UNSET', /no environment label.*unsigned/], ['NO_KEY_YET', /no signing key exists yet/], ['KEY_UNREADABLE', /could not be read.*unsigned/]] as const) {
      await boot(async () => view({ state, activeKey: null, history: [], environment: null })); expect(text('ft-sgk-state')).toMatch(re); expect(text('ft-sgk-key')).toBe('No active signing key.'); expect(text('ft-sgk-history')).toBe('No key has signed an export yet.');
    }
    await boot(async () => view({ history: null, historyReadable: false })); expect(text('ft-sgk-history')).toBe('The key history could not be read.');
  });
  it('server-supplied text is never interpreted as markup; a refusal or a thrown call shows an explicit message and no stale key; Refresh calls the resolver once more', async () => {
    await boot(async () => view({ activeKey: { keyId: '<img src=x onerror=alert(1)>', fingerprint: FP, fingerprintDisplay: 'x', generation: 1, algorithm: 'Ed25519', provisioning: 'APP_GENERATED' } }));
    expect(document.querySelector('#ft-sgk-key img')).toBeNull(); expect(text('ft-sgk-key')).toContain('<img src=x onerror=alert(1)>'); expect(text('ft-sgk-key')).toMatch(/generated by the app/);
    await boot(async () => ({ ok: false, code: 'FORBIDDEN', message: 'Only Jira administrators can view this.' })); expect(text('ft-sgk-state')).toBe('Unavailable.'); expect(text('ft-sgk-status')).toMatch(/Only Jira administrators/); expect(text('ft-sgk-key')).toBe('');
    await boot(async () => { throw new Error('network'); }); expect(text('ft-sgk-state')).toBe('Unavailable.'); expect(text('ft-sgk-status')).toMatch(/could not be completed/);
    let n = 0; await boot(async () => { n++; return view(); }); (document.getElementById('ft-sgk-refresh-btn') as HTMLElement).click(); await flush(); expect(n).toBe(2);
  });

  const click = async (id: string) => { (document.getElementById(id) as HTMLElement).click(); await flush(); };
  const type = (id: string, v: string) => { (document.getElementById(id) as HTMLInputElement).value = v; };
  it('R77 B17: controls are hidden unless the key is a READY staging key; a production key states that the owner manages it', async () => {
    await boot(async () => view({ environment: 'staging' })); expect((document.getElementById('ft-sgk-manage') as HTMLElement).hidden).toBe(false);
    await boot(async () => view({ environment: 'production' })); expect((document.getElementById('ft-sgk-manage') as HTMLElement).hidden).toBe(false); expect(text('ft-sgk-manage-note')).toMatch(/app owner/); expect((document.getElementById('ft-sgk-rotate-btn') as HTMLButtonElement).disabled).toBe(true); expect((document.getElementById('ft-sgk-revoke-btn') as HTMLButtonElement).disabled).toBe(true);
    for (const state of ['SIGNING_OFF', 'ENVIRONMENT_UNSET', 'NO_KEY_YET', 'KEY_UNREADABLE']) { await boot(async () => view({ state, activeKey: null, history: [], environment: state === 'SIGNING_OFF' ? null : 'staging' })); expect((document.getElementById('ft-sgk-manage') as HTMLElement).hidden, state).toBe(true); }
    await boot(async () => ({ ok: false, message: 'no' })); expect((document.getElementById('ft-sgk-manage') as HTMLElement).hidden).toBe(true);
  });
  it('R77 B17: an owner-provisioned active key cannot be rotated from the card; only retired, unrevoked staging keys are offered for revocation', async () => {
    await boot(async () => view({ history: [{ keyId: 'rk_0000000000000001', fingerprint: '1'.repeat(64), generation: 1, environment: 'staging', activatedAtUtc: 'a', retiredAtUtc: 'b', revokedAtUtc: null, revocationReason: null, revocationStrict: false }, { keyId: 'rk_0000000000000002', fingerprint: '2'.repeat(64), generation: 2, environment: 'staging', activatedAtUtc: 'a', retiredAtUtc: 'b', revokedAtUtc: 'c', revocationReason: 'x', revocationStrict: false }, { keyId: 'rk_c49a184ac6210108', fingerprint: FP, generation: 3, environment: 'staging', activatedAtUtc: 'a', retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false }] }));
    expect((document.getElementById('ft-sgk-rotate-btn') as HTMLButtonElement).disabled).toBe(true); expect(text('ft-sgk-manage-note')).toMatch(/provided by the app owner/);
    expect([...(document.getElementById('ft-sgk-revoke-key') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['rk_0000000000000001']);
  });
  it('R77 B17: rotate and revoke send exactly the typed confirmation, show the server message on refusal, clear the form and reload on success; no secret, no timers', async () => {
    const calls: Array<[string, any]> = []; let rotated = false;
    const v = () => view({ activeKey: { keyId: 'rk_c49a184ac6210108', fingerprint: FP, fingerprintDisplay: 'x', generation: 1, algorithm: 'Ed25519', provisioning: 'APP_GENERATED' }, history: [{ keyId: 'rk_0000000000000001', fingerprint: '1'.repeat(64), generation: 1, environment: 'staging', activatedAtUtc: 'a', retiredAtUtc: 'b', revokedAtUtc: null, revocationReason: null, revocationStrict: false }] });
    await boot(async (k, p) => { calls.push([k, p]); if (k === 'ft_manageSigningKey_v1') { if (p.confirmFingerprint === 'bad') return { ok: false, message: 'The fingerprint you typed does not match the key. Nothing was changed.' }; if (p.action === 'ROTATE') rotated = true; return { ok: true, data: { status: p.action === 'ROTATE' ? 'ROTATED' : 'REVOKED' } }; } return v(); });
    type('ft-sgk-confirm', 'bad'); await click('ft-sgk-rotate-btn'); expect(text('ft-sgk-status')).toMatch(/does not match/); expect(calls.at(-1)).toEqual(['ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: 'bad' }]);
    type('ft-sgk-confirm', FP.slice(0, 16)); await click('ft-sgk-rotate-btn'); expect(rotated).toBe(true); expect(text('ft-sgk-status')).toMatch(/was rotated.*pin/); expect((document.getElementById('ft-sgk-confirm') as HTMLInputElement).value).toBe(''); expect(calls.at(-1)).toEqual(['ft_getSigningKeys_v1', {}]);
    type('ft-sgk-confirm', '1'.repeat(16)); type('ft-sgk-revoke-reason', 'laptop lost'); (document.getElementById('ft-sgk-revoke-strict') as HTMLInputElement).checked = true; await click('ft-sgk-revoke-btn');
    expect(calls.filter((c) => c[1].action === 'REVOKE')).toEqual([['ft_manageSigningKey_v1', { action: 'REVOKE', keyId: 'rk_0000000000000001', reason: 'laptop lost', strict: true, confirmFingerprint: '1'.repeat(16) }]]); expect(text('ft-sgk-status')).toMatch(/revoked/);
    expect(JSON.stringify(calls)).not.toMatch(/seed/i);
  });
  it('R77 B17: a thrown call leaves an explicit message asking the administrator to reload before retrying', async () => {
    await boot(async (k) => { if (k === 'ft_manageSigningKey_v1') throw new Error('net'); return view({ activeKey: { keyId: 'rk_c49a184ac6210108', fingerprint: FP, fingerprintDisplay: 'x', generation: 1, algorithm: 'Ed25519', provisioning: 'APP_GENERATED' } }); });
    type('ft-sgk-confirm', FP.slice(0, 16)); await click('ft-sgk-rotate-btn'); expect(text('ft-sgk-status')).toMatch(/Reload to see the current state/);
  });

  it('R77: a refused production label is explained (never as a generic unset), and the key history is shown for offline verification as read-only public text', async () => {
    for (const [code, re] of [['PRODUCTION_SIGNING_NOT_ENABLED', /production signing is not enabled/], ['PRODUCTION_KEY_NOT_OWNER_PROVISIONED', /never generates a production key/], ['PRODUCTION_FINGERPRINT_NOT_APPROVED', /second-person fingerprint approval/], ['PRODUCTION_FINGERPRINT_MISMATCH', /does not match/], ['STAGING_KEY_REUSED_AS_PRODUCTION', /published staging key/]] as const) {
      await boot(async () => view({ state: 'ENVIRONMENT_UNSET', environment: null, activeKey: null, history: [], environmentRefusal: code, historyExport: null })); expect(text('ft-sgk-state'), code).toMatch(re); expect((document.getElementById('ft-sgk-manage') as HTMLElement).hidden).toBe(true);
    }
    const ex = { schema: 'ft.signing-key-history/1', keys: [{ keyId: 'rk_c49a184ac6210108' }], fingerprints: [FP] };
    await boot(async () => view({ historyExport: ex })); const ta = document.getElementById('ft-sgk-export') as HTMLTextAreaElement; expect(ta.readOnly).toBe(true); expect(JSON.parse(ta.value)).toEqual(ex);
    await boot(async () => view({ historyExport: null })); expect((document.getElementById('ft-sgk-export') as HTMLTextAreaElement).value).toBe('');
  });
});
