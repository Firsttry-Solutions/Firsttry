/**
 * COMPOSED enterprise variant wiring (NON-PRODUCTION, never imported from src/). Wires the EXISTING capability factories side by side over ONE enterprise KV: configuration cleanup (deps.opsJourney), restore (deps.opsRestore), restore of trashed custom fields (deps.writeRestore, the origin of the compensation record), task creation (deps.writeCreateTask, only when the overlay supplies the port), 
 * licence review (deps.opsLicence, read-only, flag ENTERPRISE_OPS_LICENCE), access removal (deps.opsAccess) and cross-environment deploy (deps.opsDeploy + deps.opsDeployImport). No domain logic lives here; it only chooses which existing factory feeds which slot and keeps the capabilities apart:
 *   - EACH capability has its OWN change store (the existing schema-bound store, its own record schema) and its OWN kill switch chain (scope = the capability name): enabling one capability can never switch another on;
 *   - each adapter reads ITS OWN switch before every write, so a closed switch closes only that capability;
 *   - every capability still needs its own deployment flag (ENTERPRISE_WRITE_*; default OFF), the second-administrator approval, the dry run, the typed confirmation and the read-back of the journey it feeds;
 *   - deps.opsRecert (access recertification) comes from the EXISTING variants/ops-recert factory (composeRecertWiring): its OWN kill switch (scope RECERT_REVOKE) and the ACCESS_REMOVAL engine, so it needs the access-removal flag but its own switch;
 *   - external alerting egress is NOT part of this composition.
 * The two transports are injected: the staged overlay passes the Forge as-user transports; tests pass a synthetic site.
 */
import type { EnterpriseDeps } from '../../src/resolvers/enterprise/registry';
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import { createKvWriteSwitch } from '../../src/infra/enterprise/writeChangeStore';
import { createKvConfigSnapshotStore, configSnapshotStoreEnabled } from '../../src/infra/enterprise/configSnapshotStore';
import { createKvImportedSourceStore } from '../../src/infra/enterprise/importedSourceStore';
import { WRITE_CAPABILITY_CONFIG_RESTORE } from '../../src/domain/enterprise/writes/configRestore';
import { WRITE_CAPABILITY_ACCESS_REMOVAL } from '../../src/domain/enterprise/writes/accessRemoval';
import { WRITE_CAPABILITY_TARGET_CHANGE } from '../../src/domain/enterprise/writes/targetChange';
import type { ChangeRecord as RestoreFieldRecord } from '../../src/domain/enterprise/writes/restoreField';
import type { TaskRecord, TaskWritePort } from '../../src/domain/enterprise/writes/createTask';
import type { ChangeRecord as TrashRecord } from '../../src/domain/enterprise/writes/trashField';
import type { ChangeRecord } from '../../src/domain/enterprise/writes/governedWriteEngine';
import { createKvSchemaChangeStore } from '../common/kvChangeStore';
import { createJourneyPort } from '../ops-journey/jiraJourneyPort';
import { createJiraConfigRestoreAdapter, type JiraTransport } from '../write-config-restore/jiraConfigRestorePort';
import { createJiraAccessRemovalAdapter, type RemovalTransport } from '../write-access-removal/jiraAccessRemovalPort';
import { restoreAccessPolicyProvider, resolveSnapshotPolicy } from '../ops-restore/restoreAccessPolicy';
import { resolveDeploySource, resolveDeployImportConfig } from '../ops-deploy/deploySource';
import { composeRecertWiring } from '../ops-recert/recert';
import { opsLicenceWiringFor } from '../ops-licence/opsLicenceFlag';
import type { RunSource } from '../../src/infra/enterprise/opintelRecert';
import type { SnapshotReadPort } from '../../src/infra/enterprise/snapshotJiraSource';
import { createSnapshotSignerProvider } from '../../src/infra/enterprise/snapshotSignerProvider';
import { runScheduledBackupTick, scheduledBackupStepBody } from '../../src/infra/enterprise/scheduledBackup';
import { createLiveFieldsSource } from '../../src/infra/enterprise/liveFieldsSource';
import { signerOf } from '../../src/resolvers/enterprise/modules/configSnapshots';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';
import type { RandomPort } from '../../src/infra/enterprise/sealer';
import type { SnapshotTrust } from '../../src/resolvers/enterprise/modules/configSnapshots';

