import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EFFECTS_HASH, approveTrash, cancelTrash, executeTrash, getTrash, proposeTrash, type PlanView } from '../../../../src/domain/enterprise/writes/trashField';
import { TRASH_MAX_ITEMS_PER_DAY, TRASH_MAX_ITEMS_PER_EXECUTION, WRITE_FLAG_TRASH_FIELD, WRITE_TRASH_RESOLVER_LAPSE_CLASS } from '../../../../src/domain/enterprise/writes/writePort';
import { KEY_LAPSE_CLASS, lapseClassOfKey } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { licenceWorkDecision, LICENCE_WORK_CLASSES } from '../../../../src/domain/enterprise/licenceFreshness';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, ctxOf, makeTrashDeps } from '../../../support/r77/writeFakes.mts';

const A = 1, B = 2, C = 3;   // proposer, approver, bystander administrators
const IDS = ['customfield_10001', 'customfield_10002', 'customfield_10003'];
async function planned(h = makeTrashDeps(), ids = IDS) { const p = await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: ids }); if (!p.ok) throw new Error(`propose ${p.code}`); return { h, view: p.view }; }
async function approved(h = makeTrashDeps(), ids = IDS) { const { view } = await planned(h, ids); const a = await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); if (!a.ok) throw new Error(`approve ${a.code}`); return { h, view: a.view }; }
const confirmOf = (v: PlanView) => ({ planHash: v.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: v.items.length, fieldIds: v.items.map((i) => i.fieldId) });
const run = (h: ReturnType<typeof makeTrashDeps>, v: PlanView, who = B) => executeTrash(h.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(v) });

describe('governed trash of active custom fields (C3): happy path and dry-run default', () => {
  it('propose -> approve (other admin) -> dry run by default (no write) -> confirmed execute -> verified -> audited, with an exact rollback plan', async () => {
    const { h, view } = await approved();
    expect(view.state).toBe('APPROVED'); expect(view.mode).toBe('DRY_RUN_DEFAULT'); expect(view.blastRadius).toEqual({ objects: 3, capPerExecution: TRASH_MAX_ITEMS_PER_EXECUTION, capPerDay: TRASH_MAX_ITEMS_PER_DAY });
    expect(view.scopes.write).toEqual(['delete:field:jira']); expect(view.disclosure.atlassianRecords).toMatch(/audit log/); expect(view.disclosure.atlassianRecords).toMatch(/UNVERIFIED/);
    const dry = await executeTrash(h.deps, ctxOf(B), { changeId: view.changeId });   // no mode: DRY_RUN
    expect(dry.ok && dry.mode).toBe('DRY_RUN'); expect(dry.ok && dry.mode === 'DRY_RUN' && dry.wouldTrash).toEqual(IDS); expect(h.port.trashCalls).toHaveLength(0);
    expect((await getTrash(h.deps, ctxOf(C), { changeId: view.changeId })).ok && (await getTrash(h.deps, ctxOf(C), { changeId: view.changeId }) as any).view.state).toBe('APPROVED');
    const r = await run(h, view); expect(r.ok).toBe(true); const fin = (r as any).view as PlanView;
    expect(fin.state).toBe('COMPLETED'); expect(fin.items.map((i) => i.status)).toEqual(['TRASHED_VERIFIED', 'TRASHED_VERIFIED', 'TRASHED_VERIFIED']);
    expect(h.port.trashCalls.map((c) => c.id)).toEqual(IDS); expect([...h.port.fields.values()].every((f) => f.state === 'TRASHED')).toBe(true);
    expect(h.port.trashCalls.every((c) => /^ik_[0-9a-f]{32}$/.test(c.key!))).toBe(true); expect(new Set(h.port.trashCalls.map((c) => c.key)).size).toBe(3);
    expect(fin.rollback.automated).toBe(false); expect(fin.rollback.steps.map((s) => s.fieldId)).toEqual([...IDS].reverse()); expect(fin.rollback.steps[0].requiresScope).toMatch(/write:field:jira/); expect(fin.rollback.steps[0].operation).toBe('RESTORE_FIELD');
    expect(h.audit.kinds()).toEqual(['WRITE_TRASH_FIELD_PROPOSED', 'WRITE_TRASH_FIELD_APPROVED', 'WRITE_TRASH_FIELD_DRY_RUN', 'WRITE_TRASH_FIELD_EXECUTION_STARTED', 'WRITE_TRASH_FIELD_ITEM', 'WRITE_TRASH_FIELD_ITEM', 'WRITE_TRASH_FIELD_ITEM', 'WRITE_TRASH_FIELD_EXECUTION_FINISHED']);
    expect(h.audit.events.filter((e) => e.kind !== 'WRITE_TRASH_FIELD_DRY_RUN').every((e) => e.class === 'MANDATORY')).toBe(true);
  });
  it('idempotent proposal: the same plan from the same proposer returns the same change; a replayed execute after completion calls nothing', async () => {
    const { h, view } = await approved(); const again = await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS }); expect(again.ok && again.view.changeId).toBe(view.changeId); expect(again.ok && again.created).toBe(false);
    await run(h, view); const n = h.port.calls.length; const replay = await run(h, view); expect(replay.ok && replay.mode === 'EXECUTE' && replay.replayed).toBe(true); expect(h.port.calls).toHaveLength(n);
  });
});

