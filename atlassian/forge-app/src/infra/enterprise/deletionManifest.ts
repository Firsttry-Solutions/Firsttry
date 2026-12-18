/**
 * Write-ahead MANIFEST of the keys a deletion operation deletes (R76 continuation A). Why: a listing is eventually consistent, so "the listing is empty" cannot prove completeness; a point read
 * of a key the operation KNEW and deleted is strongly consistent. The manifest records those keys (storage keys only: no values, no identifiers beyond the key text, which is itself a record id)
 * BEFORE each delete batch (write-ahead), so an interruption after a delete never loses the knowledge. It is bounded (MANIFEST_MAX_KEYS); beyond the bound the overflow flag is set and the
 * operation can never claim COMPLETE_VERIFIED_DELETION (the direct check would cover only a part). Operational record: created and removed by the operation, 90-day TTL, never exported.
 * Pages: `ft:delete:manifest:v1:<job>:<page>` plus `...:meta`. The job id is the 32-hex id of the deletion job.
 */
export const MANIFEST_PREFIX = 'ft:delete:manifest:v1:';
export const MANIFEST_PAGE_KEYS = 400;
export const MANIFEST_MAX_PAGES = 60;
export const MANIFEST_MAX_KEYS = MANIFEST_PAGE_KEYS * MANIFEST_MAX_PAGES;
const TTL = { unit: 'DAYS' as const, value: 90 };

export interface RawKv { get(k: string): Promise<unknown>; set(k: string, v: unknown, o?: { ttl?: { unit: 'DAYS'; value: number } }): Promise<unknown>; delete(k: string): Promise<unknown> }
interface Meta { jobId: string; pages: number; keys: number; overflow: boolean }
const pageKey = (jobId: string, n: number) => `${MANIFEST_PREFIX}${jobId}:${String(n).padStart(3, '0')}`;
const metaKey = (jobId: string) => `${MANIFEST_PREFIX}${jobId}:meta`;
const JOB_ID = /^[0-9a-f]{32}$/;

export class DeletedKeyManifest {
  constructor(private readonly kv: RawKv, private readonly jobId: string) { if (!JOB_ID.test(jobId)) throw new Error('MANIFEST_JOB_ID_INVALID'); }
  private async meta(): Promise<Meta> { const m = (await this.kv.get(metaKey(this.jobId))) as Meta | undefined; return m && m.jobId === this.jobId && Number.isInteger(m.pages) && Number.isInteger(m.keys) ? m : { jobId: this.jobId, pages: 0, keys: 0, overflow: false }; }
  /** Records the keys that are about to be deleted. Returns false when the bound has been exceeded (the manifest is then incomplete and the caller must not claim a direct-verified completion). */
  async append(keys: readonly string[]): Promise<boolean> {
    if (keys.length === 0) return !(await this.meta()).overflow;
    const m = await this.meta(); let pages = m.pages; let total = m.keys; let overflow = m.overflow;
    let cur: string[] = pages > 0 ? (((await this.kv.get(pageKey(this.jobId, pages - 1))) as { keys?: string[] } | undefined)?.keys ?? []) : [];
    const known = new Set(cur); const dirty = new Map<number, string[]>();
    for (const k of keys) {
      if (known.has(k)) continue;
      if (total >= MANIFEST_MAX_KEYS) { overflow = true; continue; }
      if (pages === 0 || cur.length >= MANIFEST_PAGE_KEYS) { pages++; cur = []; }
      cur.push(k); known.add(k); total++; dirty.set(pages - 1, cur);
    }
    for (const [n, ks] of dirty) await this.kv.set(pageKey(this.jobId, n), { jobId: this.jobId, keys: ks }, { ttl: TTL });
    await this.kv.set(metaKey(this.jobId), { jobId: this.jobId, pages, keys: total, overflow }, { ttl: TTL });
    return !overflow;
  }
  async read(): Promise<{ keys: string[]; complete: boolean }> {
    const m = await this.meta(); const out = new Set<string>();
    for (let n = 0; n < m.pages; n++) for (const k of ((await this.kv.get(pageKey(this.jobId, n))) as { keys?: string[] } | undefined)?.keys ?? []) out.add(k);
    return { keys: [...out], complete: !m.overflow };
  }
  /** Removes every page and the meta record (called when the job closes). Returns the number of records removed. */
  async clear(): Promise<number> {
    const m = await this.meta(); let n = 0;
    for (let i = 0; i < m.pages; i++) { await this.kv.delete(pageKey(this.jobId, i)); n++; }
    await this.kv.delete(metaKey(this.jobId));
    return n + 1;
  }
}
