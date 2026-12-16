/**
 * R77 scheduled protection, Forge side (NON-PRODUCTION variant; never imported from src/ except through the overlay patch of src/enterprise/scheduled.ts).
 *  - forgeAppReadPort: READ-ONLY GETs as the APP (`api.asApp()`), because the scheduled trigger has no administrator identity (the interactive port uses asUser). Same path allowlist as the interactive extended port; no body, no method but GET.
 *  - scheduledBackupPortFor: the pump port of step K.scheduledBackup. The pump reaches it only after its own PAID gate, which admits LICENSED/TRIAL only (STALE or missing evidence is UNKNOWN there and never admitted), so the tick receives that
 *    entitlement; the tick still requires the default-OFF collector flag, the signing environment and a standing authorisation, and fails (never reports protection) when no signer is approved. Transports of the other capabilities are refusing stubs.
 */
import api from '@forge/api';
import type { HttpResponseLike } from '../../src/domain/enterprise/collection/quotaGovernor';
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import type { AuditPort } from '../../src/domain/enterprise/auditEvent';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';
import type { RandomPort } from '../../src/infra/enterprise/sealer';
import { appContextEvidence } from '../../src/domain/enterprise/licenceFreshness';
import { pathAllowed } from '../../src/infra/enterprise/extendedForgePort';
import { composeScheduledBackupPort } from './compose';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
export function forgeAppReadPort(): { get(path: string): Promise<HttpResponseLike> } {
  return { get: async (path: string) => { if (!pathAllowed(path)) throw new Error('EXTENDED_PATH_NOT_ALLOWED'); return (api as any).asApp().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } }); } };
}
const refusing = { request: async () => { throw new Error('NOT_AVAILABLE_TO_THE_SCHEDULED_BACKUP'); } };

export function scheduledBackupPortFor(i: { readonly kv: KvStore; readonly env: () => Record<string, string | undefined>; readonly nowMs: () => number; readonly tenantId: string | null; readonly audit: AuditPort; readonly secrets: SecretPort; readonly random: RandomPort; readonly entitlement: string }) {
  if (i.tenantId === null || (i.entitlement !== 'LICENSED' && i.entitlement !== 'TRIAL')) return undefined;
  return composeScheduledBackupPort({ kv: i.kv, env: i.env, transport: refusing as never, removalTransport: refusing as never, nowMs: i.nowMs, snapshotReadPort: () => forgeAppReadPort(), snapshotSigning: { secrets: i.secrets, random: i.random } },
    { tenantId: i.tenantId, audit: i.audit, licence: () => ({ evidence: appContextEvidence(undefined, i.nowMs()), entitlement: { state: i.entitlement, reason: 'PUMP_PAID_GATE' } }) });
}
