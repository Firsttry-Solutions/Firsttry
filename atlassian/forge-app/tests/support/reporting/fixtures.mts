/**
 * Lane 4 test fixtures (deterministic, synthetic, no I/O). `.mts` on purpose: helpers are imported explicitly and never collected as test files.
 *
 * Datasets are derived from the shared scale harness tenants (tests/support/scale): one item per account / project / scheme mapping / role / scheme, with
 * NO account identifier, name or e-mail (ordinals and counts only), chunked and manifested by the REAL Lane 1 functions (buildChunks, buildManifest,
 * startJob, commitJob). The evidence document is the REAL format 4 builder (buildEvidenceDocument) applied to a synthetic snapshot shaped like the collector's.
 */
import { createHash, createHmac } from 'node:crypto';
import { buildChunks, buildManifest, commitJob, deriveDatasetId, startJob, verifyManifest, type ChunkManifest, type ChunkReader, type JobState, type BuiltChunk } from '../../../src/domain/enterprise/shardedEvidence';
import { createGovernanceRecord, deriveIdempotencyKey, type GovernanceRecord, type RecordKind } from '../../../src/domain/enterprise/governanceRecord';
import { derivePseudonym, NO_ACTOR, type ActorRef } from '../../../src/domain/enterprise/actorRef';
import { createPolicyVersion, type PolicyVersion } from '../../../src/domain/enterprise/policyVersion';
import { buildEvidenceDocument } from '../../../src/export/evidencePack';
import { COVERAGE_DATASETS, COVERAGE_LIMITATIONS, overallState, type CoverageState } from '../../../src/resolvers/coverage';
import type { AuditEvent } from '../../../src/domain/enterprise/sharedContracts';
import type { EnterpriseInputs, PackV5Input } from '../../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant, type SyntheticTenant } from '../scale/index.mts';

export const T_COLLECTED = '2026-12-01T10:00:00.000Z';
export const T_COMMITTED = '2026-12-01T10:05:00.000Z';
export const T_NOW = '2026-12-05T09:00:00.000Z';
export const PACK_CTX = { generatedAtUtc: '2026-12-05T09:00:00.000Z', appVersion: '3.1.0', buildSha: 'abc1234' };
export const SNAPSHOT_ID = '1764583200000';
export const JOB_ID = 'job_lane4_0001';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'lane4-test-secret').update(m).digest('hex') };
export const actor = (name: string): ActorRef => derivePseudonym(name, hmac);
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export type CoverageOverrides = Partial<Record<(typeof COVERAGE_DATASETS)[number], CoverageState>>;
export const coverageObject = (o: CoverageOverrides = {}) => {
  const ds = (k: string) => { const state = o[k as keyof CoverageOverrides] ?? 'COMPLETE'; return { state, reason: state === 'COMPLETE' ? null : `${k.toUpperCase()}_${state}`, basis: 'TEST_BASIS', summary: `${k}: ${state} (synthetic)` }; };
  const parts = { accounts: ds('accounts'), projects: ds('projects'), projectSchemeMapping: ds('projectSchemeMapping'), projectRoles: ds('projectRoles'), permissionSchemes: ds('permissionSchemes') };
  return { version: 1, basis: 'FIRSTTRY_COVERAGE_V1', overall: overallState(parts as any), ...parts, limitations: COVERAGE_LIMITATIONS };
};

// ---- datasets from a tenant ------------------------------------------------------------------------------------------------------------------------------

export function datasetItems(t: SyntheticTenant, kind: (typeof COVERAGE_DATASETS)[number]): unknown[] {
  switch (kind) {
    case 'accounts': return t.accounts.map((a, i) => ({ n: i, type: a.accountType, active: a.active, groups: a.groupIdx }));
    case 'projects': return t.visibleProjects('app').map(p => ({ projectId: p.id, key: p.key, name: p.name, style: p.style, typeKey: p.projectTypeKey, isPrivate: p.isPrivate }));
    case 'projectSchemeMapping': return t.visibleProjects('app').map(p => ({ projectId: p.id, schemeId: t.schemeOfProject(p).id }));
    case 'projectRoles': return t.visibleProjects('app').flatMap(p => t.schemeOfProject(p).roleRefs.map(roleId => ({ projectId: p.id, roleId, groupActors: t.actorsFor(p, roleId).filter(a => a.type === 'atlassian-group-role-actor').length, userActors: t.actorsFor(p, roleId).filter(a => a.type === 'atlassian-user-role-actor').length })));
    case 'permissionSchemes': return t.schemes.map(s => ({ id: s.id, name: s.name, kind: s.kind, permissions: s.permissions.map((p: any) => ({ permission: p.permission, holder: { type: p.holder.type, parameter: p.holder.type === 'user' ? null : (p.holder.parameter ?? null) } })) }));
  }
}

