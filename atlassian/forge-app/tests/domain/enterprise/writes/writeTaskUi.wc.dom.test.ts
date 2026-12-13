// @vitest-environment jsdom
/** Gadget screens of the corrective-task workflow (R77 WC-C1): presentation only; every decision is the resolver's. Fake invoke = the real module handlers over the fake port and store. */
import { describe, it, expect } from 'vitest';
import { wireWriteTask } from '../../../../src/gadget-ui/src/governance/writeTask';
import { createWriteCreateTaskModule } from '../../../../src/resolvers/enterprise/modules/writeCreateTask';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, makeTaskDeps } from '../../../support/r77/writeFakes.mts';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const FINDING = `rvw_${'c'.repeat(32)}`;
function world(who: { n: number }, over: { wired?: boolean; env?: Record<string, string | undefined> } = {}) {
  const h = makeTaskDeps(over.env ? { env: over.env } : {}); const links: any[] = [];
  const MOD = createWriteCreateTaskModule(async (r: any) => { links.push(r); return { ok: true, data: {} }; });
  const call = () => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who.n) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { clock: { nowMs: () => h.clock.t }, flagEnv: () => h.env, audit: { append: (i: any) => h.audit.append(i) }, ...(over.wired === false ? {} : { writeCreateTask: { store: h.store, port: () => h.port, killSwitchAllows: async () => h.kill.allow, setSwitch: async (on: boolean) => { h.kill.allow = on; return on; }, proposerOf: async (id: string) => (h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null } }) } }) as any;
  const invoke = async (key: string, payload: Record<string, unknown>) => MOD.resolvers[key]({ payload }, call());
  document.body.innerHTML = ''; const root = wireWriteTask(invoke, document)!; return { h, root, links, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement) => { el.click(); await flush(); };
const set = (el: HTMLElement, v: string) => { (el as HTMLInputElement).value = v; };

describe('write-task screens', () => {
  it('requests nothing until opened; an unwired build shows "not available" and no control', async () => {
    const w = world({ n: 1 }, { wired: false }); expect(w.h.port.calls).toHaveLength(0); await open(w.root); expect(w.q('ft-wct-status').textContent).toMatch(/not available in this installation/i); expect(document.querySelectorAll('button')).toHaveLength(0);
  });
  it('flag off shows the disabled state and no control to propose', async () => {
    const w = world({ n: 1 }, { env: {} }); await open(w.root); expect(document.body.textContent).toMatch(/not enabled in this deployment/); expect(document.getElementById('ft-wct-propose')).toBeNull();
  });
  it('full two-administrator flow with the typed confirmation; says created only after the read-back; never says the finding is resolved; link goes through the existing confirmation', async () => {
    const who = { n: 1 }; const w = world(who); await open(w.root); const text = () => document.body.textContent!;
    expect(text()).toMatch(/not evidence that the finding is resolved/i);
    set(w.q('ft-wct-project'), 'OPS'); set(w.q('ft-wct-type'), '10002'); set(w.q('ft-wct-summary'), 'Remove the unused field'); set(w.q('ft-wct-finding'), FINDING); await click(w.q('ft-wct-propose'));
    expect(w.q('ft-wct-status').textContent).toMatch(/Nothing has been created in Jira/); expect(w.q('ft-wct-change-host').textContent).toMatch(/PLANNED/); expect(w.h.port.createCalls).toHaveLength(0);
    await click(w.q('ft-wct-approve')); expect(w.q('ft-wct-status').textContent).toMatch(/SELF_APPROVAL_PROHIBITED/);
    who.n = 2; await click(w.q('ft-wct-approve')); expect(w.q('ft-wct-status').textContent).toMatch(/Approved/);
    await click(w.q('ft-wct-dry')); expect(w.q('ft-wct-status').textContent).toMatch(/Nothing was created/); expect(w.h.port.createCalls).toHaveLength(0);
    await click(w.q('ft-wct-run')); expect(w.q('ft-wct-status').textContent).toMatch(/Type exactly "CREATE 1 TASK"/); expect(w.h.port.createCalls).toHaveLength(0);
    set(w.q('ft-wct-typed'), 'create 1 task'); await click(w.q('ft-wct-run')); expect(w.h.port.createCalls).toHaveLength(0);
    set(w.q('ft-wct-typed'), 'CREATE 1 TASK'); await click(w.q('ft-wct-run')); expect(w.h.port.createCalls).toHaveLength(1);
    expect(w.q('ft-wct-change-host').textContent).toMatch(/created and confirmed by reading it back/); expect(w.q('ft-wct-change-host').textContent).toMatch(/NOT evidence that the finding is resolved/); expect(text()).not.toMatch(/finding (is|was) (resolved|remediated|fixed)\b(?! *\.)/i);
    const key = [...w.h.port.issues.keys()][0]; w.h.port.issues.set(key, { ...w.h.port.issues.get(key)!, id: '10777' }); await click(w.q('ft-wct-link')); expect(w.q('ft-wct-status').textContent).toMatch(/NOT counted as remediated/); expect(w.links).toHaveLength(1);
  });
  it('an ambiguous run is described as not confirmed; reconcile adopts the marked issue; the kill switch button works', async () => {
    const who = { n: 1 }; const w = world(who); w.h.port.applyThenError = true; await open(w.root);
    set(w.q('ft-wct-project'), 'OPS'); set(w.q('ft-wct-type'), '10002'); set(w.q('ft-wct-summary'), 'Remove the unused field'); set(w.q('ft-wct-finding'), FINDING); await click(w.q('ft-wct-propose')); who.n = 2; await click(w.q('ft-wct-approve'));
    set(w.q('ft-wct-typed'), 'CREATE 1 TASK'); await click(w.q('ft-wct-run')); expect(w.q('ft-wct-status').textContent).toMatch(/UNKNOWN_OUTCOME.*NOT confirmed/); expect(w.q('ft-wct-change-host').textContent).toMatch(/not known whether the issue was created/);
    await click(w.q('ft-wct-reconcile')); expect(w.q('ft-wct-status').textContent).toMatch(/Reconciled: COMPLETED/); expect(w.h.port.createCalls).toHaveLength(1);
    await click(w.q('ft-wct-off')); expect(w.h.kill.allow).toBe(false); expect(w.q('ft-wct-status').textContent).toMatch(/Switched off|SWITCHED_OFF|switched off/i);
  });
});