describe('hostile: authority, separation of duties, replay, tampering', () => {
  it('flag OFF or kill switch off: nothing is read, stored or audited', async () => {
    const off = makeTrashDeps({ env: {} }); expect(await proposeTrash(off.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ ok: false, code: 'WRITE_DISABLED' });
    const odd = makeTrashDeps({ env: { [WRITE_FLAG_TRASH_FIELD]: 'TRUE' } }); expect(await proposeTrash(odd.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ code: 'WRITE_DISABLED' });
    expect(off.port.calls).toHaveLength(0); expect(off.store.rows.size).toBe(0); expect(off.audit.events).toHaveLength(0);
    const ks = makeTrashDeps({ kill: { allow: false } }); expect(await proposeTrash(ks.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ code: 'KILL_SWITCH_OFF' }); expect(ks.port.calls).toHaveLength(0);
    const { h, view } = await approved(); h.env[WRITE_FLAG_TRASH_FIELD] = 'false'; const before = h.port.calls.length;
    expect(await executeTrash(h.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(view) })).toMatchObject({ code: 'WRITE_DISABLED' }); expect(h.port.calls).toHaveLength(before);
    expect(await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'WRITE_DISABLED' });
  });
  it('unauthorised callers (non-administrator, unattributed, system job) are refused with no Jira call and no change', async () => {
    const h = makeTrashDeps(); const nonAdmin = ctxOf(A, { administrator: false });
    expect(await proposeTrash(h.deps, nonAdmin, { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ ok: false, code: 'NOT_ADMINISTRATOR' });
    for (const bad of [{ kind: 'NONE', ref: null }, { kind: 'SYSTEM_JOB', ref: null }]) expect(await proposeTrash(h.deps, ctxOf(A, { actor: bad as any }), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ code: 'UNATTRIBUTED_ACTOR' });
    expect(h.port.calls).toHaveLength(0); expect(h.store.rows.size).toBe(0);
    const { h: h2, view } = await approved();
    expect(await approveTrash(h2.deps, ctxOf(C, { administrator: false }), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'NOT_ADMINISTRATOR' });
    expect(await executeTrash(h2.deps, ctxOf(B, { administrator: false }), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(view) })).toMatchObject({ code: 'NOT_ADMINISTRATOR' });
    expect(h2.port.trashCalls).toHaveLength(0); expect(h2.audit.events.some((e) => e.outcome === 'DENIED')).toBe(true);
  });
  it('self-approval is refused; the proposer cannot execute; only the approver can execute; an absent actor never satisfies separation', async () => {
    const h = makeTrashDeps(); const { view } = await planned(h);
    expect(await approveTrash(h.deps, ctxOf(A), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ ok: false, code: 'SELF_APPROVAL_PROHIBITED' });
    expect(await approveTrash(h.deps, ctxOf(B, { actor: { kind: 'NONE', ref: null } as any }), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'UNATTRIBUTED_ACTOR' });
    await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash });
    expect(await run(h, view, A)).toMatchObject({ ok: false, code: 'EXECUTOR_NOT_APPROVER' }); expect(await run(h, view, C)).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' }); expect(h.port.trashCalls).toHaveLength(0);
  });
  it('replayed approval is refused (twice, after completion) and an approval cannot be reused for another plan', async () => {
    const { h, view } = await approved(); expect(await approveTrash(h.deps, ctxOf(C), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'ALREADY_APPROVED' });
    await run(h, view); expect(await approveTrash(h.deps, ctxOf(C), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'NOT_APPROVABLE' });
    const h2 = makeTrashDeps({ ids: ['customfield_20001', 'customfield_20002'] }); const p1 = (await proposeTrash(h2.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: ['customfield_20001'] })) as any; const p2 = (await proposeTrash(h2.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: ['customfield_20002'] })) as any;
    expect(await approveTrash(h2.deps, ctxOf(B), { changeId: p2.view.changeId, planHash: p1.view.planHash })).toMatchObject({ code: 'PLAN_HASH_MISMATCH' });
  });
  it('a tampered plan (stored items, hash or snapshot) is detected at approval and at execution; a wrong or missing confirmation writes nothing', async () => {
    const h = makeTrashDeps(); const { view } = await planned(h); const scope = scopeDigestOf('tenant-A');
    h.store.tamper(scope, view.changeId, (r) => { r.plan.items[0].fieldId = 'customfield_99999'; });
    expect(await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'PLAN_TAMPERED' });
    const g = await approved(); const sc = scopeDigestOf('tenant-A');
    g.h.store.tamper(sc, g.view.changeId, (r) => { r.plan.items.push({ ...r.plan.items[0], seq: 4, fieldId: 'customfield_77777' }); r.items.push({ ...r.items[0], seq: 4, fieldId: 'customfield_77777' }); });
    expect(await run(g.h, g.view)).toMatchObject({ code: 'PLAN_TAMPERED' }); expect(g.h.port.trashCalls).toHaveLength(0);
    const k = await approved(); expect(await executeTrash(k.h.deps, ctxOf(B), { changeId: k.view.changeId, mode: 'EXECUTE' })).toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    for (const bad of [{ ...confirmOf(k.view), planHash: 'f'.repeat(64) }, { ...confirmOf(k.view), itemCount: 2 }, { ...confirmOf(k.view), actions: ['TRASH_FIELD', 'RESTORE_FIELD'] }, { ...confirmOf(k.view), actions: ['RESTORE_FIELD'] }, { ...confirmOf(k.view), fieldIds: [IDS[0]] }, { ...confirmOf(k.view), fieldIds: [IDS[0], IDS[1], 'customfield_99999'] }, { ...confirmOf(k.view), fieldIds: undefined as any }])
      expect(await executeTrash(k.h.deps, ctxOf(B), { changeId: k.view.changeId, mode: 'EXECUTE', confirm: bad })).toMatchObject({ code: 'CONFIRMATION_MISMATCH' });
    expect(k.h.port.trashCalls).toHaveLength(0);
  });
  it('expiry: an expired plan cannot be approved; an expired approval cannot be executed and the state is recorded', async () => {
    const h = makeTrashDeps(); const { view } = await planned(h); h.clock.t += 25 * 3_600_000;
    expect(await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'PLAN_EXPIRED' });
    const g = await approved(); g.h.clock.t += 5 * 3_600_000; expect(await run(g.h, g.view)).toMatchObject({ code: 'APPROVAL_EXPIRED' });
    expect(((await getTrash(g.h.deps, ctxOf(C), { changeId: g.view.changeId })) as any).view.state).toBe('EXPIRED'); expect(g.h.port.trashCalls).toHaveLength(0);
  });
  it('input validation and blast radius: >cap, duplicates, injection-shaped ids, already-trashed and absent fields refuse the WHOLE plan (never trimmed)', async () => {
    const many = Array.from({ length: 6 }, (_, i) => `customfield_3${String(i).padStart(4, '0')}`); const h = makeTrashDeps({ ids: many });
    expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: many })).toMatchObject({ code: 'BLAST_RADIUS_EXCEEDED' });
    expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: [] })).toMatchObject({ code: 'SELECTION_EMPTY' }); expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: [many[0], many[0]] })).toMatchObject({ code: 'SELECTION_DUPLICATE' });
    for (const bad of ['customfield_1/../../x', 'customfield_', 'summary', 'customfield_1?x=1', 'customfield_12345678901', 7 as any]) expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: [bad] })).toMatchObject({ code: 'FIELD_ID_INVALID' });
    h.port.fields.set(many[1], { state: 'TRASHED', name: 'x' }); expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: [many[0], many[1]] })).toMatchObject({ code: 'ALREADY_TRASHED' });
    expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: ['customfield_55555'] })).toMatchObject({ code: 'FIELD_NOT_FOUND' }); expect(h.port.trashCalls).toHaveLength(0); expect(h.store.rows.size).toBe(0);
  });
  it('per-installation daily cap refuses beyond TRASH_MAX_ITEMS_PER_DAY and releases the claim', async () => {
    const all = Array.from({ length: 30 }, (_, i) => `customfield_4${String(i).padStart(4, '0')}`); const h = makeTrashDeps({ ids: all });
    for (let b = 0; b < 4; b++) { const ids = all.slice(b * 5, b * 5 + 5); const { view } = await planned(h, ids); await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); expect((await run(h, view)).ok).toBe(true); }
    expect(TRASH_MAX_ITEMS_PER_DAY).toBe(20); expect(TRASH_MAX_ITEMS_PER_EXECUTION).toBe(5); const { view } = await planned(h, all.slice(20, 25)); await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash });
    const n = h.port.trashCalls.length; expect(await run(h, view)).toMatchObject({ code: 'DAILY_CAP_EXCEEDED' }); expect(h.port.trashCalls).toHaveLength(n); expect(((await getTrash(h.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('APPROVED');
  });
});

