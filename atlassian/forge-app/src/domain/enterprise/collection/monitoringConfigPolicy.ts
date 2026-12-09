/**
 * R76f MONITORING CONFIGURATION POLICY (owner decision, section 1): an authorised administrator may DISABLE optional monitoring, withdraw optional collection, and otherwise REDUCE optional activity in ANY
 * licence state (a customer is never locked into monitoring they no longer want, or that they can no longer pay for). ACTIVATING or EXPANDING premium functionality needs a valid, FRESH entitlement. The
 * mandatory security / integrity safeguards are never switchable, in any licence state. Pure: no I/O, no clock, no @forge import.
 *
 * ONE typed table (MONITORING_CONFIG_POLICY) lists every configurable flag and its two directions; `decideFlagChange` is the only function that reads it, and the test enumerates flag x direction x licence state.
 * Distinction recorded per row: PRIVACY_REDUCING (less collection / less processing) and FREE_FLOOR_RESTORE (re-enabling the free manual floor) are never licence-gated; PREMIUM_ACTIVATION is.
 * Delegated-access revocation and consent withdrawal are NOT flags of this record: their resolver keys are classified by licenceLapsePolicy.ts (see MONITORING_OTHER_REDUCTIONS for the keys this policy requires to stay open).
 */
import type { FeatureSwitchName } from './controlFlags';

export const LICENCE_STATE_CLASSES = Object.freeze(['ENTITLED', 'STALE', 'INACTIVE', 'EXPIRED', 'NEVER_LICENSED', 'MALFORMED', 'UNAVAILABLE'] as const);
export type LicenceStateClass = typeof LICENCE_STATE_CLASSES[number];

/** Map an entitlement assessment (`{ state, reason }`, see entitlement.ts) to a licence state class. Anything unrecognised, or no assessment at all, is UNAVAILABLE (fail closed for activation). */
export function licenceStateClassOf(a: { readonly state: string; readonly reason: string } | null | undefined): LicenceStateClass {
  if (!a || typeof a.state !== 'string' || typeof a.reason !== 'string') return 'UNAVAILABLE';
  if (a.reason === 'LICENCE_STALE') return 'STALE';
  if ((a.state === 'LICENSED' || a.state === 'TRIAL') && (a.reason === 'ACTIVE_PAID' || a.reason === 'ACTIVE_EVALUATION')) return 'ENTITLED';
  switch (a.reason) {
    case 'INACTIVE': return 'INACTIVE';
    case 'EXPIRED': return 'EXPIRED';
    case 'LICENSE_UNDEFINED': return 'NEVER_LICENSED';
    case 'MALFORMED_LICENSE': return 'MALFORMED';
    default: return 'UNAVAILABLE';
  }
}

export type MonitoringFlagId = 'collectionEnabled' | 'scheduleEnabled' | 'maxPointsPerHour' | FeatureSwitchName;
/** `REDUCE` = the change lowers optional activity (a switch turned off, a cap tightened); `ACTIVATE` = it starts or widens activity (a switch turned on, a cap loosened or removed). */
export type ChangeDirection = 'REDUCE' | 'ACTIVATE';
export type ChangeEffect = 'PRIVACY_REDUCING' | 'FREE_FLOOR_RESTORE' | 'PREMIUM_ACTIVATION';
export type LicenceRule = 'ANY_STATE' | 'ENTITLED_FRESH';
export interface PolicyRow { readonly flag: MonitoringFlagId; readonly direction: ChangeDirection; readonly effect: ChangeEffect; readonly licence: LicenceRule; readonly note: string }

const row = (flag: MonitoringFlagId, direction: ChangeDirection, effect: ChangeEffect, note: string): PolicyRow => ({ flag, direction, effect, licence: effect === 'PREMIUM_ACTIVATION' ? 'ENTITLED_FRESH' : 'ANY_STATE', note });
const FEATURES: readonly FeatureSwitchName[] = ['exceptionEvaluation', 'remediationVerification', 'briefingGeneration', 'reevaluation', 'campaignRecurrence'];

