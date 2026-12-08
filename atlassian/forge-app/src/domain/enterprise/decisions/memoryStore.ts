/**
 * In-memory GovernanceStore double with Forge-like semantics: per-key versions, all-or-nothing conditional transactions (each key once, at most 25 writes,
 * value at most 240 KiB), and an instrumented call log. `get` yields to the event loop once, so two concurrent callers really interleave their read phases.
 * The check-and-apply part of `transact` is one synchronous block, so concurrent transactions never interleave inside it.
 */
import { KVS_VALUE_BUDGET_BYTES } from '../storageKeys';
import { byteLength } from '../canonical';
import type { GovernanceStore, StoredCell, StoreWrite, TransactResult } from './ports';

export class InMemoryGovernanceStore implements GovernanceStore {
  private readonly cells = new Map<string, StoredCell>();
  readonly stats = { gets: 0, transactions: 0, committed: 0, conflicts: 0 };
  async get(key: string): Promise<StoredCell | null> {
    this.stats.gets++;
    await Promise.resolve();
    const c = this.cells.get(key);
    return c ? { value: c.value, version: c.version } : null;
  }
  async transact(writes: readonly StoreWrite[]): Promise<TransactResult> {
    this.stats.transactions++;
    await Promise.resolve();
    if (!Array.isArray(writes) || writes.length === 0 || writes.length > 25) throw new Error('STORE_TRANSACTION_SIZE_INVALID');
    if (new Set(writes.map(w => w.key)).size !== writes.length) throw new Error('STORE_TRANSACTION_DUPLICATE_KEY');
    for (const w of writes) if (typeof w.value !== 'string' || byteLength(w.value) > KVS_VALUE_BUDGET_BYTES) throw new Error('STORE_VALUE_TOO_LARGE');
    for (const w of writes) {
      const cur = this.cells.get(w.key);
      if (w.expectVersion === null ? cur !== undefined : cur === undefined || cur.version !== w.expectVersion) { this.stats.conflicts++; return { status: 'CONFLICT', key: w.key }; }
    }
    for (const w of writes) this.cells.set(w.key, { value: w.value, version: (this.cells.get(w.key)?.version ?? 0) + 1 });
    this.stats.committed++;
    return { status: 'COMMITTED' };
  }
  /** Test support: a stable copy of every stored cell, for before/after comparison ("the loser writes nothing"). */
  snapshot(): Record<string, StoredCell> { return Object.fromEntries([...this.cells.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, { ...v }])); }
  /** R76 AUDITLOG: listing and deletion over the same cells, so the audit store (which lists and removes through a KvStore-shaped port) sees one consistent backing in tests, like the entity-routed KvStore in production. */
  async list(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; nextCursor: string | null }> {
    await Promise.resolve(); const ks = this.keys().filter((k) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0;
    return { keys: ks.slice(i, i + limit), nextCursor: i + limit < ks.length ? String(i + limit) : null };
  }
  async delete(key: string): Promise<void> { await Promise.resolve(); this.cells.delete(key); }
  keys(): string[] { return [...this.cells.keys()].sort(); }
}
