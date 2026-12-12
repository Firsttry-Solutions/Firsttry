/**
 * Notification-fatigue controls for the alerting engine (pure, no I/O, no new dependency).
 *
 *  - GROUP: alerts of the same kind form one group; the group id is a hash, so a digest line can never carry a project, field or person name.
 *  - SUPPRESS: inside a window, a recurrence of the SAME CONDITION (same severity, count and refs) is not sent externally again. A materially changed condition (any difference, worse or better) is never suppressed.
 *    Suppression is NOT deletion: every alert is still stored in the in-product inbox (marked as a repeat) and the group keeps a suppressed counter. The inbox is the always-visible surface, whatever happens to egress.
 *  - ESCALATION is not re-implemented here: ESCALATION_RAISED alerts are derived from the person-authorised escalation policy (domain/enterprise/exceptions/escalation.ts) before they reach this engine.
 *  - DIGEST: one line per group, built from fixed templates plus counts only.
 */
import { createHash } from 'node:crypto';
import { severityRank, type Severity } from '../severity';

export const FATIGUE = Object.freeze({ windowMs: 24 * 3_600_000 });
export type FatigueAction = 'SEND' | 'SUPPRESS' | 'CHANGED';
export interface GroupState { readonly schemaVersion: 1; readonly groupId: string; readonly kind: string; readonly windowStartAtUtc: string; readonly lastFingerprint: string; readonly lastSentAtUtc: string; readonly total: number; readonly sent: number; readonly suppressed: number; readonly changed: number; readonly maxSeverity: Severity }
export const groupIdOf = (kind: string): string => createHash('sha256').update(`ft-alert-group:v1|${kind}`, 'utf8').digest('hex').slice(0, 24);
/** The condition an alert reports: severity + count + the opaque refs. Two alerts with the same fingerprint report the same condition; ANY difference is a material change and is never suppressed. */
export const fingerprintOf = (e: { readonly severity: string; readonly count: number; readonly refs: readonly string[] }): string => createHash('sha256').update(`ft-alert-fp:v1|${e.severity}|${e.count}|${[...e.refs].sort().join(',')}`, 'utf8').digest('hex').slice(0, 24);

export function isGroupState(x: unknown): x is GroupState {
  if (!x || typeof x !== 'object') return false; const g = x as GroupState;
  return g.schemaVersion === 1 && typeof g.groupId === 'string' && typeof g.kind === 'string' && typeof g.windowStartAtUtc === 'string' && typeof g.lastFingerprint === 'string' && Number.isInteger(g.total) && Number.isInteger(g.sent) && Number.isInteger(g.suppressed) && Number.isInteger(g.changed) && typeof g.maxSeverity === 'string';
}
/** Decide what to do with one new alert, and the group's next state. `prior` is null for a first alert or an unreadable record (fail open: send). Only an alert whose fingerprint equals the last SENT one inside the window is suppressed. */
export function decideFatigue(prior: GroupState | null, kind: string, e: { readonly severity: Severity; readonly count: number; readonly refs: readonly string[] }, nowMs: number, opts: { windowMs?: number } = {}): { action: FatigueAction; next: GroupState } {
  const windowMs = opts.windowMs ?? FATIGUE.windowMs; const nowIso = new Date(nowMs).toISOString(); const fp = fingerprintOf(e);
  const fresh = !prior || nowMs - Date.parse(prior.windowStartAtUtc) >= windowMs || Number.isNaN(Date.parse(prior.windowStartAtUtc));
  if (fresh) return { action: 'SEND', next: { schemaVersion: 1, groupId: groupIdOf(kind), kind, windowStartAtUtc: nowIso, lastFingerprint: fp, lastSentAtUtc: nowIso, total: 1, sent: 1, suppressed: 0, changed: 0, maxSeverity: e.severity } };
  const p = prior as GroupState; const total = p.total + 1; const maxSeverity = severityRank(e.severity) > severityRank(p.maxSeverity) ? e.severity : p.maxSeverity;
  if (p.lastFingerprint !== fp) return { action: 'CHANGED', next: { ...p, total, sent: p.sent + 1, changed: p.changed + 1, lastFingerprint: fp, lastSentAtUtc: nowIso, maxSeverity } };
  return { action: 'SUPPRESS', next: { ...p, total, suppressed: p.suppressed + 1, maxSeverity } };
}
export interface DigestLine { readonly groupId: string; readonly kind: string; readonly total: number; readonly suppressed: number; readonly changed: number; readonly maxSeverity: Severity; readonly line: string }
/** One line per group: a fixed label, counts and the worst severity only. */
export function digestOf(groups: readonly GroupState[], labelOf: (kind: string) => string): DigestLine[] {
  return groups.slice().sort((a, b) => (a.groupId < b.groupId ? -1 : 1)).map((g) => ({
    groupId: g.groupId, kind: g.kind, total: g.total, suppressed: g.suppressed, changed: g.changed, maxSeverity: g.maxSeverity,
    line: `${labelOf(g.kind)}: ${g.total} alert${g.total === 1 ? '' : 's'} (${g.suppressed} repeat${g.suppressed === 1 ? '' : 's'} suppressed), worst ${g.maxSeverity}${g.changed > 0 ? `, ${g.changed} change${g.changed === 1 ? '' : 's'} reported at once` : ''}`,
  }));
}
