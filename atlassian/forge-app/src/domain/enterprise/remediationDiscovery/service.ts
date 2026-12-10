/**
 * RemediationDiscoveryService: viewer-authority discovery, human-confirmed linking, duplicate prevention, progress monitoring and fresh post-remediation evaluation over
 * injected ports. READ-ONLY against Jira (no write call exists here or in the port). Reuses decisions authorize (sealed server-side authority), ReviewItemPort,
 * OutcomeEvidencePort, GovernanceStore (versioned compare-and-set) and derive.evaluateVerification (the only place a VERIFIED outcome can be decided).
 *
 * PRIVACY: issue content (key, summary, status) reaches a response ONLY from a read made as the viewing user in this very request. A stored link whose issue the
 * viewer cannot read yields `hiddenTaskMayExist: true` and NO content, NO stored history. Visibility is never inferred from stored data or from another user's read.
 */
import { isUnknownSeverity, severityRank } from '../severity';
import { canonicalJson, sha256Hex } from '../canonical';
import { remediationLinkKey } from '../storageKeys';
import type { AuditEvent, Clock } from '../sharedContracts';
import { authorize, type AuthVerifier } from '../decisions/authz';
import { evaluateVerification, type VerificationVerdict } from '../decisions/derive';
import type { GovernanceStore, OutcomeEvidencePort, ReviewItemPort, ReviewItemView } from '../decisions/ports';
import { correlate, type Candidate, type Correlation } from './correlate';
import { correlateContext, relatedIds } from './context';
import { activeLink, deriveProgress, recordObservation, type Progress } from './progress';
import { attributionRefusal } from '../actionAttribution';
import { planAppend, TX_MAX_OPS, type Attestor, type DeriveHint } from '../remediationHistory/history';
import { LIMITS, type Confidence, type FindingContext, type FindingListIndex, type FindingListPort, type FindingRef, type IssueDiscoveryPort, type IssueRead, type IssueView, type LinkLedger, type ListedFinding, type ListIndexEntry, type TaskLink } from './types';
import { classifyFinding, evidenceGapReasons, REMEDIATION_SECTIONS, type Classified, type Coverage, type RemediationSection } from './classify';

export interface DiscoveryDeps {
  store: GovernanceStore; clock: Clock; auth: AuthVerifier; reviewItems: ReviewItemPort; evidence: OutcomeEvidencePort; issues: IssueDiscoveryPort;
  /** Server-side finding title (never from the request). */
  findingTitle(findingId: string): string;
  verificationMaxAgeMs: number;
  /**
   * R72: server-side context of the finding (affected resource names, project key read as the VIEWER, first observation time). When absent the R71 behaviour is unchanged
   * (explicit markers and literal/lexical matching only). It never comes from the request.
   */
  findingContext?(item: ReviewItemView): Promise<FindingContext>;
  /**
   * R74 continuity: server-side resource scope of the finding (stable text derived from stored evidence, never from the request). With it, a link, an explicit-marker link or a
   * REJECTED association is carried to the same finding (findingId + project + scope) in later campaigns. Absent: the per-review-item ledger only (R72 behaviour).
   */
  findingScope?(item: ReviewItemView): Promise<string | null>;
  /** R74 list view: the findings of the current campaign (server-side; permission is the guard's VIEW_CAMPAIGNS). */
  findingList?: FindingListPort;
  /**
   * R75 durable history: every material event (link, rejection, recurrence) is anchored in the formal remediation history in the SAME entity transaction as the operational state
   * (all-or-nothing). `attest` binds a person's pseudonym to the event (erasable actor link + commitment); `identityPersisted` is DE-01/DE-17 (false: human actions are recorded NOT_PERSISTED).
   */
  attest?: Attestor; identityPersisted?: () => boolean;
}
export interface TaskDto { issueKey: string; summary: string; statusCategory: string; resolved: boolean }
export interface CandidateDto extends TaskDto { issueId: string; confidence: Confidence; reasons: readonly string[]; score: number; evidenceHashMatches: boolean | null }
export interface FindingTaskView {
  reviewItemId: string; findingId: string; state: Progress['state']; confidence: Confidence; requiresHumanConfirmation: boolean;
  /** The linked task, present only when the viewer read it in this request. */
  task: TaskDto | null; candidates: CandidateDto[];
  /** A stored link exists whose task this viewer cannot read: show only "a corrective task may exist that you cannot see". */
  hiddenTaskMayExist: boolean; reopenSignal: boolean; recurrenceOfIssueKey: string | null; reasons: string[]; searchComplete: boolean; version: number;
  /** How the visible task was linked (explicit marker, automatic strong match, human confirmation) and, for an automatic link, the signal codes; null when no task is visible. */
  linkSource: TaskLink['source'] | null; linkSignals: readonly string[];
}
export type Outcome<T> = { status: 'OK'; data: T; audit: AuditEvent[]; reevaluationTriggers: string[] } | { status: 'REFUSED' | 'CONFLICT' | 'REPLAY'; code: string; data: T | null; audit: AuditEvent[]; reevaluationTriggers: string[] };

