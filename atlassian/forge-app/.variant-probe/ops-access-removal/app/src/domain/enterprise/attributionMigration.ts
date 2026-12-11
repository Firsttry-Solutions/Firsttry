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
import { commitmentOf as boundCommitmentOf, macOf, validateStoredLink, verifySlot, type AttributionVerdict, type SlotCtx } from './attributionBinding';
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

// ---- R77 C3: the DECISION family (decision records `dec_...`) ---------------------------------------------------------------------------------------
/**
 * Family choice (R77 C3): DECISION. One write path (decisions.ts putLinks), one record kind, one slot, no sibling coupling (approvals/exceptions/verifications are written through other services and are the next families).
 * LIMIT (stated): unlike remediation history, a decision record carries NO commitment in its hashed payload and its envelope `actor` is outside the content hash, so nothing can authenticate a v1 link BEFORE migration.
 * Migration is therefore a trust-on-migration assertion: the v1 link is accepted only when it is self-consistent, names this record, and agrees with the envelope actor; the bound link then protects it AFTER migration
 * (mac over installation, record, content hash, actor, nonce, purpose under the subject key). It does not prove that the v1 link was authentic before migration.
 */
export const ACT_SLOT = 'act' as const;
export const actCtx = (scopeDigest: string, recordId: string): SlotCtx => ({ scopeDigest, recordId, slotId: ACT_SLOT, purpose: HIST_PURPOSE });
export function v1RecordLinkMatches(link: unknown, rec: { recordId: string; actor: { kind: string; ref?: string | null } }): { ok: true; link: ActorLink } | { ok: false; code: 'LINK_MALFORMED' | 'LINK_FOR_OTHER_RECORD' | 'RECORD_NOT_ATTRIBUTED' | 'ACTOR_MISMATCH' } {
  const l = validateActorLink(link); if (!l) return { ok: false, code: 'LINK_MALFORMED' };
  if (l.recordId !== rec.recordId) return { ok: false, code: 'LINK_FOR_OTHER_RECORD' };
  if (rec.actor.kind !== 'PSEUDONYM' || typeof rec.actor.ref !== 'string' || rec.actor.ref === ERASED_ACTOR_REF) return { ok: false, code: 'RECORD_NOT_ATTRIBUTED' };
  return l.actorRef === rec.actor.ref ? { ok: true, link: l } : { ok: false, code: 'ACTOR_MISMATCH' };
}
/** Verifies a bound record-actor link (no payload commitment exists for this family: the mac is the proof). The identity is returned ONLY for ATTRIBUTED. */
export function verifyBoundRecordActor(c: SlotCtx, boundHash: string, stored: unknown, key: Uint8Array | null): AttributionVerdict {
  if (c.slotId !== ACT_SLOT || c.purpose !== HIST_PURPOSE) return Object.freeze({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'INPUT_INVALID' });
  const l = validateStoredLink(stored);
  const commitment = l !== null && !('erased' in l) ? boundCommitmentOf(c, l.actorRef, l.nonce) : '0'.repeat(64);
  return verifySlot(c, boundHash, commitment, stored, key);
}
/** What a reader reports for a decision record: the bound link when present (and agreeing with the envelope actor), a v1-only link as UNVERIFIED (never authority), nothing as LINK_MISSING. */
export function recordActorVerdict(c: SlotCtx, rec: { contentHash: string; actor: { kind: string; ref?: string | null } }, bound: unknown, v1Present: boolean, key: Uint8Array | null): AttributionVerdict {
  if (bound === null || bound === undefined) return v1Present ? V1_LEGACY_VERDICT : v('ATTRIBUTION_LINK_MISSING');
  const vd = verifyBoundRecordActor(c, rec.contentHash, bound, key);
  return vd.state === 'ATTRIBUTED' && (rec.actor.kind !== 'PSEUDONYM' || vd.actorRef !== rec.actor.ref) ? v('ATTRIBUTION_MISMATCH', null, 'ENVELOPE_ACTOR_DIFFERS') : vd;
}

// ---- R77 ATTR: what a migration IS, stated once ------------------------------------------------------------------------------------------------------
/**
 * A migrated link is SEALED TODAY: the mac covers the installation, the record, the content hash, the actor, the nonce and the purpose under the subject key, so the link cannot be detached, moved or re-pointed AFTER migration.
 * That is present-day protection of a mapping the installation already held. It is NOT evidence that the legacy v1 link was authentic when it was written (no record family except remediation history carries a commitment in its
 * hashed payload that could prove that). Every report, DTO and document that mentions migration carries this basis; none may say a migrated link proves who acted historically.
 */
export const SEALING_BASIS = 'PRESENT_DAY_SEALING_NOT_HISTORICAL_PROOF' as const;
export const SEALING_STATEMENT = 'Sealed at migration time: protects the link from now on. It does not prove that the legacy link was authentic when it was originally written.' as const;
