/** Builds a COMMITTED run (real Lane 1 chunking, manifests, job commit) from bridge dataset items, then the REAL format 5 pack. Mirrors tests/support/reporting/fixtures.mts committedRun, fed from items instead of a Jira tenant. */
import { buildChunks, buildManifest, commitJob, deriveDatasetId, startJob, verifyManifest, type ChunkManifest, type ChunkReader, type BuiltChunk } from '../../../src/domain/enterprise/shardedEvidence';
import { buildEvidenceDocument } from '../../../src/export/evidencePack';
import { buildPackV5 } from '../../../src/domain/enterprise/reporting/packFormat5';
import { BRIDGE_DATASETS, bridgeToPackInputs, type BridgeOptions } from '../../../src/domain/platform/adapters/packBridge';
import type { CollectionResult } from '../../../src/domain/platform';
import { PACK_CTX, T_COLLECTED, T_COMMITTED, SNAPSHOT_ID, coverageObject, governanceInputs } from '../reporting/fixtures.mts';

export const BRIDGE_OPTS = (platformScope: string): BridgeOptions => ({
  readPermission: 'Project.GENERIC_READ', adminPermission: 'Project.DELETE', containerNativeKind: 'azdo.project',
  coverageSources: { accounts: ['users'], projects: ['projects'], projectSchemeMapping: ['projects', 'namespaces'], projectRoles: ['groups', 'memberships', 'identities'], permissionSchemes: ['acl', 'namespaces', 'identities'] },
  snapshotId: SNAPSHOT_ID, siteId: `site-${platformScope}`, buildShaShort: 'abc1234', appVersion: '3.1.0', collectedAtUtc: T_COLLECTED,
});

export const CONFLUENCE_BRIDGE_OPTS = (scope: string): BridgeOptions => ({ ...BRIDGE_OPTS(scope), readPermission: 'space.read', adminPermission: 'space.administer', containerNativeKind: 'confluence.space', coverageSources: { accounts: ['principals'], projects: ['spaces'], projectSchemeMapping: ['spaces'], projectRoles: ['groups', 'memberships'], permissionSchemes: ['permissions', 'publicAccessAndRestrictions'] } });

export function packFromResult(res: CollectionResult, jobId = 'job_xplat_0001', opts?: BridgeOptions) {
  const b = bridgeToPackInputs(res, opts ?? BRIDGE_OPTS(res.scope));
  const cov = coverageObject(b.coverage as any);
  const store = new Map<string, string>(); const manifests: ChunkManifest[] = [];
  for (const kind of BRIDGE_DATASETS) {
    const identity = { datasetId: deriveDatasetId(SNAPSHOT_ID, kind), datasetKind: kind, schemaVersion: 'ecl.dataset@1' };
    const built = buildChunks(identity, b.datasets[kind]); if (!built.ok) throw new Error(built.errors.join());
    const c = (cov as any)[kind];
    const m = buildManifest({ dataset: identity, jobId, collectionContext: 'ADMIN_INITIATED', coverage: { state: c.state, reason: c.reason, basis: c.basis }, createdAtUtc: T_COLLECTED, chunkRefs: built.chunks.map((x: BuiltChunk) => x.ref) });
    if (!m.ok) throw new Error(m.errors.join());
    for (const ch of built.chunks) store.set(`${identity.datasetId}:${ch.ref.index}`, ch.text); manifests.push(m.value);
  }
  const reader: ChunkReader = { readChunk: (id, i) => store.get(`${id}:${i}`) ?? null };
  const draft = startJob({ jobId, createdAtUtc: T_COLLECTED, expectedDatasets: [...BRIDGE_DATASETS] }); if (!draft.ok) throw new Error(draft.errors.join());
  const job = commitJob(draft.value, manifests, manifests.map(m => verifyManifest(m, reader)), T_COMMITTED); if (!job.ok) throw new Error(job.errors.join());
  const snapshot = { ...b.snapshotCore, collection: { ...b.snapshotCore.collection, coverage: cov } };
  const evidence = buildEvidenceDocument(snapshot, PACK_CTX);
  const pack = buildPackV5({ ctx: PACK_CTX, evidence, job: job.value, manifests, enterprise: governanceInputs() }, reader);
  return { bridge: b, pack, reader };
}

export const JIRA_DC_BRIDGE_OPTS = (scope: string): BridgeOptions => ({ ...BRIDGE_OPTS(scope), readPermission: 'BROWSE_PROJECTS', adminPermission: 'ADMINISTER_PROJECTS', containerNativeKind: 'jiradc.project',
  coverageSources: { accounts: ['principals'], projects: ['projects'], projectSchemeMapping: ['projects', 'projectSchemeMapping'], projectRoles: ['groups', 'memberships'], permissionSchemes: ['permissionSchemes', 'permissions', 'roleActors'] } });
