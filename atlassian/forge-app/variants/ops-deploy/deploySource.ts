/**
 * VARIANT-ONLY (never imported from src/): how a variant build tells the cross-environment deployment journey which SOURCE site it may take signed provenance from, and with which trust. Default-deny and fail closed:
 *   - no `FT_DEPLOY_SOURCE_TENANT` (the source installation's tenant id, exactly as its snapshots were signed for) or an invalid one: NO source view; the engine then refuses every plan (SOURCE_VIEW_UNAVAILABLE);
 *   - no `FT_DEPLOY_SOURCE_POLICY_JSON` (the SOURCE site's trusted signing fingerprints and key history, copied from its signing-key view): no trusted fingerprint, so no snapshot verifies;
 *   - the environment is fixed to 'staging' because variant builds are non-production only; the engine still verifies every signature, tenant and environment binding, digest and age.
 * A source view is READ-ONLY (the IMPORTED-SOURCE store reader); nothing here sends a request to the source site. The signed snapshot of the source site reaches this installation only through the administrator-only import
 * (ft_opsDeployImport_v1: size-bounded, schema-validated, verified against THIS owner configuration, stored in its own IMPORTED_SOURCE family, expiring, revocable, never restorable here). Without an import there is no
 * source snapshot, so every proposal is refused rather than guessed. The production signing key and trust source behind it stay an owner decision recorded in the deferred owner register: nothing here ships or activates one.
 */
import type { SnapshotPolicy, SnapshotStorePort } from '../../src/domain/enterprise/writes/snapshotProvenance';
import type { ImportConfig } from '../../src/domain/enterprise/writes/importedSource';
import type { TargetChangeSource } from '../../src/domain/enterprise/writes/targetChange';
import { resolveSnapshotPolicy, SNAPSHOT_POLICY_ENV } from '../ops-restore/restoreAccessPolicy';

export const DEPLOY_SOURCE_TENANT_ENV = 'FT_DEPLOY_SOURCE_TENANT' as const;
export const DEPLOY_SOURCE_POLICY_ENV = 'FT_DEPLOY_SOURCE_POLICY_JSON' as const;
type Env = Readonly<Record<string, string | undefined>>;
const TENANT = /^[A-Za-z0-9:_.\-]{3,100}$/;

/** Pure: the source trust policy for an environment (default-deny). */
export const resolveDeploySourcePolicy = (env: Env): SnapshotPolicy => resolveSnapshotPolicy({ [SNAPSHOT_POLICY_ENV]: env[DEPLOY_SOURCE_POLICY_ENV] });
/** Pure: the source view for an environment, or undefined (no source, fail closed). `snapshots` is the read side of this installation's signed-snapshot store. */
export function resolveDeploySource(env: Env, snapshots: SnapshotStorePort): TargetChangeSource | undefined {
  const t = env[DEPLOY_SOURCE_TENANT_ENV]; if (typeof t !== 'string' || !TENANT.test(t)) return undefined;
  return { tenantId: t, snapshots, snapshotPolicy: resolveDeploySourcePolicy(env) };
}

/** Pure: the owner's import configuration (source tenant and trust policy), or undefined (default-deny: every import is refused). */
export function resolveDeployImportConfig(env: Env): ImportConfig | undefined {
  const t = env[DEPLOY_SOURCE_TENANT_ENV]; if (typeof t !== 'string' || !TENANT.test(t)) return undefined;
  const policy = resolveDeploySourcePolicy(env); return policy.trustedFingerprints.length > 0 ? { sourceTenantId: t, policy } : undefined;
}
