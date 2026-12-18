import { createHash } from 'crypto';

/**
 * Hash version 2 (hv:2): recursive canonical JSON, so EVERY nested field is covered by the hash.
 *
 * Why: the legacy (v1) form `JSON.stringify(x, Object.keys(x).sort())` passes an ARRAY replacer, which is a property allow-list applied at every depth.
 * Nested properties whose names are not also top-level keys are omitted, so they can change without the hash changing.
 *
 * Profile: a documented profile of RFC 8785 (JSON Canonicalization Scheme) for JSON-model values. This is NOT claimed to be a complete RFC 8785 implementation: see
 * docs/enterprise/CANONICAL_JSON_JCS_CONFORMANCE_R77.md (row-by-row table, each row executable in tests/enterprise/jcs_conformance_r77.test.ts).
 *   - object keys sorted by UTF-16 code units (JS default sort; JCS section 3.2.3); no whitespace; array order preserved
 *   - numbers: ECMAScript Number-to-String (the serialisation JCS mandates); -0 -> "0"; NaN/Infinity are not JSON and THROW
 *   - strings: ECMAScript JSON.stringify escaping (JCS section 3.2.2.2); a LONE SURROGATE is not valid I-JSON and THROWS
 * Documented deviations / refusals (a value that cannot be canonicalised must never produce a hash):
 *   - undefined: omitted as an object member (TypeScript optional fields); undefined as an array element or at the top level THROWS
 *   - Date (toJSON) is serialised as its string; Map, Set, typed arrays, class instances, bigint, function, symbol and cycles THROW
 *   - duplicate keys cannot occur in a JS object; text with duplicate keys is parsed by JSON.parse (last wins) BEFORE hashing, so the hash is of the parsed value
 * For a flat object of primitives the output is byte-identical to v1, so flat records keep their existing hashes.
 */
export const HASH_VERSION_V2 = 'hv:2';
export type HashVersion = typeof HASH_VERSION_V2;
export const LEGACY_HASH_LABEL = 'legacy hash: nested content not covered';
/** Wording: what a digest is (and is not). */
export const HASH_ASSURANCE_NOTE = 'Content digest computed by the app: an internal consistency check, not a signature and not independently authenticated evidence.';
export const LEGACY_NO_RETRO_NOTE = 'A legacy record keeps its original coverage: verifying or re-hashing it does not authenticate fields the original hash did not cover.';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const isPlain = (v: object): boolean => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };

/** Emits the canonical text directly (an intermediate JS object would re-order integer-like keys, which JCS forbids). */
function emit(v: unknown, seen: Set<object>): string {
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { toJSON?: unknown }).toJSON === 'function') v = (v as { toJSON: () => unknown }).toJSON();
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') { if (LONE_SURROGATE.test(v)) throw new Error('CANONICAL_V2_LONE_SURROGATE'); return JSON.stringify(v); }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('CANONICAL_V2_NON_FINITE'); return JSON.stringify(v); }
  if (typeof v === 'undefined') throw new Error('CANONICAL_V2_UNDEFINED');
  if (typeof v !== 'object') throw new Error('CANONICAL_V2_UNSUPPORTED_TYPE');
  if (seen.has(v)) throw new Error('CANONICAL_V2_CYCLE');
  seen.add(v);
  try {
    if (Array.isArray(v)) return '[' + v.map((x) => emit(x, seen)).join(',') + ']';
    if (!isPlain(v)) throw new Error('CANONICAL_V2_UNSUPPORTED_TYPE');
    const parts: string[] = [];
    for (const k of Object.keys(v).sort()) {   // default sort = UTF-16 code unit order (JCS 3.2.3)
      if (LONE_SURROGATE.test(k)) throw new Error('CANONICAL_V2_LONE_SURROGATE');
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) parts.push(JSON.stringify(k) + ':' + emit(x, seen));
    }
    return '{' + parts.join(',') + '}';
  } finally { seen.delete(v); }
}

export function canonicalJsonV2(value: unknown): string { return emit(value, new Set()); }
export function sha256HexV2(value: unknown): string { return createHash('sha256').update(canonicalJsonV2(value), 'utf8').digest('hex'); }

/** The legacy v1 text, kept ONLY to verify records written before hv:2. Never use it to create a new hash. */
export function legacyCanonicalJsonV1(obj: object): string { return JSON.stringify(obj, Object.keys(obj).sort()); }
export function legacySha256HexV1(obj: object): string { return createHash('sha256').update(legacyCanonicalJsonV1(obj)).digest('hex'); }

export type HashCoverage = 'FULL_CONTENT' | 'TOP_LEVEL_SCALARS_ONLY';
export interface VersionedHashCheck {
  readonly ok: boolean;
  readonly version: 'hv:2' | 'hv:1-legacy' | 'UNKNOWN';
  /** non-null for a legacy result: the exact weaker coverage */
  readonly label: string | null;
  readonly coverage: HashCoverage | null;
  /** present when ok=false for a policy reason (not a plain mismatch) */
  readonly reason?: 'DOWNGRADE_REFUSED' | 'UNKNOWN_VERSION' | 'NO_STORED_HASH';
  readonly note: string;
}
export interface LegacyPolicy {
  /** the verifying side requires hv:2 (e.g. a record that must be new): an untagged record is refused */
  readonly requireV2?: boolean;
  /** fixed cut-over supplied by the verifying code (NOT read from the record; the shipped code supplies none: see hashProvenance for the installation-level boundary): an untagged record whose time is at or after it is refused (fail closed when the time is unusable) */
  readonly legacyCutoverUtc?: string | null;
  readonly recordTimeUtc?: string | number | null;
  /** decision derived from TRUSTED provenance (shared/hashProvenance.legacyAllowed), not from the record: when allowed=false an untagged record is refused */
  readonly provenance?: { readonly allowed: boolean; readonly reason: string };
}
const NOTE_V2 = HASH_ASSURANCE_NOTE;
const NOTE_V1 = `${HASH_ASSURANCE_NOTE} ${LEGACY_NO_RETRO_NOTE}`;

