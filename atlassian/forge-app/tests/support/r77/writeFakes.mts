/** Fakes for the write workflow (R77): in-memory CAS store, scriptable fake Jira port that records every call, audit sink that validates every event. No Jira, no network. */
import { parseActorRef, type ActorRef } from '../../../src/domain/enterprise/actorRef';
import { validateAuditInput, type AuditAppendInput } from '../../../src/domain/enterprise/auditEvent';
import type { ChangeRecord, WorkflowDeps } from '../../../src/domain/enterprise/writes/restoreField';
import { WRITE_FLAG_RESTORE_FIELD, type FieldAssociations, type FieldRestoreWritePort, type FieldState, type PortOutcome, type StoredChange, type WriteChangeStore, type WriteContext } from '../../../src/domain/enterprise/writes/writePort';

export const actorOf = (n: number): ActorRef => { const v = parseActorRef({ kind: 'PSEUDONYM', ref: `ap1_${n.toString(16).padStart(16, '0')}` }); if (!v.ok) throw new Error('bad actor'); return v.value; };
export const LICENSED = { state: 'LICENSED', reason: 'ACTIVE' } as const;
export const ctxOf = (n: number, over: Partial<WriteContext> = {}): WriteContext => ({ tenantId: 'tenant-A', actor: actorOf(n), administrator: true, entitlement: LICENSED, ...over });

export class MemoryWriteStore<R = any> implements WriteChangeStore<R> {
  readonly rows = new Map<string, { record: R; version: number }>(); readonly daily = new Map<string, number>();
  private k = (s: string, id: string) => `${s}|${id}`;
  async get(scope: string, id: string): Promise<StoredChange<R> | null> { const r = this.rows.get(this.k(scope, id)); await Promise.resolve(); return r ? { record: JSON.parse(JSON.stringify(r.record)), version: r.version } : null; }
  async create(scope: string, id: string, record: R): Promise<boolean> { if (this.rows.has(this.k(scope, id))) return false; this.rows.set(this.k(scope, id), { record: JSON.parse(JSON.stringify(record)), version: 1 }); return true; }
  async replace(scope: string, id: string, record: R, expected: number): Promise<number | null> { const r = this.rows.get(this.k(scope, id)); if (!r || r.version !== expected) return null; r.record = JSON.parse(JSON.stringify(record)); r.version += 1; return r.version; }
  async reserveDaily(scope: string, day: string, n: number, cap: number): Promise<boolean> { const key = `${scope}|${day}`; const cur = this.daily.get(key) ?? 0; if (cur + n > cap) return false; this.daily.set(key, cur + n); return true; }
  tamper(scope: string, id: string, f: (r: any) => void): void { const r = this.rows.get(this.k(scope, id))!; const c = JSON.parse(JSON.stringify(r.record)); f(c); r.record = c; }
}

export type Script = (op: 'read' | 'restore' | 'assoc', id: string, callNo: number, port: FakeFieldPort) => PortOutcome<any> | undefined;
export class FakeFieldPort implements FieldRestoreWritePort {
  readonly fields = new Map<string, FieldState>(); readonly calls: { op: 'read' | 'restore' | 'assoc'; id: string; key?: string }[] = []; readonly assoc = new Map<string, FieldAssociations>(); script: Script | null = null; restoreNo = 0;
  constructor(ids: string[] = []) { for (const id of ids) this.fields.set(id, { state: 'TRASHED', name: `Field ${id}` }); }
  get restoreCalls() { return this.calls.filter((c) => c.op === 'restore'); }
  async readField(id: string): Promise<PortOutcome<FieldState>> { this.calls.push({ op: 'read', id }); const s = this.script?.('read', id, this.calls.length, this); if (s) return s; const f = this.fields.get(id); return { status: 'OK', value: f ? { ...f } : { state: 'ABSENT', name: '' } }; }
  async readAssociations(id: string): Promise<PortOutcome<FieldAssociations>> { this.calls.push({ op: 'assoc', id }); const s = this.script?.('assoc', id, this.calls.length, this); if (s) return s; return { status: 'OK', value: this.assoc.get(id) ?? { contextIds: ['10001'], projectIds: ['10000', '10002'], screenIds: ['10010'] } }; }
  async restoreField(id: string, key: string): Promise<PortOutcome<null>> {
    this.calls.push({ op: 'restore', id, key }); this.restoreNo += 1;
    const s = this.script?.('restore', id, this.restoreNo, this); if (s) return s;
    const f = this.fields.get(id); if (!f || f.state !== 'TRASHED') return { status: 'NOT_FOUND' }; this.fields.set(id, { ...f, state: 'ACTIVE' }); return { status: 'OK', value: null };
  }
}

