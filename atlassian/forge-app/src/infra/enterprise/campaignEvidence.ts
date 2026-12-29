/**
 * EvidenceReader (R66 Integration C): where a campaign's COMMITTED evidence descriptor comes from, as an injected port, implemented over the REAL shipped evidence
 * structure: the legacy single-value governance snapshot `ft:snapshot:governance:<epoch ms>` (its `accessGrants`, `projectInventory`, `collection.coverage`,
 * `adminGroupNames`, `exposure`), the pointer `ft:snapshot:latest:governance` and the history index `ft:snapshot:index:v1`. Read-only; it never writes, migrates or recomputes
 * anything stored, and it produces NOTHING it cannot stand behind:
 *  - "committed" = the snapshot is a GOVERNANCE snapshot whose recorded `canonicalHash` matches BOTH the stored content (recomputed with the product's canonical
 *    serialisation) and its history-index entry, and it is inside the 90-day retention period. Anything else is `NOT_AVAILABLE` with a reason, never a guess.
 *  - Legacy and partial evidence is LEGACY-SAFE: a snapshot collected before coverage existed yields a descriptor whose coverage is the legacy `UNKNOWN` summary, so
 *    every item resolves NOT_REVIEWABLE with reasons (campaigns/scope.ts); partial coverage the same. Nothing is silently included as reviewable.
 *  - Sharded (R65) runs are NOT read here: their dataset chunks need the publication reader (Integration A). The reader answers NOT_AVAILABLE for those ids.
 * Limits stated, not hidden: at most MAX_DESCRIPTOR_PROJECTS (2,000) projects and 500 findings per descriptor; a larger tenant is NOT_AVAILABLE (project subsets are a later step).
 */
import { createHash } from 'crypto';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { summarizeCoverage, type EvidenceRef } from '../../domain/enterprise/evidenceRef';
import { descriptorFromAccessGrants, validateDescriptor, MAX_DESCRIPTOR_PROJECTS, type ReviewEvidenceDescriptor, type SiteAdministratorsEvidence } from '../../domain/enterprise/campaigns/evidenceDescriptor';
import { indexInventory } from '../../domain/enterprise/projectIdentity';
import { hasCoverage, legacyCoverage } from '../../resolvers/coverage';
import { canonicalizeToJSON } from '../../canonicalize';
import { isPastRetention, snapshotCreatedMs } from '../retention';
import { HEX64, parseUtcIso } from '../../domain/enterprise/canonical';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { newestCommittedRuns, passedOver, hasPermissionDatasets, LEGACY_CONTEXT_PLACEHOLDER } from './reportingReaders';

export type EvidenceRead = { status: 'OK'; descriptor: ReviewEvidenceDescriptor; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> } | { status: 'NOT_AVAILABLE'; reason: string; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> };
export interface EvidenceReader {
  /** The newest committed evidence. */
  latest(nowMs: number): Promise<EvidenceRead>;
  /** One committed snapshot by id (a campaign re-reads the evidence it is bound to). */
  bySnapshotId(snapshotId: string, nowMs: number): Promise<EvidenceRead>;
}

const SNAPSHOT_ID = /^ft:snapshot:governance:\d+$/;
const POINTER_KEY = 'ft:snapshot:latest:governance';
const INDEX_KEY = 'ft:snapshot:index:v1';
const na = (reason: string): EvidenceRead => ({ status: 'NOT_AVAILABLE', reason });
const obj = (v: unknown): Record<string, any> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null);