const ID = /^[A-Za-z0-9_.-]{1,64}$/, ITEM = /^rvw_[0-9a-f]{32}$/, IDEM = /^[A-Za-z0-9_.:-]{8,120}$/, ISSUE_ID = /^[0-9]{1,18}$/;
/** Id of the authoritative state of a finding with a known resource scope (shared by the service and the evidence-pack reader). */
export const scopedSubjectId = (item: { findingId: string; projectId: string }, scope: string): string => `fsc_${sha256Hex(`${item.findingId}|${item.projectId}|${scope}`).slice(0, 32)}`;
export const scopedSubjectKey = (item: { findingId: string; projectId: string }, scope: string): { subjectId: string; key: string } => { const subjectId = scopedSubjectId(item, scope); return { subjectId, key: remediationLinkKey(subjectId) }; };
export const ledgerKey = (reviewItemId: string): string => remediationLinkKey(reviewItemId);
export interface FindingRow extends FindingTaskView {
  projectId: string; severity: string; exposure: number;
  /** FULL: discovered in depth this view. LINKED: the linked task was read. SUGGESTIONS: batched search found possible tasks (content only after a per-row check). NOT_CHECKED: over the per-view budget. */
  checked: 'FULL' | 'LINKED' | 'SUGGESTIONS' | 'NOT_CHECKED'; suggestionCount: number; decisionNeeded: 'DECISION_REQUIRED' | 'CONFIRM_TASK' | 'REOPEN_REVIEW' | null;
  evidenceRef: { snapshotId: string; contentHash: string; collectedAtUtc: string };
  /** R75: exactly one section; whether a person must act; the per-finding coverage limitations; and what the app tries on its own (never a Jira write). */
  section: RemediationSection; humanDecisionRequired: boolean; coverage: Coverage; recovery: Classified['recovery'];
}
/** List-level coverage (R75): never hides an incomplete list. `complete` is false when any item was not listed (scan cap), unreadable, or vanished on the page. */
export interface ListCoverage { campaignItems: number; listed: number; unreadable: number; vanishedOnPage: number; nonReviewable: number; rowsOnPage: number; rowsWithLimitedCoverage: number; /** R76c: entries whose severity is not one of the five (data-quality); they are listed, ordered as MEDIUM, never as INFO. */ unknownSeverity?: number; complete: boolean }
export interface FindingPage { campaignId: string | null; rows: FindingRow[]; nextCursor: string | null; total: number; truncated: boolean; coverage: ListCoverage; sectionCounts: Record<RemediationSection, number>; requestBudget: { deepItems: number } }
type ListKey = readonly [number, number, string, string];
const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const listKey = (e: ListIndexEntry): ListKey => [-severityRank(e.severity), -e.exposure, e.findingId, e.reviewItemId];
const cmpKey = (a: ListKey, b: ListKey): number => a[0] - b[0] || a[1] - b[1] || cmpStr(a[2], b[2]) || cmpStr(a[3], b[3]);
/** Index of the first entry strictly after `key` (binary search over the sorted entries). */
function firstAfter(sorted: readonly ListIndexEntry[], key: ListKey): number { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (cmpKey(listKey(sorted[m]), key) <= 0) lo = m + 1; else hi = m; } return lo; }
const encodeListCursor = (campaignId: string | null, k: ListKey): string => Buffer.from(JSON.stringify([1, campaignId, ...k]), 'utf8').toString('base64url');
function decodeListCursor(c: unknown): { campaignId: string | null; key: ListKey } | null {
  if (typeof c !== 'string' || c.length === 0 || c.length > 400 || !/^[A-Za-z0-9_-]+$/.test(c)) return null;
  try {
    const a = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as unknown[];
    if (!Array.isArray(a) || a.length !== 6 || a[0] !== 1 || !(a[1] === null || (typeof a[1] === 'string' && a[1].length <= 80)) || typeof a[2] !== 'number' || typeof a[3] !== 'number' || !Number.isInteger(a[2]) || !Number.isInteger(a[3]) || typeof a[4] !== 'string' || typeof a[5] !== 'string' || a[4].length > 80 || a[5].length > 80) return null;
    return { campaignId: a[1] as string | null, key: [a[2], a[3], a[4], a[5]] };
  } catch { return null; }
}
const dto = (i: IssueView): TaskDto => ({ issueKey: i.key, summary: i.summary.slice(0, 200), statusCategory: i.statusCategory, resolved: i.resolved });

