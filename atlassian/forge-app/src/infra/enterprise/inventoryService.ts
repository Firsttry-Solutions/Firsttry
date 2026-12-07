/**
 * Reviews and inventory over COMMITTED evidence and bounded administrator reads (R68 objective 4000, slices 2-5). Reads only. No Jira call except the two field-listing GETs of the
 * administrator port, which are supplied only by the administrator-context resolver (never reachable from a scheduled or queue entry). Every view carries its coverage and limitations.
 *  - effectiveAccessReview: the grant analysis of the newest committed run that holds the deep datasets (B1), rebuilt by the same pure builders as the shipped product.
 *  - hygieneView: accounts by type and active state (observed) and groups OBSERVED in permission-scheme grants; membership, last activity and use outside grants are UNKNOWN.
 *  - collectFields / buildSnapshot: bounded paged reads of fields and trashed fields; a read that stops early is PARTIAL with its reason.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { GRANT_LIMITATIONS } from '../../domain/enterprise/grantAnalysis';
import { newestCommittedRuns } from './reportingReaders';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { FIELD_PAGE_SIZE, MAX_FIELD_PAGES, normaliseField, normaliseTrashed, type AccountSection, type FieldEntry } from '../../domain/enterprise/inventory/inventory';

export interface AdminInventoryPort { fields(startAt: number, max: number): Promise<HttpResponseLike>; trashedFields(startAt: number, max: number): Promise<HttpResponseLike> }
export const REVIEW_LIMITATIONS: readonly string[] = Object.freeze([
  'Read from the newest committed collection that holds the deep datasets; anything that run could not read is counted and named, never shown as no access.',
  'Group membership, nested groups, application-role membership and issue-level security are not read.',
  'This is not a certification, an assessment against any standard or a statement about the parts of the site that were not collected.',
]);

type Snap = Extract<Awaited<ReturnType<typeof materializeShardedSnapshot>>, { status: 'OK' }>;
/** The newest committed run that has accounts and projects; with `needGrants` the newest one that also holds the three deep datasets. */
export async function latestRun(kv: KvStore, needGrants: boolean): Promise<{ status: 'OK'; snap: Snap; runCount: number } | { status: 'NONE'; reason: string }> {
  const { probes } = await newestCommittedRuns(kv, 8);
  if (probes.length === 0) return { status: 'NONE', reason: 'NO_COMMITTED_RUN' };
  for (const p of probes) {
    const kinds = new Set(p.manifests.map((m) => m.dataset.datasetKind));
    if (needGrants && !(kinds.has('permissionSchemes') && kinds.has('projectSchemeMapping') && kinds.has('projectRoles'))) continue;
    const s = await materializeShardedSnapshot(kv, p.rec.runId);
    if (s.status === 'OK') return { status: 'OK', snap: s, runCount: probes.length };
  }
  return { status: 'NONE', reason: needGrants ? 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' : 'NO_READABLE_COMMITTED_RUN' };
}

export const MAX_REVIEW_FINDINGS = 200;
export async function effectiveAccessReview(kv: KvStore) {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: r.reason, limitations: REVIEW_LIMITATIONS };
  const g = r.snap.snapshot.accessGrants as { status: string; reason: string | null; schemesRead: number; projectsEvaluated: number; projectsFailed: number; failedByCode: Record<string, number>; projects: any[]; findings: any[]; groupProjectAccess: any[] };
  const cov = r.snap.snapshot.collection.coverage;
  const findings = g.findings.slice(0, MAX_REVIEW_FINDINGS).map((f) => ({ id: f.id, type: f.type, severity: f.severity, title: f.title, detected: f.detected, projectCount: f.appliesTo.length, projectKeys: f.appliesTo.slice(0, 50), why: f.why, investigate: f.investigate }));
  const sev: Record<string, number> = {}; for (const f of g.findings) sev[f.severity] = (sev[f.severity] ?? 0) + 1;
  return {
    status: g.status as 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED', reason: g.reason,
    evidence: { runId: r.snap.probe.rec.runId, runContentHash: r.snap.contentHash, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc, export: 'ft_exportOpen_v1 exports this committed run as a format 5 evidence pack; it verifies offline.' },
    coverage: { projectsEvaluated: g.projectsEvaluated, projectsNotEvaluated: g.projectsFailed, notEvaluatedByReason: g.failedByCode, schemesRead: g.schemesRead, datasets: { projects: cov.projects, permissionSchemes: cov.permissionSchemes, projectSchemeMapping: cov.projectSchemeMapping, projectRoles: cov.projectRoles } },
    summary: { findingsBySeverity: sev, findingsTotal: g.findings.length, findingsShown: findings.length, groupProjectGrants: g.groupProjectAccess.length },
    findings, limitations: [...REVIEW_LIMITATIONS, ...GRANT_LIMITATIONS],
  };
}

