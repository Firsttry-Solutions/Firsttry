/**
 * Composition of the Atlassian personal-data reporting (R76 PRIV4, CANDIDATE branch, DEFAULT OFF). No Forge import: the Forge `privacy.reportPersonalData` helper, the entity store, the secret port and the
 * clock are injected (src/infra/enterprise/forgePrivacyBinding.ts holds the single Forge import). `composeReporting` returns `undefined` unless ENTERPRISE_PRIVACY_REPORTING=ON, so with the flag OFF nothing in
 * the runtime changes: no register is read or written, no helper is called, no actor is registered.
 */
import { createAccountRegisterService, createEntityAccountRegisterStore, type AccountRegisterService } from './accountRegister';
import { createPrivacyHelperPort, privacyReportingEnabled, type PrivacyHelper } from './privacyReporting';
import { createActorService, identityFlagsFromEnv, type ActorService } from './actors';
import { createInstallSecretProvider, type SecretPort } from './installSecret';
import type { EntityStore } from './entityStore';
import type { PrivacyStepPorts } from './privacyMaintenanceStep';

export interface ReportingComposition {
  readonly service: AccountRegisterService;
  readonly actors: ActorService;
  readonly reporting: NonNullable<PrivacyStepPorts['reporting']>;
  /** Erasure hook: removes the register rows of the erased person (null = everyone). Returns the number removed, or null when the register could not be read / written (the erasure then reports an unresolved conflict, never success). */
  readonly erase: { eraseMatching(ref: string | null): Promise<number | null> };
}
export function composeReporting(a: { env: Readonly<Record<string, string | undefined>> | undefined; entities: EntityStore; clock: { nowMs(): number }; secrets: SecretPort; random: { bytes(n: number): Uint8Array }; helper: PrivacyHelper }): ReportingComposition | undefined {
  if (!privacyReportingEnabled(a.env)) return undefined;
  const service = createAccountRegisterService(createEntityAccountRegisterStore(a.entities), a.clock);
  const actors = createActorService({ flags: identityFlagsFromEnv(a.env ?? {}), installSecret: createInstallSecretProvider(a.secrets, a.random) });
  const pseudonymOf = async (accountId: string): Promise<string | null> => {
    const r = await actors.deriveForErasure(accountId);
    if (r.status === 'OK') return r.actor.kind === 'PSEUDONYM' ? r.actor.ref : '';
    return r.status === 'NO_SECRET' ? '' : null;   // no secret: no pseudonym of this account was ever stored, so it cannot match; any other failure is "unknown"
  };
  return {
    service, actors,
    reporting: { port: createPrivacyHelperPort(a.helper), register: service, actors, backoff: { get: () => service.retryNotBefore(), set: (ms) => service.setRetryNotBefore(ms) } },
    erase: { eraseMatching: (ref) => service.eraseMatching(ref, pseudonymOf) },
  };
}
