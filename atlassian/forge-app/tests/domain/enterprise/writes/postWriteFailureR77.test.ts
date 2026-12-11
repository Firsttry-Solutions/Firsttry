/**
 * R77 post-write failure paths (C2 restore, C3 trash and the generic engine for C5..C9), through the ACTUAL execution path with fault injection AFTER the platform write has happened.
 * Contract under test:
 *   - success ("ok", state COMPLETED) only after a read-back verified every item AND the outcome record AND final audit were written; otherwise a typed refusal
 *     (AUDIT_UNAVAILABLE with a detail, NEEDS_RECONCILIATION) or an honest non-COMPLETED state (PARTIAL / FAILED / PAUSED), never a thrown exception and never "executed";
 *   - a second execute while the lease is held never re-sends the write (ALREADY_EXECUTING); after the lease the next call RECONCILES BY READ (applied by us or not) and never blind-retries an applied write;
 *   - an outcome whose final audit event is missing is flagged (`finalAuditPending`) in the same write that records it and is repaired by the next execute call;
 *   - an EXECUTING record whose items are all verified (final write lost) is finalised by the next call, not stuck;
 *   - attribution: audit events carry the executing approver, never the proposer; the rollback plan lists only verified items and is never automated;
 *   - diagnostics carry the Error class name only (no message).
 */
import { describe, it, expect } from 'vitest';
import { EFFECTS_HASH as TRASH_EFFECTS, approveTrash, executeTrash, proposeTrash, type PlanView as TrashView } from '../../../../src/domain/enterprise/writes/trashField';
import { EFFECTS_HASH as RESTORE_EFFECTS, approveRestore, executeRestore, proposeRestore, type PlanView as RestoreView } from '../../../../src/domain/enterprise/writes/restoreField';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, ctxOf, makeDeps, makeTrashDeps } from '../../../support/r77/writeFakes.mts';
import { FIXTURES } from '../../../support/r77/governedFixtures.mts';
import { approved as engApproved, makeRig, run as engRun } from '../../../support/r77/governedHarness.mts';

const A = 1, B = 2;
const IDS = ['customfield_10001', 'customfield_10002', 'customfield_10003'];
const LEASE_PLUS = 121_000;

interface Cap {
  name: string; verified: string; itemKind: string; finishedKind: string; make: typeof makeTrashDeps | typeof makeDeps;
  propose(h: any): Promise<any>; approve(h: any, v: any): Promise<any>; exec(h: any, v: any, who?: number): Promise<any>;
  writes(h: any): { id: string; key?: string }[]; done(h: any, id: string): boolean; writeOp: 'trash' | 'restore';
}
const CAPS: Cap[] = [
  { name: 'trashField (C3)', verified: 'TRASHED_VERIFIED', itemKind: 'WRITE_TRASH_FIELD_ITEM', finishedKind: 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', make: makeTrashDeps, writeOp: 'trash',
    propose: (h) => proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: TRASH_EFFECTS, fieldIds: IDS }),
    approve: (h, v: TrashView) => approveTrash(h.deps, ctxOf(B), { changeId: v.changeId, planHash: v.planHash }),
    exec: (h, v: TrashView, who = B) => executeTrash(h.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: TRASH_EFFECTS, actions: ['TRASH_FIELD'], itemCount: v.items.length, fieldIds: v.items.map((i) => i.fieldId) } }),
    writes: (h) => h.port.trashCalls, done: (h, id) => h.port.fields.get(id).state === 'TRASHED' },
  { name: 'restoreField (C2)', verified: 'RESTORED_VERIFIED', itemKind: 'WRITE_RESTORE_FIELD_ITEM', finishedKind: 'WRITE_RESTORE_FIELD_EXECUTION_FINISHED', make: makeDeps, writeOp: 'restore',
    propose: (h) => proposeRestore(h.deps, ctxOf(A), { acknowledgeEffects: RESTORE_EFFECTS, fieldIds: IDS }),
    approve: (h, v: RestoreView) => approveRestore(h.deps, ctxOf(B), { changeId: v.changeId, planHash: v.planHash }),
    exec: (h, v: RestoreView, who = B) => executeRestore(h.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: RESTORE_EFFECTS, actions: ['RESTORE_FIELD'], itemCount: v.items.length } }),
    writes: (h) => h.port.restoreCalls, done: (h, id) => h.port.fields.get(id).state === 'ACTIVE' },
];
class StoreDown extends Error { constructor() { super('SECRET_PAYLOAD jane.doe@example.com'); this.name = 'StoreDown'; } }
const rec = (h: any, v: any) => h.store.rows.get(`${scopeDigestOf('tenant-A')}|${v.changeId}`).record as any;
async function setup(c: Cap) { const h: any = c.make(); const p = await c.propose(h); if (!p.ok) throw new Error(p.code); const a = await c.approve(h, p.view); if (!a.ok) throw new Error(a.code); return { h, view: a.view }; }

