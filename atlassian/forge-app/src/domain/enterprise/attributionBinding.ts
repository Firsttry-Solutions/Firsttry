/**
 * Separable, bound attribution (R76F IDENT2, C4.2 / C6.3). Pure; the only effects are HMAC / SHA-256 over supplied key bytes.
 *
 *  A hashed payload (v2) holds only a COMMITMENT for a person slot:  commitment = sha256("ft-attr:v2:" + scope + ":" + anchorId + ":" + slotId + ":" + actorRef + ":" + nonce).
 *  The identity lives OUTSIDE the hash in an erasable LINK {recordId (anchor), slotId, actorRef, nonce, purpose, mac}. The nonce is derived from the per-subject binding key, so it cannot be recomputed once that key is gone.
 *  The link is BOUND: mac = HMAC-SHA256(subjectBindingKey, canonical{ domain, scope, recordId, boundHash, purpose, slotId, actorRef, nonce }).
 *    scope      = installation scope digest (a link of installation A never verifies in installation B, even under the same key bytes)
 *    recordId   = the record (or lineage root for immutable-core slots) the slot belongs to
 *    boundHash  = the content hash of the record, or of its immutable core when the slot is shared by every version of a lineage (campaign approvers)
 *    purpose    = what the attribution is for ('campaign-approver', 'item-assignee', ...): a link made for one purpose never verifies for another
 *  The binding key is held by the subject (secret store, one per pseudonym). Somebody with only storage write access cannot mint a valid mac for another person, cannot move a link to another record, purpose,
 *  slot or installation, and cannot replay an old link on a record whose bound hash differs. Failure => ATTRIBUTION_UNVERIFIED (never silently trusted; the identity is NOT returned).
 *  Erasure replaces the link by a TOMBSTONE (no identity) and deletes the subject's binding key: ATTRIBUTION_ERASED.
 *  Not proven: that a pseudonym is a particular human (docs/enterprise/IDENTITY_IN_HASHED_PAYLOADS.md), and a holder of BOTH storage write access AND the secret store could still forge.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson, sha256Hex } from './canonical';
import { ACTOR_REF_PATTERN } from './actorRef';
import { ERASED_ACTOR_REF } from './roleAssignments';

export const ATTRIBUTION_PURPOSES = ['campaign-approver', 'item-assignee', 'record-actor'] as const;
export type AttributionPurpose = typeof ATTRIBUTION_PURPOSES[number];
export const BIND_DOMAIN = 'ft.attribution-link.v1' as const;
export const COMMIT_DOMAIN = 'ft-attr:v2:' as const;
const HEX64 = /^[0-9a-f]{64}$/, NONCE = /^[0-9a-f]{32}$/, SLOT = /^[a-z][a-z0-9-]{0,23}$/, ANCHOR = /^[a-z]{2,4}_[0-9a-f]{32}$/;

export interface BoundLink { readonly v: 2; readonly recordId: string; readonly slotId: string; readonly actorRef: string; readonly nonce: string; readonly purpose: AttributionPurpose; readonly mac: string | null }
/** The identity-free marker left by an erasure (create-only slot: the link can never be recreated). */
export interface LinkTombstone { readonly v: 2; readonly recordId: string; readonly slotId: string; readonly erased: true }
export type StoredLink = BoundLink | LinkTombstone;

export const installationScopeDigest = (installationId: string): string => {
  if (typeof installationId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(installationId)) throw new Error('INSTALLATION_ID_INVALID');
  return sha256Hex(`ft-install:v1:${installationId}`);
};
/** Storage key part of a slot link: `<recordId>.<slotId>` (family ACTOR_LINK). */
export const slotLinkId = (recordId: string, slotId: string): string => { if (!ANCHOR.test(recordId) || !SLOT.test(slotId)) throw new Error('SLOT_LINK_INPUT_INVALID'); return `${recordId}.${slotId}`; };

