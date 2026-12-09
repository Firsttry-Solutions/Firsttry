/** Signing-key history storage: control record `ft:gov:v1:ectl:sigkeys` (see domain/keyHistory.ts), compare-and-set on `seq` = record version. No Forge import: EntityStore injected. */
import { validateKeyHistory, EMPTY_KEY_HISTORY, type KeyHistoryRecord } from '../../domain/enterprise/keyHistory';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export interface KeyHistoryStore { read(): Promise<KeyHistoryRecord>; compareAndSet(expectedVersion: number, next: KeyHistoryRecord): Promise<{ ok: true } | { ok: false; current: KeyHistoryRecord }> }

export function createEntityKeyHistoryStore(entities: EntityStore): KeyHistoryStore {
  const route = entityKeyOf(controlRecordKey('sigkeys'));
  if (!route) throw new Error('KEY_HISTORY_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (r: KeyHistoryRecord): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: r.version, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: r });
  const parse = (v: FtjobValue | undefined | null): KeyHistoryRecord => {
    if (v === undefined || v === null) return EMPTY_KEY_HISTORY;
    const ok = validateKeyHistory(v.record);
    if (!ok.ok || ok.value.version !== v.seq) throw new Error('STORED_KEY_HISTORY_CORRUPT');
    return ok.value;
  };
  return {
    async read() { return parse(await entities.get(key)); },
    async compareAndSet(expected, next) {
      const v = validateKeyHistory(next);
      if (!v.ok || next.version !== expected + 1) throw new Error('KEY_HISTORY_REJECTED');
      if (expected === 0) { const r = await entities.createIfAbsent(key, row(next)); return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) }; }
      const r = await entities.compareAndSet(key, expected, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}
export function createInMemoryKeyHistoryStore(): KeyHistoryStore {
  let cur: KeyHistoryRecord = EMPTY_KEY_HISTORY;
  return { async read() { return cur; }, async compareAndSet(expected, next) { const v = validateKeyHistory(next); if (!v.ok || next.version !== expected + 1) throw new Error('KEY_HISTORY_REJECTED'); if (cur.version !== expected) return { ok: false, current: cur }; cur = next; return { ok: true }; } };
}
/** Read-modify-write with retry on a lost race (bounded). */
export async function updateKeyHistory(store: KeyHistoryStore, fn: (r: KeyHistoryRecord) => KeyHistoryRecord): Promise<KeyHistoryRecord> {
  for (let i = 0; i < 4; i++) { const cur = await store.read(); const next = fn(cur); if (next === cur) return cur; const r = await store.compareAndSet(cur.version, next); if (r.ok) return next; }
  throw new Error('KEY_HISTORY_CONTENTION');
}
