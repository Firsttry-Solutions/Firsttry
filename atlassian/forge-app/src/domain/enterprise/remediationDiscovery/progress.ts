/**
 * Progress monitoring and resolution derivation (pure). A Done ticket is NEVER proof. Only a fresh, comparable evidence verdict (decisions/derive.evaluateVerification,
 * which reuses evidenceRef sufficiency and the classifier lifecycle) can establish CONFIRMED_RESOLVED. Unavailable or insufficient evidence is never a pass.
 */
import type { VerificationVerdict } from '../decisions/derive';
import { LIMITS, type IssueRead, type LinkLedger, type Observation, type ProgressState, type ResolutionEvent, type TaskLink } from './types';

export const activeLink = (l: LinkLedger): TaskLink | null => l.links.filter(x => !x.retired).slice(-1)[0] ?? null;
const lastEvent = (l: LinkLedger): ResolutionEvent | null => l.events[l.events.length - 1] ?? null;

export interface ProgressInput { readonly ledger: LinkLedger; readonly task: IssueRead | null; readonly verdict: VerificationVerdict | null }
export interface Progress { readonly state: ProgressState; readonly findingPresent: boolean | null; readonly reopenSignal: boolean; /** The earlier task a recurrence refers to. */ readonly recurrenceOfIssueId: string | null; readonly reasons: readonly string[] }

export function deriveProgress(i: ProgressInput): Progress {
  const link = activeLink(i.ledger);
  const prior = lastEvent(i.ledger);
  const v = i.verdict;
  const present = v === null ? null : v.outcome === 'VERIFIED' ? false : v.outcome === 'STILL_PRESENT' || v.outcome === 'REGRESSED' ? true : null;
  const done = i.task?.outcome === 'VISIBLE' && i.task.issue.statusCategory === 'DONE';
  if (present === false) return { state: 'CONFIRMED_RESOLVED', findingPresent: false, reopenSignal: false, recurrenceOfIssueId: null, reasons: [] };
  if (present === true) {
    if (prior && prior.kind === 'CONFIRMED_RESOLVED') return { state: 'RECURRED', findingPresent: true, reopenSignal: true, recurrenceOfIssueId: prior.issueId, reasons: ['RETURNED_AFTER_CONFIRMED_RESOLUTION'] };
    if (done) return { state: 'DONE_BUT_STILL_PRESENT', findingPresent: true, reopenSignal: true, recurrenceOfIssueId: null, reasons: ['TASK_DONE_FINDING_STILL_PRESENT'] };
  }
  const reasons = v === null ? ['NO_FRESH_EVIDENCE'] : present === null ? ['EVIDENCE_NOT_VERIFIABLE', ...v.reasonCodes] : [];
  if (!link) return { state: 'NO_LINK', findingPresent: present, reopenSignal: false, recurrenceOfIssueId: null, reasons };
  const t = i.task;
  if (!t || t.outcome === 'UNAVAILABLE') return { state: 'TASK_UNAVAILABLE', findingPresent: present, reopenSignal: false, recurrenceOfIssueId: null, reasons: [...reasons, 'TASK_READ_UNAVAILABLE'] };
  if (t.outcome === 'NOT_VISIBLE_OR_GONE') return { state: 'TASK_NOT_VISIBLE', findingPresent: present, reopenSignal: false, recurrenceOfIssueId: null, reasons: [...reasons, 'TASK_NOT_VISIBLE_TO_VIEWER'] };
  if (done) return { state: 'DONE_AWAITING_EVIDENCE', findingPresent: present, reopenSignal: false, recurrenceOfIssueId: null, reasons: [...reasons, 'DONE_IS_NOT_PROOF'] };
  return { state: 'TASK_OPEN', findingPresent: present, reopenSignal: false, recurrenceOfIssueId: null, reasons };
}

/** Append-only bounded history updates. Returns the same ledger when nothing changed (no write needed). */
/** `o` is null when the viewer could not read the task: nothing about the task is recorded then (a viewer's blindness is not an observation of the task); `at` stamps events. */
export function recordObservation(l: LinkLedger, o: Observation | null, p: Progress, issueId: string | null, evidenceHash: string, at: number): LinkLedger {
  const prev = l.observations[l.observations.length - 1];
  let observations = l.observations;
  if (o !== null && (!prev || prev.task !== o.task || prev.statusCategory !== o.statusCategory || prev.resolved !== o.resolved)) observations = [...observations, o].slice(-LIMITS.MAX_OBSERVATIONS);
  let events = l.events;
  const kind = p.state === 'CONFIRMED_RESOLVED' || p.state === 'DONE_BUT_STILL_PRESENT' || p.state === 'RECURRED' ? p.state : null;
  const last = events[events.length - 1];
  if (kind && issueId && !(last && last.kind === kind && last.evidenceHash === evidenceHash)) events = [...events, { atMs: at, kind, issueId: kind === 'RECURRED' ? (p.recurrenceOfIssueId ?? issueId) : issueId, evidenceHash }].slice(-LIMITS.MAX_EVENTS);
  return observations === l.observations && events === l.events ? l : { ...l, observations, events };
}
