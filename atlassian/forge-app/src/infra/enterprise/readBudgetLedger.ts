/**
 * Installation-wide storage-read budget. Every executor that reads storage (a worker, a restarted invocation, a stale worker that has not noticed its lease is gone, the interim
 * publication) must claim BLOCKS of reads before it reads. A block is one create-only key per (UTC minute, block number); at most `budget / blockSize` blocks exist per minute, so the sum of the
 * reads that every executor is allowed in one minute never exceeds the budget, whatever the number of executors or restarts. The claim is a storage write (one per block), not a counter that can be lost.
 */
import { readBudgetKey, ttlFor, KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { isAlreadyExists } from '../kvlock';

export interface BudgetKv { get?(key: string): Promise<unknown>; list?(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; nextCursor: string | null }>; set(key: string, value: unknown, opts?: { ttl?: { unit: 'DAYS'; value: number }; failIfExists?: boolean }): Promise<unknown> }
/** Reads per claimed block: 100 for the production budget; one read per block when the budget is a small test setting (so the total stays exactly the budget). */
export const blockSizeFor = (budget: number): number => (budget >= 400 ? 100 : 1);

/**
 * Claims one block for `minute`. Returns the number of reads granted (the block size), or 0 when every block of this minute is taken (the caller waits for the next minute).
 * `hint` is the first block number to try (the caller's last claimed block + 1), which keeps repeated claims short.
 */
export async function claimReadBlock(kv: BudgetKv, minute: number, budget: number, holder: string, hint?: number): Promise<{ granted: number; block: number }> {
  const size = blockSizeFor(budget); const blocks = Math.floor(budget / size);
  // First claim of this executor in this minute: start after the blocks that already exist (one listing), so a restarted invocation does not collide with every earlier claim (each collision is a refused write).
  if (hint === undefined) {
    hint = 0;
    if (kv.list) { let cursor: string | null = null; let n = 0; do { const p = await kv.list(readBudgetKey(minute, 0).slice(0, -4), cursor, 100); n += p.keys.length; cursor = p.nextCursor; } while (cursor); hint = n % blocks; }
  }
  for (let k = 0; k < blocks; k++) {
    const block = (hint + k) % blocks;
    // a point read is strongly consistent: a taken block is skipped without a refused write; only a real race on a free block reaches the create-only conflict below
    if (kv.get && (await kv.get(readBudgetKey(minute, block))) !== undefined) continue;
    try { await kv.set(readBudgetKey(minute, block), { h: holder }, { ttl: ttlFor('READ_BUDGET'), failIfExists: true }); return { granted: size, block }; }
    catch (e) { if (!isAlreadyExists(e)) throw e; }
  }
  return { granted: 0, block: -1 };
}

// ---- the same ledger in STORAGE UNITS for every reader that is not a collection batch ------------------------------------------------------------------------------------------
// The platform meters a read in 10 KB units. A reader that cannot know a piece's size claims the largest (24 units = the 240 KiB value limit); one that knows it (a manifest ref) claims exactly its units.

/** The minute's units are used up: retry after `resumeAfterMs` (a named, retryable state; nothing was read). */
/** `ownUnits`: the units THIS reader has itself used in the minute that ran out (net of refunds): when it is most of the budget, a retry after the wait would read the same again and run out the same way. */
export class StorageReadBudgetWait extends Error { readonly code = 'KV_READ_BUDGET'; readonly retryable = true; constructor(readonly resumeAfterMs: number, readonly ownUnits: number = 0) { super('KV_READ_BUDGET'); this.name = 'StorageReadBudgetWait'; } }
/** The read needs more units than one minute allows: refused BEFORE any read, with the name of the caller's ceiling. */
export class StorageReadTooLarge extends Error { readonly retryable = false; constructor(readonly code: string, readonly units: number, readonly budget: number) { super(code); this.name = 'StorageReadTooLarge'; } }

/** Throws StorageReadTooLarge before anything is read when `units` cannot fit into one minute of the installation's budget. */
export function assertFitsOneMinute(units: number, budget: number, code: string): void { if (units > budget) throw new StorageReadTooLarge(code, units, budget); }

/** Claims storage units from the shared ledger (blocks of 100), for one reader. Not module state: every wrapper owns its own allowance. */
export class ReadUnitClaimer {
  private minute = -1; private left = 0; private block: number | undefined; private used = 0;
  constructor(private readonly kv: BudgetKv, private readonly nowMs: () => number, private readonly budget: number, private readonly tag: string) {}
  async claim(units: number): Promise<void> {
    if (units > this.budget) throw new StorageReadTooLarge('READ_UNITS_EXCEED_BUDGET', units, this.budget);
    const minute = Math.floor(this.nowMs() / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.left = 0; this.block = undefined; this.used = 0; }
    while (this.left < units) {
      const c = await claimReadBlock(this.kv, minute, this.budget, this.tag, this.block);
      if (c.granted === 0) throw new StorageReadBudgetWait((minute + 1) * 60_000 + 1_000, this.used);
      this.left += c.granted; this.block = (c.block + 1) % Math.max(1, Math.floor(this.budget / c.granted));
    }
    this.left -= units; this.used += units;
  }
  /** After a read whose size turned out smaller than the claim: the difference goes back to THIS claimer's allowance for the same minute (the ledger itself is never credited, so the installation budget can only be over-, never under-counted). */
  refund(units: number): void { if (units > 0) { this.left += units; this.used = Math.max(0, this.used - units); } }
}

/** The key of a dataset piece (content-addressed or legacy index): the only reads this wrapper meters (pieces are 99% of the units; manifests and records are small and counted by the collection path). */
export const isPieceKey = (k: string): boolean => typeof k === 'string' && k.startsWith(KEY_FAMILIES.DATASET_CHUNK.prefix) && /:[0-9]{10}(:[0-9a-f]{8})?$/.test(k);

/** A store whose piece reads first claim their units (24 unless `unitsOf` knows better) from the installation ledger; the other operations pass through unchanged. */
export function unitClaimingReads<T extends { get(key: string): Promise<unknown> } & BudgetKv>(kv: T, o: { nowMs: () => number; budget: number; tag: string; unitsOf?: (key: string) => number | undefined }): T {
  const claimer = new ReadUnitClaimer(kv, o.nowMs, o.budget, o.tag);
  const get = async (key: string) => {
    if (!isPieceKey(key)) return kv.get(key);
    const claimed = o.unitsOf?.(key) ?? UNIT_MAX_FOR_CLAIMS; await claimer.claim(claimed);   // refused here, BEFORE the read, when the minute has too few units left
    const v = await kv.get(key);
    const actual = v === undefined || v === null ? 1 : Math.max(1, Math.ceil(Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v), 'utf8') / 10_240));
    claimer.refund(Math.max(0, claimed - actual));
    return v;
  };
  // a view of the store (class instances keep their prototype methods and state): only `get` is replaced, every other member is the store's own, bound to it
  return new Proxy(kv, { get: (target, prop) => { if (prop === 'get') return get; const v = Reflect.get(target, prop, target); return typeof v === 'function' ? v.bind(target) : v; } }) as T;
}
const UNIT_MAX_FOR_CLAIMS = 24;
