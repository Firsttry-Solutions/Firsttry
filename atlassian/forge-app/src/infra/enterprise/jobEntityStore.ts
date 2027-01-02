/**
 * Production JobStore for the collection plane (R66 integration B): the `ftjob` Custom Entity behind the Lane 2 `JobStore` contract.
 *
 * One entity, two row roles (declared in manifest.yml):
 *   JOB      key `ft:gov:v1:ejob:<jobId>`     one row per collection job; created create-only (FAIL_IF_EXISTS); every later write is a CONDITIONAL transaction on the
 *            attribute `seq` (stored seq == expected seq, written as expected + 1); 90-day TTL (the JOB_ENTITY family); phase ACTIVE or TERMINAL drives the pump scan.
 *   CONTROL  key `ft:gov:v1:ectl:installation` (active slots, execution lease, quota window) and `ft:gov:v1:ectl:flags` (kill switches and the schedule opt-in);
 *            `seq` carries the record's `version`; written WITHOUT a TTL (an expiry would silently re-enable what an administrator switched off).
 * The row attributes (role, phase, state, contextKind, seq, times) are an INDEX PROJECTION of the validated record held in `record`: the record is the truth, the
 * attributes only serve the conditional write and the query. Epoch milliseconds are `float` (a Custom Entity `integer` is 32-bit). 0 means "none" for the two
 * optional times. No Forge import: the Forge objects arrive through the injected `JobEntityPort` (see `forgeJobEntityPort`), so the same code runs on the harness.
 *
 * What is proven locally and what is not (R66 report): the contract (create-only, compare-and-set, validation on the way in and out, corruption reported as a value,
 * kill at every write) is proven against the harness FakeKvs. The `indexes` syntax of the manifest, the entity QUERY semantics used by the pump scan (index
 * `by-phase`, equality on `phase`) and the error shape of a failed conditional transaction are UNVERIFIED until `forge lint` and a hosted run; this adapter therefore
 * never relies on the error shape: after ANY transaction error it re-reads the row and decides from the stored `seq` (success by lost response, lost race, or rethrow).
 */
import { cloneJson } from '../../domain/enterprise/canonical';
import { validateJobRecord, isTerminalState, type JobRecord } from '../../domain/enterprise/collection/jobModel';
import { initialControl, validateControl, type InstallationControl } from '../../domain/enterprise/collection/installationControl';
import { unreadableCodeOf, type CasControlResult, type CasJobResult, type CreateResult, type InspectResult, type JobStore } from '../../domain/enterprise/collection/jobStore';
import { COLLECTION_POLICY } from '../../domain/enterprise/collection/policy';
import { DEFAULT_FLAGS, FEATURE_SWITCHES, MIN_POINTS_PER_HOUR, type FlagsRecord } from '../../domain/enterprise/collection/controlFlags';
import { controlRecordKey, jobEntityKey, ttlOrNull } from '../../domain/enterprise/storageKeys';
import { classifyStoredVersion, VERSION_INVALID_ERROR } from '../../domain/enterprise/collection/storedVersion';
import { isAlreadyExists } from '../kvlock';

export const JOB_ENTITY_NAME = 'ftjob';
export const JOB_INDEX_NAME = 'by-phase';
/** Rows read per entity query page and the most rows one scan returns (bounded: a pump scan never walks an unbounded collection). */
export const SCAN_PAGE_SIZE = 50;
export const MAX_SCAN_ROWS = 400;

export interface EntityRow {
  role: 'JOB' | 'CONTROL';
  phase: 'ACTIVE' | 'TERMINAL' | 'CONTROL';
  state: string;
  contextKind: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  leaseExpiresAt: number;
  resumeAfter: number;
  record: unknown;
}
export interface TtlSpec { unit: 'DAYS'; value: number }

