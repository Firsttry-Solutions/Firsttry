/**
 * Forge adapters for the enterprise ports, as THIN TYPED SHELLS (R66). `createForgeEnterpriseDeps` assembles `EnterpriseDeps` from injected Forge objects (this file
 * imports nothing from Forge, so it is testable and the same code can run against doubles). What is real and what is deliberately not wired yet:
 *
 *   kv           REAL     forgeKvsAdapter over the injected `kvs` (existing R65 adapter).
 *   clock        REAL     wall clock.
 *   license      REAL     returns `request.context.license` and nothing else (the entitlement mapper classifies it).
 *   permissions  REAL     GET /rest/api/3/mypermissions?permissions=ADMINISTER as the invoking user through the injected `requestMyPermissionsAsUser`, interpreted by the
 *                         tri-state `interpretMyPermissionsResponse` (a 429 or a thrown error is ERROR, never "not an administrator").
 *   sealer       NOT WIRED  throws ENTERPRISE_ADAPTER_NOT_WIRED:sealer when used (needs the per-installation secret provider; the sealed AuthContext is Lane 3B's).
 *   actors       NOT WIRED  throws ENTERPRISE_ADAPTER_NOT_WIRED:actors (pseudonym derivation needs the same secret; no identity persistence is approved).
 *   authorize    NOT WIRED  throws ENTERPRISE_ADAPTER_NOT_WIRED:authorize; the guard converts the throw into the explicit PERMISSION_CHECK_FAILED denial, so an
 *                           unwired port FAILS CLOSED and never allows.
 * The storage adapters for the Custom Entities (job store, control record) and for the governance records are NOT implemented here; the integration builders fill
 * them behind the same `EnterpriseDeps` object.
 */
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { forgeKvsAdapter } from './forgeKvs';
import { interpretMyPermissionsResponse, type MyPermissionsResponseLike } from '../../domain/enterprise/assurance/authorize';

export class EnterpriseAdapterNotWiredError extends Error {
  readonly code = 'ENTERPRISE_ADAPTER_NOT_WIRED';
  constructor(readonly port: string) { super(`ENTERPRISE_ADAPTER_NOT_WIRED:${port}`); this.name = 'EnterpriseAdapterNotWiredError'; }
}

export interface ForgePorts {
  readonly kvs: unknown;
  /** `WhereConditions.beginsWith` from @forge/kvs. */
  readonly beginsWith: (prefix: string) => unknown;
  /** `api.asUser().requestJira(route\`/rest/api/3/mypermissions?permissions=ADMINISTER\`)`; injected so no Forge import is needed here. */
  readonly requestMyPermissionsAsUser: () => Promise<MyPermissionsResponseLike>;
}

const notWired = (port: string) => (): never => { throw new EnterpriseAdapterNotWiredError(port); };

export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  if (!forge || typeof forge.beginsWith !== 'function' || typeof forge.requestMyPermissionsAsUser !== 'function') throw new Error('FORGE_PORTS_INVALID');
  return {
    kv: forgeKvsAdapter(forge.kvs, forge.beginsWith),
    clock: { nowMs: () => Date.now() },
    sealer: notWired('sealer'),
    license: { read: (request) => (request !== null && typeof request === 'object' ? ((request as { context?: { license?: unknown } }).context?.license) : undefined) },
    permissions: { administrator: () => interpretMyPermissionsResponse(forge.requestMyPermissionsAsUser()) },
    actors: { derive: notWired('actors') },
    authorize: notWired('authorize'),
  };
}
