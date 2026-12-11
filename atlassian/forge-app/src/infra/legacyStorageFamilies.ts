/**
 * HOTFIX r77-prod-3-0-0. The plain-KVS key spaces written by the pre-governance modules (status ledger, block ledger, trust snapshot, installation id, verify audit, governance action log,
 * drift acknowledgement, baseline, attestation ledger, v565 jobs, phase 4 timeline, phase 6 snapshots, status snapshots) and the first-snapshot metadata. Before this change the administrator
 * deletion (ft_deleteSnapshots_v1) did not enumerate them and still reported DELETED. One row per family is the single source for the deletion tool's listing prefixes, exact keys and tenant-first
 * prefixes. Facts were read from the writers named in `writer`; `writerLive` records whether a shipped handler calls the writer (a family whose writer has no shipped caller can still hold data written
 * by an earlier version, so it is deleted all the same).
 */
export type LegacyPattern = { readonly kind: 'PREFIX' | 'EXACT' | 'TENANT_PREFIX'; readonly value: string };
export interface LegacyFamily { readonly id: string; readonly patterns: readonly LegacyPattern[]; readonly writer: string; readonly writerLive: boolean }
const P = (value: string): LegacyPattern => ({ kind: 'PREFIX', value }), X = (value: string): LegacyPattern => ({ kind: 'EXACT', value }), T = (value: string): LegacyPattern => ({ kind: 'TENANT_PREFIX', value });

export const LEGACY_FAMILIES: readonly LegacyFamily[] = Object.freeze<LegacyFamily[]>([
  { id: 'STATUS_LEDGER', patterns: [X('ft:ledger:v1')], writer: 'backbone/ledger.ts loadOrInitLedger, updateLedger', writerLive: true },
  { id: 'BLOCK_LEDGER', patterns: [P('ft:ledger:v1:'), P('ft:lock:ledger:v1:')], writer: 'backbone/ledger.ts appendLedgerBlock_v1', writerLive: false },
  { id: 'AUDIT_SNAPSHOT', patterns: [P('audit_snapshot:')], writer: 'core/audit_snapshot/storage.ts storeSnapshotRecord (exportTrustSnapshot resolver, administrator only)', writerLive: true },
  { id: 'INSTALLATION_ID', patterns: [P('ft:lifecycle:v1:')], writer: 'enterprise/installation.ts getOrCreateInstallationId (sellability panels)', writerLive: true },
  { id: 'VERIFY_AUDIT', patterns: [P('ft:verify:v1:')], writer: 'enterprise/verifyAudit.ts recordWindowVerify, recordFullVerify', writerLive: false },
  { id: 'ECL_ACTION_LOG', patterns: [P('ecl.audit.actions.')], writer: 'governance/actionLog.ts logGovernanceAction', writerLive: false },
  { id: 'DRIFT_ACK', patterns: [P('ecl.drift.ack.')], writer: 'governance/driftAck.ts acknowledgeDrift', writerLive: false },
  { id: 'BASELINE', patterns: [X('FT_BASELINE_V1')], writer: 'governance/baselineVersion.ts setBaseline', writerLive: false },
  { id: 'ATTESTATION_LEDGER', patterns: [X('FT_ATTESTATION_LEDGER_V1')], writer: 'review/attestationLedger.ts appendAttestation, sealLedger', writerLive: false },
  { id: 'V565_JOBS', patterns: [P('ft:v565:')], writer: 'jobs/v565/jobStatus.ts, snapshotMasterEnqueueAdapter.ts (no shipped caller of enqueueSnapshotMaster)', writerLive: false },
  { id: 'PHASE4_TIMELINE', patterns: [P('phase4:'), P('phase2:metrics:')], writer: 'phase4/timeline.ts appendChanges, updateSchedulerState, updateMetricsSnapshot (scheduled/phase4_scheduler.ts, no shipped caller)', writerLive: false },
  { id: 'PHASE6_SNAPSHOTS', patterns: [T('phase6_'), P('snapshot_lock:')], writer: 'phase6/snapshot_storage.ts (snapshot, run and retention-policy storage classes); phase6/distributed_lock.ts', writerLive: false },
  { id: 'STATUS_SNAPSHOTS', patterns: [P('statusSnapshot:'), P('evidenceSnapshot:'), P('runLedger:')], writer: 'status/statusStorage.ts putStatusSnapshot (getStatusSnapshot resolver, any viewer); status/runLedger.ts (no shipped caller)', writerLive: true },
  { id: 'COLLECTION_SNAPSHOTS', patterns: [P('ft:collect:v1:')], writer: 'status/collectSnapshotCore.ts collectSnapshotCore (refreshNow resolver, administrator only); keys built by status/collectionKeys.ts. Production 3.0.0 wrote the same records under the slash keys t/<hash>/snapshots/..., which the documented key format does not allow: they are handled by the historical-key read probe in resolvers/ft_deleteSnapshots_v1.ts, never listed or deleted blindly', writerLive: true },
  { id: 'MONITORING_CONFIG', patterns: [X('phase2.config.webhooks'), X('phase2.config.allowedDomains')], writer: 'resolvers/phase2_config.ts saveMonitoringConfig (REMOVED from the shipped runtime in hotfix5; written by 3.0.0 and Hotfix4: administrator-entered allowed domains and Slack/generic webhook URLs, credential-bearing); phase2.config.allowedDomains is read by continuous-drift/detector.ts, which no manifest module loads', writerLive: false },
  { id: 'FIRST_SNAPSHOT_META', patterns: [P('snapshot:meta:')], writer: 'resolvers/ensureFirstSnapshot.ts', writerLive: true },
]);
export const LEGACY_FAMILY_IDS: readonly string[] = Object.freeze(LEGACY_FAMILIES.map((f) => f.id));
export const LEGACY_PREFIXES: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'PREFIX').map((p) => p.value)));
export const LEGACY_EXACT_KEYS: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'EXACT').map((p) => p.value)));
export const LEGACY_TENANT_SUFFIXES: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'TENANT_PREFIX').map((p) => p.value)));
const TENANT_SEGMENT = /^[A-Za-z0-9._-]{1,80}$/;
/** Listing prefixes of the tenant-first keys (`<tenant>:phase6_...`) for the tenant tokens this installation can have written them under. A token that is not a valid key segment can never have been written. */
export function tenantPrefixes(tokens: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of tokens) if (typeof t === 'string' && TENANT_SEGMENT.test(t.trim())) for (const s of LEGACY_TENANT_SUFFIXES) out.add(`${t.trim()}:${s}`);
  return [...out].sort();
}
/** The family a stored key belongs to, or null. */
export function legacyFamilyOfKey(key: string): string | null {
  for (const f of LEGACY_FAMILIES) for (const p of f.patterns) {
    if (p.kind === 'EXACT' ? key === p.value : p.kind === 'PREFIX' ? key.startsWith(p.value) : new RegExp(`^[A-Za-z0-9._-]{1,80}:${p.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(key)) return f.id;
  }
  return null;
}
