/**
 * Access intelligence over STORED, committed evidence (R77). Reads only: no Jira call, no collection, no write. Every answer states the run(s) it came from and what the run could not establish.
 *  - effectiveAccess: AI-1, the newest committed run with the deep datasets, through the pure lenses of `domain/enterprise/access/accessIntelligence`.
 *  - accessAsOf: AI-2, the nearest readable deep runs around a UTC day.
 *  - compareAccessRuns: AI-3/AI-4, the EXISTING drift engine over two deep runs of one context, with the attribution slot on every item.
 *  - utilisationReview: AI-5, account counts per retained run.
 */
import { authorityNotice, authorityOfRunManifests, parseAuthority, type CollectionAuthority } from '../../domain/enterprise/collection/authority';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { chunkKey } from '../../domain/enterprise/storageKeys';
import { verifyManifestAsync, type ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../domain/enterprise/publication';
import { computeDrift } from '../../domain/enterprise/drift/driftEngine';
import { newestCommittedRuns, type RunProbe } from './reportingReaders';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { deepDescriptorOutcome, latestRun } from './inventoryService';
import type { ProjectAccess } from '../../domain/enterprise/grantAnalysis';
import { GRANT_LIMITATIONS } from '../../domain/enterprise/grantAnalysis';
import { NOT_EVALUATED, PAGE_SIZE, cursorBinding, lensRows, pageOf, parseCursor, factsHashOf, rowsOfProject, type LensQuery } from '../../domain/enterprise/access/accessIntelligence';
import { AS_OF_LIMITATIONS, DAY_MS, DEFAULT_RETENTION_DAYS, decideAsOf, type Obs } from '../../domain/enterprise/access/pointInTime';
import { UNKNOWN_ATTRIBUTION, type Attribution } from '../../domain/enterprise/access/attribution';
import { coverageOf, type ExtendedState, type RunCoverage } from '../../domain/enterprise/access/accessCoverage';
import { extendedDatasetKey } from '../../domain/enterprise/storageKeys';
import { MAX_SERIES, seriesOf, type AccountCounts, type RunPoint } from '../../domain/enterprise/access/utilisation';

type OkProbe = Extract<RunProbe, { status: 'OK' }>;
export const MAX_RUNS_LISTED = 50;
export const MAX_RUN_READ_ATTEMPTS = 10;
export const MAX_COMPARE_ITEMS = 5000;
export const COMPARE_PAGE = 50;

const isDeep = (p: OkProbe) => { const k = new Set(p.manifests.map((m) => m.dataset.datasetKind)); return k.has('permissionSchemes') && k.has('projectSchemeMapping') && k.has('projectRoles'); };
/** S1b: `authority` is DERIVED at read time from the stored context and dataset kinds (never stored, never a grant); `authorityNotice` is the plain-language qualification (app-principal breadth is never end-user access). */
export interface RunInfo { readonly runId: string; readonly collectedAtUtc: string; readonly context: string; readonly deep: boolean; readonly authority: CollectionAuthority; readonly authorityNotice: string | null }
export async function listRuns(kv: KvStore): Promise<{ runs: RunInfo[]; probes: OkProbe[]; truncated: boolean }> {
  const { probes, truncated } = await newestCommittedRuns(kv, MAX_RUNS_LISTED, { exhaustive: true });
  return { runs: probes.map((p) => ({ runId: p.rec.runId, collectedAtUtc: p.run.createdAtUtc, context: String(p.run.collectionContext), deep: isDeep(p), authority: authorityOfRunManifests(p.manifests), authorityNotice: authorityNotice(authorityOfRunManifests(p.manifests)) })), probes, truncated };
}

type RunAccess = { status: 'OK'; runId: string; collectedAtUtc: string; contentHash: string; grantsStatus: string; projects: ProjectAccess[]; projectsFailed: number; failedByCode: Record<string, number>; coverage: Record<string, string> } | { status: 'UNREADABLE' };
async function readRunAccess(kv: KvStore, runId: string): Promise<RunAccess> {
  try {
    const s = await materializeShardedSnapshot(kv, runId);
    if (s.status !== 'OK') return { status: 'UNREADABLE' };
    const g = s.snapshot.accessGrants as { status: string; projects: ProjectAccess[]; projectsFailed: number; failedByCode: Record<string, number> };
    if (g.status === 'NOT_EVALUATED' && g.projects.length === 0 && g.projectsFailed === 0) return { status: 'UNREADABLE' };
    const cov = s.snapshot.collection.coverage as Record<string, { state?: string }>;
    return { status: 'OK', runId, collectedAtUtc: s.snapshot.collection.collectedAtUtc as string, contentHash: s.contentHash, grantsStatus: g.status, projects: g.projects, projectsFailed: g.projectsFailed, failedByCode: g.failedByCode, coverage: Object.fromEntries(['projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'].map((k) => [k, String(cov[k]?.state ?? 'UNKNOWN')])) };
  } catch { return { status: 'UNREADABLE' }; }
}

// ---- AI-1 ----------------------------------------------------------------------------------------------------------------------------------------------
export const MAX_EXPORT_ROWS = 5000;
export async function effectiveAccess(kv: KvStore, q: LensQuery, cursor: unknown, all = false) {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE' as const, reason: r.reason, notEvaluated: NOT_EVALUATED };
  const g = r.snap.snapshot.accessGrants as { status: string; projects: ProjectAccess[]; projectsEvaluated: number; projectsFailed: number; failedByCode: Record<string, number> };
  const cov = r.snap.snapshot.collection.coverage as Record<string, { state?: string }>;
  const authority = authorityOfRunManifests(r.snap.probe.manifests);
  const evidence = { runId: r.snap.probe.rec.runId, runContentHash: r.snap.contentHash, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc as string, authority, authorityNotice: authorityNotice(authority) };
  const coverage = { projectsEvaluated: g.projectsEvaluated, projectsNotEvaluated: g.projectsFailed, notEvaluatedByReason: g.failedByCode, datasets: Object.fromEntries(['projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'].map((k) => [k, String(cov[k]?.state ?? 'UNKNOWN')])) };
  const res = lensRows(g.projects, q);
  const binding = cursorBinding(q, evidence.runContentHash);
  const cur = parseCursor(cursor, binding, res.rows.length);
  if ('code' in cur) return { status: 'CURSOR_REFUSED' as const, reason: cur.code };
  const pg = all ? { items: res.rows.slice(0, MAX_EXPORT_ROWS), nextCursor: null, total: res.rows.length } : pageOf(res.rows, cur.offset, binding);
  // A project that is not in the evaluated list must never read as "nobody has access".
  const projectState = q.lens === 'PROJECT' ? (res.projectFound ? 'EVALUATED' as const : 'NOT_EVALUATED_IN_THIS_RUN' as const) : null;
  return { status: g.status as 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED', lens: q.lens, query: q, projectState, evidence, coverage, rows: pg.items, rowsTotal: pg.total, rowsTruncated: pg.items.length < pg.total && all, pageSize: PAGE_SIZE, nextCursor: pg.nextCursor,
    matchedGroups: res.matchedGroups, unmatchedGroups: res.unmatchedGroups, notEvaluated: NOT_EVALUATED, limitations: GRANT_LIMITATIONS };
}

// ---- AI-2 ----------------------------------------------------------------------------------------------------------------------------------------------
export async function accessAsOf(kv: KvStore, projectKey: string, day: { startMs: number; endMs: number; iso: string }, nowMs: number) {
  const { runs, truncated } = await listRuns(kv);
  const deep = runs.filter((x) => x.deep).map((x) => ({ ...x, ms: Date.parse(x.collectedAtUtc) })).filter((x) => Number.isFinite(x.ms)).sort((a, b) => a.ms - b.ms || (a.runId < b.runId ? -1 : 1));
  const oldest = deep.length ? deep[0].collectedAtUtc : null;
  let unreadable = 0; let attempts = 0;
  const obsOf = async (x: { runId: string; collectedAtUtc: string; ms: number }): Promise<Obs | null> => {
    attempts++;
    const a = await readRunAccess(kv, x.runId);
    if (a.status !== 'OK') { unreadable++; return null; }
    const p = a.projects.find((y) => y.key === projectKey);
    return { runId: x.runId, collectedAtMs: x.ms, collectedAtUtc: x.collectedAtUtc, factsHash: p ? factsHashOf(p) : null };
  };
  const onDayRuns = deep.filter((x) => x.ms >= day.startMs && x.ms < day.endMs).slice(0, 6);
  const onDay: Obs[] = []; for (const x of onDayRuns) { const o = await obsOf(x); if (o) onDay.push(o); }
  let before: Obs | null = null, after: Obs | null = null;
  if (onDay.length === 0) {
    const bs = deep.filter((x) => x.ms < day.startMs).reverse(), as = deep.filter((x) => x.ms >= day.endMs);
    for (const x of bs) { if (attempts >= MAX_RUN_READ_ATTEMPTS) break; before = await obsOf(x); if (before) break; }
    for (const x of as) { if (attempts >= MAX_RUN_READ_ATTEMPTS * 2) break; after = await obsOf(x); if (after) break; }
  }
  const decision = decideAsOf({ dayStartMs: day.startMs, onDay, before, after, retentionDays: DEFAULT_RETENTION_DAYS, historyTruncated: truncated || unreadable > 0 });
  // The access rows of each observation (only the nearest sides); bounded per side.
  const rowsOf = async (o: Obs | null) => { if (!o) return null; const a = await readRunAccess(kv, o.runId); if (a.status !== 'OK') return null; const p = a.projects.find((y) => y.key === projectKey); return p ? { runId: o.runId, collectedAtUtc: o.collectedAtUtc, rowsTotal: rowsOfProject(p).length, rows: rowsOfProject(p).slice(0, PAGE_SIZE), contentHash: a.contentHash } : { runId: o.runId, collectedAtUtc: o.collectedAtUtc, rowsTotal: 0, rows: [], contentHash: a.contentHash, notEvaluated: true }; };
  const sides = decision.verdict === 'BRACKETED_CHANGED' || decision.verdict === 'BRACKETED_UNCHANGED' ? { before: await rowsOf(before), after: await rowsOf(after) } : { before: await rowsOf(decision.basis[0] ?? null), after: null };
  const changeNote: Attribution | null = decision.verdict === 'BRACKETED_CHANGED' || decision.verdict === 'OBSERVED_ON_DATE_WITH_CHANGE' ? UNKNOWN_ATTRIBUTION : null;
  return { status: 'OK' as const, projectKey, date: day.iso, ...decision,
    retention: { defaultDays: DEFAULT_RETENTION_DAYS, oldestRetainedDeepRunUtc: oldest, deepRunsRetained: deep.length, requestedAgeDays: Math.round(((nowMs - day.startMs) / DAY_MS) * 10) / 10, historyTruncated: truncated, unreadableRuns: unreadable },
    sides, attribution: changeNote, notEvaluated: NOT_EVALUATED, limitations: [...AS_OF_LIMITATIONS, ...GRANT_LIMITATIONS] };
}

// ---- AI-3 / AI-4 --------------------------------------------------------------------------------------------------------------------------------------
export interface CompareItem { readonly change: string; readonly entity: string; readonly direction: string; readonly projectId: string | null; readonly projectKey: string | null; readonly permission: string | null; readonly subject: string | null; readonly before: unknown; readonly after: unknown; readonly attribution: Attribution }
const ord = (a: string | null, b: string | null) => ((a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0);
/** Two runs are comparable only when BOTH carry the same, validated label (an unexpected value is never equal to anything, not even itself). */
export const sameCollectionAuthority = (a: unknown, b: unknown): boolean => a === b && typeof a === 'string' && parseAuthority(a) === a;

export async function compareAccessRuns(kv: KvStore, req: { fromRunId: string | null; toRunId: string | null }, cursorOffset: number | null, nowIso: string) {
  const { runs, probes, truncated } = await listRuns(kv);
  const deep = runs.filter((x) => x.deep);
  const runList = deep.slice(0, 20).map((x) => ({ runId: x.runId, collectedAtUtc: x.collectedAtUtc, context: x.context, authority: x.authority }));
  if (deep.length < 2 && !(req.fromRunId && req.toRunId)) return { status: 'NOT_AVAILABLE' as const, reason: deep.length === 0 ? 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' : 'ONLY_ONE_RUN_WITH_DEEP_DATASETS', runs: runList, historyTruncated: truncated };
  let older: RunInfo | undefined, newer: RunInfo | undefined;
  if (req.fromRunId && req.toRunId) { older = deep.find((x) => x.runId === req.fromRunId); newer = deep.find((x) => x.runId === req.toRunId); if (!older || !newer) return { status: 'RUN_NOT_FOUND' as const, reason: !older ? 'FROM_RUN_NOT_RETAINED_OR_NOT_DEEP' : 'TO_RUN_NOT_RETAINED_OR_NOT_DEEP', runs: runList, historyTruncated: truncated }; if (older.collectedAtUtc >= newer.collectedAtUtc) return { status: 'RANGE_INVALID' as const, reason: 'FROM_MUST_BE_OLDER_THAN_TO', runs: runList, historyTruncated: truncated }; }
  else { newer = deep[0]; older = deep.find((x, i) => i > 0 && x.context === newer!.context); if (!older) return { status: 'NOT_AVAILABLE' as const, reason: 'NO_COMPARABLE_CONTEXT', runs: runList, historyTruncated: truncated }; }
  void probes;
  const read = async (id: string) => { const o = await deepDescriptorOutcome(kv, id, nowIso); return o.status === 'OK' ? o.descriptor : null; };   // an unreadable run is returned to the caller as NOT_COMPARABLE with reason RUN_NOT_READABLE and is never compared
  const a = await read(older.runId), b = await read(newer.runId);
  const from = { runId: older.runId, collectedAtUtc: older.collectedAtUtc, authority: older.authority }, to = { runId: newer.runId, collectedAtUtc: newer.collectedAtUtc, authority: newer.authority };
  // S1b: a difference between runs collected under different authority is a difference of vantage point, not of access: never compared.
  if (!sameCollectionAuthority(older.authority, newer.authority)) return { status: 'NOT_COMPARABLE' as const, reason: 'AUTHORITY_MISMATCH', from, to, runs: runList, historyTruncated: truncated };
  if (!a || !b) return { status: 'NOT_COMPARABLE' as const, reason: 'RUN_NOT_READABLE', from, to, runs: runList, historyTruncated: truncated };
  const d = computeDrift(a, b);
  const keyOf = new Map<string, string>(); for (const side of [a, b]) for (const p of side.subset.projects) keyOf.set(p.projectId, p.keyLabel ?? '');
  const win = { fromUtc: older.collectedAtUtc, toUtc: newer.collectedAtUtc };
  const items: CompareItem[] = d.items.map((x) => ({ change: x.change, entity: x.entity, direction: x.direction, projectId: x.projectId, projectKey: x.projectId ? keyOf.get(x.projectId) || null : null, permission: x.permission, subject: x.subject, before: x.before, after: x.after, attribution: UNKNOWN_ATTRIBUTION }))
    .sort((p, q) => ord(p.projectKey, q.projectKey) || ord(p.projectId, q.projectId) || ord(p.permission, q.permission) || ord(p.entity, q.entity) || ord(p.subject, q.subject) || ord(p.change, q.change));
  const offset = cursorOffset ?? 0;
  const page = items.slice(offset, offset + COMPARE_PAGE); const next = offset + COMPARE_PAGE;
  return { status: d.status, from, to, window: win, driftHash: d.driftHash, summary: d.summary, itemsTotal: items.length + d.omittedItems, itemsTruncated: d.itemsTruncated, items: page, pageSize: COMPARE_PAGE, nextOffset: next < items.length ? next : null,
    notices: d.notices.slice(0, 20).map((n) => ({ category: n.category, code: n.code, projectId: n.projectId, dataset: n.dataset })), runs: runList, historyTruncated: truncated,
    attributionStatement: UNKNOWN_ATTRIBUTION.note, limitations: [...d.limitations, 'Between the two collection times the change may have happened at any moment; changes that were reversed in between are not visible.'] };
}

// ---- AI-5 ----------------------------------------------------------------------------------------------------------------------------------------------
const UNREADABLE_RUN = { unreadable: 'RUN_NOT_READABLE' as const };
async function accountCountsOf(kv: KvStore, p: OkProbe): Promise<{ state: RunPoint['state']; counts: AccountCounts } | { unreadable: 'RUN_NOT_READABLE' }> {
  const m = p.manifests.find((x) => x.dataset.datasetKind === 'accounts') as ChunkManifest | undefined; if (!m) return UNREADABLE_RUN;
  try {
    const v = await verifyManifestAsync(m, chunkReaderOver(kv)); if (v.status !== 'VERIFIED') return UNREADABLE_RUN;
    const byType = { atlassian: 0, customer: 0, app: 0, other: 0 }, activeByType = { atlassian: 0, customer: 0, app: 0, other: 0 }; let total = 0, active = 0;
    for (let i = 0; i < m.chunkCount; i++) {
      const env = await kv.get(chunkKey(m.dataset.datasetId, i)) as { items?: Array<{ accountType?: string; active?: boolean }> } | undefined; if (!env || !Array.isArray(env.items)) return UNREADABLE_RUN;
      for (const a of env.items) { const t = a.accountType === 'atlassian' || a.accountType === 'customer' || a.accountType === 'app' ? a.accountType : 'other'; byType[t]++; total++; if (a.active === true) { activeByType[t]++; active++; } }
    }
    const st = String(m.coverage.state); return { state: st === 'COMPLETE' ? 'COMPLETE' : st === 'PARTIAL' ? 'PARTIAL' : 'UNKNOWN', counts: { total, active, inactive: total - active, byType, activeByType } };
  } catch {
    // an unreadable run is a typed UNREADABLE answer: counted in the unreadable total and reported by the caller, never silently dropped
    return UNREADABLE_RUN;
  }
}
export async function utilisationReview(kv: KvStore) {
  const { probes, truncated } = await newestCommittedRuns(kv, MAX_SERIES, { exhaustive: true });
  const pts: RunPoint[] = []; let unreadable = 0;
  for (const p of probes) { const c = await accountCountsOf(kv, p); if ('counts' in c) pts.push({ runId: p.rec.runId, collectedAtUtc: p.run.createdAtUtc, state: c.state, counts: c.counts }); else unreadable++; }
  return { series: seriesOf(pts), unreadableRuns: unreadable, historyTruncated: truncated };
}

// ---- coverage and historical completeness (XP07 / F03 / F06 / G17) -------------------------------------------------------------------------------------
export const MAX_COVERAGE_RUN_READS = 12;
/** Reads the coverage facts of the newest deep collections through the EXISTING run reader (no Jira call, no write, no account identifier) and states what each layer and each pair of collections can support. */
export async function accessCoverage(kv: KvStore, offset = 0, windowSize = MAX_COVERAGE_RUN_READS) {
  const { runs, truncated } = await listRuns(kv);
  // EFFCOV-HIST: the per-call read budget stays MAX_COVERAGE_RUN_READS; older collections are reached by a bounded, resumable continuation (`offset` = deep collections already analysed), never by silently raising the cap.
  const deep = runs.filter((x) => x.deep); const start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, deep.length) : 0; const wanted = deep.slice(start, start + Math.max(1, Math.min(windowSize, MAX_COVERAGE_RUN_READS)));
  const deepRuns: RunCoverage[] = [];
  for (const x of wanted) {
    const a = await readRunAccess(kv, x.runId);
    if (a.status !== 'OK') { deepRuns.push({ runId: x.runId, collectedAtUtc: x.collectedAtUtc, authority: x.authority, readable: false, grantsStatus: null, projectsEvaluated: 0, projectsNotEvaluated: 0, datasets: {} }); continue; }
    const gs = a.grantsStatus === 'EVALUATED' || a.grantsStatus === 'PARTIAL' || a.grantsStatus === 'NOT_EVALUATED' ? a.grantsStatus : null;
    deepRuns.push({ runId: a.runId, collectedAtUtc: a.collectedAtUtc, authority: x.authority, authorityNotice: x.authorityNotice, readable: true, grantsStatus: gs, projectsEvaluated: a.projects.length, projectsNotEvaluated: a.projectsFailed, datasets: a.coverage });
  }
  let groupMemberCounts: ExtendedState | null = null;
  type Stored = { schema?: string; collectedAtUtc?: string; result?: { id?: string; state?: string } } | undefined;
  // An unreadable stored dataset is an explicit UNKNOWN state (layer UNREADABLE), never an empty group list.
  const got = await kv.get(extendedDatasetKey('groupMemberCounts')).then((x) => ({ read: true as const, v: x as Stored }), () => ({ read: false as const, v: undefined as Stored }));
  if (!got.read) groupMemberCounts = { state: 'UNKNOWN', collectedAtUtc: null };
  else if (got.v && got.v.schema === 'ft.extended-dataset@1' && got.v.result?.id === 'groupMemberCounts') {
    const st = got.v.result.state; groupMemberCounts = { state: st === 'COMPLETE' || st === 'PARTIAL' || st === 'NOT_PERMITTED' || st === 'DISABLED' ? st : 'UNKNOWN', collectedAtUtc: typeof got.v.collectedAtUtc === 'string' ? got.v.collectedAtUtc : null };
  }
  const remaining = deep.length - start - wanted.length;
  const cov = coverageOf({ deepRuns, nonDeepRuns: runs.length - deep.length, historyTruncated: truncated || remaining > 0 || start > 0, groupMemberCounts, retentionDays: DEFAULT_RETENTION_DAYS });
  return { ...cov, historyWindow: { offset: start, analysed: wanted.length, totalDeepRuns: deep.length, remaining, nextOffset: remaining > 0 ? start + wanted.length : null, listingTruncated: truncated,
    statement: remaining > 0 || start > 0 ? `This window analysed ${wanted.length} of ${deep.length} stored deep collection(s) (newest first, starting at ${start}); ${remaining} older collection(s) are not analysed in this window. Nothing is claimed about them or about the pair across the window boundary.` : `All ${deep.length} stored deep collection(s) were analysed.` } };
}
