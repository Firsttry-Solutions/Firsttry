/**
 * R77 typed licence STATE for one invocation: build kind x evidence x entitlement, as one closed vocabulary (pure; no I/O). It does not decide anything (the decision stays with
 * `classifyEntitlement` / `licenceWorkDecision` / `licenceLapsePolicy`); it names what the evidence MEANS so reports, tests and the runbook use the same words.
 *   FREE_BUILD            the shipped build has no licensing block: nothing is gated for the licence, whatever the evidence says (free floor AND existing functionality untouched)
 *   ACTIVE / TRIAL        fresh evidence, active licence (trial = isEvaluation)
 *   INACTIVE / EXPIRED    fresh evidence of a lapse
 *   NO_LICENCE            fresh evidence of "no licence object" (never subscribed)
 *   STALE                 an observation past its TTL (never reported as active)
 *   MISSING               no source carried a licence and none could be asked
 *   RETRIEVAL_FAILURE     a source was asked and failed (getAppContext threw, License API error / 429, malformed answer)
 */
import { classifyEntitlement, readLicenseSnapshot } from './entitlement';
import type { LicenceEvidence } from './licenceFreshness';

export const LICENCE_STATES = ['FREE_BUILD', 'ACTIVE', 'TRIAL', 'INACTIVE', 'EXPIRED', 'NO_LICENCE', 'STALE', 'MISSING', 'RETRIEVAL_FAILURE'] as const;
export type LicenceState = typeof LICENCE_STATES[number];
export interface LicenceStateReport {
  readonly state: LicenceState;
  /** Premium (NEW_PAID_WORK) may start only for ACTIVE and TRIAL in a paid build. FREE_BUILD does not gate by licence at all. */
  readonly premiumAllowed: boolean;
  /** Typed reason codes (bounded vocabulary: evidence anomalies); never a licence field value. */
  readonly reasons: readonly string[];
}

export function licenceStateOf(buildLicensingEnabled: boolean, evidence: LicenceEvidence, nowMs: number): LicenceStateReport {
  if (buildLicensingEnabled !== true) return { state: 'FREE_BUILD', premiumAllowed: false, reasons: [] };
  const a = classifyEntitlement(readLicenseSnapshot(evidence.raw), nowMs, evidence.status);
  const reasons = Array.from(new Set([...evidence.anomalies, ...a.anomalies])).slice(0, 8);
  const mk = (state: LicenceState, premiumAllowed = false): LicenceStateReport => ({ state, premiumAllowed, reasons });
  if (evidence.status === 'MISSING') return mk('MISSING');
  if (evidence.status === 'UNAVAILABLE') return mk('RETRIEVAL_FAILURE');
  if (a.reason === 'LICENCE_STALE') return mk('STALE');
  switch (a.reason) {
    case 'ACTIVE_PAID': return mk('ACTIVE', true);
    case 'ACTIVE_EVALUATION': return mk('TRIAL', true);
    case 'INACTIVE': return mk('INACTIVE');
    case 'EXPIRED': return mk('EXPIRED');
    case 'LICENSE_UNDEFINED': return mk('NO_LICENCE');
    default: return mk('RETRIEVAL_FAILURE');   // MALFORMED_LICENSE, ACTIVE_FLAG_MISSING: an untrusted answer is a failed retrieval, never permission
  }
}
