/**
 * Storage of the delegated-auditor grant ledger (G20): the `ft:gov:v1:ectl:auditors` control record of the `ftjob` Custom Entity (never expires; removed only by delete-all), written ONLY with a
 * conditional compare-and-set on `seq` (= the ledger version). Same contract and routing as the role ledger (roleAssignmentStore.ts). No Forge import: the EntityStore is injected.
 */
import { validateAuditorLedger, EMPTY_AUDITOR_LEDGER, type AuditorGrantStore, type AuditorLedger } from '../../domain/enterprise/auditorGrants';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export function createEntityAuditorStore(entities: EntityStore): AuditorGrantStore {
  const route = entityKeyOf(controlRecordKey('auditors'));
  if (!route) throw new Error('AUDITOR_STORE_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (ledger: AuditorLedger): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: ledger.version, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: ledger });
  const parse = (v: FtjobValue | undefined | null): AuditorLedger => {
    if (v === undefined || v === null) return EMPTY_AUDITOR_LEDGER;
    const ok = validateAuditorLedger(v.record);
    if (!ok.ok || ok.value.version !== v.seq) throw new Error(`STORED_AUDITOR_LEDGER_CORRUPT:${ok.ok ? 'VERSION_MISMATCH' : (ok as { errors: string[] }).errors[0]}`);
    return ok.value;
  };
  return {
    read: async () => parse(await entities.get(key)),
    async compareAndSet(expectedVersion, next) {
      const v = validateAuditorLedger(next);
      if (!v.ok || next.version !== expectedVersion + 1) throw new Error('AUDITOR_LEDGER_REJECTED');
      if (expectedVersion === 0) {
        const r = await entities.createIfAbsent(key, row(next));
        return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) };
      }
      const r = await entities.compareAndSet(key, expectedVersion, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}

export function createInMemoryAuditorStore(): AuditorGrantStore & { snapshot(): AuditorLedger } {
  let ledger: AuditorLedger = EMPTY_AUDITOR_LEDGER;
  return {
    snapshot: () => ledger,
    async read() { return ledger; },
    async compareAndSet(expectedVersion, next) {
      const v = validateAuditorLedger(next);
      if (!v.ok || next.version !== expectedVersion + 1) throw new Error('AUDITOR_LEDGER_REJECTED');
      if (ledger.version !== expectedVersion) return { ok: false, current: ledger };
      ledger = next;
      return { ok: true };
    },
  };
}
