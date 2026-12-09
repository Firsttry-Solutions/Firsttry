import { createHash } from 'crypto';

/**
 * Hash version 2 (hv:2): recursive canonical JSON, so EVERY nested field is covered by the hash.
 *
 * Why: the legacy (v1) form `JSON.stringify(x, Object.keys(x).sort())` passes an ARRAY replacer, which is a property allow-list applied at every depth.
 * Nested properties whose names are not also top-level keys are omitted, so they can change without the hash changing.
 *
 * Rules: object keys sorted (default string order, same as Object.keys().sort()), array order preserved, undefined object members omitted, toJSON honoured,
 * compact output. Non-finite numbers, bigint, function, symbol and cycles THROW (a value that cannot be canonicalised must never produce a hash).
 * For a flat object of primitives the output is byte-identical to v1, so flat records keep their existing hashes.
 */
export const HASH_VERSION_V2 = 'hv:2';
export type HashVersion = typeof HASH_VERSION_V2;
export const LEGACY_HASH_LABEL = 'legacy hash: nested content not covered';

function norm(v: unknown, seen: Set<object>): unknown {
  if (v !== null && typeof v === 'object' && typeof (v as { toJSON?: unknown }).toJSON === 'function') v = (v as { toJSON: () => unknown }).toJSON();
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('CANONICAL_V2_NON_FINITE'); return v; }
  if (typeof v === 'undefined') return null;
  if (typeof v !== 'object') throw new Error('CANONICAL_V2_UNSUPPORTED_TYPE');
  if (seen.has(v)) throw new Error('CANONICAL_V2_CYCLE');
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.map((x) => norm(x, seen));
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) { const x = (v as Record<string, unknown>)[k]; if (x !== undefined) o[k] = norm(x, seen); }
    return o;
  } finally { seen.delete(v); }
}

export function canonicalJsonV2(value: unknown): string { return JSON.stringify(norm(value, new Set())); }
export function sha256HexV2(value: unknown): string { return createHash('sha256').update(canonicalJsonV2(value), 'utf8').digest('hex'); }

/** The legacy v1 text, kept ONLY to verify records written before hv:2. Never use it to create a new hash. */
export function legacyCanonicalJsonV1(obj: object): string { return JSON.stringify(obj, Object.keys(obj).sort()); }
export function legacySha256HexV1(obj: object): string { return createHash('sha256').update(legacyCanonicalJsonV1(obj)).digest('hex'); }

export interface VersionedHashCheck { readonly ok: boolean; readonly version: 'hv:2' | 'hv:1-legacy' | 'UNKNOWN'; readonly label: string | null }
/**
 * Decides ONLY from the record's own declared version: hv:2 is verified with v2 and never falls back to v1 (downgrade refused: a v2 hash presented without its tag fails the
 * v1 recomputation whenever nested content exists); an absent tag is a legacy record (labelled); any other tag is refused.
 */
export function checkVersionedHash(declared: unknown, stored: unknown, v2: () => string, v1: () => string): VersionedHashCheck {
  if (typeof stored !== 'string' || stored.length === 0) return { ok: false, version: declared === HASH_VERSION_V2 ? 'hv:2' : 'hv:1-legacy', label: null };
  if (declared === HASH_VERSION_V2) return { ok: v2() === stored, version: 'hv:2', label: null };
  if (declared === undefined || declared === null) return { ok: v1() === stored, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL };
  return { ok: false, version: 'UNKNOWN', label: null };
}
