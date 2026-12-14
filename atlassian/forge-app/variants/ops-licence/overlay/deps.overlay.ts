/**
 * VARIANT OVERLAY (ops-licence). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsLicence` ONLY while the deployment flag ENTERPRISE_OPS_LICENCE is exactly
 * 'true' (default OFF: otherwise every ft_opsLicence key answers ENTERPRISE_ADAPTER_NOT_WIRED). The step reads stored collections only (existing read scopes); the queue and decision write only a review recommendation
 * through the control-engine store. No account is deactivated, no seat is released, no saving is claimed.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { opsLicenceWiringFor } from '../../../variants/ops-licence/opsLicenceFlag';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const w = opsLicenceWiringFor(base.flagEnv ? base.flagEnv() : {});
  return w ? { ...base, opsLicence: w } : base;
}
