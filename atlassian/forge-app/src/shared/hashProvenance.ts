/**
 * Trusted v2-writer provenance (R77 HASHCUT). Decides, from TRUSTED metadata and not from the record's own editable tag, whether a record must be hv:2 or may be verified as legacy.
 *
 * Model
 *  - Per family (a chain or record kind) one EPOCH record is written CREATE-ONLY at the first hv:2 write / upgrade. It states the first sequence (chain families) and time at which this
 *    installation began writing hv:2. It is never overwritten: concurrent upgrades yield exactly one epoch (the loser re-reads the winner's), and re-establishing is idempotent.
 *  - OBSERVED evidence is combined with it: the lowest sequence / earliest time at which an hv:2-tagged record is actually seen. The effective boundary is the MINIMUM of the two, so
 *    deleting the epoch marker, or rewriting it later, cannot move the boundary past a v2 record that exists (rollback of the marker is neutralised; a lowered/forged marker can only make the
 *    verifier STRICTER, never weaker).
 *  - A legacy-format record at or after the boundary (sequence, else time) is refused: it cannot masquerade as pre-v2-era, and a legacy record imported into a v2-era chain is refused
 *    unless it was re-sealed with sealImportedLegacy (hv:2, provenance IMPORTED_LEGACY inside the hashed content, original coverage disclosed).
 *  - If the marker is present but malformed or its MAC fails, it is UNTRUSTED: legacy acceptance is withdrawn (fail closed) unless there is no marker and no v2 evidence at all.
 *  - An installation that never wrote hv:2 (no epoch, no v2 evidence) verifies legacy records as legacy, with the weaker-coverage label.
 *
 * Residual limit: the hashes are UNKEYED. Someone who can write the record, its stored hash AND the epoch marker (and, for chains, every later link) can still present a consistent
 * legacy history. An optional keyed MAC over the marker (macOf, e.g. HMAC with the per-install secret from the existing key provider) removes the marker from that set: such an attacker
 * would then also need the Forge secret store. The MAC is optional here because creating that secret is a new key-material decision (see docs).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJsonV2 } from './canonicalV2';

export interface EpochRecord { readonly v: 1; readonly family: string; readonly epochId: string; readonly establishedAtUtc: string; readonly startSeq: number | null; readonly mac?: string }
export interface EpochStorePort { read(key: string): Promise<string | null | undefined>; /** create-only: false = key already exists (nothing written) */ createOnly(key: string, text: string): Promise<boolean> }
export type MacOf = (canonicalText: string) => string;

export const epochKey = (family: string): string => `ft:hash:v1:epoch:${family}`;
const FAMILY = /^[A-Za-z0-9._-]{1,64}$/;
const bodyOf = (r: Omit<EpochRecord, 'mac'>): string => canonicalJsonV2({ v: r.v, family: r.family, epochId: r.epochId, establishedAtUtc: r.establishedAtUtc, startSeq: r.startSeq });

/** HMAC-SHA256 MAC provider from a 32-byte hex key (domain-separated by the family and purpose). */
export function hmacMacOf(keyHex: string, family: string): MacOf {
  return (text) => createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`ft-hash-epoch-v1\n${family}\n${text}`).digest('hex');
}

export async function establishEpoch(port: EpochStorePort, family: string, i: { nowUtc: string; startSeq: number | null; epochId: string; macOf?: MacOf }): Promise<{ record: EpochRecord; created: boolean }> {
  if (!FAMILY.test(family)) throw new Error('EPOCH_FAMILY_INVALID');
  if (!/^[0-9a-f]{32}$/.test(i.epochId) || !Number.isFinite(Date.parse(i.nowUtc)) || (i.startSeq !== null && (!Number.isInteger(i.startSeq) || i.startSeq < 0))) throw new Error('EPOCH_INPUT_INVALID');
  const base = { v: 1 as const, family, epochId: i.epochId, establishedAtUtc: new Date(Date.parse(i.nowUtc)).toISOString(), startSeq: i.startSeq };
  const record: EpochRecord = i.macOf ? { ...base, mac: i.macOf(bodyOf(base)) } : base;
  if (await port.createOnly(epochKey(family), JSON.stringify(record))) return { record, created: true };
  const existing = parseEpoch(await port.read(epochKey(family)), family, i.macOf);
  if (existing.status === 'ABSENT') throw new Error('EPOCH_STORE_INCONSISTENT');
  return { record: (existing.record ?? record) as EpochRecord, created: false };   // the winner's epoch is THE epoch (no overwrite)
}

export interface ParsedEpoch { readonly status: 'TRUSTED' | 'ABSENT' | 'MALFORMED' | 'UNTRUSTED_MAC'; readonly record?: EpochRecord }
export function parseEpoch(text: string | null | undefined, family: string, macOf?: MacOf): ParsedEpoch {
  if (text === null || text === undefined) return { status: 'ABSENT' };
  let o: any; try { o = JSON.parse(text); } catch { return { status: 'MALFORMED' }; }
  if (!o || o.v !== 1 || o.family !== family || typeof o.epochId !== 'string' || !/^[0-9a-f]{32}$/.test(o.epochId) || typeof o.establishedAtUtc !== 'string' || !Number.isFinite(Date.parse(o.establishedAtUtc)) ||
      !(o.startSeq === null || (Number.isInteger(o.startSeq) && o.startSeq >= 0))) return { status: 'MALFORMED' };
  const record: EpochRecord = { v: 1, family, epochId: o.epochId, establishedAtUtc: o.establishedAtUtc, startSeq: o.startSeq, ...(typeof o.mac === 'string' ? { mac: o.mac } : {}) };
  if (macOf) {
    if (typeof record.mac !== 'string') return { status: 'UNTRUSTED_MAC', record };
    const want = Buffer.from(macOf(bodyOf(record)), 'hex'), got = Buffer.from(record.mac, 'hex');
    if (want.length !== got.length || !timingSafeEqual(want, got)) return { status: 'UNTRUSTED_MAC', record };
  }
  return { status: 'TRUSTED', record };
}

