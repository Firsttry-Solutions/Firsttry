/**
 * RemediationDiscoveryService: viewer-authority discovery, human-confirmed linking, duplicate prevention, progress monitoring and fresh post-remediation evaluation over
 * injected ports. READ-ONLY against Jira (no write call exists here or in the port). Reuses decisions authorize (sealed server-side authority), ReviewItemPort,
 * OutcomeEvidencePort, GovernanceStore (versioned compare-and-set) and derive.evaluateVerification (the only place a VERIFIED outcome can be decided).
 *
 * PRIVACY: issue content (key, summary, status) reaches a response ONLY from a read made as the viewing user in this very request. A stored link whose issue the
 * viewer cannot read yields `hiddenTaskMayExist: true` and NO content, NO stored history. Visibility is never inferred from stored data or from another user's read.
 */
import { canonicalJson } from '../canonical';
import { remediationLinkKey } from '../storageKeys';
import type { AuditEvent, Clock } from '../sharedContracts';
import { authorize, type AuthVerifier } from '../decisions/authz';
import { evaluateVerification, type VerificationVerdict } from '../decisions/derive';
import type { GovernanceStore, OutcomeEvidencePort, ReviewItemPort, ReviewItemView } from '../decisions/ports';
import { correlate, type Candidate, type Correlation } from './correlate';
import { correlateContext, relatedIds } from './context';
import { activeLink, deriveProgress, recordObservation, type Progress } from './progress';
import { LIMITS, type Confidence, type FindingContext, type FindingRef, type IssueDiscoveryPort, type IssueRead, type IssueView, type LinkLedger, type TaskLink } from './types';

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
  /** R74 seam (optional): called with each stored ledger as it is loaded, to anchor material events in the formal remediation history (remediationHistory.reconcileHistory). Best-effort: a failure never affects the poll; the next load retries. */
  onLedger?(item: ReviewItemView, ledger: LinkLedger): Promise<unknown>;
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
export const ledgerKey = (reviewItemId: string): string => remediationLinkKey(reviewItemId);
const dto = (i: IssueView): TaskDto => ({ issueKey: i.key, summary: i.summary.slice(0, 200), statusCategory: i.statusCategory, resolved: i.resolved });

