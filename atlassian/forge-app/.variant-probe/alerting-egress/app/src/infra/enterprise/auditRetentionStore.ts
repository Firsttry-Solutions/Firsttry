/**
 * Storage of the audit-trail retention settings (R76 AUDIT3): the `ft:gov:v1:ectl:auditret` control record of the `ftjob` Custom Entity (never expires: an expiry must not silently restore a longer retention the
 * customer reduced; removed only by delete-all, which returns the installation to the defaults). Written ONLY with a conditional compare-and-set on `seq`. No Forge import: the EntityStore is injected.
 */
import { NEVER_SET_RETENTION, validateRetentionRecord, type AuditRetentionRecord, type AuditRetentionSettings, AUDIT_RETENTION_DEFAULTS } from '../../domain/enterprise/auditRetention';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export interface AuditRetentionConfigStore {
  /** The current record (defaults when none). Throws when the stored value is corrupt: callers fall back to the DEFAULTS for enforcement and report the setting as unreadable. */
  read(): Promise<AuditRetentionRecord>;
  compareAndSet(expectedSeq: number, next: AuditRetentionRecord): Promise<{ ok: true } | { ok: false; current: AuditRetentionRecord }>;
}

export function createEntityAuditRetentionStore(entities: EntityStore): AuditRetentionConfigStore {
  const route = entityKeyOf(controlRecordKey('auditret'));
  if (!route) throw new Error('AUDIT_RETENTION_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (r: AuditRetentionRecord): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: r.seq, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: r });
  const parse = (v: FtjobValue | undefined | null): AuditRetentionRecord => {
    if (v === undefined || v === null) return NEVER_SET_RETENTION;
    const ok = validateRetentionRecord(v.record);
    if (!ok.ok || ok.value.seq !== v.seq) throw new Error(`STORED_AUDIT_RETENTION_CORRUPT:${ok.ok ? 'SEQ_MISMATCH' : (ok as { error: string }).error}`);
    return ok.value;
  };
  return {
    async read() { return parse(await entities.get(key)); },
    async compareAndSet(expectedSeq, next) {
      const v = validateRetentionRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('AUDIT_RETENTION_RECORD_REJECTED');
      if (expectedSeq === 0) {
        const r = await entities.createIfAbsent(key, row(next));
        return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) };
      }
      const r = await entities.compareAndSet(key, expectedSeq, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}

export function createInMemoryAuditRetentionStore(initial: AuditRetentionRecord = NEVER_SET_RETENTION): AuditRetentionConfigStore & { snapshot(): AuditRetentionRecord; corrupt(): void } {
  let rec: AuditRetentionRecord | 'CORRUPT' = initial;
  return {
    snapshot: () => (rec === 'CORRUPT' ? NEVER_SET_RETENTION : rec),
    corrupt: () => { rec = 'CORRUPT'; },
    async read() { if (rec === 'CORRUPT') throw new Error('STORED_AUDIT_RETENTION_CORRUPT'); return rec; },
    async compareAndSet(expectedSeq, next) {
      const v = validateRetentionRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('AUDIT_RETENTION_RECORD_REJECTED');
      if (rec === 'CORRUPT') throw new Error('STORED_AUDIT_RETENTION_CORRUPT');
      if (rec.seq !== expectedSeq) return { ok: false, current: rec };
      rec = next; return { ok: true };
    },
  };
}

/** The settings ENFORCED by the maintenance: a missing store, a failed or corrupt read enforces the DEFAULTS (never an unbounded retention). `readable` says whether the stored value was read. */
export async function readRetentionSettings(store: Pick<AuditRetentionConfigStore, 'read'> | undefined): Promise<{ settings: AuditRetentionSettings; seq: number; changedAtUtc: string | null; readable: boolean }> {
  if (!store) return { settings: AUDIT_RETENTION_DEFAULTS, seq: 0, changedAtUtc: null, readable: true };
  try { const r = await store.read(); return { settings: { ttlDays: r.ttlDays, cap: r.cap }, seq: r.seq, changedAtUtc: r.changedAtUtc, readable: true }; }
  catch { return { settings: AUDIT_RETENTION_DEFAULTS, seq: 0, changedAtUtc: null, readable: false }; }
}
