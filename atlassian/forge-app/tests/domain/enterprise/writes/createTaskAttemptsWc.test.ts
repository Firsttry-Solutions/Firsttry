/**
 * WC-C1 reconciliation safeguards: elapsed time is never proof of absence, a known created key is read back directly, a durable bounded attempt count is persisted and enforced, reconciliation needs an explicit
 * authorised administrator action, and an ambiguous creation is never resent automatically (it stays UNKNOWN when reliable reconciliation is unavailable).
 */
import { describe, it, expect } from 'vitest';
import { MAX_CREATE_ATTEMPTS, UNKNOWN_WAIT_MS, approveTask, executeTask, getTask, proposeTask, reconcileTask, type TaskView } from '../../../../src/domain/enterprise/writes/createTask';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { ctxOf, makeTaskDeps } from '../../../support/r77/writeFakes.mts';

const A = 1, B = 2, C = 3;
type H = ReturnType<typeof makeTaskDeps>;
const SPEC = { projectKey: 'OPS', issueTypeId: '10002', summary: 'Fix the field', description: 'd', findingRef: `rvw_${'d'.repeat(32)}` };
const confirmOf = (v: TaskView) => ({ planHash: v.planHash, actions: ['CREATE_TASK'], itemCount: 1 });
async function approved() { const h = makeTaskDeps(); const p: any = await proposeTask(h.deps, ctxOf(A), SPEC); expect(p.ok).toBe(true); const v: TaskView = p.view; expect((await approveTask(h.deps, ctxOf(B), { changeId: v.changeId, planHash: v.planHash })).ok).toBe(true); return { h, v }; }
const run = (h: H, v: TaskView) => executeTask(h.deps, ctxOf(B), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(v) });
const rec = (h: H, id: string): any => h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)!.record;
const unknownOnCreate = (h: H) => { h.port.script = (op) => (op === 'create' ? { status: 'ERROR', transient: true } : undefined); };

describe('durable bounded attempts', () => {
  it('the attempt count is persisted in the record: 1 after the first execution, 2 after the one permitted new attempt', async () => {
    const { h, v } = await approved(); expect(rec(h, v.changeId).attempts ?? 0).toBe(0); unknownOnCreate(h);
    expect(((await run(h, v)) as any).view.state).toBe('UNKNOWN_OUTCOME'); expect(rec(h, v.changeId).attempts).toBe(1);
    h.clock.t += UNKNOWN_WAIT_MS + 1000; expect(((await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId, declareNoneExists: true })) as any).view.state).toBe('APPROVED');
    expect(rec(h, v.changeId).attempts).toBe(1); await run(h, v); expect(rec(h, v.changeId).attempts).toBe(2); expect(MAX_CREATE_ATTEMPTS).toBe(2);
  });
  it('at the cap the reopen is refused with ATTEMPT_LIMIT_REACHED, the state stays UNKNOWN_OUTCOME and nothing is resent', async () => {
    const { h, v } = await approved(); unknownOnCreate(h); await run(h, v);
    h.clock.t += UNKNOWN_WAIT_MS + 1000; await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId, declareNoneExists: true }); expect(((await run(h, v)) as any).view.state).toBe('UNKNOWN_OUTCOME'); expect(h.port.createCalls).toHaveLength(2);
    h.clock.t += UNKNOWN_WAIT_MS + 1000; expect(await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId, declareNoneExists: true })).toMatchObject({ ok: false, code: 'ATTEMPT_LIMIT_REACHED' });
    expect((await state(h, v.changeId)).state).toBe('UNKNOWN_OUTCOME'); expect(await run(h, v)).toMatchObject({ ok: false, code: 'OUTCOME_UNKNOWN_RECONCILE_REQUIRED' }); expect(h.port.createCalls).toHaveLength(2);
  });
  it('the cap is enforced by execute itself, not only by reconcile: an approved record already at the cap is refused before any Jira write', async () => {
    const { h, v } = await approved(); const sc = scopeDigestOf('tenant-A'); const row = h.store.rows.get(`${sc}|${v.changeId}`)!; row.record = { ...row.record, attempts: MAX_CREATE_ATTEMPTS };
    expect(await run(h, v)).toMatchObject({ ok: false, code: 'ATTEMPT_LIMIT_REACHED' }); expect(h.port.createCalls).toHaveLength(0);
  });
  it('a rate-limited pause (definitely not created) does not consume an attempt', async () => {
    const { h, v } = await approved(); h.port.script = (op) => (op === 'create' ? { status: 'RATE_LIMITED', retryAfterSec: 5 } : undefined);
    expect(((await run(h, v)) as any).view.state).toBe('PAUSED'); expect(rec(h, v.changeId).attempts ?? 0).toBe(0);
  });
});