/** The only storage surface this adapter needs. Real binding: `forgeJobEntityPort`. */
export interface JobEntityPort {
  get(key: string): Promise<EntityRow | undefined>;
  /** Create-only. false = the key already exists (nothing written). Every other failure propagates. */
  create(key: string, row: EntityRow, ttl: TtlSpec | null): Promise<boolean>;
  /** Conditional write: applied only while the stored `seq` equals `expectedSeq`. Returns true when applied; false or a thrown error when it was not (the store re-reads the row and decides, so the error shape does not matter). */
  replace(key: string, row: EntityRow, expectedSeq: number, ttl: TtlSpec | null): Promise<boolean>;
  /** One page of the rows of a phase through the `by-phase` index (order is applied by the caller; the index has one range attribute). */
  listByPhase(phase: 'ACTIVE' | 'TERMINAL', limit: number, cursor: string | null): Promise<{ rows: Array<{ key: string; row: EntityRow }>; nextCursor: string | null }>;
}

const num = (v: number | null | undefined): number => (v === null || v === undefined ? 0 : v);

function jobRow(j: JobRecord): EntityRow {
  return { role: 'JOB', phase: isTerminalState(j.state) ? 'TERMINAL' : 'ACTIVE', state: j.state, contextKind: j.contextKind, seq: j.seq, createdAt: j.createdAtMs, updatedAt: j.updatedAtMs, leaseExpiresAt: num(j.lease?.expiresAtMs), resumeAfter: num(j.resumeAfterMs), record: j };
}
function controlRow(version: number, record: unknown): EntityRow {
  return { role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: version, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record };
}

// ---- flags ----------------------------------------------------------------------------------------------------------------------------------------

/** Strict validation of a stored flags record (the Lane 2 module validates the CHANGE, not the stored shape). */
export function validateFlagsRecord(input: unknown): { ok: true; value: FlagsRecord } | { ok: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['FLAGS_INVALID_SHAPE'] };
  const f = input as Record<string, unknown>;
  const errors: string[] = [];
  if ('schemaVersion' in f) { const vc = classifyStoredVersion(f.schemaVersion); if (vc === 'NEWER') errors.push('FLAGS_SCHEMA_VERSION'); else if (vc !== 'CURRENT') errors.push(VERSION_INVALID_ERROR); }   // first (a record with no number at all is a damaged one): what another schema number changed inside is not for this version to judge
  const BASE = ['collectionEnabled', 'maxPointsPerHour', 'scheduleEnabled', 'schemaVersion', 'version']; let unknown = Object.keys(f).some((k) => k !== 'features' && !BASE.includes(k));
  if (BASE.some((k) => !(k in f))) errors.push('FLAGS_INVALID_FIELDS');
  if ('features' in f) {
    const ft = f.features as Record<string, unknown>;
    if (!ft || typeof ft !== 'object' || Array.isArray(ft) || FEATURE_SWITCHES.some((k) => typeof ft[k] !== 'boolean')) errors.push('FLAGS_FEATURES');
    else if (Object.keys(ft).some((k) => !(FEATURE_SWITCHES as readonly string[]).includes(k))) unknown = true;
  }
  if (!Number.isInteger(f.version) || (f.version as number) < 0) errors.push('FLAGS_VERSION');
  if (typeof f.collectionEnabled !== 'boolean' || typeof f.scheduleEnabled !== 'boolean') errors.push('FLAGS_BOOLEANS');
  if (f.maxPointsPerHour !== null && !(Number.isInteger(f.maxPointsPerHour) && (f.maxPointsPerHour as number) >= MIN_POINTS_PER_HOUR && (f.maxPointsPerHour as number) <= 1_000_000)) errors.push('FLAGS_MAX_POINTS');
  if (unknown) errors.push('FLAGS_UNKNOWN_FIELDS');   // last: a record that is damaged as well is reported as damaged first
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: Object.freeze({ ...(cloneJson(input) as FlagsRecord) }) };
}

export type CasFlagsResult = { readonly ok: true; readonly current?: undefined } | { readonly ok: false; readonly current: FlagsRecord };

