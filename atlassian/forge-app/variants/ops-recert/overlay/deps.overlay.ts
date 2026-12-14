/**
 * VARIANT OVERLAY (ops-recert). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsRecert` only, through variants/ops-recert/recert.ts: the recertification
 * journey with a real data source over the stored decisions and observations, revoking THROUGH the ACCESS_REMOVAL engine with its OWN kill switch. Writes additionally need ENTERPRISE_WRITE_ACCESS_REMOVAL=true (default OFF),
 * the recert switch ON, the delete:permission:jira scope of this variant's manifest and the journey's approval by a second administrator, dry run, typed confirmation and read-back.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { composeRecertWiring } from '../../../variants/ops-recert/recert';
import { forgeRemovalTransport } from '../../../variants/write-access-removal/forgeRemovalTransport';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  return { ...base, ...composeRecertWiring({ kv: base.kv, removalTransport: forgeRemovalTransport(), nowMs: Date.now }) };
}
