/**
 * Attribution infrastructure (R76F IDENT2, C6.3): the per-subject BINDING KEY store (secret storage, same SecretPort pattern as the actor secret) and the SLOT LINK store (family ACTOR_LINK, key `<recordId>.<slotId>`).
 *
 * Binding key of a subject = HKDF-SHA-256(ikm = root secret `bindsec:r:1`, salt = a per-subject random salt at `bindsec:s:<selector>`, info = "ft-bind:v1:" + actorRef). Erasing a subject DELETES the salt (that subject's key
 * is then unrecoverable although the root remains for others); delete-all deletes the root. Nothing here returns key material except to the in-process verifier; no key is logged or put in an error.
 * Link writes: create-only put (a replay is EXISTS), seal (adds the mac, only to the SAME unsealed link), tombstone (replaces any link by an identity-free marker; a tombstone is never overwritten by a link).
 */
import { hkdfSync } from 'node:crypto';
import { sha256Hex } from '../../domain/enterprise/canonical';
import { SECRET_KEY_PREFIXES } from '../../domain/enterprise/deletionCoverage';
import { actorLinkKey, KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { slotLinkId, tombstoneOf, validateStoredLink, type BoundLink, type StoredLink } from '../../domain/enterprise/attributionBinding';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { AttributionPort } from '../../domain/enterprise/campaigns/attributionView';
import { ACTOR_REF_PATTERN } from '../../domain/enterprise/actorRef';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';

export const BINDING_ROOT_KEY = `${SECRET_KEY_PREFIXES.BINDING_ROOT}1`;   // generation 1 = the root
export const BINDING_SALT_PREFIX = 'ft:gov:v1:bindsec:s:';
const HEX64 = /^[0-9a-f]{64}$/;
export const subjectSelector = (actorRef: string): string => { if (!ACTOR_REF_PATTERN.test(actorRef)) throw new Error('ACTOR_REF_INVALID'); return sha256Hex(`ft-bindsel:v1:${actorRef}`).slice(0, 32); };
const saltKey = (actorRef: string): string => `${BINDING_SALT_PREFIX}${subjectSelector(actorRef)}`;

export interface BindingKeyStore {
  /** The subject's key, or null when the root or the subject salt is absent / unreadable. Never creates. */
  get(actorRef: string): Promise<Uint8Array | null>;
  /** Loads or creates (create-only) the root and the subject salt. Throws BINDING_KEY_UNAVAILABLE. */
  getOrCreate(actorRef: string): Promise<Uint8Array>;
  /** Deletes the subject salt and reads it back; false = still present. */
  destroy(actorRef: string): Promise<boolean>;
  /** Deletes the root (delete-all / erase ALL). */
  destroyRoot(): Promise<boolean>;
}
export function createBindingKeyStore(port: SecretPort, random: RandomPort): BindingKeyStore {
  const fresh = (): string => { const b = random.bytes(32); if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error('BINDING_KEY_UNAVAILABLE'); return Buffer.from(b).toString('hex'); };
  const derive = (root: string, salt: string, actorRef: string): Uint8Array => new Uint8Array(hkdfSync('sha256', Buffer.from(root, 'hex'), Buffer.from(salt, 'hex'), Buffer.from(`ft-bind:v1:${actorRef}`, 'utf8'), 32));
  const readHex = async (k: string): Promise<string | null> => { const v = await port.get(k); if (v === undefined || v === null) return null; if (typeof v !== 'string' || !HEX64.test(v)) throw new Error('BINDING_KEY_UNAVAILABLE'); return v; };
  const ensure = async (k: string): Promise<string> => { let v = await readHex(k); if (v === null) { const f = fresh(); v = (await port.createOnly(k, f)) ? f : await readHex(k); } if (v === null) throw new Error('BINDING_KEY_UNAVAILABLE'); return v; };
  return {
    async get(actorRef) { try { const r = await readHex(BINDING_ROOT_KEY); const s = r === null ? null : await readHex(saltKey(actorRef)); return r === null || s === null ? null : derive(r, s, actorRef); } catch { return null; } },
    async getOrCreate(actorRef) { try { const r = await ensure(BINDING_ROOT_KEY); const s = await ensure(saltKey(actorRef)); return derive(r, s, actorRef); } catch { throw new Error('BINDING_KEY_UNAVAILABLE'); } },
    async destroy(actorRef) { await port.delete(saltKey(actorRef)); const v = await port.get(saltKey(actorRef)); return v === undefined || v === null; },
    async destroyRoot() { await port.delete(BINDING_ROOT_KEY); const v = await port.get(BINDING_ROOT_KEY); return v === undefined || v === null; },
  };
}

export interface SlotLinkStore {
  put(link: BoundLink): Promise<'CREATED' | 'EXISTS'>;
  /** The stored cell as validated (link or tombstone), null = absent, 'UNREADABLE' = present but malformed. */
  get(recordId: string, slotId: string): Promise<StoredLink | null | 'UNREADABLE'>;
  /** Writes the sealed link only over the identical UNSEALED link (same recordId, slot, actor, nonce, purpose). */
  seal(sealed: BoundLink): Promise<'SEALED' | 'ALREADY_SEALED' | 'REFUSED'>;
  /** Replaces whatever is stored (link or nothing) by the identity-free tombstone. Idempotent. */
  tombstone(recordId: string, slotId: string): Promise<void>;
}
export function createSlotLinkStore(kv: KvStore): SlotLinkStore {
  const key = (r: string, s: string): string => actorLinkKey(slotLinkId(r, s));
  const read = async (r: string, s: string): Promise<StoredLink | null | 'UNREADABLE'> => { const v = await kv.get(key(r, s)); if (v === undefined || v === null) return null; return validateStoredLink(v) ?? 'UNREADABLE'; };
  return {
    async put(link) {
      const l = validateStoredLink(link); if (l === null || 'erased' in l) throw new Error('ACTOR_LINK_INVALID');
      try { await kv.set(key(l.recordId, l.slotId), l, { ttl: ttlFor('ACTOR_LINK'), failIfExists: true }); return 'CREATED'; } catch (e) { if ((await kv.get(key(l.recordId, l.slotId))) !== undefined) return 'EXISTS'; throw e; }
    },
    get: read,
    async seal(sealed) {
      const n = validateStoredLink(sealed); if (n === null || 'erased' in n || n.mac === null) return 'REFUSED';
      const cur = await read(n.recordId, n.slotId);
      if (cur === null || cur === 'UNREADABLE' || 'erased' in cur) return 'REFUSED';
      if (cur.actorRef !== n.actorRef || cur.nonce !== n.nonce || cur.purpose !== n.purpose) return 'REFUSED';
      if (cur.mac !== null) return cur.mac === n.mac ? 'ALREADY_SEALED' : 'REFUSED';
      await kv.set(key(n.recordId, n.slotId), n, { ttl: ttlFor('ACTOR_LINK') }); return 'SEALED';
    },
    async tombstone(recordId, slotId) { await kv.set(key(recordId, slotId), tombstoneOf(recordId, slotId), { ttl: ttlFor('ACTOR_LINK') }); },
  };
}
export function createAttributionPort(scopeDigest: string, links: SlotLinkStore, keys: BindingKeyStore): AttributionPort {
  return { scopeDigest, getLink: async (r, s) => { const v = await links.get(r, s); return v === 'UNREADABLE' ? { malformed: true } : v; }, keyFor: (a) => keys.get(a) };
}
export const SLOT_LINK_FAMILY_PREFIX = KEY_FAMILIES.ACTOR_LINK.prefix;

import { buildLink, commitmentOf, nonceFor, sealLink, type SlotCtx } from '../../domain/enterprise/attributionBinding';
import type { AttributionWriter } from '../../domain/enterprise/campaigns/attributionView';
export function createAttributionWriter(scopeDigest: string, links: SlotLinkStore, keys: BindingKeyStore): AttributionWriter {
  const base = createAttributionPort(scopeDigest, links, keys);
  const ctxOf = (s: { recordId: string; slotId: string; purpose: SlotCtx['purpose'] }): SlotCtx => ({ scopeDigest, ...s });
  return {
    ...base,
    async prepare(slot, actorRef) {
      const key = await keys.getOrCreate(actorRef); const c = ctxOf(slot); const b = buildLink(key, c, actorRef);
      const cur = await links.get(slot.recordId, slot.slotId);
      if (cur === 'UNREADABLE') throw new Error('LINK_UNREADABLE');
      if (cur !== null && 'erased' in cur) throw new Error('LINK_ERASED');          // an erased slot is never re-attributed (no resurrection)
      if (cur === null) await links.put(b.link);
      else { const l = cur as BoundLink; if (l.actorRef !== actorRef || commitmentOf(c, l.actorRef, l.nonce) !== b.commitment) throw new Error('LINK_CONFLICT'); }
      return { commitment: b.commitment };
    },
    async seal(slot, boundHash, actorRef) {
      const key = await keys.get(actorRef); if (key === null) return 'REFUSED';
      const c = ctxOf(slot); const cur = await links.get(slot.recordId, slot.slotId);
      if (cur === null || cur === 'UNREADABLE' || 'erased' in cur || cur.actorRef !== actorRef) return 'REFUSED';
      if (nonceFor(key, c) !== cur.nonce) return 'REFUSED';
      return links.seal(sealLink(key, c, boundHash, cur));
    },
  };
}