describe('elapsed time is never proof of absence', () => {
  it('without an explicit declaration no amount of time changes an UNKNOWN outcome or reopens it', async () => {
    const { h, v } = await approved(); h.port.applyThenError = true; h.port.hideFromSearch = true; await run(h, v); h.clock.t += 7 * 24 * 3600_000;
    expect(await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId })).toMatchObject({ ok: false, code: 'NOT_FOUND_YET' }); expect((await state(h, v.changeId)).state).toBe('UNKNOWN_OUTCOME'); expect(h.port.createCalls).toHaveLength(1);
  });
  it('a reopen is an administrator declaration, recorded as such, never as a finding of absence', async () => {
    const { h, v } = await approved(); unknownOnCreate(h); await run(h, v); h.clock.t += UNKNOWN_WAIT_MS + 1000;
    const r: any = await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId, declareNoneExists: true }); expect(r.view.reason).toBe('NONE_DECLARED_BY_ADMINISTRATOR'); expect(JSON.stringify(h.audit.events)).not.toMatch(/FOUND_AFTER_WAIT/);
  });
});

describe('a known created key is read back directly', () => {
  async function unknownWithKey() { const { h, v } = await approved(); let reads = 0; h.port.script = (op) => (op === 'read' && ++reads === 1 ? { status: 'ERROR', transient: true } : undefined); hide(h); const r: any = await run(h, v); expect(r.view.state).toBe('UNKNOWN_OUTCOME'); expect(r.view.createdKey).toMatch(/^OPS-/); h.port.script = null; return { h, v }; }
  const hide = (h: H) => { h.port.hideFromSearch = true; };
  it('reconcile reads the key directly (no marker search needed) and adopts it', async () => {
    const { h, v } = await unknownWithKey(); h.port.calls.length = 0; const r: any = await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId }); expect(r.view.state).toBe('COMPLETED'); expect(h.port.calls.map((c) => c.op)).toEqual(['read']); expect(h.port.createCalls).toHaveLength(0);
  });
  it('an unreadable known key keeps the outcome UNKNOWN; a declaration of absence is refused while the key is known; a mismatch is refused', async () => {
    const { h, v } = await unknownWithKey(); h.port.script = (op) => (op === 'read' ? { status: 'ERROR', transient: true } : undefined);
    expect((await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId })).ok).toBe(false); expect((await state(h, v.changeId)).state).toBe('UNKNOWN_OUTCOME');
    h.port.script = null; h.clock.t += UNKNOWN_WAIT_MS + 1000; const key = (await state(h, v.changeId)).createdKey!; const saved = h.port.issues.get(key)!; h.port.issues.delete(key);
    expect(await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId })).toMatchObject({ ok: false, code: 'KNOWN_KEY_NOT_READABLE' });
    expect(await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId, declareNoneExists: true })).toMatchObject({ ok: false, code: 'CREATED_KEY_KNOWN' }); expect(h.port.createCalls).toHaveLength(1);
    h.port.issues.set(key, { ...saved, labels: [] }); expect(await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId })).toMatchObject({ ok: false, code: 'ISSUE_DOES_NOT_MATCH' });
  });
});

describe('reconciliation is an explicit, authorised administrator action', () => {
  it('a non-administrator, a different administrator and a missing licence-class entitlement are refused', async () => {
    const { h, v } = await approved(); h.port.applyThenError = true; await run(h, v);
    expect(await reconcileTask(h.deps, ctxOf(B, { administrator: false }), { changeId: v.changeId })).toMatchObject({ ok: false, code: 'NOT_ADMINISTRATOR' });
    expect(await reconcileTask(h.deps, ctxOf(C), { changeId: v.changeId })).toMatchObject({ ok: false, code: 'EXECUTOR_NOT_APPROVER' });
    expect(await reconcileTask(h.deps, ctxOf(A), { changeId: v.changeId })).toMatchObject({ ok: false });
  });
  it('an unreadable marker search leaves the outcome UNKNOWN and nothing is resent', async () => {
    const { h, v } = await approved(); h.port.applyThenError = true; await run(h, v); h.port.script = (op) => (op === 'find' ? { status: 'ERROR', transient: true } : undefined);
    expect((await reconcileTask(h.deps, ctxOf(B), { changeId: v.changeId })).ok).toBe(false); expect((await state(h, v.changeId)).state).toBe('UNKNOWN_OUTCOME'); expect(h.port.createCalls).toHaveLength(1);
  });
});
const state = async (h: H, id: string) => { const g: any = await getTask(h.deps, ctxOf(C), { changeId: id }); if (!g.view) throw new Error(JSON.stringify(g)); return g.view as TaskView; };