/** Switch scopes: one independent kill switch per capability. */
export const SWITCH_SCOPES = Object.freeze({ cleanup: 'TRASH_FIELD', restoreField: 'RESTORE_FIELD', createTask: 'CREATE_TASK', restore: 'CONFIG_RESTORE', access: 'ACCESS_REMOVAL', deploy: 'TARGET_CHANGE' } as const);
export interface ComposeInput { readonly kv: KvStore; readonly env: () => Record<string, string | undefined>; readonly transport: JiraTransport; readonly removalTransport: RemovalTransport; readonly nowMs: () => number; /** The create-task Jira port (WC-C1, the reduced-scope write-create-task-min variant). Supplied by the staged overlay; absent = the slot is not wired and every ft_writeCreateTask key answers not-wired. */ readonly snapshotReadPort?: () => SnapshotReadPort; /** Snapshot trust configuration (policy + signer). Absent = NONE: every snapshot is UNSIGNED_COMPARISON_ONLY and nothing is RESTORABLE (production injects none; owner decision). */ readonly snapshotTrust?: () => SnapshotTrust; /** Secret storage + random source for the snapshot signer provider (the existing per-installation key store). Absent = no provider = unsigned. */ readonly snapshotSigning?: { readonly secrets: SecretPort; readonly random: RandomPort }; readonly taskPort?: () => TaskWritePort; /** Test seam of the recertification data source (the committed deep run); the staged overlay leaves it absent (the shipped source). */ readonly runSource?: RunSource }
export type ComposedSlots = Pick<EnterpriseDeps, 'writeRestore' | 'writeCreateTask' | 'opsJourney' | 'opsRestore' | 'opsAccess' | 'opsDeploy' | 'opsDeployImport' | 'opsRecert' | 'opsLicence' | 'opsBackup'>;

export function composeOpsWiring(i: ComposeInput): ComposedSlots {
  const { kv, env, nowMs } = i;
  const swCleanup = createKvWriteSwitch(kv, SWITCH_SCOPES.cleanup), swRestore = createKvWriteSwitch(kv, SWITCH_SCOPES.restore), swAccess = createKvWriteSwitch(kv, SWITCH_SCOPES.access), swDeploy = createKvWriteSwitch(kv, SWITCH_SCOPES.deploy);
  const cleanupStore = createKvSchemaChangeStore<TrashRecord>(kv, 'ft.writeChange.trashField@1');
  // The restore-FIELD workflow (WRITE C2) has its own schema-bound store and kill switch; the clean-up gets only a READ-ONLY view of it for the compensation link (the clean-up store never accepts another schema).
  const swRestoreField = createKvWriteSwitch(kv, SWITCH_SCOPES.restoreField);
  const restoreFieldStore = createKvSchemaChangeStore<RestoreFieldRecord>(kv, 'ft.writeChange.restoreField@1');
  const restoreRecords = { get: (scope: string, id: string) => restoreFieldStore.get(scope, id) };
  // Create-task (WC-C1): its own schema-bound store and its own kill switch (scope CREATE_TASK); flag ENTERPRISE_WRITE_CREATE_TASK (default OFF) is checked by the workflow. Wired only when the overlay supplies the port.
  const swTask = createKvWriteSwitch(kv, SWITCH_SCOPES.createTask); const taskStore = createKvSchemaChangeStore<TaskRecord>(kv, 'ft.writeChange.createTask@1'); const taskPort = i.taskPort;
  const restoreStore = createKvSchemaChangeStore<ChangeRecord>(kv, `ft.writeChange.${WRITE_CAPABILITY_CONFIG_RESTORE}@1`);
  const accessStore = createKvSchemaChangeStore<ChangeRecord>(kv, `ft.writeChange.${WRITE_CAPABILITY_ACCESS_REMOVAL}@1`);
  const deployStore = createKvSchemaChangeStore<ChangeRecord>(kv, `ft.writeChange.${WRITE_CAPABILITY_TARGET_CHANGE}@1`);
  const imports = createKvImportedSourceStore(kv, nowMs);
  const wiring = <R extends { readonly proposer?: unknown }>(store: { get(scope: string, id: string): Promise<{ record: R } | null> }, sw: { enabled(): Promise<boolean>; set(on: boolean, at: number): Promise<boolean> }) => ({
    killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, nowMs()), proposerOf: async (id: string) => ((await store.get('', id))?.record.proposer ?? null) as { readonly kind: string; readonly ref?: string } | null,
  });
  // ONE snapshot trust source for both halves (backup collects/verifies, restore verifies again before it plans). The injected test seam wins; otherwise the owner-supplied FT_SNAPSHOT_POLICY_JSON; with neither, NO trust policy exists (backup: comparison-only, TRUST_SOURCE_NOT_CONFIGURED) and the restore side gets the default-deny policy (no trusted fingerprint, nothing verifies). The policy is never widened here.
  const envPolicy = () => { const p = resolveSnapshotPolicy(env()); return p.trustedFingerprints.length > 0 ? p : null; };
  const signerProvider = i.snapshotSigning ? createSnapshotSignerProvider({ secrets: i.snapshotSigning.secrets, random: i.snapshotSigning.random, env, policy: () => snapshotTrustBase().policy }) : undefined;
  const snapshotTrustBase = (): SnapshotTrust => { const t = i.snapshotTrust?.(); return t ? { ...t, policy: t.policy ?? envPolicy() } : { policy: envPolicy() }; };
  const snapshotTrust = (): SnapshotTrust => { const t = snapshotTrustBase(); return signerProvider && !t.signer && !t.signerProvider ? { ...t, signerProvider } : t; };
  const restorePolicy = () => snapshotTrust().policy ?? resolveSnapshotPolicy(env());
  const restoreAdapter = (sw: { enabled(): Promise<boolean> }) => createJiraConfigRestoreAdapter({ transport: i.transport, nowMs, allowWrites: () => sw.enabled(), readPolicy: restoreAccessPolicyProvider(env) });
  return {
    writeRestore: { store: restoreFieldStore, port: () => restoreAdapter(swRestoreField).fields, ...wiring(restoreFieldStore, swRestoreField) },
    ...(taskPort ? { writeCreateTask: { store: taskStore, port: taskPort, ...wiring(taskStore, swTask) } } : {}),
    opsJourney: { restoreRecords, store: cleanupStore, port: () => createJourneyPort({ transport: i.transport, nowMs, allowWrites: () => swCleanup.enabled() }), killSwitchAllows: () => swCleanup.enabled(), setSwitch: (on: boolean) => swCleanup.set(on, nowMs()), proposerOf: async (id: string) => (await cleanupStore.get('', id))?.record.proposer ?? null },
    opsRestore: { store: restoreStore, port: () => { const a = restoreAdapter(swRestore); return { fields: a.fields, permissions: a.permissions, roles: a.roles, access: a.access, snapshots: createKvConfigSnapshotStore(kv, configSnapshotStoreEnabled(env()), nowMs), snapshotPolicy: restorePolicy() }; }, ...wiring(restoreStore, swRestore) },
    opsAccess: { store: accessStore, port: () => { const a = createJiraAccessRemovalAdapter({ transport: i.removalTransport, nowMs, allowWrites: () => swAccess.enabled() }); return { permissions: a.permissions, roles: a.roles, scheme: a.scheme, access: a.access }; }, ...wiring(accessStore, swAccess) },
    opsDeploy: { store: deployStore, port: () => { const a = restoreAdapter(swDeploy); const source = resolveDeploySource(env(), imports); return { permissions: a.permissions, roles: a.roles, access: a.access, ...(source ? { source } : {}) }; }, ...wiring(deployStore, swDeploy) },
    opsDeployImport: { store: imports, config: () => resolveDeployImportConfig(env()) },
    // Backup and recovery entry (R77 OPS-BACKUP): coverage, fresh snapshot, differences and DRIFT_RESTORE recommendations over the EXISTING collector/verifier/restore journey. Wired only when the overlay supplies the read port; each key is also gated by
    // ENTERPRISE_SNAPSHOT_COLLECTOR (default OFF). Without a trust configuration snapshots are comparison-only; the restore itself is the opsRestore journey above (own flag, switch, approval).
    ...(i.snapshotReadPort ? { opsBackup: { readPort: i.snapshotReadPort, trust: snapshotTrust, presence: () => { const a = restoreAdapter(swRestore); return { fields: a.fields, permissions: a.permissions, roles: a.roles }; } } } : {}),
    // Licence review (R77): measured inactive-account report + review-only queue over stored collections; default OFF behind ENTERPRISE_OPS_LICENCE (exactly 'true'); no scope, no write, no saving claimed.
    ...(opsLicenceWiringFor(env()) ? { opsLicence: opsLicenceWiringFor(env()) } : {}),
    ...composeRecertWiring({ kv, removalTransport: i.removalTransport, nowMs, ...(i.runSource ? { runSource: i.runSource } : {}) }),
  } as unknown as ComposedSlots;
}