export class RemediationDiscoveryService {
  constructor(private readonly d: DiscoveryDeps) {
    if (!d || !d.store || !d.clock || !d.auth || !d.reviewItems || !d.evidence || !d.issues || typeof d.findingTitle !== 'function') throw new Error('DISCOVERY_DEPENDENCY_MISSING');
  }
  private audit(a: { actor: unknown }, kind: string, cap: 'VIEW_CAMPAIGNS' | 'MANAGE_REMEDIATION', outcome: AuditEvent['outcome'], subject: string | null, code: string | null): AuditEvent {
    const at = this.d.clock.nowMs();
    return { eventId: `rd-${kind}-${at}-${subject ?? 'none'}`.slice(0, 120), occurredAtUtc: new Date(at).toISOString(), kind, actor: a.actor as AuditEvent['actor'], capability: cap, outcome, subjectRef: subject, evidenceContentHash: null, reasonCode: code };
  }
  private refuse<T>(code: string, actor: unknown = { kind: 'NONE', ref: null }, kind = 'REMEDIATION_DISCOVERY', cap: 'VIEW_CAMPAIGNS' | 'MANAGE_REMEDIATION' = 'VIEW_CAMPAIGNS', subject: string | null = null): Outcome<T> {
    return { status: 'REFUSED', code, data: null, audit: [this.audit({ actor }, kind, cap, 'DENIED', subject, code)], reevaluationTriggers: [] };
  }
  private async load(itemId: string, item: ReviewItemView): Promise<{ ledger: LinkLedger; version: number }> {
    const cell = await this.d.store.get(ledgerKey(itemId));
    if (!cell) return { ledger: { v: 1, reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, links: [], observations: [], events: [] }, version: 0 };
    const l = JSON.parse(cell.value) as LinkLedger;   // our own writes only; a malformed cell throws (never silently reset)
    if (l.v !== 1 || l.reviewItemId !== itemId || l.findingId !== item.findingId || l.projectId !== item.projectId) throw new Error('DISCOVERY_LEDGER_INVALID');
    try { await this.d.onLedger?.(item, l); } catch { /* anchoring is retried by the next load */ }
    return { ledger: l, version: cell.version };
  }
  private async save(l: LinkLedger, version: number): Promise<boolean> {
    const r = await this.d.store.transact([{ key: ledgerKey(l.reviewItemId), expectVersion: version === 0 ? null : version, value: canonicalJson(l) }]);
    return r.status === 'COMMITTED';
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
    let corr = run(pool); let fresh = new Map<string, IssueView>(); let gone = new Set<string>();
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
    const autoOk = !link && !!top && !gone.has(top.issue.issueId) && fresh.has(top.issue.issueId) && (corr.confidence === 'LINKED_EXPLICIT' || (corr.confidence === 'STRONG_AUTHORISED' && g.complete));
    if (autoOk) {
      const strong = corr.confidence === 'STRONG_AUTHORISED';
      const nl: TaskLink = { issueId: top.issue.issueId, source: strong ? 'AUTO_STRONG' : 'EXPLICIT', confidenceAtLink: strong ? 'STRONG_AUTHORISED' : 'LINKED_EXPLICIT', ...(strong ? { signals: top.reasons } : {}), linkedAtMs: this.d.clock.nowMs(), confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null };
      const next: LinkLedger = { ...ledger, links: [...ledger.links, nl].slice(-LIMITS.MAX_LINKS) };
      if (await this.save(next, version)) { ledger = next; version += 1; triggers.push(strong ? 'REMEDIATION_TASK_LINKED_AUTO' : 'REMEDIATION_TASK_LINKED_EXPLICIT'); }
    } else if (link && corr.candidates.some(c => c.issue.issueId !== link.issueId && c.reasons.some(x => x.startsWith('MARKER_')))) {
      corr = { confidence: 'AMBIGUOUS', candidates: corr.candidates, reasons: [...corr.reasons, 'EXPLICIT_MARKER_CONFLICTS_WITH_CURRENT_LINK'] };
    }
    const cur = activeLink(ledger);
    const task = cur ? await this.readTask(cur.issueId) : null;
    const hidden = !!cur && task?.outcome === 'NOT_VISIBLE_OR_GONE';
    const prog = deriveProgress({ ledger, task, verdict: null });
    // A viewer who cannot read the linked task learns ONLY that one may exist: no state, class, source, signal or candidate derived from it.
    const shown = hidden ? [] : corr.candidates.filter(c => fresh.has(c.issue.issueId) && (!cur || c.issue.issueId !== cur.issueId)).slice(0, LIMITS.MAX_VERIFIED_CANDIDATES);
    const confidence: Confidence = hidden ? 'NONE' : cur ? (cur.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : cur.confidenceAtLink) : corr.confidence;
    const view: FindingTaskView = {
      reviewItemId: item.reviewItemId, findingId: item.findingId, state: prog.state, confidence,
      requiresHumanConfirmation: !cur && (corr.confidence === 'PROBABLE' || corr.confidence === 'AMBIGUOUS') && shown.length > 0,
      task: task?.outcome === 'VISIBLE' ? dto(task.issue) : null,
      candidates: shown.map((c: Candidate) => ({ ...dto(fresh.get(c.issue.issueId) as IssueView), issueId: c.issue.issueId, confidence: c.confidence, reasons: c.reasons, score: c.score, evidenceHashMatches: c.evidenceHashMatches })),
      hiddenTaskMayExist: hidden, reopenSignal: false, recurrenceOfIssueKey: null,
      reasons: [...new Set([...prog.reasons, ...(hidden ? [] : corr.reasons), ...(g.unavailable ? [`SEARCH_UNAVAILABLE_${g.unavailable}`] : []), ...(g.complete ? [] : ['SEARCH_INCOMPLETE'])])].sort(), searchComplete: g.complete, version,
      linkSource: task?.outcome === 'VISIBLE' && cur ? cur.source : null, linkSignals: task?.outcome === 'VISIBLE' && cur?.source === 'AUTO_STRONG' ? cur.signals ?? [] : [],
    };
    return { status: 'OK', data: view, audit: [], reevaluationTriggers: triggers };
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
    const links = [...ledger.links.map(l => (cur && l.issueId === cur.issueId && !l.retired ? { ...l, retired: true, retiredReason: 'RECURRED' } : l)), link].slice(-LIMITS.MAX_LINKS);
    if (!(await this.save({ ...ledger, links }, version))) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [this.audit({ actor }, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', 'FAILED', item.reviewItemId, 'VERSION_CONFLICT')], reevaluationTriggers: [] };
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
    if (next !== ledger) { if (!(await this.save(next, version))) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [], reevaluationTriggers: [] }; v += 1; }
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
    if (actor.kind !== 'PSEUDONYM' || !actor.ref) return bad('HUMAN_ACTOR_REQUIRED');
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return bad('REVIEW_ITEM_NOT_FOUND');
    const { ledger, version } = await this.load(item.reviewItemId, item);
    const replay = ledger.links.find(l => l.retired && l.retiredReason === `REJECTED:${req.idempotencyKey}`);
    if (replay) return { status: 'REPLAY', code: 'REPLAY', data: { version }, audit: [], reevaluationTriggers: [] };
    const cur = activeLink(ledger);
    if (!cur) return bad('NO_ACTIVE_LINK');
    const links = ledger.links.map(l => (l.issueId === cur.issueId && !l.retired ? { ...l, retired: true, retiredReason: `REJECTED:${req.idempotencyKey}` } : l));
    const rejected = [...new Set([...(ledger.rejected ?? []), cur.issueId])].slice(-LIMITS.MAX_REJECTED);
    if (!(await this.save({ ...ledger, links, rejected }, version))) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [this.audit({ actor }, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION', 'FAILED', item.reviewItemId, 'VERSION_CONFLICT')], reevaluationTriggers: [] };
    return { status: 'OK', data: { version: version + 1 }, audit: [this.audit({ actor }, 'REMEDIATION_LINK_REJECT', 'MANAGE_REMEDIATION', 'ALLOWED', item.reviewItemId, null)], reevaluationTriggers: ['REMEDIATION_TASK_LINK_REJECTED'] };
  }
}
