/**
 * S1b verifier-first attestation, manifest schema @2 (pure, no I/O, NOTHING ACTIVATED).
 *
 * A dataset collected as the invoking administrator (asUser) can be treated as established authority only when its sealed manifest carries an attestation that this module VERIFIES:
 *   - principal      the principal that ACTUALLY performed the read (USER). A fallback to the app principal is represented as such (fallback:true) and is never accepted: no silent inheritance
 *                    of administrator assurance.
 *   - gate           the trusted administrator gate was verified in the originating invocation.
 *   - read           the dataset read completed (COMPLETE) and agrees with the manifest coverage state (cross-check, never a second source of truth).
 *   - bind           an installation binding produced by an injected keyed provider; without a provider nothing can be established (D2 stays OFF in production: the production provider is null).
 *   - seal           keyed MAC over the complete attestation and the dataset it belongs to (datasetId, datasetHash, job, context, coverage state), so it cannot be moved or edited.
 *   - freshness / relevance  evaluated at read time against the caller's age limit and the datasets the assertion needs.
 * Version 1 manifests never acquire authority from this module (they carry no attestation). Unknown anything -> not established (fail closed).
 */
import { HEX64, canonicalJson, compileStrict, parseUtcIso, type JsonValue } from '../canonical';
import { identityOfSealedDataset, deriveAuthority, isKnownAuthority, authorityBasisOfRun, type AuthorityBasis } from './authority';

export const ATTESTATION_VERSION = 2 as const;
export interface AttestationV2 {
  readonly v: 2;
  readonly principal: 'USER' | 'APP';
  readonly fallback: boolean;
  readonly read: { readonly outcome: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'INACCESSIBLE'; readonly pagesRead: number; readonly totalKnown: boolean };
  readonly gate: { readonly verified: boolean; readonly invocationDigest: string };
  readonly bind: { readonly installation: string; readonly sealedAtUtc: string; readonly keyId: string };
  readonly seal: string;
}
/** Injected keyed provider. Production passes null (the per-install secret provider is disabled by owner decision); tests pass a disposable synthetic one. */
export interface AttestationKeyProvider {
  readonly keyId: string;
  /** Keyed MAC (hex, 64 chars) over the canonical text. */
  mac(text: string): string;
  /** The keyed installation binding the provider derives for THIS installation, or null when it cannot (then nothing is established). */
  installationBinding(): string | null;
}

