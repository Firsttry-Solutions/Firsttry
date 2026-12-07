/**
 * EvidenceDocumentPort over COMMITTED SHARDED runs (R68 B2): builds the format 4 evidence document of a run from its stored dataset chunks, by the SAME builder as the
 * shipped export (`buildEvidenceDocument`), so the format 5 pack stays verifiable by the existing offline verifier. Honest by construction:
 *  - coverage per dataset is the dataset manifest's own state (accounts, projects); the datasets the plane did not collect (grants: projectSchemeMapping, projectRoles,
 *    permissionSchemes) are NOT_EVALUATED with the reason `GRANTS_NOT_IN_SHARDED_RUN`: absence of findings is never an all-clear;
 *  - administrators are NOT_EVALUATED (group lookup is not in the plane); the collection duration is not recorded for a sharded run and is stated as 0;
 *  - only the datasets it can read within one invocation are read (at most MAX_DOC_CHUNKS chunks per dataset): a larger run answers null = EVIDENCE_DOCUMENT_UNAVAILABLE,
 *    never a document built from a part of the data.
 * Read-only; no account identifier, name or e-mail address is read into the document (accounts contribute only type and active counts).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { chunkKey } from '../../domain/enterprise/storageKeys';
import { buildCoverage, evaluateGrantDatasets, type DatasetCoverage, type CoverageState } from '../../resolvers/coverage';
import { buildEvidenceDocument } from '../../export/evidencePack';
import type { EvidenceDocumentPort } from './exportSource';

export const MAX_DOC_CHUNKS = 40;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

async function readItems(kv: KvStore, m: ChunkManifest): Promise<unknown[] | null> {
  if (m.chunkCount > MAX_DOC_CHUNKS) return null;
  const out: unknown[] = [];
  for (let i = 0; i < m.chunkCount; i++) {
    const env = await kv.get(chunkKey(m.dataset.datasetId, i));
    if (!isObj(env) || !Array.isArray(env.items)) return null;
    out.push(...env.items);
  }
  return out;
}
const cov = (m: ChunkManifest, what: string): DatasetCoverage => ({ state: m.coverage.state as CoverageState, reason: m.coverage.reason, basis: m.coverage.basis, summary: `${m.totalCount} ${what} stored in ${m.chunkCount} chunk(s) of this run; coverage state ${m.coverage.state}${m.coverage.reason ? ` (${m.coverage.reason})` : ''}.` });

export function createShardedEvidenceDocumentPort(kv: KvStore): EvidenceDocumentPort {
  return {
    async evidenceDocument(run, ctx) {
      const accountsM = run.manifests.find((m) => m.dataset.datasetKind === 'accounts'), projectsM = run.manifests.find((m) => m.dataset.datasetKind === 'projects');
      if (!accountsM || !projectsM) return null;
      const accounts = await readItems(kv, accountsM), projects = await readItems(kv, projectsM);
      if (accounts === null || projects === null) return null;
      const by = { atlassian: 0, customer: 0, app: 0, other: 0 }; let active = 0;
      for (const a of accounts) { if (!isObj(a)) return null; const t = String(a.accountType); if (t === 'atlassian' || t === 'customer' || t === 'app') by[t]++; else by.other++; if (a.active === true) active++; }
      const inventory: Array<Record<string, unknown>> = [];
      for (const p of projects) { if (!isObj(p) || typeof p.projectId !== 'string') return null; inventory.push({ id: p.projectId, key: p.key ?? null, name: p.name ?? null, style: p.style ?? null }); }
      const coverage = buildCoverage({ accounts: cov(accountsM, 'accounts'), projects: cov(projectsM, 'projects'), grants: null });
      void evaluateGrantDatasets;
      try {
        return buildEvidenceDocument({
          snapshotId: run.snapshotId, siteId: '', schemaVersion: 'sharded-run@1',
          collection: { collectedAtUtc: run.collectedAtUtc, durationMs: 0, usersPages: accountsM.chunkCount, projectsPages: projectsM.chunkCount, adminProjectsPages: 0, jiraCalls: 0, appVersion: ctx.appVersion, coverage },
          userBreakdown: { ...by, inactive: accounts.length - active }, totals: { totalUsers: accounts.length, activeUsers: active, externalUsers: by.customer },
          projectInventory: inventory, adminGroupNames: [], exposure: { globalAdminCount: 0 },
          evaluation: { globalAdmins: 'NOT_EVALUATED' },
          accessGrants: { status: 'NOT_EVALUATED', reason: 'GRANTS_NOT_IN_SHARDED_RUN', schemesRead: 0, projectsEvaluated: 0, projectsFailed: 0, jiraCalls: 0, projects: [], groupProjectAccess: [], findings: [], limitations: [] },
        }, ctx);
      } catch { return null; }
    },
  };
}
