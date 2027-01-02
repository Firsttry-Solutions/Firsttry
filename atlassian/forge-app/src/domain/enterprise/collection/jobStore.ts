/**
 * JobStore: the storage seam of the collection plane. The production adapter (a Custom Entity `ftjob` plus the control record, conditional transactions on
 * `seq` / `version`) is wired by the integration owner; this module defines the contract and an in-memory double that ENFORCES it:
 *
 *   createJob   create-only (FAIL_IF_EXISTS): an existing id returns the stored record, never overwrites it
 *   casJob      conditional on stored.seq == expectedSeq AND next.seq == expectedSeq + 1 AND the same job id: exactly one of several concurrent writers wins
 *   casControl  conditional on stored.version == expectedVersion
 *   listActiveJobs  bounded, eventually consistent in production (pump scan only; admission never relies on it)
 * Records are validated on the way in and out and are deep-copied, so no caller can mutate a stored record through an alias.
 *
 * Fault injection (tests): a `WriteFaultGate` counts every WRITE across all stores that share it and can kill the "invocation" before or after write N.
 * After a kill the gate is `dead`: every further call throws, exactly like a killed Forge function that can make no further platform call. SimulatedKill is
 * never caught by production code in this module family (no swallowed errors).
 */
import { cloneJson } from '../canonical';
import { validateJobRecord, type JobRecord } from './jobModel';
import { initialControl, validateControl, type InstallationControl } from './installationControl';
import { COLLECTION_POLICY } from './policy';

export class SimulatedKill extends Error {
  readonly code = 'SIMULATED_INVOCATION_KILLED';
  constructor(readonly writeNumber: number, readonly phase: 'before' | 'after') { super(`simulated kill ${phase} write #${writeNumber}`); this.name = 'SimulatedKill'; }
}

export class WriteFaultGate {
  private count = 0;
  private killAt: { n: number; when: 'before' | 'after' } | null = null;
  private deadFlag = false;
  readonly log: Array<{ n: number; label: string; outcome: 'APPLIED' | 'KILLED_BEFORE' | 'APPLIED_THEN_KILLED' | 'REJECTED' }> = [];
  /** Kill the invocation before or after the Nth write (1-based, counted over every store sharing this gate). */
  killAtWrite(n: number, when: 'before' | 'after'): this { this.killAt = { n, when }; return this; }
  get writes(): number { return this.count; }
  get dead(): boolean { return this.deadFlag; }
  /** A new invocation after the kill: counters keep running, the kill rule is cleared. */
  revive(): void { this.deadFlag = false; this.killAt = null; }
  assertAlive(): void { if (this.deadFlag) throw new SimulatedKill(this.count, 'after'); }
  /** Wrap one write: `apply` is the synchronous check-and-apply block and returns whether it changed state. */
  write<T>(label: string, apply: () => { value: T; applied: boolean }): T {
    this.assertAlive();
    const n = ++this.count;
    if (this.killAt && this.killAt.n === n && this.killAt.when === 'before') { this.deadFlag = true; this.log.push({ n, label, outcome: 'KILLED_BEFORE' }); throw new SimulatedKill(n, 'before'); }
    const r = apply();
    if (this.killAt && this.killAt.n === n && this.killAt.when === 'after') { this.deadFlag = true; this.log.push({ n, label, outcome: 'APPLIED_THEN_KILLED' }); throw new SimulatedKill(n, 'after'); }
    this.log.push({ n, label, outcome: r.applied ? 'APPLIED' : 'REJECTED' });
    return r.value;
  }
}

export type CreateResult = { readonly created: true; readonly existing?: undefined } | { readonly created: false; readonly existing: JobRecord };
export type CasJobResult = { readonly ok: true; readonly current?: undefined } | { readonly ok: false; readonly current: JobRecord | null };
export type CasControlResult = { readonly ok: true; readonly current?: undefined } | { readonly ok: false; readonly current: InstallationControl };