export const MONITORING_CONFIG_POLICY: readonly PolicyRow[] = Object.freeze([
  row('collectionEnabled', 'REDUCE', 'PRIVACY_REDUCING', 'Collection kill switch off: no collection runs at all.'),
  row('collectionEnabled', 'ACTIVATE', 'FREE_FLOOR_RESTORE', 'Re-enables the free manual collection floor; scheduled collection still needs its own opt-in.'),
  row('scheduleEnabled', 'REDUCE', 'PRIVACY_REDUCING', 'Withdraws the scheduled-collection opt-in: no scheduled Jira calls.'),
  row('scheduleEnabled', 'ACTIVATE', 'PREMIUM_ACTIVATION', 'Scheduled / continuous collection is a paid feature (COLLECT_SCHEDULED).'),
  row('maxPointsPerHour', 'REDUCE', 'PRIVACY_REDUCING', 'Introduces or lowers an hourly cap on collection work.'),
  row('maxPointsPerHour', 'ACTIVATE', 'PREMIUM_ACTIVATION', 'Raises or removes the cap: widens scheduled activity.'),
  ...FEATURES.flatMap((f) => [
    row(f, 'REDUCE', 'PRIVACY_REDUCING', 'Optional scheduled feature switched off.'),
    row(f, 'ACTIVATE', 'PREMIUM_ACTIVATION', 'Optional scheduled feature switched on.'),
  ]),
]);

/**
 * Mandatory safeguards: they are not part of the flags record and no request may name them. A request that does is refused with MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED, in every licence state. A test pins this
 * list to the essential pump steps (pumpStatus.ESSENTIAL_STEP_NAMES) so a new essential step cannot be omitted.
 */
export const MANDATORY_SAFEGUARDS: readonly string[] = Object.freeze([
  'A.reconcileDrafts', 'D.expireDueExceptions', 'H.reconcileRemediationHistory', 'R.sweepRetention', 'P.privacyMaintenance', 'P.backfillPriorityIndex',
  'auditTrail', 'evidenceIntegrity', 'authorisation', 'essentialMaintenance', 'retention', 'privacyMaintenance',
]);
export const isMandatorySafeguard = (name: string): boolean => MANDATORY_SAFEGUARDS.includes(name);

/** Resolver keys whose REDUCING behaviour this policy requires to stay available in every licence state (classified in licenceLapsePolicy.ts; the test pins that they are never NEW_PAID_WORK). */
export const MONITORING_OTHER_REDUCTIONS: readonly string[] = Object.freeze(['ft_setCollectionFlags_v1', 'ft_revokeRole_v1', 'ft_revokeException_v1']);

export type FlagDecision = { readonly allowed: true; readonly effect: ChangeEffect } | { readonly allowed: false; readonly code: 'PREMIUM_ACTIVATION_REQUIRES_ENTITLEMENT' | 'MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED' | 'UNKNOWN_FLAG'; readonly licence: LicenceStateClass };
export function decideFlagChange(flag: string, direction: ChangeDirection, licence: LicenceStateClass): FlagDecision {
  if (isMandatorySafeguard(flag)) return { allowed: false, code: 'MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED', licence };
  const r = MONITORING_CONFIG_POLICY.find((x) => x.flag === flag && x.direction === direction);
  if (!r) return { allowed: false, code: 'UNKNOWN_FLAG', licence };
  if (r.licence === 'ANY_STATE' || licence === 'ENTITLED') return { allowed: true, effect: r.effect };
  return { allowed: false, code: 'PREMIUM_ACTIVATION_REQUIRES_ENTITLEMENT', licence };
}

/** The changes a patch makes, as (flag, direction) pairs, derived from the stored record and the proposed record. Pure. */
export function changesBetween(cur: { collectionEnabled: boolean; scheduleEnabled: boolean; maxPointsPerHour: number | null }, curFeatures: Readonly<Record<FeatureSwitchName, boolean>>,
  next: { collectionEnabled: boolean; scheduleEnabled: boolean; maxPointsPerHour: number | null }, nextFeatures: Readonly<Record<FeatureSwitchName, boolean>>): Array<{ flag: MonitoringFlagId; direction: ChangeDirection }> {
  const out: Array<{ flag: MonitoringFlagId; direction: ChangeDirection }> = [];
  if (next.collectionEnabled !== cur.collectionEnabled) out.push({ flag: 'collectionEnabled', direction: next.collectionEnabled ? 'ACTIVATE' : 'REDUCE' });
  if (next.scheduleEnabled !== cur.scheduleEnabled) out.push({ flag: 'scheduleEnabled', direction: next.scheduleEnabled ? 'ACTIVATE' : 'REDUCE' });
  if (next.maxPointsPerHour !== cur.maxPointsPerHour) {
    const loosened = cur.maxPointsPerHour === null ? false : next.maxPointsPerHour === null || next.maxPointsPerHour > cur.maxPointsPerHour;
    out.push({ flag: 'maxPointsPerHour', direction: loosened ? 'ACTIVATE' : 'REDUCE' });
  }
  for (const f of FEATURES) if (nextFeatures[f] !== curFeatures[f]) out.push({ flag: f, direction: nextFeatures[f] ? 'ACTIVATE' : 'REDUCE' });
  return out;
}
