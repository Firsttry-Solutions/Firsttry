/**
 * LMR-03 alert SOURCES: pure adapters from the EXISTING modules to the alert event (no second detector, no new analysis):
 *  - briefing (domain/enterprise/briefing): a newly generated management briefing -> BRIEFING_READY (id of the briefing; the count of statements);
 *  - exception ledger output (briefing/ports LedgerOutput, from the governance-by-exception ledger): escalated actionable findings -> ESCALATION_RAISED (count and worst severity only);
 *  - continuous drift events (continuous-drift/types DriftEvent): -> DRIFT_DETECTED (counts and worst severity only; the entity, account id or e-mail of a drift event is NEVER copied).
 * Every source id is hashed so the dedupe key can never carry a project key, title or person.
 */
import { createHash } from 'node:crypto';
import type { Briefing } from '../briefing/types';
import type { LedgerOutput } from '../briefing/ports';
/** Structural subset of a continuous-drift event: ONLY the fields this module may read. The entity (an account id, e-mail or scheme id) and the explanation are deliberately not part of the type, so they cannot be copied. */
export interface DriftEventFields { readonly eventId: string; readonly severity: 'low' | 'medium' | 'high'; readonly snapshotHash: string }
import { isSeverity, severityRank, type Severity } from '../severity';
import type { AlertEvent } from './model';

const h24 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 24);
/** Condition identity: ONE opaque ref, a domain-separated digest of the sorted affected-item ids. Different affected items give a different ref (so a materially different condition is never folded into a repeat);
 *  the ids themselves are never copied, and the ref cannot be reversed to a project, finding or person. */
const conditionRef = (domain: string, ids: readonly string[]): string => `cnd-${createHash('sha256').update(`ft-alert-cond:v1|${domain}|${[...new Set(ids)].sort().join('\n')}`, 'utf8').digest('hex').slice(0, 20)}`;
const worst = (xs: readonly string[]): Severity => { let w: Severity = 'INFO'; for (const x of xs) if (isSeverity(x) && severityRank(x) > severityRank(w)) w = x; return w; };
export function alertFromBriefing(b: Briefing): AlertEvent {
  const count = b.sections.reduce((n, s) => n + s.statements.length, 0);
  return { kind: 'BRIEFING_READY', severity: 'INFO', count, refs: [b.briefingId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64).padEnd(4, '0')], sourceId: `brf-${h24(`${b.briefingId}|${b.contentHash}`)}`, occurredAtUtc: b.generatedAtUtc };
}
/** null = nothing escalated (no alert). */
export function alertFromLedger(out: LedgerOutput, occurredAtUtc: string): AlertEvent | null {
  const esc = out.items.filter((i) => i.escalation);
  if (esc.length === 0) return null;
  return { kind: 'ESCALATION_RAISED', severity: worst(esc.map((i) => i.severity)), count: esc.length, refs: [conditionRef('ESCALATION_RAISED', esc.map((i) => `${i.projectId}|${i.findingId}`))], sourceId: `exl-${h24(`${out.ledgerRef.recordId}|${out.ledgerRef.contentHash}`)}`, occurredAtUtc };
}
export function alertFromDrift(drifts: readonly DriftEventFields[], occurredAtUtc: string): AlertEvent | null {
  if (drifts.length === 0) return null;
  const snap = drifts[0].snapshotHash;
  return { kind: 'DRIFT_DETECTED', severity: worst(drifts.map((d) => (d.severity === 'high' ? 'HIGH' : d.severity === 'medium' ? 'MEDIUM' : 'LOW'))), count: drifts.length, refs: [conditionRef('DRIFT_DETECTED', drifts.map((d) => d.eventId))], sourceId: `drf-${h24(`${snap}|${drifts.map((d) => d.eventId).sort().join(',')}`)}`, occurredAtUtc };
}

/** Structural subset of a campaign row: ONLY the fields this module may read (no title, no person). */
export interface ReviewDeadlineRow { readonly campaignId: string; readonly state: string; readonly dueAtUtc: string; readonly itemsTotal: number; readonly itemsDecided: number }
/** Reviews due within this window (or already overdue) raise one in-product reminder per UTC day. */
export const REVIEW_REMINDER_WINDOW_MS = 3 * 86_400_000;
/** G10 (in-app only): ACTIVE campaigns with undecided items that are overdue or due within the window -> one REVIEW_REMINDER (counts and opaque campaign ids; null = nothing is due). One alert per (UTC day, set of campaigns and their state): a replay in the same pump day is a no-op, the next day reminds again. */
export function alertFromReviewDeadlines(rows: readonly ReviewDeadlineRow[], nowMs: number, windowMs: number = REVIEW_REMINDER_WINDOW_MS): AlertEvent | null {
  const due = rows.filter((c) => c.state === 'ACTIVE' && c.itemsTotal > c.itemsDecided && Number.isFinite(Date.parse(c.dueAtUtc)) && Date.parse(c.dueAtUtc) <= nowMs + windowMs).sort((a, b) => (a.campaignId < b.campaignId ? -1 : 1));
  if (due.length === 0) return null;
  const overdue = due.some((c) => Date.parse(c.dueAtUtc) < nowMs);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return { kind: 'REVIEW_REMINDER', severity: overdue ? 'HIGH' : 'MEDIUM', count: due.reduce((n, c) => n + (c.itemsTotal - c.itemsDecided), 0), refs: due.slice(0, 10).map((c) => c.campaignId), sourceId: `rmd-${h24(`${day}|${due.map((c) => `${c.campaignId}:${c.itemsTotal - c.itemsDecided}:${Date.parse(c.dueAtUtc) < nowMs ? 'O' : 'S'}`).join(',')}`)}`, occurredAtUtc: new Date(nowMs).toISOString() };
}
