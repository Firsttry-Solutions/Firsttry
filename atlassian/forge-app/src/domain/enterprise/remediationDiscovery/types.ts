/**
 * Remediation discovery (R71): READ-ONLY discovery and reuse of EXISTING corrective Jira tasks for findings. Pure types and constants. No Jira type, no I/O.
 * Privacy rule: every issue the core sees must carry `authority: 'VIEWER'` (read with the viewing user's own authority). Anything else is refused (fail closed).
 */
/**
 * LINKED_EXPLICIT   a documented marker names the finding (auto-link allowed when unique).
 * STRONG_AUTHORISED no marker, but independent deterministic signals clear the documented thresholds (correlateContext), the issue was read by the viewer, and it is the only such candidate (auto-link allowed, labelled AUTO_STRONG, reversible by a human).
 * PROBABLE          one plausible candidate that does not clear the strong thresholds: a SUGGESTION, a human must confirm.
 * AMBIGUOUS         several plausible candidates or only weak evidence: a SUGGESTION list, never resolved by the app.
 * NONE              nothing credible.
 */
export const CONFIDENCE_CLASSES = ['LINKED_EXPLICIT', 'STRONG_AUTHORISED', 'PROBABLE', 'AMBIGUOUS', 'NONE'] as const;
export type Confidence = typeof CONFIDENCE_CLASSES[number];
export const STATUS_CATEGORIES = ['TODO', 'IN_PROGRESS', 'DONE', 'UNKNOWN'] as const;
export type StatusCategory = typeof STATUS_CATEGORIES[number];

/** Conventions the app DOCUMENTS and READS but NEVER WRITES (the initial architecture is read-only against Jira). */
export const DISCOVERY_CONVENTIONS = Object.freeze({
  issuePropertyKey: 'firsttry.finding',            // value: { "findingId": "<id>", "evidenceHash": "<hex64 optional>" }
  remoteLinkGlobalIdPrefix: 'firsttry:finding:',    // globalId: firsttry:finding:<findingId>
  labelPrefix: 'ft-finding-',                       // label: ft-finding-<findingId>
});
export const EXPLICIT_SOURCES = ['PROPERTY', 'REMOTE_LINK', 'LABEL'] as const;
export interface ExplicitMarker { readonly source: typeof EXPLICIT_SOURCES[number]; readonly findingId: string; readonly evidenceHash: string | null }

export interface FindingRef { readonly findingId: string; readonly projectId: string; readonly title: string; readonly evidenceHash: string }

/** An issue as read by the VIEWER. `authority` is a proof marker supplied by the adapter that read it as the viewing user; the core refuses anything else. */
export interface IssueView {
  readonly authority: 'VIEWER';
  readonly issueId: string;
  readonly key: string;
  readonly projectId: string;
  readonly summary: string;
  readonly statusCategory: StatusCategory;
  /** Whether the issue carries a resolution (the resolution name is not retained). */
  readonly resolved: boolean;
  readonly markers: readonly ExplicitMarker[];
  /** Context fields (R72), all optional: read in the same viewer request, used only as correlation signals, never persisted. */
  readonly issueType?: string | null;
  readonly components?: readonly string[];
  readonly labels?: readonly string[];
  readonly fixVersions?: readonly string[];
  readonly createdAtMs?: number | null;
  /** Ids (never stubs) of issues this issue is linked to: each is re-read as the viewer before it counts for anything. */
  readonly linkedIssueIds?: readonly string[];
}
/** Server-side context of a finding (never from the request): the affected resources whose names a corrective ticket would plausibly mention. */
export interface FindingContext {
  /** Key of the affected project, read as the viewer (null when the viewer cannot read the project). */
  readonly projectKey: string | null;
  /** Names of the affected resources (group, role, scheme, project key, permission scheme id). Each is matched as a whole phrase. */
  readonly resourceTerms: readonly string[];
  /** When the finding was first observed (ms); null when unknown (then no ticket can be STRONG: temporal plausibility is unprovable). */
  readonly observedAtMs: number | null;
}
export type SearchSource = 'EXPLICIT' | 'CONTEXT' | 'RELATED';
export type IssueRead =
  | { readonly outcome: 'VISIBLE'; readonly issue: IssueView }
  /** 404: Jira returns the same answer for "deleted" and "you may not see it". They are NOT distinguishable and are never reported as different things. */
  | { readonly outcome: 'NOT_VISIBLE_OR_GONE' }
  /** Quota wait, 5xx, network: not a verdict. */
  | { readonly outcome: 'UNAVAILABLE'; readonly code: string };
