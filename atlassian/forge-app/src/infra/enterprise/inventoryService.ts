/**
 * Reviews and inventory over COMMITTED evidence and bounded administrator reads (R68 objective 4000, slices 2-5). Reads only. No Jira call except the two field-listing GETs of the
 * administrator port, which are supplied only by the administrator-context resolver (never reachable from a scheduled or queue entry). Every view carries its coverage and limitations.
 *  - effectiveAccessReview: the grant analysis of the newest committed run that holds the deep datasets (B1), rebuilt by the same pure builders as the shipped product.
 *  - hygieneView: accounts by type and active state (observed) and groups OBSERVED in permission-scheme grants; membership, last activity and use outside grants are UNKNOWN.
 *  - collectFields / buildSnapshot: bounded paged reads of fields and trashed fields; a read that stops early is PARTIAL with its reason.
 */
import { authorityNotice, authorityOfRunManifests } from '../../domain/enterprise/collection/authority';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { GRANT_LIMITATIONS } from '../../domain/enterprise/grantAnalysis';
import { newestCommittedRuns, passedOver, hasPermissionDatasets } from './reportingReaders';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { FIELD_PAGE_SIZE, MAX_FIELD_PAGES, PAGES_PER_STEP, normaliseField, normaliseGroup, normaliseIssueType, normaliseTrashed, type AccountSection, type FieldEntry, type GroupEntry, type IssueTypeEntry, type SchemeEntry } from '../../domain/enterprise/inventory/inventory';
import { isStorageReadStop } from '../../domain/enterprise/chunkAddress';
import { appendBatch, type DraftSide } from './inventoryStore';

export interface AdminInventoryPort { fields(startAt: number, max: number): Promise<HttpResponseLike>; trashedFields(startAt: number, max: number): Promise<HttpResponseLike>; groups(startAt: number, max: number): Promise<HttpResponseLike>; issueTypes(): Promise<HttpResponseLike>; filters(startAt: number, max: number): Promise<HttpResponseLike>; dashboards(startAt: number, max: number): Promise<HttpResponseLike> }
export const REVIEW_LIMITATIONS: readonly string[] = Object.freeze([
  'Read from the most recent committed collection that holds the deep datasets (when a newer collection was passed over, the display names it and the reason first); anything that run could not read is counted and named, never shown as no access.',
  'Group membership, nested groups, application-role membership and issue-level security are not read.',
  'This is not a certification, an assessment against any standard or a statement about the parts of the site that were not collected.',
]);

