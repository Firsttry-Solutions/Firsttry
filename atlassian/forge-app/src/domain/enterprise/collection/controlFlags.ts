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

export interface FlagsRecord { readonly schemaVersion: 1; readonly version: number; readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean; readonly maxPointsPerHour: number | null }
export const DEFAULT_FLAGS: FlagsRecord = Object.freeze({ schemaVersion: 1 as const, version: 0, collectionEnabled: true, scheduleEnabled: false, maxPointsPerHour: null });
export const MIN_POINTS_PER_HOUR = 100;

const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['expectedVersion'],
  properties: { expectedVersion: { type: 'integer', minimum: 0 }, collectionEnabled: { type: 'boolean' }, scheduleEnabled: { type: 'boolean' }, maxPointsPerHour: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: MIN_POINTS_PER_HOUR, maximum: 1_000_000 }] } },
});

export type FlagChange = { readonly status: 'ACCEPTED'; readonly flags: FlagsRecord; readonly audit: AuditEvent } | { readonly status: 'REJECTED'; readonly errors: string[]; readonly audit: AuditEvent | null };

export function changeFlags(input: unknown, ctx: { current: FlagsRecord; sizeClass: SizeClassName; auth: AuthDecision; actor: ActorRef; nowMs: number }): FlagChange {
  const ev = (kind: string, outcome: AuditEvent['outcome'], reason: string | null): AuditEvent => ({
    eventId: `evt_${sha256Hex(`${kind}|${ctx.current.version}|${ctx.nowMs}|${outcome}|${reason ?? ''}`).slice(0, 32)}`, occurredAtUtc: new Date(ctx.nowMs).toISOString(), kind,
    actor: ctx.actor ?? NO_ACTOR, capability: 'CONFIGURE', outcome, subjectRef: 'collection-flags', evidenceContentHash: null, reasonCode: reason,
  });
  if (!ctx.auth || ctx.auth.allow !== true || ctx.auth.capability !== 'CONFIGURE') {
    const reason = ctx.auth && ctx.auth.allow === false ? (ctx.auth as { reason: string }).reason : 'NO_IDENTITY';
    return { status: 'REJECTED', errors: ['UNAUTHORISED'], audit: ev('FLAGS_CHANGE_DENIED', 'DENIED', reason) };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { status: 'REJECTED', errors: ['FLAGS_INVALID_SHAPE'], audit: null };
  const errors = check(input);
  if (errors.length > 0) return { status: 'REJECTED', errors, audit: null };
  const i = input as { expectedVersion: number; collectionEnabled?: boolean; scheduleEnabled?: boolean; maxPointsPerHour?: number | null };
  const bad: string[] = [];
  if (i.expectedVersion !== ctx.current.version) bad.push('VERSION_CONFLICT');
  if (i.maxPointsPerHour !== undefined && i.maxPointsPerHour !== null && i.maxPointsPerHour > SIZE_CLASS_POLICY[ctx.sizeClass].hourlyPointCap) bad.push('MAX_POINTS_ABOVE_CLASS_CAP');
  if (Object.keys(i).length === 1) bad.push('NO_CHANGE_REQUESTED');
  if (bad.length > 0) return { status: 'REJECTED', errors: bad.sort(), audit: ev('FLAGS_CHANGE_REJECTED', 'FAILED', bad.sort()[0]) };
  const next: FlagsRecord = Object.freeze({
    schemaVersion: 1 as const, version: ctx.current.version + 1,
    collectionEnabled: i.collectionEnabled ?? ctx.current.collectionEnabled, scheduleEnabled: i.scheduleEnabled ?? ctx.current.scheduleEnabled,
    maxPointsPerHour: i.maxPointsPerHour === undefined ? ctx.current.maxPointsPerHour : i.maxPointsPerHour,
  });
  const changed = ['collectionEnabled', 'scheduleEnabled', 'maxPointsPerHour'].filter(k => (next as unknown as Record<string, unknown>)[k] !== (ctx.current as unknown as Record<string, unknown>)[k]).join('+') || 'NONE';
  return { status: 'ACCEPTED', flags: next, audit: ev('FLAGS_CHANGED', 'ALLOWED', changed.toUpperCase()) };
}
