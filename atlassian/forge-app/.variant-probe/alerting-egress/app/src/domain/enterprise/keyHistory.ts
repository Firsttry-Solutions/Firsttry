/**
 * Signing-key HISTORY record (R76 C6.4; pure). PUBLIC data only: key id, fingerprint, generation, activation / retirement / revocation instants. No seed, no public key bytes beyond the fingerprint,
 * no secret ever enters this record (tests assert it). It lets historical packs verify after rotation (the verifier takes the history via --key-history or the fingerprints as a trusted SET) and records
 * revocation: a pack signed at/after the revocation instant fails; one signed before is VERIFIED_BUT_KEY_LATER_REVOKED; a strict (compromise) revocation fails every pack of that key because a thief
 * can back-date the signer-asserted generation instant.
 *
 * Storage: control record `ft:gov:v1:ectl:sigkeys` of the ftjob entity (never expires; removed by delete-all with the key itself; max 16 generations = the key store limit), compare-and-set on `version`.
 * Revocation is append-only: a revocation is never removed; a second revoke keeps the EARLIEST instant and ORs the strict flag.
 */
import { fingerprintOfPublicKey, type SigningKeyInfo } from './receiptSignature';
import type { KeyHistoryEntry } from './reporting/packCoverage';
import type { SigningEnvironment } from './signingEnvironment';

export const KEY_HISTORY_SCHEMA = 'ft.signing-key-history/1' as const;
export const KEY_HISTORY_MAX = 16;
export interface KeyHistoryRecord { schema: typeof KEY_HISTORY_SCHEMA; version: number; keys: KeyHistoryEntry[] }
export const EMPTY_KEY_HISTORY: KeyHistoryRecord = Object.freeze({ schema: KEY_HISTORY_SCHEMA, version: 0, keys: [] }) as KeyHistoryRecord;
const HEX64 = /^[0-9a-f]{64}$/; const KEY_ID = /^rk_[0-9a-f]{16}$/;
const utc = (s: unknown): boolean => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s) && Number.isFinite(Date.parse(s));

export function validateKeyHistory(v: unknown): { ok: true; value: KeyHistoryRecord } | { ok: false; errors: string[] } {
  const r = v as KeyHistoryRecord | null; const errors: string[] = [];
  if (!r || typeof r !== 'object' || r.schema !== KEY_HISTORY_SCHEMA || !Number.isInteger(r.version) || r.version < 0 || !Array.isArray(r.keys) || r.keys.length > KEY_HISTORY_MAX) return { ok: false, errors: ['KEY_HISTORY_SHAPE'] };
  const seen = new Set<string>();
  for (const k of r.keys) {
    if (!k || typeof k !== 'object' || !KEY_ID.test(String(k.keyId)) || !HEX64.test(String(k.fingerprint)) || !String(k.fingerprint).startsWith(String(k.keyId).slice(3)) || !Number.isInteger(k.generation) || k.generation < 1 || !utc(k.activatedAtUtc)
      || !(k.retiredAtUtc === null || utc(k.retiredAtUtc)) || !(k.revokedAtUtc === null || utc(k.revokedAtUtc)) || !(k.environment === undefined || k.environment === 'staging' || k.environment === 'production') || !(k.revocationReason === null || typeof k.revocationReason === 'string') || typeof k.revocationStrict !== 'boolean'
      || Object.keys(k).some((x) => !['keyId', 'fingerprint', 'generation', 'activatedAtUtc', 'retiredAtUtc', 'revokedAtUtc', 'revocationReason', 'revocationStrict', 'environment'].includes(x))) errors.push('KEY_HISTORY_ENTRY');
    else if (seen.has(k.keyId)) errors.push('KEY_HISTORY_DUPLICATE'); else seen.add(k.keyId);
  }
  return errors.length ? { ok: false, errors: [...new Set(errors)] } : { ok: true, value: r };
}
const bump = (r: KeyHistoryRecord, keys: KeyHistoryEntry[]): KeyHistoryRecord => ({ schema: KEY_HISTORY_SCHEMA, version: r.version + 1, keys });

/** Idempotent: a key already recorded is unchanged. Any older ACTIVE key is marked retired at `atUtc` (rotation). */
export function recordActivation(r: KeyHistoryRecord, info: SigningKeyInfo, atUtc: string, environment?: SigningEnvironment): KeyHistoryRecord {
  if (fingerprintOfPublicKey(info.publicKey) !== info.fingerprint || !utc(atUtc)) throw new Error('KEY_HISTORY_INPUT_INVALID');
  if (r.keys.some((k) => k.keyId === info.keyId)) return r;
  if (r.keys.length >= KEY_HISTORY_MAX) throw new Error('KEY_HISTORY_FULL');
  const retired = r.keys.map((k) => (k.retiredAtUtc === null && k.generation < info.generation ? { ...k, retiredAtUtc: atUtc } : k));
  return bump(r, [...retired, { keyId: info.keyId, fingerprint: info.fingerprint, generation: info.generation, activatedAtUtc: atUtc, retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false, ...(environment ? { environment } : {}) }]);
}
export function recordRevocation(r: KeyHistoryRecord, keyId: string, atUtc: string, reason: string, strict: boolean): KeyHistoryRecord {
  if (!utc(atUtc) || typeof reason !== 'string' || reason.length === 0 || reason.length > 200) throw new Error('KEY_HISTORY_INPUT_INVALID');
  if (!r.keys.some((k) => k.keyId === keyId)) throw new Error('KEY_HISTORY_UNKNOWN_KEY');
  return bump(r, r.keys.map((k) => {
    if (k.keyId !== keyId) return k;
    const earliest = k.revokedAtUtc !== null && Date.parse(k.revokedAtUtc) <= Date.parse(atUtc) ? k.revokedAtUtc : atUtc;
    return { ...k, revokedAtUtc: earliest, revocationReason: k.revokedAtUtc !== null && earliest === k.revokedAtUtc ? k.revocationReason : reason, revocationStrict: k.revocationStrict || strict };
  }));
}
/** The verifier input (--key-history file) and the list of fingerprints to publish: public data only. */
export const exportKeyHistory = (r: KeyHistoryRecord) => ({ schema: KEY_HISTORY_SCHEMA, keys: r.keys.map((k) => ({ ...k })), fingerprints: r.keys.filter((k) => k.revokedAtUtc === null).map((k) => k.fingerprint) });
