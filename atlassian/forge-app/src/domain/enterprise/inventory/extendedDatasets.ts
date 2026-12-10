/**
 * Extended inventory datasets (R77, XP01/XP04/XP07/XP08/XP09/D10): the ten datasets that need Jira read scopes the app does NOT hold today. PURE: plan registry, scope gate,
 * normalisers (no person data survives), coverage statements and the customer-facing DTO. NOTHING here is deployed or enabled:
 *  - the feature flag defaults to OFF (`ENTERPRISE_EXTENDED_DATASETS` must be exactly 'true');
 *  - manifest.yml on this branch is unchanged (three scopes); the scope variants live only in dev/r77-scopes-manifest;
 *  - without the scope a dataset is NOT_PERMITTED (or DISABLED while the flag is off), never COMPLETE, never an empty list shown as "none".
 * Scope sets are DOCUMENTED: x-atlassian-oauth2-scopes of the official Jira Cloud OpenAPI v3 (spec 1001.0.0-SNAPSHOT-63fefbc9, the Jira Cloud platform swagger-v3.v3.json published on developer.atlassian.com).
 * The granular scopes are marked Beta there; whether Forge accepts them without the classic scope is UNVERIFIED until a staging run.
 */
import { containsDirectIdentifier } from '../actorRef';

export const EXTENDED_DATASETS_FLAG = 'ENTERPRISE_EXTENDED_DATASETS' as const;
/** Default OFF: only the exact string 'true' enables it. */
export const extendedDatasetsEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[EXTENDED_DATASETS_FLAG] === 'true';

export const EXTENDED_DATASET_IDS = ['workflows', 'workflowSchemes', 'issueTypeSchemes', 'screens', 'screenSchemes', 'fieldContexts', 'notificationSchemes', 'licence', 'groupMemberCounts', 'auditLogSummary'] as const;
export type ExtendedDatasetId = typeof EXTENDED_DATASET_IDS[number];
export type Paging = 'START_AT' | 'OFFSET' | 'SINGLE';
export type CoverageState = 'COMPLETE' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN' | 'DISABLED';