// ---- the store ------------------------------------------------------------------------------------------------------------------------------------

/**
 * R77-L4: a stored control record stamped with a schema version this bundle does not know (written by a NEWER bundle, or a rolled-back install) is a PERSISTENT condition, not an outage: retrying cannot help, only upgrading
 * the app can. The reader refuses it (never coerces it) with an Error whose message is `STORED_FLAGS_CORRUPT:FLAGS_SCHEMA_VERSION`; this is the ONE place that recognises it, so callers can answer with the typed envelope.
 */
export const isStoredSchemaIncompatible = (e: unknown): boolean => e instanceof Error && /^STORED_(FLAGS|CONTROL)_CORRUPT:(FLAGS_SCHEMA_VERSION|SCHEMA_VERSION_INVALID|SCHEMA:[^:]*:additionalProperties.*|SCHEMA:\/schemaVersion:const)$/.test(e.message);   // REL-24: a newer version's record: another schema number, or a control record with a field at any level this version does not know. NOT a settings record that has an extra field but this version's own number: a later version that adds one raises the number, so that is a partial or damaged record and "update the app" would be wrong advice (R77-L4 negative control)
/** REL-24: either single record cannot be read, for WHATEVER reason (newer or damaged). The hourly run then starts and writes nothing and still looks after stored evidence; it must not stop at a throw every hour, because these two records have no lifetime. */
/** REL-24: the number is present but not usable (never called newer as a fact). */
export const isInvalidVersion = (e: unknown): boolean => e instanceof Error && /^STORED_(FLAGS|CONTROL)_CORRUPT:SCHEMA_VERSION_INVALID$/.test(e.message);
export const isSingleRecordUnreadable = (e: unknown): boolean => e instanceof Error && /^STORED_(FLAGS|CONTROL)_CORRUPT:/.test(e.message);

export class EntityJobStore implements JobStore {
  constructor(private readonly port: JobEntityPort) {
    if (!port || typeof port.get !== 'function' || typeof port.create !== 'function' || typeof port.replace !== 'function' || typeof port.listByPhase !== 'function') throw new Error('JOB_ENTITY_PORT_INVALID');
  }

  private readonly jobTtl = ttlOrNull('JOB_ENTITY');

  async createJob(job: JobRecord): Promise<CreateResult> {
    const v = validateJobRecord(job);
    if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    const key = jobEntityKey(v.value.jobId);
    if (await this.port.create(key, jobRow(v.value), this.jobTtl)) return { created: true };
    const ex = await this.inspectJob(v.value.jobId);
    if (ex.status !== 'OK') throw new Error('STORED_JOB_CORRUPT');
    return { created: false, existing: ex.job as JobRecord };
  }

  async inspectJob(jobId: string): Promise<InspectResult> {
    const row = await this.port.get(jobEntityKey(jobId));
    if (row === undefined) return { status: 'MISSING' };
    const v = validateJobRecord(row.record);
    return v.ok ? { status: 'OK', job: v.value } : { status: 'CORRUPT', errors: (v.errors ?? []).slice(0, 5), code: unreadableCodeOf(v.errors ?? []), leaseExpiresAtMs: typeof row.leaseExpiresAt === 'number' && row.leaseExpiresAt > 0 ? row.leaseExpiresAt : null };
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    const i = await this.inspectJob(jobId);
    if (i.status === 'CORRUPT') throw new Error(`STORED_JOB_CORRUPT:${i.errors?.[0]}`);
    return i.status === 'OK' ? (i.job as JobRecord) : null;
  }

