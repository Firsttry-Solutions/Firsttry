/**
 * Notification-fatigue controls for the alerting engine (pure, no I/O, no new dependency).
 *
 *  - GROUP: alerts of the same kind form one group; the group id is a hash, so a digest line can never carry a project, field or person name.
 *  - SUPPRESS: inside a window, a recurrence of the SAME CONDITION (same severity, count and refs) is not sent externally again. A materially changed condition (any difference, worse or better) is never suppressed.
 *    Suppression is NOT deletion: every alert is still stored in the in-product inbox (marked as a repeat) and the group keeps a suppressed counter. The inbox is the always-visible surface, whatever happens to egress.
 *  - ESCALATION is not re-implemented here: ESCALATION_RAISED alerts are derived from the person-authorised escalation policy (domain/enterprise/exceptions/escalation.ts) before they reach this engine.
 *  - DIGEST: one line per group, built from fixed templates plus counts only. The counts are DERIVED from the stored inbox records (each alert is one create-only record carrying its group id and its repeat/changed
 *    flags), never from a read-modify-write counter, so parallel raises cannot lose a count. The only mutable record is the group's hint (window start + last sent fingerprint); a race on it can at worst cause one
 *    extra send (it fails toward sending), never a suppression of a different condition.
 */
import { createHash } from 'node:crypto';
import { severityRank, type Severity } from '../severity';

export const FATIGUE = Object.freeze({ windowMs: 24 * 3_600_000 });
export type FatigueAction = 'SEND' | 'SUPPRESS' | 'CHANGED';
export interface GroupState { readonly schemaVersion: 1; readonly groupId: string; readonly kind: string; readonly windowStartAtUtc: string; readonly lastFingerprint: string; readonly lastSentAtUtc: string }
export const groupIdOf = (kind: string): string => createHash('sha256').update(`ft-alert-group:v1|${kind}`, 'utf8').digest('hex').slice(0, 24);
/** The condition an alert reports: severity + count + the opaque refs (which carry a digest of the affected items). Same fingerprint = same condition; ANY difference is a material change and is never suppressed. */
export const fingerprintOf = (e: { readonly severity: string; readonly count: number; readonly refs: readonly string[] }): string => createHash('sha256').update(`ft-alert-fp:v1|${e.severity}|${e.count}|${[...e.refs].sort().join(',')}`, 'utf8').digest('hex').slice(0, 24);

export function isGroupState(x: unknown): x is GroupState {
  if (!x || typeof x !== 'object') return false; const g = x as GroupState;
  return g.schemaVersion === 1 && typeof g.groupId === 'string' && typeof g.kind === 'string' && typeof g.windowStartAtUtc === 'string' && typeof g.lastFingerprint === 'string' && typeof g.lastSentAtUtc === 'string';
}
/** Decide what to do with one new alert, and the group hint's next state (SUPPRESS leaves it unchanged: no write). `prior` null (first alert / unreadable) fails open: send. */
export function decideFatigue(prior: GroupState | null, kind: string, e: { readonly severity: Severity; readonly count: number; readonly refs: readonly string[] }, nowMs: number, opts: { windowMs?: number } = {}): { action: FatigueAction; next: GroupState } {
  const windowMs = opts.windowMs ?? FATIGUE.windowMs; const nowIso = new Date(nowMs).toISOString(); const fp = fingerprintOf(e);
  const fresh = !prior || nowMs - Date.parse(prior.windowStartAtUtc) >= windowMs || Number.isNaN(Date.parse(prior.windowStartAtUtc));
  if (fresh) return { action: 'SEND', next: { schemaVersion: 1, groupId: groupIdOf(kind), kind, windowStartAtUtc: nowIso, lastFingerprint: fp, lastSentAtUtc: nowIso } };
  const p = prior as GroupState;
  if (p.lastFingerprint !== fp) return { action: 'CHANGED', next: { ...p, lastFingerprint: fp, lastSentAtUtc: nowIso } };
  return { action: 'SUPPRESS', next: p };
}
export interface DigestLine { readonly groupId: string; readonly kind: string; readonly total: number; readonly suppressed: number; readonly changed: number; readonly maxSeverity: Severity; readonly line: string }
export interface DigestSource { readonly groupId?: string; readonly kind: string; readonly severity: Severity; readonly suppressed?: boolean; readonly changed?: boolean }
/** One line per group, derived from stored inbox records: a fixed label, counts and the worst severity only (records without a group id are not grouped). */
export function digestOf(records: readonly DigestSource[], labelOf: (kind: string) => string): DigestLine[] {
  const m = new Map<string, { kind: string; total: number; suppressed: number; changed: number; max: Severity }>();
  for (const r of records) {
    if (typeof r.groupId !== 'string') continue; const g = m.get(r.groupId) ?? { kind: r.kind, total: 0, suppressed: 0, changed: 0, max: r.severity };
    g.total++; if (r.suppressed) g.suppressed++; if (r.changed) g.changed++; if (severityRank(r.severity) > severityRank(g.max)) g.max = r.severity; m.set(r.groupId, g);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([groupId, g]) => ({
    groupId, kind: g.kind, total: g.total, suppressed: g.suppressed, changed: g.changed, maxSeverity: g.max,
    line: `${labelOf(g.kind)}: ${g.total} alert${g.total === 1 ? '' : 's'} (${g.suppressed} repeat${g.suppressed === 1 ? '' : 's'} suppressed), worst ${g.max}${g.changed > 0 ? `, ${g.changed} change${g.changed === 1 ? '' : 's'} reported at once` : ''}`,
  }));
}