type Snap = Extract<Awaited<ReturnType<typeof materializeShardedSnapshot>>, { status: 'OK' }>;
/** The newest committed run that has accounts and projects; with `needGrants` the newest one that also holds the three deep datasets. */
/** `newerRunsSkipped` names every NEWER committed run that was passed over (no deep datasets / not readable, with the reason), so a screen never presents an older run as the latest without saying so. */
export interface SkippedRun { readonly runId: string; readonly reason: string }
export async function latestRun(kv: KvStore, needGrants: boolean): Promise<{ status: 'OK'; snap: Snap; runCount: number; newerRunsSkipped: readonly SkippedRun[] } | { status: 'NONE'; reason: string; newerRunsSkipped: readonly SkippedRun[] }> {
  // needGrants: only full runs count toward the 8 (light runs are named as passed over, never cut off before the filter)
  const res = await newestCommittedRuns(kv, 8, needGrants ? { match: hasPermissionDatasets, noMatchReason: 'NO_DEEP_DATASETS' } : {}); const { probes } = res;
  if (probes.length === 0) { const real = res.dropped.filter((d) => d.reason !== 'NO_DEEP_DATASETS').length; return { status: 'NONE', reason: real > 0 ? 'NO_USABLE_COMMITTED_RUN' : res.dropped.length > 0 ? 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' : 'NO_COMMITTED_RUN', newerRunsSkipped: res.dropped.map((d) => ({ runId: d.runId, reason: d.reason })) }; }
  const extra = new Map<string, string>(); const done = (shown: string | null) => passedOver(res, shown, extra);
  for (const p of probes) {
    const kinds = new Set(p.manifests.map((m) => m.dataset.datasetKind));
    if (needGrants && !(kinds.has('permissionSchemes') && kinds.has('projectSchemeMapping') && kinds.has('projectRoles'))) { extra.set(p.rec.runId, 'NO_DEEP_DATASETS'); continue; }
    const s = await materializeShardedSnapshot(kv, p.rec.runId);   // a storage-read pause propagates from here (named by the caller), it is never read as "this run is unreadable"
    if (s.status === 'OK') return { status: 'OK', snap: s, runCount: probes.length, newerRunsSkipped: done(p.rec.runId) };
    extra.set(p.rec.runId, s.reason);
  }
  return { status: 'NONE', reason: needGrants ? 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' : 'NO_READABLE_COMMITTED_RUN', newerRunsSkipped: done(null) };
}

export const MAX_REVIEW_FINDINGS = 200;
export async function effectiveAccessReview(kv: KvStore) {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: r.reason, newerRunsSkipped: r.newerRunsSkipped, limitations: REVIEW_LIMITATIONS };
  const g = r.snap.snapshot.accessGrants as { status: string; reason: string | null; schemesRead: number; projectsEvaluated: number; projectsFailed: number; failedByCode: Record<string, number>; projects: any[]; findings: any[]; groupProjectAccess: any[] };
  const cov = r.snap.snapshot.collection.coverage;
  const findings = g.findings.slice(0, MAX_REVIEW_FINDINGS).map((f) => ({ id: f.id, type: f.type, severity: f.severity, title: f.title, detected: f.detected, projectCount: f.appliesTo.length, projectKeys: f.appliesTo.slice(0, 50), why: f.why, investigate: f.investigate }));
  const sev: Record<string, number> = {}; for (const f of g.findings) sev[f.severity] = (sev[f.severity] ?? 0) + 1;
  return {
    status: g.status as 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED', reason: g.reason,
    evidence: { runId: r.snap.probe.rec.runId, runContentHash: r.snap.contentHash, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc, newerRunsSkipped: r.newerRunsSkipped, export: 'ft_exportOpen_v1 exports this committed run as a format 5 evidence pack; it verifies offline.' },
    coverage: { projectsEvaluated: g.projectsEvaluated, projectsNotEvaluated: g.projectsFailed, notEvaluatedByReason: g.failedByCode, schemesRead: g.schemesRead, datasets: { projects: cov.projects, permissionSchemes: cov.permissionSchemes, projectSchemeMapping: cov.projectSchemeMapping, projectRoles: cov.projectRoles } },
    summary: { findingsBySeverity: sev, findingsTotal: g.findings.length, findingsShown: findings.length, groupProjectGrants: g.groupProjectAccess.length },
    findings, limitations: [...REVIEW_LIMITATIONS, ...GRANT_LIMITATIONS],
  };
}

export async function accountSectionAndGroups(kv: KvStore): Promise<{ status: 'OK'; runId: string; runContentHash: string; collectedAtUtc: string; accounts: AccountSection; groupNames: string[] | null; newerRunsSkipped: readonly SkippedRun[] } | { status: 'NONE'; reason: string; newerRunsSkipped: readonly SkippedRun[] }> {
  const r = await latestRun(kv, false);
  if (r.status === 'NONE') return r;
  const s = r.snap.snapshot; const ub = s.userBreakdown as { atlassian: number; customer: number; app: number; other: number; inactive: number };
  const accState = (s.collection.coverage.accounts?.state ?? 'UNKNOWN') as 'COMPLETE' | 'PARTIAL' | 'UNKNOWN';
  const accounts: AccountSection = { state: accState === 'COMPLETE' ? 'COMPLETE' : accState === 'PARTIAL' ? 'PARTIAL' : 'UNKNOWN', total: s.totals.totalUsers, active: s.totals.activeUsers, inactive: ub.inactive, byType: { atlassian: ub.atlassian, customer: ub.customer, app: ub.app, other: ub.other } };
  const grants = s.accessGrants as { status: string; groupProjectAccess: Array<{ group: string }> };
  const groupNames = grants.status === 'NOT_EVALUATED' ? null : [...new Set(grants.groupProjectAccess.map((x) => x.group))];
  return { status: 'OK', runId: r.snap.probe.rec.runId, runContentHash: r.snap.contentHash, collectedAtUtc: s.collection.collectedAtUtc as string, accounts, groupNames, newerRunsSkipped: r.newerRunsSkipped };
}

export async function hygieneView(kv: KvStore) {
  const a = await accountSectionAndGroups(kv);
  if (a.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: a.reason, newerRunsSkipped: a.newerRunsSkipped };
  return {
    status: 'OK' as const, evidence: { runId: a.runId, runContentHash: a.runContentHash, collectedAtUtc: a.collectedAtUtc, newerRunsSkipped: a.newerRunsSkipped }, dataAvailability: ACCOUNT_DATA_SOURCES,
    accounts: { ...a.accounts, label: 'OBSERVED_ACCOUNT_STATE', lastActivity: 'UNKNOWN' as const, statement: 'Inactive means the account state reported by Jira. No last-activity or last-login data is read, so an active account may be unused and an inactive one is not a savings figure.' },
    groups: { basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', observedInGrants: a.groupNames === null ? null : a.groupNames.length, names: (a.groupNames ?? []).slice(0, 300), membership: 'UNKNOWN' as const, notObservedInGrants: 'UNKNOWN' as const, statement: 'Only groups that appear in a permission-scheme grant of the collected projects are listed. A group is not listed because it has no member or no use: groups outside grants, their membership and their use in workflows, filters or notifications are not read.' },
  };
}

export type SideStep = { side: DraftSide; pause: 'TIME_BUDGET' | 'RATE_LIMITED' | null; retryAfterSeconds: number | null; pagesRead: number };
/**
 * Advances ONE list by reading pages from its checkpoint until it is done, the time budget is spent, or Jira asks to wait. Entries read in this call are stored as the next chunks of the dataset
 * BEFORE the checkpoint moves, so a checkpoint never points at data that is not stored. 429 pauses without counting as a failure; any other HTTP failure is retried on later calls and after
 * three in a row the list is closed as PARTIAL with its reason; an unexpected shape closes it at once. A closed list is never COMPLETE unless the last page said so.
 */
export async function advanceSide<T>(kv: KvStore, datasetId: string, side: DraftSide, read: (at: number, max: number) => Promise<HttpResponseLike>, norm: (r: unknown) => T | null, outOfTime: () => boolean): Promise<SideStep & { error: string | null }> {
  if (side.done) return { side, pause: null, retryAfterSeconds: null, pagesRead: 0, error: null };
  const items: T[] = []; let unreadable = side.unreadable, at = side.nextStartAt, pages = 0, done = false, reason: string | null = side.reason, failures = side.failures;
  let pause: SideStep['pause'] = null, retry: number | null = null;
  for (let guard = 0; guard < PAGES_PER_STEP; guard++) {
    if (outOfTime()) { pause = 'TIME_BUDGET'; break; }
    const r = await read(at, FIELD_PAGE_SIZE);
    if (!r.ok) {
      if (r.status === 429) { pause = 'RATE_LIMITED'; const ra = Number(r.headers.get('Retry-After')); retry = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 3600) : 60; break; }
      failures++; reason = `HTTP_${r.status}`;
      if (failures >= 3) done = true; else pause = 'TIME_BUDGET';
      break;
    }
    failures = 0; reason = null;
    const b = (await r.json()) as { values?: unknown[]; isLast?: boolean } | null;
    const vs = Array.isArray(b?.values) ? (b as { values: unknown[] }).values : null;
    if (vs === null) { done = true; reason = 'RESPONSE_SHAPE_UNEXPECTED'; break; }
    pages++;
    for (const v of vs) { const n = norm(v); if (n === null) unreadable++; else items.push(n); }
    at += vs.length;
    if (b?.isLast === true) { done = true; reason = null; break; }
    if (vs.length === 0) { done = true; reason = 'EMPTY_PAGE_BEFORE_LAST'; break; }
    if (at >= MAX_FIELD_PAGES * FIELD_PAGE_SIZE) { done = true; reason = 'PAGE_LIMIT'; break; }
    if (guard === PAGES_PER_STEP - 1) pause = 'TIME_BUDGET';   // the step is full: continue in the next call
  }
  const stored = await appendBatch(kv, datasetId, items, side.chunks.length);
  if (stored.ok === false) return { side, pause: null, retryAfterSeconds: null, pagesRead: pages, error: stored.errors[0] ?? 'CHUNK_PACK_FAILED' };
  return { side: { nextStartAt: at, done, count: side.count + items.length, unreadable, reason, failures, chunks: [...side.chunks, ...stored.refs] }, pause: done ? null : pause, retryAfterSeconds: retry, pagesRead: pages, error: null };
}
export const advanceFields = (kv: KvStore, id: string, side: DraftSide, port: AdminInventoryPort, outOfTime: () => boolean) => advanceSide<FieldEntry>(kv, id, side, (a, m) => port.fields(a, m), normaliseField, outOfTime);
export const advanceGroups = (kv: KvStore, id: string, side: DraftSide, port: AdminInventoryPort, outOfTime: () => boolean) => advanceSide<GroupEntry>(kv, id, side, (a, m) => port.groups(a, m), normaliseGroup, outOfTime);
/** /issuetype is not paged: its array is presented as one last page, so the same checkpointed step logic applies. */
export const advanceIssueTypes = (kv: KvStore, id: string, side: DraftSide, port: AdminInventoryPort, outOfTime: () => boolean) => advanceSide<IssueTypeEntry>(kv, id, side, async (a) => {
  if (a > 0) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ values: [], isLast: true }), text: async () => '' } as unknown as HttpResponseLike;
  const r = await port.issueTypes();
  return { ok: r.ok, status: r.status, headers: r.headers, json: async () => { const b = await r.json(); return { values: Array.isArray(b) ? b : null, isLast: true }; } } as unknown as HttpResponseLike;
}, normaliseIssueType, outOfTime);
export const advanceTrashed = (kv: KvStore, id: string, side: DraftSide, port: AdminInventoryPort, outOfTime: () => boolean) => advanceSide(kv, id, side, (a, m) => port.trashedFields(a, m), normaliseTrashed, outOfTime);

