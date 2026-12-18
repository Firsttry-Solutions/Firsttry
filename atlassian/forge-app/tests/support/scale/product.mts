/**
 * Drives the REAL shipped collection path of the FirstTry Evidence app against a scale-harness world.
 *
 * The calling test file must install the module mocks (they are hoisted per test file and cannot live here):
 *   const H = vi.hoisted(() => ({ world: null as any }));
 *   vi.mock('@forge/api', async () => (await import('../support/scale/index.mts')).forgeApiMock(() => H.world));
 *   vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
 *   vi.mock('@forge/resolver', () => resolverMock());     // see resolverMock() below
 *
 * Nothing here changes product behaviour: `runReview` calls the dashboard resolver exactly as the Forge bridge does (action RUN_ACCESS_REVIEW), so
 * the administrator gate, the lock, the collector, the hash chain and the atomic commit all run.
 */
import { existsSync } from 'node:fs';
import type { InvocationResult } from './invocation.mts';
import type { World } from './world.mts';

export const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-account-1' };

/** The shape of the '@forge/resolver' module the product expects (define / getDefinitions). */
export function resolverMock() {
  class R { d: Record<string, (r: any) => unknown> = {}; define(k: string, f: (r: any) => unknown) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } }
  return { default: R };
}

/**
 * Loads every module the collection, dashboard, export and deletion paths import lazily. The virtual-time driver advances time whenever the event loop is
 * idle; a first-time `await import(...)` is real I/O and would look idle, so every lazy import is done here, before an invocation starts.
 */
export async function warmUp(): Promise<void> {
  await import('../../../src/gadget-resolver');
  await import('../../../src/resolvers/ft_runAccessIntelligence_v1');
  await import('../../../src/resolvers/ft_exportAccessPack_v1');
  await import('../../../src/resolvers/ft_deleteSnapshots_v1');
  await import('../../../src/export/evidencePack');
  await import('../../../src/governance/hashChain');
  await import('../../../src/lifecycle/seedSnapshot');
  // findingLifecycle.ts exists only from the coverage-semantics successor on; load it when present.
  const fl = new URL('../../../src/resolvers/findingLifecycle.ts', import.meta.url).pathname;
  if (existsSync(fl)) await import(/* @vite-ignore */ fl);
}

/** Calls a registered resolver by function key, like the Forge bridge. */
export async function callResolver(functionKey: string, payload: Record<string, unknown> = {}): Promise<any> {
  const { handler } = await import('../../../src/gadget-resolver');
  return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload });
}

export const review = () => callResolver('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
export const dashboard = () => callResolver('ft_getDashboardState_v1', {});
export const exportPack = (snapshotId?: string) => callResolver('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', ...(snapshotId ? { snapshotId } : {}) });

/** One collection as a UI invocation (25 s limit, killed if exceeded) or as an async invocation (900 s) when `kind` is 'async'. */
export async function runReview(world: World, kind: 'ui' | 'async' = 'ui', limitMs?: number): Promise<InvocationResult<any>> {
  await warmUp();
  return world.run(kind, () => review(), limitMs === undefined ? {} : { limitMs });
}

/** Keys of the stored snapshot payloads, in order. */
export const snapshotKeys = (world: World): string[] => world.kvs.rawKeys('ft:snapshot:governance:');
/** The newest stored snapshot payload (with its id), or null. */
export function latestSnapshot(world: World): any | null {
  const k = snapshotKeys(world).pop();
  return k ? { ...world.kvs.rawGet(k), snapshotId: k } : null;
}
/** Live chain entries (strict raw read). */
export const chainEntries = (world: World): any[] => world.kvs.rawKeys('ft:chain:v2:e:').map((k) => ({ key: k, ...world.kvs.rawGet(k) }));

// ---- state inspection and the deletion tool, as the administrator would use them -----------------------------------------------------------------
export interface StoredState {
  snapshots: string[];
  chain: Array<{ index: number; snapshotKey: string | null; snapshotExists: boolean | null }>;
  head: { lastIndex: number; lastHash: string } | null;
  pointers: { last: string | null; latest: string | null; indexEntries: number | null };
  lock: { owner: string; expiresAt: number } | null;
  deleteJob: boolean;
}

/** What is stored right now, read raw (no limits, no faults, no counting). */
export function stateOf(world: World): StoredState {
  const chain = chainEntries(world).map((e) => ({ index: e.chainIndex as number, snapshotKey: (e.snapshotKey ?? null) as string | null, snapshotExists: typeof e.snapshotKey === 'string' ? world.kvs.rawHas(e.snapshotKey) : null }));
  return {
    snapshots: snapshotKeys(world),
    chain,
    head: world.kvs.rawGet('ft:chain:v2:head') ?? null,
    pointers: {
      last: world.kvs.rawGet('ft:snapshot:last:v1')?.snapshotId ?? null,
      latest: world.kvs.rawGet('ft:snapshot:latest:governance')?.snapshotId ?? null,
      indexEntries: world.kvs.rawGet('ft:snapshot:index:v1')?.entries?.length ?? null,
    },
    lock: world.kvs.entityRaw('ftlock', 'scan') ?? null,
    deleteJob: world.kvs.rawHas('ft:delete:job:v1'),
  };
}

/** Every key that belongs to stored evidence (snapshots, pointers, index, chain entries, chain head, legacy chain, seed record). */
export const evidenceKeys = (world: World): string[] => world.kvs.rawKeys('').filter((k) => /^(ft:snapshot:|ft:chain:|FT_SNAPSHOT_CHAIN_V1)/.test(k));

export interface DeletionOutcome { steps: Array<{ action: string; status: string; reasonCode?: string; deleted?: number; remaining?: number; completeness?: string }>; finalStatus: string; leftover: string[] }

/** PREVIEW, CONFIRM (typed DELETE) and CONTINUE until the tool stops reporting IN_PROGRESS, exactly the administrator's journey. */
export async function deleteEverything(world: World, maxSteps = 40): Promise<DeletionOutcome> {
  await warmUp();
  const steps: DeletionOutcome['steps'] = [];
  const call = async (payload: Record<string, unknown>) => {
    const r = await world.runUi(() => callResolver('ft_deleteSnapshots_v1', payload));
    const v = (r.status === 'COMPLETED' ? r.value : { status: r.status, reasonCode: r.killedReason }) as any;
    const d = v?.data ?? v;
    steps.push({ action: String(payload.action), status: String(d?.status ?? v?.status), reasonCode: d?.reasonCode, deleted: d?.deleted, remaining: d?.remaining, completeness: d?.completeness });
    return d;
  };
  const prev = await call({ action: 'PREVIEW' });
  if (prev?.status !== 'PREVIEW') return { steps, finalStatus: String(prev?.status), leftover: evidenceKeys(world) };
  let cur = await call({ action: 'CONFIRM', confirmationToken: prev.confirmationToken, typedConfirmation: 'DELETE' });
  for (let i = 0; i < maxSteps && (cur?.status === 'IN_PROGRESS' || (cur?.status === 'PARTIAL' && cur?.reasonCode === 'DELETE_INCOMPLETE')); i++) cur = await call({ action: 'CONTINUE' });
  return { steps, finalStatus: String(cur?.status), leftover: evidenceKeys(world) };
}
