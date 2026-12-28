/**
 * Collection coverage: what was actually read, per dataset, and whether that is established as complete.
 *
 * Replaces the hard-coded `true` literals that earlier versions stored in the users and projects completeness flags. Those meant only "the pagination loop ended
 * without an HTTP error". They said nothing about projects the collecting identity cannot see: GET /rest/api/3/project/search returns "projects visible
 * to the user" (Browse Projects / Administer Projects on the project, or Administer Jira) and omits the rest without any error, flag or count.
 *
 * States, per dataset:
 *   COMPLETE  completeness is established by the evidence stated in `basis` (never by successful pagination alone for projects)
 *   PARTIAL   some of the dataset was read and a known part was not (the part is quantified where Jira allows it)
 *   UNKNOWN   what was read may be incomplete and Jira gives no way to tell (pagination anomaly, comparison not possible)
 *   FAILED    the dataset could not be read (HTTP error, rate limit, timeout)
 *
 * Datasets: accounts, projects, projectSchemeMapping, projectRoles, permissionSchemes. `overall` is the least favourable of them: it is COMPLETE only
 * when every dataset is COMPLETE. Pure functions only (no Jira access, no storage), so every rule is unit-testable.
 *
 * Personal data: counts, project keys and reason codes only. No account identifiers, no names.
 */
export type CoverageState = 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' | 'FAILED';
export const COVERAGE_VERSION = 1;
export const LEGACY_STATEMENT = 'legacy: completeness asserted by the earlier version, not verified';
export const MAX_NOT_VISIBLE_KEYS = 200;

const RANK: Record<CoverageState, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
export const COVERAGE_DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'] as const;
export const isCoverageState = (v: unknown): v is CoverageState => v === 'COMPLETE' || v === 'PARTIAL' || v === 'UNKNOWN' || v === 'FAILED';

/** What the project-listing statements in this evidence do and do not establish. Shown with every new evidence document. */
export const COVERAGE_LIMITATIONS: string[] = [
  'Project coverage compares two listings of GET /rest/api/3/project/search by project ID: the one the FirstTry app can read and the one returned to the Jira administrator who ran the collection (Administer Jira returns every project Jira lists to that administrator). COMPLETE means both returned the same project IDs. It is a point-in-time view by that administrator.',
  'Archived and deleted projects are not covered: the listing is requested without a status filter, and Atlassian does not document the default of the (experimental) status parameter. Team-managed projects are covered only as far as these endpoints return them.',
  'Account coverage is bounded to the dataset Jira\'s user search returns to the FirstTry app (Jira privacy controls and permissions apply). It is COMPLETE when the listing ended on an empty page with no errors and no repeated, duplicated or malformed records; Jira offers no site-wide account total to compare against, so it is not a count of every account on the site.',
  'Projects the app cannot read are not evaluated for access grants: absence of findings says nothing about them.',
];

/** Limitations of a snapshot collected before coverage existed. It must not describe collection steps that earlier versions never performed. */
export const LEGACY_LIMITATIONS: string[] = [
  'Collected by an earlier version: completeness of accounts and projects was asserted by that version and was not verified.',
  'The earlier version read projects as the FirstTry app only, which Jira limits to the projects the app may browse; it took no administrator project listing and made no comparison, so projects the app could not read cannot be detected from this record.',
  'Whether archived or deleted projects were included is not recorded for this snapshot.',
];

// ---- pagination ------------------------------------------------------------------------------------------------------------------------------

export interface Listing { items: any[]; pages: number; anomaly: string | null; reportedTotal: number | null; failure: { code: string; retryAfterSeconds: number | null } | null }

/** Identity of a project for set comparison: the Jira project ID (stable across key renames); falls back to the key only when no ID is returned. */
/** The Jira project ID as a string, or null when the record carries none (an ambiguous identity is never matched by key). */
export const projectIdOf = (p: any): string | null => (p && p.id !== undefined && p.id !== null && String(p.id) !== '' ? String(p.id) : null);
export const projectIdentity = (p: any): string => (p && p.id !== undefined && p.id !== null && String(p.id) !== '' ? `id:${p.id}` : `key:${String(p?.key ?? '')}`);

/**
 * Decide what a project/search page means. `total` is advisory (Atlassian describes it only as the number of items), `isLast` is trusted for termination, and
 * any disagreement between them is reported as an anomaly instead of being resolved silently in favour of "complete".
 */
