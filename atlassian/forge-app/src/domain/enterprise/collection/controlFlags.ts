/**
 * Kill-switch flags (SCALE AC9, contract C2 `setCollectionEnabled` / `setScheduleEnabled` / `setMaxPointsPerHour`): stored flags read at the start of every invocation
 * and before every batch. Changing one is an administrator action: a server-side ALLOW for CONFIGURE, a version compare-and-set, strict validation, and an AuditEvent
 * for every accepted or refused change. The flags are control data (booleans and one integer), never evidence. A missing record means the safe defaults:
 * collection enabled (the free manual floor works without any setup), scheduled collection DISABLED (opt-in), no administrator cap below the class cap.
 */
import { compileStrict, sha256Hex } from '../canonical';
import { NO_ACTOR, type ActorRef } from '../actorRef';
import type { AuditEvent, AuthDecision } from '../sharedContracts';
import { SIZE_CLASS_POLICY, type SizeClassName } from './policy';
import { changesBetween, decideFlagChange, isMandatorySafeguard, licenceStateClassOf } from './monitoringConfigPolicy';

/**
 * R76 per-feature monitoring switches (administrator-controlled, same versioned record, same audit). They govern the OPTIONAL scheduled features that run AFTER the master opt-in `scheduleEnabled` (scheduled
 * Jira collection): a switch has no effect while the master opt-in is off (nothing optional runs for an installation that never opted in). A stored record WITHOUT `features` means every switch ON, so an
 * installation that opted in before the switches existed keeps its behaviour; essential maintenance (retention, recovery, integrity of existing evidence) is NOT switchable.
 */
export const FEATURE_SWITCHES = Object.freeze(['exceptionEvaluation', 'remediationVerification', 'briefingGeneration', 'reevaluation', 'campaignRecurrence'] as const);
export type FeatureSwitchName = typeof FEATURE_SWITCHES[number];
export type FeatureSwitches = Readonly<Record<FeatureSwitchName, boolean>>;
export const DEFAULT_FEATURES: FeatureSwitches = Object.freeze({ exceptionEvaluation: true, remediationVerification: true, briefingGeneration: true, reevaluation: true, campaignRecurrence: true });
export interface FlagsRecord { readonly schemaVersion: 1; readonly version: number; readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean; readonly maxPointsPerHour: number | null; readonly features?: FeatureSwitches }
/** Effective switches of a stored record (absent = all on). */
export const featuresOf = (f: Pick<FlagsRecord, 'features'>): FeatureSwitches => f.features ?? DEFAULT_FEATURES;
export const DEFAULT_FLAGS: FlagsRecord = Object.freeze({ schemaVersion: 1 as const, version: 0, collectionEnabled: true, scheduleEnabled: false, maxPointsPerHour: null });
export const MIN_POINTS_PER_HOUR = 100;

const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['expectedVersion'],
  properties: { expectedVersion: { type: 'integer', minimum: 0 }, collectionEnabled: { type: 'boolean' }, scheduleEnabled: { type: 'boolean' }, maxPointsPerHour: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: MIN_POINTS_PER_HOUR, maximum: 1_000_000 }] },
    features: { type: 'object', additionalProperties: false, minProperties: 1, properties: Object.fromEntries(FEATURE_SWITCHES.map((k) => [k, { type: 'boolean' }])) } },
});

export type FlagChange = { readonly status: 'ACCEPTED'; readonly flags: FlagsRecord; readonly audit: AuditEvent } | { readonly status: 'REJECTED'; readonly errors: string[]; readonly audit: AuditEvent | null };

