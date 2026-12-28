/**
 * The ONLY file that binds the scheduled and queue paths to Forge (R66 integration B). It imports `@forge/api` and `@forge/kvs` and exposes the collection ports. Everything it reads from
 * Jira is read AS THE APP (`api.asApp()`): there is no user identity in a scheduled or queue invocation, and this file contains no call that could assume one.
 *   kv           real: the shared KvStore adapter over `kvs` (A's `forgeKvs` may replace it at merge).
 *   entity       real: the `ftjob` entity binding (indexes and conditional transactions UNVERIFIED until `forge lint` and a hosted run).
 *   jira         real: users search, app project listing, permission schemes (GET only).
 *   queue        BLOCKED: `@forge/events` is not a dependency; every push fails loudly with QUEUE_DEPENDENCY_NOT_APPROVED (see queue.ts).
 *   chain        REAL (R67): A's createChainPort (run-manifest chain entries behind the kind switch); the CHAIN_ADAPTER_NOT_WIRED stub is gone.
 */
import { resolveTestCeiling } from '../../domain/enterprise/collection/testCeiling';
import { forgeAppContextView } from './licenceForge';
import { forgeEnvironment } from '../../shared/forgeEnvironment';
import { attemptSync } from '../../shared/outcome';
import api from '@forge/api';
import { kvs, Filter, FilterConditions, WhereConditions, Sort, MetadataField } from '@forge/kvs';
import type { ChainPort } from '../../domain/enterprise/kvPort';
import { buildEnterpriseRuntime } from './deletionWiring';
import { fencedKvs } from './deletionFence';
import { createChainPort } from './chainAdapter';
import { forgeJobEntityPort } from './jobEntityStore';
import { createForgeQueuePort } from './queueForge';
import { tenantSlotOf, type CollectionPorts } from './collectionRuntime';
import type { AdminGrantsPort, JiraAppPort } from './collectionExecutor';
import { APP_DEEP_READABILITY } from '../../domain/enterprise/collection/policy';
import { DELETE_JOB_KEY } from '../kvlock';
import { createKeyedRefProvider } from './keyedRefProvider';
import { forgeSecretPort } from './installSecret';
import { normalizeInstallation } from '../../domain/enterprise/assurance/authorize';
import { randomBytes } from 'node:crypto';

// route() is exported from @forge/api but TS definitions may lag (same pattern as security/requireJiraAdmin.ts)
const { route } = require('@forge/api') as { route: any };
const headers = { headers: { Accept: 'application/json' } };


const randomFloat = (): number => { const b = new Uint32Array(1); globalThis.crypto.getRandomValues(b); return b[0] / 4_294_967_296; };
const newHolderId = (): string => { const b = new Uint8Array(12); globalThis.crypto.getRandomValues(b); return `h_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`; };

/** `context` is the second argument of the scheduled or consumer handler. The installation identity field is UNVERIFIED (`cloudId`, else `installContext`); it is hashed and never stored raw. */
/** The real entry for the authorised-test ceiling: any failure to read the environment, the platform context or the identity means NO elevation (production cap). */
export function platformTestCeiling(env: () => Record<string, string | undefined>, ctx: () => { environmentType?: unknown }, identity: unknown): number | null {
  const r = attemptSync('TEST_CEILING_READ', () => { const e = env(); return resolveTestCeiling(e.FT_TEST_POINT_CEILING, ctx().environmentType, 0, e.FT_TEST_CEILING_SITE, identity); });
  return r.ok ? r.value : null;   // FAIL-CLOSED: no ceiling when the settings cannot be read
}

export function forgeCollectionPorts(context: unknown): CollectionPorts {
  const c = (context ?? {}) as { cloudId?: unknown; installContext?: unknown; license?: unknown };
  const identity = typeof c.cloudId === 'string' && c.cloudId !== '' ? c.cloudId : typeof c.installContext === 'string' && c.installContext !== '' ? c.installContext : null;
  if (identity === null) throw new Error('TENANT_CONTEXT_MISSING');
  const jira: JiraAppPort = {
    usersSearch: (startAt, max) => (api as any).asApp().requestJira(route`/rest/api/3/users/search?startAt=${startAt}&maxResults=${max}`, headers),
    projectSearch: (startAt, max) => (api as any).asApp().requestJira(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${max}`, headers),
    permissionSchemes: () => (api as any).asApp().requestJira(route`/rest/api/3/permissionscheme?expand=all`, headers),
  };
  // App-identity grant reads for the scheduled path. Never used unless `appReadability` marks them SUPPORTED, which only hosted evidence may do (see APP_DEEP_READABILITY).
  const app = (r: unknown) => (api as any).asApp().requestJira(r, headers);
  const appGrants: AdminGrantsPort = {
    permissionSchemes: () => app(route`/rest/api/3/permissionscheme?expand=all`),
    projectScheme: (key) => app(route`/rest/api/3/project/${key}/permissionscheme`),
    projectRoles: (key) => app(route`/rest/api/3/project/${key}/role`),
    projectRole: (key, id) => app(route`/rest/api/3/project/${key}/role/${id}`),
  };
  return {
    appGrants, appReadability: APP_DEEP_READABILITY,
    kv: buildEnterpriseRuntime({ kvs: fencedKvs(kvs), WhereConditions, MetadataField, Filter, FilterConditions } as any).kv,   // R76: every enterprise write is fenced while a deletion job is open
    entity: forgeJobEntityPort({ kvs: fencedKvs(kvs), Filter: Filter as any, FilterConditions: FilterConditions as any, WhereConditions: WhereConditions as any, Sort: Sort as any }),
    chain: createChainPort({ clock: { nowMs: () => Date.now() } }), jira, queue: createForgeQueuePort(), clock: { nowMs: () => Date.now() }, tenantSlot: tenantSlotOf(identity), newHolderId,
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)), random: randomFloat,
    deletionInProgress: async () => (await kvs.get(DELETE_JOB_KEY)) !== undefined,
    licenseRaw: c.license,
    // G1: keyed repeated-page fingerprint over the existing keyed-reference mechanism (installation secret in secret storage). No installation id: no provider, so the accounts dataset fails closed.
    ...(normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext) ? { refKeys: createKeyedRefProvider(forgeSecretPort(fencedKvs(kvs) as any), { bytes: (n: number) => Uint8Array.from(randomBytes(n)) }, (normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext)) as string) } : {}),
    firstSlice: forgeEnvironment().ENTERPRISE_FIRST_SLICE === 'ON',   // R77 TTV: deployment flag, default OFF
    // AUTHORISED TEST ceiling (up to 24,000 points/h): honoured only in a DEVELOPMENT or STAGING environment; PRODUCTION, an unreadable environment or a malformed value keeps the production cap.
    testPointCeiling: () => platformTestCeiling(forgeEnvironment, forgeAppContextView, identity),
  };
}