  async casJob(expectedSeq: number, next: JobRecord): Promise<CasJobResult> {
    const v = validateJobRecord(next);
    if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    const lost = async (): Promise<CasJobResult> => { const i = await this.inspectJob(v.value.jobId); return { ok: false, current: i.status === 'OK' ? (i.job as JobRecord) : null }; };
    if (v.value.seq !== expectedSeq + 1) return lost();
    const key = jobEntityKey(v.value.jobId);
    let applied: boolean;
    try { applied = await this.port.replace(key, jobRow(v.value), expectedSeq, this.jobTtl); } catch (e) {
      // The error shape of a failed conditional transaction is UNVERIFIED: decide from the stored row, never from the error. Rethrow when the row did not change.
      const row = await this.port.get(key);
      if (row !== undefined && row.seq === expectedSeq + 1 && sameRecord(row.record, v.value)) return { ok: true };
      if (row === undefined || row.seq !== expectedSeq) return lost();
      throw e;
    }
    return applied ? { ok: true } : lost();
  }

  /** Active (non-terminal) jobs, bounded and eventually consistent (pump scan only; admission never relies on it). Records that fail validation are skipped here and reported by `listCorruptJobIds`. */
  async listActiveJobs(limit: number): Promise<JobRecord[]> {
    const want = Math.max(0, Math.min(limit, MAX_SCAN_ROWS));
    const out: JobRecord[] = [];
    for (const { row } of await this.scan('ACTIVE')) {
      const v = validateJobRecord(row.record);
      if (v.ok && !isTerminalState(v.value.state)) out.push(v.value);
    }
    return out.sort((a, b) => a.createdAtMs - b.createdAtMs || (a.jobId < b.jobId ? -1 : 1)).slice(0, want);
  }

  async listCorruptJobIds(limit: number): Promise<string[]> {
    const out: string[] = [];
    for (const phase of ['ACTIVE', 'TERMINAL'] as const) for (const { key, row } of await this.scan(phase)) if (row.role === 'JOB' && !validateJobRecord(row.record).ok) out.push(key.slice(key.lastIndexOf(':') + 1));
    return out.sort().slice(0, Math.max(0, limit));
  }

  private async scan(phase: 'ACTIVE' | 'TERMINAL'): Promise<Array<{ key: string; row: EntityRow }>> {
    const rows: Array<{ key: string; row: EntityRow }> = [];
    let cursor: string | null = null;
    do {
      const page = await this.port.listByPhase(phase, SCAN_PAGE_SIZE, cursor);
      rows.push(...page.rows);
      cursor = page.nextCursor;
    } while (cursor !== null && rows.length < MAX_SCAN_ROWS);
    return rows.slice(0, MAX_SCAN_ROWS);
  }

  async getControl(): Promise<InstallationControl> {
    const row = await this.port.get(controlRecordKey('installation'));
    if (row === undefined) return initialControl(COLLECTION_POLICY.defaultConcurrency);
    const v = validateControl(row.record);
    if (!v.ok) throw new Error(`STORED_CONTROL_CORRUPT:${(v.errors ?? [])[0]}`);
    return v.value;
  }

  async casControl(expectedVersion: number, next: InstallationControl): Promise<CasControlResult> {
    const v = validateControl(next);
    if (!v.ok) throw new Error(`CONTROL_REJECTED:${(v.errors ?? [])[0]}`);
    if (v.value.version !== expectedVersion + 1) return { ok: false, current: await this.getControl() };
    const ok = await this.casControlRow(controlRecordKey('installation'), expectedVersion, v.value.version, v.value);
    return ok ? { ok: true } : { ok: false, current: await this.getControl() };
  }

  /** The kill switches and the schedule opt-in. A missing record is the safe default (collection enabled, scheduled collection OFF). */
  async getFlags(): Promise<FlagsRecord> {
    const row = await this.port.get(controlRecordKey('flags'));
    if (row === undefined) return DEFAULT_FLAGS;
    const v = validateFlagsRecord(row.record);
    if (!v.ok) throw new Error(`STORED_FLAGS_CORRUPT:${(v as { errors: string[] }).errors[0]}`);
    return v.value;
  }