export async function accountSectionAndGroups(kv: KvStore): Promise<{ status: 'OK'; runId: string; runContentHash: string; accounts: AccountSection; groupNames: string[] | null } | { status: 'NONE'; reason: string }> {
  const r = await latestRun(kv, false);
  if (r.status === 'NONE') return r;
  const s = r.snap.snapshot; const ub = s.userBreakdown as { atlassian: number; customer: number; app: number; other: number; inactive: number };
  const accState = (s.collection.coverage.accounts?.state ?? 'UNKNOWN') as 'COMPLETE' | 'PARTIAL' | 'UNKNOWN';
  const accounts: AccountSection = { state: accState === 'COMPLETE' ? 'COMPLETE' : accState === 'PARTIAL' ? 'PARTIAL' : 'UNKNOWN', total: s.totals.totalUsers, active: s.totals.activeUsers, inactive: ub.inactive, byType: { atlassian: ub.atlassian, customer: ub.customer, app: ub.app, other: ub.other } };
  const grants = s.accessGrants as { status: string; groupProjectAccess: Array<{ group: string }> };
  const groupNames = grants.status === 'NOT_EVALUATED' ? null : [...new Set(grants.groupProjectAccess.map((x) => x.group))];
  return { status: 'OK', runId: r.snap.probe.rec.runId, runContentHash: r.snap.contentHash, accounts, groupNames };
}

export async function hygieneView(kv: KvStore) {
  const a = await accountSectionAndGroups(kv);
  if (a.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: a.reason };
  return {
    status: 'OK' as const, evidence: { runId: a.runId, runContentHash: a.runContentHash },
    accounts: { ...a.accounts, label: 'OBSERVED_ACCOUNT_STATE', lastActivity: 'UNKNOWN' as const, statement: 'Inactive means the account state reported by Jira. No last-activity or last-login data is read, so an active account may be unused and an inactive one is not a savings figure.' },
    groups: { basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', observedInGrants: a.groupNames === null ? null : a.groupNames.length, names: (a.groupNames ?? []).slice(0, 300), membership: 'UNKNOWN' as const, notObservedInGrants: 'UNKNOWN' as const, statement: 'Only groups that appear in a permission-scheme grant of the collected projects are listed. A group is not listed because it has no member or no use: groups outside grants, their membership and their use in workflows, filters or notifications are not read.' },
  };
}

export interface FieldRead { entries: FieldEntry[]; complete: boolean; reason: string | null; unreadable: number }
async function pages<T>(read: (at: number, max: number) => Promise<HttpResponseLike>, norm: (r: unknown) => T | null): Promise<{ entries: T[]; complete: boolean; reason: string | null; unreadable: number }> {
  const out: T[] = []; let unreadable = 0; let at = 0;
  for (let p = 0; p < MAX_FIELD_PAGES; p++) {
    const r = await read(at, FIELD_PAGE_SIZE);
    if (!r.ok) return { entries: out, complete: false, reason: r.status === 429 ? 'RATE_LIMITED' : `HTTP_${r.status}`, unreadable };
    const b = (await r.json()) as { values?: unknown[]; isLast?: boolean; total?: number } | null;
    const vs = Array.isArray(b?.values) ? (b as { values: unknown[] }).values : null;
    if (vs === null) return { entries: out, complete: false, reason: 'RESPONSE_SHAPE_UNEXPECTED', unreadable };
    for (const v of vs) { const n = norm(v); if (n === null) unreadable++; else out.push(n); }
    at += vs.length;
    if (b?.isLast === true || vs.length === 0) return { entries: out, complete: b?.isLast === true, reason: b?.isLast === true ? null : 'EMPTY_PAGE_BEFORE_LAST', unreadable };
  }
  return { entries: out, complete: false, reason: 'PAGE_LIMIT', unreadable };
}
export const collectFields = (port: AdminInventoryPort) => pages((a, m) => port.fields(a, m), normaliseField) as Promise<FieldRead>;
export const collectTrashed = (port: AdminInventoryPort) => pages((a, m) => port.trashedFields(a, m), normaliseTrashed);
