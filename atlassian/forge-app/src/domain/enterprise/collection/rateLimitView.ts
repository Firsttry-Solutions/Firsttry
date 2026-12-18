/**
 * R77 A5: customer-visible rate-limit state of the collection coverage view. PURE, read-only over stored control state and dataset coverage reasons. It never implies completeness: a throttled or paused collection is
 * stated as incomplete, with the retry window when one is recorded and "not recorded" when it is not. No holder, job id, lineage or point count is exposed. A stored stop is shown for at most 24 h (a larger value is disclosed as "at least").
 */
export type RateLimitState = 'NONE' | 'PAUSED' | 'DEGRADED';
export interface RateLimitView {
  readonly state: RateLimitState;
  readonly basis: 'NONE' | 'QUOTA_STOP' | 'JOB_WAIT' | 'DATASET_REASON';
  readonly retryAtUtc: string | null;
  readonly retryInSeconds: number | null;
  readonly retryWindowCapped: boolean;
  readonly stopReason: string | null;
  readonly datasetsAffected: readonly string[];
  readonly completeness: 'NOT_ESTABLISHED' | 'NOT_STATED';
  readonly statement: string;
}
export const MAX_RETRY_WINDOW_MS = 86_400_000;
const RATE_REASON = /(?:^|[^A-Z0-9])(?:RATE_LIMITED|QUOTA)(?:[^A-Z0-9]|$)|^HTTP_429$/;
const CODE = /^[A-Za-z0-9_:-]{1,100}$/;
export const isRateLimitReason = (r: unknown): boolean => typeof r === 'string' && r.length <= 200 && RATE_REASON.test(r);
const validMs = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

export function rateLimitView(i: { nowMs: number; stopUntilMs: unknown; lastStopReason: unknown; waitResumeAfterMs?: readonly unknown[]; datasets: ReadonlyArray<{ kind: string; reason: string | null }> }): RateLimitView {
  const affected = i.datasets.filter((d) => isRateLimitReason(d.reason)).map((d) => d.kind).sort();
  const stop = validMs(i.stopUntilMs) && i.stopUntilMs > i.nowMs ? i.stopUntilMs : null;
  const waits = (i.waitResumeAfterMs ?? []).filter(validMs).filter((w) => w > i.nowMs).sort((a, b) => a - b);
  const reason = typeof i.lastStopReason === 'string' && CODE.test(i.lastStopReason) ? i.lastStopReason : null;
  const at = stop ?? waits[0] ?? null;
  if (at !== null) {
    const capped = at - i.nowMs > MAX_RETRY_WINDOW_MS; const shown = capped ? i.nowMs + MAX_RETRY_WINDOW_MS : at;
    const secs = Math.ceil((shown - i.nowMs) / 1000); const mins = Math.max(1, Math.ceil(secs / 60));
    return Object.freeze({ state: 'PAUSED', basis: stop !== null ? 'QUOTA_STOP' : 'JOB_WAIT', retryAtUtc: new Date(shown).toISOString(), retryInSeconds: secs, retryWindowCapped: capped, stopReason: stop !== null ? reason : null, datasetsAffected: affected, completeness: 'NOT_ESTABLISHED',
      statement: `Paused: Jira rate limit. Collection can resume ${capped ? 'no earlier than' : 'at or after'} ${new Date(shown).toISOString()} (about ${mins} minute(s)${capped ? ' or more' : ''}). Until a collection finishes, the evidence collected so far is incomplete: absence of data is not absence of risk.` });
  }
  if (affected.length > 0) {
    return Object.freeze({ state: 'DEGRADED', basis: 'DATASET_REASON', retryAtUtc: null, retryInSeconds: null, retryWindowCapped: false, stopReason: null, datasetsAffected: affected, completeness: 'NOT_ESTABLISHED',
      statement: `Collection was limited by Jira rate limiting for: ${affected.join(', ')}. The retry time was not recorded. Those datasets are incomplete: absence of data is not absence of risk. Collect again later.` });
  }
  return Object.freeze({ state: 'NONE', basis: 'NONE', retryAtUtc: null, retryInSeconds: null, retryWindowCapped: false, stopReason: null, datasetsAffected: [], completeness: 'NOT_STATED', statement: 'No rate limiting is recorded. This says nothing about whether the evidence is complete: see the coverage state of each dataset.' });
}
