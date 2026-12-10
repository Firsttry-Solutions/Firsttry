/**
 * HISTORICAL-RECOVERY workflow (R77, owner decision 2): a SEPARATELY controlled path for older, legitimate backups. DOMAIN CONTRACT ONLY: pure, no I/O, no clock (`nowMs` is supplied), no write.
 * It is NOT the normal restore (C9). C9 refuses any snapshot older than the 7-day hard cap with `SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY` whatever the configured maximum age, so this path cannot be reached by
 * raising the maximum age; and nothing in configRestore.ts imports this module (a test pins both). The snapshot maximum age (24 h default) is not backup retention: this path is bounded only by the authorised
 * raw-evidence retention ceiling (90 days), because a snapshot is raw evidence and cannot be kept longer.
 * WHAT THE WORKFLOW REQUIRES (every one is a refusal when missing):
 *   1. its own flag `ENTERPRISE_HISTORICAL_RECOVERY` (default OFF, exact 'true'), independent of the C9 flag;
 *   2. the SAME provenance as a normal restore: valid signature, trusted fingerprint, key in standing for the snapshot time, tenant/application/environment binding, digest as planned, COMPLETE coverage, payloads
 *      re-hashed (the verifier is the production check list with ONLY the age check replaced and the later-revoked-key refusal relaxed (a key revoked after the snapshot time is acceptable here, and only here, because this path needs a fresh independent approval) by the 90-day ceiling);
 *   3. a CONFLICT ASSESSMENT of the snapshot against the live configuration: every object must be ABSENT_LIVE (can be re-created) or MATCH (already present); any CONFLICT, UNREADABLE or missing live read blocks.
 *      The assessment is hashed (`assessmentDigest`) over the snapshot digest, tenant scope and per-object status;
 *   4. a FRESH, INDEPENDENT approval made for THIS recovery only: purpose HISTORICAL_RECOVERY, by a different administrator than the requester, bound to the snapshot id, snapshot digest and assessment digest,
 *      made no earlier than the request, not in the future and not older than the approval TTL (default 1 hour, 5 minutes to 24 hours). An approval of a normal plan, or of an earlier assessment, never satisfies it;
 *   5. VERIFICATION after the recovery: `verifyHistoricalRecoveryOutcome` compares a read-back of every restored object with the sealed digest; anything else is not "recovered".
 * NOT implemented (stated, not hidden): there is NO executor. The output is an authorisation RECORD (`AUTHORISED_PLAN`, `executable: false`); no Jira write exists on this path, the write scopes are absent from the manifest
 * and the capability stays BLOCKED_BY_PERMISSION_DECISION. Wiring an executor would be a separate, owner-approved change reusing the governed engine.
 */
import { isSameActor, type ActorRef } from '../actorRef';
import { canonicalJson, parseUtcIso, sha256Hex } from '../canonical';
import { scopeDigestOf } from '../auditEvent';
import {
  SNAPSHOT_CHECKS, makeKeyStandingCheck, SNAPSHOT_MAX_AGE_CEILING_MS, buildSnapshotVerifier, validateSnapshotPolicy, verifyPayloads,
  type Check, type ProvenanceRefusal, type SnapshotPolicy, type SnapshotRecord, type SnapshotRequirement, type SnapshotStorePort,
} from './snapshotProvenance';

export const HISTORICAL_RECOVERY_FLAG = 'ENTERPRISE_HISTORICAL_RECOVERY' as const;
export const HISTORICAL_APPROVAL_PURPOSE = 'HISTORICAL_RECOVERY' as const;
export const HISTORICAL_APPROVAL_TTL_DEFAULT_MS = 3_600_000; export const HISTORICAL_APPROVAL_TTL_MIN_MS = 300_000; export const HISTORICAL_APPROVAL_TTL_MAX_MS = 86_400_000;
export const HISTORICAL_VERIFICATION_REQUIREMENTS = Object.freeze(['READ_BACK_EVERY_RESTORED_OBJECT', 'READ_BACK_DIGEST_EQUALS_SEALED_DIGEST', 'NO_PERSON_DATA_IN_READ_BACK', 'ONE_AUDIT_EVENT_PER_OBJECT'] as const);
export const HISTORICAL_RECOVERY_NOTE = 'Authorisation record only: no executor exists on this branch, no Jira write is possible, write scopes are not held. Recovery is not complete until the read-back verification passes.' as const;