export class RemediationDiscoveryService {
  constructor(private readonly d: DiscoveryDeps) {
    if (!d || !d.store || !d.clock || !d.auth || !d.reviewItems || !d.evidence || !d.issues || typeof d.findingTitle !== 'function') throw new Error('DISCOVERY_DEPENDENCY_MISSING');
  }
  /** DE-01/DE-17: absent dependency = persisted (pre-R76 callers); the resolver always supplies it. */
  private persisted(): boolean { return this.d.identityPersisted ? this.d.identityPersisted() : true; }
  private audit(a: { actor: unknown }, kind: string, cap: 'VIEW_CAMPAIGNS' | 'MANAGE_REMEDIATION', outcome: AuditEvent['outcome'], subject: string | null, code: string | null): AuditEvent {
    const at = this.d.clock.nowMs();
    return { eventId: `rd-${kind}-${at}-${subject ?? 'none'}`.slice(0, 120), occurredAtUtc: new Date(at).toISOString(), kind, actor: a.actor as AuditEvent['actor'], capability: cap, outcome, subjectRef: subject, evidenceContentHash: null, reasonCode: code };
  }
  private refuse<T>(code: string, actor: unknown = { kind: 'NONE', ref: null }, kind = 'REMEDIATION_DISCOVERY', cap: 'VIEW_CAMPAIGNS' | 'MANAGE_REMEDIATION' = 'VIEW_CAMPAIGNS', subject: string | null = null): Outcome<T> {
    return { status: 'REFUSED', code, data: null, audit: [this.audit({ actor }, kind, cap, 'DENIED', subject, code)], reevaluationTriggers: [] };
  }
  /** THE authoritative remediation state of a finding: the stable finding+resource scope (`fsc_`) when known, else the review item. Campaign review items only REFERENCE it. */
  private async subject(item: ReviewItemView): Promise<{ subjectId: string; key: string; scoped: boolean }> {
    const sc = this.d.findingScope ? await this.d.findingScope(item) : null;
    if (sc === null) return { subjectId: item.reviewItemId, key: ledgerKey(item.reviewItemId), scoped: false };
    const id = scopedSubjectId(item, sc);
    return { subjectId: id, key: remediationLinkKey(id), scoped: true };
  }
  private async load(itemId: string, item: ReviewItemView): Promise<{ ledger: LinkLedger; version: number }> {
    const { key, scoped } = await this.subject(item);
    let cell = await this.d.store.get(key);
    const version = cell?.version ?? 0;
    // no authoritative cell yet: a state written per review item before the shared state existed seeds it (create-only on the next save)
    if (!cell && scoped) cell = await this.d.store.get(ledgerKey(itemId));
    if (!cell) return { ledger: { v: 1, reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, links: [], observations: [], events: [] }, version: 0 };
    const l = JSON.parse(cell.value) as LinkLedger;   // our own writes only; a malformed cell throws (never silently reset)
    if (l.v !== 1 || l.findingId !== item.findingId || l.projectId !== item.projectId || (!scoped && l.reviewItemId !== itemId)) throw new Error('DISCOVERY_LEDGER_INVALID');
    return { ledger: scoped ? { ...l, reviewItemId: itemId } : l, version };
  }
  /**
   * Compare-and-set save of the AUTHORITATIVE state on exactly the version that was loaded (a stale writer, e.g. another campaign's item, is refused: CONFLICT, nothing written), together
   * with every not-yet-anchored material event of `prev` and `l` in ONE transaction. A history that cannot be extended (tampered, backlog beyond one transaction) refuses the change: nothing is written.
   */
  private async save(l: LinkLedger, version: number, item: ReviewItemView, o: { prev: LinkLedger; hint?: DeriveHint }): Promise<{ ok: boolean; conflict: boolean; code: string }> {
    const { subjectId, key, scoped } = await this.subject(item);
    const stored: LinkLedger = { ...l, reviewItemId: scoped ? subjectId : l.reviewItemId, evidenceRef: { snapshotId: item.observedIn.snapshotId, contentHash: item.observedIn.contentHash } };
    const subject = { subjectId, reviewItemId: item.reviewItemId, findingId: item.findingId, projectId: item.projectId, observedIn: stored.evidenceRef! };
    for (let attempt = 0; attempt < 2; attempt++) {
      const plan = await planAppend(this.d.store, subject, [o.prev, l], this.d.clock.nowMs(), { attest: this.d.attest, identityPersisted: this.d.identityPersisted ? this.d.identityPersisted() : true, ...(o.hint ? { hint: o.hint } : {}) }, TX_MAX_OPS - 1);
      if (plan.status === 'REFUSED' || plan.status === 'INVALID') return { ok: false, conflict: false, code: plan.code };
      if (plan.status === 'PLAN' && plan.remaining > 0) return { ok: false, conflict: false, code: 'HISTORY_BACKLOG' };
      const r = await this.d.store.transact([{ key, expectVersion: version === 0 ? null : version, value: canonicalJson(stored) }, ...(plan.status === 'PLAN' ? plan.writes : [])]);
      if (r.status === 'COMMITTED') return { ok: true, conflict: false, code: 'OK' };
      if (r.key === key) return { ok: false, conflict: true, code: 'VERSION_CONFLICT' };   // the authoritative state moved: re-load and decide again
    }
    return { ok: false, conflict: true, code: 'HISTORY_VERSION_CONFLICT' };   // the history head moved twice (a concurrent anchoring): nothing was written, retry
  }
  private finding(item: ReviewItemView): FindingRef { return { findingId: item.findingId, projectId: item.projectId, title: this.d.findingTitle(item.findingId), evidenceHash: item.observedIn.contentHash }; }

  /** Search as the viewer (bounded pages). Authority proof is checked on every issue: a non-VIEWER issue voids the whole result. */
  private async search(f: FindingRef, cursor: string | null, q: { source?: 'EXPLICIT' | 'CONTEXT' | 'RELATED'; terms?: readonly string[]; projectKey?: string | null; ids?: readonly string[]; pages?: number } = {}): Promise<{ issues: IssueView[]; complete: boolean; unavailable: string | null }> {
    const out: IssueView[] = []; let cur = cursor;
    for (let p = 0; p < (q.pages ?? LIMITS.MAX_SEARCH_PAGES); p++) {
      const r = await this.d.issues.search({ findingId: f.findingId, projectId: f.projectId, terms: q.terms ?? [], cursor: cur, limit: LIMITS.DEFAULT_SEARCH_LIMIT, ...(q.source ? { source: q.source, projectKey: q.projectKey ?? null, ...(q.ids ? { ids: q.ids } : {}) } : {}) });
      if (r.outcome === 'UNAVAILABLE') return { issues: out, complete: false, unavailable: r.code };
      for (const i of r.issues) { if (i.authority !== 'VIEWER') throw new Error('DISCOVERY_AUTHORITY_NOT_PROVEN'); out.push(i); }
      if (r.nextCursor === null) return { issues: out, complete: true, unavailable: null };
      cur = r.nextCursor;
    }
    return { issues: out, complete: false, unavailable: null };
  }
  private async readTask(id: string, light = false): Promise<IssueRead> {
    const r = await this.d.issues.getIssue(id, light ? { light: true } : undefined);
    if (r.outcome === 'VISIBLE' && r.issue.authority !== 'VIEWER') throw new Error('DISCOVERY_AUTHORITY_NOT_PROVEN');
    return r;
  }

  /**
   * Gather candidates from every source, all as the viewer and all bounded: EXPLICIT (marker/id), CONTEXT (project + affected resource names) and RELATED (issues linked to anchors:
   * issues that already match by identifier or resource, and the earlier tasks of this finding in the ledger). A stored id is only ever an anchor; it becomes visible content only through a viewer read.
   */
  private async gather(f: FindingRef, ledger: LinkLedger, ctx: FindingContext | null, cursor: string | null): Promise<{ issues: IssueView[]; anchors: IssueView[]; complete: boolean; unavailable: string | null }> {
    const s = await this.search(f, cursor);
    const byId = new Map<string, IssueView>(s.issues.map(i => [i.issueId, i]));
    let complete = s.complete; let unavailable = s.unavailable; const anchors: IssueView[] = [];
    if (ctx) {
      const terms = ctx.resourceTerms;
      const c = await this.search(f, null, { source: 'CONTEXT', terms, projectKey: ctx.projectKey, pages: LIMITS.MAX_CONTEXT_PAGES });
      for (const i of c.issues) if (!byId.has(i.issueId)) byId.set(i.issueId, i);
      complete = complete && c.complete; unavailable = unavailable ?? c.unavailable;
      // earlier tasks of this finding (retired links): read FRESH as the viewer; an unreadable one contributes nothing
      for (const l of ledger.links.filter(x => x.retired && !(ledger.rejected ?? []).includes(x.issueId)).slice(-3)) { const r = await this.readTask(l.issueId, true); if (r.outcome === 'VISIBLE') anchors.push(r.issue); }
      const ids = relatedIds(f, ctx, [...byId.values()], anchors);
      if (ids.length > 0) {
        const r = await this.search(f, null, { source: 'RELATED', ids, pages: 1 });
        for (const i of r.issues) if (!byId.has(i.issueId)) byId.set(i.issueId, i);
        complete = complete && r.complete; unavailable = unavailable ?? r.unavailable;
      }
    }
    return { issues: [...byId.values()], anchors, complete, unavailable };
  }

