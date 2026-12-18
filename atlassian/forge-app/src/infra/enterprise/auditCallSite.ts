/**
 * Call-site helpers of the persistent audit trail (R76 C1.4 / C6.7). ONE helper for every mutation point; modules are not restructured.
 *
 * MANDATORY class mechanism: INTENT-FIRST OUTBOX. (1) the pending intent is written BEFORE the mutation: if that fails the operation is REFUSED (fail closed, nothing mutated);
 * (2) the mutation runs; (3) the event is appended and the intent cleared. If (3) fails the caller gets the explicit status COMPLETED_AUDIT_PENDING (never plain success) and the
 * existing maintenance reconciles idempotently (auditStore.reconcile). A crash between (2) and (3) leaves the intent; reconcile records the operation as INTERRUPTED with
 * completion UNKNOWN (truthful: never claimed as success). BEST_EFFORT: append after the operation, a failure is counted and never changes the outcome.
 * Nothing here emits an audit event about auditing.
 */
import type { AuditAppendInput, AuditCoverageStatement, AuditExcerptWithCoverage, AuditReader } from '../../domain/enterprise/auditEvent';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import type { AuditStore } from './auditStore';

export type AuditedStatus = 'COMPLETED' | 'COMPLETED_AUDIT_PENDING' | 'REFUSED_AUDIT_UNAVAILABLE';
export type AuditedResult<T> =
  | { status: 'COMPLETED'; value: T }
  | { status: 'COMPLETED_AUDIT_PENDING'; value: T; nextAction: 'AUDIT_RECONCILIATION_RUNS_AUTOMATICALLY' }
  | { status: 'REFUSED_AUDIT_UNAVAILABLE'; code: string };
/** NOT_APPLIED: the operation was refused or invalid and changed nothing (no event is persisted; only the transient intent is cleared). */
export type MutationOutcome<T> = { outcome: 'ALLOWED' | 'DENIED' | 'FAILED' | 'NOT_APPLIED'; value: T; reasonCode?: string | null };
export type MandatoryInput = Omit<AuditAppendInput, 'class' | 'outcome' | 'reasonCode'>;

export async function withMandatoryAudit<T>(audit: Pick<AuditStore, 'append' | 'beginIntent' | 'clearIntent'>, input: MandatoryInput, mutate: () => Promise<MutationOutcome<T>>): Promise<AuditedResult<T>> {
  const base: AuditAppendInput = { ...input, class: 'MANDATORY', outcome: 'ALLOWED', reasonCode: null };
  const begun = await audit.beginIntent(base);
  if (!begun.ok) return { status: 'REFUSED_AUDIT_UNAVAILABLE', code: (begun as { code: string }).code };   // fail closed BEFORE the mutation
  let r: MutationOutcome<T>;
  try { r = await mutate(); } catch (e) {
    const failed = await audit.append({ ...base, outcome: 'FAILED', reasonCode: 'MUTATION_THREW' }).catch(() => ({ status: 'UNAVAILABLE' as const, code: 'THREW' }));
    if (failed.status === 'APPENDED' || failed.status === 'REPLAY') await audit.clearIntent(base);   // a FAILED event that was NOT persisted keeps its intent: reconcile appends it as INTERRUPTED
    throw e;
  }
  if (r.outcome === 'NOT_APPLIED') { await audit.clearIntent(base); return { status: 'COMPLETED', value: r.value }; }
  const res = await audit.append({ ...base, outcome: r.outcome, reasonCode: r.reasonCode ?? null }).catch(() => ({ status: 'UNAVAILABLE' as const, code: 'THREW' }));
  if (res.status === 'APPENDED' || res.status === 'REPLAY') { await audit.clearIntent(base); return { status: 'COMPLETED', value: r.value }; }
  return { status: 'COMPLETED_AUDIT_PENDING', value: r.value, nextAction: 'AUDIT_RECONCILIATION_RUNS_AUTOMATICALLY' };
}

/** BEST_EFFORT append; returns whether it was persisted (callers may count failures, never fail the operation). */
export async function bestEffortAudit(audit: Pick<AuditStore, 'append'>, input: MandatoryInput & { outcome: AuditAppendInput['outcome']; reasonCode?: string | null }): Promise<boolean> {
  const r = await audit.append({ ...input, class: 'BEST_EFFORT' }).catch(() => ({ status: 'UNAVAILABLE' as const }));
  return r.status === 'APPENDED' || r.status === 'REPLAY';
}

export const MAX_EXCERPT_EVENTS = 500;
/**
 * Replacement of the hard-coded empty `audit` input of the pack builders: the reader's persisted events of the period plus the coverage statement. Free floor (reads stored events only).
 * Actors are never put in the excerpt (labels come from verified attribution only on an explicit, authorised path); INTERRUPTED is exported as FAILED with its reason code.
 */
export async function auditExcerptInput(reader: AuditReader, tenantId: string, period: { startUtc: string; endUtc: string }): Promise<AuditExcerptWithCoverage & { chainVerified: boolean }> {
  const events: AuditExcerptWithCoverage['events'][number][] = []; let cursor: string | null = null; let coverage: AuditCoverageStatement | null = null; let chainVerified = true; let more = false; let unavailable = false;
  do {
    const pg = await reader.page({ tenantId, cursor, limit: 100, fromUtc: period.startUtc, toUtc: period.endUtc });
    if ('status' in pg) { unavailable = true; break; }
    coverage = pg.coverage; if (!pg.chain.verified) chainVerified = false;
    for (const r of pg.records) { if (events.length >= MAX_EXCERPT_EVENTS) { more = true; break; } events.push({ eventId: r.eventId, occurredAtUtc: r.occurredAtUtc, kind: r.kind, actor: NO_ACTOR, capability: null, outcome: r.outcome === 'INTERRUPTED' ? 'FAILED' : r.outcome, subjectRef: r.subjectRef, evidenceContentHash: r.entryHash, reasonCode: r.reasonCode }); }
    cursor = more || !pg.chain.verified ? null : pg.nextCursor;
  } while (cursor !== null);
  const cov: AuditCoverageStatement = coverage ?? { firstRecordAtUtc: null, coverageStartKind: 'FROM_FEATURE_ENABLE', historicalGap: true, truncatedByRetention: false, totalKnown: false, total: null, complete: false, pending: null, statement: 'The audit trail could not be read. This excerpt is NOT a complete trail and says nothing about which events exist.' };
  const finalCov = chainVerified ? cov : { ...cov, complete: false, statement: `${cov.statement} The stored chain did not verify; only the verified prefix is included.` };
  return { events, totalInPeriod: !unavailable && chainVerified && !more && cov.totalKnown ? events.length : null, truncated: more, periodStartUtc: period.startUtc, periodEndUtc: period.endUtc, coverage: finalCov, chainVerified };
}