export interface ExtendedDatasetPlan {
  readonly id: ExtendedDatasetId; readonly label: string; readonly xp: string;
  readonly endpoint: string;                     // template; {x} is the fan-out subject
  readonly paging: Paging; readonly pageSize: number; readonly maxPages: number; readonly maxStored: number;
  readonly fanOut: 'FIELD' | 'GROUP' | null;
  readonly granularScopes: readonly string[];     // the minimum read-only set (all required together)
  readonly classicScope: string;                  // documented classic alternative: write-capable, REJECTED
  readonly personData: 'NONE' | 'DROPPED_AT_NORMALISATION';
  readonly note: string;
}
const P = (p: ExtendedDatasetPlan): ExtendedDatasetPlan => Object.freeze({ ...p, granularScopes: Object.freeze([...p.granularScopes]) });
export const EXTENDED_DATASET_PLAN: ReadonlyArray<ExtendedDatasetPlan> = Object.freeze([
  P({ id: 'workflows', label: 'Workflows', xp: 'XP01/XP04', endpoint: '/rest/api/3/workflows/search', paging: 'START_AT', pageSize: 50, maxPages: 40, maxStored: 2000, fanOut: null, granularScopes: ['read:workflow:jira'], classicScope: 'manage:jira-configuration', personData: 'NONE', note: 'Names, scope type, status and transition COUNTS only; rules and conditions are not stored.' }),
  P({ id: 'workflowSchemes', label: 'Workflow schemes', xp: 'XP01/XP04', endpoint: '/rest/api/3/workflowscheme', paging: 'START_AT', pageSize: 50, maxPages: 40, maxStored: 2000, fanOut: null, granularScopes: ['read:workflow-scheme:jira', 'read:application-role:jira', 'read:avatar:jira', 'read:group:jira', 'read:issue-type:jira', 'read:project-category:jira', 'read:project:jira', 'read:user:jira'], classicScope: 'manage:jira-configuration', personData: 'DROPPED_AT_NORMALISATION', note: 'The response carries lastModifiedUser: dropped. Eight scopes are required together by the documented set.' }),
  P({ id: 'issueTypeSchemes', label: 'Issue type schemes', xp: 'XP01', endpoint: '/rest/api/3/issuetypescheme', paging: 'START_AT', pageSize: 50, maxPages: 40, maxStored: 2000, fanOut: null, granularScopes: ['read:issue-type-scheme:jira'], classicScope: 'manage:jira-configuration', personData: 'NONE', note: 'Names, default issue type id.' }),
  P({ id: 'screens', label: 'Screens', xp: 'XP01', endpoint: '/rest/api/3/screens', paging: 'START_AT', pageSize: 100, maxPages: 60, maxStored: 5000, fanOut: null, granularScopes: ['read:project:jira', 'read:screen:jira', 'read:avatar:jira', 'read:project-category:jira'], classicScope: 'manage:jira-project', personData: 'NONE', note: 'Names and scope type.' }),
  P({ id: 'screenSchemes', label: 'Screen schemes', xp: 'XP01', endpoint: '/rest/api/3/screenscheme', paging: 'START_AT', pageSize: 100, maxPages: 40, maxStored: 2000, fanOut: null, granularScopes: ['read:screen-scheme:jira', 'read:issue-type-screen-scheme:jira'], classicScope: 'manage:jira-project', personData: 'NONE', note: 'Names, number of screens referenced, issue type screen schemes using it.' }),
  P({ id: 'fieldContexts', label: 'Custom field contexts', xp: 'XP01/XP06', endpoint: '/rest/api/3/field/{x}/context', paging: 'START_AT', pageSize: 50, maxPages: 5, maxStored: 5000, fanOut: 'FIELD', granularScopes: ['read:field:jira', 'read:custom-field-contextual-configuration:jira'], classicScope: 'manage:jira-configuration', personData: 'NONE', note: 'One call chain per custom field; fan-out is capped, the remainder is reported as not read.' }),
  P({ id: 'notificationSchemes', label: 'Notification schemes', xp: 'XP04', endpoint: '/rest/api/3/notificationscheme', paging: 'START_AT', pageSize: 50, maxPages: 20, maxStored: 1000, fanOut: null, granularScopes: ['read:field:jira', 'read:notification-scheme:jira', 'read:project:jira', 'read:project-role:jira', 'read:user:jira', 'read:avatar:jira', 'read:group:jira', 'read:project-category:jira', 'read:field-configuration:jira'], classicScope: 'manage:jira-configuration', personData: 'DROPPED_AT_NORMALISATION', note: 'Event COUNTS only; recipients (users, groups, roles, e-mail) are dropped.' }),
  P({ id: 'licence', label: 'Licence and application roles', xp: 'XP08/XP09', endpoint: '/rest/api/3/applicationrole', paging: 'SINGLE', pageSize: 1, maxPages: 1, maxStored: 50, fanOut: null, granularScopes: ['read:application-role:jira'], classicScope: 'manage:jira-configuration', personData: 'DROPPED_AT_NORMALISATION', note: 'Seats and user COUNTS per application role; group names and members dropped. /license/approximateLicenseCount (read:license:jira, experimental, cached up to 7 days) is a second optional source.' }),
  P({ id: 'groupMemberCounts', label: 'Group member counts', xp: 'XP07', endpoint: '/rest/api/3/group/member?groupId={x}', paging: 'START_AT', pageSize: 1, maxPages: 1, maxStored: 300, fanOut: 'GROUP', granularScopes: ['read:group:jira', 'read:user:jira', 'read:avatar:jira'], classicScope: 'manage:jira-configuration', personData: 'DROPPED_AT_NORMALISATION', note: 'maxResults=1 and only `total` is kept: no account id, name or e-mail ever leaves the normaliser.' }),
  P({ id: 'auditLogSummary', label: 'Audit log summary', xp: 'D10', endpoint: '/rest/api/3/auditing/record', paging: 'OFFSET', pageSize: 100, maxPages: 20, maxStored: 500, fanOut: null, granularScopes: ['read:audit-log:jira', 'read:user:jira'], classicScope: 'manage:jira-configuration', personData: 'DROPPED_AT_NORMALISATION', note: 'Aggregated to counts per day and category. Author, remote address, object names and changed values are dropped.' }),
]);
export const planOf = (id: ExtendedDatasetId): ExtendedDatasetPlan => EXTENDED_DATASET_PLAN.find((p) => p.id === id)!;