// ---- dependency intelligence, drift monitor, health (R68 objective 4000: XP03/XP04/XP05/XP08) -------------------------------------------------------------------------------------------
import type { ProjectAccess } from '../../domain/enterprise/grantAnalysis';
import { readCampaignPriority } from './healthPriorityReader';
import { ORDERING_BASIS } from '../../domain/enterprise/inventory/healthPriority';
import type { CampaignRecordReader } from './decisionPorts';
import { dependencyView, groupUsage, healthQueue, impactOf, HEALTH_STATEMENT, type ImpactKind } from '../../domain/enterprise/inventory/health';
import { ACCOUNT_DATA_SOURCES, catalogCandidates, fieldCandidates } from '../../domain/enterprise/inventory/inventory';
import { listIndex, readSnapshot } from './inventoryStore';
import { descriptorOfRun } from './collectionEvaluation';
import { computeDrift, DRIFT_LIMITATIONS, DIRECTION_RULES, DIRECTION_NOT_EVALUATED } from '../../domain/enterprise/drift/driftEngine';
import { comparableSubsetHash, validateComparableSubset, type CommittedEvidenceDescriptor, type PermissionFacts } from '../../domain/enterprise/drift/comparableSubset';

/** Group entries are ordered exactly as `validateComparableSubset` requires (`name NUL via`); ordering by plain `name + via` differs when one name is a prefix of another (for example `dev` and `dev-ops`) and made the whole run unreadable for drift. */
const groupOrder = (g: { name: string; via: string }): string => `${g.name}\u0000${g.via}`;
export const permissionFactsOf = (p: ProjectAccess['browse']): PermissionFacts => ({ anyone: p.anyone, anyLoggedIn: p.anyLoggedIn, customerPortalOnly: p.customerPortalOnly, applicationRoles: [...p.applicationRoles].sort(), roles: [...p.roles].sort(), dynamicHolders: [...p.dynamicHolders].sort(), groups: [...p.groups].map((g) => ({ name: g.name, via: g.via })).sort((a, b) => (groupOrder(a) < groupOrder(b) ? -1 : groupOrder(a) > groupOrder(b) ? 1 : 0)), directUserGrants: p.directUserGrants, roleUserActors: p.roleUserActors });

