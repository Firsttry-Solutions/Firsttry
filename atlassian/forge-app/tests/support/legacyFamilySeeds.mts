/** R77: seeds EVERY legacy storage family by calling the REAL writer function of that family (no hand-written keys), so the key shape and content under test are what the shipped code stores. */
import { legacyFamilyOfKey, LEGACY_FAMILY_IDS } from '../../src/infra/legacyStorageFamilies';
import { putStatusSnapshot, createNoSchedulerSnapshot } from '../../src/status/statusStorage';
import { storeSnapshotRecord } from '../../src/core/audit_snapshot/storage';
import { getOrCreateInstallationId } from '../../src/enterprise/installation';
import { loadOrInitLedger, updateLedger, appendLedgerBlock_v1 } from '../../src/backbone/ledger';
import { recordWindowVerify } from '../../src/enterprise/verifyAudit';
import { logGovernanceAction } from '../../src/governance/actionLog';
import { acknowledgeDrift, EclDriftAckReasonCode } from '../../src/governance/driftAck';
import { setBaseline } from '../../src/governance/baselineVersion';
import { appendAttestation } from '../../src/review/attestationLedger';
import { setJobStatus, setJobMeta } from '../../src/jobs/v565/jobStatus';
import { appendChanges, updateSchedulerState, updateMetricsSnapshot } from '../../src/phase4/timeline';
import { SnapshotStorage, SnapshotRunStorage } from '../../src/phase6/snapshot_storage';
import { createSnapshotLock } from '../../src/phase6/distributed_lock';
import { kvs } from '@forge/kvs';
import { collectSnapshotCore } from '../../src/status/collectSnapshotCore';

export const SEED_TENANT = 'cloud-store-1';
export const SEED_CONTEXT = { cloudId: SEED_TENANT, installationId: 'inst-store-1' };
/** Calls every legacy writer once. Returns the writer names that threw (a seed that cannot run is reported, never skipped silently). */
export async function seedAllLegacyFamilies(): Promise<string[]> {
  const failed: string[] = [];
  const run = async (name: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); } };
  const T = 'tenant-key-1', now = '2026-12-01T00:00:00.000Z';
  await run('putStatusSnapshot', () => putStatusSnapshot(createNoSchedulerSnapshot(T)));
  await run('storeSnapshotRecord', () => storeSnapshotRecord(SEED_TENANT, { snapshotId: 'aaaaaaaaaaaaaaaa', generatedAtISO: now, jsonSha256: 'a'.repeat(64), jsonCanonicalText: '{}', appVersion: '3.0.0', environment: 'production' } as any));
  await run('getOrCreateInstallationId', () => getOrCreateInstallationId(T));
  await run('loadOrInitLedger', async () => { await loadOrInitLedger('abc1234'); await updateLedger((l) => ({ ...l, build_sha_last_seen_ui: 'ui1' })); });
  await run('appendLedgerBlock_v1', () => appendLedgerBlock_v1({ snapshot: { meta: { siteId: SEED_TENANT }, diff: { totalChanges: 1 }, metrics: { riskScore: 2 } }, snapshotHash: 'h'.repeat(64), blockType: 'SNAPSHOT' }));
  await run('recordWindowVerify', () => recordWindowVerify(T, now, 'OK_VERIFIED'));
  await run('logGovernanceAction', () => logGovernanceAction('view_dashboard' as any, 'owner' as any, { note: 'seed' }));
  await run('acknowledgeDrift', () => acknowledgeDrift('drift-1', null, Object.values(EclDriftAckReasonCode)[0], 'owner' as any));
  await run('setBaseline', () => setBaseline({ snapshotHash: 'a'.repeat(64), sealHash: 'b'.repeat(64), sealedUtc: now, setUtc: now, schemaVersion: '1', ruleSetVersion: '1', isSealed: true }));
  await run('appendAttestation', () => appendAttestation({ attestationId: 'att-1', attestedBy: 'person-account-id', attestedUtc: now, scope: 'all', snapshotHash: 'c'.repeat(64), notes: 'free text note' }));
  await run('setJobStatus', async () => { await setJobStatus('job-1', 'NEW' as any); await setJobMeta({ schemaVersion: 1, jobId: 'job-1', executionContext: 'x', trigger: 'y', createdAtUtc: now } as any); });
  await run('phase4 timeline', async () => {
    await appendChanges(SEED_TENANT, [{ id: 'e1', detectedAt: now, changeType: 'JIRA_SETTING_CHANGED', settingKey: 'k', description: 'd', previousValue: 1, currentValue: 2, sourceMetric: 'm', recordedAt: now } as any]);
    await updateSchedulerState(SEED_TENANT, { success: true, changesDetected: 1, events: [], executedAt: now } as any);
    await updateMetricsSnapshot(SEED_TENANT, { a: 1 });
  });
  await run('phase6 storage', async () => {
    await new SnapshotRunStorage(SEED_TENANT, SEED_TENANT).createRun({ tenant_id: SEED_TENANT, cloud_id: SEED_TENANT, run_id: 'run-1' } as any);
    await new SnapshotStorage(SEED_TENANT, SEED_TENANT).createSnapshot({ tenant_id: SEED_TENANT, cloud_id: SEED_TENANT, snapshot_id: 'snap-1', snapshot_type: 'daily', payload: { projects: [{ name: 'Customer project' }] } } as any);
    await createSnapshotLock(SEED_TENANT, 'daily' as any, '2026-12-01').acquire();
  });
  // refreshNow's real collection core (the writer of the COLLECTION_SNAPSHOTS family; the historical slash keys of 3.0.0 are seeded only by the tests that model them).
  await run('collectSnapshotCore (refreshNow)', () => collectSnapshotCore({ cloudId: SEED_TENANT, installationId: 'inst-store-1' }, 'seed-ui-req'));
  // The legacy monitoring configuration: its writer (saveMonitoringConfig) is removed from the shipped runtime, so the records an earlier version stored are seeded directly.
  await run('legacy monitoring configuration', async () => {
    await kvs.set('phase2.config.webhooks', JSON.stringify({ allowedDomains: ['example.com'], webhooks: { slackWebhookUrl: 'https://hooks.example.test/seed', genericWebhookUrl: '' } }));
    await kvs.set('phase2.config.allowedDomains', JSON.stringify(['example.com']));
  });
  return failed;
}
/** The legacy families that own at least one of the stored keys. */
export const familiesPresent = (keys: readonly string[]): string[] => LEGACY_FAMILY_IDS.filter((f) => keys.some((k) => legacyFamilyOfKey(k) === f));
export const keysOfLegacyFamilies = (keys: readonly string[]): string[] => keys.filter((k) => legacyFamilyOfKey(k) !== null);
