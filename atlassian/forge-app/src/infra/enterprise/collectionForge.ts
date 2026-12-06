/**
 * The ONLY file that binds the scheduled and queue paths to Forge (R66 integration B). It imports `@forge/api` and `@forge/kvs` and exposes the collection ports. Everything it reads from
 * Jira is read AS THE APP (`api.asApp()`): there is no user identity in a scheduled or queue invocation, and this file contains no call that could assume one.
 *   kv           real: the shared KvStore adapter over `kvs` (A's `forgeKvs` may replace it at merge).
 *   entity       real: the `ftjob` entity binding (indexes and conditional transactions UNVERIFIED until `forge lint` and a hosted run).
 *   jira         real: users search, app project listing, permission schemes (GET only).
 *   queue        BLOCKED: `@forge/events` is not a dependency; every push fails loudly with QUEUE_DEPENDENCY_NOT_APPROVED (see queue.ts).
 *   chain        BLOCKED on Integration A's chain adapter (the current hash chain accepts snapshot payloads only): commit fails loudly with CHAIN_ADAPTER_NOT_WIRED.
 */
import api from '@forge/api';
import { kvs, Filter, FilterConditions, WhereConditions, Sort } from '@forge/kvs';
import { forgeKvsAdapter, type ChainPort } from '../../domain/enterprise/kvPort';
import { forgeJobEntityPort } from './jobEntityStore';
import { createUnboundQueuePort } from './queue';
import { tenantSlotOf, type CollectionPorts } from './collectionRuntime';
import type { JiraAppPort } from './collectionExecutor';
import { DELETE_JOB_KEY } from '../kvlock';

// route() is exported from @forge/api but TS definitions may lag (same pattern as security/requireJiraAdmin.ts)
const { route } = require('@forge/api') as { route: any };
const headers = { headers: { Accept: 'application/json' } };

export class ChainAdapterNotWiredError extends Error { readonly code = 'CHAIN_ADAPTER_NOT_WIRED'; constructor() { super('CHAIN_ADAPTER_NOT_WIRED: the run-manifest chain adapter (Integration A) is not merged'); this.name = 'ChainAdapterNotWiredError'; } }
const unwiredChain: ChainPort = { lookup: async () => { throw new ChainAdapterNotWiredError(); }, register: async () => { throw new ChainAdapterNotWiredError(); }, listRegistrations: async () => { throw new ChainAdapterNotWiredError(); } };

const randomFloat = (): number => { const b = new Uint32Array(1); globalThis.crypto.getRandomValues(b); return b[0] / 4_294_967_296; };
const newHolderId = (): string => { const b = new Uint8Array(12); globalThis.crypto.getRandomValues(b); return `h_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`; };

/** `context` is the second argument of the scheduled or consumer handler. The installation identity field is UNVERIFIED (`cloudId`, else `installContext`); it is hashed and never stored raw. */
export function forgeCollectionPorts(context: unknown): CollectionPorts {
  const c = (context ?? {}) as { cloudId?: unknown; installContext?: unknown; license?: unknown };
  const identity = typeof c.cloudId === 'string' && c.cloudId !== '' ? c.cloudId : typeof c.installContext === 'string' && c.installContext !== '' ? c.installContext : null;
  if (identity === null) throw new Error('TENANT_CONTEXT_MISSING');
  const jira: JiraAppPort = {
    usersSearch: (startAt, max) => (api as any).asApp().requestJira(route`/rest/api/3/users/search?startAt=${startAt}&maxResults=${max}`, headers),
    projectSearch: (startAt, max) => (api as any).asApp().requestJira(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${max}`, headers),
    permissionSchemes: () => (api as any).asApp().requestJira(route`/rest/api/3/permissionscheme?expand=all`, headers),
  };
  return {
    kv: forgeKvsAdapter(kvs, (p: string) => WhereConditions.beginsWith(p)),
    entity: forgeJobEntityPort({ kvs, Filter: Filter as any, FilterConditions: FilterConditions as any, WhereConditions: WhereConditions as any, Sort: Sort as any }),
    chain: unwiredChain, jira, queue: createUnboundQueuePort(), clock: { nowMs: () => Date.now() }, tenantSlot: tenantSlotOf(identity), newHolderId,
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)), random: randomFloat,
    deletionInProgress: async () => (await kvs.get(DELETE_JOB_KEY)) !== undefined,
    licenseRaw: c.license,
  };
}
