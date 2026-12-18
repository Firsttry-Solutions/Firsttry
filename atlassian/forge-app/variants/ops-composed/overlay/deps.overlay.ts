/**
 * VARIANT OVERLAY (ops-composed). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies, side by side, deps.writeCreateTask (task creation, flag ENTERPRISE_WRITE_CREATE_TASK, reduced-scope adapter), deps.writeRestore (restore of trashed custom fields, flag ENTERPRISE_WRITE_RESTORE_FIELD, the origin of the compensation record), deps.opsJourney (configuration cleanup), deps.opsRestore, deps.opsAccess
 * (access removal), deps.opsDeploy and deps.opsDeployImport (cross-environment deploy) by calling the EXISTING factories through variants/ops-composed/compose.ts: one change store and one kill switch PER capability.
 * deps.opsRecert (recertification, own kill switch) is wired through variants/ops-recert; alerting delivery is deliberately NOT wired. Each write additionally needs its own flag (ENTERPRISE_WRITE_TRASH_FIELD / _RESTORE_FIELD / _CONFIG_RESTORE / _ACCESS_REMOVAL / _TARGET_CHANGE; default OFF), its own switch
 * turned ON by an administrator, the manifest scopes of the composed manifest and the journey's own approval, dry run, typed confirmation and read-back.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { forgeAsUserTransport } from '../../../variants/write-config-restore/forgeTransport';
import { forgeRemovalTransport } from '../../../variants/write-access-removal/forgeRemovalTransport';
import { forgeExtendedReadPort } from './extendedForgePort';
import { forgeTaskWritePort } from '../../../variants/write-create-task/forgeTaskPort';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  return { ...base, ...composeOpsWiring({ kv: base.kv, env: () => (base.flagEnv ? base.flagEnv() : {}), transport: forgeAsUserTransport(), removalTransport: forgeRemovalTransport(), nowMs: Date.now, taskPort: () => forgeTaskWritePort(), snapshotReadPort: () => forgeExtendedReadPort(), ...((forge.signingSecrets ?? forge.attributionSecrets) ? { snapshotSigning: { secrets: (forge.signingSecrets ?? forge.attributionSecrets)!, random: forge.random } } : {}) }) };
}