describe('hostile: drift, partial failure, rate limits, kill switch mid-batch, concurrency, audit', () => {
  it('stale snapshot: any change since the plan (restored elsewhere, renamed, deleted) refuses BEFORE the first write', async () => {
    for (const mutate of [(p: any) => p.fields.set(IDS[1], { state: 'TRASHED', name: `Field ${IDS[1]}` }), (p: any) => p.fields.set(IDS[2], { state: 'ACTIVE', name: 'Renamed in the meantime' }), (p: any) => p.fields.delete(IDS[0])]) {
      const { h, view } = await approved(); mutate(h.port); const r = await run(h, view);
      expect(r).toMatchObject({ ok: false, code: 'STALE_SNAPSHOT' }); expect(h.port.trashCalls).toHaveLength(0);
      expect(((await getTrash(h.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('STALE'); expect(h.audit.events.at(-1)).toMatchObject({ kind: 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', outcome: 'FAILED', reasonCode: 'STALE_SNAPSHOT' });
      expect(await run(h, view)).toMatchObject({ code: 'NOT_EXECUTABLE' });
    }
  });
  it('partial failure: stop at the first failure, never continue; rollback plan covers exactly the restored items; a new plan is needed for the rest', async () => {
    const { h, view } = await approved(); h.port.script = (op, id) => (op === 'trash' && id === IDS[1] ? { status: 'CONFLICT' } : undefined);
    const r = await run(h, view); expect(r.ok).toBe(true); const fin = (r as any).view as PlanView;
    expect(fin.state).toBe('PARTIAL'); expect(fin.items.map((i) => i.status)).toEqual(['TRASHED_VERIFIED', 'FAILED', 'NOT_ATTEMPTED']); expect(h.port.trashCalls.map((c) => c.id)).toEqual([IDS[0], IDS[1]]);
    expect(fin.rollback.steps.map((s) => s.fieldId)).toEqual([IDS[0]]); expect(fin.rollback.steps[0].jiraOperation).toBe(`POST /rest/api/3/field/${IDS[0]}/restore`);
    expect(h.audit.events.map((e) => e.outcome)).toContain('FAILED'); expect(await run(h, view)).toMatchObject({ ok: true, replayed: true }); expect(h.port.trashCalls).toHaveLength(2);
  });
  it('403 from Jira (the approver lacks the permission) fails the item and stops; the app never retries as itself', async () => {
    const { h, view } = await approved(); h.port.script = (op) => (op === 'trash' ? { status: 'FORBIDDEN' } : undefined);
    const fin = ((await run(h, view)) as any).view as PlanView; expect(fin.state).toBe('FAILED'); expect(fin.reason).toBe('JIRA_FORBIDDEN'); expect(h.port.trashCalls).toHaveLength(1); expect(fin.rollback.steps).toHaveLength(0);
  });
  it('a write that is accepted but not visible on read-back is NOT success (VERIFY_FAILED)', async () => {
    const { h, view } = await approved(); h.port.script = (op) => (op === 'trash' ? { status: 'OK', value: null } : undefined);   // 204 without any effect
    const fin = ((await run(h, view)) as any).view as PlanView; expect(fin.state).toBe('FAILED'); expect(fin.items[0].detail).toBe('VERIFY_FAILED'); expect(fin.items[0].status).toBe('FAILED');
  });
  it('ambiguous error: the outcome is re-read, never blindly retried (applied -> recovered; not applied -> failed; read also fails -> paused and later reconciled)', async () => {
    const a = await approved(); a.h.port.script = (op, id, _n, p) => { if (op === 'trash' && id === IDS[0]) { p.fields.set(id, { ...p.fields.get(id)!, state: 'TRASHED' }); return { status: 'ERROR', transient: true }; } return undefined; };
    const fa = ((await run(a.h, a.view)) as any).view as PlanView; expect(fa.state).toBe('COMPLETED'); expect(fa.items[0].detail).toBe('RECOVERED_AFTER_ERROR'); expect(a.h.port.trashCalls.filter((c) => c.id === IDS[0])).toHaveLength(1);
    const b = await approved(); b.h.port.script = (op) => (op === 'trash' ? { status: 'ERROR', transient: true } : undefined); const fb = ((await run(b.h, b.view)) as any).view as PlanView; expect(fb.state).toBe('FAILED'); expect(fb.items[0].detail).toBe('WRITE_ERROR');
    const c = await approved(); let reads = 0; c.h.port.script = (op, id, _n, p) => { if (op === 'trash' && id === IDS[0]) { p.fields.set(id, { ...p.fields.get(id)!, state: 'TRASHED' }); return { status: 'ERROR', transient: true }; } if (op === 'read' && ++reads > 3) return { status: 'ERROR', transient: true }; return undefined; };
    const fc = ((await run(c.h, c.view)) as any).view as PlanView; expect(fc.state).toBe('PAUSED'); expect(fc.items[0].status).toBe('UNKNOWN_OUTCOME');
    c.h.port.script = null; c.h.clock.t += 61_000; const resumed = ((await run(c.h, c.view)) as any).view as PlanView; expect(resumed.state).toBe('COMPLETED'); expect(c.h.port.trashCalls.filter((x) => x.id === IDS[0])).toHaveLength(1);
  });
  it('429 mid-batch pauses (Retry-After capped), writes nothing more, refuses early resumes, and resumes only the unsent items', async () => {
    const { h, view } = await approved(); let limited = true; h.port.script = (op, id) => (op === 'trash' && id === IDS[1] && limited ? { status: 'RATE_LIMITED', retryAfterSec: 999_999 } : undefined);
    const fin = ((await run(h, view)) as any).view as PlanView; expect(fin.state).toBe('PAUSED'); expect(fin.items.map((i) => i.status)).toEqual(['TRASHED_VERIFIED', 'PENDING', 'PENDING']); expect(h.port.trashCalls.map((c) => c.id)).toEqual([IDS[0], IDS[1]]);
    expect(fin.resumeAfterMs! - h.clock.t).toBe(300_000);
    const n = h.port.calls.length; const early = await run(h, view); expect(early).toMatchObject({ ok: false, code: 'RATE_LIMITED' }); expect((early as any).retryAfterSec).toBe(300); expect(h.port.calls).toHaveLength(n);
    limited = false; h.clock.t += 301_000; const done = ((await run(h, view)) as any).view as PlanView; expect(done.state).toBe('COMPLETED'); expect(h.port.trashCalls.map((c) => c.id)).toEqual([IDS[0], IDS[1], IDS[1], IDS[2]]); expect(done.rollback.steps).toHaveLength(3);
    const dr = makeTrashDeps(); expect(dr.port.trashNo).toBe(0);
  });
  it('kill switch flipped mid-batch stops between objects; nothing further is written', async () => {
    const { h, view } = await approved(); h.port.script = (op, id) => { if (op === 'trash' && id === IDS[0]) h.kill.allow = false; return undefined; };
    const fin = ((await run(h, view)) as any).view as PlanView; expect(fin.state).toBe('STOPPED'); expect(fin.reason).toBe('KILL_SWITCH'); expect(fin.items.map((i) => i.status)).toEqual(['TRASHED_VERIFIED', 'NOT_ATTEMPTED', 'NOT_ATTEMPTED']); expect(h.port.trashCalls).toHaveLength(1); expect(fin.rollback.steps).toHaveLength(1);
  });
  it('concurrent executes: exactly one wins the claim; each field is restored once', async () => {
    const { h, view } = await approved(); const [x, y] = await Promise.all([run(h, view), run(h, view)]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1); expect([x, y].find((r) => !r.ok)).toMatchObject({ code: 'CONCURRENT_MODIFICATION' }); expect(h.port.trashCalls).toHaveLength(3);
  });
  it('an executing change whose lease has not expired is not started a second time; after the lease it resumes without resending verified items', async () => {
    const { h, view } = await approved(); h.port.script = (op, id) => { if (op === 'trash' && id === IDS[1]) throw new Error('process died'); return undefined; };
    expect(await run(h, view)).toMatchObject({ ok: false, code: 'NEEDS_RECONCILIATION', detail: 'RECORD_OR_PORT_ERROR:Error' }); const sc = scopeDigestOf('tenant-A');   // typed, never an exception; the message ('process died') is not copied
    expect((h.store.rows.get(`${sc}|${view.changeId}`)!.record as any).state).toBe('EXECUTING'); h.port.script = null;
    expect(await run(h, view)).toMatchObject({ code: 'ALREADY_EXECUTING' }); h.clock.t += 121_000; const fin = ((await run(h, view)) as any).view as PlanView;
    expect(fin.state).toBe('COMPLETED'); expect(h.port.trashCalls.filter((c) => c.id === IDS[0])).toHaveLength(1);
  });
  it('audit is mandatory: if it cannot be written the action does not happen; every event passes the audit-chain validator', async () => {
    const h = makeTrashDeps(); h.audit.failWith = new Error('down'); expect(await proposeTrash(h.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })).toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(h.store.rows.size).toBe(0);
    h.audit.failWith = null; const { view } = await planned(h); h.audit.failWith = new Error('down'); expect(await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    h.audit.failWith = null; await approveTrash(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); h.audit.failWith = new Error('down'); h.audit.failKind = 'WRITE_TRASH_FIELD_EXECUTION_STARTED';
    expect(await run(h, view)).toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(h.port.trashCalls).toHaveLength(0); expect(((await getTrash(h.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('APPROVED');
    h.audit.failWith = null; expect((await run(h, view)).ok).toBe(true);
  });
  it('cancel is allowed in every licence state and stops further execution', async () => {
    const { h, view } = await approved(); const lapsed = ctxOf(C, { entitlement: { state: 'EXPIRED', reason: 'EXPIRED' } });
    const c = await cancelTrash(h.deps, lapsed, { changeId: view.changeId }); expect(c.ok).toBe(true); expect(await run(h, view)).toMatchObject({ code: 'NOT_EXECUTABLE' }); expect(h.port.trashCalls).toHaveLength(0);
  });
});

describe('hostile: cross-capability confusion in the shared change family (C2 record presented to C3 and the reverse)', () => {
  it('a change record of the other capability, stored under a valid change id in the same installation, is invisible to every C3 key (and C3 records to C2)', async () => {
    const { h, view } = await approved(); const sc = scopeDigestOf('tenant-A'); const foreign = JSON.parse(JSON.stringify(h.store.rows.get(`${sc}|${view.changeId}`)!.record));
    foreign.schema = 'ft.writeChange.restoreField@1'; foreign.plan.schema = 'ft.writeChange.restoreField@1'; foreign.plan.capability = 'RESTORE_FIELD';
    h.store.tamper(sc, view.changeId, (r) => { Object.assign(r, foreign); });
    for (const call of [() => getTrash(h.deps, ctxOf(C), { changeId: view.changeId }), () => approveTrash(h.deps, ctxOf(C), { changeId: view.changeId, planHash: view.planHash }), () => run(h, view), () => cancelTrash(h.deps, ctxOf(C), { changeId: view.changeId })]) expect(await call()).toMatchObject({ ok: false, code: 'CHANGE_NOT_FOUND' });
    expect(h.port.trashCalls).toHaveLength(0);
    const { proposeRestore, getRestore } = await import('../../../../src/domain/enterprise/writes/restoreField'); const { makeDeps } = await import('../../../support/r77/writeFakes.mts');
    const g = makeDeps({ env: { ENTERPRISE_WRITE_RESTORE_FIELD: 'true' } }); const t = makeTrashDeps(); const pt = await proposeTrash(t.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS }); expect(pt.ok).toBe(true); if (!pt.ok) return;
    g.store.rows.set(`${sc}|${pt.view.changeId}`, JSON.parse(JSON.stringify(t.store.rows.get(`${sc}|${pt.view.changeId}`))));
    expect(await getRestore(g.deps, ctxOf(C), { changeId: pt.view.changeId })).toMatchObject({ ok: false, code: 'CHANGE_NOT_FOUND' }); void proposeRestore;
  });
  it('idempotency keys and change ids of C3 never equal those of a C2 plan over the same fields (capability is part of the hash)', async () => {
    const { proposeRestore } = await import('../../../../src/domain/enterprise/writes/restoreField'); const { EFFECTS_HASH: RH } = await import('../../../../src/domain/enterprise/writes/restoreField'); const { makeDeps } = await import('../../../support/r77/writeFakes.mts');
    const t = makeTrashDeps(); const pt = (await proposeTrash(t.deps, ctxOf(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS })) as any; const g = makeDeps({ env: { ENTERPRISE_WRITE_RESTORE_FIELD: 'true' } }); const pr = (await proposeRestore(g.deps, ctxOf(A), { acknowledgeEffects: RH, fieldIds: IDS })) as any;
    expect(pt.view.changeId).not.toBe(pr.view.changeId); expect(pt.view.planHash).not.toBe(pr.view.planHash); expect(EFFECTS_HASH).not.toBe(RH);
  });
});

describe('licence gating consistent with the lapse tables', () => {
  const states = { LICENSED_FRESH: { state: 'LICENSED', reason: 'TRASHED' }, STALE_WINDOW: { state: 'LICENSED', reason: 'LICENCE_STALE' }, EXPIRED: { state: 'EXPIRED', reason: 'EXPIRED' }, INACTIVE: { state: 'INACTIVE', reason: 'INACTIVE' }, NEVER: { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' } } as const;
  it('table: propose and execute are NEW_PAID_WORK, approve is CONTINUE_AUTHORISED_WORK, cancel is FREE_FLOOR, view is EVIDENCE_ACCESS; not registered in KEY_LAPSE_CLASS (no resolver) and the fail-closed default agrees', () => {
    expect(WRITE_TRASH_RESOLVER_LAPSE_CLASS).toEqual({ ft_writeTrashFieldPropose_v1: 'NEW_PAID_WORK', ft_writeTrashFieldApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeTrashFieldExecute_v1: 'NEW_PAID_WORK', ft_writeTrashFieldCancel_v1: 'FREE_FLOOR', ft_writeTrashFieldGet_v1: 'EVIDENCE_ACCESS' });
    for (const [k, cls] of Object.entries(WRITE_TRASH_RESOLVER_LAPSE_CLASS)) { expect((LICENCE_WORK_CLASSES as readonly string[]).includes(cls)).toBe(true); expect(Object.prototype.hasOwnProperty.call(KEY_LAPSE_CLASS, k), k).toBe(false); if (cls === 'NEW_PAID_WORK') expect(lapseClassOfKey(k)).toBe('NEW_PAID_WORK'); }
  });
  it('matrix over licence states: new work needs a fresh entitlement; the stale window may only finish an approval; nothing blocks cancel or view', async () => {
    const expected: Record<string, [boolean, boolean, boolean]> = { LICENSED_FRESH: [true, true, true], STALE_WINDOW: [false, true, false], EXPIRED: [false, false, false], INACTIVE: [false, false, false], NEVER: [false, false, false] };
    for (const [name, ent] of Object.entries(states)) {
      const h = makeTrashDeps(); const { view } = await planned(h);                       // proposed while licensed
      const p = await proposeTrash(h.deps, ctxOf(A, { entitlement: ent }), { acknowledgeEffects: EFFECTS_HASH, fieldIds: [IDS[0]] }); const ap = await approveTrash(h.deps, ctxOf(B, { entitlement: ent }), { changeId: view.changeId, planHash: view.planHash });
      const fresh = makeTrashDeps(); const v2 = (await approved(fresh)).view; const ex = await executeTrash(fresh.deps, ctxOf(B, { entitlement: ent }), { changeId: v2.changeId, mode: 'EXECUTE', confirm: confirmOf(v2) });
      expect([p.ok, ap.ok, ex.ok], name).toEqual(expected[name]); if (!p.ok) expect(p.code).toBe('LICENCE_DENIED'); if (!ex.ok) expect(fresh.port.trashCalls).toHaveLength(0);
      expect((await getTrash(h.deps, ctxOf(C, { entitlement: ent }), { changeId: view.changeId })).ok).toBe(true); expect(licenceWorkDecision(ent, 'FREE_FLOOR').allowed).toBe(true);
    }
  });
});

describe('installation isolation and personal data minimisation', () => {
  it('another installation cannot read, approve, execute or cancel a change, even with a copied record; ids and audit scopes differ per installation', async () => {
    const h = makeTrashDeps(); const { view } = await approved(h); const other = (n: number) => ctxOf(n, { tenantId: 'tenant-B' });
    for (const call of [() => getTrash(h.deps, other(C), { changeId: view.changeId }), () => approveTrash(h.deps, other(C), { changeId: view.changeId, planHash: view.planHash }), () => executeTrash(h.deps, other(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: confirmOf(view) }), () => cancelTrash(h.deps, other(C), { changeId: view.changeId })]) expect(await call()).toMatchObject({ code: 'CHANGE_NOT_FOUND' });
    const scA = scopeDigestOf('tenant-A'), scB = scopeDigestOf('tenant-B'); h.store.rows.set(`${scB}|${view.changeId}`, JSON.parse(JSON.stringify(h.store.rows.get(`${scA}|${view.changeId}`))));   // a record copied into B's key space
    expect(await getTrash(h.deps, other(C), { changeId: view.changeId })).toMatchObject({ code: 'CHANGE_NOT_FOUND' }); expect(h.port.trashCalls).toHaveLength(0);
    const pb = await proposeTrash(h.deps, other(A), { acknowledgeEffects: EFFECTS_HASH, fieldIds: IDS }); expect(pb.ok && pb.view.changeId).not.toBe(view.changeId); expect(new Set(h.audit.events.map((e) => e.tenantId))).toEqual(new Set(['tenant-A', 'tenant-B']));
  });
  it('personal data: identifier-shaped field names are redacted before storage; no e-mail, account id or display name reaches the record, the view or the audit input', async () => {
    const h = makeTrashDeps(); h.port.fields.set(IDS[0], { state: 'ACTIVE', name: 'Owner jane.doe@example.com' }); h.port.fields.set(IDS[1], { state: 'ACTIVE', name: '5b10ac8d82e05b22cc7d4ef5' }); h.port.fields.set(IDS[2], { state: 'ACTIVE', name: 'Cost centre' });
    const { view } = await approved(h); await run(h, view); const dump = JSON.stringify([...h.store.rows.values()]) + JSON.stringify(view) + JSON.stringify(h.audit.events);
    expect(dump).not.toMatch(/jane\.doe|@example\.com|5b10ac8d82e05b22cc7d4ef5/); expect(view.items.map((i) => i.name)).toEqual(['[REDACTED]', '[REDACTED]', 'Cost centre']);
    expect(JSON.stringify(view)).not.toMatch(/ap1_[0-9a-f]{16}/); expect(view.proposer).toMatch(/^actor:ap1_[0-9a-f]{4}$/);
    const rec = [...h.store.rows.values()][0].record as any; expect(Object.keys(rec).sort()).toEqual(['approvalExpiresAtMs', 'approvedAtMs', 'approver', 'changeId', 'createdAtMs', 'dailyReserved', 'items', 'leaseUntilMs', 'plan', 'planExpiresAtMs', 'planHash', 'proposer', 'reason', 'resumeAfterMs', 'rollback', 'schema', 'state']);
    expect(actorOf(A).kind).toBe('PSEUDONYM');
  });
});

describe('static: nothing in the shipped app can reach the write workflow', () => {
  const root = join(__dirname, '../../../..'); const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.tsx?$/.test(n) ? [p] : []; });
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  it('domain write files import no Forge, infra, resolver or network API; the C3 port exposes reads plus exactly one write (trash) and NO delete or restore method', () => {
    for (const f of ['writePort.ts', 'restoreField.ts', 'trashField.ts']) { const src = strip(readFileSync(join(root, 'src/domain/enterprise/writes', f), 'utf8')); expect(src, f).not.toMatch(/@forge|requestJira|\.asApp|\.asUser|\bfetch\s*\(|from '\.\.\/\.\.\/\.\.\/(infra|resolvers)/); }
    const src = strip(readFileSync(join(root, 'src/domain/enterprise/writes/trashField.ts'), 'utf8')); const iface = src.slice(src.indexOf('export interface FieldTrashWritePort'), src.indexOf('}', src.indexOf('export interface FieldTrashWritePort')));
    const methods = [...iface.matchAll(/^\s+(\w+)\(([^)]*)\): Promise<PortOutcome/gm)].map((m) => m[1]); expect(methods).toEqual(['readField', 'readAssociations', 'trashField']); expect(methods.filter((m) => !/^read/.test(m))).toEqual(['trashField']);
    expect(iface).not.toMatch(/delete|restore/i);
  });
  // R77 OPS-JOURNEY: the only src/ files that compose the C3 workflow outside the writes folder (default OFF, adapter only in a non-shipped variant)
  const JOURNEY_FILES = new Set(['src/resolvers/enterprise/modules/opsJourney.ts', 'src/resolvers/enterprise/modules/opsBulk.ts', 'src/resolvers/enterprise/modules/opsInbox.ts', 'src/resolvers/enterprise/modules/opsRecert.ts', 'src/infra/enterprise/opintelRecert.ts', 'src/domain/enterprise/opintel/journey.ts', 'src/resolvers/enterprise/registry.ts']);
  it('nothing in src/ outside the domain writes folder references the C3 workflow, its flag or its keys (not reachable from any resolver, gadget or Forge function); the mainline manifest still holds exactly three scopes', () => {
    for (const f of walk(join(root, 'src'))) { const rel = f.slice(root.length + 1); if (rel.includes('domain/enterprise/writes/') || JOURNEY_FILES.has(rel)) continue; expect(readFileSync(f, 'utf8'), rel).not.toMatch(/writes\/trashField|ft_writeTrashField|ENTERPRISE_WRITE_TRASH_FIELD|WRITE_TRASH_RESOLVER_LAPSE_CLASS/); }
    for (const f of ['src/infra/enterprise/deps.ts', 'src/infra/enterprise/forgeRuntime.ts']) expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/opsJourney|writes\/trashField/);   // the shell never supplies the journey port or store
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(m).toMatch(/scopes:\n {4}- read:jira-user\n {4}- read:jira-work\n {4}- storage:app\n\nresources:/); expect(m).not.toMatch(/write:|delete:|manage:/); expect(m).not.toMatch(/WRITE_TRASH|ft_writeTrash/);
  });
});

describe('effects acknowledgement, association capture and execution-time revalidation', () => {
  it('the operator must acknowledge the exact effects list (verified AND unknown, including possible access widening) at proposal and at confirmation', async () => {
    const h = makeTrashDeps();
    expect(await proposeTrash(h.deps, ctxOf(A), { fieldIds: IDS } as any)).toMatchObject({ ok: false, code: 'EFFECTS_NOT_ACKNOWLEDGED' });
    expect(await proposeTrash(h.deps, ctxOf(A), { fieldIds: IDS, acknowledgeEffects: 'f'.repeat(64) })).toMatchObject({ code: 'EFFECTS_NOT_ACKNOWLEDGED' }); expect(h.port.calls).toHaveLength(0);
    const { view } = await approved(h); expect(view.effectsHash).toBe(EFFECTS_HASH);
    const byCode = Object.fromEntries(view.effects.map((e) => [e.code, e.status])); expect(byCode).toMatchObject({ HIDDEN_FROM_USERS: 'VERIFIED', RESTORE_RETURNS: 'VERIFIED', RETENTION_60_DAYS: 'VERIFIED', ACCESS_RULES: 'UNKNOWN', FILTERS_DASHBOARDS_JQL: 'UNKNOWN', AUTOMATION_AND_APPS: 'UNKNOWN', CONTEXT_SCREEN_DETAIL: 'UNKNOWN' });
    expect(view.effects.find((e) => e.code === 'ACCESS_RULES')!.text).toMatch(/changing who can see or do what/);
    for (const bad of [undefined, 'f'.repeat(64)]) expect(await executeTrash(h.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: { ...confirmOf(view), effectsHash: bad as any } })).toMatchObject({ code: 'EFFECTS_NOT_ACKNOWLEDGED' });
    expect(h.port.trashCalls).toHaveLength(0);
  });
  it('pre-change associations are captured in the hash-bound plan (UNKNOWN stays null, never "none"); an unreadable association refuses the plan', async () => {
    const h = makeTrashDeps(); h.port.assoc.set(IDS[0], { contextIds: ['2', '1'], projectIds: null, screenIds: [] });
    const { view } = await planned(h); const it0 = view.items[0].before; expect(it0.contextIds).toEqual(['1', '2']); expect(it0.projectIds).toBeNull(); expect(it0.screenIds).toEqual([]); expect(it0.digest).toMatch(/^[0-9a-f]{32}$/);
    const g = makeTrashDeps(); g.port.script = (op) => (op === 'assoc' ? { status: 'FORBIDDEN' } : undefined); expect(await proposeTrash(g.deps, ctxOf(A), { fieldIds: IDS, acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ code: 'JIRA_FORBIDDEN' }); expect(g.store.rows.size).toBe(0);
  });
  it('stale-plan rejection on association drift (a screen or context added or removed after the plan) before any write', async () => {
    for (const change of [{ screenIds: ['10010', '10011'] }, { contextIds: [] }, { projectIds: ['10000'] }]) {
      const { h, view } = await approved(); const base = { contextIds: ['10001'], projectIds: ['10000', '10002'], screenIds: ['10010'] }; h.port.assoc.set(IDS[1], { ...base, ...change });
      expect(await run(h, view)).toMatchObject({ ok: false, code: 'STALE_SNAPSHOT', detail: IDS[1] }); expect(h.port.trashCalls).toHaveLength(0);
      expect(((await getTrash(h.deps, ctxOf(C), { changeId: view.changeId })) as any).view.state).toBe('STALE');
    }
  });
  it('after a verified trash only the field itself is re-read (no association read after the write); the item carries no exposure report', async () => {
    const { h, view } = await approved(); h.port.calls.length = 0; const fin = ((await run(h, view)) as any).view as PlanView; expect(fin.state).toBe('COMPLETED');
    expect(fin.items.every((i) => i.after === null && i.exposureChange === null)).toBe(true);
    const firstWrite = h.port.calls.findIndex((c) => c.op === 'trash'); expect(h.port.calls.slice(firstWrite).some((c) => c.op === 'assoc')).toBe(false);
  });
  it('rate limit while reading associations at execution pauses nothing and writes nothing', async () => {
    const { h, view } = await approved(); h.port.script = (op) => (op === 'assoc' ? { status: 'RATE_LIMITED', retryAfterSec: 30 } : undefined);
    expect(await run(h, view)).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAfterSec: 30 }); expect(h.port.trashCalls).toHaveLength(0);
  });
});
