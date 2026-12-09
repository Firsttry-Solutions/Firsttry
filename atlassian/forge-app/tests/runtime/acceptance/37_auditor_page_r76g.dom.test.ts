// @vitest-environment jsdom
/**
 * R76G candidate auditor page (jira:globalPage entry, NOT deployed): the page UI driven through the REAL registry and auditor guard (registerEnterpriseModules, real deps, synthetic actors), for an
 * ordinary NON-ADMINISTRATOR account. The permission transport answers NOT_ADMIN for the viewer, so nothing here can succeed through administrator rights. Label: LOCALLY_REACHABLE (simulated platform
 * context; hosted visibility of the page for non-admin users is UNPROVEN, see docs/enterprise/G20_GLOBALPAGE_CANDIDATE.md).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { CLOUD_B } from '../../support/enterprise/runtime.mts';
import { mountAuditorPage, isAuditorPageContext, auditorPageStateOf } from '../../../src/gadget-ui/src/auditorPage';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const ALL = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'];
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); if (!f()) throw new Error(`timeout: ${what}`); };
afterEach(() => vi.restoreAllMocks());

async function setup(auditors: 'ON' | 'OFF' = 'ON') {
  const w = await world({ identity: 'ON', auditors }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const asAdmin = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin' }); };
  const grant = (over: Record<string, unknown> = {}) => asAdmin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  const calls: Array<[string, unknown]> = [];
  /** the page's `invoke`: the viewer is a non-administrator; `who` overrides the server context (other installation, no identity, other account). */
  const invokeAs = (who: Record<string, unknown> = {}) => async (key: string, payload: Record<string, unknown>) => {
    calls.push([key, payload]); a.transport.script = 'NOT_ADMIN';
    try { return await a.call(key, payload, { accountId: 'SYN_auditor', ...who } as never); } finally { a.transport.script = 'ADMIN'; }
  };
  const open = async (who: Record<string, unknown> = {}) => { document.body.innerHTML = ''; const host = document.createElement('main'); document.body.appendChild(host); mountAuditorPage(host, invokeAs(who) as never); await flush(); await until(() => host.querySelector('[data-ft-state]:not([data-ft-state="LOADING"])') !== null, 'page state'); return host; };
  return { a, now, asAdmin, grant, calls, open, invokeAs, advance: (ms: number) => a.rt.world.advance(ms) };
}
const stateOf = (host: Element) => host.querySelector('[data-ft-auditor-page]')!.getAttribute('data-ft-state');
const keys = (host: Element) => [...host.querySelectorAll('[data-ft-auw-key]')].map((b) => b.getAttribute('data-ft-auw-key'));

describe('page context detection and state mapping (pure)', () => {
  it('only the jira:globalPage module selects the auditor page; the gadget, admin page, missing or hostile contexts keep the administrator flow', () => {
    expect(isAuditorPageContext({ extension: { type: 'jira:globalPage' } })).toBe(true);
    for (const c of [null, undefined, {}, { extension: null }, { extension: { type: 'jira:adminPage' } }, { extension: { type: 'jira:dashboardGadget' } }, { extension: { type: ['jira:globalPage'] } }, 'jira:globalPage']) expect(isAuditorPageContext(c)).toBe(false);
  });
  it('unknown or malformed answers fail closed to NOT_AUTHORISED', () => {
    expect(auditorPageStateOf(null)).toBe('NOT_AUTHORISED'); expect(auditorPageStateOf({ ok: false })).toBe('NOT_AUTHORISED'); expect(auditorPageStateOf({ ok: false, debugCode: 'SOMETHING_NEW' })).toBe('NOT_AUTHORISED');
    expect(auditorPageStateOf({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' })).toBe('EXPIRED'); expect(auditorPageStateOf({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' })).toBe('REVOKED');
  });
});