export function projectPageVerdict(collected: number, pageCount: number, isLast: unknown, total: unknown): { next: 'CONTINUE' | 'END'; anomaly: string | null } {
  const t = typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null;
  if (pageCount === 0) {
    if (isLast === false) return { next: 'END', anomaly: 'EMPTY_PAGE_NOT_LAST' };
    if (t !== null && collected < t) return { next: 'END', anomaly: 'EMPTY_PAGE_BEFORE_TOTAL' };
    return { next: 'END', anomaly: null };
  }
  if (t !== null && collected > t) return { next: 'END', anomaly: 'TOTAL_EXCEEDED' };
  if (isLast === true) return { next: 'END', anomaly: t !== null && collected < t ? 'LAST_PAGE_BEFORE_TOTAL' : null };
  if (t !== null && collected === t) return { next: 'END', anomaly: isLast === false ? 'TOTAL_REACHED_BEFORE_LAST' : null };
  return { next: 'CONTINUE', anomaly: null };
}

export function retryAfterSeconds(resp: any): number | null {
  // No error is swallowed here: an absent or malformed header is a value (null), not an exception.
  const raw = typeof resp?.headers?.get === 'function' ? resp.headers.get('retry-after') : null;
  const n = raw === null || raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 86400) : null;
}

/** Failure code for a non-OK response: HTTP status, with rate limiting named explicitly. */
export const httpFailureCode = (status: number): string => (status === 429 ? 'RATE_LIMITED' : `HTTP_${status}`);

// ---- datasets ----------------------------------------------------------------------------------------------------------------------------------

export interface DatasetCoverage { state: CoverageState; reason: string | null; basis: string; summary: string; [k: string]: unknown }

export function evaluateAccountCoverage(l: { pages: number; collected: number; anomaly: string | null }): DatasetCoverage {
  const base = { basis: 'ALL_PAGES_READ_NO_SHIFT_SEEN', pages: l.pages, collected: l.collected, reportedTotal: null as number | null };
  if (l.anomaly) return { ...base, state: 'UNKNOWN', reason: `ACCOUNT_LISTING_${l.anomaly}`, summary: `${l.collected} accounts returned to the app by Jira's user search; the listing was inconsistent (${l.anomaly}), so completeness of that dataset is not established.` };
  return { ...base, state: 'COMPLETE', reason: null, summary: `${l.collected} accounts returned to the app by Jira's user search in ${l.pages} page(s); every page was read up to an empty page and no repeated, duplicated or malformed record and no shift between pages was seen. Accounts added or removed while the pages were read cannot be excluded. This is the dataset visible to the app, not a count of every account on the site.` };
}

export interface AdminListing { attempted: boolean; listing: Listing | null }

export function evaluateProjectCoverage(app: Listing, admin: AdminListing): DatasetCoverage {
  const appIds = new Set(app.items.map(projectIdentity));
  const keyOf = new Map<string, string>(); for (const p of [...(admin.listing?.items ?? []), ...app.items]) keyOf.set(projectIdentity(p), String(p?.key ?? ''));
  const base = {
    basis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID',
    statusFilter: 'NOT_SENT_DEFAULT_UNDOCUMENTED', archivedDeletedCovered: false,
    appCount: appIds.size, appPages: app.pages, adminCount: null as number | null, adminPages: admin.listing?.pages ?? 0,
    notVisibleToAppCount: null as number | null, notVisibleToAppKeys: [] as string[], appOnlyCount: null as number | null, retryAfterSeconds: null as number | null,
  };
  const out = (state: CoverageState, reason: string | null, summary: string, extra: Record<string, unknown> = {}): DatasetCoverage => ({ ...base, ...extra, state, reason, summary });
  if (!admin.attempted || !admin.listing) return out('UNKNOWN', 'ADMIN_LISTING_NOT_ATTEMPTED', `${appIds.size} projects were listed to the app; no administrator listing was taken, so projects the app cannot read are not detectable.`);
  const al = admin.listing;
  if (al.failure) return out('FAILED', `ADMIN_LISTING_${al.failure.code}`, `${appIds.size} projects were listed to the app; the administrator listing failed (${al.failure.code}), so completeness is not established.`, { retryAfterSeconds: al.failure.retryAfterSeconds });
  if (al.anomaly) return out('UNKNOWN', `ADMIN_LISTING_${al.anomaly}`, `The administrator project listing was inconsistent (${al.anomaly}); completeness is not established.`);
  if (app.anomaly) return out('UNKNOWN', `APP_LISTING_${app.anomaly}`, `The app's project listing was inconsistent (${app.anomaly}); completeness is not established.`);
  const adminIds = new Set(al.items.map(projectIdentity));
  const appOnly = [...appIds].filter(i => !adminIds.has(i));
  const adminOnly = [...adminIds].filter(i => !appIds.has(i));
  const counts = { adminCount: adminIds.size, appOnlyCount: appOnly.length, notVisibleToAppCount: adminOnly.length };
  if (appOnly.length > 0) return out('UNKNOWN', 'ADMIN_LISTING_NOT_SUPERSET_OF_APP_LISTING', `${appOnly.length} project(s) listed to the app were absent from the administrator listing (created, deleted or moved between the two reads, or an inconsistent listing); the comparison is not reliable.`, counts);
  if (adminOnly.length > 0) {
    const keys = adminOnly.map(i => keyOf.get(i) || i).sort();
    return out('PARTIAL', 'PROJECTS_NOT_VISIBLE_TO_APP', `${adminIds.size} projects exist for the collecting administrator; ${appIds.size} were readable by the app and evaluated; ${adminOnly.length} were not visible to the app and were NOT evaluated.`, { ...counts, notVisibleToAppKeys: keys.slice(0, MAX_NOT_VISIBLE_KEYS) });
  }
  return out('COMPLETE', null, `${appIds.size} projects: the app listing and the administrator listing returned the same project IDs.`, counts);
}