export interface CommittedRun {
  job: JobState; manifests: ChunkManifest[]; store: Map<string, string>; reader: ChunkReader; chunkTotals: Record<string, { chunks: number; bytes: number; records: number }>;
}
export function committedRun(t: SyntheticTenant, o: { coverage?: CoverageOverrides; kinds?: readonly (typeof COVERAGE_DATASETS)[number][]; jobId?: string; context?: 'ADMIN_INITIATED' | 'SCHEDULED_APP' } = {}): CommittedRun {
  const kinds = [...(o.kinds ?? COVERAGE_DATASETS)];
  const jobId = o.jobId ?? JOB_ID;
  const cov = coverageObject(o.coverage ?? {});
  const store = new Map<string, string>(); const manifests: ChunkManifest[] = []; const chunkTotals: CommittedRun['chunkTotals'] = {};
  for (const kind of kinds) {
    const identity = { datasetId: deriveDatasetId(SNAPSHOT_ID, kind), datasetKind: kind, schemaVersion: 'ecl.dataset@1' };
    const built = buildChunks(identity, datasetItems(t, kind));
    if (!built.ok) throw new Error(`fixture chunking failed: ${built.errors.join()}`);
    const c = (cov as any)[kind];
    const m = buildManifest({ dataset: identity, jobId, collectionContext: o.context ?? 'ADMIN_INITIATED', coverage: { state: c.state, reason: c.reason, basis: c.basis }, createdAtUtc: T_COLLECTED, chunkRefs: built.chunks.map((x: BuiltChunk) => x.ref) });
    if (!m.ok) throw new Error(`fixture manifest failed: ${m.errors.join()}`);
    for (const ch of built.chunks) store.set(`${identity.datasetId}:${ch.ref.index}`, ch.text);
    manifests.push(m.value);
    chunkTotals[kind] = { chunks: built.chunks.length, bytes: built.chunks.reduce((a, x) => a + x.ref.byteLength, 0), records: built.chunks.reduce((a, x) => a + x.ref.count, 0) };
  }
  const reader: ChunkReader = { readChunk: (id, i) => store.get(`${id}:${i}`) ?? null };
  const draft = startJob({ jobId, createdAtUtc: T_COLLECTED, expectedDatasets: kinds });
  if (!draft.ok) throw new Error(draft.errors.join());
  const results = manifests.map(m => verifyManifest(m, reader));
  const job = commitJob(draft.value, manifests, results, T_COMMITTED);
  if (!job.ok) throw new Error(`fixture commit failed: ${job.errors.join()}`);
  return { job: job.value, manifests, store, reader, chunkTotals };
}

// ---- evidence document (format 4, from a synthetic collector-shaped snapshot) -----------------------------------------------------------------------------

const permFlags = (perms: any[], which: string, roles: Map<string, string>) => {
  const mine = perms.filter(p => p.permission === which);
  return {
    anyone: mine.some(p => p.holder.type === 'anyone'), anyLoggedIn: mine.some(p => p.holder.type === 'applicationRole'),
    groups: mine.filter(p => p.holder.type === 'group').map(p => ({ name: String(p.holder.parameter), via: 'DIRECT' })),
    roles: mine.filter(p => p.holder.type === 'projectRole').map(p => roles.get(String(p.holder.parameter)) ?? 'role'),
    directUserGrants: mine.filter(p => p.holder.type === 'user').length, roleUserActors: 0, dynamicHolders: [] as string[],
  };
};