for (const c of CAPS) {
  describe(`${c.name}: failure AFTER the platform write`, () => {
    it('audit of the first item fails after its verified write: typed AUDIT_UNAVAILABLE (never ok), nothing further written, record PARTIAL with the verified item and a non-automated rollback of only that item, replay re-sends nothing', async () => {
      const { h, view } = await setup(c); h.audit.failWith = new Error('down'); h.audit.failKind = c.itemKind;
      const r = await c.exec(h, view); expect(r).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' }); expect(r.ok).toBe(false);
      expect(c.writes(h)).toHaveLength(1); expect(c.done(h, IDS[0])).toBe(true); expect(c.done(h, IDS[1])).toBe(false);
      const stored = rec(h, view); expect(stored.state).toBe('PARTIAL'); expect(stored.items.map((i: any) => i.status)).toEqual([c.verified, 'NOT_ATTEMPTED', 'NOT_ATTEMPTED']);
      expect(stored.rollback.automated).toBe(false); expect(stored.rollback.steps).toHaveLength(1); expect(stored.rollback.steps[0].fieldId).toBe(IDS[0]);
      h.audit.failWith = null; const n = h.port.calls.length;
      const replay = await c.exec(h, view); expect(replay).toMatchObject({ ok: true, replayed: true, view: { state: 'PARTIAL' } }); expect(h.port.calls).toHaveLength(n);
    });
    it('the final status write is ALSO lost (audit fails, then the store fails): reported in the refusal detail, record stays EXECUTING with its lease, a retry inside the lease sends nothing, after the lease it reconciles by read and finishes', async () => {
      const { h, view } = await setup(c); h.audit.failWith = new Error('down'); h.audit.failKind = c.itemKind;
      const realReplace = h.store.replace.bind(h.store); let armed = false;
      h.store.replace = async (...a: any[]) => { if (armed) throw new StoreDown(); return realReplace(...a); };
      const origAppend = h.audit.append.bind(h.audit); h.audit.append = async (i: any) => { try { return await origAppend(i); } catch (e) { armed = true; throw e; } };   // the store goes down right after the audit failure
      const r = await c.exec(h, view); expect(r).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' }); expect(r.detail).toMatch(/FINAL_STATUS_WRITE_FAILED:STORE_ERROR/); expect(JSON.stringify(r)).not.toMatch(/SECRET|jane\.doe/);
      expect(rec(h, view).state).toBe('EXECUTING'); expect(rec(h, view).items[0].status).toBe(c.verified);   // the item was verified and persisted before the audit; the RUN is never recorded as finished
      armed = false; h.audit.failWith = null; const w = c.writes(h).length;
      expect(await c.exec(h, view)).toMatchObject({ ok: false, code: 'ALREADY_EXECUTING' }); expect(c.writes(h)).toHaveLength(w);   // duplicate-execution prevention
      h.clock.t += LEASE_PLUS; const fin = await c.exec(h, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } });
      expect(c.writes(h).filter((x) => x.id === IDS[0])).toHaveLength(1);   // reconciled by read: the applied write was NOT re-sent
      expect(rec(h, view).items[0]).toMatchObject({ status: c.verified });
    });
    it('the store throws right after the platform write was applied: typed NEEDS_RECONCILIATION (not an exception, not ok); lease blocks a duplicate; after the lease the read reconciles and the run completes without re-sending', async () => {
      const { h, view } = await setup(c); const realReplace = h.store.replace.bind(h.store); let writes = 0;
      h.store.replace = async (...a: any[]) => { if (c.writes(h).length > writes) { writes = c.writes(h).length; if (writes === 1) throw new StoreDown(); } return realReplace(...a); };
      const r = await c.exec(h, view); expect(r).toMatchObject({ ok: false, code: 'NEEDS_RECONCILIATION', detail: 'RECORD_OR_PORT_ERROR:StoreDown' }); expect(JSON.stringify(r)).not.toMatch(/SECRET|jane\.doe/);
      expect(c.done(h, IDS[0])).toBe(true); expect(rec(h, view).state).toBe('EXECUTING'); expect(rec(h, view).items[0].status).toBe('ATTEMPTING');
      h.store.replace = realReplace; const n = c.writes(h).length;
      expect(await c.exec(h, view)).toMatchObject({ ok: false, code: 'ALREADY_EXECUTING' }); expect(c.writes(h)).toHaveLength(n);
      h.clock.t += LEASE_PLUS; const fin = await c.exec(h, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } });
      expect(c.writes(h).filter((x) => x.id === IDS[0])).toHaveLength(1); expect(c.writes(h)).toHaveLength(3); expect(IDS.every((id) => c.done(h, id))).toBe(true);
    });
    it('a port that THROWS after applying the write is NEEDS_RECONCILIATION too; the next call after the lease reads, sees it applied and does not re-send', async () => {
      const { h, view } = await setup(c); h.port.script = (op: string, id: string, _n: number, port: any) => { if (op === c.writeOp && id === IDS[1]) { const f = port.fields.get(id); port.fields.set(id, { ...f, state: c.writeOp === 'trash' ? 'TRASHED' : 'ACTIVE' }); throw new StoreDown(); } return undefined; };
      expect(await c.exec(h, view)).toMatchObject({ ok: false, code: 'NEEDS_RECONCILIATION' }); h.port.script = null; h.clock.t += LEASE_PLUS;
      const fin = await c.exec(h, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); expect(c.writes(h).filter((x) => x.id === IDS[1])).toHaveLength(1);
    });
    it('FINAL audit fails after every item verified: typed AUDIT_UNAVAILABLE / OUTCOME_RECORDED_FINAL_AUDIT_MISSING; the record is COMPLETED with finalAuditPending; while the audit is down a replay refuses (FINAL_AUDIT_STILL_PENDING) and sends nothing; once up the replay repairs it exactly once', async () => {
      const { h, view } = await setup(c); h.audit.failWith = new Error('down'); h.audit.failKind = c.finishedKind;
      const r = await c.exec(h, view); expect(r).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE', detail: 'OUTCOME_RECORDED_FINAL_AUDIT_MISSING' });
      expect(rec(h, view)).toMatchObject({ state: 'COMPLETED', finalAuditPending: 'COMPLETED' }); expect(IDS.every((id) => c.done(h, id))).toBe(true);
      const n = h.port.calls.length;
      expect(await c.exec(h, view)).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE', detail: 'FINAL_AUDIT_STILL_PENDING' }); expect(h.port.calls).toHaveLength(n); expect(rec(h, view).finalAuditPending).toBe('COMPLETED');
      h.audit.failWith = null; const before = h.audit.kinds().filter((k: string) => k === c.finishedKind).length;
      const fixed = await c.exec(h, view); expect(fixed).toMatchObject({ ok: true, replayed: true, view: { state: 'COMPLETED' } }); expect(rec(h, view).finalAuditPending).toBeUndefined();
      expect(h.audit.kinds().filter((k: string) => k === c.finishedKind)).toHaveLength(before + 1); expect(h.audit.events.at(-1).operationId).toMatch(/repair:COMPLETED/);
      await c.exec(h, view); expect(h.audit.kinds().filter((k: string) => k === c.finishedKind)).toHaveLength(before + 1); expect(h.port.calls).toHaveLength(n);   // repaired once, replay stays idempotent
    });
    it('all items verified but the final write was lost (record still EXECUTING): the next call after the lease finalises it as COMPLETED instead of NOTHING_TO_DO forever, with no platform write', async () => {
      const { h, view } = await setup(c); const first = await c.exec(h, view); expect(first.ok).toBe(true);
      const sc = scopeDigestOf('tenant-A'); h.store.tamper(sc, view.changeId, (r: any) => { r.state = 'EXECUTING'; r.leaseUntilMs = h.clock.t - 1; });
      const w = c.writes(h).length; const fin = await c.exec(h, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); expect(c.writes(h)).toHaveLength(w);
    });
    it('a verification read that says the write did not apply is never success: FAILED/VERIFY_FAILED, no rollback entry for it; an ambiguous write whose read ALSO fails is PAUSED (OUTCOME_UNKNOWN), never COMPLETED, and resumes by reading', async () => {
      const a = await setup(c); a.h.port.script = (op: string, id: string, _n: number, port: any) => { if (op === c.writeOp && id === IDS[0]) { return { status: 'OK', value: null }; } return undefined; };   // accepted but nothing changed
      const r = await c.exec(a.h, a.view); expect(r).toMatchObject({ ok: true, view: { state: 'FAILED', reason: 'VERIFY_FAILED' } }); expect(rec(a.h, a.view).rollback).toBeNull(); expect(c.done(a.h, IDS[0])).toBe(false);
      const b = await setup(c); let wrote = false; b.h.port.script = (op: string, id: string) => { if (op === c.writeOp && id === IDS[0]) { wrote = true; return { status: 'ERROR', transient: true }; } if (op === 'read' && id === IDS[0] && wrote) return { status: 'ERROR', transient: true }; return undefined; };
      const p = await c.exec(b.h, b.view); expect(p).toMatchObject({ ok: true, view: { state: 'PAUSED', reason: 'OUTCOME_UNKNOWN' } }); expect(rec(b.h, b.view).items[0].status).toBe('UNKNOWN_OUTCOME');
      b.h.port.script = null; b.h.clock.t += LEASE_PLUS; const fin = await c.exec(b.h, b.view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); const w0 = c.writes(b.h).filter((x) => x.id === IDS[0]); expect(w0).toHaveLength(2); expect(w0[0].key).toBe(w0[1].key);   // the first write never applied (read-confirmed), so the resume re-sends with the SAME idempotency key, only after reading
    });
    it('attribution: every audit event of the execution carries the approver who executed (never the proposer), the proposer cannot execute, and the stored rollback is a described, non-automated plan', async () => {
      const { h, view } = await setup(c); const bad = await c.exec(h, view, A); expect(bad.ok).toBe(false); expect(c.writes(h)).toHaveLength(0);
      expect(await c.exec(h, view)).toMatchObject({ ok: true }); const ev = h.audit.events.filter((e: any) => /EXECUTION_STARTED|ITEM|EXECUTION_FINISHED/.test(e.kind));
      expect(ev.length).toBeGreaterThanOrEqual(5); for (const e of ev) { expect(JSON.stringify(e.attribution)).toContain(actorOf(B).ref); expect(JSON.stringify(e.attribution)).not.toContain(actorOf(A).ref); }
      expect(rec(h, view).rollback).toMatchObject({ automated: false }); expect(rec(h, view).finalAuditPending).toBeUndefined();
    });
  });
}