export interface GrantsLike { status?: string; reason?: string | null; schemesRead?: number; projectsEvaluated?: number; projectsFailed?: number; failedByCode?: Record<string, number> }
const sumCodes = (f: Record<string, number>, test: (c: string) => boolean) => Object.entries(f).filter(([c]) => test(c)).reduce((a, [, n]) => a + n, 0);

export function evaluateGrantDatasets(g: GrantsLike | null | undefined): { projectSchemeMapping: DatasetCoverage; projectRoles: DatasetCoverage; permissionSchemes: DatasetCoverage } {
  const mk = (basis: string, state: CoverageState, reason: string | null, summary: string, extra: Record<string, unknown> = {}): DatasetCoverage => ({ basis, state, reason, summary, ...extra });
  if (!g || (g.status === 'NOT_EVALUATED' && (g.reason === 'SNAPSHOT_PREDATES_ACCESS_GRANTS' || g.reason === 'PROJECT_LIMIT_EXCEEDED'))) {
    const reason = g?.reason ?? 'ACCESS_GRANTS_NOT_COLLECTED';
    const u = (basis: string) => mk(basis, 'UNKNOWN', reason, `Not read (${reason}).`);
    return { projectSchemeMapping: u('GET /project/{key}/permissionscheme'), projectRoles: u('GET /project/{key}/role and /role/{id}'), permissionSchemes: u('GET /permissionscheme?expand=all') };
  }
  const f = g.failedByCode ?? {};
  const schemesRead = g.schemesRead ?? 0, evaluated = g.projectsEvaluated ?? 0, failed = g.projectsFailed ?? 0, attempted = evaluated + failed;
  const reason = g.reason ?? null;
  const permissionSchemes = schemesRead > 0
    ? mk('GET /permissionscheme?expand=all', 'COMPLETE', null, `${schemesRead} permission scheme(s) read.`, { schemesRead })
    : mk('GET /permissionscheme?expand=all', 'FAILED', reason ?? 'PERMISSION_SCHEMES_NOT_READ', `Permission schemes could not be read (${reason ?? 'unknown'}).`, { schemesRead });
  const mapFailed = sumCodes(f, c => /^PROJECT_SCHEME_/.test(c) || c === 'SCHEME_NOT_IN_LIST' || c === 'TIME_BUDGET_EXCEEDED');
  const roleFailed = sumCodes(f, c => /^PROJECT_ROLES?_/.test(c));
  const codes = (re: (c: string) => boolean) => Object.keys(f).filter(re).sort().join(',');
  const notReached = permissionSchemes.state !== 'COMPLETE' || (attempted === 0 && g.status === 'NOT_EVALUATED');
  const projectSchemeMapping = notReached
    ? mk('GET /project/{key}/permissionscheme', 'FAILED', reason ?? 'NOT_READ', `Project-to-scheme mapping was not read (${reason ?? 'unknown'}).`, { evaluated, failed })
    : mapFailed === 0
      ? mk('GET /project/{key}/permissionscheme', 'COMPLETE', null, `The permission scheme of ${attempted} project(s) was read.`, { evaluated, failed })
      : mk('GET /project/{key}/permissionscheme', evaluated > 0 ? 'PARTIAL' : 'FAILED', `PROJECT_SCHEME_FAILURES:${codes(c => /^PROJECT_SCHEME_/.test(c) || c === 'SCHEME_NOT_IN_LIST' || c === 'TIME_BUDGET_EXCEEDED')}`, `The permission scheme of ${mapFailed} of ${attempted} project(s) could not be read.`, { evaluated, failed: mapFailed });
  const projectRoles = notReached
    ? mk('GET /project/{key}/role and /role/{id}', 'FAILED', reason ?? 'NOT_READ', `Project roles were not read (${reason ?? 'unknown'}).`, { evaluated, failed })
    : roleFailed === 0 && mapFailed === 0
      ? mk('GET /project/{key}/role and /role/{id}', 'COMPLETE', null, `Project roles were read wherever a permission scheme grants through a role (${attempted} project(s)).`, { evaluated, failed: 0 })
      : mk('GET /project/{key}/role and /role/{id}', evaluated > 0 ? 'PARTIAL' : 'FAILED', roleFailed > 0 ? `PROJECT_ROLE_FAILURES:${codes(c => /^PROJECT_ROLES?_/.test(c))}` : 'PROJECTS_NOT_REACHED', `Project roles are incomplete: ${roleFailed} role read(s) failed and ${mapFailed} project(s) were not reached.`, { evaluated, failed: roleFailed + mapFailed });
  return { projectSchemeMapping, projectRoles, permissionSchemes };
}