export function changeFlags(input: unknown, ctx: { current: FlagsRecord; sizeClass: SizeClassName; auth: AuthDecision; actor: ActorRef; nowMs: number;
  /** R76f: the entitlement assessment (`{ state, reason }`) of the invocation. ABSENT = unavailable: reductions still apply, premium activation is refused (monitoringConfigPolicy.ts). */ licence?: { readonly state: string; readonly reason: string } | null }): FlagChange {
  const ev = (kind: string, outcome: AuditEvent['outcome'], reason: string | null): AuditEvent => ({
    eventId: `evt_${sha256Hex(`${kind}|${ctx.current.version}|${ctx.nowMs}|${outcome}|${reason ?? ''}`).slice(0, 32)}`, occurredAtUtc: new Date(ctx.nowMs).toISOString(), kind,
    actor: ctx.actor ?? NO_ACTOR, capability: 'CONFIGURE', outcome, subjectRef: 'collection-flags', evidenceContentHash: null, reasonCode: reason,
  });
  if (!ctx.auth || ctx.auth.allow !== true || ctx.auth.capability !== 'CONFIGURE') {
    const reason = ctx.auth && ctx.auth.allow === false ? (ctx.auth as { reason: string }).reason : 'NO_IDENTITY';
    return { status: 'REJECTED', errors: ['UNAUTHORISED'], audit: ev('FLAGS_CHANGE_DENIED', 'DENIED', reason) };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { status: 'REJECTED', errors: ['FLAGS_INVALID_SHAPE'], audit: null };
  // R76f: a request that names a mandatory safeguard (essential maintenance, audit trail, evidence integrity ...) is refused in EVERY licence state, before anything else is read, and the refusal is audited.
  const named = [...Object.keys(input), ...(((input as { features?: unknown }).features && typeof (input as { features?: unknown }).features === 'object') ? Object.keys((input as { features: object }).features) : [])].filter(isMandatorySafeguard);
  if (named.length > 0) return { status: 'REJECTED', errors: ['MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED'], audit: ev('FLAGS_CHANGE_DENIED', 'DENIED', 'MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED') };
  const errors = check(input);
  if (errors.length > 0) return { status: 'REJECTED', errors, audit: null };
  const i = input as { expectedVersion: number; collectionEnabled?: boolean; scheduleEnabled?: boolean; maxPointsPerHour?: number | null; features?: Partial<Record<FeatureSwitchName, boolean>> };
  const bad: string[] = [];
  if (i.expectedVersion !== ctx.current.version) bad.push('VERSION_CONFLICT');
  if (i.maxPointsPerHour !== undefined && i.maxPointsPerHour !== null && i.maxPointsPerHour > SIZE_CLASS_POLICY[ctx.sizeClass].hourlyPointCap) bad.push('MAX_POINTS_ABOVE_CLASS_CAP');
  if (Object.keys(i).length === 1) bad.push('NO_CHANGE_REQUESTED');
  if (bad.length > 0) return { status: 'REJECTED', errors: bad.sort(), audit: ev('FLAGS_CHANGE_REJECTED', 'FAILED', bad.sort()[0]) };
  const curFeatures = featuresOf(ctx.current);
  const nextFeatures: FeatureSwitches = Object.freeze({ ...curFeatures, ...(i.features ?? {}) });
  const featuresChanged = FEATURE_SWITCHES.filter((k) => nextFeatures[k] !== curFeatures[k]);
  const next: FlagsRecord = Object.freeze({
    schemaVersion: 1 as const, version: ctx.current.version + 1,
    collectionEnabled: i.collectionEnabled ?? ctx.current.collectionEnabled, scheduleEnabled: i.scheduleEnabled ?? ctx.current.scheduleEnabled,
    maxPointsPerHour: i.maxPointsPerHour === undefined ? ctx.current.maxPointsPerHour : i.maxPointsPerHour,
    ...(ctx.current.features !== undefined || featuresChanged.length > 0 ? { features: nextFeatures } : {}),
  });
  // R76f: every changed flag is decided by the typed policy table. A REDUCING change is allowed in any licence state; a PREMIUM ACTIVATION needs a valid, fresh entitlement. The request is atomic: one denied part refuses all.
  const licenceClass = licenceStateClassOf(ctx.licence);
  const denied = changesBetween(ctx.current, curFeatures, next, nextFeatures).map((c) => ({ c, d: decideFlagChange(c.flag, c.direction, licenceClass) })).filter((x) => !x.d.allowed);
  if (denied.length > 0) { const code = (denied[0].d as { code: string }).code; return { status: 'REJECTED', errors: [code], audit: ev('FLAGS_CHANGE_DENIED', 'DENIED', `${code}:${licenceClass}`.slice(0, 80)) }; }
  const changed = [...['collectionEnabled', 'scheduleEnabled', 'maxPointsPerHour'].filter(k => (next as unknown as Record<string, unknown>)[k] !== (ctx.current as unknown as Record<string, unknown>)[k]), ...featuresChanged.map((k) => `FEATURE_${k}`)].join('+') || 'NONE';
  return { status: 'ACCEPTED', flags: next, audit: ev('FLAGS_CHANGED', 'ALLOWED', changed.toUpperCase()) };
}
