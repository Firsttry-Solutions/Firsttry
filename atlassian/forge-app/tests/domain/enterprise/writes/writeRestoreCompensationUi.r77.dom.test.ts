// @vitest-environment jsdom
/** Restore panel (R77 WRITE C2) compensating clean-up affordance: shown only for completed, read-back-confirmed items; the proposal carries the restore plan hash and the exact field; each refusal renders fixed plain text; the click never executes anything. Fake invoke = the real restore handlers, and a RECORDING stub for the clean-up journey (its own behaviour is tested in restoreCompensationLink.r77.test.ts). */
import { describe, it, expect } from 'vitest';
import { wireWriteRestore } from '../../../../src/gadget-ui/src/governance/writeRestore';
import { writeRestoreFieldModule } from '../../../../src/resolvers/enterprise/modules/writeRestoreField';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { compensationRefusalText } from '../../../../src/gadget-ui/src/governance/cardExplain';
import { actorOf, makeDeps } from '../../../support/r77/writeFakes.mts';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function world(who: { n: number }) {
  const h = makeDeps(); const seen: { key: string; payload: any }[] = []; const journey: { propose: any } = { propose: { ok: true, data: { view: { changeId: 'wc_' + 'a'.repeat(32) }, recommendation: { recId: 'rec_' + 'b'.repeat(32) } } } };
  const call = () => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who.n) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { clock: { nowMs: () => h.clock.t }, flagEnv: () => h.env, audit: { append: (i: any) => h.audit.append(i) }, writeRestore: { store: h.store, port: () => h.port, killSwitchAllows: async () => h.kill.allow, setSwitch: async (on: boolean) => { h.kill.allow = on; return on; }, proposerOf: async (id: string) => (h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null } } } as any);
  const invoke = async (key: string, payload: Record<string, unknown>) => {
    seen.push({ key, payload });
    if (key === 'ft_opsJourneyGet_v1') return { ok: true, data: { effectsHash: 'e'.repeat(64) } };
    if (key === 'ft_opsJourneyPropose_v1') return journey.propose;
    return writeRestoreFieldModule.resolvers[key]({ payload }, call());
  };
  document.body.innerHTML = ''; const root = wireWriteRestore(invoke, document)!; return { h, root, seen, journey, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement) => { el.click(); await flush(); };
/** propose + approve + (optionally) run the restore of one field */
async function restore(w: ReturnType<typeof world>, who: { n: number }, run: boolean) {
  await open(w.root); (w.q('ft-wrf-ids') as HTMLTextAreaElement).value = 'customfield_10001'; (w.q('ft-wrf-ack') as HTMLInputElement).checked = true; await click(w.q('ft-wrf-propose')); who.n = 2; await click(w.q('ft-wrf-approve'));
  if (run) { (w.q('ft-wrf-typed') as HTMLInputElement).value = 'RESTORE 1 FIELDS'; await click(w.q('ft-wrf-run')); }
}
const compBtn = (): HTMLElement | null => document.getElementById('ft-wrf-comp-customfield_10001');

describe('restore panel: compensating clean-up affordance', () => {
  it('is shown only for a COMPLETED restore with a read-back-confirmed item (not planned, not approved, not unconfirmed)', async () => {
    const who = { n: 1 }; const w = world(who); await restore(w, who, false); expect(w.q('ft-wrf-change-host').textContent).toMatch(/APPROVED/); expect(compBtn()).toBeNull();
    (w.q('ft-wrf-typed') as HTMLInputElement).value = 'RESTORE 1 FIELDS'; await click(w.q('ft-wrf-run')); expect(w.q('ft-wrf-change-host').textContent).toMatch(/COMPLETED/); expect(compBtn()).not.toBeNull(); expect(compBtn()!.textContent).toBe('Propose compensating clean-up');
  });
  it('an unconfirmed (VERIFY_FAILED) restore offers no compensation', async () => {
    const who = { n: 1 }; const w = world(who); w.h.port.script = (op) => (op === 'restore' ? { status: 'OK', value: null } : undefined); await restore(w, who, true); expect(w.q('ft-wrf-change-host').textContent).toMatch(/VERIFY_FAILED/); expect(compBtn()).toBeNull();
  });
  it('the click proposes only: the request carries the restore change id, its plan hash and the exact field; success is worded as a proposal subject to approval, never as a rollback; nothing is executed', async () => {
    const who = { n: 1 }; const w = world(who); await restore(w, who, true); const cid = (w.q('ft-wrf-cid') as HTMLInputElement).value; const ph = w.h.store.rows.get(`${scopeDigestOf('tenant-A')}|${cid}`)!.record.planHash;
    await click(compBtn()!); const prop = w.seen.filter((s) => s.key === 'ft_opsJourneyPropose_v1'); expect(prop).toHaveLength(1);
    expect(prop[0].payload).toEqual({ fieldId: 'customfield_10001', acknowledgeEffects: 'e'.repeat(64), compensates: { restoreChangeId: cid, restorePlanHash: ph } });
    const out = document.querySelector('[data-ft-wrf-comp-out="customfield_10001"]')!.textContent!; expect(out).toMatch(/proposed for the Jira trash/); expect(out).toMatch(/not an automatic rollback/); expect(out).toMatch(/different administrator/); expect(out).toMatch(/nothing has been changed in Jira/i);
    expect(w.seen.some((s) => /Execute|Approve/.test(s.key) && s.key.startsWith('ft_opsJourney'))).toBe(false); expect(w.h.port.calls.filter((c) => c.op === 'restore')).toHaveLength(1);   // the one original restore; nothing else written
  });
  it('every refusal renders its fixed plain-language text (no raw server text)', async () => {
    const codes = ['COMPENSATION_PLAN_HASH_MISMATCH', 'COMPENSATION_FIELD_CHANGED_SINCE_RESTORE', 'COMPENSATION_FIELD_NOW_IN_USE', 'COMPENSATION_RESTORE_NOT_COMPLETED', 'COMPENSATION_NOT_A_RESTORE', 'COMPENSATION_FIELD_NOT_ACTIVE', 'FIELD_REFERENCED_BY_FILTER', 'ENTERPRISE_ADAPTER_NOT_WIRED'];
    const who = { n: 1 }; const w = world(who); await restore(w, who, true);
    for (const code of codes) {
      w.journey.propose = { ok: false, code, message: 'SERVER TEXT MUST NOT APPEAR' }; await click(compBtn()!); const t = document.querySelector('[data-ft-wrf-comp-out="customfield_10001"]')!.textContent!;
      expect(t).toBe(compensationRefusalText(code)); expect(t).not.toMatch(/SERVER TEXT|^The clean-up could not be proposed/);
    }
    w.journey.propose = { ok: false, code: 'SOMETHING_NEW' }; await click(compBtn()!); expect(document.querySelector('[data-ft-wrf-comp-out="customfield_10001"]')!.textContent).toMatch(/could not be proposed \(SOMETHING_NEW\)\. Nothing was changed/);
    expect(document.querySelector('[data-ft-wrf-comp-out="customfield_10001"]')!.textContent).not.toMatch(/rolled back|rollback complete/i);
  });
});