export type IssueSearch =
  | { readonly outcome: 'OK'; readonly issues: readonly IssueView[]; readonly nextCursor: string | null }
  | { readonly outcome: 'UNAVAILABLE'; readonly code: string };
export interface IssueDiscoveryPort {
  /** Search AS THE VIEWER (POST /rest/api/3/search/jql returns only issues the viewer may browse). */
  search(q: { findingId: string; projectId: string; terms: readonly string[]; cursor: string | null; limit: number; source?: SearchSource; projectKey?: string | null; ids?: readonly string[]; /** Batched EXPLICIT search (list view): one query for several findings. */ findingIds?: readonly string[] }): Promise<IssueSearch>;
  /** Read one issue AS THE VIEWER. `light` skips the marker (remote link) read: used for visibility re-verification before display. */
  getIssue(issueId: string, opts?: { light?: boolean }): Promise<IssueRead>;
}

export const PROGRESS_STATES = [
  'NO_LINK', 'TASK_OPEN', 'TASK_NOT_VISIBLE', 'TASK_UNAVAILABLE', 'DONE_AWAITING_EVIDENCE', 'CONFIRMED_RESOLVED', 'DONE_BUT_STILL_PRESENT', 'RECURRED',
] as const;
export type ProgressState = typeof PROGRESS_STATES[number];

export const LIMITS = Object.freeze({ MAX_LINKS: 20, MAX_OBSERVATIONS: 40, MAX_EVENTS: 40, MAX_CANDIDATES_RETURNED: 10, DEFAULT_SEARCH_LIMIT: 50, MAX_SEARCH_PAGES: 4, MAX_CONTEXT_PAGES: 2, MAX_ANCHORS: 5, MAX_RELATED_IDS: 50, MAX_VERIFIED_CANDIDATES: 5, MAX_REJECTED: 20, MAX_VIEW_REQUESTS: 60, LIST_PAGE_SIZE: 8, LIST_VIEW_REQUESTS: 40, LIST_DEEP_ITEMS: 2, LIST_MAX_SCAN: 300 });

export interface TaskLink {
  /** Id only. The key, summary and status of the task are NEVER stored: they are shown only from a fresh read by the viewer. */
  readonly issueId: string; readonly source: 'EXPLICIT' | 'AUTO_STRONG' | 'HUMAN_CONFIRMED'; readonly confidenceAtLink: Confidence;
  /** Signal codes that justified an AUTO_STRONG link (codes only). */
  readonly signals?: readonly string[];
  readonly linkedAtMs: number; /** Actor pseudonym ref (never an account id); null for EXPLICIT. */ readonly confirmedByRef: string | null; readonly idempotencyKey: string | null;
  readonly retired: boolean; readonly retiredReason: string | null;
  /** R75: actual time the link was retired (rejection / replacement); absent on legacy links. */ readonly retiredAtMs?: number | null;
}
export interface Observation { readonly atMs: number; readonly task: 'VISIBLE' | 'NOT_VISIBLE_OR_GONE' | 'UNAVAILABLE'; readonly statusCategory: StatusCategory | null; readonly resolved: boolean | null }
export interface ResolutionEvent { readonly atMs: number; readonly kind: 'CONFIRMED_RESOLVED' | 'DONE_BUT_STILL_PRESENT' | 'RECURRED'; readonly issueId: string; readonly evidenceHash: string }
export interface LinkLedger {
  readonly v: 1; readonly reviewItemId: string; readonly findingId: string; readonly projectId: string;
  readonly links: readonly TaskLink[];
  /** Issue ids a human rejected as the corrective task: never auto-linked again (ids only). */
  readonly rejected?: readonly string[];
  readonly observations: readonly Observation[]; readonly events: readonly ResolutionEvent[];
  /** R75: evidence reference of the item through which the state was last written; lets the system pump anchor history without a review item. */
  readonly evidenceRef?: { readonly snapshotId: string; readonly contentHash: string };
}

/** A finding of the current campaign as the list view sees it (server-side data only). */
export interface ListedFinding { readonly item: import('../decisions/ports').ReviewItemView; readonly severity: string; readonly exposure: number; readonly decided: boolean }
export interface FindingListPort { findings(): Promise<{ readonly campaignId: string | null; readonly findings: readonly ListedFinding[]; readonly truncated: boolean }> }
