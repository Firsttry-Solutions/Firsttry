/**
 * The legacy-shaped SNAPSHOT of a COMMITTED SHARDED run (R68 B1): one materialisation that the campaign evidence reader, the decision outcome-evidence port and the export document all
 * use, so every consumer sees the same evidence. It reads the stored dataset chunks (every manifest is verified against its chunk hashes first), rebuilds each project's access with the
 * SAME pure builders as the shipped product (`buildProjectAccess`, `deriveFindings`), and states honestly what it could not establish:
 *  - a project whose scheme or role read failed is excluded from the findings and counted (PARTIAL), never an empty grant;
 *  - a run without the deep datasets (a shallow or scheduled run) has accessGrants NOT_EVALUATED (`GRANTS_NOT_IN_SHARDED_RUN`);
 *  - coverage per dataset is each manifest's own state; a dataset the run did not collect is UNKNOWN (`DATASET_NOT_COLLECTED`).
 * Read-only; bounded (MAX_PROJECTS projects, MAX_CHUNKS chunks per run): a larger run answers NOT_AVAILABLE, never a part of the data. No account identifier is read into the snapshot.
 */
import { basisStatement } from '../../domain/enterprise/collection/planner';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { isStorageReadStop } from '../../domain/enterprise/chunkAddress';
import { verifyManifestAsync, readVerifiedItems, ChunkIntegrityError, type ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../domain/enterprise/publication';
import { runContentHashOf } from '../../domain/enterprise/reporting/packFormat5';
import { COVERAGE_DATASETS, COVERAGE_LIMITATIONS, COVERAGE_VERSION, overallState, type CoverageState } from '../../resolvers/coverage';
import { buildProjectAccess, deriveFindings, GRANT_LIMITATIONS, type ProjectAccess } from '../../domain/enterprise/grantAnalysis';
import { probeCommittedRun, type RunProbe } from './reportingReaders';

export const MAX_PROJECTS = 2000;
export const MAX_CHUNKS = 400;
export type ShardedSnapshot = { status: 'OK'; probe: Extract<RunProbe, { status: 'OK' }>; snapshot: Record<string, any>; contentHash: string } | { status: 'NOT_AVAILABLE'; reason: string };
const na = (reason: string): ShardedSnapshot => ({ status: 'NOT_AVAILABLE', reason });

async function items(kv: KvStore, m: ChunkManifest): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let i = 0; i < m.chunkCount; i++) out.push(...(await readVerifiedItems((k) => kv.get(k), m, i)));   // Compared with the manifest; a pause (KV_READ_BUDGET) propagates unchanged
  return out;
}