  /** Discover candidates and report current progress. Auto-records ONLY a LINKED_EXPLICIT match (evidence-backed marker) or a unique STRONG_AUTHORISED match (documented thresholds, labelled, reversible), and only when no active link exists. */
  async discover(auth: unknown, req: { reviewItemId: string; cursor?: string | null }): Promise<Outcome<FindingTaskView>> {
    const dec = authorize(auth, 'VIEW_CAMPAIGNS', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason);
    const actor = (auth as { actor: unknown }).actor;
    if (!req || typeof req.reviewItemId !== 'string' || !ITEM.test(req.reviewItemId)) return this.refuse('REVIEW_ITEM_ID_INVALID', actor);
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return this.refuse('REVIEW_ITEM_NOT_FOUND', actor);
    let { ledger, version } = await this.load(item.reviewItemId, item);
    const f = this.finding(item);
    const ctx = this.d.findingContext ? await this.d.findingContext(item) : null;
    const rejected = new Set(ledger.rejected ?? []);
    const g = await this.gather(f, ledger, ctx, req.cursor ?? null);
    // Permission race: a search index may lag behind a visibility change. Every candidate that could be DISPLAYED or AUTO-LINKED is re-read directly as the viewer; one that is no longer
    // readable is dropped and the correlation is recomputed over what the viewer can read NOW (one pass; deleted and hidden are indistinguishable, both are simply absent).
    const pool = g.issues.filter(i => !rejected.has(i.issueId));
    const run = (issues: readonly IssueView[]): Correlation => (ctx ? correlateContext(f, ctx, issues, g.anchors) : correlate(f, issues));
    let corr = run(pool); const fresh = new Map<string, IssueView>(); const gone = new Set<string>();
    const verify = async (c: Correlation): Promise<void> => {
      for (const cand of c.candidates.slice(0, LIMITS.MAX_VERIFIED_CANDIDATES)) {
        if (fresh.has(cand.issue.issueId) || gone.has(cand.issue.issueId)) continue;
        const r = await this.readTask(cand.issue.issueId, true);
        if (r.outcome === 'VISIBLE') fresh.set(cand.issue.issueId, r.issue); else if (r.outcome === 'NOT_VISIBLE_OR_GONE') gone.add(cand.issue.issueId);
      }
    };
    await verify(corr);
    if (gone.size > 0) { corr = run(pool.filter(i => !gone.has(i.issueId))); await verify(corr); }
    const link = activeLink(ledger);
    const triggers: string[] = [];
    const top = corr.candidates[0];
    // R75 auto-link policy. A NEW exclusive automatic relationship needs ALL of: a viewer-verified candidate, sufficient evidence (a marker whose evidence hash names different evidence is NOT sufficient),
    // no unresolved conflict (corr is LINKED_EXPLICIT/STRONG_AUTHORISED only when unique and unrejected), and a COMPLETE search (no competing match can remain undiscovered). There is NO exception for an
    // "anchor" (an earlier task of this finding carrying a label/property): under an incomplete search it stays a SUGGESTION. An EXISTING active link is never re-decided here (it is re-read as the viewer each display).
    const hashMismatch = !!top && corr.confidence === 'LINKED_EXPLICIT' && top.evidenceHashMatches === false;
    const autoOk = !link && !!top && !gone.has(top.issue.issueId) && fresh.has(top.issue.issueId) && g.complete && !hashMismatch && (corr.confidence === 'LINKED_EXPLICIT' || corr.confidence === 'STRONG_AUTHORISED');
    const withheld = !link && !autoOk && corr.confidence === 'LINKED_EXPLICIT' && (!g.complete || hashMismatch);
    if (hashMismatch && !link) corr = { ...corr, reasons: [...corr.reasons, 'MARKER_EVIDENCE_HASH_MISMATCH'] };
    if (autoOk) {
      const strong = corr.confidence === 'STRONG_AUTHORISED';
      const nl: TaskLink = { issueId: top.issue.issueId, source: strong ? 'AUTO_STRONG' : 'EXPLICIT', confidenceAtLink: strong ? 'STRONG_AUTHORISED' : 'LINKED_EXPLICIT', ...(strong ? { signals: top.reasons } : {}), linkedAtMs: this.d.clock.nowMs(), confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null };
      const next: LinkLedger = { ...ledger, links: [...ledger.links, nl].slice(-LIMITS.MAX_LINKS) };
      if ((await this.save(next, version, item, { prev: ledger })).ok) { ledger = next; version += 1; triggers.push(strong ? 'REMEDIATION_TASK_LINKED_AUTO' : 'REMEDIATION_TASK_LINKED_EXPLICIT'); }
    } else if (link && corr.candidates.some(c => c.issue.issueId !== link.issueId && c.reasons.some(x => x.startsWith('MARKER_')))) {
      corr = { confidence: 'AMBIGUOUS', candidates: corr.candidates, reasons: [...corr.reasons, 'EXPLICIT_MARKER_CONFLICTS_WITH_CURRENT_LINK'] };
    }
    const cur = activeLink(ledger);
    const task = cur ? await this.readTask(cur.issueId) : null;
    const hidden = !!cur && task?.outcome === 'NOT_VISIBLE_OR_GONE';
    const prog = deriveProgress({ ledger, task, verdict: null });
    // A viewer who cannot read the linked task learns ONLY that one may exist: no state, class, source, signal or candidate derived from it.
    const shown = hidden ? [] : corr.candidates.filter(c => fresh.has(c.issue.issueId) && (!cur || c.issue.issueId !== cur.issueId)).slice(0, LIMITS.MAX_VERIFIED_CANDIDATES);
    const confidence: Confidence = hidden ? 'NONE' : cur ? (cur.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : cur.confidenceAtLink) : withheld ? 'PROBABLE' : corr.confidence;
    const view: FindingTaskView = {
      reviewItemId: item.reviewItemId, findingId: item.findingId, state: prog.state, confidence,
      requiresHumanConfirmation: !cur && (corr.confidence === 'PROBABLE' || corr.confidence === 'AMBIGUOUS' || withheld) && shown.length > 0,
      task: task?.outcome === 'VISIBLE' ? dto(task.issue) : null,
      candidates: shown.map((c: Candidate) => ({ ...dto(fresh.get(c.issue.issueId) as IssueView), issueId: c.issue.issueId, confidence: c.confidence, reasons: c.reasons, score: c.score, evidenceHashMatches: c.evidenceHashMatches })),
      hiddenTaskMayExist: hidden, reopenSignal: false, recurrenceOfIssueKey: null,
      reasons: [...new Set([...prog.reasons, ...(hidden ? [] : corr.reasons), ...(g.unavailable ? [`SEARCH_UNAVAILABLE_${g.unavailable}`] : []), ...(g.complete ? [] : ['SEARCH_INCOMPLETE'])])].sort(), searchComplete: g.complete, version,
      linkSource: task?.outcome === 'VISIBLE' && cur ? cur.source : null, linkSignals: task?.outcome === 'VISIBLE' && cur?.source === 'AUTO_STRONG' ? cur.signals ?? [] : [],
    };
    return { status: 'OK', data: view, audit: [], reevaluationTriggers: triggers };
  }

