/**
 * The ONLY file of the enterprise infra layer that imports Forge (and the Node runtime primitives). It hands the real `kvs`, `WhereConditions.beginsWith`, the
 * as-user Jira permission request, the random source, the timeout port and the environment to `createForgeEnterpriseDeps`. Importing this file has no side effect
 * beyond the imports; nothing is called until the deps provider is evaluated, which the registry does only when at least one enterprise module is registered.
 */
import api from '@forge/api';
import { forgeAlertSecretPort } from './alertSecrets';
import { kvs, WhereConditions, MetadataField, Filter, FilterConditions } from '@forge/kvs';
import { buildEnterpriseRuntime } from './deletionWiring';
import { fencedKvs } from './deletionFence';
import { createForgeGovernanceStore } from './governanceStore';
import { createInstallSecretProvider, forgeSecretPort } from './installSecret';
import { createEntityRoleStore } from './roleAssignmentStore';
import { createEntityConsentStore } from './identityConsentStore';
import { createEntityAuditRetentionStore } from './auditRetentionStore';
import { createEntityAuditorStore } from './auditorGrantStore';
import { createEntityKeyHistoryStore } from './keyHistoryStore';
import { EntityStore } from './entityStore';
import { randomBytes } from 'crypto';
import { lazy, type ForgePorts } from './deps';
import { forgeRequestAtlassian, forgeAppContextView } from './licenceForge';
import { listLiveChainEntries } from '../../governance/hashChain';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag (same pattern as security/requireJiraAdmin.ts)
const { route } = require('@forge/api') as typeof import('@forge/api');

export function forgePorts(): ForgePorts {
  return {
    kvs,
    kvStore: lazy(() => buildEnterpriseRuntime({ kvs: fencedKvs(kvs), WhereConditions, MetadataField, Filter, FilterConditions } as any).kv),
    governance: lazy(() => createForgeGovernanceStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any })),
    roleStore: lazy(() => createEntityRoleStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }))),
    identityConsent: lazy(() => createEntityConsentStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }))),
    auditRetention: lazy(() => createEntityAuditRetentionStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }))),
    evidenceRetention: lazy(() => (require('./evidenceRetentionForge') as typeof import('./evidenceRetentionForge')).forgeEvidenceRetentionStore()),
    aroundInvocation: (fn) => (require('./evidenceRetentionForge') as typeof import('./evidenceRetentionForge')).withEnforcedEvidenceRetention(fn),
    auditorStore: lazy(() => createEntityAuditorStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }))),
    keyHistory: lazy(() => createEntityKeyHistoryStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }))),
    installActorSecret: createInstallSecretProvider(forgeSecretPort(fencedKvs(kvs) as any), { bytes: (length: number) => Uint8Array.from(randomBytes(length)) }),   // consulted only when the customer has given identity-persistence consent (default OFF) or the pilot flag is ON
    attributionSecrets: forgeSecretPort(fencedKvs(kvs) as any),
    alertSecrets: forgeAlertSecretPort(fencedKvs(kvs) as any),   // LMR-03: destination webhook URL in SECRET storage only (written only when ENTERPRISE_ALERT_EGRESS is ON)
    chainEntries: (nowMs: number) => listLiveChainEntries(nowMs),   // R76H: the chain segment of the signed owner pack (read only)
    beginsWith: (prefix: string) => WhereConditions.beginsWith(prefix),
    requestMyPermissionsAsUser: () => (api as any).asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } }),
    random: { bytes: (length: number) => Uint8Array.from(randomBytes(length)) },
    timers: { start: (ms: number, onTimeout: () => void) => { const h = setTimeout(onTimeout, ms); return () => clearTimeout(h); } },
    licenceRequest: forgeRequestAtlassian,   // R76f: reached only in a licensing-enabled build with no context licence (licenceEvidence.ts)
    licenceAppContext: forgeAppContextView,   // R77: getAppContext() licence source, precedence (2)
    env: process.env,
  };
}
