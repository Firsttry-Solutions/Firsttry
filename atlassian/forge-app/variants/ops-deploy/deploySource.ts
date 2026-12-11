/**
 * VARIANT-ONLY (never imported from src/): how a variant build tells the cross-environment deployment journey which SOURCE site it may take signed provenance from, and with which trust. Default-deny and fail closed:
 *   - no `FT_DEPLOY_SOURCE_TENANT` (the source installation's tenant id, exactly as its snapshots were signed for) or an invalid one: NO source view; the engine then refuses every plan (SOURCE_VIEW_UNAVAILABLE);
 *   - no `FT_DEPLOY_SOURCE_POLICY_JSON` (the SOURCE site's trusted signing fingerprints and key history, copied from its signing-key view): no trusted fingerprint, so no snapshot verifies;
 *   - the environment is fixed to 'staging' because variant builds are non-production only; the engine still verifies every signature, tenant and environment binding, digest and age.
 * A source view is READ-ONLY (a snapshot store reader); nothing here sends a request to the source site. How a signed snapshot of another site reaches this installation's store is NOT built here: that import path
 * (and the production signing key / trust source behind it) is an owner decision recorded in the deferred owner register, so until it exists every proposal is refused rather than guessed.
 */
import type { SnapshotPolicy, SnapshotStorePort } from '../../src/domain/enterprise/writes/snapshotProvenance';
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
