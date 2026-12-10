/**
 * Account and licence utilisation (R77 AI-5). Pure; counts only. "Inactive" is the account state Jira reports (the active flag); last-active/login, product access, seat counts and price are NOT read with the
 * current scopes and stay UNKNOWN. There is no savings figure, no currency and no account identifier anywhere in this model.
 */
/** The account type that is the platform's own (directly managed) accounts: the key of `byType` / `activeByType` that holds them. Neutral domain code reads it through this constant instead of naming the platform. */
export const PRIMARY_ACCOUNT_TYPE = 'atlassian' as const;
export interface AccountCounts { readonly total: number; readonly active: number; readonly inactive: number; readonly byType: { readonly atlassian: number; readonly customer: number; readonly app: number; readonly other: number }; readonly activeByType: { readonly atlassian: number; readonly customer: number; readonly app: number; readonly other: number } }
export interface RunPoint { readonly runId: string; readonly collectedAtUtc: string; readonly state: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN'; readonly counts: AccountCounts }
export const MAX_SERIES = 12;
export const UTILISATION_UNKNOWNS: ReadonlyArray<{ readonly datum: string; readonly state: 'UNKNOWN'; readonly reason: string }> = Object.freeze([
  { datum: 'Last active / last login', state: 'UNKNOWN', reason: 'Not available with the current scopes. An active account may be unused.' },
  { datum: 'Product access and seat count', state: 'UNKNOWN', reason: 'Which products an account can use and how many seats are billed are not read.' },
  { datum: 'Licence cost', state: 'UNKNOWN', reason: 'Price and billing are not read; this review makes no cost or savings statement.' },
  { datum: 'Group membership of accounts', state: 'UNKNOWN', reason: 'Not stored.' },
]);
export const INACTIVE_DEFINITION = 'Inactive means the account state reported by Jira (deactivated). It does not mean the person has stopped using Jira.';

export function reconcile(c: AccountCounts): { ok: boolean; lines: string[] } {
  const typeSum = c.byType.atlassian + c.byType.customer + c.byType.app + c.byType.other;
  const activeSum = c.activeByType.atlassian + c.activeByType.customer + c.activeByType.app + c.activeByType.other;
  const ok = c.total === c.active + c.inactive && c.total === typeSum && c.active === activeSum;
  return { ok, lines: [`total ${c.total} = active ${c.active} + inactive ${c.inactive}`, `total ${c.total} = sum of account types ${typeSum}`, `active ${c.active} = sum of active per type ${activeSum}`] };
}
export function seriesOf(points: readonly RunPoint[]): RunPoint[] { return [...points].sort((a, b) => (a.collectedAtUtc < b.collectedAtUtc ? -1 : a.collectedAtUtc > b.collectedAtUtc ? 1 : a.runId < b.runId ? -1 : 1)).slice(-MAX_SERIES); }
export function trendOf(series: readonly RunPoint[]): { readonly inactiveChange: number | null; readonly totalChange: number | null; readonly basis: string } {
  if (series.length < 2) return { inactiveChange: null, totalChange: null, basis: 'At least two collections are needed for a change.' };
  const a = series[0], b = series[series.length - 1];
  const comparable = a.state === 'COMPLETE' && b.state === 'COMPLETE';
  return comparable ? { inactiveChange: b.counts.inactive - a.counts.inactive, totalChange: b.counts.total - a.counts.total, basis: `Between ${a.collectedAtUtc} and ${b.collectedAtUtc}.` } : { inactiveChange: null, totalChange: null, basis: 'At least one end of the series has incomplete account coverage; no change is stated.' };
}
