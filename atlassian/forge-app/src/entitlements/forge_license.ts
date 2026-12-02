/**
 * Marketplace-native entitlement derivation from the OFFICIAL Forge license context (UNPUBLISHED DEVELOPMENT BRANCH).
 *
 * Source: https://developer.atlassian.com/platform/marketplace/app-editions-forge-apps/ (verified 2026-12-02)
 *   - Backend: getAppContext() from @forge/api returns `license`; UI Kit/Custom UI expose it through the product context.
 *   - LicenseDetails fields: active, billingPeriod, capabilitySet, ccpEntitlementId, ccpEntitlementSlug, isEvaluation,
 *     subscriptionEndDate, supportEntitlementNumber, trialEndDate, type. (`isActive` is the older name of `active`.)
 *   - capabilitySet is 'capabilitystandard', 'capabilityadvanced' or null. Existing installations have NO edition (null/absent)
 *     until the customer first changes edition; they are treated as Standard.
 *   - `license` is undefined for free apps, unlisted apps, and development/staging environments (unless installed with
 *     `forge install --license ...`).
 *
 * RULES (no invented commercial entitlements):
 *   - The ONLY input is the server-side Forge license context. A client payload, request body or query value is never read.
 *   - It maps onto the EXISTING plan model only: Advanced -> 'pro' (180-day maximum, the already-proposed value); everything else
 *     (free, Standard, no edition, inactive, malformed, missing) -> 'baseline' (90 days). 'enterprise' is not reachable.
 *   - Nothing here deletes or shortens stored data: a downgrade lowers the MAXIMUM a tenant may newly choose; stored policies above
 *     it are kept and flagged (see RetentionEnforcer), never purged.
 *   - Not wired into production code and the manifest is unchanged (licensing is NOT enabled).
 */
import type { PlanId } from './plan_types';

export type LicenseState = 'FREE_OR_MISSING' | 'INACTIVE' | 'ACTIVE_STANDARD' | 'ACTIVE_ADVANCED' | 'EVALUATION_ADVANCED' | 'MALFORMED';

export interface DerivedEntitlement {
  planId: PlanId;
  state: LicenseState;
  edition: 'advanced' | 'standard' | 'none';
  evaluation: boolean;
  /** Evidence for logs and support: which fields were read. Never includes customer identifiers. */
  basis: string;
}

const BASELINE = (state: LicenseState, basis: string, evaluation = false): DerivedEntitlement => ({ planId: 'baseline', state, edition: 'none', evaluation, basis });

/** `license` is the object found at getAppContext().license (or the invocation context's license). */
export function deriveEntitlement(license: unknown): DerivedEntitlement {
  if (license === undefined || license === null) return BASELINE('FREE_OR_MISSING', 'license undefined: free, unlisted, development or staging');
  if (typeof license !== 'object' || Array.isArray(license)) return BASELINE('MALFORMED', 'license is not an object');
  const l = license as Record<string, unknown>;
  // Accept the current name and the older name; any other truthy/falsy shape is malformed, never "active".
  const activeRaw = 'active' in l ? l.active : l.isActive;
  if (activeRaw !== true && activeRaw !== false) return BASELINE('MALFORMED', 'active/isActive is not a boolean');
  if (activeRaw === false) return BASELINE('INACTIVE', 'license inactive');
  const evaluation = l.isEvaluation === true;
  // The cited docs and the installed SDK types disagree on casing (capabilityadvanced vs capabilityAdvanced): compare case-insensitively.
  const cap = typeof l.capabilitySet === 'string' ? l.capabilitySet.toLowerCase() : l.capabilitySet;
  if (cap === 'capabilityadvanced') {
    return { planId: 'pro', state: evaluation ? 'EVALUATION_ADVANCED' : 'ACTIVE_ADVANCED', edition: 'advanced', evaluation, basis: 'active license, capabilityadvanced' };
  }
  if (cap === 'capabilitystandard' || cap === null || cap === undefined) {
    return { planId: 'baseline', state: 'ACTIVE_STANDARD', edition: 'standard', evaluation, basis: 'active license, standard or no edition (existing installations)' };
  }
  return BASELINE('MALFORMED', 'unknown capabilitySet value');
}

/**
 * Entitlement for one invocation. `forgeContext` MUST be the Forge-supplied invocation/app context. The request payload is
 * deliberately not a parameter: there is no way to pass client-controlled data into this function.
 */
export function entitlementFromForgeContext(forgeContext: { license?: unknown } | null | undefined): DerivedEntitlement {
  return deriveEntitlement(forgeContext ? forgeContext.license : undefined);
}
