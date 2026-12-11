/**
 * Audit attribution binding (R76 C1.2 / C6.3). PURE: no I/O, no @forge import. The actor of an audit event is NEVER in the hashed body: it lives in an erasable link
 * `{eventId, actorRef, nonce, binding}`. The binding is a keyed MAC (injected `AttributionBinder`, HMAC under a per-installation secret) over
 * purpose | installation scope digest | eventId | entryHash | actorRef | nonce, so a party with storage write access but without the secret cannot
 *   - substitute another actorRef (re-attribute),  - move a link to another event (cross-record reuse),  - move a link to another installation,  - reuse a link for another purpose.
 * A link that does not verify is reported UNVERIFIED, never silently trusted. Erasure replaces the link by a non-identifying tombstone `{eventId, erased: true}`; links are written
 * create-only, so retries and reconciliation can never resurrect an erased identity. There is no per-subject key material: the binding key is the installation secret.
 */
import { timingSafeEqual } from 'node:crypto';
import { ACTOR_REF_PATTERN } from './actorRef';

export const ATTRIBUTION_PURPOSE = 'audit-actor-v1' as const;
export interface AttributionBinder { mac(message: string): string }
export interface AuditAttributionLink { readonly eventId: string; readonly actorRef: string; readonly nonce: string; readonly binding: string }
export interface AuditAttributionTombstone { readonly eventId: string; readonly erased: true }
export type AuditAttributionState = 'VERIFIED' | 'UNVERIFIED' | 'ERASED' | 'NONE';

const EVENT_ID = /^aud_[0-9a-f]{32}$/, HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/;
const message = (scopeDigest: string, eventId: string, entryHash: string, actorRef: string, nonce: string): string =>
  ['ft-audattr:v1', ATTRIBUTION_PURPOSE, scopeDigest, eventId, entryHash, actorRef, nonce].join('|');

export function bindAttribution(i: { scopeDigest: string; eventId: string; entryHash: string; actorRef: string; nonceHex: string }, binder: AttributionBinder): AuditAttributionLink | null {
  if (!HEX64.test(i.scopeDigest) || !EVENT_ID.test(i.eventId) || !HEX64.test(i.entryHash) || !ACTOR_REF_PATTERN.test(i.actorRef) || !HEX32.test(i.nonceHex)) return null;
  const binding = binder.mac(message(i.scopeDigest, i.eventId, i.entryHash, i.actorRef, i.nonceHex));
  return HEX64.test(binding) ? Object.freeze({ eventId: i.eventId, actorRef: i.actorRef, nonce: i.nonceHex, binding }) : null;
}

export function parseAttributionCell(v: unknown): AuditAttributionLink | AuditAttributionTombstone | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>; const keys = Object.keys(o).sort().join();
  if (keys === 'erased,eventId') return o.erased === true && typeof o.eventId === 'string' && EVENT_ID.test(o.eventId) ? { eventId: o.eventId, erased: true } : null;
  if (keys !== 'actorRef,binding,eventId,nonce') return null;
  return typeof o.eventId === 'string' && EVENT_ID.test(o.eventId) && typeof o.actorRef === 'string' && ACTOR_REF_PATTERN.test(o.actorRef) && typeof o.nonce === 'string' && HEX32.test(o.nonce) && typeof o.binding === 'string' && HEX64.test(o.binding)
    ? { eventId: o.eventId, actorRef: o.actorRef, nonce: o.nonce, binding: o.binding } : null;
}
export const isTombstone = (c: AuditAttributionLink | AuditAttributionTombstone): c is AuditAttributionTombstone => (c as AuditAttributionTombstone).erased === true;

/** State of the attribution of ONE event, given the stored cell (null = no cell), the event's entry hash and the verifier's own scope. */
export function verifyAttribution(cell: unknown | null, entry: { eventId: string; entryHash: string }, scopeDigest: string, binder: AttributionBinder): AuditAttributionState {
  if (cell === null || cell === undefined) return 'NONE';
  const c = parseAttributionCell(cell);
  if (c === null || c.eventId !== entry.eventId) return 'UNVERIFIED';
  if (isTombstone(c)) return 'ERASED';
  const want = Buffer.from(binder.mac(message(scopeDigest, entry.eventId, entry.entryHash, c.actorRef, c.nonce)), 'utf8'), have = Buffer.from(c.binding, 'utf8');
  return want.length === have.length && timingSafeEqual(want, have) ? 'VERIFIED' : 'UNVERIFIED';
}
