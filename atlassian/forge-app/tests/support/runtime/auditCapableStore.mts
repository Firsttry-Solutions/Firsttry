/** Test double: the in-memory governance store plus listing and deletion over the SAME cells (production: the entity-routed KvStore). Used by the acceptance world so the audit store lists/removes through one backing. */
import { InMemoryGovernanceStore } from '../../../src/domain/enterprise/decisions';
export class AuditCapableGovernanceStore extends InMemoryGovernanceStore {
  async list(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; nextCursor: string | null }> {
    await Promise.resolve(); const ks = this.keys().filter((k) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0;
    return { keys: ks.slice(i, i + limit), nextCursor: i + limit < ks.length ? String(i + limit) : null };
  }
  async delete(key: string): Promise<void> { await Promise.resolve(); (this as unknown as { cells: Map<string, unknown> }).cells.delete(key); }
}