/** The newest committed run with the deep datasets: its evaluated projects (as the grant analysis builds them) and its coverage. */
export async function deepRun(kv: KvStore) {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return r;
  const g = r.snap.snapshot.accessGrants as { projects: ProjectAccess[]; projectsFailed: number; findings: Array<{ severity: string }> };
  const cov = r.snap.snapshot.collection.coverage;
  return { status: 'OK' as const, newerRunsSkipped: r.newerRunsSkipped, runId: r.snap.probe.rec.runId, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc as string, contentHash: r.snap.contentHash, projects: g.projects, projectsFailed: g.projectsFailed, findings: g.findings, schemesRead: (g as unknown as { schemesRead: number }).schemesRead,
    datasetStates: Object.fromEntries(['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'].map((k) => [k, String(cov[k]?.state ?? 'UNKNOWN')])) as Record<string, string> };
}

export async function dependencyIntel(kv: KvStore, query: { kind: ImpactKind; name: string } | null) {
  const r = await deepRun(kv);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: r.reason, newerRunsSkipped: r.newerRunsSkipped };
  const evidence = { runId: r.runId, runContentHash: r.contentHash, collectedAtUtc: r.collectedAtUtc, newerRunsSkipped: r.newerRunsSkipped };
  const assigned = new Set(r.projects.map((p) => p.schemeId)).size;
  // Schemes read minus schemes assigned to an evaluated project. A candidate only when every project was evaluated: a scheme may be used by a project that could not be read.
  const schemeUse = { read: r.schemesRead, assignedToEvaluatedProjects: assigned, notAssignedCandidates: r.projectsFailed === 0 && r.schemesRead >= assigned ? r.schemesRead - assigned : null, projectsNotEvaluated: r.projectsFailed };
  if (query) return { status: 'OK' as const, evidence, impact: { kind: query.kind, name: query.name, ...impactOf(r.projects, query.kind, query.name, r.projectsFailed), ...(query.kind === 'GROUP' ? { usage: groupUsage(r.projects, query.name, r.projectsFailed) } : {}) } };
  return { status: 'OK' as const, evidence, view: dependencyView(r.projects, r.projectsFailed), schemeUse };
}

