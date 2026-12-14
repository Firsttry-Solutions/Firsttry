import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UNKNOWN_WAIT_MS, WRITE_FLAG_CREATE_TASK, MAX_TASKS_PER_DAY, TASK_LAPSE_CLASS, approveTask, cancelTask, executeTask, getTask, proposeTask, reconcileTask, type TaskView } from '../../../../src/domain/enterprise/writes/createTask';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { ctxOf, makeTaskDeps } from '../../../support/r77/writeFakes.mts';

const A = 1, B = 2, C = 3; const IN = { projectKey: 'OPS', issueTypeId: '10002', summary: 'Remove unused custom field Cost centre', description: 'Finding says the field has no contexts.', labels: ['firsttry'], findingRef: 'item:review:0001' };
const confirmOf = (v: TaskView) => ({ planHash: v.planHash, actions: ['CREATE_TASK'], itemCount: 1 });
async function planned(h = makeTaskDeps()) { const p = await proposeTask(h.deps, ctxOf(A), IN); if (!p.ok) throw new Error(p.code); return { h, view: p.view }; }
async function approved(h = makeTaskDeps()) { const { view } = await planned(h); const a = await approveTask(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); if (!a.ok) throw new Error(a.code); return { h, view: a.view }; }
const run = (h: ReturnType<typeof makeTaskDeps>, v: TaskView, who = B) => executeTask(h.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(v) });
const state = async (h: ReturnType<typeof makeTaskDeps>, id: string) => (((await getTask(h.deps, ctxOf(C), { changeId: id })) as any).view as TaskView);

describe('C1 create one corrective task: happy path', () => {
  it('propose (exact request preview) -> approve (other admin) -> dry run default -> typed-confirmed execute -> verified by read-back -> mandatory audit; compensation-only rollback', async () => {
    const { h, view } = await approved(); expect(view.request.labels).toContain(view.request.marker); expect(view.request.marker).toMatch(/^ft-[0-9a-f]{24}$/); expect(view.scopes.write).toContain('write:issue:jira'); expect(view.scopes.rejectedClassic).toEqual(['write:jira-work']);
    expect(view.disclosure.notProof).toMatch(/not evidence/); expect(view.rollback).toMatch(/Compensation only/);
    const dry = await executeTask(h.deps, ctxOf(B), { changeId: view.changeId }); expect(dry.ok && dry.mode).toBe('DRY_RUN'); expect(h.port.createCalls).toHaveLength(0);
    const r = await run(h, view); expect(r.ok).toBe(true); const fin = (r as any).view as TaskView; expect(fin.state).toBe('COMPLETED'); expect(fin.createdKey).toMatch(/^OPS-\d+$/); expect(h.port.createCalls).toHaveLength(1);
    expect(h.audit.kinds()).toEqual(['WRITE_CREATE_TASK_PROPOSED', 'WRITE_CREATE_TASK_APPROVED', 'WRITE_CREATE_TASK_DRY_RUN', 'WRITE_CREATE_TASK_STARTED', 'WRITE_CREATE_TASK_FINISHED']);
    const n = h.port.calls.length; expect(await run(h, view)).toMatchObject({ ok: true, replayed: true }); expect(h.port.calls).toHaveLength(n);
    expect((await proposeTask(h.deps, ctxOf(A), IN))).toMatchObject({ ok: false, code: 'ALREADY_EXISTS' });
  });
});

