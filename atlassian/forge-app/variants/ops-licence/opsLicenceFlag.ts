/**
 * VARIANT-ONLY (never imported from src/): the default-OFF gate of the ops-licence variant. The licence-utilisation step (measured inactive-account report, review-only queue, independent review decision) is wired only
 * when the deployment flag ENTERPRISE_OPS_LICENCE is exactly 'true'. No manifest scope is added: the step reads stored collections only. Nothing here releases a seat, changes an account or claims a saving.
 */
import type { OpsLicenceWiring } from '../../src/resolvers/enterprise/modules/opsLicence';

export const OPS_LICENCE_FLAG = 'ENTERPRISE_OPS_LICENCE' as const;
export function opsLicenceWiringFor(env: Readonly<Record<string, string | undefined>>): OpsLicenceWiring | undefined {
  return env[OPS_LICENCE_FLAG] === 'true' ? { enabled: true } : undefined;
}
