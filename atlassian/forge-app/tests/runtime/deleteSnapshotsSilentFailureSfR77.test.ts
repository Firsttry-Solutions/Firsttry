/**
 * Silent-failure P1 (R77): the deletion tool must surface WHY receipt signing is unavailable instead of dead-storing the error.
 * SOURCE-level proof over the fake KVS rig; hosted behaviour is UNVERIFIED.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { mkRtWorld } from '../support/runtimeA/rig.mts';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';

const ADMIN = 'admin-sf-r77-account-id';
const call = (payload: any) => handler({ payload, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: ADMIN } });

describe('deletion preview reports signing unavailability (SF-P1)', () => {
  it('a failing signing secret store is named in the preview (receiptSigningUnavailableCode), not dropped', async () => {
    const w = mkRtWorld(vi, 'sf-p1-preview'); H.world = w;
    const store = (w.kvs as any).secretStore as Map<string, unknown>;
    const realGet = store.get.bind(store);
    store.get = (k: string) => { if (/rcpsec/.test(k)) throw new Error('SECRET_STORE_DOWN'); return realGet(k); };
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
    expect(p.status).toBe('PREVIEW');
    expect(p.receiptSigning).toBeUndefined();
    expect(typeof p.receiptSigningUnavailableCode).toBe('string');
  }, 60_000);
});