/** Scope gate. `granted === null` means the granted scopes are not observable at runtime (Forge does not expose them): the call is attempted and a 401/403 decides. */
export function scopeDecision(plan: ExtendedDatasetPlan, granted: readonly string[] | null): { readonly status: 'SATISFIED' | 'MISSING' | 'UNOBSERVABLE'; readonly missing: readonly string[] } {
  if (granted === null) return { status: 'UNOBSERVABLE', missing: [] };
  if (granted.includes(plan.classicScope)) return { status: 'SATISFIED', missing: [] };
  const missing = plan.granularScopes.filter((s) => !granted.includes(s));
  return missing.length === 0 ? { status: 'SATISFIED', missing: [] } : { status: 'MISSING', missing };
}

// ---- normalisers: bounded text, direct identifiers refused, nothing personal survives ----
const str = (v: unknown, max = 120): string => (typeof v === 'string' ? v.slice(0, max) : '');
const cnt = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const idOf = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(v) ? v : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : '');
const nameOk = (n: string): boolean => n !== '' && !containsDirectIdentifier(n);
const lenOf = (v: unknown): number | null => (Array.isArray(v) ? v.length : null);
const keysOf = (v: unknown): number | null => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v as object).length : null);
const scopeType = (v: unknown): string | null => { const t = (v as { type?: unknown } | null)?.type; return typeof t === 'string' ? t.slice(0, 20) : null; };

export interface ExtendedEntry { readonly i: string; readonly n: string; readonly a?: number | null; readonly b?: number | null; readonly c?: string | null }
type Norm = (raw: unknown) => ExtendedEntry | null;
const named = (f: (o: Record<string, unknown>) => Pick<ExtendedEntry, 'a' | 'b' | 'c'>): Norm => (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>; const i = idOf(o.id), n = str(o.name);
  if (i === '' || !nameOk(n)) return null;
  return { i, n, ...f(o) };
};
export const NORMALISERS: Readonly<Record<Exclude<ExtendedDatasetId, 'licence' | 'groupMemberCounts' | 'auditLogSummary'>, Norm>> = Object.freeze({
  workflows: named((o) => ({ a: lenOf(o.statuses), b: lenOf(o.transitions), c: scopeType(o.scope) })),
  workflowSchemes: named((o) => ({ a: keysOf(o.issueTypeMappings), b: null, c: typeof o.defaultWorkflow === 'string' ? str(o.defaultWorkflow) : null })),   // lastModifiedUser dropped
  issueTypeSchemes: named((o) => ({ a: null, b: null, c: typeof o.defaultIssueTypeId === 'string' ? idOf(o.defaultIssueTypeId) || null : null })),
  screens: named((o) => ({ a: null, b: null, c: scopeType(o.scope) })),
  screenSchemes: named((o) => ({ a: keysOf(o.screens), b: cnt((o.issueTypeScreenSchemes as { total?: unknown } | null)?.total), c: null })),
  fieldContexts: named((o) => ({ a: null, b: null, c: o.isGlobalContext === true ? 'GLOBAL' : o.isAnyIssueType === true ? 'ANY_ISSUE_TYPE' : 'SCOPED' })),
  notificationSchemes: named((o) => ({ a: lenOf(o.notificationSchemeEvents), b: null, c: null })),   // recipients dropped
});
/** One application role: seats and counts; group names and members are dropped. */
export function normaliseApplicationRole(raw: unknown): ExtendedEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>; const i = idOf(o.key), n = str(o.name);
  if (i === '' || !nameOk(n)) return null;
  return { i, n, a: cnt(o.userCount), b: o.hasUnlimitedSeats === true ? null : cnt(o.numberOfSeats), c: o.hasUnlimitedSeats === true ? 'UNLIMITED' : null };
}
/** Group member count from `total`; the member list in the same response is never read. */
export const normaliseGroupMemberTotal = (subject: string, body: unknown): ExtendedEntry | null => {
  const t = cnt((body as { total?: unknown } | null)?.total); const i = idOf(subject);
  return t === null || i === '' ? null : { i, n: '', a: t };
};
/** Audit record to a day + category key; every other attribute (author, address, object, changed values, description) is dropped. */
export function auditBucket(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { created?: unknown; category?: unknown };
  if (typeof o.created !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(o.created)) return null;
  const cat = str(o.category, 60).replace(/[^A-Za-z0-9 _.-]/g, '');
  return cat === '' ? null : `${o.created.slice(0, 10)}|${cat}`;
}