/** The deep descriptor of a run: the committed descriptor plus the evaluated projects' permission facts, so the EXISTING drift engine compares grants as well as projects and accounts. */
export type DeepDescriptorOutcome = { status: 'OK'; descriptor: CommittedEvidenceDescriptor } | { status: 'UNREADABLE'; code: 'RUN_NOT_READABLE' };
/** A run whose chunks expired, no longer verify or are missing is UNREADABLE (typed, so the caller reports it and never compares it). */
export async function deepDescriptorOutcome(kv: KvStore, runId: string, nowIso: string): Promise<DeepDescriptorOutcome> {
  try { const d = await deepDescriptor(kv, runId, nowIso); return d ? { status: 'OK', descriptor: d } : { status: 'UNREADABLE', code: 'RUN_NOT_READABLE' }; } catch (e) { if (isStorageReadStop(e)) throw e;  return { status: 'UNREADABLE', code: 'RUN_NOT_READABLE' }; }
}
/** `schemeIds`: fill each project's permission scheme id from the stored grant analysis of the SAME run (policy enforcement only: it must name the exact scheme of a grant). Default OFF so every comparison keeps its existing subset and hash. */
/** D07/D09: a descriptor read whose failure is a NAMED outcome (never a silently discarded error): `descriptor` is null with `failure` set when the read threw. */
export async function deepDescriptorChecked(read: () => Promise<CommittedEvidenceDescriptor | null>): Promise<{ readonly descriptor: CommittedEvidenceDescriptor | null; readonly failure: string | null }> {
  try { return { descriptor: await read(), failure: null }; } catch (e) { return { descriptor: null, failure: isStorageReadStop(e) ? String((e as { code: string }).code) : e instanceof Error && e.name ? `READ_${e.name.toUpperCase()}` : 'READ_ERROR' }; }
}
export async function deepDescriptor(kv: KvStore, runId: string, nowIso: string, opts: { readonly schemeIds?: boolean } = {}): Promise<CommittedEvidenceDescriptor | null> {
  const base = await descriptorOfRun(kv, runId, nowIso); if (!base) return null;
  const snap = await materializeShardedSnapshot(kv, runId); if (snap.status !== 'OK') return null;
  const g = snap.snapshot.accessGrants as { projects: ProjectAccess[] };
  const idByKey = new Map(base.subset.projects.map((p) => [p.keyLabel, p.projectId]));
  const projectAccess = g.projects.flatMap((p) => { const id = idByKey.get(p.key); return id ? [{ projectId: id, browse: permissionFactsOf(p.browse), administer: permissionFactsOf(p.administer) }] : []; }).sort((a, b) => (a.projectId < b.projectId ? -1 : 1));
  const schemeOf = new Map(g.projects.map((p) => [p.key, p.schemeId]));
  const projects = opts.schemeIds === true ? base.subset.projects.map((p) => { const sid = p.keyLabel === null ? undefined : schemeOf.get(p.keyLabel); return typeof sid === 'string' && /^[0-9]{1,10}$/.test(sid) ? { ...p, schemeId: sid } : p; }) : base.subset.projects;
  const subset = validateComparableSubset({ ...base.subset, projects, projectAccess });
  if (!subset.ok) return null;
  return { ...base, subset: subset.value, subsetHash: comparableSubsetHash(subset.value), ref: { ...base.ref, contentHash: comparableSubsetHash(subset.value) } };
}

