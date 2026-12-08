/**
 * RemediationDiscoveryService: viewer-authority discovery, human-confirmed linking, duplicate prevention, progress monitoring and fresh post-remediation evaluation over
 * injected ports. READ-ONLY against Jira (no write call exists here or in the port). Reuses decisions authorize (sealed server-side authority), ReviewItemPort,
 * OutcomeEvidencePort, GovernanceStore (versioned compare-and-set) and derive.evaluateVerification (the only place a VERIFIED outcome can be decided).
 *
 * PRIVACY: issue content (key, summary, status) reaches a response ONLY from a read made as the viewing user in this very request. A stored link whose issue the
 * viewer cannot read yields `hiddenTaskMayExist: true` and NO content, NO stored history. Visibility is never inferred from stored data or from another user's read.
 */
import { canonicalJson } from '../canonical';
import { KEY_NAMESPACE } from '../storageKeys';
import type { AuditEvent, Clock } from '../sharedContracts';
import { authorize, type AuthVerifier } from '../decisions/authz';
import { evaluateVerification, type VerificationVerdict } from '../decisions/derive';
import type { GovernanceStore, OutcomeEvidencePort, ReviewItemPort, ReviewItemView } from '../decisions/ports';
import { correlate, type Candidate, type Correlation } from './correlate';
import { activeLink, deriveProgress, recordObservation, type Progress } from './progress';
import { LIMITS, type Confidence, type FindingRef, type IssueDiscoveryPort, type IssueRead, type IssueView, type LinkLedger, type TaskLink } from './types';

export interface DiscoveryDeps {
  store: GovernanceStore; clock: Clock; auth: AuthVerifier; reviewItems: ReviewItemPort; evidence: OutcomeEvidencePort; issues: IssueDiscoveryPort;
  /** Server-side finding title (never from the request). */
  findingTitle(findingId: string): string;
  verificationMaxAgeMs: number;
}
export interface TaskDto { issueKey: string; summary: string; statusCategory: string; resolved: boolean }
export interface CandidateDto extends TaskDto { confidence: Confidence; reasons: readonly string[]; evidenceHashMatches: boolean | null }
export interface FindingTaskView {
  reviewItemId: string; findingId: string; state: Progress['state']; confidence: Confidence; requiresHumanConfirmation: boolean;
  /** The linked task, present only when the viewer read it in this request. */
  task: TaskDto | null; candidates: CandidateDto[];
  /** A stored link exists whose task this viewer cannot read: show only "a corrective task may exist that you cannot see". */
  hiddenTaskMayExist: boolean; reopenSignal: boolean; recurrenceOfIssueKey: string | null; reasons: string[]; searchComplete: boolean; version: number;
}
export type Outcome<T> = { status: 'OK'; data: T; audit: AuditEvent[]; reevaluationTriggers: string[] } | { status: 'REFUSED' | 'CONFLICT' | 'REPLAY'; code: string; data: T | null; audit: AuditEvent[]; reevaluationTriggers: string[] };

