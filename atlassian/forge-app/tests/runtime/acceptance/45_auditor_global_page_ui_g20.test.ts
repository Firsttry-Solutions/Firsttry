// @vitest-environment jsdom
/**
 * G20 non-administrator entry point (LOCAL_PROVEN, simulated platform context; NOT hosted): the REAL gadget UI module (mountAuditorAccess, the code the jira:globalPage variant serves) driven through the REAL
 * enterprise resolver registry with a NON-ADMINISTRATOR context (the scripted administrator probe says NOT_ADMIN for the auditor). Default-deny, scoped evidence, expiry, revocation, the export restrictions
 * and installation isolation are observed in the DOM the person would see. Synthetic actors only.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { mountAuditorAccess } from '../../../src/gadget-ui/src/governance/auditorAccess';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const SLOW_MS = Number(process.env.FT_TEST_RESOLVER_DELAY_MS ?? '0');   // artificially delayed resolver (cold start) for the slowed run: FT_TEST_RESOLVER_DELAY_MS=40

async function setup(auditors: 'ON' | 'OFF' = 'ON') {
  const w = await world({ identity: 'ON', auditors }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const as = async (admin: boolean, accountId: string, key: string, payload: Record<string, unknown> = {}) => { a.transport.script = admin ? 'ADMIN' : 'NOT_ADMIN'; try { return await a.call(key, payload, { accountId } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (over: Record<string, unknown> = {}) => as(true, 'SYN_admin', 'ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  /** The page of a person: every UI call is a resolver call made as that person, with no administrator rights unless `admin`. */
  const open = async (who: { accountId: string; admin?: boolean }, delayMs = SLOW_MS) => {
    const host = document.createElement('div'); document.body.appendChild(host);
    const calls: string[] = []; const pending = new Set<Promise<unknown>>();
    // Completion is observed, not guessed: every resolver call the UI makes is tracked until it resolves, then the UI's own continuation (render) runs on the next macrotask.
    const invoke = (key: string, payload: Record<string, unknown>) => {
      const p = (async () => { if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs)); calls.push(key); return as(who.admin === true, who.accountId, key, payload); })();
      pending.add(p); void p.then(() => pending.delete(p), () => pending.delete(p)); return p;
    };
    const settle = async () => { let quiet = 0; for (let i = 0; i < 2000 && quiet < 3; i++) { if (pending.size > 0) { await Promise.allSettled([...pending]); quiet = 0; } else quiet++; await tick(); } if (pending.size > 0) throw new Error('UI did not settle: a resolver call is still in flight'); };
    mountAuditorAccess(host, invoke as never, document);
    await settle();
    return { host, calls, settle, text: () => host.textContent ?? '', workspace: () => host.querySelector('[data-ft-auditor-workspace]'), grants: () => host.querySelector('[data-ft-auditor-grants]'), click: async (sel: string) => { (host.querySelector(sel) as HTMLElement).click(); await settle(); } };
  };
  return { a, w, now, as, grant, open };
}

