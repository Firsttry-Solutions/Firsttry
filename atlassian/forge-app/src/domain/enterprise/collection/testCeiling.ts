/**
 * AUTHORISED-TEST point ceiling (approved decision): a collection may be configured to spend up to 24,000 Jira points per site per hour for hosted acceptance testing ONLY.
 * Fail-closed: the value is honoured only when ALL hold: the installation identity equals the explicitly named test site (a setting naming exactly one site; unknown identity never qualifies), the platform says the environment is DEVELOPMENT or STAGING (never PRODUCTION, never unknown), the setting is a plain integer
 * string above the production baseline and not above the hard maximum. Anything else returns null and the production size-class cap applies unchanged. Pure; no ambient reads.
 */
export const TEST_CEILING_MAX_POINTS = 24_000;
export const TEST_CEILING_ENVIRONMENTS: readonly string[] = ['DEVELOPMENT', 'STAGING'];
export function resolveTestCeiling(raw: unknown, environmentType: unknown, baselineCap: number, namedSite?: unknown, actualSite?: unknown): number | null {
  // Site binding: the ceiling applies ONLY to the one explicitly named isolated test site. An unset name, an unknown (empty/non-string) actual identity or any mismatch means no elevation.
  if (typeof namedSite !== 'string' || namedSite === '' || typeof actualSite !== 'string' || actualSite === '' || namedSite !== actualSite) return null;
  if (typeof environmentType !== 'string' || !TEST_CEILING_ENVIRONMENTS.includes(environmentType)) return null;
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,5}$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= baselineCap || n > TEST_CEILING_MAX_POINTS) return null;
  return n;
}
