/**
 * Deletion-in-progress WRITE FENCE (R76 continuation A). While a deletion job record exists (`ft:delete:job:v1`, the same fence the pump, the collection admission and the publication guard already
 * read), NO enterprise writer may write: not the collection executor, the history/exception/briefing pump steps, the decision/campaign resolvers, the actor-link writer, the entity transactions
 * (job records, control records, governance cells) or the secret writer. The fence is applied at the ONE place every one of them reaches storage: the `kvs` object handed to the enterprise adapters
 * (`fencedKvs`). Reads and deletes are never fenced (the deletion itself deletes).
 *
 * STRICT but not free: each guarded write needs one strong point read of the job record; a "closed" answer is cached for `cacheMs` (default 3 s) so a bulk writer does not double its read quota. The window
 * is the stated residual: a write whose check preceded the job record by less than `cacheMs` (or that was already in flight) can still land; the post-deletion verification passes (listing twice a settle
 * interval apart + direct reads of every deleted key) are what catch such a late write, and the operation then deletes it and reports PARTIAL / PENDING instead of COMPLETE.
 * An "open" answer is never cached.
 */
export const FENCE_JOB_KEY = 'ft:delete:job:v1';
export class DeletionInProgressError extends Error { readonly code = 'DELETION_IN_PROGRESS'; constructor() { super('DELETION_IN_PROGRESS'); this.name = 'DeletionInProgressError'; } }
export const isDeletionInProgress = (e: unknown): boolean => !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'DELETION_IN_PROGRESS';

export function createDeletionFence(readJob: () => Promise<unknown>, o: { nowMs?: () => number; cacheMs?: number } = {}): () => Promise<void> {
  const now = o.nowMs ?? Date.now; const cacheMs = o.cacheMs ?? 3000; let closedUntil = 0;
  return async () => {
    if (now() < closedUntil) return;
    const v = await readJob();
    if (v !== undefined && v !== null) { closedUntil = 0; throw new DeletionInProgressError(); }
    closedUntil = now() + cacheMs;
  };
}

type Anyish = any; // the Forge `kvs` object (injected; this module imports nothing from Forge)
/** Returns `kvs` with every WRITE guarded by `assertOpen`: set, setSecret, entity(name).set, and transact().execute(). Everything else is passed through unchanged. */
export function fencedKvs<T extends object>(kvs: T, assertOpen: () => Promise<void> = createDeletionFence(() => (kvs as Anyish).get(FENCE_JOB_KEY))): T {
  const wrapBuilder = (b: Anyish): Anyish => new Proxy(b, {
    get(t, p) { const v = t[p]; if (p === 'execute') return async (...a: unknown[]) => { await assertOpen(); return v.apply(t, a); }; if (typeof v !== 'function') return v; return (...a: unknown[]) => { const r = v.apply(t, a); return r === t ? wrapBuilder(t) : r; }; },
  });
  return new Proxy(kvs, {
    get(t, p) {
      const v = (t as Anyish)[p];
      if (typeof v !== 'function') return v;
      if (p === 'set' || p === 'setSecret') return async (...a: unknown[]) => { await assertOpen(); return v.apply(t, a); };
      if (p === 'transact') return (...a: unknown[]) => wrapBuilder(v.apply(t, a));
      if (p === 'entity') return (...a: unknown[]) => { const e = v.apply(t, a); return new Proxy(e, { get(et, ep) { const ev = et[ep]; if (typeof ev !== 'function') return ev; if (ep === 'set') return async (...b: unknown[]) => { await assertOpen(); return ev.apply(et, b); }; return ev.bind(et); } }); };
      return v.bind(t);
    },
  }) as T;
}
