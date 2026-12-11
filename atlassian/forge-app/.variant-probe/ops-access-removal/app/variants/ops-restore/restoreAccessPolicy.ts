/**
 * VARIANT-ONLY restore-access safety policy provider (never imported from src/). A historical snapshot never proves present authorisation, so the policy that decides WHICH access objects (permission grants, role actors)
 * may be re-created is conservative and DEFAULT-DENY:
 *   default           allowedComponents = []  (only custom-field restores are possible; every grant / role-actor restore is refused by the engine as not allowed)
 *   owner widening    a Forge variable FT_RESTORE_ACCESS_POLICY_JSON = {"version":"...","allowedComponents":["C5_PERMISSION"|"C6_ROLE_ACTOR",...],"deniedPermissions":[...]}
 *   always denied     the administration permissions below are appended to deniedPermissions whatever the owner supplies
 * An absent, unparsable or malformed variable yields the default-deny policy (never a wider one). The snapshot trust policy is default-deny too: no trusted fingerprint = no snapshot verifies = no restore, until the owner
 * supplies FT_SNAPSHOT_POLICY_JSON = {"trustedFingerprints":[...],"keyHistory":[...]} (copied from the signing-key view); the environment is fixed to 'staging' because variant builds are non-production only.
 */
import type { RestoreAccessPolicy } from '../../src/domain/enterprise/writes/restoreAccessSafety';
import type { SnapshotPolicy } from '../../src/domain/enterprise/writes/snapshotProvenance';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';

export const POLICY_ENV = 'FT_RESTORE_ACCESS_POLICY_JSON' as const;
export const SNAPSHOT_POLICY_ENV = 'FT_SNAPSHOT_POLICY_JSON' as const;
export const ALWAYS_DENIED_PERMISSIONS: readonly string[] = Object.freeze(['ADMINISTER', 'SYSTEM_ADMIN', 'ADMINISTER_PROJECTS']);
export const DEFAULT_DENY_POLICY: RestoreAccessPolicy = Object.freeze({ version: 'default-deny-1', allowedComponents: Object.freeze([]) as readonly never[], deniedPermissions: ALWAYS_DENIED_PERMISSIONS });
const COMPONENTS = ['C5_PERMISSION', 'C6_ROLE_ACTOR'] as const;
type Env = Readonly<Record<string, string | undefined>>;
const parse = (raw: string | undefined): unknown => { if (raw === undefined || raw === '' || raw.length > 8000) return undefined; try { return JSON.parse(raw); } catch { return undefined; } };

/** Pure: the policy in force for an environment. Anything not exactly well-formed gives the default-deny policy. */
export function resolveRestoreAccessPolicy(env: Env): RestoreAccessPolicy {
  const p = parse(env[POLICY_ENV]) as Partial<RestoreAccessPolicy> | undefined;
  if (!p || typeof p !== 'object' || typeof p.version !== 'string' || p.version.length === 0 || p.version.length > 64 || !Array.isArray(p.allowedComponents) || !Array.isArray(p.deniedPermissions)) return DEFAULT_DENY_POLICY;
  if (!p.allowedComponents.every((c) => (COMPONENTS as readonly string[]).includes(c as string)) || !p.deniedPermissions.every((x) => typeof x === 'string' && x.length > 0 && x.length < 80) || p.deniedPermissions.length > 200) return DEFAULT_DENY_POLICY;
  return Object.freeze({ version: p.version, allowedComponents: [...new Set(p.allowedComponents)] as RestoreAccessPolicy['allowedComponents'], deniedPermissions: [...new Set([...p.deniedPermissions, ...ALWAYS_DENIED_PERMISSIONS])] });
}
/** The provider handed to the restore adapter (`readPolicy`). It reads the environment at call time and cannot fail open. */
export const restoreAccessPolicyProvider = (env: () => Env) => async (): Promise<PortOutcome<RestoreAccessPolicy>> => ({ status: 'OK', value: resolveRestoreAccessPolicy(env()) });

/** Pure: the snapshot trust policy. Default-deny = no trusted fingerprint. The engine still verifies every signature against these; a bad entry can only refuse, never allow. */
export function resolveSnapshotPolicy(env: Env): SnapshotPolicy {
  const p = parse(env[SNAPSHOT_POLICY_ENV]) as { trustedFingerprints?: unknown; keyHistory?: unknown } | undefined;
  const none: SnapshotPolicy = { trustedFingerprints: [], keyHistory: [], environment: 'staging' };
  if (!p || typeof p !== 'object' || !Array.isArray(p.trustedFingerprints) || !Array.isArray(p.keyHistory)) return none;
  if (p.trustedFingerprints.length > 20 || p.keyHistory.length > 50 || !p.trustedFingerprints.every((f) => typeof f === 'string' && f.length > 0 && f.length < 200) || !p.keyHistory.every((k) => k && typeof k === 'object')) return none;
  return { trustedFingerprints: p.trustedFingerprints as string[], keyHistory: p.keyHistory as SnapshotPolicy['keyHistory'], environment: 'staging' };
}