export function createLegacyEvidenceReader(kv: KvStore): EvidenceReader {
  async function bySnapshotId(snapshotId: string, nowMs: number): Promise<EvidenceRead> {
    if (typeof snapshotId !== 'string' || !SNAPSHOT_ID.test(snapshotId)) return na('SNAPSHOT_ID_NOT_A_LEGACY_GOVERNANCE_SNAPSHOT');
    const created = snapshotCreatedMs(snapshotId);
    if (created === null || isPastRetention(created, nowMs)) return na('EVIDENCE_PAST_RETENTION');
    const snap = obj(await kv.get(snapshotId));
    if (!snap) return na('SNAPSHOT_NOT_FOUND');
    if (snap.snapshotKind !== 'GOVERNANCE') return na('NOT_A_GOVERNANCE_SNAPSHOT');
    const recorded = snap.canonicalHash;
    if (typeof recorded !== 'string' || !HEX64.test(recorded)) return na('CANONICAL_HASH_MISSING');
    const recomputed = createHash('sha256').update(canonicalizeToJSON({ ...snap, canonicalHash: '' })).digest('hex');
    if (recomputed !== recorded) return na('SNAPSHOT_CONTENT_DOES_NOT_MATCH_RECORDED_HASH');
    const idx = obj(await kv.get(INDEX_KEY));
    const entry = Array.isArray(idx?.entries) ? (idx!.entries as unknown[]).map(obj).find(e => e && e.snapshotId === snapshotId) : undefined;
    if (!entry) return na('SNAPSHOT_NOT_IN_HISTORY_INDEX');
    if (entry.canonicalHash !== recorded) return na('HISTORY_INDEX_HASH_DIFFERS_FROM_SNAPSHOT');
    const collection = obj(snap.collection);
    const collectedAtUtc = collection?.collectedAtUtc;
    if (typeof collectedAtUtc !== 'string' || parseUtcIso(collectedAtUtc) === null) return na('COLLECTED_AT_MISSING');
    let identityComplete = false;
    try { const ix = indexInventory(snap.projectInventory); identityComplete = ix.identityComplete && ix.byId.size > 0; } catch { return na('PROJECT_INVENTORY_MISSING'); }
    const coverage = hasCoverage(collection) ? (collection!.coverage as Record<string, unknown>) : legacyCoverage();
    const ref: EvidenceRef = {
      snapshotId, contentHash: recorded, hashKind: 'CANONICAL_HASH', evidenceSchemaVersion: `legacy.snapshot@${String(snap.schemaVersion ?? '0').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40)}`,
      collectionContext: LEGACY_CONTEXT_PLACEHOLDER, collectedAtUtc: new Date(parseUtcIso(collectedAtUtc) as number).toISOString(),
      coverage: summarizeCoverage(coverage as never, { historyTruncated: entry.findingKeysTruncated === true, projectIdentityPresent: identityComplete }),
    };
    const grants = obj(snap.accessGrants);
    const g = grants && Array.isArray(grants.projects) && Array.isArray(grants.findings) ? { projects: grants.projects, findings: grants.findings } : null;
    if (g && (g.projects.length > MAX_DESCRIPTOR_PROJECTS || g.findings.length > 500)) return na('EVIDENCE_TOO_LARGE_FOR_ONE_DESCRIPTOR');
    const names: string[] = Array.isArray(snap.adminGroupNames) ? snap.adminGroupNames.filter((n: unknown): n is string => typeof n === 'string' && n.length > 0 && n.length <= 255).slice(0, 200) : [];
    const count = obj(snap.exposure)?.globalAdminCount;
    const evaluated = obj(snap.evaluation)?.globalAdmins === 'EVALUATED_BY_GROUP_NAME' && Number.isInteger(count) && count >= 0;
    const site: SiteAdministratorsEvidence = evaluated ? { status: 'EVALUATED_BY_GROUP_NAME', memberCount: count, matchedGroupNames: names } : { status: 'NOT_EVALUATED', memberCount: 0, matchedGroupNames: [] };
    let built: ReviewEvidenceDescriptor;
    try { built = descriptorFromAccessGrants({ evidenceRef: ref, accessGrants: g as never, inventory: snap.projectInventory, siteAdministrators: site }); } catch { return na('DESCRIPTOR_BUILD_FAILED'); }
    const v = validateDescriptor(built);
    return v.ok ? { status: 'OK', descriptor: v.value } : na(`DESCRIPTOR_INVALID:${v.errors[0]}`);
  }
  return {
    bySnapshotId,
    async latest(nowMs) {
      const p = obj(await kv.get(POINTER_KEY));
      if (!p || typeof p.snapshotId !== 'string') return na('NO_COMMITTED_SNAPSHOT');
      return bySnapshotId(p.snapshotId, nowMs);
    },
  };
}

// ---- committed SHARDED runs (R68 B1) --------------------------------------------------------------------------------------------------------------