const ID = /^[A-Za-z0-9_.-]{1,64}$/, ITEM = /^rvw_[0-9a-f]{32}$/, IDEM = /^[A-Za-z0-9_.:-]{8,120}$/, ISSUE_ID = /^[0-9]{1,18}$/;
export const ledgerKey = (reviewItemId: string): string => `${KEY_NAMESPACE}rdl:${reviewItemId}`;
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
    return { ledger: l, version: cell.version };
  }
  private async save(l: LinkLedger, version: number): Promise<boolean> {
    const r = await this.d.store.transact([{ key: ledgerKey(l.reviewItemId), expectVersion: version === 0 ? null : version, value: canonicalJson(l) }]);
    return r.status === 'COMMITTED';
  }
  private finding(item: ReviewItemView): FindingRef { return { findingId: item.findingId, projectId: item.projectId, title: this.d.findingTitle(item.findingId), evidenceHash: item.observedIn.contentHash }; }

  /** Search as the viewer (bounded pages). Authority proof is checked on every issue: a non-VIEWER issue voids the whole result. */
  private async search(f: FindingRef, cursor: string | null): Promise<{ issues: IssueView[]; complete: boolean; unavailable: string | null }> {
    const out: IssueView[] = []; let cur = cursor;
    for (let p = 0; p < LIMITS.MAX_SEARCH_PAGES; p++) {
      const r = await this.d.issues.search({ findingId: f.findingId, projectId: f.projectId, terms: [], cursor: cur, limit: LIMITS.DEFAULT_SEARCH_LIMIT });
      if (r.outcome === 'UNAVAILABLE') return { issues: out, complete: false, unavailable: r.code };
      for (const i of r.issues) { if (i.authority !== 'VIEWER') throw new Error('DISCOVERY_AUTHORITY_NOT_PROVEN'); out.push(i); }
      if (r.nextCursor === null) return { issues: out, complete: true, unavailable: null };
      cur = r.nextCursor;
    }
    return { issues: out, complete: false, unavailable: null };
  }
  private async readTask(id: string): Promise<IssueRead> {
    const r = await this.d.issues.getIssue(id);
    if (r.outcome === 'VISIBLE' && r.issue.authority !== 'VIEWER') throw new Error('DISCOVERY_AUTHORITY_NOT_PROVEN');
    return r;
  }

  /** Discover candidates and report current progress. Auto-records ONLY a LINKED_EXPLICIT match (evidence-backed marker) and only when no active link exists. */
  async discover(auth: unknown, req: { reviewItemId: string; cursor?: string | null }): Promise<Outcome<FindingTaskView>> {
    const dec = authorize(auth, 'VIEW_CAMPAIGNS', this.d.auth, this.d.clock.nowMs());
    if (dec.allow === false) return this.refuse(dec.reason);
    const actor = (auth as { actor: unknown }).actor;
    if (!req || typeof req.reviewItemId !== 'string' || !ITEM.test(req.reviewItemId)) return this.refuse('REVIEW_ITEM_ID_INVALID', actor);
    const item = await this.d.reviewItems.getReviewItem(req.reviewItemId);
    if (!item) return this.refuse('REVIEW_ITEM_NOT_FOUND', actor);
    let { ledger, version } = await this.load(item.reviewItemId, item);
    const f = this.finding(item);
    const s = await this.search(f, req.cursor ?? null);
    let corr: Correlation = correlate(f, s.issues);
    const link = activeLink(ledger);
    const triggers: string[] = [];
    if (!link && corr.confidence === 'LINKED_EXPLICIT') {
      const c = corr.candidates[0];
      const nl: TaskLink = { issueId: c.issue.issueId, issueKey: c.issue.key, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: this.d.clock.nowMs(), confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null };
      const next: LinkLedger = { ...ledger, links: [...ledger.links, nl].slice(-LIMITS.MAX_LINKS) };
      if (await this.save(next, version)) { ledger = next; version += 1; triggers.push('REMEDIATION_TASK_LINKED_EXPLICIT'); }
    } else if (link && corr.candidates.some(c => c.issue.issueId !== link.issueId && c.reasons.some(x => x.startsWith('MARKER_')))) {
      corr = { confidence: 'AMBIGUOUS', candidates: corr.candidates, reasons: [...corr.reasons, 'EXPLICIT_MARKER_CONFLICTS_WITH_CURRENT_LINK'] };
    }
    const cur = activeLink(ledger);
    const task = cur ? await this.readTask(cur.issueId) : null;
    const prog = deriveProgress({ ledger, task, verdict: null });
    const shown = cur ? corr.candidates.filter(c => c.issue.issueId !== cur.issueId) : corr.candidates;
    const confidence: Confidence = cur ? (cur.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : cur.confidenceAtLink) : corr.confidence;
    const view: FindingTaskView = {
      reviewItemId: item.reviewItemId, findingId: item.findingId, state: prog.state, confidence,
      requiresHumanConfirmation: !cur && (corr.confidence === 'PROBABLE' || corr.confidence === 'AMBIGUOUS'),
      task: task?.outcome === 'VISIBLE' ? dto(task.issue) : null,
      candidates: shown.map((c: Candidate) => ({ ...dto(c.issue), confidence: c.confidence, reasons: c.reasons, evidenceHashMatches: c.evidenceHashMatches })),
      hiddenTaskMayExist: !!cur && task?.outcome === 'NOT_VISIBLE_OR_GONE', reopenSignal: false, recurrenceOfIssueKey: null,
      reasons: [...new Set([...prog.reasons, ...corr.reasons, ...(s.unavailable ? [`SEARCH_UNAVAILABLE_${s.unavailable}`] : []), ...(s.complete ? [] : ['SEARCH_INCOMPLETE'])])].sort(), searchComplete: s.complete, version,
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
      ? { status: 'REPLAY', code: 'REPLAY', data: { issueKey: replay.issueKey, confidence: replay.confidenceAtLink, version }, audit: [], reevaluationTriggers: [] }
      : bad('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
    const cur = activeLink(ledger);
    const lastEv = ledger.events[ledger.events.length - 1];
    const recurred = !!cur && lastEv?.kind === 'RECURRED' && lastEv.issueId === cur.issueId;   // the latch is spent once a replacement is linked
    if (cur && !recurred) return bad('DUPLICATE_LINK_REFUSED');
    const read = await this.readTask(req.issueId);
    if (read.outcome !== 'VISIBLE') return bad(read.outcome === 'UNAVAILABLE' ? 'TASK_READ_UNAVAILABLE' : 'TASK_NOT_VISIBLE_TO_CONFIRMER');
    const conf = correlate(this.finding(item), [read.issue]).confidence;
    const link: TaskLink = { issueId: read.issue.issueId, issueKey: read.issue.key, source: 'HUMAN_CONFIRMED', confidenceAtLink: conf, linkedAtMs: this.d.clock.nowMs(), confirmedByRef: actor.ref, idempotencyKey: req.idempotencyKey, retired: false, retiredReason: null };
    const links = [...ledger.links.map(l => (cur && l.issueId === cur.issueId && !l.retired ? { ...l, retired: true, retiredReason: 'RECURRED' } : l)), link].slice(-LIMITS.MAX_LINKS);
    if (!(await this.save({ ...ledger, links }, version))) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [this.audit({ actor }, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', 'FAILED', item.reviewItemId, 'VERSION_CONFLICT')], reevaluationTriggers: [] };
    return { status: 'OK', data: { issueKey: link.issueKey, confidence: conf, version: version + 1 }, audit: [this.audit({ actor }, 'REMEDIATION_LINK_CONFIRM', 'MANAGE_REMEDIATION', 'ALLOWED', item.reviewItemId, null)], reevaluationTriggers: ['REMEDIATION_TASK_LINKED'] };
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
    const obs = await this.d.evidence.observe({ reviewItemId: item.reviewItemId, findingId: item.findingId, projectId: item.projectId, baselineSnapshotId: req.baselineSnapshotId, candidateSnapshotId: req.candidateSnapshotId });
    const now = this.d.clock.nowMs();
    const verdict: VerificationVerdict = evaluateVerification({ item, observation: obs, prior: null, nowMs: now, maxAgeMs: this.d.verificationMaxAgeMs });
    const prog = deriveProgress({ ledger, task, verdict });
    const evHash = verdict.evidence ? verdict.evidence.contentHash : item.observedIn.contentHash;
    const next = !link ? ledger : recordObservation(ledger, { atMs: now, task: task ? (task.outcome === 'VISIBLE' ? 'VISIBLE' : task.outcome) : 'UNAVAILABLE', statusCategory: task?.outcome === 'VISIBLE' ? task.issue.statusCategory : null, resolved: task?.outcome === 'VISIBLE' ? task.issue.resolved : null }, prog, link ? link.issueId : null, evHash);
    let v = version;
    if (next !== ledger) { if (!(await this.save(next, version))) return { status: 'CONFLICT', code: 'VERSION_CONFLICT', data: null, audit: [], reevaluationTriggers: [] }; v += 1; }
    const keyOf = (id: string | null) => (id ? next.links.find(l => l.issueId === id)?.issueKey ?? null : null);
    const view: FindingTaskView = {
      reviewItemId: item.reviewItemId, findingId: item.findingId, state: prog.state, confidence: link ? (link.source === 'EXPLICIT' ? 'LINKED_EXPLICIT' : link.confidenceAtLink) : 'NONE', requiresHumanConfirmation: false,
      task: task?.outcome === 'VISIBLE' ? dto(task.issue) : null, candidates: [], hiddenTaskMayExist: !!link && task?.outcome === 'NOT_VISIBLE_OR_GONE', reopenSignal: prog.reopenSignal,
      // the earlier task's key is shown only when the viewer can read that task now (the earlier link may differ from the current one)
      recurrenceOfIssueKey: prog.recurrenceOfIssueId && task?.outcome === 'VISIBLE' && task.issue.issueId === prog.recurrenceOfIssueId ? keyOf(prog.recurrenceOfIssueId) : null,
      reasons: [...prog.reasons].sort(), searchComplete: true, version: v,
    };
    const triggers = prog.state === 'DONE_BUT_STILL_PRESENT' || prog.state === 'RECURRED' ? [`REMEDIATION_${prog.state}`] : prog.state === 'CONFIRMED_RESOLVED' ? ['REMEDIATION_CONFIRMED_RESOLVED'] : [];
    return { status: 'OK', data: view, audit: [], reevaluationTriggers: next !== ledger ? triggers : [] };
  }
}