/**
 * Decides ONLY from the record's own declared version PLUS the verifier's policy: hv:2 is verified with v2 and never falls back to v1 (downgrade refused: a v2 hash presented without
 * its tag fails the v1 recomputation whenever nested content exists); an absent tag is a legacy record, labelled, and refused when the verifier requires v2 or the record is dated at/after the
 * trusted cut-over; any other tag is refused. An unkeyed hash cannot stop someone who can rewrite BOTH the record and the stored hash: the version is therefore also bound by chain position
 * (see access-review verifyChainIntegrity) or by verifier policy, never by the editable tag alone.
 */
export function checkVersionedHash(declared: unknown, stored: unknown, v2: () => string, v1: () => string, policy: LegacyPolicy = {}): VersionedHashCheck {
  const fail = (version: VersionedHashCheck['version'], reason?: VersionedHashCheck['reason']): VersionedHashCheck => ({ ok: false, version, label: version === 'hv:1-legacy' ? LEGACY_HASH_LABEL : null, coverage: version === 'hv:2' ? 'FULL_CONTENT' : version === 'hv:1-legacy' ? 'TOP_LEVEL_SCALARS_ONLY' : null, ...(reason ? { reason } : {}), note: version === 'hv:2' ? NOTE_V2 : NOTE_V1 });
  const declaredV2 = declared === HASH_VERSION_V2;
  if (typeof stored !== 'string' || stored.length === 0) return fail(declaredV2 ? 'hv:2' : 'hv:1-legacy', 'NO_STORED_HASH');
  if (declaredV2) return { ok: v2() === stored, version: 'hv:2', label: null, coverage: 'FULL_CONTENT', note: NOTE_V2 };
  if (declared === undefined || declared === null) {
    if (policy.requireV2 || (policy.provenance && !policy.provenance.allowed)) return fail('hv:1-legacy', 'DOWNGRADE_REFUSED');
    if (policy.legacyCutoverUtc) {
      const cut = Date.parse(policy.legacyCutoverUtc); const t = typeof policy.recordTimeUtc === 'number' ? policy.recordTimeUtc : Date.parse(String(policy.recordTimeUtc ?? ''));
      if (!Number.isFinite(cut) || !Number.isFinite(t) || t >= cut) return fail('hv:1-legacy', 'DOWNGRADE_REFUSED');
    }
    return { ok: v1() === stored, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL, coverage: 'TOP_LEVEL_SCALARS_ONLY', note: NOTE_V1 };
  }
  return fail('UNKNOWN', 'UNKNOWN_VERSION');
}

/**
 * Strict JSON parser for verifiers: like JSON.parse but REJECTS duplicate object keys (RFC 8785 requires I-JSON: unique keys) and lone surrogates in strings. JSON.parse keeps the LAST
 * duplicate silently, so a verifier that hashes JSON.parse output and a strict verifier would disagree about the same text; use this wherever text from outside the app is verified.
 */
export function parseStrictJson(text: string): unknown {
  let i = 0;
  const ws = (): void => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const fail = (m: string): never => { throw new Error(`STRICT_JSON_${m}`); };
  const str = (): string => {
    const start = i; i++;
    while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; i++; }
    if (i >= text.length) fail('UNTERMINATED_STRING');
    i++;
    const v = JSON.parse(text.slice(start, i)) as string;
    if (LONE_SURROGATE.test(v)) fail('LONE_SURROGATE');
    return v;
  };
  const value = (depth: number): unknown => {
    if (depth > 512) fail('TOO_DEEP');
    ws(); const c = text[i];
    if (c === '{') {
      i++; const o: Record<string, unknown> = {}; const seen = new Set<string>(); ws();
      if (text[i] === '}') { i++; return o; }
      for (;;) {
        ws(); if (text[i] !== '"') fail('EXPECTED_KEY'); const k = str();
        if (seen.has(k)) fail('DUPLICATE_KEY'); seen.add(k);
        ws(); if (text[i] !== ':') fail('EXPECTED_COLON'); i++;
        Object.defineProperty(o, k, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        ws(); if (text[i] === ',') { i++; continue; } if (text[i] === '}') { i++; return o; } fail('EXPECTED_COMMA_OR_END');
      }
    }
    if (c === '[') {
      i++; const a: unknown[] = []; ws(); if (text[i] === ']') { i++; return a; }
      for (;;) { a.push(value(depth + 1)); ws(); if (text[i] === ',') { i++; continue; } if (text[i] === ']') { i++; return a; } fail('EXPECTED_COMMA_OR_END'); }
    }
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 400));
    if (!m) return fail('UNEXPECTED_TOKEN');
    i += m[0].length; return JSON.parse(m[0]);
  };
  const v = value(0); ws(); if (i !== text.length) fail('TRAILING_CONTENT'); return v;
}