export const MAX_DRIFT_ITEMS_SHOWN = 50;
export const SCHEDULED_DRIFT_NOTE = 'Scheduled comparisons come from the existing scheduler (opt-in collection switch, licence-gated, app identity only, no user identity) and cover only what the app itself can see: projects and account totals. Permission grants cannot be collected by the app identity in this build (the deep datasets are administrator-initiated), so there is no scheduled grant drift; whether the app identity could read them is UNVERIFIED hosted.';
/** The drift records the scheduled evaluation already wrote (event DRIFT, same drift engine), newest first. Bounded scan; a record that fails validation is skipped. */
export async function scheduledDriftHistory(kv: KvStore, limit = 10) {
  const prefix = KEY_FAMILIES.POLICY_EVAL.prefix; const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length < 400);
  const out: Array<{ createdAtUtc: string; runId: string; previousRunId: string; status: string; summary: unknown; notices: unknown }> = [];
  for (const k of keys) {
    const v = await kv.get(k) as { payload?: Record<string, unknown>; createdAtUtc?: string } | undefined;
    const pl = v?.payload; if (!pl || pl.event !== 'DRIFT') continue;
    out.push({ createdAtUtc: String(v?.createdAtUtc ?? ''), runId: String(pl.runId), previousRunId: String(pl.previousRunId), status: String(pl.status), summary: pl.summary ?? null, notices: Array.isArray(pl.notices) ? (pl.notices as unknown[]).slice(0, 5) : [] });
  }
  out.sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : -1));
  return { note: SCHEDULED_DRIFT_NOTE, records: out.slice(0, limit), total: out.length };
}
/** On-demand drift between the two newest committed runs WITH deep datasets of the SAME context (like with like), by the existing drift engine. Not a schedule and not continuous. */
export async function driftMonitor(kv: KvStore, nowIso: string) {
  const scheduled = await scheduledDriftHistory(kv);
  const deepView = await deepDrift(kv, nowIso);
  return { ...deepView, scheduled };
}
async function deepDrift(kv: KvStore, nowIso: string) {
  const res = await newestCommittedRuns(kv, 8, { match: hasPermissionDatasets, noMatchReason: 'NO_DEEP_DATASETS' }); const deep = res.probes;
  const extra = new Map<string, string>();
  const evidence = { runId: deep[0] ? deep[0].rec.runId : null, collectedAtUtc: deep[0] ? deep[0].run.createdAtUtc : null, newerRunsSkipped: passedOver(res, deep[0] ? deep[0].rec.runId : null, extra) };
  if (deep.length < 2) return { evidence, status: 'NOT_AVAILABLE' as const, reason: deep.length === 0 ? 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' : 'ONLY_ONE_RUN_WITH_DEEP_DATASETS', deepRuns: deep.length };
  const newer = deep[0], older = deep.find((p, k) => k > 0 && p.run.collectionContext === newer.run.collectionContext && authorityOfRunManifests(p.manifests) === authorityOfRunManifests(newer.manifests));   // S1b: same context AND same authority
  if (!older) return { evidence, status: 'NOT_AVAILABLE' as const, reason: 'NO_COMPARABLE_CONTEXT', deepRuns: deep.length };
  // A run whose stored chunks expired or no longer verify must not turn the whole view into an error: it is reported as not readable and nothing is compared.
  const read = async (runId: string) => { const o = await deepDescriptorOutcome(kv, runId, nowIso); return o.status === 'OK' ? o.descriptor : null; };
  const a = await read(older.rec.runId), b = await read(newer.rec.runId);
  if (!a || !b) return { evidence, status: 'NOT_AVAILABLE' as const, reason: 'RUN_NOT_READABLE', deepRuns: deep.length };
  const d = computeDrift(a, b);
  return { evidence, status: d.status, authority: authorityOfRunManifests(newer.manifests), authorityNotice: authorityNotice(authorityOfRunManifests(newer.manifests)), from: { runId: older.rec.runId, collectedAtUtc: older.run.createdAtUtc }, to: { runId: newer.rec.runId, collectedAtUtc: newer.run.createdAtUtc }, driftHash: d.driftHash, summary: d.summary,
    itemsShown: Math.min(d.items.length, MAX_DRIFT_ITEMS_SHOWN), itemsTotal: d.items.length + d.omittedItems, items: d.items.slice(0, MAX_DRIFT_ITEMS_SHOWN).map((x) => ({ change: x.change, entity: x.entity, direction: x.direction, projectId: x.projectId, permission: x.permission, subject: x.subject })),
    notices: d.notices.slice(0, 20).map((n) => ({ category: n.category, code: n.code, projectId: n.projectId, dataset: n.dataset })), directionRules: DIRECTION_RULES, directionNotEvaluated: DIRECTION_NOT_EVALUATED, limitations: [...DRIFT_LIMITATIONS, 'On-demand comparison of two committed runs; no schedule runs it and nothing says who made a change.'] };
}

export async function healthView(kv: KvStore, nowMs: number, campaigns?: CampaignRecordReader) {
  const deep = await deepRun(kv);
  const campaign = await readCampaignPriority(campaigns);
  const acc = await accountSectionAndGroups(kv);
  const idx = (await listIndex(kv)).entries; const last = idx.length > 0 ? await readSnapshot(kv, idx[idx.length - 1]) : null;
  const cand = last && last.fields ? fieldCandidates(last.fields, nowMs) : null;
  const cc = last && last.payload.catalogs ? catalogCandidates(last.groupCatalogue ?? null, last.payload.groups.state === 'UNKNOWN' || last.payload.groups.totalObserved > last.payload.groups.names.length ? null : last.payload.groups.names, last.issueTypes ?? null) : null;
  const dep = deep.status === 'OK' ? dependencyView(deep.projects) : null;
  const sev: Record<string, number> = {}; if (deep.status === 'OK') for (const f of deep.findings) sev[f.severity] = (sev[f.severity] ?? 0) + 1;
  const queue = healthQueue({
    campaign, nowMs, run: deep.status === 'OK' ? { collectedAtMs: Date.parse(deep.collectedAtUtc), datasetStates: deep.datasetStates } : null,
    findingsBySeverity: deep.status === 'OK' ? sev : null, projectsNotEvaluated: deep.status === 'OK' ? deep.projectsFailed : 0,
    sharedSchemes: dep ? dep.schemes.map((s) => ({ name: s.name, projectCount: s.projectCount })) : [],
    accounts: acc.status === 'OK' ? { total: acc.accounts.total, inactive: acc.accounts.inactive, state: acc.accounts.state } : null,
    inventory: last ? { duplicates: cand ? cand.duplicateNameCandidates.length : 0, noScreen: cand ? cand.noScreenCandidates.length : 0, fieldsState: last.payload.fields.state, seq: last.payload.seq, groupsNotInGrants: cc && cc.groupsNotInGrants ? cc.groupsNotInGrants.length : null, duplicateIssueTypes: cc ? cc.duplicateIssueTypes.length : 0 } : null,
  });
  return { status: 'OK' as const, statement: HEALTH_STATEMENT, orderingBasis: ORDERING_BASIS, campaignPriority: { status: campaign.status, reviewableItems: campaign.reviewableCount, truncated: campaign.truncated }, items: queue.slice(0, 50), itemsTotal: queue.length, evidence: deep.status === 'OK' ? { runId: deep.runId, collectedAtUtc: deep.collectedAtUtc, newerRunsSkipped: deep.newerRunsSkipped } : { runId: null, collectedAtUtc: null, newerRunsSkipped: deep.newerRunsSkipped },
    financial: { inactiveAccountsObserved: acc.status === 'OK' ? acc.accounts.inactive : null, estimatedSavings: 'UNKNOWN' as const, reason: 'Licence seat counts, product access and price are not read (they need a scope that is not granted); inactive means account state, not unused.' } };
}

/** The permission schemes of the newest deep run (id, name, number of projects using it), for the inventory snapshot. Counts come from the evaluated projects only. */
export async function schemesOfDeepRun(kv: KvStore): Promise<{ complete: boolean; reason: string | null; items: SchemeEntry[] } | null> {
  const d = await deepRun(kv);
  if (d.status !== 'OK') return null;
  const m = new Map<string, SchemeEntry>();
  for (const p of d.projects) { const k = p.schemeId; const cur = m.get(k); m.set(k, { i: k, n: p.schemeName.slice(0, 120), p: (cur?.p ?? 0) + 1 }); }
  return { complete: d.projectsFailed === 0, reason: d.projectsFailed > 0 ? 'PROJECTS_NOT_EVALUATED' : null, items: [...m.values()] };
}

// ---- filters and dashboards (bounded single read, not stored) ------------------------------------------------------------------------------------------------------------------
import { normaliseShared, summariseSharing, type SharedItem, type SharingKind, type SharingSection } from '../../domain/enterprise/inventory/sharing';
/** Reads one paged list for at most PAGES_PER_STEP pages inside the time budget. A list that does not finish is PARTIAL with its reason, never COMPLETE. */
async function readShared(kind: SharingKind, read: (a: number, m: number) => Promise<HttpResponseLike>, outOfTime: () => boolean): Promise<SharingSection> {
  const items: SharedItem[] = []; let at = 0, unreadable = 0, total: number | null = null, complete = false, reason: string | null = null;
  for (let page = 0; page < PAGES_PER_STEP; page++) {
    if (outOfTime()) { reason = 'TIME_BUDGET'; break; }
    const r = await read(at, FIELD_PAGE_SIZE);
    if (!r.ok) { reason = r.status === 429 ? 'RATE_LIMITED' : `HTTP_${r.status}`; break; }
    const b = (await r.json()) as { values?: unknown[]; isLast?: boolean; total?: number } | null;
    if (!Array.isArray(b?.values)) { reason = 'RESPONSE_SHAPE_UNEXPECTED'; break; }
    if (typeof b?.total === 'number') total = b.total;
    for (const v of b.values) { const n = normaliseShared(v); if (n === null) unreadable++; else items.push(n); }
    at += b.values.length;
    if (b.isLast === true) { complete = true; break; }
    if (b.values.length === 0) { reason = 'EMPTY_PAGE_BEFORE_LAST'; break; }
    if (page === PAGES_PER_STEP - 1) reason = 'PAGE_BUDGET';
  }
  return summariseSharing(kind, items, { complete, reason: complete ? null : reason, unreadable, totalReported: total, notRead: items.length === 0 && !complete && unreadable === 0 && reason !== null && reason !== 'PAGE_BUDGET' && reason !== 'TIME_BUDGET' });
}
export async function sharingInventory(port: AdminInventoryPort, outOfTime: () => boolean) {
  const filters = await readShared('FILTER', (a, m) => port.filters(a, m), outOfTime);
  const dashboards = await readShared('DASHBOARD', (a, m) => port.dashboards(a, m), outOfTime);
  return { filters, dashboards };
}

// ---- per-project configuration review (from the newest deep committed run) --------------------------------------------------------------------------------------------------
export async function projectReview(kv: KvStore, key: string) {
  const r = await deepRun(kv);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: r.reason, newerRunsSkipped: r.newerRunsSkipped };
  const p = r.projects.find((x) => x.key === key);
  const evidence = { runId: r.runId, runContentHash: r.contentHash, collectedAtUtc: r.collectedAtUtc, newerRunsSkipped: r.newerRunsSkipped };
  if (!p) return { status: 'PROJECT_NOT_EVALUATED' as const, evidence, key, projectsEvaluated: r.projects.length, projectsNotEvaluated: r.projectsFailed };
  const slim = (a: ProjectAccess['browse']) => ({ anyone: a.anyone, anyLoggedIn: a.anyLoggedIn, applicationRoles: [...a.applicationRoles].sort(), customerPortalOnly: a.customerPortalOnly, groups: a.groups.slice(0, 50), roles: a.roles.slice(0, 50), directUserGrants: a.directUserGrants, dynamicHolders: a.dynamicHolders });
  const findings = r.findings.filter((f: any) => Array.isArray(f.appliesTo) && f.appliesTo.includes(key)).slice(0, 20).map((f: any) => ({ severity: f.severity, title: f.title, detected: f.detected, investigate: f.investigate }));
  return { status: 'OK' as const, evidence, project: { key: p.key, name: p.name, style: p.style, schemeName: p.schemeName }, browse: slim(p.browse), administer: slim(p.administer), findings };
}