export interface Coverage { version: number; basis: string; overall: CoverageState; legacy?: false; accounts: DatasetCoverage; projects: DatasetCoverage; projectSchemeMapping: DatasetCoverage; projectRoles: DatasetCoverage; permissionSchemes: DatasetCoverage; limitations: string[] }

export function overallState(c: Record<string, { state: CoverageState }>): CoverageState {
  return COVERAGE_DATASETS.map(k => c[k].state).reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'COMPLETE' as CoverageState);
}

export function buildCoverage(parts: { accounts: DatasetCoverage; projects: DatasetCoverage; grants: GrantsLike | null | undefined }): Coverage {
  const g = evaluateGrantDatasets(parts.grants);
  const c = { accounts: parts.accounts, projects: parts.projects, ...g };
  return { version: COVERAGE_VERSION, basis: 'FIRSTTRY_COVERAGE_V1', overall: overallState(c), ...c, limitations: COVERAGE_LIMITATIONS };
}

/** A snapshot collected before coverage existed has only the literal flags. It is described, never upgraded and never rewritten. */
export const hasCoverage = (collection: any): boolean => !!collection && typeof collection === 'object' && !!collection.coverage && typeof collection.coverage === 'object' && collection.coverage.version === COVERAGE_VERSION;

export function legacyCoverage(): Coverage & { legacy: true; statement: string } {
  const u = (basis: string): DatasetCoverage => ({ state: 'UNKNOWN', reason: 'LEGACY_ASSERTED_NOT_VERIFIED', basis, summary: LEGACY_STATEMENT });
  const parts = { accounts: u('LEGACY_FLAG'), projects: u('LEGACY_FLAG'), projectSchemeMapping: u('LEGACY_FLAG'), projectRoles: u('LEGACY_FLAG'), permissionSchemes: u('LEGACY_FLAG') };
  return { version: COVERAGE_VERSION, basis: 'LEGACY_ASSERTED_NOT_VERIFIED', legacy: true as any, statement: LEGACY_STATEMENT, overall: 'UNKNOWN', ...parts, limitations: LEGACY_LIMITATIONS } as any;
}

/** One sentence per dataset that is not COMPLETE, for observations, the banner and the report. */
export function describeIncomplete(c: Coverage | (ReturnType<typeof legacyCoverage>)): string[] {
  if ((c as any).legacy) return [LEGACY_STATEMENT + '.'];
  return COVERAGE_DATASETS.filter(k => (c as any)[k].state !== 'COMPLETE').map(k => `${k}: ${(c as any)[k].state} - ${(c as any)[k].summary}`);
}