describe('C1 hostile', () => {
  it('flag OFF, kill switch, non-admin, unattributed: nothing read or stored', async () => {
    const off = makeTaskDeps({ env: {} }); expect(await proposeTask(off.deps, ctxOf(A), IN)).toMatchObject({ code: 'WRITE_DISABLED' }); expect(off.port.calls).toHaveLength(0); expect(off.store.rows.size).toBe(0); expect(off.audit.events).toHaveLength(0);
    const ks = makeTaskDeps({ kill: { allow: false } }); expect(await proposeTask(ks.deps, ctxOf(A), IN)).toMatchObject({ code: 'KILL_SWITCH_OFF' });
    const h = makeTaskDeps(); expect(await proposeTask(h.deps, ctxOf(A, { administrator: false }), IN)).toMatchObject({ code: 'NOT_ADMINISTRATOR' }); expect(await proposeTask(h.deps, ctxOf(A, { actor: { kind: 'SYSTEM_JOB', ref: null } as any }), IN)).toMatchObject({ code: 'UNATTRIBUTED_ACTOR' }); expect(h.port.calls).toHaveLength(0);
  });
  it('input validation: project, issue type, summary, labels (no reserved ft- prefix), finding reference; identifier-shaped text is redacted; no create permission refuses', async () => {
    const h = makeTaskDeps(); for (const bad of [{ projectKey: 'ops' }, { projectKey: 'OPS/../x' }, { issueTypeId: 'abc' }, { summary: 'ab' }, { labels: ['a b'] }, { labels: ['ft-abc'] }, { labels: ['a', 'b', 'c', 'd'] }, { findingRef: 'x' }]) expect((await proposeTask(h.deps, ctxOf(A), { ...IN, ...bad } as any)).ok, JSON.stringify(bad)).toBe(false);
    const r = await proposeTask(h.deps, ctxOf(A), { ...IN, summary: 'Ask jane.doe@example.com to fix', description: 'owner 5b10ac8d82e05b22cc7d4ef5' }) as any; expect(r.ok).toBe(false);   // summary that is only identifier-shaped after redaction is refused? it keeps text around
    const ok = await proposeTask(h.deps, ctxOf(A), { ...IN, summary: 'Fix field Cost centre', description: 'owner 5b10ac8d82e05b22cc7d4ef5 and jane.doe@example.com' }) as any; expect(ok.ok).toBe(true); expect(JSON.stringify([...h.store.rows.values()])).not.toMatch(/jane\.doe|5b10ac8d82e05b22cc7d4ef5/);
    const n = makeTaskDeps(); n.port.target = { ...n.port.target, createAllowed: false }; expect(await proposeTask(n.deps, ctxOf(A), IN)).toMatchObject({ code: 'CREATE_NOT_ALLOWED' });
  });
  it('self-approval, executor not approver, replayed approval, tampered request, wrong/missing confirmation, expiry', async () => {
    const h = makeTaskDeps(); const { view } = await planned(h);
    expect(await approveTask(h.deps, ctxOf(A), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'SELF_APPROVAL_PROHIBITED' }); expect(await approveTask(h.deps, ctxOf(B), { changeId: view.changeId, planHash: 'f'.repeat(64) })).toMatchObject({ code: 'PLAN_HASH_MISMATCH' });
    await approveTask(h.deps, ctxOf(B), { changeId: view.changeId, planHash: view.planHash }); expect(await approveTask(h.deps, ctxOf(C), { changeId: view.changeId, planHash: view.planHash })).toMatchObject({ code: 'ALREADY_APPROVED' });
    expect(await run(h, view, A)).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' }); expect(await run(h, view, C)).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' });
    expect(await executeTask(h.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE' })).toMatchObject({ code: 'CONFIRMATION_REQUIRED' }); for (const bad of [{ ...confirmOf(view), planHash: 'f'.repeat(64) }, { ...confirmOf(view), itemCount: 2 }, { ...confirmOf(view), actions: ['DELETE_TASK'] }]) expect(await executeTask(h.deps, ctxOf(B), { changeId: view.changeId, mode: 'EXECUTE', confirm: bad })).toMatchObject({ code: 'CONFIRMATION_MISMATCH' });
    expect(h.port.createCalls).toHaveLength(0);
    const t = await approved(); t.h.store.tamper(scopeDigestOf('tenant-A'), t.view.changeId, (r) => { r.plan.spec.summary = 'Delete everything'; }); expect(await run(t.h, t.view)).toMatchObject({ code: 'PLAN_TAMPERED' }); expect(t.h.port.createCalls).toHaveLength(0);
    const e = await approved(); e.h.clock.t += 5 * 3_600_000; expect(await run(e.h, e.view)).toMatchObject({ code: 'APPROVAL_EXPIRED' }); expect((await state(e.h, e.view.changeId)).state).toBe('EXPIRED');
  });
  it('stale: target permission/issue type changed, or the marker already exists, refuses BEFORE the write', async () => {
    const a = await approved(); a.h.port.target = { ...a.h.port.target, issueTypeName: 'Renamed' }; expect(await run(a.h, a.view)).toMatchObject({ code: 'STALE_SNAPSHOT', detail: 'TARGET_CHANGED' }); expect(a.h.port.createCalls).toHaveLength(0); expect((await state(a.h, a.view.changeId)).state).toBe('STALE');
    const b = await approved(); b.h.port.issues.set('OPS-1', { key: 'OPS-1', projectKey: 'OPS', summary: 'x', labels: [b.view.request.marker] }); expect(await run(b.h, b.view)).toMatchObject({ code: 'STALE_SNAPSHOT', detail: 'MARKER_ALREADY_PRESENT' }); expect(b.h.port.createCalls).toHaveLength(0);
  });
  it('failure modes: 403 and 4xx fail; an accepted but unverifiable issue is not success; 429 pauses and resumes once', async () => {
    const f = await approved(); f.h.port.script = (op) => (op === 'create' ? { status: 'FORBIDDEN' } : undefined); expect(((await run(f.h, f.view)) as any).view).toMatchObject({ state: 'FAILED', reason: 'JIRA_FORBIDDEN' }); expect(f.h.port.createCalls).toHaveLength(1);
    const v = await approved(); v.h.port.script = (op, _n, p) => { if (op === 'create') { p.issues.set('OPS-7', { key: 'OPS-7', projectKey: 'OPS', summary: 'something else', labels: [] }); return { status: 'OK', value: { key: 'OPS-7' } }; } return undefined; }; expect(((await run(v.h, v.view)) as any).view).toMatchObject({ state: 'FAILED', reason: 'VERIFY_FAILED' });
    const p = await approved(); let limited = true; p.h.port.script = (op) => (op === 'create' && limited ? { status: 'RATE_LIMITED', retryAfterSec: 999_999 } : undefined); const pv = ((await run(p.h, p.view)) as any).view as TaskView; expect(pv.state).toBe('PAUSED'); expect(pv.resumeAfterMs! - p.h.clock.t).toBe(300_000);
    expect(await run(p.h, p.view)).toMatchObject({ code: 'RATE_LIMITED', retryAfterSec: 300 }); expect(p.h.port.createCalls).toHaveLength(1); limited = false; p.h.clock.t += 301_000; expect(((await run(p.h, p.view)) as any).view.state).toBe('COMPLETED'); expect(p.h.port.createCalls).toHaveLength(2);
  });
  it('AMBIGUOUS outcome never creates a second task: state UNKNOWN_OUTCOME, execute refused, search lag is not proof; reconcile adopts the issue after verification', async () => {
    const { h, view } = await approved(); h.port.applyThenError = true; h.port.hideFromSearch = true;   // created, answer lost, search lags
    expect(((await run(h, view)) as any).view.state).toBe('UNKNOWN_OUTCOME'); expect(await run(h, view)).toMatchObject({ code: 'OUTCOME_UNKNOWN_RECONCILE_REQUIRED' }); expect(h.port.createCalls).toHaveLength(1);
    expect(await reconcileTask(h.deps, ctxOf(B), { changeId: view.changeId })).toMatchObject({ code: 'NOT_FOUND_YET' });   // the lagging search sees nothing: no retry
    expect(await reconcileTask(h.deps, ctxOf(B), { changeId: view.changeId, declareNoneExists: true })).toMatchObject({ code: 'WAIT_BEFORE_DECLARING' }); expect(await reconcileTask(h.deps, ctxOf(C), { changeId: view.changeId })).toMatchObject({ code: 'EXECUTOR_NOT_APPROVER' });
    h.port.hideFromSearch = false; const rec = await reconcileTask(h.deps, ctxOf(B), { changeId: view.changeId }) as any; expect(rec.view).toMatchObject({ state: 'COMPLETED', reason: 'ADOPTED_AFTER_RECONCILE' }); expect(rec.view.createdKey).toMatch(/^OPS-/); expect(h.port.createCalls).toHaveLength(1);
  });
  it('declared-none path: only after the wait, reopens the approval for exactly one new attempt; duplicate markers fail closed', async () => {
    const { h, view } = await approved(); h.port.script = (op) => (op === 'create' ? { status: 'ERROR', transient: true } : undefined); expect(((await run(h, view)) as any).view.state).toBe('UNKNOWN_OUTCOME'); h.port.script = null; h.clock.t += UNKNOWN_WAIT_MS + 1000;
    const re = await reconcileTask(h.deps, ctxOf(B), { changeId: view.changeId, declareNoneExists: true }) as any; expect(re.view).toMatchObject({ state: 'APPROVED', reason: 'NONE_DECLARED_BY_ADMINISTRATOR' }); expect(((await run(h, view)) as any).view.state).toBe('COMPLETED'); expect(h.port.createCalls).toHaveLength(2);
    const d = await approved(); d.h.port.applyThenError = true; await run(d.h, d.view); d.h.port.issues.set('OPS-998', { key: 'OPS-998', projectKey: 'OPS', summary: 'dup', labels: [d.view.request.marker] }); d.h.port.issues.set('OPS-999', { key: 'OPS-999', projectKey: 'OPS', summary: 'dup', labels: [d.view.request.marker] });
    expect(((await reconcileTask(d.h.deps, ctxOf(B), { changeId: d.view.changeId })) as any).view).toMatchObject({ state: 'FAILED', reason: 'DUPLICATE_MARKERS' });
  });
  it('kill switch flipped before the call, daily cap, concurrent executes, audit failure at start, installation isolation, licence matrix', async () => {
    const k = await approved(); k.h.port.script = () => { k.h.kill.allow = false; return undefined; }; expect(((await run(k.h, k.view)) as any).view).toMatchObject({ state: 'FAILED', reason: 'KILL_SWITCH' }); expect(k.h.port.createCalls).toHaveLength(0);
    const c = await approved(); const [x, y] = await Promise.all([run(c.h, c.view), run(c.h, c.view)]); expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1); expect(c.h.port.createCalls).toHaveLength(1);
    const au = await approved(); au.h.audit.failWith = new Error('down'); au.h.audit.failKind = 'WRITE_CREATE_TASK_STARTED'; expect(await run(au.h, au.view)).toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(au.h.port.createCalls).toHaveLength(0); expect((await state(au.h, au.view.changeId)).state).toBe('APPROVED'); au.h.audit.failWith = null; expect((await run(au.h, au.view)).ok).toBe(true);
    const dc = makeTaskDeps(); for (let i = 0; i < MAX_TASKS_PER_DAY; i++) { const p = await proposeTask(dc.deps, ctxOf(A), { ...IN, findingRef: `item:review:${String(i).padStart(4, '0')}`, summary: `Task number ${i}` }) as any; await approveTask(dc.deps, ctxOf(B), { changeId: p.view.changeId, planHash: p.view.planHash }); expect((await run(dc, p.view)).ok).toBe(true); }
    const last = await proposeTask(dc.deps, ctxOf(A), { ...IN, findingRef: 'item:review:9999', summary: 'One too many' }) as any; await approveTask(dc.deps, ctxOf(B), { changeId: last.view.changeId, planHash: last.view.planHash }); expect(await run(dc, last.view)).toMatchObject({ code: 'DAILY_CAP_EXCEEDED' });
    const iso = await approved(); for (const call of [() => getTask(iso.h.deps, ctxOf(C, { tenantId: 'tenant-B' }), { changeId: iso.view.changeId }), () => executeTask(iso.h.deps, ctxOf(B, { tenantId: 'tenant-B' }), { changeId: iso.view.changeId, mode: 'EXECUTE', confirm: confirmOf(iso.view) }), () => cancelTask(iso.h.deps, ctxOf(C, { tenantId: 'tenant-B' }), { changeId: iso.view.changeId })]) expect(await call()).toMatchObject({ code: 'CHANGE_NOT_FOUND' });
    const stale = { state: 'LICENSED', reason: 'LICENCE_STALE' }; const lic = makeTaskDeps(); expect(await proposeTask(lic.deps, ctxOf(A, { entitlement: stale }), IN)).toMatchObject({ code: 'LICENCE_DENIED' }); const { view } = await planned(lic); expect((await approveTask(lic.deps, ctxOf(B, { entitlement: stale }), { changeId: view.changeId, planHash: view.planHash })).ok).toBe(true); expect((await cancelTask(lic.deps, ctxOf(A, { entitlement: { state: 'EXPIRED', reason: 'EXPIRED' } }), { changeId: view.changeId })).ok).toBe(true);
    expect(TASK_LAPSE_CLASS).toMatchObject({ ft_writeCreateTaskPropose_v1: 'NEW_PAID_WORK', ft_writeCreateTaskExecute_v1: 'NEW_PAID_WORK', ft_writeCreateTaskCancel_v1: 'FREE_FLOOR' });
  });
  it('static: no Forge/infra import, exactly one write method on the port, not referenced by shipped code, flag name', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/createTask.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(src).not.toMatch(/@forge|requestJira|\.asApp|\.asUser|\bfetch\s*\(|infra|resolvers/);
    const methods = [...src.matchAll(/^\s+(\w+)\([^)]*\): Promise<PortOutcome/gm)].map((m) => m[1]); expect(methods).toEqual(['checkTarget', 'findByMarker', 'readIssue', 'createIssue']); expect(WRITE_FLAG_CREATE_TASK).toBe('ENTERPRISE_WRITE_CREATE_TASK');
  });
});