/**
 * R77 scheduled protection: the pump port for step K.scheduledBackup, assembled from the SAME trust source and read port as the interactive backup entry (no second trust configuration, no second collector).
 * The staged overlay supplies the tenant, the audit port and the trigger's own FRESH licence read (never an administrator's session); the signer comes only from the existing signer provider, so without an approved
 * signing environment the tick records a failure (an unsigned snapshot is never counted as protection). Returns undefined (step not run) when the read port is absent. Not wired into any manifest; production unchanged.
 */
export function composeScheduledBackupPort(i: ComposeInput, ctx: { readonly tenantId: string; readonly audit: import('../../src/domain/enterprise/auditEvent').AuditPort; readonly licence: () => import('../../src/infra/enterprise/scheduledBackup').TickDeps['licence'] }): (() => Promise<string | { readonly skip: string }>) | undefined {
  if (!i.snapshotReadPort) return undefined;
  const readPort = i.snapshotReadPort; const w = composeOpsWiring(i);
  return () => scheduledBackupStepBody(async () => {
    const t = w.opsBackup?.trust({} as never); const signer = t ? await signerOf(t) : undefined;   // the trust source ignores the call (no administrator in a scheduled tick)
    return runScheduledBackupTick({ kv: i.kv, nowMs: i.nowMs, tenantId: ctx.tenantId, env: i.env(), audit: ctx.audit, licence: ctx.licence(), readPort, ...(signer ? { signer } : {}), liveSources: (d) => [createLiveFieldsSource({ port: readPort, nowMs: i.nowMs, deadlineMs: d })] });
  });
}
