/** The commit's re-verification must read what is STORED, not what this executor read a moment before: a chunk that disappears between the commit's own read and the re-check must refuse the commit. */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';

const isAddressed = (k: string) => k.startsWith(KEY_FAMILIES.DATASET_CHUNK.prefix) && /:[0-9]{10}:[0-9a-f]{8}$/.test(k);   // A piece's address (not the bookkeeping keys m…/v… beside it)

async function runWithHook(removeChunk: boolean) {
  const rt = makeRuntime();
  const real = rt.ports.kv as any;
  // Changed mechanism, same intent: the final check no longer reads every piece BEFORE the publication's own read of the job record; it reads each piece once, from the store, after it. The window is
  // therefore "the publication's first read of the job record": every piece stored at that moment is removed (or only observed), and the check must read each one from the store.
  const state = { storedAtTrigger: [] as string[], armed: false, removed: null as string | null, afterTrigger: new Set<string>(), triggered: false, closed: false };
  (rt.ports as any).kv = {
    ...real,
    get: async (k: string) => {
      if (state.triggered && !state.closed && isAddressed(k)) state.afterTrigger.add(k);
      if (!state.triggered && k.startsWith(KEY_FAMILIES.JOB_STATE.prefix)) {
        const stored = ((rt.world.kvs as any).rawKeys(KEY_FAMILIES.DATASET_CHUNK.prefix) as string[]).filter(isAddressed);
        if (stored.length > 0) {
          state.triggered = true; state.storedAtTrigger = stored;
          if (removeChunk) { state.removed = stored[stored.length - 1]; await real.delete(state.removed); }
        }
      }
      return real.get(k);
    },
    set: (...a: unknown[]) => { if (state.triggered && String(a[0]).startsWith(KEY_FAMILIES.JOB_STATE.prefix) && (a[1] as any)?.job?.state === 'COMMITTED') state.closed = true; return Reflect.apply(real.set, real, a); }, delete: (...a: unknown[]) => Reflect.apply(real.delete, real, a), list: (...a: unknown[]) => Reflect.apply(real.list, real, a),
  };
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  for (let i = 0; i < 30; i++) {
    await rt.pump(); await rt.drain();
    const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length);
    const job: any = id ? await rt.store.getJob(id) : null;
    if (job && ['COMMITTED', 'FAILED', 'PARTIAL'].includes(job.state)) return { job, state, rt };
    await rt.world.clock.run(rt.world.clock.sleep(61_000));
  }
  throw new Error('job did not finish');
}
describe('commit re-verification reads the store', () => {
  it('a chunk removed from the store between the commit read and the re-check refuses the commit (INTEGRITY_FAILURE), it does not COMMIT from a cached copy', async () => {
    const r = await runWithHook(true);
    expect(r.state.removed, 'a chunk was removed in the window').not.toBeNull();
    expect(r.job.state).not.toBe('COMMITTED');
    expect(String(r.job.lastErrorCode ?? r.job.terminalReason)).toContain('INTEGRITY_FAILURE');
  }, 120_000);
  it('the re-check reads every chunk of the run from the store', async () => {
    const r = await runWithHook(false);
    expect(r.job.state).toBe('COMMITTED');
    const all = new Set(r.state.storedAtTrigger);
    expect(all.size).toBeGreaterThan(0);
    for (const k of all) expect(r.state.afterTrigger.has(k), `re-check read ${k} from the store`).toBe(true);
  }, 120_000);
});