// ---- coverage statements and DTO ----
export interface ExtendedResult {
  readonly id: ExtendedDatasetId; readonly state: CoverageState; readonly reason: string | null; readonly readCount: number; readonly unreadable: number; readonly pagesRead: number;
  readonly retryAfterSeconds: number | null; readonly items: readonly ExtendedEntry[]; readonly missingScopes: readonly string[];
}
export const COVERAGE_STATEMENT: Readonly<Record<CoverageState, string>> = Object.freeze({
  COMPLETE: 'Every page of this list was read and every entry was readable. It reflects what the administrator who ran the collection could see.',
  PARTIAL: 'Part of this list was read. Counts and comparisons built on it are lower bounds, never totals.',
  NOT_PERMITTED: 'FirstTry does not have permission to read this. Nothing is known about it: this is not an empty list and not a clean result.',
  UNKNOWN: 'This could not be read or understood. Nothing is known about it.',
  DISABLED: 'Reading this is switched off. Nothing is known about it.',
});
export interface ExtendedDatasetView { readonly id: ExtendedDatasetId; readonly label: string; readonly state: CoverageState; readonly reason: string | null; readonly statement: string; readonly readCount: number | null; readonly unreadable: number; readonly requiredScopes: readonly string[]; readonly missingScopes: readonly string[]; readonly personData: string; readonly note: string }
export interface ExtendedCoverageDto { readonly flagEnabled: boolean; readonly datasets: readonly ExtendedDatasetView[]; readonly complete: number; readonly statement: string }
/** The DTO the gadget would render. A dataset with no result is UNKNOWN (or DISABLED while the flag is off); a count is shown only for COMPLETE or PARTIAL. */
export function extendedCoverageDto(flagEnabled: boolean, results: readonly ExtendedResult[]): ExtendedCoverageDto {
  const byId = new Map(results.map((r) => [r.id, r]));
  const datasets = EXTENDED_DATASET_PLAN.map((p): ExtendedDatasetView => {
    const r = flagEnabled ? byId.get(p.id) : undefined;
    const state: CoverageState = !flagEnabled ? 'DISABLED' : r ? r.state : 'UNKNOWN';
    const shown = state === 'COMPLETE' || state === 'PARTIAL';
    return { id: p.id, label: p.label, state, reason: !flagEnabled ? 'FLAG_OFF' : r ? r.reason : 'NOT_READ', statement: COVERAGE_STATEMENT[state], readCount: shown && r ? r.readCount : null, unreadable: shown && r ? r.unreadable : 0, requiredScopes: p.granularScopes, missingScopes: flagEnabled && r ? r.missingScopes : p.granularScopes, personData: p.personData, note: p.note };
  });
  return { flagEnabled, datasets, complete: datasets.filter((d) => d.state === 'COMPLETE').length, statement: 'Coverage is stated per dataset. A dataset that is not COMPLETE is never summed into a total or described as unused, duplicate or absent.' };
}