export class AuditSink { readonly events: AuditAppendInput[] = []; failWith: Error | null = null; failKind: string | null = null;
  async append(i: AuditAppendInput): Promise<void> { const bad = validateAuditInput(i); if (bad) throw new Error(`INVALID_AUDIT:${bad}`); if (this.failWith && (!this.failKind || i.kind === this.failKind)) throw this.failWith; this.events.push(JSON.parse(JSON.stringify(i))); }
  kinds(): string[] { return this.events.map((e) => e.kind); } }

export function makeDeps(over: { ids?: string[]; env?: Record<string, string | undefined>; now?: { t: number }; kill?: { allow: boolean } } = {}) {
  const store = new MemoryWriteStore(), port = new FakeFieldPort(over.ids ?? ['customfield_10001', 'customfield_10002', 'customfield_10003']), audit = new AuditSink();
  const env: Record<string, string | undefined> = over.env ?? { [WRITE_FLAG_RESTORE_FIELD]: 'true' }; const clock = over.now ?? { t: Date.parse('2026-12-09T10:00:00Z') }; const kill = over.kill ?? { allow: true };
  const deps: WorkflowDeps = { store, port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { deps, store, port, audit, env, clock, kill };
}

/** Fake Jira for the create-task capability: issues by key, a lagging search (only issues older than `lag` calls are visible), scriptable outcomes, a log of every call. */
import type { IssueView, TargetInfo, TaskDeps, TaskSpec, TaskWritePort } from '../../../src/domain/enterprise/writes/createTask';
export class FakeTaskPort implements TaskWritePort {
  readonly issues = new Map<string, IssueView>(); readonly calls: { op: string; arg?: string }[] = []; target: TargetInfo = { projectKey: 'OPS', issueTypeId: '10002', issueTypeName: 'Task', createAllowed: true };
  script: ((op: 'check' | 'find' | 'read' | 'create', n: number, p: FakeTaskPort) => PortOutcome<any> | undefined) | null = null; n = 0; hideFromSearch = false; applyThenError = false; seq = 100; appliedAtCall = 0;
  get createCalls() { return this.calls.filter((c) => c.op === 'create'); }
  private s(op: 'check' | 'find' | 'read' | 'create') { this.n += 1; return this.script?.(op, this.n, this); }
  async checkTarget(): Promise<PortOutcome<TargetInfo>> { this.calls.push({ op: 'check' }); return this.s('check') ?? { status: 'OK', value: { ...this.target } }; }
  async findByMarker(m: string): Promise<PortOutcome<readonly string[]>> { this.calls.push({ op: 'find', arg: m }); return this.s('find') ?? { status: 'OK', value: this.hideFromSearch ? [] : [...this.issues.values()].filter((i) => i.labels.includes(m)).map((i) => i.key) }; }
  async readIssue(k: string): Promise<PortOutcome<IssueView | null>> { this.calls.push({ op: 'read', arg: k }); return this.s('read') ?? { status: 'OK', value: this.issues.get(k) ?? null }; }
  async createIssue(spec: TaskSpec, marker: string): Promise<PortOutcome<{ key: string }>> {
    this.calls.push({ op: 'create', arg: marker }); const s = this.s('create'); if (s) return s; const key = `${spec.projectKey}-${++this.seq}`; this.issues.set(key, { key, projectKey: spec.projectKey, summary: spec.summary, labels: [...spec.labels] });
    return this.applyThenError ? { status: 'ERROR', transient: true } : { status: 'OK', value: { key } };
  }
}
export function makeTaskDeps(over: { env?: Record<string, string | undefined>; now?: { t: number }; kill?: { allow: boolean } } = {}) {
  const store = new MemoryWriteStore<any>(), port = new FakeTaskPort(), audit = new AuditSink(); const env: Record<string, string | undefined> = over.env ?? { ENTERPRISE_WRITE_CREATE_TASK: 'true' }; const clock = over.now ?? { t: Date.parse('2026-12-09T10:00:00Z') }; const kill = over.kill ?? { allow: true };
  const deps: TaskDeps = { store, port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { deps, store, port, audit, env, clock, kill };
}

/** Fake Jira for C3 (trash a field): fields start ACTIVE; `trashField` is the only write; every call is logged; scriptable per op. */
import type { ChangeRecord as TrashChangeRecord, WorkflowDeps as TrashWorkflowDeps } from '../../../src/domain/enterprise/writes/trashField';
import type { FieldTrashWritePort } from '../../../src/domain/enterprise/writes/trashField';
import { WRITE_FLAG_TRASH_FIELD } from '../../../src/domain/enterprise/writes/writePort';
export type TrashScript = (op: 'read' | 'trash' | 'assoc', id: string, callNo: number, port: FakeTrashPort) => PortOutcome<any> | undefined;
export class FakeTrashPort implements FieldTrashWritePort {
  readonly fields = new Map<string, FieldState>(); readonly calls: { op: 'read' | 'trash' | 'assoc'; id: string; key?: string }[] = []; readonly assoc = new Map<string, FieldAssociations>(); script: TrashScript | null = null; trashNo = 0;
  constructor(ids: string[] = []) { for (const id of ids) this.fields.set(id, { state: 'ACTIVE', name: `Field ${id}` }); }
  get trashCalls() { return this.calls.filter((c) => c.op === 'trash'); }
  async readField(id: string): Promise<PortOutcome<FieldState>> { this.calls.push({ op: 'read', id }); const s = this.script?.('read', id, this.calls.length, this); if (s) return s; const f = this.fields.get(id); return { status: 'OK', value: f ? { ...f } : { state: 'ABSENT', name: '' } }; }
  async readAssociations(id: string): Promise<PortOutcome<FieldAssociations>> { this.calls.push({ op: 'assoc', id }); const s = this.script?.('assoc', id, this.calls.length, this); if (s) return s; return { status: 'OK', value: this.assoc.get(id) ?? { contextIds: ['10001'], projectIds: ['10000', '10002'], screenIds: ['10010'] } }; }
  async trashField(id: string, key: string): Promise<PortOutcome<null>> {
    this.calls.push({ op: 'trash', id, key }); this.trashNo += 1; const s = this.script?.('trash', id, this.trashNo, this); if (s) return s;
    const f = this.fields.get(id); if (!f || f.state !== 'ACTIVE') return { status: 'NOT_FOUND' }; this.fields.set(id, { ...f, state: 'TRASHED' }); return { status: 'OK', value: null };
  }
}
export function makeTrashDeps(over: { ids?: string[]; env?: Record<string, string | undefined>; now?: { t: number }; kill?: { allow: boolean } } = {}) {
  const store = new MemoryWriteStore<TrashChangeRecord>(), port = new FakeTrashPort(over.ids ?? ['customfield_10001', 'customfield_10002', 'customfield_10003']), audit = new AuditSink();
  const env: Record<string, string | undefined> = over.env ?? { [WRITE_FLAG_TRASH_FIELD]: 'true' }; const clock = over.now ?? { t: Date.parse('2026-12-09T10:00:00Z') }; const kill = over.kill ?? { allow: true };
  const deps: TrashWorkflowDeps = { store, port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { deps, store, port, audit, env, clock, kill };
}