describe('G20 auditor page for a non-administrator, through the real UI and resolver', () => {
  it('default-deny: a person with no grant sees nothing (no workspace, no grant management) and no evidence is returned', async () => {
    const s = await setup(); const p = await s.open({ accountId: 'SYN_auditor' });
    expect(p.workspace()).toBeNull(); expect(p.grants()).toBeNull(); expect(p.text()).toBe('');
  }, 120000);

  it('feature switch OFF (the default): even a stored grant shows nothing', async () => {
    const on = await setup(); expect(await on.grant()).toMatchObject({ ok: true });
    const off = await setup('OFF'); const p = await off.open({ accountId: 'SYN_auditor' }); expect(p.workspace()).toBeNull(); expect(p.text()).toBe('');
  }, 120000);

  it('a granted auditor (not an administrator) sees the read-only workspace, not grant management, and can open only the granted class', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'] });
    const p = await s.open({ accountId: 'SYN_auditor' });
    expect(p.workspace()).not.toBeNull(); expect(p.grants()).toBeNull();
    expect(p.text()).toMatch(/read-only/i);
    expect(p.host.querySelector('[data-ft-auw-key="ft_auditorSnapshots_v1"]')).not.toBeNull();
    expect(p.host.querySelector('[data-ft-auw-key="ft_auditorAudit_v1"]')).toBeNull();
    expect(p.host.querySelector('[data-ft-auw-key="ft_auditorRemediation_v1"]')).toBeNull();
    expect(p.host.querySelector('[data-ft-auw-export]')).toBeNull();                       // export was not granted: no button
    const w0 = s.a.rt.writes(); const j0 = s.a.rt.world.meter.jira.calls;
    await p.click('[data-ft-auw-key="ft_auditorSnapshots_v1"]');
    expect(p.calls).toContain('ft_auditorSnapshots_v1'); expect(p.host.querySelector('[data-ft-auw-status]')!.textContent ?? '').not.toMatch(/could not/i);
    expect(s.a.rt.writes() - w0).toBe(0); expect(s.a.rt.world.meter.jira.calls - j0).toBe(0);
  }, 120000);

  it('the same person cannot reach other classes or the export through the resolver even if the UI is bypassed', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'] });
    expect(await s.as(false, 'SYN_auditor', 'ft_auditorAudit_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.as(false, 'SYN_auditor', 'ft_auditorExportOpen_v1', { runRef: 'x' })).toMatchObject({ ok: false });
    for (const key of ['ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorGrantList_v1']) expect(await s.as(false, 'SYN_auditor', key, {}), key).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  }, 120000);

  it('an export grant shows the download action and a read-only grant never does', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'PACKS'], exportAllowed: true });
    const p = await s.open({ accountId: 'SYN_auditor' }); expect(p.host.querySelector('[data-ft-auw-export]')).not.toBeNull();
  }, 120000);

  it('expiry: after the end date the next page load shows nothing and an already-open page is refused on its next action', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'], expiresAtUtc: iso(s.now() + 2 * DAY) });
    const open = await s.open({ accountId: 'SYN_auditor' }); expect(open.workspace()).not.toBeNull();
    await open.click('[data-ft-auw-key="ft_auditorSnapshots_v1"]');
    expect(open.host.querySelector('[data-ft-auw-out]')!.childNodes.length).toBeGreaterThan(0);   // control: before the end date the same action returns evidence
    open.host.querySelector('[data-ft-auw-out]')!.replaceChildren();
    await s.a.rt.world.advance(3 * DAY);
    await open.click('[data-ft-auw-key="ft_auditorSnapshots_v1"]');
    const st = open.host.querySelector('[data-ft-auw-status]')!.textContent ?? ''; expect(st.length).toBeGreaterThan(0); expect(st).not.toBe('Loading...');
    expect(open.host.querySelector('[data-ft-auw-out]')!.childNodes.length).toBe(0);               // refused: no evidence rendered
    const again = await s.open({ accountId: 'SYN_auditor' }); expect(again.workspace()).toBeNull();
  }, 120000);

  it('revocation: the open page is refused on its next action and a fresh page shows nothing; the grant stays as history for the administrator', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS'] });
    const open = await s.open({ accountId: 'SYN_auditor' }); expect(open.workspace()).not.toBeNull();
    expect(await s.as(true, 'SYN_admin', 'ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' })).toMatchObject({ ok: true });
    await open.click('[data-ft-auw-key="ft_auditorSnapshots_v1"]');
    const st = open.host.querySelector('[data-ft-auw-status]')!.textContent ?? ''; expect(st.length).toBeGreaterThan(0); expect(st).not.toBe('Loading...');
    expect(open.host.querySelector('[data-ft-auw-out]')!.childNodes.length).toBe(0);
    expect(await s.as(false, 'SYN_auditor', 'ft_auditorSnapshots_v1')).toMatchObject({ ok: false });
    expect((await s.open({ accountId: 'SYN_auditor' })).workspace()).toBeNull();
    expect((await s.as(true, 'SYN_admin', 'ft_auditorGrantList_v1')).data.grants[0]).toMatchObject({ grantId: 'ag_1', state: 'REVOKED' });
  }, 120000);

  it('another person (no grant) and an administrator without a grant see no auditor workspace; the administrator sees grant management only', async () => {
    const s = await setup(); await s.grant();
    expect((await s.open({ accountId: 'SYN_someone_else' })).workspace()).toBeNull();
    const adm = await s.open({ accountId: 'SYN_admin', admin: true }); expect(adm.workspace()).toBeNull(); expect(adm.grants()).not.toBeNull();
  }, 120000);
});