export type LiveState = string | null | 'UNREADABLE';
export type AssessmentStatus = 'MATCH' | 'ABSENT_LIVE' | 'CONFLICT' | 'UNREADABLE';
export interface AssessmentLine { readonly ref: string; readonly status: AssessmentStatus }
export interface HistoricalApproval { readonly purpose: typeof HISTORICAL_APPROVAL_PURPOSE; readonly approvedBy: ActorRef; readonly approvedAtUtc: string; readonly snapshotId: string; readonly snapshotDigest: string; readonly assessmentDigest: string }
export interface HistoricalRequest { readonly requestedBy: ActorRef; readonly requestedAtUtc: string; readonly snapshotId: string; readonly snapshotDigest: string }
export interface HistoricalInput {
  readonly enabled: boolean; readonly record: unknown; readonly tenantId: string; readonly nowMs: number; readonly policy: SnapshotPolicy; readonly requirements: readonly SnapshotRequirement[];
  /** descriptor digest of the LIVE object per required ref (read-only reads by the caller), null when absent, 'UNREADABLE' on a failed or forbidden read */
  readonly live: Readonly<Record<string, LiveState>>; readonly request: HistoricalRequest; readonly approval: HistoricalApproval | null; readonly approvalTtlMs?: number;
}
export type HistoricalDecision =
  | { readonly ok: true; readonly decision: 'AWAITING_APPROVAL'; readonly assessmentDigest: string; readonly assessment: readonly AssessmentLine[]; readonly executable: false }
  | { readonly ok: true; readonly decision: 'AUTHORISED_PLAN'; readonly authorisationDigest: string; readonly assessmentDigest: string; readonly toRecreate: readonly SnapshotRequirement['objects'][number][]; readonly alreadyPresent: readonly string[]; readonly verification: readonly string[]; readonly executable: false; readonly note: typeof HISTORICAL_RECOVERY_NOTE }
  | ProvenanceRefusal;
const refuse = (code: string, detail?: string): ProvenanceRefusal => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

/** The restore check list with ONLY the age check replaced and the later-revoked-key refusal relaxed (a key revoked after the snapshot time is acceptable here, and only here, because this path needs a fresh independent approval): the age ceiling is the 90-day raw-evidence retention class, never the normal path's maximum age or hard cap. */
export const CHECK_HISTORICAL_AGE: Check = { id: 'MAX_AGE', run: (c) => ((c.i.nowMs - (parseUtcIso(c.rec!.collectedAtUtc) as number)) > SNAPSHOT_MAX_AGE_CEILING_MS ? refuse('SNAPSHOT_BEYOND_RETENTION_CEILING') : null) };
export const HISTORICAL_CHECKS: readonly Check[] = Object.freeze(SNAPSHOT_CHECKS.map((c) => (c.id === 'MAX_AGE' ? CHECK_HISTORICAL_AGE : c.id === 'KEY_STANDING' ? makeKeyStandingCheck(true) : c)));
export const verifyHistoricalProvenance = buildSnapshotVerifier(HISTORICAL_CHECKS);

export const assessAgainstLive = (reqs: readonly SnapshotRequirement[], live: Readonly<Record<string, LiveState>>): AssessmentLine[] =>
  reqs.flatMap((q) => q.objects.map((o): AssessmentLine => { const lv = live[o.ref]; return { ref: o.ref, status: lv === undefined || lv === 'UNREADABLE' ? 'UNREADABLE' : lv === null ? 'ABSENT_LIVE' : lv === o.descriptorDigest ? 'MATCH' : 'CONFLICT' }; })).sort((a, b) => (a.ref < b.ref ? -1 : 1));
export const assessmentDigestOf = (tenantScope: string, snapshotDigest: string, lines: readonly AssessmentLine[]): string => sha256Hex(`ft-historical-assessment:v1\n${tenantScope}\n${snapshotDigest}\n${canonicalJson(lines)}`);
const ttlOf = (i: HistoricalInput): number | null => { const t = i.approvalTtlMs === undefined ? HISTORICAL_APPROVAL_TTL_DEFAULT_MS : i.approvalTtlMs; return Number.isSafeInteger(t) && t >= HISTORICAL_APPROVAL_TTL_MIN_MS && t <= HISTORICAL_APPROVAL_TTL_MAX_MS ? t : null; };