describe('ordinary non-administrator through the real registry guard', () => {
  it('with a grant: shows my access (classes, read-only, expiry), only the allowed lists, no export; the read sends no scope; admin-only keys are never called', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'AUDIT_HISTORY'] }); const host = await s.open();
    expect(stateOf(host)).toBe('AUTHORISED');
    expect(host.textContent).toMatch(/read-only/); expect(host.textContent).toMatch(/SNAPSHOTS, AUDIT_HISTORY|AUDIT_HISTORY, SNAPSHOTS/); expect(host.textContent).toMatch(/ends 20\d\d-\d\d-\d\dT/);
    expect(keys(host).sort()).toEqual(['ft_auditorAudit_v1', 'ft_auditorDecisions_v1', 'ft_auditorSnapshots_v1']);
    expect(host.querySelector('[data-ft-auw-export]')).toBeNull();
    (host.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]') as HTMLButtonElement).click(); await until(() => /Shown below/.test(host.querySelector('[data-ft-auw-status]')!.textContent ?? ''), 'list shown');
    expect(s.calls.find(([k]) => k === 'ft_auditorSnapshots_v1')![1]).toEqual({});
    expect(s.calls.map(([k]) => k).every((k) => k.startsWith('ft_auditor') && !['ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorGrantList_v1', 'ft_auditorScopeReduce_v1'].includes(k))).toBe(true);
    // a class outside the grant is refused by the SERVER even if a client asked for it
    const r = await s.invokeAs()('ft_auditorRemediation_v1', {}); expect(r).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
  }, 120000);

  it('with an export grant: the scoped download button appears; without one it does not', async () => {
    const s = await setup(); await s.grant({ classes: ALL, exportAllowed: true }); const host = await s.open();
    expect(host.querySelector('[data-ft-auw-export]')).not.toBeNull(); expect(keys(host)).toContain('ft_auditorPacks_v1');
  }, 120000);

  it('unauthorised (never granted): a clear refusal state, no evidence controls, server words', async () => {
    const s = await setup(); const host = await s.open();
    expect(stateOf(host)).toBe('NOT_AUTHORISED'); expect(host.querySelector('[data-ft-auditor-refusal="NOT_AUTHORISED"]')!.textContent).toMatch(/Auditor access is required.*Ask a Jira administrator/);
    expect(keys(host)).toEqual([]); expect(host.querySelector('[data-ft-auw-export]')).toBeNull();
  }, 120000);

  it('another account that was not granted gets the same generic refusal (no hint that a grant exists for someone else)', async () => {
    const s = await setup(); await s.grant(); const host = await s.open({ accountId: 'SYN_stranger' }); const text = host.querySelector('[data-ft-auditor-refusal]')!.textContent;
    expect(stateOf(host)).toBe('NOT_AUTHORISED'); const none = await (await setup()).open(); expect(none.querySelector('[data-ft-auditor-refusal]')!.textContent).toBe(text);
  }, 120000);

  it('expired: after the end date the page shows the expired state and no controls', async () => {
    const s = await setup(); await s.grant({ expiresAtUtc: iso(s.now() + 2 * DAY) }); expect(stateOf(await s.open())).toBe('AUTHORISED');
    await s.advance(3 * DAY); const host = await s.open();
    expect(stateOf(host)).toBe('EXPIRED'); expect(host.textContent).toMatch(/has expired/); expect(keys(host)).toEqual([]);
  }, 120000);

  it('revoked: the page shows the withdrawn state; revoke while the page is open: the next click shows it and the page switches state', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'] }); const host = await s.open(); expect(stateOf(host)).toBe('AUTHORISED');
    expect(await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' })).toMatchObject({ ok: true });
    (host.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]') as HTMLButtonElement).click();
    await until(() => stateOf(host) === 'REVOKED' || stateOf(host) === 'NOT_AUTHORISED', 'state switch');
    expect(stateOf(host)).toBe('REVOKED'); expect(host.textContent).toMatch(/withdrawn/); expect(keys(host)).toEqual([]);
    const fresh = await s.open(); expect(stateOf(fresh)).toBe('REVOKED');
  }, 120000);

  it('cross-installation: a grant on this installation gives nothing from another installation (generic refusal, no evidence)', async () => {
    const s = await setup(); await s.grant({ classes: ALL, exportAllowed: true }); const host = await s.open({ cloudId: CLOUD_B });
    expect(stateOf(host)).toBe('NOT_AUTHORISED'); expect(keys(host)).toEqual([]); expect(host.querySelector('[data-ft-auw-export]')).toBeNull();
  }, 120000);

  it('no verified identity: refused (nothing shown)', async () => {
    const s = await setup(); await s.grant(); const host = await s.open({ accountId: null }); expect(stateOf(host)).toBe('NOT_AUTHORISED'); expect(keys(host)).toEqual([]);
  }, 120000);

  it('feature switch OFF: the page says so and shows nothing, even with a stored grant', async () => {
    const s = await setup('OFF'); const host = await s.open(); expect(stateOf(host)).toBe('DISABLED'); expect(host.textContent).toMatch(/not enabled/);
  }, 120000);

  it('scope reduced mid-session: export removed while the page is open is refused by the server, nothing is downloaded, and Refresh shows the narrowed scope', async () => {
    const s = await setup(); await s.asAdmin('ft_startCollectionJob_v1', { clientRequestId: rid('job-acc') });
    await s.grant({ classes: ALL, exportAllowed: true }); const host = await s.open(); expect(host.querySelector('[data-ft-auw-export]')).not.toBeNull();
    const url = vi.fn(() => 'blob:x'); (URL as any).createObjectURL = url;
    expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', exportAllowed: false })).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    (host.querySelector('[data-ft-auw-export]') as HTMLButtonElement).click();
    await until(() => /read-only: export has not been authorised|export/i.test(host.querySelector('[data-ft-auw-status]')?.textContent ?? ''), 'export refused');
    expect(url).not.toHaveBeenCalled();
    (host.querySelector('[data-ft-auw-reload]') as HTMLButtonElement).click(); await until(() => !host.querySelector('[data-ft-auw-export]') && !!host.querySelector('[data-ft-auditor-workspace]'), 'narrowed view');
    expect(host.textContent).not.toMatch(/with evidence pack download authorised/);
  }, 120000);

  it('scope reduced mid-session (class dropped): the dropped list is refused in the server\'s words and a refresh no longer offers it', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY'], exportAllowed: false }); const host = await s.open();
    expect(keys(host)).toContain('ft_auditorAudit_v1');
    expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['SNAPSHOTS', 'PACKS'] })).toMatchObject({ ok: true });
    (host.querySelector('[data-ft-auw-key="ft_auditorAudit_v1"]') as HTMLButtonElement).click(); await until(() => /does not include this evidence/.test(host.querySelector('[data-ft-auw-status]')?.textContent ?? ''), 'out of scope');
    (host.querySelector('[data-ft-auw-reload]') as HTMLButtonElement).click(); await until(() => !keys(host).includes('ft_auditorAudit_v1') && keys(host).length > 0, 'refreshed');
    expect(keys(host).sort()).toEqual(['ft_auditorPacks_v1', 'ft_auditorSnapshots_v1']);
  }, 120000);

  it('text only: a hostile server string never becomes markup', async () => {
    document.body.innerHTML = ''; const host = document.createElement('main'); document.body.appendChild(host);
    mountAuditorPage(host, (async () => ({ ok: false, debugCode: 'X', reason: '<img src=x onerror=alert(1)>', nextStep: '<script>1</script>' })) as never); await flush();
    expect(host.querySelector('img,script')).toBeNull(); expect(host.textContent).toContain('<img src=x');
  });
});