export interface SlotCtx { readonly scopeDigest: string; readonly recordId: string; readonly slotId: string; readonly purpose: AttributionPurpose }
const ctxOk = (c: SlotCtx): boolean => !!c && HEX64.test(c.scopeDigest) && ANCHOR.test(c.recordId) && SLOT.test(c.slotId) && (ATTRIBUTION_PURPOSES as readonly string[]).includes(c.purpose);
const hmac = (key: Uint8Array, msg: string): string => createHmac('sha256', Buffer.from(key)).update(msg, 'utf8').digest('hex');
const keyOk = (k: unknown): k is Uint8Array => k instanceof Uint8Array && k.length === 32;

/** Deterministic nonce (so an interrupted create is repaired by a replay with the same commitment). Unrecomputable after the subject's key is destroyed. */
export function nonceFor(key: Uint8Array, c: SlotCtx): string {
  if (!keyOk(key) || !ctxOk(c)) throw new Error('ATTRIBUTION_INPUT_INVALID');
  return hmac(key, canonicalJson({ d: 'ft-attr-nonce:v1', scope: c.scopeDigest, recordId: c.recordId, slotId: c.slotId, purpose: c.purpose })).slice(0, 32);
}
export function commitmentOf(c: SlotCtx, actorRef: string, nonce: string): string {
  if (!ctxOk(c) || !ACTOR_REF_PATTERN.test(actorRef) || actorRef === ERASED_ACTOR_REF || !NONCE.test(nonce)) throw new Error('ATTRIBUTION_INPUT_INVALID');
  return sha256Hex(`${COMMIT_DOMAIN}${c.scopeDigest}:${c.purpose}:${c.recordId}:${c.slotId}:${actorRef}:${nonce}`);
}
const macMessage = (c: SlotCtx, boundHash: string, actorRef: string, nonce: string): string =>
  canonicalJson({ domain: BIND_DOMAIN, scope: c.scopeDigest, recordId: c.recordId, boundHash, purpose: c.purpose, slotId: c.slotId, actorRef, nonce });
export function macOf(key: Uint8Array, c: SlotCtx, boundHash: string, actorRef: string, nonce: string): string {
  if (!keyOk(key) || !ctxOk(c) || !HEX64.test(boundHash) || !ACTOR_REF_PATTERN.test(actorRef) || !NONCE.test(nonce)) throw new Error('ATTRIBUTION_INPUT_INVALID');
  return hmac(key, macMessage(c, boundHash, actorRef, nonce));
}
const eq = (a: string, b: string): boolean => a.length === b.length && HEX64.test(a) && HEX64.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/** A link BEFORE it is sealed (mac null): written first so a crash leaves a link a reconciler can seal; it is never trusted. */
export function buildLink(key: Uint8Array, c: SlotCtx, actorRef: string): { link: BoundLink; commitment: string } {
  const nonce = nonceFor(key, c); const commitment = commitmentOf(c, actorRef, nonce);
  return { link: Object.freeze({ v: 2, recordId: c.recordId, slotId: c.slotId, actorRef, nonce, purpose: c.purpose, mac: null }), commitment };
}
export const sealLink = (key: Uint8Array, c: SlotCtx, boundHash: string, l: BoundLink): BoundLink => Object.freeze({ ...l, mac: macOf(key, c, boundHash, l.actorRef, l.nonce) });

export function validateStoredLink(v: unknown): StoredLink | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>; const keys = Object.keys(o).sort().join(',');
  if (o.v !== 2 || typeof o.recordId !== 'string' || !ANCHOR.test(o.recordId) || typeof o.slotId !== 'string' || !SLOT.test(o.slotId)) return null;
  if (keys === 'erased,recordId,slotId,v') return o.erased === true ? (o as unknown as LinkTombstone) : null;
  if (keys !== 'actorRef,mac,nonce,purpose,recordId,slotId,v') return null;
  if (typeof o.actorRef !== 'string' || !ACTOR_REF_PATTERN.test(o.actorRef) || typeof o.nonce !== 'string' || !NONCE.test(o.nonce)
    || !(ATTRIBUTION_PURPOSES as readonly string[]).includes(o.purpose as string) || !(o.mac === null || (typeof o.mac === 'string' && HEX64.test(o.mac)))) return null;
  return o as unknown as BoundLink;
}
export const tombstoneOf = (recordId: string, slotId: string): LinkTombstone => Object.freeze({ v: 2, recordId, slotId, erased: true });