/** A stored record that fails validation is reported, never trusted and never silently skipped: callers decide (admission replaces a dangling claim, the runner reports it). */
/** Why a stored job record cannot be read by THIS version. A closed list of codes: never content. UNKNOWN_FIELD = only keys this version does not know; HIGHER_VERSION = a newer schema number; UNKNOWN_VALUE = only enum/const values it does not know; DAMAGED = anything else (still refused). */
export type UnreadableCode = 'UNKNOWN_FIELD' | 'UNKNOWN_VALUE' | 'HIGHER_VERSION' | 'INVALID_VERSION' | 'DAMAGED';
export function unreadableCodeOf(errors: readonly string[]): UnreadableCode {
  if (errors.length === 0) return 'DAMAGED';
  if (errors.includes('SCHEMA_VERSION_INVALID')) return 'INVALID_VERSION';
  if (errors.some((e) => e === 'SCHEMA:/schemaVersion:const' || e === 'SCHEMA:/schemaVersion:enum')) return errors.every((e) => /^SCHEMA:(\/schemaVersion:|[^:]*:additionalProperties|[^:]*:(enum|const)$)/.test(e)) ? 'HIGHER_VERSION' : 'DAMAGED';   // a later version raises the number BECAUSE it knows more keys or values
  if (errors.every((e) => /^SCHEMA:[^:]*:additionalProperties/.test(e))) return 'UNKNOWN_FIELD';
  if (errors.every((e) => /^SCHEMA:[^:]*:(enum|const)$/.test(e))) return 'UNKNOWN_VALUE';
  return 'DAMAGED';
}
/** A stored record that fails validation is reported, never trusted and never silently skipped: callers decide (admission replaces a dangling claim, the runner reports it). `leaseExpiresAtMs` is the lease expiry the ROW carries beside the record (readable without it); null = none. */
export type InspectResult = { readonly status: 'MISSING'; readonly job?: undefined; readonly errors?: undefined } | { readonly status: 'CORRUPT'; readonly errors: string[]; readonly code: UnreadableCode; readonly leaseExpiresAtMs: number | null; readonly job?: undefined } | { readonly status: 'OK'; readonly job: JobRecord; readonly errors?: undefined };

/**
 * An unreadable job counts as DEAD only when its own row says its lease is over AND the installation's execution slot is not held for it any more. A newer version may still be working on it: taking its slot or its execution lock away would let two jobs run.
 */
export function unreadableIsDead(j: { readonly leaseExpiresAtMs: number | null }, jobId: string, control: { readonly exec: { readonly jobId: string; readonly expiresAtMs: number } | null }, nowMs: number): boolean {
  if (j.leaseExpiresAtMs !== null && j.leaseExpiresAtMs > nowMs) return false;
  if (control.exec && control.exec.jobId === jobId && control.exec.expiresAtMs > nowMs) return false;
  return true;
}
/** Lease expiry of a raw stored record, for the in-memory store only (the entity store reads its row column). */
export const rawLeaseExpiry = (raw: unknown): number | null => { const l = (raw as { lease?: { expiresAtMs?: unknown } } | null)?.lease; return l && typeof l.expiresAtMs === 'number' && Number.isFinite(l.expiresAtMs) ? l.expiresAtMs : null; };

export interface JobStore {
  createJob(job: JobRecord): Promise<CreateResult>;
  /** Strict read: throws when the stored record is corrupt. Use `inspectJob` where corruption must be handled as a value. */
  getJob(jobId: string): Promise<JobRecord | null>;
  inspectJob(jobId: string): Promise<InspectResult>;
  /** Ids of stored records that fail validation (operator visibility; bounded). */
  listCorruptJobIds(limit: number): Promise<string[]>;
  casJob(expectedSeq: number, next: JobRecord): Promise<CasJobResult>;
  listActiveJobs(limit: number): Promise<JobRecord[]>;
  getControl(): Promise<InstallationControl>;
  casControl(expectedVersion: number, next: InstallationControl): Promise<CasControlResult>;
}