export async function materializeShardedSnapshot(kv: KvStore, runId: string): Promise<ShardedSnapshot> {
  const probe = await probeCommittedRun(kv, runId);
  if (probe.status !== 'OK') return na(`RUN_${probe.status}`);
  const byKind = new Map(probe.manifests.map((m) => [m.dataset.datasetKind, m]));
  const accounts = byKind.get('accounts'), projects = byKind.get('projects');
  if (!accounts || !projects) return na('RUN_WITHOUT_ACCOUNTS_OR_PROJECTS');
  if (probe.manifests.reduce((a, m) => a + m.chunkCount, 0) > MAX_CHUNKS || projects.totalCount > MAX_PROJECTS) return na('EVIDENCE_TOO_LARGE_FOR_ONE_READ');
  for (const m of probe.manifests) { const v = await verifyManifestAsync(m, chunkReaderOver(kv)); if (v.status !== 'VERIFIED') return na(`INTEGRITY:${v.status}`); }
  try {
    const part = (k: typeof COVERAGE_DATASETS[number]) => { const m = byKind.get(k); return m ? { state: m.coverage.state as CoverageState, reason: m.coverage.reason, basis: m.coverage.basis, summary: `${m.totalCount} record(s) in ${m.chunkCount} chunk(s); coverage ${m.coverage.state}${m.coverage.reason ? ` (${m.coverage.reason})` : ''}. ${basisStatement(k, m.coverage.basis)}` } : { state: 'UNKNOWN' as CoverageState, reason: 'DATASET_NOT_COLLECTED', basis: 'NOT_COLLECTED_IN_THIS_RUN', summary: 'This dataset was not collected in this run.' }; };
    const parts = { accounts: part('accounts'), projects: part('projects'), projectSchemeMapping: part('projectSchemeMapping'), projectRoles: part('projectRoles'), permissionSchemes: part('permissionSchemes') };
    const coverage = { version: COVERAGE_VERSION, basis: 'FIRSTTRY_COVERAGE_V1', overall: overallState(parts), ...parts, limitations: COVERAGE_LIMITATIONS };
    const accountItems = (await items(kv, accounts)) as Array<{ accountType?: string; active?: boolean }>;
    const projectItems = (await items(kv, projects)) as Array<{ projectId: string; key: string | null; name: string | null; style: string | null }>;
    const inventory = projectItems.map((p) => ({ id: p.projectId, key: p.key, name: p.name, style: p.style }));
    let grants: Record<string, unknown>;
    const sc = byKind.get('permissionSchemes'), mp = byKind.get('projectSchemeMapping'), rl = byKind.get('projectRoles');
    if (!sc || !mp || !rl) grants = { status: 'NOT_EVALUATED', reason: 'GRANTS_NOT_IN_SHARDED_RUN', schemesRead: 0, projectsEvaluated: 0, projectsFailed: 0, failedByCode: {}, jiraCalls: 0, projects: [], groupProjectAccess: [], findings: [], limitations: GRANT_LIMITATIONS };
    else {
      const schemes = new Map((await items(kv, sc) as any[]).map((s) => [String(s.id), { id: String(s.id), name: String(s.name ?? s.id), permissions: s.tracked as any[] }]));
      const mapping = new Map((await items(kv, mp) as any[]).map((m) => [String(m.projectId), m]));
      const roles = new Map((await items(kv, rl) as any[]).map((r) => [String(r.projectId), r]));
      const ok: ProjectAccess[] = []; const failedByCode: Record<string, number> = {};
      const bump = (c: string) => { failedByCode[c] = (failedByCode[c] ?? 0) + 1; };
      for (const p of projectItems) {
        const m = mapping.get(p.projectId), r = roles.get(p.projectId);
        if (p.key === null) { bump('PROJECT_KEY_MISSING'); continue; }
        if (!m || m.error || m.schemeId === null) { bump(String(m?.error ?? 'PROJECT_SCHEME_NOT_READ')); continue; }
        if (!r || r.error) { bump(String(r?.error ?? 'PROJECT_ROLES_NOT_READ')); continue; }
        const scheme = schemes.get(String(m.schemeId)); if (!scheme) { bump('SCHEME_NOT_IN_LIST'); continue; }
        const rolesById = new Map<string, { name: string; groups: string[]; userCount: number }>((r.roles as any[]).map((x) => [String(x.id), { name: String(x.name), groups: x.groups as string[], userCount: Number(x.userCount) }]));
        try { ok.push(buildProjectAccess({ key: p.key, name: String(p.name ?? ''), style: String(p.style ?? '') }, scheme, rolesById)); } catch { bump('PROJECT_ACCESS_BUILD_FAILED'); }
      }
      const failed = Object.values(failedByCode).reduce((a, b) => a + b, 0);
      const { findings, groupProjectAccess } = deriveFindings(ok);
      grants = ok.length === 0 && failed > 0
        ? { status: 'NOT_EVALUATED', reason: 'NO_PROJECT_EVALUATED', schemesRead: schemes.size, projectsEvaluated: 0, projectsFailed: failed, failedByCode, jiraCalls: 0, projects: [], groupProjectAccess: [], findings: [], limitations: GRANT_LIMITATIONS }
        : { status: failed ? 'PARTIAL' : 'EVALUATED', reason: failed ? `${failed} project(s) could not be read` : null, schemesRead: schemes.size, projectsEvaluated: ok.length, projectsFailed: failed, failedByCode, jiraCalls: 0, projects: ok.sort((a, b) => a.key.localeCompare(b.key)), groupProjectAccess, findings, limitations: GRANT_LIMITATIONS };
    }
    const contentHash = runContentHashOf(probe.manifests.map((m) => ({ kind: m.dataset.datasetKind, datasetHash: m.datasetHash })));
    const by = { atlassian: 0, customer: 0, app: 0, other: 0 }; let active = 0;
    for (const a of accountItems) { const t = String(a.accountType); if (t === 'atlassian' || t === 'customer' || t === 'app') by[t]++; else by.other++; if (a.active === true) active++; }
    return { status: 'OK', probe, contentHash, snapshot: {
      schemaVersion: 'sharded-run@1', snapshotKind: 'GOVERNANCE', snapshotId: probe.rec.snapshotId, siteId: '', canonicalHash: contentHash,
      collection: { collectedAtUtc: probe.run.createdAtUtc, durationMs: 0, usersPages: accounts.chunkCount, projectsPages: projects.chunkCount, adminProjectsPages: 0, jiraCalls: 0, coverage },
      userBreakdown: { ...by, inactive: accountItems.length - active }, totals: { totalUsers: accountItems.length, activeUsers: active, externalUsers: by.customer },
      projectInventory: inventory, accessGrants: grants, adminGroupNames: [], exposure: { globalAdminCount: 0 }, evaluation: { globalAdmins: 'NOT_EVALUATED' },
    } };
  } catch (e) {
    if (isStorageReadStop(e)) throw e;   // A pause or a ceiling is not damage: the caller answers by name (retry later / too large)
    return na(e instanceof ChunkIntegrityError ? `CHUNK_UNREADABLE:${e.code}` : 'CHUNK_UNREADABLE');
  }
}
