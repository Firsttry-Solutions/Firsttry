/**
 * Storage of the RAW-EVIDENCE retention setting (R77): control record `ft:gov:v1:ectl:evidret` of the `ftjob` entity (never expires: an expiry must not silently change a retention the customer chose; removed only
 * by delete-all, which restores the default 90). Compare-and-set on `seq`. `runWithEvidenceRetention` opens the invocation scope (domain/evidenceTtl) around an invocation: a missing, unreadable or invalid
 * record enforces the DEFAULT 90 (the shipped behaviour) and says so.  No process cache: the value lives only in the invocation scope.
 */
import { NEVER_SET_EVIDENCE_RETENTION, validateEvidenceRecord, type EvidenceRetentionRecord } from '../../domain/enterprise/evidenceRetention';
import { EVIDENCE_DEFAULT_DAYS, isValidEvidenceDays, evidenceRetentionScoped, withEvidenceRetention } from '../../domain/enterprise/evidenceTtl';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export interface EvidenceRetentionConfigStore {
  read(): Promise<EvidenceRetentionRecord>;
  compareAndSet(expectedSeq: number, next: EvidenceRetentionRecord): Promise<{ ok: true } | { ok: false; current: EvidenceRetentionRecord }>;
}
export function createEntityEvidenceRetentionStore(entities: EntityStore): EvidenceRetentionConfigStore {
  const route = entityKeyOf(controlRecordKey('evidret')); if (!route) throw new Error('EVIDENCE_RETENTION_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (r: EvidenceRetentionRecord): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: r.seq, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: r });
  const parse = (v: FtjobValue | undefined | null): EvidenceRetentionRecord => {
    if (v === undefined || v === null) return NEVER_SET_EVIDENCE_RETENTION;
    const ok = validateEvidenceRecord(v.record);
    if (!ok.ok || ok.value.seq !== v.seq) throw new Error(`STORED_EVIDENCE_RETENTION_CORRUPT:${ok.ok ? 'SEQ_MISMATCH' : (ok as { error: string }).error}`);
    return ok.value;
  };
  return {
    async read() { return parse(await entities.get(key)); },
    async compareAndSet(expectedSeq, next) {
      const v = validateEvidenceRecord(next); if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('EVIDENCE_RETENTION_RECORD_REJECTED');
      if (expectedSeq === 0) { const r = await entities.createIfAbsent(key, row(next)); return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) }; }
      const r = await entities.compareAndSet(key, expectedSeq, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}
export function createInMemoryEvidenceRetentionStore(initial: EvidenceRetentionRecord = NEVER_SET_EVIDENCE_RETENTION): EvidenceRetentionConfigStore & { snapshot(): EvidenceRetentionRecord; corrupt(): void } {
  let rec: EvidenceRetentionRecord | 'CORRUPT' = initial;
  return {
    snapshot: () => (rec === 'CORRUPT' ? NEVER_SET_EVIDENCE_RETENTION : rec), corrupt: () => { rec = 'CORRUPT'; },
    async read() { if (rec === 'CORRUPT') throw new Error('STORED_EVIDENCE_RETENTION_CORRUPT'); return rec; },
    async compareAndSet(expectedSeq, next) {
      const v = validateEvidenceRecord(next); if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('EVIDENCE_RETENTION_RECORD_REJECTED');
      if (rec === 'CORRUPT') throw new Error('STORED_EVIDENCE_RETENTION_CORRUPT');
      if (rec.seq !== expectedSeq) return { ok: false, current: rec }; rec = next; return { ok: true };
    },
  };
}
/** Reads the stored record. Never throws. Returns what is to be enforced and whether the stored value was readable (missing store, unreadable or invalid record: the DEFAULT 90, readable false except for no store). No cache and no module state: one control read per invocation. */
export async function loadEvidenceRetention(store: Pick<EvidenceRetentionConfigStore, 'read'> | undefined): Promise<{ days: number; readable: boolean }> {
  if (!store) return { days: EVIDENCE_DEFAULT_DAYS, readable: true };
  try { const r = await store.read(); return isValidEvidenceDays(r.days) ? { days: r.days, readable: true } : { days: EVIDENCE_DEFAULT_DAYS, readable: false }; }
  catch (e) { void e; return { days: EVIDENCE_DEFAULT_DAYS, readable: false }; }
}
/** Opens the invocation scope with the customer's stored retention around `fn`. An enclosing scope is reused (no second read). Never throws because of the setting. */
export async function runWithEvidenceRetention<T>(store: Pick<EvidenceRetentionConfigStore, 'read'> | undefined, fn: () => Promise<T>): Promise<T> {
  if (evidenceRetentionScoped()) return fn();
  const r = await loadEvidenceRetention(store);
  return withEvidenceRetention(r.days, fn);
}