export function evaluateHistoricalRecovery(i: HistoricalInput): HistoricalDecision {
  if (i.enabled !== true) return refuse('HISTORICAL_RECOVERY_DISABLED');
  if (validateSnapshotPolicy(i.policy) === null) return refuse('SNAPSHOT_POLICY_INVALID');
  const ttl = ttlOf(i); if (ttl === null) return refuse('HISTORICAL_APPROVAL_TTL_INVALID');
  if (i.request.requestedBy.kind !== 'PSEUDONYM') return refuse('HISTORICAL_REQUESTER_UNATTRIBUTED');
  const v = verifyHistoricalProvenance({ record: i.record, tenantId: i.tenantId, snapshotId: i.request.snapshotId, snapshotDigest: i.request.snapshotDigest, nowMs: i.nowMs, policy: i.policy, requirements: i.requirements });
  if ('code' in v) return v;
  const lines = assessAgainstLive(i.requirements, i.live); const bad = lines.find((l) => l.status === 'CONFLICT' || l.status === 'UNREADABLE'); if (bad) return refuse(bad.status === 'CONFLICT' ? 'HISTORICAL_CONFLICT' : 'HISTORICAL_LIVE_STATE_UNKNOWN', bad.ref);
  const assessmentDigest = assessmentDigestOf(scopeDigestOf(i.tenantId), v.evidence.digest, lines);
  const a = i.approval; if (a === null) return { ok: true, decision: 'AWAITING_APPROVAL', assessmentDigest, assessment: lines, executable: false };
  if (a.purpose !== HISTORICAL_APPROVAL_PURPOSE) return refuse('HISTORICAL_APPROVAL_WRONG_PURPOSE');
  if (a.approvedBy.kind !== 'PSEUDONYM' || isSameActor(a.approvedBy, i.request.requestedBy)) return refuse('HISTORICAL_APPROVAL_NOT_INDEPENDENT');
  if (a.snapshotId !== v.evidence.snapshotId || a.snapshotDigest !== v.evidence.digest) return refuse('HISTORICAL_APPROVAL_NOT_FOR_THIS_SNAPSHOT');
  if (a.assessmentDigest !== assessmentDigest) return refuse('HISTORICAL_APPROVAL_STALE_ASSESSMENT');
  const at = parseUtcIso(a.approvedAtUtc), rq = parseUtcIso(i.request.requestedAtUtc); if (at === null || rq === null) return refuse('HISTORICAL_APPROVAL_TIME_INVALID');
  if (at < rq || at > i.nowMs) return refuse('HISTORICAL_APPROVAL_TIME_INVALID', at < rq ? 'BEFORE_REQUEST' : 'IN_FUTURE');
  if (i.nowMs - at > ttl) return refuse('HISTORICAL_APPROVAL_EXPIRED');
  const toRecreate = i.requirements.flatMap((q) => q.objects).filter((o) => lines.find((l) => l.ref === o.ref)!.status === 'ABSENT_LIVE'); const alreadyPresent = lines.filter((l) => l.status === 'MATCH').map((l) => l.ref);
  const authorisationDigest = sha256Hex(`ft-historical-authorisation:v1\n${assessmentDigest}\n${a.approvedBy.ref}\n${a.approvedAtUtc}\n${canonicalJson(toRecreate.map((o) => o.ref))}`);
  return { ok: true, decision: 'AUTHORISED_PLAN', authorisationDigest, assessmentDigest, toRecreate, alreadyPresent, verification: HISTORICAL_VERIFICATION_REQUIREMENTS, executable: false, note: HISTORICAL_RECOVERY_NOTE };
}

/** Payload check for a historical recovery: the same re-hash as the normal path (a digest-only record is not a backup). */
export async function verifyHistoricalPayloads(store: SnapshotStorePort, tenantId: string, rec: SnapshotRecord, requirements: readonly SnapshotRequirement[]): Promise<ProvenanceRefusal | null> { return verifyPayloads(store, tenantId, rec, requirements); }

/** Outcome verification: every object that was to be re-created must read back with exactly the sealed digest. Anything unread, absent or different means NOT recovered. */
export function verifyHistoricalRecoveryOutcome(toRecreate: readonly { ref: string; descriptorDigest: string }[], readBack: Readonly<Record<string, LiveState>>): { verified: boolean; failures: readonly { ref: string; reason: 'NOT_READ_BACK' | 'STILL_ABSENT' | 'DIGEST_DIFFERS' }[] } {
  type Reason = 'NOT_READ_BACK' | 'STILL_ABSENT' | 'DIGEST_DIFFERS'; const failures: { ref: string; reason: Reason }[] = [];
  for (const o of toRecreate) { const r = readBack[o.ref]; if (r === undefined || r === 'UNREADABLE') failures.push({ ref: o.ref, reason: 'NOT_READ_BACK' }); else if (r === null) failures.push({ ref: o.ref, reason: 'STILL_ABSENT' }); else if (r !== o.descriptorDigest) failures.push({ ref: o.ref, reason: 'DIGEST_DIFFERS' }); }
  return { verified: failures.length === 0 && toRecreate.length > 0, failures };
}