describe('generic governed engine (C5..C9): failure AFTER the platform write', () => {
  for (const fx of FIXTURES) {
    describe(fx.name, () => {
      it('a store failure right after the first applied write is NEEDS_RECONCILIATION; a retry inside the lease sends nothing; after the lease the read reconciles and the applied write is not re-sent', async () => {
        const { r, view } = await engApproved(fx); const real = r.store.replace.bind(r.store); let thrown = false;
        r.store.replace = async (...a: any[]) => { if (!thrown && r.world.writes().length >= 1) { thrown = true; throw new StoreDown(); } return real(...a); };
        const res: any = await engRun(fx, r, view); expect(res).toMatchObject({ ok: false, code: 'NEEDS_RECONCILIATION', detail: 'RECORD_OR_PORT_ERROR:StoreDown' }); expect(JSON.stringify(res)).not.toMatch(/SECRET|jane\.doe/);
        r.store.replace = real; const n = r.world.writes().length; expect(await engRun(fx, r, view)).toMatchObject({ ok: false, code: 'ALREADY_EXECUTING' }); expect(r.world.writes()).toHaveLength(n);
        r.clock.t += LEASE_PLUS; const fin: any = await engRun(fx, r, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } });
        expect(r.world.applied(0)).toBe(true); expect(r.world.writes().filter((w) => w.idx === 0)).toHaveLength(1);
      });
      it('final audit missing after all items verified: typed refusal with finalAuditPending on the record; repaired exactly once by the next call', async () => {
        const { r, view } = await engApproved(fx); r.audit.failWith = new Error('down'); r.audit.failKind = `${fx.engine.spec.auditPrefix}_EXECUTION_FINISHED`;
        const res: any = await engRun(fx, r, view); expect(res).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE', detail: 'OUTCOME_RECORDED_FINAL_AUDIT_MISSING' });
        const sc = scopeDigestOf('tenant-A'); const stored = () => (r.store.rows.get(`${sc}|${view.changeId}`) as any).record;
        expect(stored()).toMatchObject({ state: 'COMPLETED', finalAuditPending: 'COMPLETED' });
        expect(await engRun(fx, r, view)).toMatchObject({ ok: false, detail: 'FINAL_AUDIT_STILL_PENDING' });
        r.audit.failWith = null; expect(await engRun(fx, r, view)).toMatchObject({ ok: true, replayed: true }); expect(stored().finalAuditPending).toBeUndefined();
        const k = r.audit.kinds().filter((x: string) => x === `${fx.engine.spec.auditPrefix}_EXECUTION_FINISHED`).length; await engRun(fx, r, view); expect(r.audit.kinds().filter((x: string) => x === `${fx.engine.spec.auditPrefix}_EXECUTION_FINISHED`)).toHaveLength(k);
      });
      it('item audit fails after the verified write and the final status write also fails: reported in the refusal detail; record never claims completion', async () => {
        const { r, view } = await engApproved(fx); r.audit.failWith = new Error('down'); r.audit.failKind = `${fx.engine.spec.auditPrefix}_ITEM`;
        const real = r.store.replace.bind(r.store); const origAppend = r.audit.append.bind(r.audit); let armed = false;
        r.audit.append = async (i: any) => { try { return await origAppend(i); } catch (e) { armed = true; throw e; } }; r.store.replace = async (...a: any[]) => { if (armed) throw new StoreDown(); return real(...a); };
        const res: any = await engRun(fx, r, view); expect(res).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' }); expect(res.detail).toMatch(/FINAL_STATUS_WRITE_FAILED:STORE_ERROR/);
        const sc = scopeDigestOf('tenant-A'); expect((r.store.rows.get(`${sc}|${view.changeId}`) as any).record.state).toBe('EXECUTING');
      });
    });
  }
});
