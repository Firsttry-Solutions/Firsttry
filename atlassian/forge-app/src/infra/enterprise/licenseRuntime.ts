/**
 * Licence runtime (R66 runtime builder F). Reads the licence from the resolver request context ONLY (`request.context.license`) and classifies it ONLY through
 * the shared entitlement mapper (domain/entitlement.ts, via assurance/licensing.ts). Malformed shapes fail closed (UNKNOWN, never paid). Nothing is activated and
 * manifest licensing is not enabled. Five states: active (LICENSED), trial (TRIAL), inactive and expired (UNLICENSED), undefined (UNLICENSED, LICENSE_UNDEFINED).
 * `injectedLicenseSource` exists for TESTS (an injected LicenseSnapshot); production wiring (deps.ts) never uses it (asserted by a test).
 */
import type { LicenseSnapshot } from '../../domain/enterprise/sharedContracts';
import { classifyEntitlement, paidFeaturesAllowed, readLicenseSnapshot, type EntitlementAssessment } from '../../domain/enterprise/entitlement';
import type { LicenceEvidenceStatus } from '../../domain/enterprise/licenceFreshness';
import { effectivePaidAccess, scheduledRunGate, type LicensingConfig, type ScheduledGateResult } from '../../domain/enterprise/assurance/licensing';

export interface LicenseSource { read(request: unknown): unknown }
const serverContextOf = (request: unknown): { license?: unknown } | null => {
  const c = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  return c !== null && typeof c === 'object' ? (c as { license?: unknown }) : null;
};
export const requestContextLicenseSource: LicenseSource = Object.freeze({ read: (request: unknown): unknown => serverContextOf(request)?.license });

/** Raw `context.license` value equivalent to a snapshot (tests). */
export function snapshotToRawLicense(s: LicenseSnapshot): unknown {
  if (!s.present) return undefined;
  const raw: Record<string, unknown> = {};
  if (s.active !== null) raw.active = s.active;
  if (s.isEvaluation !== null) raw.isEvaluation = s.isEvaluation;
  if (s.trialEndDate !== null) raw.trialEndDate = s.trialEndDate;
  if (s.subscriptionEndDate !== null) raw.subscriptionEndDate = s.subscriptionEndDate;
  return raw;
}
export const injectedLicenseSource = (s: LicenseSnapshot): LicenseSource => Object.freeze({ read: () => snapshotToRawLicense(s) });

export type RequestLicenseAssessment = EntitlementAssessment & { readonly paidAllowed: boolean };
export function assessRequestLicense(source: LicenseSource, request: unknown, nowMs: number, freshness: LicenceEvidenceStatus): RequestLicenseAssessment {
  const a = classifyEntitlement(readLicenseSnapshot(source.read(request)), nowMs, freshness ?? 'UNAVAILABLE');
  return { ...a, paidAllowed: paidFeaturesAllowed(a) };
}

/** No grace and no transition notice unless configured (the numbers are an owner decision). */
export const DEFAULT_LICENSING_CONFIG: LicensingConfig = Object.freeze({ lapseGraceMs: 0, transitionNoticeMs: 0 });

/** Scheduled / queue gate: NO administrator input exists. `serverContext` is the server-side context of the invocation (licence presence there is UNVERIFIED hosted: absent = skipped). */
export function runtimeScheduledGate(serverContext: unknown, nowMs: number, observation: unknown, config: LicensingConfig, freshness: LicenceEvidenceStatus): ScheduledGateResult {
  return scheduledRunGate({ serverContext, nowMs, observation, config, freshness });
}
export { effectivePaidAccess };