export class InMemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, string>();
  private control: string;
  constructor(private readonly gate: WriteFaultGate = new WriteFaultGate()) { this.control = JSON.stringify(initialControl(COLLECTION_POLICY.defaultConcurrency)); }

  /** Test inspection: no gate, no counting. */
  rawJob(jobId: string): JobRecord | null { const s = this.jobs.get(jobId); return s === undefined ? null : (JSON.parse(s) as JobRecord); }
  rawJobs(): JobRecord[] { return [...this.jobs.values()].map(s => JSON.parse(s) as JobRecord); }
  rawControl(): InstallationControl { return JSON.parse(this.control) as InstallationControl; }
  /** Seed or corrupt a record directly (a hostile or legacy value): bypasses validation on purpose. */
  rawPutJob(jobId: string, value: unknown): void { this.jobs.set(jobId, JSON.stringify(value)); }
  rawPutControl(value: unknown): void { this.control = JSON.stringify(value); }

  async createJob(job: JobRecord): Promise<CreateResult> {
    const v = validateJobRecord(job);
    if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    return this.gate.write<CreateResult>('createJob', () => {
      const cur = this.jobs.get(v.value.jobId);
      if (cur !== undefined) { const ex = validateJobRecord(JSON.parse(cur)); if (!ex.ok) throw new Error('STORED_JOB_CORRUPT'); return { value: { created: false as const, existing: ex.value }, applied: false }; }
      this.jobs.set(v.value.jobId, JSON.stringify(v.value));
      return { value: { created: true as const }, applied: true };
    });
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    this.gate.assertAlive();
    const s = this.jobs.get(jobId);
    if (s === undefined) return null;
    const v = validateJobRecord(JSON.parse(s));
    if (!v.ok) throw new Error(`STORED_JOB_CORRUPT:${(v.errors ?? [])[0]}`);
    return v.value;
  }

  async inspectJob(jobId: string): Promise<InspectResult> {
    this.gate.assertAlive();
    const s = this.jobs.get(jobId);
    if (s === undefined) return { status: 'MISSING' };
    const raw = JSON.parse(s);
    const v = validateJobRecord(raw);
    return v.ok ? { status: 'OK', job: v.value } : { status: 'CORRUPT', errors: (v.errors ?? []).slice(0, 5), code: unreadableCodeOf(v.errors ?? []), leaseExpiresAtMs: rawLeaseExpiry(raw) };
  }

  async listCorruptJobIds(limit: number): Promise<string[]> {
    this.gate.assertAlive();
    const out: string[] = [];
    for (const [id, s] of this.jobs) if (!validateJobRecord(JSON.parse(s)).ok) out.push(id);
    return out.sort().slice(0, Math.max(0, limit));
  }

  async casJob(expectedSeq: number, next: JobRecord): Promise<CasJobResult> {
    const v = validateJobRecord(next);
    if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    return this.gate.write<CasJobResult>('casJob', () => {
      const cur = this.jobs.get(v.value.jobId);
      if (cur === undefined) return { value: { ok: false as const, current: null }, applied: false };
      const stored = JSON.parse(cur) as JobRecord;
      if (stored.seq !== expectedSeq || v.value.seq !== expectedSeq + 1) { const sv = validateJobRecord(stored); return { value: { ok: false as const, current: sv.ok ? sv.value : null }, applied: false }; }
      this.jobs.set(v.value.jobId, JSON.stringify(v.value));
      return { value: { ok: true as const }, applied: true };
    });
  }

  async listActiveJobs(limit: number): Promise<JobRecord[]> {
    this.gate.assertAlive();
    const out: JobRecord[] = [];
    for (const s of this.jobs.values()) {
      const v = validateJobRecord(JSON.parse(s));
      if (v.ok && v.value.state !== 'COMMITTED' && v.value.state !== 'FAILED' && v.value.state !== 'ABANDONED' && v.value.state !== 'PARTIAL') out.push(v.value);
    }
    return out.sort((a, b) => a.createdAtMs - b.createdAtMs || (a.jobId < b.jobId ? -1 : 1)).slice(0, Math.max(0, limit));
  }

  async getControl(): Promise<InstallationControl> {
    this.gate.assertAlive();
    const v = validateControl(JSON.parse(this.control));
    if (!v.ok) throw new Error(`STORED_CONTROL_CORRUPT:${(v.errors ?? [])[0]}`);
    return v.value;
  }

  async casControl(expectedVersion: number, next: InstallationControl): Promise<CasControlResult> {
    const v = validateControl(next);
    if (!v.ok) throw new Error(`CONTROL_REJECTED:${(v.errors ?? [])[0]}`);
    return this.gate.write<CasControlResult>('casControl', () => {
      const stored = JSON.parse(this.control) as InstallationControl;
      if (stored.version !== expectedVersion || v.value.version !== expectedVersion + 1) return { value: { ok: false as const, current: cloneJson(stored) }, applied: false };
      this.control = JSON.stringify(v.value);
      return { value: { ok: true as const }, applied: true };
    });
  }
}
