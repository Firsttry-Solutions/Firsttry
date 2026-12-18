// @vitest-environment jsdom
/** Gadget screens of the field restore (R77 WRITE C2): presentation only; every decision is the resolver's. Fake invoke = the real module handlers over the fake port and store. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wireWriteRestore } from '../../../../src/gadget-ui/src/governance/writeRestore';
import { writeRestoreFieldModule } from '../../../../src/resolvers/enterprise/modules/writeRestoreField';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, makeDeps } from '../../../support/r77/writeFakes.mts';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function world(who: { n: number }, over: { wired?: boolean } = {}) {
  const h = makeDeps();
  const call = () => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who.n) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { clock: { nowMs: () => h.clock.t }, flagEnv: () => h.env, audit: { append: (i: any) => h.audit.append(i) }, ...(over.wired === false ? {} : { writeRestore: { store: h.store, port: () => h.port, killSwitchAllows: async () => h.kill.allow, setSwitch: async (on: boolean) => { h.kill.allow = on; return on; }, proposerOf: async (id: string) => (h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null } }) } } as any);
  const invoke = async (key: string, payload: Record<string, unknown>) => writeRestoreFieldModule.resolvers[key]({ payload }, call());
  document.body.innerHTML = ''; const root = wireWriteRestore(invoke, document)!; return { h, root, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement) => { el.click(); await flush(); };

describe('write-restore screens', () => {
  it('requests nothing until opened; unwired build shows "not available" and no control', async () => {
    const who = { n: 1 }; const w = world(who, { wired: false }); expect(w.h.port.calls).toHaveLength(0); await open(w.root); expect(w.q('ft-wrf-status').textContent).toMatch(/not available in this installation/i); expect(document.querySelectorAll('button')).toHaveLength(0);
  });
  it('shows the verified and UNKNOWN effects first; refuses to propose without the acknowledgement; full two-administrator flow with typed confirmation; says "restored" only for read-back confirmed items', async () => {
    const who = { n: 1 }; const w = world(who); await open(w.root); const text = () => document.body.textContent!;
    expect(w.root.querySelector('[data-ft-wrf-effects]')!.textContent).toMatch(/UNKNOWN: Restoring MAY widen access/); expect(text()).toMatch(/not a backup and not an undo/i);
    (w.q('ft-wrf-ids') as HTMLTextAreaElement).value = 'customfield_10001\ncustomfield_10002'; await click(w.q('ft-wrf-propose')); expect(w.q('ft-wrf-status').textContent).toMatch(/acknowledgement/i); expect(w.h.store.rows.size).toBe(0);
    (w.q('ft-wrf-ack') as HTMLInputElement).checked = true; await click(w.q('ft-wrf-propose')); expect(w.q('ft-wrf-status').textContent).toMatch(/Nothing has been changed/); expect(w.q('ft-wrf-change-host').textContent).toMatch(/PLANNED/); expect(w.q('ft-wrf-change-host').textContent).toMatch(/DIFFERENT administrator/);
    await click(w.q('ft-wrf-approve')); expect(w.q('ft-wrf-status').textContent).toMatch(/SELF_APPROVAL_PROHIBITED/);
    who.n = 2; await click(w.q('ft-wrf-approve')); expect(w.q('ft-wrf-status').textContent).toMatch(/Approved/);
    await click(w.q('ft-wrf-dry')); expect(w.q('ft-wrf-status').textContent).toMatch(/2 field\(s\) would be restored\. Nothing was changed/); expect(w.h.port.restoreCalls).toHaveLength(0);
    await click(w.q('ft-wrf-run')); expect(w.q('ft-wrf-status').textContent).toMatch(/Type exactly "RESTORE 2 FIELDS"/); expect(w.h.port.restoreCalls).toHaveLength(0);
    (w.q('ft-wrf-typed') as HTMLInputElement).value = 'restore 2 fields'; await click(w.q('ft-wrf-run')); expect(w.h.port.restoreCalls).toHaveLength(0);
    (w.q('ft-wrf-typed') as HTMLInputElement).value = 'RESTORE 2 FIELDS'; await click(w.q('ft-wrf-run')); expect(w.h.port.restoreCalls).toHaveLength(2);
    expect(w.q('ft-wrf-change-host').textContent).toMatch(/restored and confirmed by reading it back/); expect(w.q('ft-wrf-change-host').textContent).toMatch(/Exposure change after restore/); expect(w.q('ft-wrf-change-host').textContent).toMatch(/Nothing here proves access was not widened/); expect(w.q('ft-wrf-change-host').textContent).toMatch(/trash customfield_10002 again/);
  });
  it('a failed or unconfirmed run is never described as restored; kill switch button works; flag off shows no controls', async () => {
    const who = { n: 1 }; const w = world(who); await open(w.root); (w.q('ft-wrf-ids') as HTMLTextAreaElement).value = 'customfield_10001'; (w.q('ft-wrf-ack') as HTMLInputElement).checked = true; await click(w.q('ft-wrf-propose')); who.n = 2; await click(w.q('ft-wrf-approve'));
    w.h.port.script = (op) => (op === 'restore' ? { status: 'OK', value: null } : undefined);   // 204 without effect
    (w.q('ft-wrf-typed') as HTMLInputElement).value = 'RESTORE 1 FIELDS'; await click(w.q('ft-wrf-run')); const t = w.q('ft-wrf-change-host').textContent!; expect(t).toMatch(/VERIFY_FAILED/); expect(t).not.toMatch(/restored and confirmed/); expect(w.q('ft-wrf-status').textContent).toMatch(/NOT confirmed restored/);
    await click(w.q('ft-wrf-off')); expect(w.h.kill.allow).toBe(false); expect(w.q('ft-wrf-status').textContent).toMatch(/Switched off/);
    const f = world({ n: 1 }); f.h.env.ENTERPRISE_WRITE_RESTORE_FIELD = undefined; await open(f.root); expect(f.root.textContent).toMatch(/not enabled in this deployment/); expect(f.root.querySelector('#ft-wrf-propose')).toBeNull();
  });
  it('source: text only (no innerHTML), no timers, no browser storage, only the seven restore keys plus the two read/propose keys of the compensating clean-up link', () => {
    const src = readFileSync(join(__dirname, '../../../../src/gadget-ui/src/governance/writeRestore.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''); expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setTimeout|setInterval|localStorage|sessionStorage|eval\(|document\.write/);
    expect([...new Set([...src.matchAll(/'(ft_[A-Za-z]+_v1)'/g)].map((m) => m[1]))].sort()).toEqual(['ft_opsJourneyGet_v1', 'ft_opsJourneyPropose_v1', 'ft_writeRestoreFieldApprove_v1', 'ft_writeRestoreFieldCancel_v1', 'ft_writeRestoreFieldDisable_v1', 'ft_writeRestoreFieldEnable_v1', 'ft_writeRestoreFieldExecute_v1', 'ft_writeRestoreFieldGet_v1', 'ft_writeRestoreFieldPropose_v1']);
  });
});