export interface ObservedV2 { readonly minSeq: number | null; readonly minTimeMs: number | null }
/** Lowest sequence / earliest time at which an hv:2-tagged record is actually present. */
export function observeV2(records: ReadonlyArray<{ seq?: number | null; timeMs?: number | null; tagged: boolean }>): ObservedV2 {
  let minSeq: number | null = null, minTimeMs: number | null = null;
  for (const r of records) {
    if (!r.tagged) continue;
    if (typeof r.seq === 'number' && (minSeq === null || r.seq < minSeq)) minSeq = r.seq;
    if (typeof r.timeMs === 'number' && Number.isFinite(r.timeMs) && (minTimeMs === null || r.timeMs < minTimeMs)) minTimeMs = r.timeMs;
  }
  return { minSeq, minTimeMs };
}

export interface EpochView {
  /** no trusted epoch and no v2 evidence: a pure-legacy installation */
  readonly established: boolean;
  /** true when the epoch marker is absent/untrusted but v2 evidence exists or a marker exists that cannot be trusted: legacy acceptance is withdrawn where no boundary is known */
  readonly failClosed: boolean;
  readonly boundarySeq: number | null;
  readonly boundaryTimeMs: number | null;
  readonly basis: 'NONE' | 'EPOCH' | 'OBSERVED' | 'EPOCH_AND_OBSERVED' | 'UNTRUSTED_MARKER';
}
export function effectiveView(epoch: ParsedEpoch, observed: ObservedV2): EpochView {
  const trusted = epoch.status === 'TRUSTED' ? epoch.record! : null;
  const epochSeq = trusted?.startSeq ?? null, epochTime = trusted ? Date.parse(trusted.establishedAtUtc) : null;
  const min = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));
  const boundarySeq = min(epochSeq, observed.minSeq), boundaryTimeMs = min(epochTime, observed.minTimeMs);
  const markerBad = epoch.status === 'MALFORMED' || epoch.status === 'UNTRUSTED_MAC';
  const haveEvidence = trusted !== null || observed.minSeq !== null || observed.minTimeMs !== null;
  if (!haveEvidence && !markerBad) return { established: false, failClosed: false, boundarySeq: null, boundaryTimeMs: null, basis: 'NONE' };
  return { established: haveEvidence, failClosed: markerBad && !haveEvidence, boundarySeq, boundaryTimeMs,
    basis: markerBad && !trusted ? (haveEvidence ? 'OBSERVED' : 'UNTRUSTED_MARKER') : trusted && (observed.minSeq !== null || observed.minTimeMs !== null) ? 'EPOCH_AND_OBSERVED' : trusted ? 'EPOCH' : 'OBSERVED' };
}

export interface LegacyDecision { readonly allowed: boolean; readonly reason: 'PURE_LEGACY_INSTALLATION' | 'BEFORE_V2_BOUNDARY' | 'V2_ERA_REQUIRES_V2' | 'BOUNDARY_UNKNOWN_FAIL_CLOSED' }
/** May a legacy-format record (sequence and/or time) be verified as legacy? Never decided from the record's tag. */
export function legacyAllowed(view: EpochView, rec: { seq?: number | null; timeMs?: number | null }): LegacyDecision {
  if (!view.established && !view.failClosed) return { allowed: true, reason: 'PURE_LEGACY_INSTALLATION' };
  if (view.failClosed && view.boundarySeq === null && view.boundaryTimeMs === null) return { allowed: false, reason: 'BOUNDARY_UNKNOWN_FAIL_CLOSED' };
  if (typeof rec.seq === 'number' && view.boundarySeq !== null) return rec.seq < view.boundarySeq ? { allowed: true, reason: 'BEFORE_V2_BOUNDARY' } : { allowed: false, reason: 'V2_ERA_REQUIRES_V2' };
  if (typeof rec.timeMs === 'number' && Number.isFinite(rec.timeMs) && view.boundaryTimeMs !== null) return rec.timeMs < view.boundaryTimeMs ? { allowed: true, reason: 'BEFORE_V2_BOUNDARY' } : { allowed: false, reason: 'V2_ERA_REQUIRES_V2' };
  return { allowed: false, reason: 'BOUNDARY_UNKNOWN_FAIL_CLOSED' };   // no usable position/time on the record: fail closed
}

/** Re-seals a legacy record for import into a v2-era family: v2-hashed, with its provenance inside the hashed content. Does NOT authenticate what the original hash left uncovered. */
export function sealImportedLegacy<T extends object>(rec: T, original: { hash: string; hashVersion: 'hv:1-legacy' }): T & { hashVersion: 'hv:2'; provenance: { kind: 'IMPORTED_LEGACY'; originalHash: string; originalHashVersion: 'hv:1-legacy'; note: string } } {
  return { ...rec, hashVersion: 'hv:2', provenance: { kind: 'IMPORTED_LEGACY', originalHash: original.hash, originalHashVersion: original.hashVersion, note: 'Imported legacy record: the original hash covered top-level scalar fields only; sealing it as hv:2 covers its content as imported and does not authenticate earlier content.' } };
}