export function syntheticSnapshot(t: SyntheticTenant, coverage: ReturnType<typeof coverageObject>) {
  const roles = new Map(t.roles.map(r => [r.id, r.name]));
  const visible = t.visibleProjects('app');
  const projects = visible.map(p => { const s = t.schemeOfProject(p); return { key: p.key, name: p.name, style: p.style, schemeName: s.name, browse: permFlags(s.permissions, 'BROWSE_PROJECTS', roles), administer: permFlags(s.permissions, 'ADMINISTER_PROJECTS', roles) }; });
  const groupProjectAccess = visible.flatMap(p => { const s = t.schemeOfProject(p); return s.permissions.filter((x: any) => x.holder.type === 'group' && (x.permission === 'BROWSE_PROJECTS' || x.permission === 'ADMINISTER_PROJECTS')).map((x: any) => ({ group: String(x.holder.parameter), projectKey: p.key, permission: x.permission, via: 'scheme', schemeName: s.name })); });
  const TITLES: Record<string, [string, string]> = { PUBLIC_PROJECT_ACCESS: ['HIGH', 'Project open to anyone'], ANY_LOGGED_IN_BROWSE: ['MEDIUM', 'Project open to any logged-in user'], DIRECT_USER_GRANTS: ['LOW', 'Direct user grants'], TEAM_MANAGED_INDICATIVE: ['INFO', 'Team-managed projects'], GROUP_PROJECT_ADMINISTRATION: ['LOW', 'Group project administration'] };
  const findings = Object.entries(t.expected.findings).filter(([, keys]) => keys.length > 0).map(([id, keys]) => ({ id, severity: TITLES[id][0], title: TITLES[id][1], detected: `${keys.length} project(s)`, appliesTo: keys, why: 'Synthetic fixture finding.', evidence: ['permission scheme grants'], limitations: ['Synthetic fixture.'], investigate: 'Review the grant.' }));
  const ub = t.expected.accounts;
  return {
    snapshotId: SNAPSHOT_ID, siteId: 'site-synthetic', buildShaShort: 'abc1234',
    collection: { collectedAtUtc: T_COLLECTED, durationMs: 1000, appVersion: '3.1.0', usersPages: Math.ceil(t.accounts.length / 100), projectsPages: Math.ceil(t.projects.length / 50), adminProjectsPages: Math.ceil(t.projects.length / 50), jiraCalls: 1000, coverage },
    userBreakdown: { atlassian: ub.atlassian, customer: ub.customer, app: ub.app, other: 0, inactive: ub.inactive },
    totals: { totalUsers: ub.total, activeUsers: ub.active },
    projectInventory: visible.map(p => ({ id: p.id, key: p.key, name: p.name, projectTypeKey: p.projectTypeKey, style: p.style, isPrivate: p.isPrivate })),
    evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, exposure: { globalAdminCount: t.expected.globalAdminAccounts }, adminGroupNames: ['jira-administrators'],
    accessGrants: { status: 'EVALUATED', reason: null, schemesRead: t.schemes.length, projectsEvaluated: visible.length, projectsFailed: 0, failedByCode: {}, findings, projects, groupProjectAccess, limitations: ['Nested groups are not expanded.'] },
  };
}
export const evidenceDocument = (t: SyntheticTenant, cov: ReturnType<typeof coverageObject>) => buildEvidenceDocument(syntheticSnapshot(t, cov), PACK_CTX);

// ---- governance records ------------------------------------------------------------------------------------------------------------------------------------

export const govRec = (kind: RecordKind, parts: string[], at: string, who: ActorRef, payload: Record<string, unknown>, supersedes: GovernanceRecord | null = null): GovernanceRecord => {
  const r = createGovernanceRecord({ kind, idempotencyKey: deriveIdempotencyKey(kind, parts), createdAtUtc: at, actor: who, payload, supersedes: supersedes ? { recordId: supersedes.recordId, contentHash: supersedes.contentHash } : null });
  if (!r.ok) throw new Error(`fixture record failed: ${r.errors.join()}`);
  return r.value;
};
const rec = govRec;
export const A1 = actor('reviewer-one'), A2 = actor('approver-two');
/** Review item ids as the decisions service derives them (rvw_ + 32 hex). */
export const itemId = (i: number) => `rvw_${sha(`fixture-item-${i}`).slice(0, 32)}`;
export const refOf = (r: GovernanceRecord) => ({ recordId: r.recordId, contentHash: r.contentHash });

/**
 * Governance records with the REAL cross-reference shapes of the decisions lane (decisions/payloads.ts): an approval names its target {kind, recordId, contentHash},
 * an exception names its decision and approval {recordId, contentHash}, remediation names its decision, a verification names its remediation. Per-item decision
 * and remediation `sequence` runs 1..k. Only the fields the offline verifier cross-checks (and a few identifying ones) are present: these are fixtures, not full payloads.
 */
