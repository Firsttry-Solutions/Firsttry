/**
 * The ENFORCED raw-evidence retention (R77), carried by the INVOCATION, not by module state. Every writer and reader of raw evidence (legacy snapshots, pointers, history index, hash chain, dataset
 * chunks, checkpoints, sweeps, retention classification) reads `evidenceRawDays()`, which answers the value of the invocation it runs in: `withEvidenceRetention(days, fn)` opens an invocation scope
 * (AsyncLocalStorage: the value follows the awaited work of that invocation only, so two concurrent invocations of two installations can never see each other's value). Outside any scope the answer is the
 * DEFAULT 90 days (unchanged shipped behaviour). Only a validated value is ever carried; anything else becomes 90. The platform KVS TTL ceiling (365 days) bounds it. No I/O, no module-level mutable state.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export const EVIDENCE_DEFAULT_DAYS = 90;
export const EVIDENCE_MAX_DAYS = 365;
const scope = new AsyncLocalStorage<{ readonly days: number }>();
/** True only for an integer in [90, 365]. */
export const isValidEvidenceDays = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= EVIDENCE_DEFAULT_DAYS && (n as number) <= EVIDENCE_MAX_DAYS;
export const evidenceRawDays = (): number => scope.getStore()?.days ?? EVIDENCE_DEFAULT_DAYS;
export const evidenceRawTtl = (): { unit: 'DAYS'; value: number } => ({ unit: 'DAYS', value: evidenceRawDays() });
export const evidenceRawMs = (): number => evidenceRawDays() * 86_400_000;
/** True when the caller already runs inside an invocation scope (a nested entry then reuses it instead of reading the setting again). */
export const evidenceRetentionScoped = (): boolean => scope.getStore() !== undefined;
/** Runs `fn` (and everything it awaits) with the given retention; an invalid value is carried as the default 90. */
export function withEvidenceRetention<T>(days: unknown, fn: () => T): T {
  return scope.run({ days: isValidEvidenceDays(days) ? days : EVIDENCE_DEFAULT_DAYS }, fn);
}
