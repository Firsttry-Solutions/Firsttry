/**
 * Remediation discovery (R71): READ-ONLY discovery and reuse of EXISTING corrective Jira tasks for findings. Pure types and constants. No Jira type, no I/O.
 * Privacy rule: every issue the core sees must carry `authority: 'VIEWER'` (read with the viewing user's own authority). Anything else is refused (fail closed).
 */
export const CONFIDENCE_CLASSES = ['LINKED_EXPLICIT', 'PROBABLE', 'AMBIGUOUS', 'NONE'] as const;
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
}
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
  search(q: { findingId: string; projectId: string; terms: readonly string[]; cursor: string | null; limit: number }): Promise<IssueSearch>;
  /** Read one issue AS THE VIEWER. */
  getIssue(issueId: string): Promise<IssueRead>;
}

export const PROGRESS_STATES = [
  'NO_LINK', 'TASK_OPEN', 'TASK_NOT_VISIBLE', 'TASK_UNAVAILABLE', 'DONE_AWAITING_EVIDENCE', 'CONFIRMED_RESOLVED', 'DONE_BUT_STILL_PRESENT', 'RECURRED',
] as const;
export type ProgressState = typeof PROGRESS_STATES[number];

export const LIMITS = Object.freeze({ MAX_LINKS: 20, MAX_OBSERVATIONS: 40, MAX_EVENTS: 40, MAX_CANDIDATES_RETURNED: 10, DEFAULT_SEARCH_LIMIT: 50, MAX_SEARCH_PAGES: 4 });

export interface TaskLink {
  readonly issueId: string; readonly issueKey: string; readonly source: 'EXPLICIT' | 'HUMAN_CONFIRMED'; readonly confidenceAtLink: Confidence;
  readonly linkedAtMs: number; /** Actor pseudonym ref (never an account id); null for EXPLICIT. */ readonly confirmedByRef: string | null; readonly idempotencyKey: string | null;
  readonly retired: boolean; readonly retiredReason: string | null;
}
export interface Observation { readonly atMs: number; readonly task: 'VISIBLE' | 'NOT_VISIBLE_OR_GONE' | 'UNAVAILABLE'; readonly statusCategory: StatusCategory | null; readonly resolved: boolean | null }
export interface ResolutionEvent { readonly atMs: number; readonly kind: 'CONFIRMED_RESOLVED' | 'DONE_BUT_STILL_PRESENT' | 'RECURRED'; readonly issueId: string; readonly evidenceHash: string }
export interface LinkLedger {
  readonly v: 1; readonly reviewItemId: string; readonly findingId: string; readonly projectId: string;
  readonly links: readonly TaskLink[]; readonly observations: readonly Observation[]; readonly events: readonly ResolutionEvent[];
}