export function governanceInputs(o: { decisions?: number; auditEvents?: number; auditTotal?: number | null; chainLink?: boolean } = {}): EnterpriseInputs {
  const n = o.decisions ?? 3;
  const decisions: GovernanceRecord[] = []; const approvals: GovernanceRecord[] = []; const exceptions: GovernanceRecord[] = []; const remediation: GovernanceRecord[] = []; const verifications: GovernanceRecord[] = [];
  for (let i = 0; i < n; i++) {
    const at = `2026-12-02T10:${String(i % 60).padStart(2, '0')}:00.000Z`;
    const d = rec('DECISION', ['d', String(i)], at, A1, { payloadVersion: 1, reviewItemId: itemId(i), findingId: `PUBLIC_PROJECT_ACCESS`, projectId: String(10000 + i), sequence: 1, outcome: i % 2 ? 'ACCEPT_RISK' : 'REMEDIATION_PLANNED' });
    decisions.push(d);
    approvals.push(rec('APPROVAL', ['a', String(i)], at, A2, { payloadVersion: 1, outcome: 'APPROVED', target: { kind: 'DECISION', recordId: d.recordId, contentHash: d.contentHash }, reviewItemId: itemId(i), campaignId: null, reasonCode: null, reason: null, separation: 'SEPARATED', independentApprovalEstablished: true }));
  }
  const e1 = rec('EXCEPTION', ['e', '1'], '2026-12-02T11:00:00.000Z', A1, { payloadVersion: 1, reviewItemId: itemId(1), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', decision: refOf(decisions[1]), approval: refOf(approvals[1]), renewsRecordId: null, revoked: false, expiresAtUtc: '2027-01-01T00:00:00.000Z' });
  exceptions.push(e1, rec('EXCEPTION', ['e', '1', 'renew'], '2026-12-03T11:00:00.000Z', A1, { payloadVersion: 1, reviewItemId: itemId(1), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', decision: refOf(decisions[1]), approval: refOf(approvals[1]), renewsRecordId: e1.recordId, revoked: false, expiresAtUtc: '2027-02-01T00:00:00.000Z' }, e1));
  const rem = rec('REMEDIATION', ['r', '1'], '2026-12-02T12:00:00.000Z', A1, { payloadVersion: 1, reviewItemId: itemId(2), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10002', sequence: 1, status: 'PLANNED', decision: refOf(decisions[2]), verification: null });
  remediation.push(rem);
  verifications.push(rec('VERIFICATION', ['v', '1'], '2026-12-04T12:00:00.000Z', NO_ACTOR, { payloadVersion: 1, reviewItemId: itemId(2), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10002', outcome: 'STILL_PRESENT', lifecycleState: 'RISK_REMAINS', priorVerification: null, remediation: refOf(rem), candidateSnapshotId: SNAPSHOT_ID }));
  const p1 = createPolicyVersion({ policyId: 'access-review', createdAtUtc: '2026-11-01T00:00:00.000Z', rules: [{ ruleId: 'no-public-projects', ruleVersion: 1, parameters: { severity: 'HIGH' } }] }, null);
  if (!p1.ok) throw new Error(p1.errors.join());
  const p2 = createPolicyVersion({ policyId: 'access-review', createdAtUtc: '2026-11-15T00:00:00.000Z', rules: [{ ruleId: 'no-public-projects', ruleVersion: 2, parameters: { severity: 'HIGH' } }] }, p1.value);
  if (!p2.ok) throw new Error(p2.errors.join());
  const events: AuditEvent[] = Array.from({ length: o.auditEvents ?? 5 }, (_, i) => ({
    eventId: `evt_${String(i).padStart(8, '0')}`, occurredAtUtc: `2026-12-03T08:${String(i % 60).padStart(2, '0')}:00.000Z`, kind: i % 2 ? 'DECISION_RECORDED' : 'EXPORT_OPENED', actor: i % 3 ? A1 : A2,
    capability: i % 2 ? 'REVIEW' : 'EXPORT_EVIDENCE', outcome: 'ALLOWED', subjectRef: null, evidenceContentHash: null, reasonCode: null,
  }));
  return {
    reviewScope: { periodStartUtc: '2026-11-01T00:00:00.000Z', periodEndUtc: '2026-12-05T00:00:00.000Z', campaignRecordIds: [], statement: 'Synthetic fixture review period; scope is limited to what the app could read.' },
    policies: [p1.value, p2.value], decisions, approvals, exceptions, remediation, verifications,
    audit: { events, totalInPeriod: o.auditTotal === undefined ? events.length : o.auditTotal, truncated: false, periodStartUtc: '2026-11-01T00:00:00.000Z', periodEndUtc: '2026-12-05T00:00:00.000Z' },
    chainLink: o.chainLink ? { chainIndex: 7, entryHash: sha('chain-entry') } : null,
  };
}

export function packInput(t: SyntheticTenant, o: { coverage?: CoverageOverrides; kinds?: readonly (typeof COVERAGE_DATASETS)[number][]; governance?: Parameters<typeof governanceInputs>[0] } = {}): { input: PackV5Input; run: CommittedRun } {
  const run = committedRun(t, { coverage: o.coverage, kinds: o.kinds });
  const cov = coverageObject(o.coverage ?? {});
  return { run, input: { ctx: PACK_CTX, evidence: evidenceDocument(t, cov), job: run.job, manifests: run.manifests, enterprise: governanceInputs(o.governance) } };
}

export const tenantOf = (cls: 'small' | 'medium' | 'large' | 'xl') => generateTenant(cls);
