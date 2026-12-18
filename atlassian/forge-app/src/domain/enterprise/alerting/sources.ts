/**
 * LMR-03 alert SOURCES: pure adapters from the EXISTING modules to the alert event (no second detector, no new analysis):
 *  - briefing (domain/enterprise/briefing): a newly generated management briefing -> BRIEFING_READY (id of the briefing; the count of statements);
 *  - exception ledger output (briefing/ports LedgerOutput, from the governance-by-exception ledger): escalated actionable findings -> ESCALATION_RAISED (count and worst severity only);
 *  - continuous drift events (continuous-drift/types DriftEvent): -> DRIFT_DETECTED (counts and worst severity only; the entity, account id or e-mail of a drift event is NEVER copied).
 * Every source id is hashed so the dedupe key can never carry a project key, title or person.
 */
import { createHash } from 'node:crypto';
import type { Briefing } from '../briefing/types';
import type { LedgerOutput, HumanVerificationOutput } from '../briefing/ports';
import type { CampaignList } from '../reporting/readerPorts';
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
/** G10 reviewer reminder: reviews awaiting independent attestation (or whose evidence went stale) -> ONE reminder per day and condition. Counts and a digest only (no project, item or person). null = nothing waiting. */
export function alertFromHumanVerification(out: HumanVerificationOutput, occurredAtUtc: string): AlertEvent | null {
  if (out.rows.length === 0) return null;
  const cond = conditionRef('REVIEW_REMINDER', out.rows.map((r) => `${r.state}|${r.projectId}|${r.reviewItemId}`));
  return { kind: 'REVIEW_REMINDER', severity: out.rows.some((r) => r.state === 'STALE_EVIDENCE') ? 'MEDIUM' : 'LOW', count: Math.min(Math.max(out.total, out.rows.length), 1_000_000), refs: [cond], sourceId: `hvr-${h24(`${occurredAtUtc.slice(0, 10)}|${cond}`)}`, occurredAtUtc };
}

export const CAMPAIGN_DUE_SOON_MS = 3 * 24 * 3_600_000;
/** G10 campaign deadlines (same REVIEW_REMINDER kind): ACTIVE campaigns with undecided items that are overdue or due within 3 days. Count = undecided items; the ref is a digest of the campaign ids and their overdue/due-soon flag.
 *  No titles, no people. HIGH when anything is overdue, else LOW. null = nothing due. */
export function alertFromCampaignDeadlines(list: CampaignList, nowMs: number, occurredAtUtc: string): AlertEvent | null {
  const due: string[] = []; let undecided = 0; let overdue = false;
  for (const r of list.rows) {
    if (r.state !== 'ACTIVE' || !(r.itemsDecided < r.itemsTotal)) continue; const at = Date.parse(r.dueAtUtc); if (Number.isNaN(at) || at > nowMs + CAMPAIGN_DUE_SOON_MS) continue;
    const late = at < nowMs; overdue = overdue || late; undecided += r.itemsTotal - r.itemsDecided; due.push(`${r.campaignId}|${late ? 'O' : 'D'}`);
  }
  if (due.length === 0) return null;
  const cond = conditionRef('REVIEW_REMINDER_CAMPAIGN', due);
  return { kind: 'REVIEW_REMINDER', severity: overdue ? 'HIGH' : 'LOW', count: Math.min(undecided, 1_000_000), refs: [cond], sourceId: `cmp-${h24(`${occurredAtUtc.slice(0, 10)}|${cond}`)}`, occurredAtUtc };
}

/** G10 limit made visible as its OWN kind (not a reviewer reminder): a campaign inventory above the reader cap cannot be summarised, so no reminder could be computed. The stored count is 0 only because the shape needs an integer; the panel never shows it. One condition, raised once per window. */
export function alertFromCampaignLimit(occurredAtUtc: string): AlertEvent {
  const cond = conditionRef('REVIEW_REMINDER_LIMIT', ['TOO_LARGE']);
  return { kind: 'REVIEW_REMINDER_LIMIT', severity: 'LOW', count: 0, refs: [cond], sourceId: `cml-${h24(`${occurredAtUtc.slice(0, 10)}|${cond}`)}`, occurredAtUtc };
}
