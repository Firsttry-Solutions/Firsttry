/**
 * Forge adapters for the enterprise ports (R66 runtime builder F: completes the integration owner's shells). `createForgeEnterpriseDeps` assembles
 * `EnterpriseDeps` from injected Forge objects (this file imports nothing from Forge, so the same code runs against the scale-harness doubles).
 *
 *   kv           REAL   forgeKvsAdapter over the injected `kvs`.
 *   clock        REAL   injected clock, default wall clock.
 *   license      REAL   `request.context.license` only (requestContextLicenseSource); classified later by the shared entitlement mapper.
 *   permissions  REAL   tri-state probe over the injected as-user transport, request-scoped (no call without an invoking user), optional injected timeout.
 *   sealer       REAL   per-invocation ephemeral key via the injected RandomPort (sealer.ts). The Forge-secret provider is wired ONLY when identity persistence is
 *                       enabled by the flag AND a secret source is supplied (default: not).
 *   actors       REAL   actors.ts: flag ENTERPRISE_IDENTITY_PERSISTENCE (default OFF); the per-install HMAC provider is NOT built (BLOCKED(identity approval)).
 *   authorize    REAL   authContext.ts (central decision + sealed request-scoped context).
 * Still NOT provided here: the Custom Entity / governance storage adapters (other builders) and the real per-install actor secret.
 */
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { forgeKvsAdapter } from './forgeKvs';
import { createRequestScopedProbe, type TimeoutPort } from './permissionProbe';
import { createEphemeralSealingKeyProvider, createForgeSecretSealingKeyProvider, createInvocationSealer, selectSealingKeyProvider, type ForgeSecretSource, type RandomPort } from './sealer';
import { createActorService, identityFlagsFromEnv, type InstallActorSecretProvider } from './actors';
import { requestContextLicenseSource } from './licenseRuntime';
import { runtimeAuthorize } from './authContext';
import type { MyPermissionsResponseLike } from '../../domain/enterprise/assurance/authorize';
import type { LicensingConfig } from '../../domain/enterprise/assurance/licensing';
import type { Clock } from '../../domain/enterprise/sharedContracts';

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
  /** Source of random bytes (`crypto.randomBytes` in the Forge shell). Required: the per-invocation seal key comes from it. */
  readonly random: RandomPort;
  readonly clock?: Clock;
  readonly timers?: TimeoutPort;
  readonly probeTimeoutMs?: number;
  /** Environment values (the flag ENTERPRISE_IDENTITY_PERSISTENCE; anything but the exact value ON is OFF). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Per-install actor HMAC provider: NOT built (BLOCKED(identity approval)); tests inject a synthetic one. */
  readonly installActorSecret?: InstallActorSecretProvider | null;
  /** Forge-secret sealing source: used only when the identity flag is ON. */
  readonly sealingSecret?: ForgeSecretSource | null;
  readonly licensing?: LicensingConfig;
  readonly loadLicenseObservation?: () => Promise<unknown> | unknown;
  readonly roleSlots?: EnterpriseDeps['roleSlots'];
  readonly platformInvocationId?: (request: unknown) => string | null;
}

export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  if (!forge || typeof forge.beginsWith !== 'function' || typeof forge.requestMyPermissionsAsUser !== 'function' || !forge.random || typeof forge.random.bytes !== 'function') throw new Error('FORGE_PORTS_INVALID');
  const flags = identityFlagsFromEnv(forge.env ?? {});
  const ephemeral = createEphemeralSealingKeyProvider(forge.random);
  const secret = forge.sealingSecret ? createForgeSecretSealingKeyProvider(forge.sealingSecret) : null;
  const provider = selectSealingKeyProvider({ identityPersistenceApproved: flags.identityPersistenceEnabled(), ephemeral, secret });
  const actors = createActorService({ flags, installSecret: forge.installActorSecret ?? null });
  const transport = forge.requestMyPermissionsAsUser;
  const probeOpts = { timeoutMs: forge.probeTimeoutMs, timers: forge.timers };
  const deps: EnterpriseDeps = {
    kv: forgeKvsAdapter(forge.kvs, forge.beginsWith),
    clock: forge.clock ?? { nowMs: () => Date.now() },
    sealer: () => createInvocationSealer(provider),
    license: requestContextLicenseSource,
    permissions: {
      administrator: () => createRequestScopedProbe({ context: {} }, transport, probeOpts).administrator(),   // no request: no verified user, never calls the transport
      forRequest: (request) => createRequestScopedProbe(request, transport, probeOpts),
    },
    actors,
    authorize: (capability, request, requirement) => runtimeAuthorize(deps)(capability, request, requirement),
    ...(forge.roleSlots ? { roleSlots: forge.roleSlots } : {}),
    ...(forge.licensing ? { licensing: { config: forge.licensing, ...(forge.loadLicenseObservation ? { loadObservation: forge.loadLicenseObservation } : {}) } } : {}),
    ...(forge.platformInvocationId ? { platformInvocationId: forge.platformInvocationId } : {}),
  };
  return deps;
}