  async casFlags(expectedVersion: number, next: FlagsRecord): Promise<CasFlagsResult> {
    const v = validateFlagsRecord(next);
    if (!v.ok) throw new Error(`FLAGS_REJECTED:${(v as { errors: string[] }).errors[0]}`);
    if (v.value.version !== expectedVersion + 1) return { ok: false, current: await this.getFlags() };
    const ok = await this.casControlRow(controlRecordKey('flags'), expectedVersion, v.value.version, v.value);
    return ok ? { ok: true } : { ok: false, current: await this.getFlags() };
  }

  private async casControlRow(key: string, expectedVersion: number, nextVersion: number, record: unknown): Promise<boolean> {
    const row = controlRow(nextVersion, record);
    if (expectedVersion === 0) {
      // Version 0 is the absent record: the first write is create-only, so two first writers cannot both succeed.
      let created: boolean;
      try { created = await this.port.create(key, row, null); } catch (e) {
        const cur = await this.port.get(key);
        if (cur !== undefined && cur.seq === nextVersion && sameRecord(cur.record, record)) return true;
        throw e;
      }
      return created;
    }
    try { return await this.port.replace(key, row, expectedVersion, null); } catch (e) {
      const cur = await this.port.get(key);
      if (cur !== undefined && cur.seq === nextVersion && sameRecord(cur.record, record)) return true;
      if (cur === undefined || cur.seq !== expectedVersion) return false;
      throw e;
    }
  }
}

const sameRecord = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---- the Forge binding ----------------------------------------------------------------------------------------------------------------------------

/** The Forge objects the binding needs (all exported by @forge/kvs; injected so this file imports nothing from Forge). */
export interface ForgeEntityObjects {
  readonly kvs: any;
  readonly Filter: new () => any;
  readonly FilterConditions: { equalTo(v: string | number | boolean): unknown };
  readonly WhereConditions: { equalTo(v: string | number | boolean): unknown };
  readonly Sort?: { ASC: unknown };
  readonly entityName?: string;
}

/**
 * Binds the port to `@forge/kvs` (`kvs.entity(name)`, `kvs.transact()`). The calls used: `entity.get`, `entity.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS', ttl })`,
 * `transact().set(key, value, { entityName, conditions }, { ttl }).execute()` and `entity.query().index(name).where(...).sort(...).cursor(...).limit(...).getMany()`.
 * The condition and the query syntax are taken from the installed SDK type declarations (@forge/kvs 2.1.3); behaviour on a real site is UNVERIFIED.
 */
export function forgeJobEntityPort(f: ForgeEntityObjects): JobEntityPort {
  const name = f.entityName ?? JOB_ENTITY_NAME;
  const entity = () => f.kvs.entity(name);
  return {
    get: async (key) => {
      const row = await entity().get(key);
      return row === undefined || row === null ? undefined : (row as EntityRow);
    },
    create: async (key, row, ttl) => {
      try { await entity().set(key, row, { keyPolicy: 'FAIL_IF_EXISTS', ...(ttl ? { ttl } : {}) }); return true; } catch (e) {
        if (isAlreadyExists(e)) return false;
        throw e;
      }
    },
    replace: async (key, row, expectedSeq, ttl) => {
      const conditions = new f.Filter().and('seq', f.FilterConditions.equalTo(expectedSeq));
      // A failed condition and any other failure look alike on the wire (UNVERIFIED): the error propagates and EntityJobStore re-reads the row to decide.
      await f.kvs.transact().set(key, row, { entityName: name, conditions }, ttl ? { ttl } : undefined).execute();
      return true;
    },
    listByPhase: async (phase, limit, cursor) => {
      let q = entity().query().index(JOB_INDEX_NAME).where(f.WhereConditions.equalTo(phase));
      if (f.Sort) q = q.sort(f.Sort.ASC);
      q = q.limit(limit);
      if (cursor) q = q.cursor(cursor);
      const res = await q.getMany();
      return { rows: (res.results as Array<{ key: string; value: EntityRow }>).map((r) => ({ key: r.key, row: r.value })), nextCursor: res.nextCursor ?? null };
    },
  };
}
