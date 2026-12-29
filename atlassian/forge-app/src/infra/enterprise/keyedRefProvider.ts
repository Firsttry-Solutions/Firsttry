/**
 * R76: installation-isolated KEYED REFERENCE provider (pseudonymous export references: issue-ref, source-head-ref). Reuses the R68 install-secret infrastructure
 * (SecretPort over Forge SECRET storage `kvs.getSecret/setSecret/deleteSecret`, create-only writes, RandomPort); NO external egress, no new permission.
 *
 * Design
 *  - One random 32-byte master secret per installation and GENERATION, in secret storage at `ft:gov:v1:refsec:<gen>` (never a KVS value; never returned, logged, put in an error or a pack).
 *    Separate from the actor secret (`actsec`): erasing one never affects the other.
 *  - PURPOSE SEPARATION: a subkey per purpose = HKDF-SHA-256(ikm = master, salt = `ft-ref:v1:<installationId>`, info = `ft-ref:v1:purpose:<purpose>`, 32 bytes);
 *    the reference itself is HMAC-SHA-256(subkey, message). A reference of one purpose can never be recomputed from, or correlated with, another purpose; two installations
 *    (different master AND different salt) never produce correlatable references.
 *  - Deterministic within an installation+generation+purpose (the same message always yields the same reference).
 *  - ROTATION (`rotate()`): creates generation g+1 (create-only; a concurrent rotation yields exactly one), THEN deletes generation g. References computed before no longer
 *    recompute (the old key is gone) and stop correlating with new ones. Not atomic across the two writes: a crash between them leaves both generations; the highest is used and
 *    the next rotate() or erase() removes the rest. At most REF_MAX_GENERATIONS rotations over an installation's life (a further rotate() fails closed with REF_ROTATION_EXHAUSTED).
 *  - DELETION / ERASURE (`erase()`): deletes every generation. References already issued become permanently unrecomputable by the installation = unlinkable to internal data (a
 *    privacy erasure lever). The next `prepare()` creates a FRESH key (new references will not match any earlier ones).
 *  - A missing/malformed/unreadable secret is REF_KEY_UNAVAILABLE (callers fall back to PACK-LOCAL ORDINALS: persistent correlation is not provided unless a key is available).
 *
 * PSEUDONYMISATION IS NOT ANONYMISATION: while the key exists the installation can recompute a reference from a known identifier, so a reference is personal-data-grade
 * pseudonymous data. Only destroying the key (erase) removes the installation's ability to re-identify; small id spaces (issue ids) stay guessable by anyone WITH the key.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import type { KeyedHash } from '../../domain/enterprise/reporting/remediationHistoryExport';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';

export const REF_SECRET_KEY_PREFIX = 'ft:gov:v1:refsec:';
export const REF_PURPOSES = Object.freeze(['issue-ref', 'source-head-ref', 'collection-page-fp', 'attestation-seal', 'attestation-binding'] as const);   // S1b: `attestation-seal` / `attestation-binding` serve the DISABLED version 2 dataset attestation (attestationKeyProvider.ts); no production code constructs that adapter   // G1: `collection-page-fp` = the repeated-page fingerprint of the accounts listing (collectionExecutor); never exported
export type RefPurpose = typeof REF_PURPOSES[number];
export const REF_MAX_GENERATIONS = 64;
const HEX = /^[0-9a-f]{64}$/;
const INSTALLATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const keyOf = (gen: number) => `${REF_SECRET_KEY_PREFIX}${gen}`;

export interface KeyedRefProvider {
  /** Loads (or creates, create-only) the current generation for THIS invocation. Throws REF_KEY_UNAVAILABLE. */
  prepare(): Promise<void>;
  /** G1: loads an EXISTING key only (never creates one). false = there is none. A malformed/unreadable secret throws REF_KEY_UNAVAILABLE. Used to CONTINUE a job whose stored fingerprint was made under a key: a fresh key must never be created silently. */
  prepareExisting(): Promise<boolean>;
  /** A KeyedHash for one purpose. Only after a successful prepare()/prepareExisting(). */
  keyed(purpose: RefPurpose): KeyedHash;
  /** Current generation (after prepare), else null. */
  generation(): number | null;
  rotate(): Promise<number>;
  erase(): Promise<void>;
}