/** EvidenceReader over COMMITTED SHARDED runs: the materialised snapshot (shardedSnapshot.ts) turned into the same review descriptor as a legacy snapshot. */
export function createShardedEvidenceReader(kv: KvStore): EvidenceReader {
  async function bySnapshotId(runId: string, nowMs: number): Promise<EvidenceRead> {
    if (typeof runId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(runId) || SNAPSHOT_ID.test(runId)) return na('SNAPSHOT_ID_NOT_A_SHARDED_RUN');
    const m = await materializeShardedSnapshot(kv, runId);
    if (m.status !== 'OK') return na(m.reason);
    const created = Date.parse(m.probe.run.createdAtUtc);
    if (!Number.isFinite(created) || isPastRetention(created, nowMs)) return na('EVIDENCE_PAST_RETENTION');
    const snap = m.snapshot as Record<string, any>;
    const inv = snap.projectInventory as Array<{ id?: unknown }>;
    const ref: EvidenceRef = {
      snapshotId: m.probe.rec.snapshotId, contentHash: m.contentHash, hashKind: 'CONTENT_HASH', evidenceSchemaVersion: m.probe.manifests[0].dataset.schemaVersion,
      collectionContext: m.probe.run.collectionContext, collectedAtUtc: m.probe.run.createdAtUtc,
      coverage: summarizeCoverage(snap.collection.coverage, { historyTruncated: false, projectIdentityPresent: inv.length > 0 && inv.every((p) => p.id !== undefined && p.id !== null && String(p.id) !== '') }),
    };
    const g = snap.accessGrants as { status: string; projects: unknown[]; findings: unknown[] };
    const evaluated = g.status === 'EVALUATED' || g.status === 'PARTIAL';
    const okKeys = new Set((g.projects as Array<{ key: string }>).map((p) => p.key));
    const failedKeys = evaluated && g.status === 'PARTIAL' ? (snap.projectInventory as Array<{ key: string | null }>).map((p) => p.key).filter((k): k is string => k !== null && !okKeys.has(k)) : [];
    let built: ReviewEvidenceDescriptor;
    try { built = descriptorFromAccessGrants({ evidenceRef: ref, accessGrants: evaluated ? ({ projects: g.projects, findings: g.findings } as never) : null, inventory: snap.projectInventory, grantsFailedKeys: failedKeys, siteAdministrators: { status: 'NOT_EVALUATED', memberCount: 0, matchedGroupNames: [] } }); } catch { return na('DESCRIPTOR_BUILD_FAILED'); }
    const v = validateDescriptor(built);
    return v.ok ? { status: 'OK', descriptor: v.value } : na(`DESCRIPTOR_INVALID:${v.errors[0]}`);
  }
  return {
    bySnapshotId,
    async latest(nowMs) {
      // a campaign is bound to the newest FULL run (the three permission datasets); light runs are named as passed over. With no full run the newest run is used as before (the scope then resolves to nothing and creation is refused).
      let res = await newestCommittedRuns(kv, 5, { match: hasPermissionDatasets, noMatchReason: 'NO_DEEP_DATASETS' }); const extra = new Map<string, string>();
      if (res.probes.length === 0) res = await newestCommittedRuns(kv, 5);
      for (const p of res.probes) {
        const r = await bySnapshotId(p.rec.runId, nowMs);
        if (r.status === 'OK') return { ...r, newerRunsSkipped: passedOver(res, p.rec.runId, extra) };
        extra.set(p.rec.runId, r.reason);
      }
      return { status: 'NOT_AVAILABLE', reason: res.dropped.length > 0 ? 'NO_USABLE_COMMITTED_RUN' : 'NO_COMMITTED_SHARDED_RUN', ...(res.dropped.length > 0 || extra.size > 0 ? { newerRunsSkipped: passedOver(res, null, extra) } : {}) } as EvidenceRead;
    },
  };
}

/** The campaign evidence source: the newest committed evidence of either layout (legacy single-value snapshot or sharded run), by collection time; a bound snapshot id is read by its own layout. */
export function createCompositeEvidenceReader(kv: KvStore): EvidenceReader {
  const legacy = createLegacyEvidenceReader(kv), sharded = createShardedEvidenceReader(kv);
  return {
    bySnapshotId: (id, nowMs) => (SNAPSHOT_ID.test(id) ? legacy.bySnapshotId(id, nowMs) : sharded.bySnapshotId(id, nowMs)),
    async latest(nowMs) {
      const [l, s] = await Promise.all([legacy.latest(nowMs), sharded.latest(nowMs)]);
      if (l.status === 'OK' && s.status === 'OK') return s.descriptor.evidenceRef.collectedAtUtc >= l.descriptor.evidenceRef.collectedAtUtc ? s : l;
      return s.status === 'OK' ? s : l;
    },
  };
}
