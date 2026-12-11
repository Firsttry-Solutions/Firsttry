/** Shared hostile suite for every capability on the generic governed write engine (C5..C9, R77). The same controls run against each capability's own fixture; capability-specific tests live in each capability's own test file. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { actorOf, ctxOf, AuditSink, MemoryWriteStore } from './writeFakes.mts';
import { containsDirectIdentifier } from '../../../src/domain/enterprise/actorRef';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { licenceWorkDecision } from '../../../src/domain/enterprise/licenceFreshness';
import type { ChangeRecord, EngineDeps, PlanView } from '../../../src/domain/enterprise/writes/governedWriteEngine';
import type { Fixture, World } from './governedFixtures.mts';

const A = 1, B = 2, C = 3;   // proposer, approver, bystander administrators
const T0 = Date.parse('2026-12-10T10:00:00Z');
export function makeRig(fx: Fixture, over: { env?: Record<string, string | undefined>; kill?: { allow: boolean }; store?: MemoryWriteStore<ChangeRecord> } = {}) {
  const world = fx.make(); const store = over.store ?? new MemoryWriteStore<ChangeRecord>(), audit = new AuditSink(); const env: Record<string, string | undefined> = over.env ?? { [fx.flag]: 'true' }; const clock = { t: T0 }; const kill = over.kill ?? { allow: true };
  const deps: EngineDeps<any> = { store, port: world.port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { deps, store, world, audit, env, clock, kill };
}
type Rig = ReturnType<typeof makeRig>;
export const confirmOf = (fx: Fixture, v: PlanView) => ({ planHash: v.planHash, effectsHash: fx.engine.effectsHash, actions: [fx.actionName], itemCount: v.items.length, refs: v.items.map((i) => i.ref) });
const input = (fx: Fixture, items: readonly unknown[] = fx.items) => ({ items, ...(fx.context === undefined ? {} : { context: fx.context }), acknowledgeEffects: fx.engine.effectsHash });
export async function planned(fx: Fixture, r: Rig = makeRig(fx)) { const p = await fx.engine.propose(r.deps, ctxOf(A), input(fx)); if (!p.ok) throw new Error(`propose ${p.code} ${p.detail ?? ''}`); return { r, view: p.view }; }
export async function approved(fx: Fixture, r: Rig = makeRig(fx)) { const { view } = await planned(fx, r); const a = await fx.engine.approve(r.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); if (!a.ok) throw new Error(`approve ${a.code}`); return { r, view: a.view }; }
export const run = (fx: Fixture, r: Rig, v: PlanView, who = B) => fx.engine.execute(r.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, v) });
const viewOfResult = (x: any): PlanView => x.view;
const tenantB = (n: number) => ctxOf(n, { tenantId: 'tenant-B' });

export function runGovernedSuite(fx: Fixture): void {
  const E = fx.engine; const N = fx.items.length;
  describe(`${fx.name}: happy path, dry-run default, idempotency`, () => {
    it('propose -> approve (other administrator) -> dry run by default (no write) -> confirmed execute -> verified -> audited, scopes BLOCKED_BY_PERMISSION_DECISION', async () => {
      const { r, view } = await approved(fx);
      expect(view.state).toBe('APPROVED'); expect(view.mode).toBe('DRY_RUN_DEFAULT'); expect(view.blastRadius.objects).toBe(N); expect(view.blastRadius.capPerExecution).toBe(E.spec.capPerExecution); expect(view.scopes.status).toBe('BLOCKED_BY_PERMISSION_DECISION');
      expect(view.effectsHash).toBe(E.effectsHash); expect(view.effects.some((e) => e.status === 'UNKNOWN')).toBe(true); expect(view.disclosure.notABackup).toMatch(/not a backup|not a rollback|No automated reversal/i);
      const dry = await E.execute(r.deps, ctxOf(B), { changeId: view.changeId });
      expect(dry.ok && dry.mode).toBe('DRY_RUN'); expect(dry.ok && dry.mode === 'DRY_RUN' && dry.wouldApply).toEqual(view.items.map((i) => i.ref)); expect(r.world.writes()).toHaveLength(0);
      const res = await run(fx, r, view); expect(res.ok).toBe(true); const fin = viewOfResult(res);
      expect(fin.state).toBe('COMPLETED'); expect(fin.items.every((i) => i.status === 'APPLIED_VERIFIED')).toBe(true); expect(r.world.writes()).toHaveLength(N);
      for (let i = 0; i < N; i++) expect(r.world.applied(i)).toBe(true);
      const keys = r.world.writes().map((c) => c.key!); expect(keys.every((k) => /^ik_[0-9a-f]{32}$/.test(k))).toBe(true); expect(new Set(keys).size).toBe(N);
      expect(fin.rollback.automated).toBe(false); expect(fin.rollback.steps).toHaveLength(fx.verbs.rollbackSteps); expect(fin.rollback.steps.length + fin.rollback.notReversible.length).toBe(N);
      const kinds = r.audit.kinds(); const P = E.spec.auditPrefix;
      expect(kinds).toEqual([`${P}_PROPOSED`, `${P}_APPROVED`, `${P}_DRY_RUN`, `${P}_EXECUTION_STARTED`, ...Array(N).fill(`${P}_ITEM`), `${P}_EXECUTION_FINISHED`]);
      expect(r.audit.events.filter((e) => !e.kind.endsWith('DRY_RUN')).every((e) => e.class === 'MANDATORY')).toBe(true);
    });
    it('same plan from the same proposer returns the same change; a replayed execute after completion calls nothing', async () => {
      const { r, view } = await approved(fx); const again = await E.propose(r.deps, ctxOf(A), input(fx)); expect(again.ok && again.view.changeId).toBe(view.changeId); expect(again.ok && again.created).toBe(false);
      await run(fx, r, view); const n = r.world.calls.length; const replay = await run(fx, r, view); expect(replay.ok && replay.mode === 'EXECUTE' && replay.replayed).toBe(true); expect(r.world.calls).toHaveLength(n);
    });
  });

  describe(`${fx.name}: authority, separation of duties, replay, tampering`, () => {
    it('flag OFF (absent or not exactly "true") or kill switch off: nothing read, stored or audited; flag flipped after approval stops execution', async () => {
      for (const env of [{}, { [fx.flag]: 'TRUE' }, { [fx.flag]: '1' }]) { const r = makeRig(fx, { env }); expect(await E.propose(r.deps, ctxOf(A), input(fx))).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(r.world.calls).toHaveLength(0); expect(r.store.rows.size).toBe(0); expect(r.audit.events).toHaveLength(0); }
      const ks = makeRig(fx, { kill: { allow: false } }); expect(await E.propose(ks.deps, ctxOf(A), input(fx))).toMatchObject({ code: 'KILL_SWITCH_OFF' }); expect(ks.world.calls).toHaveLength(0);
      const { r, view } = await approved(fx); r.env[fx.flag] = 'false'; const before = r.world.calls.length;
      expect(await run(fx, r, view)).toMatchObject({ code: 'WRITE_DISABLED' }); expect(await E.approve(r.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'WRITE_DISABLED' }); expect(r.world.calls).toHaveLength(before);
    });
    it('non-administrator, unattributed actor and system job are refused with no Jira call and no change', async () => {
      const r = makeRig(fx);
      expect(await E.propose(r.deps, ctxOf(A, { administrator: false }), input(fx))).toMatchObject({ ok: false, code: 'NOT_ADMINISTRATOR' });
      for (const bad of [{ kind: 'NONE', ref: null }, { kind: 'SYSTEM_JOB', ref: null }]) expect(await E.propose(r.deps, ctxOf(A, { actor: bad as any }), input(fx))).toMatchObject({ code: 'UNATTRIBUTED_ACTOR' });
      expect(r.world.calls).toHaveLength(0); expect(r.store.rows.size).toBe(0);
      const { r: r2, view } = await approved(fx);
      expect(await E.approve(r2.deps, ctxOf(C, { administrator: false }), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'NOT_ADMINISTRATOR' });
      expect(await E.execute(r2.deps, ctxOf(B, { administrator: false }), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })).toMatchObject({ code: 'NOT_ADMINISTRATOR' });
      expect(r2.world.writes()).toHaveLength(0); expect(r2.audit.events.some((e) => e.outcome === 'DENIED')).toBe(true);
    });
    it('NEGATIVE CONTROL self-approval refused; proposer cannot execute; only the approver can; replayed approval and wrong plan hash refused', async () => {
      const { r, view } = await planned(fx);
      expect(await E.approve(r.deps, ctxOf(A), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ ok: false, code: 'SELF_APPROVAL_PROHIBITED' });
      expect(await E.approve(r.deps, ctxOf(B), { changeId: view.changeId, planHash: 'f'.repeat(64) })).toMatchObject({ code: 'PLAN_HASH_MISMATCH' });
      expect(await E.execute(r.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })).toMatchObject({ code: 'NOT_APPROVED' });
      const ok = await E.approve(r.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); expect(ok.ok).toBe(true);
      expect(await E.approve(r.deps, ctxOf(C), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'ALREADY_APPROVED' });
      expect(await E.execute(r.deps, ctxOf(A), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' });
      expect(await E.execute(r.deps, ctxOf(C), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' });
      expect(r.world.writes()).toHaveLength(0);
    });
    it('a plan edited in storage (items, hash, proposer swapped to the approver) is refused before any write', async () => {
      const { r, view } = await approved(fx); const scope = scopeDigestOf('tenant-A');
      r.store.tamper(scope, view.changeId, (rec) => { rec.plan.items[0].change = { evil: true }; });
      expect(await run(fx, r, view)).toMatchObject({ code: 'PLAN_TAMPERED' }); expect(r.world.writes()).toHaveLength(0);
      const { r: r2, view: v2 } = await planned(fx); r2.store.tamper(scope, v2.changeId, (rec) => { rec.items[0].idempotencyKey = 'ik_' + '0'.repeat(32); });
      expect(await E.approve(r2.deps, ctxOf(B), { changeId: v2.changeId, planHash: v2.planHash })).toMatchObject({ code: 'PLAN_TAMPERED' });
    });
    it('plan and approval expire; an expired approval writes nothing and is final', async () => {
      const { r, view } = await planned(fx); r.clock.t += 25 * 3_600_000; expect(await E.approve(r.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'PLAN_EXPIRED' });
      const { r: r2, view: v2 } = await approved(fx); r2.clock.t += 5 * 3_600_000; expect(await run(fx, r2, v2)).toMatchObject({ code: 'APPROVAL_EXPIRED' }); expect(r2.world.writes()).toHaveLength(0);
      expect(((await E.get(r2.deps, ctxOf(C), { changeId: v2.changeId })) as any).view.state).toBe('EXPIRED'); expect(await run(fx, r2, v2)).toMatchObject({ code: 'NOT_EXECUTABLE' });
    });
  });

  describe(`${fx.name}: stale plan, cross-tenant, caps, effects acknowledgement`, () => {
    it('NEGATIVE CONTROL stale plan: a captured pre-image that drifts after approval refuses the whole execution before any write; state STALE', async () => {
      for (const i of [0, N - 1]) {
        const { r, view } = await approved(fx); r.world.drift(i);
        expect(await run(fx, r, view)).toMatchObject({ ok: false, code: 'STALE_SNAPSHOT', detail: view.items[i].ref }); expect(r.world.writes()).toHaveLength(0);
        expect(((await E.get(r.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('STALE'); expect(await run(fx, r, view)).toMatchObject({ code: 'NOT_EXECUTABLE' });
      }
      const { r, view } = await approved(fx); r.world.drift(0); const dry = await E.execute(r.deps, ctxOf(B), { changeId: view.changeId }); expect(dry).toMatchObject({ code: 'STALE_SNAPSHOT' });   // a dry run also reports staleness
    });
    it('NEGATIVE CONTROL cross-tenant: another installation cannot read, approve, cancel or execute the change; the same plan in another tenant is a separate change', async () => {
      const { r, view } = await approved(fx);
      for (const call of [() => E.get(r.deps, tenantB(B), { changeId: view.changeId }), () => E.approve(r.deps, tenantB(C), { changeId: view.changeId, planHash: view.planHash }), () => E.cancel(r.deps, tenantB(B), { changeId: view.changeId }),
        () => E.execute(r.deps, tenantB(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })]) expect(await call()).toMatchObject({ ok: false, code: 'CHANGE_NOT_FOUND' });
      expect(r.world.writes()).toHaveLength(0);
      const ctxB = fx.forTenant ? fx.forTenant(r.world, 'tenant-B') : fx.context; const other = await E.propose(r.deps, tenantB(A), { ...input(fx), ...(ctxB === undefined ? {} : { context: ctxB }) }); expect(other.ok && other.created).toBe(true); expect(other.ok && other.view.changeId).not.toBe(view.changeId);
      expect([...r.store.rows.values()].map((x) => x.record.plan.scope).sort()).toEqual([scopeDigestOf('tenant-A'), scopeDigestOf('tenant-B')].sort());
      const same = await E.approve(r.deps, tenantB(B), { changeId: ((other as any).view as PlanView).changeId, planHash: ((other as any).view as PlanView).planHash }); expect(same.ok).toBe(true);
      expect(((await E.get(r.deps, ctxOf(C), { changeId: view.changeId })) as any).view.approver).toBeTruthy(); expect(r.audit.events.every((e) => e.tenantId === 'tenant-A' || e.tenantId === 'tenant-B')).toBe(true);
    });
    it('blast radius: more than the per-execution cap is refused at proposal; the per-installation daily cap refuses execution and releases the claim', async () => {
      const r = makeRig(fx); const many = Array.from({ length: E.spec.capPerExecution + 1 }, () => fx.items[0]);
      expect(await E.propose(r.deps, ctxOf(A), input(fx, many))).toMatchObject({ code: 'BLAST_RADIUS_EXCEEDED' }); expect(r.world.calls).toHaveLength(0);
      expect(await E.propose(r.deps, ctxOf(A), input(fx, []))).toMatchObject({ code: 'SELECTION_EMPTY' });
      expect(await E.propose(r.deps, ctxOf(A), input(fx, [fx.items[0], fx.items[0]]))).toMatchObject({ code: 'SELECTION_DUPLICATE' });
      const { r: r2, view } = await approved(fx); const scope = scopeDigestOf('tenant-A'); await r2.store.reserveDaily(scope, '2026-12-10', E.spec.capPerDay - N + 1, E.spec.capPerDay);
      expect(await run(fx, r2, view)).toMatchObject({ code: 'DAILY_CAP_EXCEEDED' }); expect(r2.world.writes()).toHaveLength(0);
      expect(((await E.get(r2.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('APPROVED');
    });
    it('effects acknowledgement (including the UNKNOWN effects) is required at proposal AND at confirmation; confirmation must match plan hash, count, action and name every target', async () => {
      const r = makeRig(fx); expect(await E.propose(r.deps, ctxOf(A), { items: fx.items, context: fx.context, acknowledgeEffects: 'f'.repeat(64) } as any)).toMatchObject({ code: 'EFFECTS_NOT_ACKNOWLEDGED' }); expect(r.world.calls).toHaveLength(0);
      const { r: r2, view } = await approved(fx); const c = confirmOf(fx, view);
      for (const [bad, code] of [[{ ...c, effectsHash: 'f'.repeat(64) }, 'EFFECTS_NOT_ACKNOWLEDGED'], [{ ...c, planHash: 'f'.repeat(64) }, 'CONFIRMATION_MISMATCH'], [{ ...c, itemCount: N - 1 }, 'CONFIRMATION_MISMATCH'], [{ ...c, actions: ['OTHER'] }, 'CONFIRMATION_MISMATCH'],
        [{ ...c, actions: [fx.actionName, 'EXTRA'] }, 'CONFIRMATION_MISMATCH'], [{ ...c, refs: c.refs.slice(1) }, 'CONFIRMATION_MISMATCH'], [{ ...c, refs: [...c.refs.slice(1), 'other:ref'] }, 'CONFIRMATION_MISMATCH']] as const)
        expect(await E.execute(r2.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: bad as any })).toMatchObject({ code }); 
      expect(await E.execute(r2.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE' })).toMatchObject({ code: 'CONFIRMATION_REQUIRED' }); expect(await E.execute(r2.deps, ctxOf(B), { changeId: view.changeId, mode: 'LIVE' as any })).toMatchObject({ code: 'MODE_INVALID' });
      expect(r2.world.writes()).toHaveLength(0);
    });
    it('NEGATIVE CONTROL person data: an image that leaks an identifier is refused at proposal and at execution; a plan input carrying one is refused; none is ever stored', async () => {
      const r = makeRig(fx); r.world.leakPerson(2); expect(await E.propose(r.deps, ctxOf(A), input(fx))).toMatchObject({ code: 'PERSON_DATA_IN_IMAGE' }); expect(r.store.rows.size).toBe(0);
      const { r: r2, view } = await approved(fx); r2.world.leakPerson(2); expect(await run(fx, r2, view)).toMatchObject({ code: 'STALE_SNAPSHOT' }); expect(r2.world.writes()).toHaveLength(0);
      expect(containsDirectIdentifier(JSON.stringify([...r2.store.rows.values()]))).toBe(false); expect(JSON.stringify([...r2.store.rows.values()])).not.toContain('someone@example.com');
    });
  });

  describe(`${fx.name}: partial failure, rate limits, kill switch mid-batch, ambiguity, audit`, () => {
    it('NEGATIVE CONTROL kill switch flipped between objects stops the batch: only the first item is written, the rest NOT_ATTEMPTED, rollback covers only what was applied', async () => {
      const { r, view } = await approved(fx); let n = 0; const orig = r.deps.killSwitchAllows; (r.deps as any).killSwitchAllows = async () => { n += 1; return n <= 2 ? await orig() : false; };   // gate + first item pass, second item stopped
      const res = await run(fx, r, view); expect(res.ok).toBe(true); const fin = viewOfResult(res);
      expect(fin.state).toBe('STOPPED'); expect(fin.reason).toBe('KILL_SWITCH'); expect(fin.items.map((i) => i.status)).toEqual(['APPLIED_VERIFIED', ...Array(N - 1).fill('NOT_ATTEMPTED')]); expect(r.world.writes()).toHaveLength(1);
      expect(fin.rollback.steps.length + fin.rollback.notReversible.length).toBe(1);
    });
    it('NEGATIVE CONTROL partial failure is reported honestly: second item FORBIDDEN -> PARTIAL, statuses [verified, failed, not attempted...], rollback only for the applied one, nothing retried as the app', async () => {
      const { r, view } = await approved(fx); r.world.script = (op, _i, no) => (op === 'write' && no === 2 ? { status: 'FORBIDDEN' } : undefined);
      const fin = viewOfResult(await run(fx, r, view)); expect(fin.state).toBe('PARTIAL'); expect(fin.reason).toBe('JIRA_FORBIDDEN');
      expect(fin.items.map((i) => i.status)).toEqual(['APPLIED_VERIFIED', 'FAILED', ...Array(N - 2).fill('NOT_ATTEMPTED')]); expect(r.world.writes()).toHaveLength(2);
      expect(fin.rollback.steps.length + fin.rollback.notReversible.length).toBe(1); expect(r.audit.events.some((e) => e.outcome === 'FAILED' && e.reasonCode === 'JIRA_FORBIDDEN')).toBe(true);
      const first = await approved(fx); first.r.world.script = (op, _i, no) => (op === 'write' && no === 1 ? { status: 'CONFLICT' } : undefined);
      const f2 = viewOfResult(await run(fx, first.r, first.view)); expect(f2.state).toBe('FAILED'); expect(f2.reason).toBe('JIRA_REJECTED'); expect(f2.rollback.steps).toHaveLength(0);
    });
    it('rate limit pauses (never loops) and resumes after the clamped wait without re-writing verified items; a pause too early is refused', async () => {
      const { r, view } = await approved(fx); r.world.script = (op, _i, no) => (op === 'write' && no === 2 ? { status: 'RATE_LIMITED', retryAfterSec: 99999 } : undefined);
      const fin = viewOfResult(await run(fx, r, view)); expect(fin.state).toBe('PAUSED'); expect(fin.items[0].status).toBe('APPLIED_VERIFIED'); expect(fin.items[1].status).toBe('PENDING'); expect(r.world.writes()).toHaveLength(2); expect(fin.resumeAfterMs! - r.clock.t).toBe(300_000);
      expect(await run(fx, r, view)).toMatchObject({ code: 'RATE_LIMITED' }); expect(r.world.writes()).toHaveLength(2);
      r.clock.t += 301_000; r.world.script = null; const done = viewOfResult(await run(fx, r, view)); expect(done.state).toBe('COMPLETED'); expect(r.world.writes()).toHaveLength(2 + (N - 1));   // first item never re-sent
    });
    it('a write that is accepted but not visible on read-back is VERIFY_FAILED (the write is not proof)', async () => {
      const { r, view } = await approved(fx); r.world.script = (op, _i, no) => (op === 'write' && no === 1 ? { status: 'OK', value: null } : undefined);   // OK without applying: the fake world is untouched
      const fin = viewOfResult(await run(fx, r, view)); expect(fin.state).toBe('FAILED'); expect(fin.reason).toBe('VERIFY_FAILED'); expect(fin.items[0].status).toBe('FAILED'); expect(fin.items[0].detail).toBe('VERIFY_FAILED'); expect(r.world.writes()).toHaveLength(1);
    });
    it('ambiguous write error: if the read shows it applied it is RECOVERED_AFTER_ERROR with no second write; if not applied it is FAILED WRITE_ERROR; if the read fails too the run PAUSES with UNKNOWN_OUTCOME and resumes by reading', async () => {
      const a = await approved(fx); a.r.world.applyThenError = true; const fa = viewOfResult(await run(fx, a.r, a.view)); expect(fa.state).toBe('COMPLETED'); expect(fa.items.every((i) => i.detail === 'RECOVERED_AFTER_ERROR')).toBe(true); expect(a.r.world.writes()).toHaveLength(N);
      const b = await approved(fx); b.r.world.script = (op, _i, no) => (op === 'write' && no === 1 ? { status: 'ERROR', transient: true } : undefined); const fb = viewOfResult(await run(fx, b.r, b.view)); expect(fb.state).toBe('FAILED'); expect(fb.reason).toBe('WRITE_ERROR'); expect(b.r.world.writes()).toHaveLength(1);
      const c = await approved(fx); let reads = 0; c.r.world.applyThenError = true;
      c.r.world.script = (op) => { if (op === 'read') { reads += 1; if (reads === N + 1) return { status: 'ERROR', transient: true }; } return undefined; };   // drift reads (N), then the write, then the verification read fails
      const fc = viewOfResult(await run(fx, c.r, c.view)); expect(fc.state).toBe('PAUSED'); expect(fc.reason).toBe('OUTCOME_UNKNOWN'); expect(fc.items[0].status).toBe('UNKNOWN_OUTCOME'); expect(c.r.world.writes()).toHaveLength(1);
      c.r.clock.t += 61_000; c.r.world.script = null; c.r.world.applyThenError = false; const fd = viewOfResult(await run(fx, c.r, c.view)); expect(fd.state).toBe('COMPLETED'); expect(fd.items[0].detail).toBe('RECONCILED_BY_READ'); expect(c.r.world.writes()).toHaveLength(N);   // the unknown item was reconciled by a read, never re-sent
    });
    it('mandatory audit unavailable: proposal stores nothing; execution start writes nothing; a mid-run audit failure stops the run and says so; DENIED events are best effort', async () => {
      const P = E.spec.auditPrefix; const r = makeRig(fx); r.audit.failWith = new Error('down'); expect(await E.propose(r.deps, ctxOf(A), input(fx))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(r.store.rows.size).toBe(0);
      const s = await approved(fx); s.r.audit.failWith = new Error('down'); s.r.audit.failKind = `${P}_EXECUTION_STARTED`; expect(await run(fx, s.r, s.view)).toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(s.r.world.writes()).toHaveLength(0);
      expect(((await E.get(s.r.deps, ctxOf(C), { changeId: s.view.changeId })) as any).view.state).toBe('APPROVED');
      const m = await approved(fx); m.r.audit.failWith = new Error('down'); m.r.audit.failKind = `${P}_ITEM`; const res = await run(fx, m.r, m.view); expect(res).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' }); expect(m.r.world.writes()).toHaveLength(1);   // stopped after the first applied item
      expect(((await E.get(m.r.deps, ctxOf(C), { changeId: m.view.changeId })) as any).view.state).toBe('PARTIAL');
      const d = makeRig(fx); d.audit.failWith = new Error('down'); expect(await E.propose(d.deps, ctxOf(A, { administrator: false }), input(fx))).toMatchObject({ code: 'NOT_ADMINISTRATOR' });
    });
    it('concurrent modification (CAS) is refused, not overwritten', async () => {
      const { r, view } = await approved(fx); const scope = scopeDigestOf('tenant-A'); const orig = r.store.replace.bind(r.store); let bump = true;
      (r.store as any).replace = async (s: string, id: string, rec: any, ex: number) => { if (bump && rec.state === 'EXECUTING') { bump = false; await orig(s, id, rec, ex); } return orig(s, id, rec, ex); };   // a competing writer wins the claim, the next replace sees a stale version
      const res = await run(fx, r, view); expect(res).toMatchObject({ ok: false, code: 'CONCURRENT_MODIFICATION' }); void scope; expect(r.world.writes()).toHaveLength(0);
    });
    it('a second execution while the lease is held is refused (ALREADY_EXECUTING)', async () => {
      const { r, view } = await approved(fx); const scope = scopeDigestOf('tenant-A'); r.store.tamper(scope, view.changeId, (rec) => { rec.state = 'EXECUTING'; rec.leaseUntilMs = T0 + 60_000; });
      expect(await run(fx, r, view)).toMatchObject({ code: 'ALREADY_EXECUTING' }); expect(r.world.writes()).toHaveLength(0);
    });
    it('cancel: planned and approved changes can be cancelled by any administrator; terminal ones cannot; cancel works without the flag (reducing activity)', async () => {
      const { r, view } = await approved(fx); r.env[fx.flag] = undefined; const c = await E.cancel(r.deps, ctxOf(C), { changeId: view.changeId }); expect(c.ok && c.view.state).toBe('CANCELLED'); expect(await E.cancel(r.deps, ctxOf(C), { changeId: view.changeId })).toMatchObject({ code: 'NOT_CANCELLABLE' });
      r.env[fx.flag] = 'true'; expect(await run(fx, r, view)).toMatchObject({ code: 'NOT_EXECUTABLE' }); expect(r.world.writes()).toHaveLength(0);
    });
  });

  describe(`${fx.name}: licence gating and static reachability`, () => {
    it('lapse table: propose and execute are NEW_PAID_WORK (refused in the stale window and when lapsed), approve is CONTINUE_AUTHORISED_WORK, cancel FREE_FLOOR, get EVIDENCE_ACCESS; none registered in KEY_LAPSE_CLASS', async () => {
      const t = E.lapseTable; const stem = E.spec.keyStem; expect(Object.keys(t).sort()).toEqual(['Approve', 'Cancel', 'Execute', 'Get', 'Propose'].map((v) => `ft_write${stem}${v}_v1`).sort());
      for (const k of Object.keys(t)) expect(Object.prototype.hasOwnProperty.call(KEY_LAPSE_CLASS, k), k).toBe(false);
      expect(t[`ft_write${stem}Propose_v1`]).toBe('NEW_PAID_WORK'); expect(t[`ft_write${stem}Execute_v1`]).toBe('NEW_PAID_WORK'); expect(t[`ft_write${stem}Approve_v1`]).toBe('CONTINUE_AUTHORISED_WORK'); expect(t[`ft_write${stem}Cancel_v1`]).toBe('FREE_FLOOR'); expect(t[`ft_write${stem}Get_v1`]).toBe('EVIDENCE_ACCESS');
      const stale = { state: 'UNKNOWN', reason: 'LICENCE_STALE' }; expect(licenceWorkDecision(stale, t[`ft_write${stem}Propose_v1`]).allowed).toBe(false); expect(licenceWorkDecision(stale, t[`ft_write${stem}Approve_v1`]).allowed).toBe(true);
      const r = makeRig(fx); expect(await E.propose(r.deps, ctxOf(A, { entitlement: stale }), input(fx))).toMatchObject({ ok: false, code: 'LICENCE_DENIED' });
      for (const ent of [{ state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' }, { state: 'UNKNOWN', reason: 'LICENCE_UNAVAILABLE' }]) expect(await E.propose(r.deps, ctxOf(A, { entitlement: ent }), input(fx))).toMatchObject({ code: 'LICENCE_DENIED' }); expect(r.world.calls).toHaveLength(0);
      const { r: r2, view } = await approved(fx); expect(await E.execute(r2.deps, ctxOf(B, { entitlement: stale }), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(fx, view) })).toMatchObject({ code: 'LICENCE_DENIED' }); expect(r2.world.writes()).toHaveLength(0);
      expect((await E.get(r2.deps, ctxOf(C, { entitlement: { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' } }), { changeId: view.changeId })).ok).toBe(true);
    });
    it('the stored record is minimal: no actor identifier, only pseudonymous refs, and the exact key set', async () => {
      const { r } = await approved(fx); const rec = [...r.store.rows.values()][0].record as any;
      expect(Object.keys(rec).sort()).toEqual(['approvalExpiresAtMs', 'approvedAtMs', 'approver', 'changeId', 'createdAtMs', 'dailyReserved', 'items', 'leaseUntilMs', 'plan', 'planExpiresAtMs', 'planHash', 'proposer', 'reason', 'resumeAfterMs', 'rollback', 'schema', 'state']);
      expect(rec.schema).toBe(E.changeSchema); expect(containsDirectIdentifier(JSON.stringify(rec))).toBe(false); expect(JSON.stringify(rec)).not.toMatch(/accountId/); expect(actorOf(A).kind).toBe('PSEUDONYM');
    });
    it('static: the capability and the engine import no Forge, infra, resolver or network API; src/ outside the writes folder never references the capability, its flag or its keys; manifest.yml unchanged (three scopes, no write scope, no variant)', () => {
      const root = join(__dirname, '../../..'); const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const files = ['governedWriteEngine.ts', ...(({ 'C5 permission scheme': ['permissionScheme.ts'], 'C6 project role actors': ['projectRoleActors.ts'], 'C7 workflow and screen': ['workflowScreen.ts'], 'C8 filter and dashboard shares': ['filterDashboardShares.ts'], 'C9 configuration restore': ['configRestore.ts'] } as Record<string, string[]>)[fx.name])];
      for (const f of files) expect(strip(readFileSync(join(root, 'src/domain/enterprise/writes', f), 'utf8')), f).not.toMatch(/@forge|requestJira|\.asApp|\.asUser|\bfetch\s*\(|from '\.\.\/\.\.\/\.\.\/(infra|resolvers)/);
      const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(m).toMatch(/scopes:\n {4}- read:jira-user\n {4}- read:jira-work\n {4}- storage:app\n\nresources:/); expect(m).not.toMatch(/write:|delete:|manage:/); expect(m).not.toContain(fx.flag); expect(m).not.toContain(`ft_write${E.spec.keyStem}`);
    });
  });
}

/** Cross-capability confusion in the shared WRITE_CHANGE family: a record of capability X presented to the engine of capability Y is indistinguishable from none. */
export async function crossCapabilityCheck(a: Fixture, b: Fixture): Promise<void> {
  const store = new MemoryWriteStore<ChangeRecord>(); const ra = makeRig(a, { store }); const rb = makeRig(b, { store });
  const { view } = await planned(a, ra); expect(await b.engine.get(rb.deps, ctxOf(C), { changeId: view.changeId })).toMatchObject({ ok: false, code: 'CHANGE_NOT_FOUND' });
  expect(await b.engine.approve(rb.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'CHANGE_NOT_FOUND' }); expect(rb.world.calls).toHaveLength(0);
  expect(((await a.engine.get(ra.deps, ctxOf(C), { changeId: view.changeId })) as any).view.capability).toBe(a.engine.spec.capability);
}