export function createKeyedRefProvider(port: SecretPort, random: RandomPort, installationId: string): KeyedRefProvider {
  if (typeof installationId !== 'string' || !INSTALLATION_ID.test(installationId)) throw new Error('REF_INSTALLATION_ID_INVALID');
  let master: Buffer | null = null; let gen: number | null = null;
  const fresh = (): string => { const b = random.bytes(32); if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error('REF_KEY_UNAVAILABLE'); return Buffer.from(b).toString('hex'); };
  /** Highest existing generation. Existing keys are contiguous ({g} or {g, g+1} during a rotation), so scan up to the first hit, then follow it while the next exists. */
  async function locate(): Promise<{ gen: number; value: unknown } | null> {
    let g = 1; let found: { gen: number; value: unknown } | null = null;
    for (; g <= REF_MAX_GENERATIONS; g++) {
      const v = await port.get(keyOf(g));
      if (v !== undefined && v !== null) found = { gen: g, value: v }; else if (found) break;
    }
    return found;
  }
  const accept = (v: unknown): Buffer => { if (typeof v !== 'string' || !HEX.test(v)) throw new Error('REF_KEY_UNAVAILABLE'); return Buffer.from(v, 'hex'); };
  return {
    async prepare() {
      master = null; gen = null;
      try {
        let hit = await locate();
        if (!hit) {
          const v = fresh();
          if (await port.createOnly(keyOf(1), v)) hit = { gen: 1, value: v }; else hit = await locate();   // lost the race: the winner's key is THE key
        }
        if (!hit) throw new Error('REF_KEY_UNAVAILABLE');
        master = accept(hit.value); gen = hit.gen;
      } catch { master = null; gen = null; throw new Error('REF_KEY_UNAVAILABLE'); }   // never the underlying error (it could carry key material or storage detail)
    },
    async prepareExisting() {
      master = null; gen = null;
      try {
        const hit = await locate(); if (!hit) return false;
        master = accept(hit.value); gen = hit.gen; return true;
      } catch { master = null; gen = null; throw new Error('REF_KEY_UNAVAILABLE'); }
    },
    keyed(purpose) {
      const m = master; if (m === null) throw new Error('REF_KEY_UNAVAILABLE');
      if (!(REF_PURPOSES as readonly string[]).includes(purpose)) throw new Error('REF_PURPOSE_INVALID');
      const sub = Buffer.from(hkdfSync('sha256', m, Buffer.from(`ft-ref:v1:${installationId}`, 'utf8'), Buffer.from(`ft-ref:v1:purpose:${purpose}`, 'utf8'), 32));
      return { hmacSha256Hex: (msg: string) => createHmac('sha256', sub).update(msg, 'utf8').digest('hex') };
    },
    generation: () => gen,
    async rotate() {
      if (master === null || gen === null) throw new Error('REF_KEY_UNAVAILABLE');
      const next = gen + 1; if (next > REF_MAX_GENERATIONS) throw new Error('REF_ROTATION_EXHAUSTED');
      try {
        const v = fresh(); let value: unknown = v;
        if (!(await port.createOnly(keyOf(next), v))) value = await port.get(keyOf(next));   // concurrent rotation: adopt the winner's key
        const m = accept(value);
        for (let g = 1; g < next; g++) await port.delete(keyOf(g));                            // old generations (and any leftovers) are destroyed: old references stop recomputing
        master = m; gen = next; return next;
      } catch { master = null; gen = null; throw new Error('REF_KEY_UNAVAILABLE'); }
    },
    async erase() {
      master = null; gen = null;
      for (let g = 1; g <= REF_MAX_GENERATIONS; g++) await port.delete(keyOf(g));
    },
  };
}