export type AttributionState = 'ATTRIBUTED' | 'ATTRIBUTION_ERASED' | 'ATTRIBUTION_LINK_MISSING' | 'ATTRIBUTION_MISMATCH' | 'ATTRIBUTION_UNVERIFIED';
export interface AttributionVerdict { readonly state: AttributionState; /** present ONLY when state is ATTRIBUTED */ readonly actorRef: string | null; readonly reason: string | null }
const v = (state: AttributionState, actorRef: string | null = null, reason: string | null = null): AttributionVerdict => Object.freeze({ state, actorRef, reason });

/**
 * Verifies one slot. `commitment` is the value in the hashed payload (null = the slot was erased by a transformation: no identity can ever be attributed). `key` is the subject's binding key (null when unavailable
 * or destroyed). Order matters: a missing key with a present link is UNVERIFIED, never trusted.
 */
export function verifySlot(c: SlotCtx, boundHash: string, commitment: string | null, stored: unknown, key: Uint8Array | null): AttributionVerdict {
  if (!ctxOk(c) || !HEX64.test(boundHash)) return v('ATTRIBUTION_UNVERIFIED', null, 'INPUT_INVALID');
  if (commitment === null) return v('ATTRIBUTION_ERASED', null, 'SLOT_TRANSFORMED');
  const l = stored === null || stored === undefined ? null : validateStoredLink(stored);
  if (stored === null || stored === undefined) return v('ATTRIBUTION_LINK_MISSING');
  if (l === null) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_MALFORMED');
  if ('erased' in l) return l.recordId === c.recordId && l.slotId === c.slotId ? v('ATTRIBUTION_ERASED', null, 'LINK_TOMBSTONE') : v('ATTRIBUTION_UNVERIFIED', null, 'TOMBSTONE_FOR_OTHER_SLOT');
  if (l.recordId !== c.recordId || l.slotId !== c.slotId) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_FOR_OTHER_RECORD_OR_SLOT');
  if (l.purpose !== c.purpose) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_FOR_OTHER_PURPOSE');
  if (l.actorRef === ERASED_ACTOR_REF) return v('ATTRIBUTION_ERASED', null, 'ERASED_REF');
  let expected: string; try { expected = commitmentOf(c, l.actorRef, l.nonce); } catch { return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_MALFORMED'); }
  if (expected !== commitment) return v('ATTRIBUTION_MISMATCH', null, 'COMMITMENT_DIFFERS');
  if (l.mac === null) return v('ATTRIBUTION_UNVERIFIED', null, 'LINK_NOT_SEALED');
  if (!keyOk(key)) return v('ATTRIBUTION_UNVERIFIED', null, 'BINDING_KEY_UNAVAILABLE');
  return eq(macOf(key, c, boundHash, l.actorRef, l.nonce), l.mac) ? v('ATTRIBUTED', l.actorRef) : v('ATTRIBUTION_UNVERIFIED', null, 'MAC_INVALID');
}

/**
 * R77 FUTUREINT: erasure-safe lookup token of one person within one campaign: HMAC(subjectBindingKey, scope, campaign). Not derivable without the subject's binding key, so destroying the key
 * (erasure) leaves only unlinkable tokens; it names nobody and carries no pseudonym. Used by the campaign contributor index (bounded sign-off separation check).
 */
export function campaignContributorToken(key: Uint8Array, scopeDigest: string, campaignId: string): string {
  if (!keyOk(key) || !HEX64.test(scopeDigest) || !/^cmp_[0-9a-f]{32}$/.test(campaignId)) throw new Error('ATTRIBUTION_INPUT_INVALID');
  return hmac(key, canonicalJson({ d: 'ft-campaign-contributor:v1', scope: scopeDigest, campaignId })).slice(0, 32);
}
