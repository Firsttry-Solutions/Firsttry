/**
 * R76 PRIV3 (C6.3 / C6.7): migration of the UNBOUND v1 remediation-history actor links (family ACTOR_LINK, key `<recordId>`, value {recordId, actorRef, nonce}) to the BOUND scheme. Pure.
 *
 *  A v1 link was integrity-protected only by the commitment inside the hashed event payload (`attributionCommitment` = sha256("ft-actcommit:v1:" + recordId + ":" + actorRef + ":" + nonce)). Somebody with storage write
 *  could therefore replace the link by another (actorRef, nonce) pair only if they could also find a pair matching the commitment, but could DETACH a link, copy it, or re-point the envelope actor, and nothing
 *  tied the link to the installation, the record's content hash or a purpose. A MIGRATED link is the standard bound link (attributionBinding.ts) stored under `<recordId>.hist`:
 *     { v:2, recordId, slotId:'hist', actorRef, nonce (the v1 nonce, so the payload commitment still verifies), purpose:'record-actor', mac }
 *     mac = HMAC-SHA256(subjectBindingKey, canonical{ domain, scope(installation), recordId, boundHash = the record's contentHash, purpose, slotId, actorRef, nonce })
 *  The v1 commitment inside the payload is NOT changed (the payload is hashed; changing it would be a transformation). verifyBoundAttribution checks BOTH: the v1 commitment matches the link, and the mac verifies.
 *  An old v1 link that has not been migrated is read as ATTRIBUTION_UNVERIFIED by readers: it can never be authority (dual-read). Erasure tombstones the bound link and destroys the subject key (attributionStore.ts).
 */
import { timingSafeEqual } from 'node:crypto';
import { macOf, validateStoredLink, type AttributionVerdict, type SlotCtx } from './attributionBinding';
import { commitmentOf as commitmentV1, validateActorLink, type ActorLink } from './actorLink';
import { ERASED_ACTOR_REF } from './roleAssignments';

export const ATTRIBUTION_BINDING_ID = 'attr-bind-v1' as const;
export const HIST_SLOT = 'hist' as const;
export const HIST_PURPOSE = 'record-actor' as const;
const HEX64 = /^[0-9a-f]{64}$/;

export const histCtx = (scopeDigest: string, recordId: string): SlotCtx => ({ scopeDigest, recordId, slotId: HIST_SLOT, purpose: HIST_PURPOSE });

/** Pure check of one v1 link against the record it claims: link self-consistent, names this record, the envelope actor, and the hashed commitment. Anything else: not migratable (never bound). */
export function v1LinkMatchesRecord(link: unknown, rec: { recordId: string; actor: { kind: string; ref?: string | null } }, payloadCommitment: string | null): { ok: true; link: ActorLink } | { ok: false; code: 'LINK_MALFORMED' | 'LINK_FOR_OTHER_RECORD' | 'ACTOR_MISMATCH' | 'RECORD_NOT_ATTRIBUTED' | 'COMMITMENT_MISMATCH' } {
  const l = validateActorLink(link); if (!l) return { ok: false, code: 'LINK_MALFORMED' };
  if (l.recordId !== rec.recordId) return { ok: false, code: 'LINK_FOR_OTHER_RECORD' };
  if (rec.actor.kind !== 'PSEUDONYM' || typeof rec.actor.ref !== 'string' || rec.actor.ref === ERASED_ACTOR_REF || payloadCommitment === null) return { ok: false, code: 'RECORD_NOT_ATTRIBUTED' };
  if (l.actorRef !== rec.actor.ref) return { ok: false, code: 'ACTOR_MISMATCH' };
  return commitmentV1(l) === payloadCommitment ? { ok: true, link: l } : { ok: false, code: 'COMMITMENT_MISMATCH' };
}

const v = (state: AttributionVerdict['state'], actorRef: string | null = null, reason: string | null = null): AttributionVerdict => Object.freeze({ state, actorRef, reason });
const eq = (a: string, b: string): boolean => a.length === b.length && HEX64.test(a) && HEX64.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/**
 * Verifies a migrated (bound) history link. `commitment` is the v1 commitment of the hashed payload. `stored` is the cell at `<recordId>.hist` (null = absent). A missing/unsealed/forged link, or a missing key, is
 * UNVERIFIED: the identity is returned ONLY for ATTRIBUTED.
 */
export function verifyBoundAttribution(c: SlotCtx, boundHash: string, commitment: string, stored: unknown, key: Uint8Array | null): AttributionVerdict {
  if (c.slotId !== HIST_SLOT || c.purpose !== HIST_PURPOSE || !HEX64.test(boundHash) || !HEX64.test(c.scopeDigest) || !HEX64.test(commitment)) return v('ATTRIBUTION_UNVERIFIED', null, 'INPUT_INVALID');
  if (stored === null || stored === undefined) return v('ATTRIBUTION_LINK_MISSING');
  const l = validateStoredLink(stored); if (l === null) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_MALFORMED');
  if ('erased' in l) return l.recordId === c.recordId && l.slotId === c.slotId ? v('ATTRIBUTION_ERASED', null, 'LINK_TOMBSTONE') : v('ATTRIBUTION_UNVERIFIED', null, 'TOMBSTONE_FOR_OTHER_SLOT');
  if (l.recordId !== c.recordId || l.slotId !== c.slotId) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_FOR_OTHER_RECORD_OR_SLOT');
  if (l.purpose !== c.purpose) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_FOR_OTHER_PURPOSE');
  if (l.actorRef === ERASED_ACTOR_REF) return v('ATTRIBUTION_ERASED', null, 'ERASED_REF');
  if (commitmentV1({ recordId: l.recordId, actorRef: l.actorRef, nonce: l.nonce }) !== commitment) return v('ATTRIBUTION_MISMATCH', null, 'COMMITMENT_DIFFERS');
  if (l.mac === null) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_NOT_SEALED');
  if (!(key instanceof Uint8Array) || key.length !== 32) return v('ATTRIBUTION_UNVERIFIED', null, 'BINDING_KEY_UNAVAILABLE');
  return eq(macOf(key, c, boundHash, l.actorRef, l.nonce), l.mac) ? v('ATTRIBUTED', l.actorRef) : v('ATTRIBUTION_UNVERIFIED', null, 'MAC_INVALID');
}

/** What a reader reports for a link that exists only in the v1 (unbound) form: the pseudonym is NOT returned and the state is never ATTRIBUTED. */
export const V1_LEGACY_VERDICT: AttributionVerdict = Object.freeze({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'LEGACY_LINK_NOT_MIGRATED' });

export type MigrationStatus = 'COMPLETE' | 'MIGRATION_PENDING';
export interface MigrationReport {
  readonly status: MigrationStatus;
  /** Always present for MIGRATION_PENDING; null only when COMPLETE. */
  readonly nextAction: 'RESUME_MIGRATION' | 'RESOLVE_SKIPPED_LINKS' | null;
  readonly examined: number; readonly migrated: number; readonly alreadyBound: number;
  /** v1 links that were not migrated (reason -> count). Their attribution stays UNVERIFIED. Never counted as success. */
  readonly skipped: Readonly<Record<string, number>>;
  /** v1 links of other record kinds: not in this migration class (counted, never blocking, never reported as migrated). */
  readonly outOfScope: number;
  readonly passComplete: boolean;
}
