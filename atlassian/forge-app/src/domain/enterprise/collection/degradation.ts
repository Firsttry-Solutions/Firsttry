/**
 * R77 D3: typed reason for degraded coverage, per dataset, with one fixed next step. PURE; classifies the stored reason string only (first match wins, fixed order); an unrecognised, oversize or malformed reason, an unknown
 * state, or a not-COMPLETE record without a reason is UNKNOWN, never a guessed cause. The reason text is never echoed. A COMPLETE dataset has no degradation (freshness is reported separately).
 */
export const DEGRADATION_CODES = Object.freeze(['NOT_PERMITTED', 'RATE_LIMITED', 'TRUNCATED_AT_CAP', 'DATASET_DISABLED', 'PLATFORM_ERROR', 'NOT_YET_COLLECTED', 'UNKNOWN'] as const);
export type DegradationCode = typeof DEGRADATION_CODES[number];
export interface Degradation { readonly code: DegradationCode; readonly nextStep: string }
export const DEGRADATION_NEXT_STEP: Readonly<Record<DegradationCode, string>> = Object.freeze({
  NOT_PERMITTED: 'The app or the collecting administrator could not read this dataset. Run the collection as a Jira administrator; if it persists, check which projects or data the app is allowed to read. What was not read is not evaluated.',
  RATE_LIMITED: 'Jira limited the request rate while this dataset was read. Wait for the retry time and collect again.',
  TRUNCATED_AT_CAP: 'Reading stopped at a size or time limit, so part of this dataset was not read. Collect again (a later run continues within the limits); the remainder is not evaluated until then.',
  DATASET_DISABLED: 'This dataset is switched off. Switch it on in the collection settings to include it; until then it is not covered.',
  PLATFORM_ERROR: 'Jira returned an error or an inconsistent answer for this dataset. Collect again later; if it persists, send the support details from the collection panel.',
  NOT_YET_COLLECTED: 'This dataset has not been collected in the committed run. Run a full collection.',
  UNKNOWN: 'The reason is not recorded or not recognised. Treat this dataset as not covered and collect again.',
});
const B = '(?:^|[^A-Z0-9])'; const E = '(?:[^A-Z0-9]|$)';
const RULES: ReadonlyArray<readonly [DegradationCode, RegExp]> = Object.freeze([
  ['NOT_YET_COLLECTED', new RegExp(`${B}(?:NOT_COLLECTED|NOT_ATTEMPTED|SNAPSHOT_PREDATES_ACCESS_GRANTS)${E}|ADMIN_LISTING_NOT_ATTEMPTED`)],
  ['RATE_LIMITED', new RegExp(`${B}(?:RATE_LIMITED|QUOTA(?:_[A-Z]+)?|HTTP_429)${E}`)],
  ['NOT_PERMITTED', new RegExp(`${B}(?:PROJECTS_NOT_VISIBLE_TO_APP|NO_ADMIN_CONTEXT|HTTP_401|HTTP_403|FORBIDDEN|UNAUTHORI[SZ]ED|PERMISSION_UNAVAILABLE|MISSING_SCOPE)${E}`)],
  ['DATASET_DISABLED', new RegExp(`${B}(?:DISABLED|CONFIG_DISABLED|SWITCHED_OFF|NOT_ENABLED)${E}`)],
  ['TRUNCATED_AT_CAP', new RegExp(`${B}(?:TRUNCATED|[A-Z_]*TRUNCATED|PAGE_LIMIT|PROJECT_LIMIT_EXCEEDED|CAP_REACHED|TIME_BUDGET_EXCEEDED|CHUNK_EXCEEDS_BUDGET|[A-Z_]*_PAGE_LIMIT)${E}`)],
  ['PLATFORM_ERROR', new RegExp(`${B}(?:HTTP_[45][0-9][0-9]|[A-Z_]*TIMEOUT|EMPTY_PAGE[A-Z_]*|TOTAL_EXCEEDED|TOTAL_REACHED_BEFORE_LAST|LAST_PAGE_BEFORE_TOTAL|ERR_[A-Z0-9_]+|PROJECT_SCHEME_FAILURES|PROJECT_ROLE_FAILURES|PERMISSION_SCHEMES_NOT_READ|PERMISSION_SCHEMES_MALFORMED)${E}`)],
]);
const REASON = /^[A-Za-z0-9_:.,-]{1,200}$/;
const KNOWN_STATES: readonly string[] = Object.freeze(['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED']);

export function classifyDegradation(i: { state: unknown; reason: unknown; retryAtUtc?: string | null }): Degradation | null {
  if (i.state === 'COMPLETE') return null;
  const stateKnown = typeof i.state === 'string' && KNOWN_STATES.includes(i.state);
  let code: DegradationCode = 'UNKNOWN';
  if (stateKnown && typeof i.reason === 'string' && REASON.test(i.reason)) { const r = i.reason.toUpperCase(); for (const [c, re] of RULES) if (re.test(r)) { code = c; break; } }
  const base = DEGRADATION_NEXT_STEP[code];
  return Object.freeze({ code, nextStep: code === 'RATE_LIMITED' && typeof i.retryAtUtc === 'string' ? `${base} Retry at or after ${i.retryAtUtc}.` : code === 'RATE_LIMITED' ? `${base} The retry time was not recorded.` : base });
}