  /**
   * R74/R75 per-finding list of the CURRENT campaign. Customers never type a review item id.
   *
   * ORDER (R75): severity, then exposure, then finding id, then review item id: a total order computed from the cheap INDEX (item records only) BEFORE any ledger, review-item or Jira work, so a CRITICAL
   * finding is on page 1 whatever its position in the campaign. Linked/resolved findings are NOT demoted globally (that would need every ledger on every view); the gadget groups the page's rows by section.
   *
   * PAGINATION (R75): keyset cursor = (campaign id, severity rank, exposure, finding id, review item id) of the last row; the next page is every entry strictly AFTER that key. Never an offset, so a change
   * between pages cannot shift rows into a duplicate or skip: an item REMOVED just disappears; an item INSERTED sorts into its place (not shown if before the cursor: a fresh first page shows it); an item
   * whose severity/exposure CHANGED is shown where its new key falls (it may then repeat a row already seen, or be missed until the next fresh first page, never silently corrupt a page). A cursor for another
   * campaign is refused (CURSOR_STALE: restart from the first page). `total` and `truncated` describe the scan honestly: truncated is true only when the campaign has more items than LIST_MAX_SCAN.
   *
   * COST: ledgers, review items and Jira are touched for the PAGE'S rows only. Linked rows cost one direct viewer read each (one bounded retry for a transient failure); the first LIST_DEEP_ITEMS unlinked rows
   * get the full discovery; every other unlinked row shares ONE batched search and shows only a suggestion COUNT. A row whose Jira read fails is NOT_CHECKED/TEMPORARY_FAILURE, never an error text or a pass.
   */
  async list(auth: unknown, req: { cursor?: string | null }): Promise<Outcome<FindingPage>> {
    const dec = authorize(auth, 'VIEW_CAMPAIGNS', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason);
    const actor = (auth as { actor: unknown }).actor;
    const cur = req?.cursor ?? null;
    const after = cur === null ? null : decodeListCursor(cur);
    if (cur !== null && after === null) return this.refuse('CURSOR_INVALID', actor);
    const port = this.d.findingList;
    if (!port || !(port.index || port.findings)) return this.refuse('LIST_NOT_AVAILABLE', actor);
    let idx: FindingListIndex; let preloaded: Map<string, ListedFinding> | null = null;
    if (port.index) idx = await port.index();
    else {
      const src = await port.findings!(); const kept = src.findings.slice(0, LIMITS.LIST_MAX_SCAN); preloaded = new Map(kept.map((lf) => [lf.item.reviewItemId, lf]));
      idx = { campaignId: src.campaignId, entries: kept.map((lf) => ({ reviewItemId: lf.item.reviewItemId, findingId: lf.item.findingId, projectId: lf.item.projectId, severity: lf.severity, exposure: lf.exposure, reviewable: lf.item.state === 'REVIEWABLE', notReviewableReasons: lf.item.notReviewableReasons })), campaignItems: src.findings.length, unreadable: 0, truncated: src.truncated || src.findings.length > LIMITS.LIST_MAX_SCAN };
    }
    if (after && after.campaignId !== idx.campaignId) return this.refuse('CURSOR_STALE', actor);
    const sorted = [...idx.entries].sort((a, b) => cmpKey(listKey(a), listKey(b)));
    const from = after ? firstAfter(sorted, after.key) : 0;
    const slice = sorted.slice(from, from + LIMITS.LIST_PAGE_SIZE);
    const hydrated = preloaded ?? (slice.length > 0 && port.hydrate ? await port.hydrate(slice.map((e) => e.reviewItemId)) : new Map<string, ListedFinding>());
    // a finding that vanished between the index and the page read is reported (coverage), never silently dropped
    const page: Array<{ lf: ListedFinding; ledger: LinkLedger; version: number; link: TaskLink | null }> = []; let vanished = 0;
    for (const en of slice) {
      const lf = hydrated.get(en.reviewItemId); if (!lf) { vanished++; continue; }
      const { ledger, version } = await this.load(lf.item.reviewItemId, lf.item); page.push({ lf, ledger, version, link: activeLink(ledger) });
    }
    type PageEntry = typeof page[number];
    const rows: FindingRow[] = []; let deep = 0; let retries = 0; const trig: string[] = [];
    const pending: Array<{ e: PageEntry; at: number }> = [];
    const wrap = (e: PageEntry, v: FindingTaskView, checked: FindingRow['checked'], n: number): FindingRow => {
      const it = e.lf.item; const lastEv = e.ledger.events[e.ledger.events.length - 1];
      // the list derives no fresh verdict, so a recurrence / Done-but-present recorded by an earlier refresh (the ledger's latest event for the active task) is what asks for a reopen decision
      const reopen = v.reopenSignal || v.state === 'RECURRED' || v.state === 'DONE_BUT_STILL_PRESENT' || (!!e.link && !!lastEv && (lastEv.kind === 'RECURRED' || lastEv.kind === 'DONE_BUT_STILL_PRESENT') && lastEv.issueId === e.link.issueId);
      const decisionNeeded: FindingRow['decisionNeeded'] = reopen ? 'REOPEN_REVIEW' : v.requiresHumanConfirmation || n > 0 ? 'CONFIRM_TASK' : !e.lf.decided && evidenceGapReasons(it.notReviewableReasons).length === 0 ? 'DECISION_REQUIRED' : null;
      const cl = classifyFinding({ notReviewableReasons: it.notReviewableReasons, state: v.state, hiddenTaskMayExist: v.hiddenTaskMayExist, hasVisibleTask: v.task !== null, checked, suggestionCount: n, decisionNeeded,
        reasons: v.reasons, searchComplete: v.searchComplete, ledgerResolved: !!e.link && lastEv?.kind === 'CONFIRMED_RESOLVED' });
      return { ...v, projectId: it.projectId, severity: e.lf.severity, exposure: e.lf.exposure, checked, suggestionCount: n, decisionNeeded, section: cl.section, humanDecisionRequired: cl.humanDecisionRequired, coverage: cl.coverage, recovery: cl.recovery,
        evidenceRef: { snapshotId: it.observedIn.snapshotId, contentHash: it.observedIn.contentHash, collectedAtUtc: it.observedIn.collectedAtUtc } };
    };
    const plain = (e: PageEntry, task: IssueRead | null, extra: string[] = []): FindingTaskView => {
      const it = e.lf.item; const prog = deriveProgress({ ledger: e.ledger, task, verdict: null }); const hidden = !!e.link && task?.outcome === 'NOT_VISIBLE_OR_GONE';
      const vis = task?.outcome === 'VISIBLE' && e.link ? task.issue : null;
      return { reviewItemId: it.reviewItemId, findingId: it.findingId, state: prog.state, confidence: hidden || !e.link ? 'NONE' : e.link.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : e.link.confidenceAtLink, requiresHumanConfirmation: false,
        task: vis ? dto(vis) : null, candidates: [], hiddenTaskMayExist: hidden, reopenSignal: prog.reopenSignal, recurrenceOfIssueKey: null, reasons: [...new Set([...(hidden ? [] : prog.reasons), ...extra])].sort(), searchComplete: true, version: e.version,
        linkSource: vis && e.link ? e.link.source : null, linkSignals: vis && e.link?.source === 'AUTO_STRONG' ? e.link.signals ?? [] : [] };
    };
    for (const e of page) {
      try {
        if (e.link) {
          let t = await this.readTask(e.link.issueId, true);
          if (t.outcome === 'UNAVAILABLE' && retries < LIMITS.LIST_RETRY_READS) { retries++; t = await this.readTask(e.link.issueId, true); }   // authorised automatic recovery: one bounded retry of a transient read
          rows.push(wrap(e, plain(e, t), 'LINKED', 0)); continue;
        }
        if (deep < LIMITS.LIST_DEEP_ITEMS) { deep++; const r = await this.discover(auth, { reviewItemId: e.lf.item.reviewItemId }); if (r.status === 'OK') { trig.push(...r.reevaluationTriggers); rows.push(wrap(e, r.data, 'FULL', r.data.candidates.length)); continue; } }
      } catch (x) { if (x instanceof Error && x.message === 'DISCOVERY_AUTHORITY_NOT_PROVEN') throw x; rows.push(wrap(e, plain(e, null, ['SEARCH_UNAVAILABLE_READ_FAILED']), 'NOT_CHECKED', 0)); continue; }
      pending.push({ e, at: rows.length }); rows.push(wrap(e, plain(e, null, ['SEARCH_UNAVAILABLE_NOT_CHECKED']), 'NOT_CHECKED', 0));
    }
    if (pending.length > 0) {
      try {
        const ids = [...new Set(pending.map(p => p.e.lf.item.findingId))];
        const r = await this.d.issues.search({ findingId: ids[0], projectId: pending[0].e.lf.item.projectId, terms: [], cursor: null, limit: LIMITS.DEFAULT_SEARCH_LIMIT, source: 'EXPLICIT', findingIds: ids });
        if (r.outcome === 'OK') {
          for (const i of r.issues) if (i.authority !== 'VIEWER') throw new Error('DISCOVERY_AUTHORITY_NOT_PROVEN');
          const rejected = (e: PageEntry): Set<string> => new Set(e.ledger.rejected ?? []);
          for (const p of pending) { const rj = rejected(p.e); const n = correlate(this.finding(p.e.lf.item), r.issues.filter(i => !rj.has(i.issueId))).candidates.length; rows[p.at] = wrap(p.e, plain(p.e, null, r.nextCursor === null ? [] : ['SEARCH_INCOMPLETE']), 'SUGGESTIONS', n); }
        } else for (const p of pending) rows[p.at] = wrap(p.e, plain(p.e, null, [`SEARCH_UNAVAILABLE_${r.code}`]), 'NOT_CHECKED', 0);
      } catch (x) { if (x instanceof Error && x.message === 'DISCOVERY_AUTHORITY_NOT_PROVEN') throw x; }
    }
    const last = slice[slice.length - 1];
    const more = !!last && from + slice.length < sorted.length;
    const sectionCounts = Object.fromEntries(REMEDIATION_SECTIONS.map((k) => [k, rows.filter((r) => r.section === k).length])) as Record<RemediationSection, number>;
    const coverage: ListCoverage = { campaignItems: idx.campaignItems, listed: sorted.length, unreadable: idx.unreadable, vanishedOnPage: vanished, nonReviewable: sorted.filter((e) => evidenceGapReasons(e.notReviewableReasons).length > 0).length, rowsWithLimitedCoverage: rows.filter((r) => r.coverage.level === 'LIMITED').length, rowsOnPage: rows.length,
      unknownSeverity: sorted.filter((e) => isUnknownSeverity(e.severity)).length, complete: !idx.truncated && idx.unreadable === 0 && vanished === 0 && !sorted.some((e) => isUnknownSeverity(e.severity)) };
    return { status: 'OK', data: { campaignId: idx.campaignId, rows, nextCursor: more ? encodeListCursor(idx.campaignId, listKey(last)) : null, total: sorted.length, truncated: idx.truncated, coverage, sectionCounts, requestBudget: { deepItems: deep } }, audit: [], reevaluationTriggers: trig };
  }