export const attestationSchema = {
  type: 'object', additionalProperties: false, required: ['v', 'principal', 'fallback', 'read', 'gate', 'bind', 'seal'],
  properties: {
    v: { const: 2 },
    principal: { enum: ['USER', 'APP'] },
    fallback: { type: 'boolean' },
    read: { type: 'object', additionalProperties: false, required: ['outcome', 'pagesRead', 'totalKnown'], properties: { outcome: { enum: ['COMPLETE', 'PARTIAL', 'FAILED', 'INACCESSIBLE'] }, pagesRead: { type: 'integer', minimum: 0, maximum: 1000000 }, totalKnown: { type: 'boolean' } } },
    gate: { type: 'object', additionalProperties: false, required: ['verified', 'invocationDigest'], properties: { verified: { type: 'boolean' }, invocationDigest: { type: 'string', pattern: HEX64.source } } },
    bind: { type: 'object', additionalProperties: false, required: ['installation', 'sealedAtUtc', 'keyId'], properties: { installation: { type: 'string', pattern: HEX64.source }, sealedAtUtc: { type: 'string', maxLength: 40 }, keyId: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' } } },
    seal: { type: 'string', pattern: HEX64.source },
  },
} as const;
const checkAttestation = compileStrict(attestationSchema as never);
export const isAttestationShape = (a: unknown): a is AttestationV2 => !!a && typeof a === 'object' && checkAttestation(a as never).length === 0;

export interface SealSubject { readonly datasetId: string; readonly datasetHash: string; readonly datasetKind: string; readonly jobId: string; readonly collectionContext: string; readonly coverageState: string }
/** The exact text the seal is computed over. */
export const sealText = (a: Omit<AttestationV2, 'seal'>, s: SealSubject): string => canonicalJson({ attest: a, subject: s } as unknown as JsonValue);
const constantTimeEqual = (a: string, b: string): boolean => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

export type AttestationReason =
  | 'NO_ATTESTATION' | 'ATTESTATION_MALFORMED' | 'NO_KEY_PROVIDER' | 'KEY_ID_MISMATCH' | 'SEAL_MISMATCH' | 'INSTALLATION_NOT_BOUND' | 'INSTALLATION_MISMATCH'
  | 'PRINCIPAL_NOT_USER' | 'PRINCIPAL_FALLBACK' | 'PRINCIPAL_KIND_MISMATCH' | 'GATE_NOT_VERIFIED' | 'READ_NOT_COMPLETE' | 'COVERAGE_MISMATCH' | 'CONTEXT_NOT_ADMIN_INITIATED'
  | 'NOT_RELEVANT' | 'STALE' | 'FUTURE_DATED' | 'TIME_UNPARSEABLE';
export interface AttestationContext { readonly provider: AttestationKeyProvider | null; readonly nowMs: number; readonly maxAgeMs: number; readonly required: readonly string[] }
export interface AttestationVerdict { readonly established: boolean; readonly reasons: readonly AttestationReason[] }
const CLOCK_SKEW_MS = 5 * 60_000;

export function subjectOfManifest(m: { dataset?: { datasetId?: unknown; datasetKind?: unknown }; datasetHash?: unknown; jobId?: unknown; collectionContext?: unknown; coverage?: { state?: unknown } }): SealSubject {
  return { datasetId: String(m?.dataset?.datasetId), datasetHash: String(m?.datasetHash), datasetKind: String(m?.dataset?.datasetKind), jobId: String(m?.jobId), collectionContext: String(m?.collectionContext), coverageState: String(m?.coverage?.state) };
}

/** Every element is checked and every failing element is reported; established only when none fails. A version 1 manifest (no attestation) is never established. */
export function verifyAttestationV2(manifest: unknown, ctx: AttestationContext): AttestationVerdict {
  const m = manifest as { schemaVersion?: unknown; attestation?: unknown; createdAtUtc?: unknown; collectionContext?: unknown; dataset?: { datasetKind?: unknown }; coverage?: { state?: unknown } } | null;
  if (!m || typeof m !== 'object' || m.schemaVersion !== 2 || m.attestation === undefined) return { established: false, reasons: ['NO_ATTESTATION'] };
  if (!isAttestationShape(m.attestation)) return { established: false, reasons: ['ATTESTATION_MALFORMED'] };
  const a = m.attestation as AttestationV2; const r: AttestationReason[] = [];
  const kind = m.dataset?.datasetKind;
  if (m.collectionContext !== 'ADMIN_INITIATED') r.push('CONTEXT_NOT_ADMIN_INITIATED');
  if (typeof kind !== 'string' || !ctx.required.includes(kind)) r.push('NOT_RELEVANT');
  if (a.fallback === true) r.push('PRINCIPAL_FALLBACK');
  if (a.principal !== 'USER') r.push('PRINCIPAL_NOT_USER');
  else if (identityOfSealedDataset(m.collectionContext, kind) !== 'asUser') r.push('PRINCIPAL_KIND_MISMATCH');   // the sealed context/kind decides who must have read it
  if (a.gate.verified !== true) r.push('GATE_NOT_VERIFIED');
  if (a.read.outcome !== 'COMPLETE') r.push('READ_NOT_COMPLETE');
  if (a.read.outcome !== m.coverage?.state) r.push('COVERAGE_MISMATCH');
  const created = typeof m.createdAtUtc === 'string' ? parseUtcIso(m.createdAtUtc) : null;
  if (created === null) r.push('TIME_UNPARSEABLE'); else if (created > ctx.nowMs + CLOCK_SKEW_MS) r.push('FUTURE_DATED'); else if (ctx.nowMs - created > ctx.maxAgeMs) r.push('STALE');
  const p = ctx.provider;
  if (!p) r.push('NO_KEY_PROVIDER');
  else {
    if (p.keyId !== a.bind.keyId) r.push('KEY_ID_MISMATCH');
    const mine = p.installationBinding();
    if (mine === null) r.push('INSTALLATION_NOT_BOUND'); else if (!constantTimeEqual(mine, a.bind.installation)) r.push('INSTALLATION_MISMATCH');
    const { seal, ...body } = a;
    if (!constantTimeEqual(p.mac(sealText(body, subjectOfManifest(manifest as never))), seal)) r.push('SEAL_MISMATCH');
  }
  return { established: r.length === 0, reasons: r };
}

export interface AttestationInput { readonly principal: 'USER' | 'APP'; readonly fallback: boolean; readonly read: AttestationV2['read']; readonly gate: AttestationV2['gate']; readonly sealedAtUtc: string }
/** Computes the attestation for a dataset manifest body. Returns null when no provider/binding exists (fail closed). Used only by the disabled writer. */
export function sealAttestation(i: AttestationInput, subject: SealSubject, provider: AttestationKeyProvider | null): AttestationV2 | null {
  if (!provider) return null;
  const installation = provider.installationBinding(); if (installation === null) return null;
  const body: Omit<AttestationV2, 'seal'> = { v: 2, principal: i.principal, fallback: i.fallback, read: i.read, gate: i.gate, bind: { installation, sealedAtUtc: i.sealedAtUtc, keyId: provider.keyId } };
  return { ...body, seal: provider.mac(sealText(body, subject)) };
}

/**
 * Reader enforcement. The existing derivation stays the base (a version 1 manifest, or a version 2 manifest whose attestation does not verify, is judged exactly as before: an
 * administrator-initiated asUser dataset is unverified, hence a gap). A version 2 manifest whose attestation VERIFIES additionally establishes ADMIN_INITIATED_USER for its dataset.
 * Only a verified attestation can set adminGateVerified: there is no other input that can.
 */
export function authorityBasisOfRunWithAttestation(manifests: ReadonlyArray<unknown>, required: readonly string[], ctx: AttestationContext): AuthorityBasis {
  const base = authorityBasisOfRun(manifests as never, required);
  if (base.established || !Array.isArray(manifests)) return base;
  const ok = new Set<string>(required.filter((k) => !base.gaps.includes(k)));
  for (const m of manifests as Array<{ collectionContext?: unknown; dataset?: { datasetKind?: unknown } }>) {
    const kind = m?.dataset?.datasetKind; if (typeof kind !== 'string' || !base.gaps.includes(kind)) continue;
    if (!verifyAttestationV2(m, ctx).established) continue;
    if (isKnownAuthority(deriveAuthority({ contextKind: m.collectionContext, identity: identityOfSealedDataset(m.collectionContext, kind), adminGateVerified: true }))) ok.add(kind);
  }
  const gaps = [...new Set(required)].filter((k) => !ok.has(k)).sort();
  return { established: gaps.length === 0, gaps };
}
