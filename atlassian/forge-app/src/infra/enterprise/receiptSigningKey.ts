/**
 * Per-installation RECEIPT SIGNING KEY (R76 continuation A). Same pattern as the actor secret and the keyed-reference provider (SecretPort over Forge SECRET storage, create-only writes, RandomPort):
 * one Ed25519 private-key SEED (32 random bytes) per GENERATION at `ft:gov:v1:rcpsec:<generation>`. The seed is never a KVS value, never returned by an API, never logged, never put in an error or a receipt;
 * only the PUBLIC key, its key id and its fingerprint leave this module (`SigningKeyInfo`). No external egress, no new permission, no paid infrastructure.
 *
 * ROTATION `rotate()`: creates generation g+1 (create-only: a concurrent rotation yields exactly one), THEN deletes the older generations. Receipts signed earlier stay verifiable forever because they carry
 * their public key; the new key has a new fingerprint. At most 16 rotations (the registry scans 16 generations; a further rotate() fails closed with RECEIPT_KEY_ROTATION_EXHAUSTED).
 * A crash between the two writes leaves two generations; the highest signs, the next rotate()/erase() removes the rest.
 * REVOCATION is not a storage operation: a compromised or retired key id is added to docs/enterprise/receipt_key_revocations.json (release process) and verifiers consult that list.
 * ERASURE `erase()`: deletes every generation. A COMPLETE deletion calls it (after `load()` put the material in memory) so the key does not outlive the data; the next `prepare()` creates a fresh key.
 * A missing, malformed or unreadable key is RECEIPT_KEY_UNAVAILABLE; callers issue an UNSIGNED (hash-only) receipt and say so. A key is never regenerated silently on the signing path (only `prepare()` creates).
 */
import { SECRET_KEY_PREFIXES, SECRET_GENERATIONS } from '../../domain/enterprise/deletionCoverage';
import { signingKeyInfo, type SigningKeyInfo } from '../../domain/enterprise/receiptSignature';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';

export const RECEIPT_SECRET_PREFIX = SECRET_KEY_PREFIXES.RECEIPT_SIGNING;
export const RECEIPT_MAX_GENERATIONS = SECRET_GENERATIONS.RECEIPT_SIGNING;
const HEX64 = /^[0-9a-f]{64}$/;
const keyOf = (g: number) => `${RECEIPT_SECRET_PREFIX}${g}`;
export interface SigningMaterial { seedHex: string; generation: number }

export interface ReceiptKeyStore {
  /** Loads the current generation, creating generation 1 (create-only) when none exists. Returns the public info only. */
  prepare(): Promise<SigningKeyInfo>;
  /** Loads the current generation WITHOUT creating anything: the in-memory material for signing, or null. */
  load(): Promise<SigningMaterial | null>;
  /** Public info of the current key without creating one (null = none). */
  info(): Promise<SigningKeyInfo | null>;
  rotate(): Promise<SigningKeyInfo>;
  /** RECEIPT_KEY_UNREADABLE when the last load/info could not read the key (then null was returned), else null. */
  readError(): string | null;
  /** Deletes every generation; returns how many keys read back as present afterwards (0 = verified absent by direct reads). */
  erase(): Promise<{ stillPresent: number }>;
}

export function createReceiptKeyStore(port: SecretPort, random: RandomPort): ReceiptKeyStore {
  let keyReadError: unknown = null;
  const fresh = (): string => { const b = random.bytes(32); if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error('RECEIPT_KEY_UNAVAILABLE'); return Buffer.from(b).toString('hex'); };
  async function locate(): Promise<SigningMaterial | null> {
    let found: SigningMaterial | null = null;
    for (let g = 1; g <= RECEIPT_MAX_GENERATIONS; g++) {
      const v = await port.get(keyOf(g));
      if (v === undefined || v === null) { if (found) break; continue; }
      if (typeof v !== 'string' || !HEX64.test(v)) throw new Error('RECEIPT_KEY_UNAVAILABLE');
      found = { seedHex: v, generation: g };
    }
    return found;
  }
  const infoOf = (m: SigningMaterial): SigningKeyInfo => signingKeyInfo(m.seedHex, m.generation);
  return {
    async prepare() {
      try {
        let m = await locate();
        if (!m) { const v = fresh(); m = (await port.createOnly(keyOf(1), v)) ? { seedHex: v, generation: 1 } : await locate(); }   // lost the race: the winner's key is THE key
        if (!m) throw new Error('RECEIPT_KEY_UNAVAILABLE');
        return infoOf(m);
      } catch { throw new Error('RECEIPT_KEY_UNAVAILABLE'); }   // never the underlying error (it could carry key material or storage detail)
    },
    async load() { try { return await locate(); } catch (e) { keyReadError = e; return null; } },   // an unreadable key is 'no key': the receipt is issued unsigned and says so; nothing is regenerated here
    async info() { try { const m = await locate(); return m ? infoOf(m) : null; } catch (e) { keyReadError = e; return null; } },
    readError: () => (keyReadError === null ? null : 'RECEIPT_KEY_UNREADABLE'),
    async rotate() {
      try {
        const cur = await locate(); const next = (cur?.generation ?? 0) + 1;
        if (next > RECEIPT_MAX_GENERATIONS) throw new Error('RECEIPT_KEY_ROTATION_EXHAUSTED');
        const v = fresh(); let seed: unknown = v;
        if (!(await port.createOnly(keyOf(next), v))) seed = await port.get(keyOf(next));   // concurrent rotation: adopt the winner's key
        if (typeof seed !== 'string' || !HEX64.test(seed)) throw new Error('RECEIPT_KEY_UNAVAILABLE');
        for (let g = 1; g < next; g++) await port.delete(keyOf(g));
        return infoOf({ seedHex: seed, generation: next });
      } catch (e) { if (e instanceof Error && e.message === 'RECEIPT_KEY_ROTATION_EXHAUSTED') throw e; throw new Error('RECEIPT_KEY_UNAVAILABLE'); }
    },
    async erase() {
      for (let g = 1; g <= RECEIPT_MAX_GENERATIONS; g++) await port.delete(keyOf(g));
      let present = 0; for (let g = 1; g <= RECEIPT_MAX_GENERATIONS; g++) { const v = await port.get(keyOf(g)); if (v !== undefined && v !== null) present++; }
      return { stillPresent: present };
    },
  };
}