  /** A HUMAN confirms a task for the finding. Requires MANAGE_REMEDIATION, a task the confirming user can read, and refuses a second confirmed link (unless the finding RECURRED). */
  async confirmLink(auth: unknown, req: { reviewItemId: string; issueId: string; idempotencyKey: string }): Promise<Outcome<{ issueKey: string; confidence: Confidence; version: number }>> {
    const dec = authorize(auth, 'MANAGE_REMEDIATION', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason, undefined, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION');
    const actor = (auth as { actor: { kind: string; ref: string | null } }).actor;
    const bad = (code: string) => this.refuse<{ issueKey: string; confidence: Confidence; version: number }>(code, actor, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', req && typeof req.reviewItemId === 'string' && ITEM.test(req.reviewItemId) ? req.reviewItemId : null);
    if (!req || typeof req.reviewItemId !== 'string' || !ITEM.test(req.reviewItemId)) return bad('REVIEW_ITEM_ID_INVALID');
    if (typeof req.issueId !== 'string' || !ISSUE_ID.test(req.issueId)) return bad('ISSUE_ID_INVALID');
    if (typeof req.idempotencyKey !== 'string' || !IDEM.test(req.idempotencyKey)) return bad('IDEMPOTENCY_KEY_INVALID');
    const gate = attributionRefusal('CONFIRM_LINK', this.persisted());   // R76: a material confirmation needs an accountable person; never stored unattributed
    if (gate) return bad(gate);
    if (actor.kind !== 'PSEUDONYM' || !actor.ref) return bad('HUMAN_ACTOR_REQUIRED');
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return bad('REVIEW_ITEM_NOT_FOUND');
    const { ledger, version } = await this.load(item.reviewItemId, item);
    const replay = ledger.links.find(l => l.idempotencyKey === req.idempotencyKey);
    if (replay) return replay.issueId === req.issueId
      ? { status: 'REPLAY', code: 'REPLAY', data: { issueKey: '', confidence: replay.confidenceAtLink, version }, audit: [], reevaluationTriggers: [] }
      : bad('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
    const cur = activeLink(ledger);
    const lastEv = ledger.events[ledger.events.length - 1];
    const recurred = !!cur && lastEv?.kind === 'RECURRED' && lastEv.issueId === cur.issueId;   // the latch is spent once a replacement is linked
    if (cur && !recurred) return bad('DUPLICATE_LINK_REFUSED');
    const read = await this.readTask(req.issueId);
    if (read.outcome !== 'VISIBLE') return bad(read.outcome === 'UNAVAILABLE' ? 'TASK_READ_UNAVAILABLE' : 'TASK_NOT_VISIBLE_TO_CONFIRMER');
    if ((ledger.rejected ?? []).includes(read.issue.issueId)) return bad('TASK_PREVIOUSLY_REJECTED');
    const ctx = this.d.findingContext ? await this.d.findingContext(item) : null;
    const conf = (ctx ? correlateContext(this.finding(item), ctx, [read.issue]) : correlate(this.finding(item), [read.issue])).confidence;
    const link: TaskLink = { issueId: read.issue.issueId, source: 'HUMAN_CONFIRMED', confidenceAtLink: conf, linkedAtMs: this.d.clock.nowMs(), confirmedByRef: actor.ref, idempotencyKey: req.idempotencyKey, retired: false, retiredReason: null };
    const links = [...ledger.links.map(l => (cur && l.issueId === cur.issueId && !l.retired ? { ...l, retired: true, retiredReason: 'RECURRED', retiredAtMs: this.d.clock.nowMs() } : l)), link].slice(-LIMITS.MAX_LINKS);
    const sv = await this.save({ ...ledger, links }, version, item, { prev: ledger });
    if (!sv.ok && !sv.conflict) return bad(sv.code);
    if (!sv.ok) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [this.audit({ actor }, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', 'FAILED', item.reviewItemId, 'VERSION_CONFLICT')], reevaluationTriggers: [] };
    return { status: 'OK', data: { issueKey: read.issue.key, confidence: conf, version: version + 1 }, audit: [this.audit({ actor }, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', 'ALLOWED', item.reviewItemId, null)], reevaluationTriggers: ['REMEDIATION_TASK_LINKED'] };
  }

  /** Monitor progress and evaluate FRESH evidence. A Done task is never proof; unavailable evidence is never a pass. */
  async refresh(auth: unknown, req: { reviewItemId: string; baselineSnapshotId: string; candidateSnapshotId: string }): Promise<Outcome<FindingTaskView>> {
    const dec = authorize(auth, 'VIEW_CAMPAIGNS', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason);
    const actor = (auth as { actor: unknown }).actor;
    if (!req || typeof req.reviewItemId !== 'string' || !ITEM.test(req.reviewItemId) || !ID.test(String(req.baselineSnapshotId)) || !ID.test(String(req.candidateSnapshotId))) return this.refuse('REQUEST_INVALID', actor);
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return this.refuse('REVIEW_ITEM_NOT_FOUND', actor);
    const { ledger, version } = await this.load(item.reviewItemId, item);
    const link = activeLink(ledger);
    const task = link ? await this.readTask(link.issueId) : null;
    const hidden = !!link && task?.outcome === 'NOT_VISIBLE_OR_GONE';
    const obs = await this.d.evidence.observe({ reviewItemId: item.reviewItemId, findingId: item.findingId, projectId: item.projectId, baselineSnapshotId: req.baselineSnapshotId, candidateSnapshotId: req.candidateSnapshotId });
    const now = this.d.clock.nowMs();
    const verdict: VerificationVerdict = evaluateVerification({ item, observation: obs, prior: null, nowMs: now, maxAgeMs: this.d.verificationMaxAgeMs });
    const prog = deriveProgress({ ledger, task, verdict });
    const evHash = verdict.evidence ? verdict.evidence.contentHash : item.observedIn.contentHash;
    // A viewer who cannot read the task records NO observation of it (his blindness is not a fact about the task); evidence-derived events are still recorded.
    const next = !link ? ledger : recordObservation(ledger, task?.outcome === 'VISIBLE' ? { atMs: now, task: 'VISIBLE', statusCategory: task.issue.statusCategory, resolved: task.issue.resolved } : hidden ? null : { atMs: now, task: task ? task.outcome : 'UNAVAILABLE', statusCategory: null, resolved: null }, prog, link ? link.issueId : null, evHash, now);
    let v = version;
    if (next !== ledger) { const sv = await this.save(next, version, item, { prev: ledger }); if (!sv.ok) return sv.conflict ? { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [], reevaluationTriggers: [] } : this.refuse(sv.code); v += 1; }
    const view: FindingTaskView = {
      reviewItemId: item.reviewItemId, findingId: item.findingId, state: prog.state, confidence: hidden ? 'NONE' : link ? (link.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : link.confidenceAtLink) : 'NONE', requiresHumanConfirmation: false,
      task: task?.outcome === 'VISIBLE' ? dto(task.issue) : null, candidates: [], hiddenTaskMayExist: hidden, reopenSignal: prog.reopenSignal,
      // the earlier task's key is shown only when the viewer can read that task now (the earlier link may differ from the current one)
      recurrenceOfIssueKey: !hidden && prog.recurrenceOfIssueId && task?.outcome === 'VISIBLE' && task.issue.issueId === prog.recurrenceOfIssueId ? task.issue.key : null,
      reasons: [...prog.reasons].sort(), searchComplete: true, version: v,
      linkSource: task?.outcome === 'VISIBLE' && link ? link.source : null, linkSignals: task?.outcome === 'VISIBLE' && link?.source === 'AUTO_STRONG' ? link.signals ?? [] : [],
    };
    const triggers = hidden ? [] : prog.state === 'DONE_BUT_STILL_PRESENT' || prog.state === 'RECURRED' ? [`REMEDIATION_${prog.state}`] : prog.state === 'CONFIRMED_RESOLVED' ? ['REMEDIATION_CONFIRMED_RESOLVED'] : [];
    return { status: 'OK', data: view, audit: [], reevaluationTriggers: next !== ledger ? triggers : [] };
  }

  /** A HUMAN rejects the current link (an automatic or mistaken one). The task id is never taken from the request; the id is kept only to stop it being auto-linked again. Needs no read of the task: rejecting reveals nothing. */
  async rejectLink(auth: unknown, req: { reviewItemId: string; idempotencyKey: string }): Promise<Outcome<{ version: number }>> {
    const dec = authorize(auth, 'MANAGE_REMEDIATION', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason, undefined, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION');
    const actor = (auth as { actor: { kind: string; ref: string | null } }).actor;
    const bad = (code: string) => this.refuse<{ version: number }>(code, actor, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION', req && typeof req.reviewItemId === 'string' && ITEM.test(req.reviewItemId) ? req.reviewItemId : null);
    if (!req || typeof req.reviewItemId !== 'string' || !ITEM.test(req.reviewItemId)) return bad('REVIEW_ITEM_ID_INVALID');
    if (typeof req.idempotencyKey !== 'string' || !IDEM.test(req.idempotencyKey)) return bad('IDEMPOTENCY_KEY_INVALID');
    const gate = attributionRefusal('REJECT_LINK', this.persisted());
    if (gate) return bad(gate);
    if (actor.kind !== 'PSEUDONYM' || !actor.ref) return bad('HUMAN_ACTOR_REQUIRED');
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return bad('REVIEW_ITEM_NOT_FOUND');
    const { ledger, version } = await this.load(item.reviewItemId, item);
    const replay = ledger.links.find(l => l.retired && l.retiredReason === `REJECTED:${req.idempotencyKey}`);
    if (replay) return { status: 'REPLAY', code: 'REPLAY', data: { version }, audit: [], reevaluationTriggers: [] };
    const cur = activeLink(ledger);
    if (!cur) return bad('NO_ACTIVE_LINK');
    const links = ledger.links.map(l => (l.issueId === cur.issueId && !l.retired ? { ...l, retired: true, retiredReason: `REJECTED:${req.idempotencyKey}`, retiredAtMs: this.d.clock.nowMs() } : l));
    const rejected = [...new Set([...(ledger.rejected ?? []), cur.issueId])].slice(-LIMITS.MAX_REJECTED);
    // the rejecting actor comes ONLY from the sealed context verified above, never from the request
    const sv = await this.save({ ...ledger, links, rejected }, version, item, { prev: ledger, hint: { rejectedBy: { idempotencyKey: req.idempotencyKey, actor: actor as never } } });
    if (!sv.ok && !sv.conflict) return bad(sv.code);
    if (!sv.ok) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [this.audit({ actor }, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION', 'FAILED', item.reviewItemId, 'VERSION_CONFLICT')], reevaluationTriggers: [] };
    return { status: 'OK', data: { version: version + 1 }, audit: [this.audit({ actor }, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION', 'ALLOWED', item.reviewItemId, null)], reevaluationTriggers: ['REMEDIATION_TASK_LINK_REJECTED'] };
  }
}
