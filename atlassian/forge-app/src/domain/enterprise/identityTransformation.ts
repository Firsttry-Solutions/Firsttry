/**
 * Authorised, verifiable TRANSFORMATION of historical (v1) campaign and review-item records (R76F IDENT2, C6.1 / C6.2). Pure.
 *
 *  A v1 record has a pseudonym INSIDE its hashed payload, so it cannot be anonymised without changing its bytes. Erasure is therefore an explicit, versioned rewrite, never a silent edit and never an overlay:
 *   - every record of the lineage whose BYTES change (the payload, or only the `supersedes` hash because its predecessor changed) is rebuilt with the same recordId, idempotency key and creation time, an identity-free
 *     payload (v2 shape: commitments, erased slots) and `transformedFrom { recordId, originalContentSha256, originalSignatureStatus: NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT }` INSIDE its hash;
 *   - the successor chain is rebuilt: each rebuilt record's `supersedes` names the REBUILT predecessor (recordId + new hash), so predecessor/successor verification keeps working (`verifyLineage`);
 *   - a CERTIFICATE (family TRANSFORM_CERT) lists, per rebuilt record, original hash -> new hash and the chain position, and carries a system signature with purpose 'redaction-v1' (signingPurpose.ts);
 *   - the original identifying payload is DISPOSED by overwrite in the same key (physical disposition, state ERASED); nothing keeps the original bytes. A retention exception is a separate, documented decision (never a default).
 *  The original signature/hash never authenticates the transformed content: verifiers report ORIGINAL_SIGNED or TRANSFORMED_AFTER_ERASURE, and a tampered transformation is detected (hash, link, certificate, signature).
 *  Pseudonymisation is not anonymisation: a person who stays attributed is re-committed (v2 commitment + bound link), not left as a pseudonym.
 */
import { canonicalJson, contentHashOf, fail, type JsonValue, type Validation } from './canonical';
import { createGovernanceRecord, validateGovernanceRecord, verifyLineage, type GovernanceRecord } from './governanceRecord';
import { campaignPayloadValidators, creationFingerprintOf, immutableCoreHashOf, type CampaignInstancePayload, type ReviewItemPayload, type TransformedFrom } from './campaigns/payloads';
import { verifyRedaction, type PurposeSignature } from './signingPurpose';

export const TRANSFORM_VERSION = 1 as const;
export const ORIGINAL_SIGNATURE_STATUS = 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' as const;
export type TransformKind = 'CAMPAIGN' | 'REVIEW_ITEM';
export type ProvenanceState = 'ORIGINAL_SIGNED' | 'TRANSFORMED_AFTER_ERASURE';

/** A person that stays attributed after the transformation and needs a fresh commitment + link. */
export interface KeptPerson { readonly recordId: string; readonly slotId: string; readonly purpose: 'campaign-approver' | 'item-assignee'; readonly ref: string; /** what the link is bound to */ readonly bound: 'CORE' | 'RECORD' }
const slotKey = (recordId: string, slotId: string): string => `${recordId}|${slotId}`;
const hits = (ref: string, target: string | null): boolean => target === null || ref === target;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The persons of a lineage that carry a v1 pseudonym inside the hash, split into erased and kept (by target). */
export function listPersons(records: readonly GovernanceRecord[], target: string | null): { carries: boolean; kept: KeptPerson[]; erasedCount: number } {
  const kept: KeptPerson[] = []; let erasedCount = 0; let carries = false;
  const first = records[0]; if (!first) return { carries, kept, erasedCount };
  if (first.kind === 'CAMPAIGN') {
    const p = first.payload as unknown as CampaignInstancePayload;
    if (p.attrVersion === 2 || !p.approvers || p.approvers.length === 0) return { carries, kept, erasedCount };
    carries = true;
    [...p.approvers].sort(cmp).forEach((ref, i) => { if (hits(ref, target)) erasedCount++; else kept.push({ recordId: p.rootRecordId, slotId: `apv-${i}`, purpose: 'campaign-approver', ref, bound: 'CORE' }); });
  } else {
    for (const r of records) {
      const a = (r.payload as unknown as ReviewItemPayload).assignment?.assignee;
      if (a && a.kind === 'ACTOR') { carries = true; if (hits(a.ref, target)) erasedCount++; else kept.push({ recordId: r.recordId, slotId: 'assignee', purpose: 'item-assignee', ref: a.ref, bound: 'RECORD' }); }
    }
  }
  return { carries, kept, erasedCount };
}
/** Does any record of the lineage hold the target (null target = any person) inside its hashed payload? */
export const lineageCarries = (records: readonly GovernanceRecord[], target: string | null): boolean => {
  const first = records[0]; if (!first) return false;
  if (first.kind === 'CAMPAIGN') { const p = first.payload as unknown as CampaignInstancePayload; return p.attrVersion !== 2 && (p.approvers ?? []).some((a) => hits(a, target)); }
  return records.some((r) => { const a = (r.payload as unknown as ReviewItemPayload).assignment?.assignee; return !!a && a.kind === 'ACTOR' && hits(a.ref, target); });
};

const transformedFrom = (o: GovernanceRecord): TransformedFrom => ({ recordId: o.recordId, originalContentSha256: o.contentHash, originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS });

/** The identity-free payload of ONE original record (v2 shape), or null when its payload needs no change. */
function payloadOf(o: GovernanceRecord, target: string | null, commitments: ReadonlyMap<string, string>): Record<string, JsonValue> | null {
  if (o.kind === 'CAMPAIGN') {
    const p = o.payload as unknown as CampaignInstancePayload;
    if (p.attrVersion === 2 || !p.approvers || p.approvers.length === 0) return null;
    const slots = [...p.approvers].sort(cmp).map((ref, i) => ({ slotId: `apv-${i}`, commitment: hits(ref, target) ? null : (commitments.get(slotKey(p.rootRecordId, `apv-${i}`)) ?? null) }));
    // a KEPT person without a commitment cannot be re-attributed: refuse (the caller must supply every kept commitment)
    [...p.approvers].sort(cmp).forEach((ref, i) => { if (!hits(ref, target) && slots[i].commitment === null) throw new Error('KEPT_PERSON_WITHOUT_COMMITMENT'); });
    const { approvers: _a, ...rest } = p;
    const fp = creationFingerprintOf({ campaignKey: p.campaignKey, revision: p.revision, rebasedFrom: p.rebasedFrom, template: p.template, evidence: p.evidence, scope: p.scope, period: p.period, series: p.series, approvers: slots.map((s) => s.commitment ?? 'ERASED'), itemSetHash: p.scopeResolution.itemSetHash });
    return { ...(rest as unknown as Record<string, JsonValue>), attrVersion: 2, approverSlots: slots as unknown as JsonValue, creationFingerprint: fp };
  }
  const p = o.payload as unknown as ReviewItemPayload;
  const a = p.assignment?.assignee;
  if (!a || a.kind !== 'ACTOR') return null;
  let assignee: JsonValue;
  if (hits(a.ref, target)) assignee = { kind: 'ACTOR_ERASED', ref: 'ERASED' };
  else { const c = commitments.get(slotKey(o.recordId, 'assignee')); if (!c) throw new Error('KEPT_PERSON_WITHOUT_COMMITMENT'); assignee = { kind: 'ACTOR_COMMITTED', ref: c }; }
  return { ...(p as unknown as Record<string, JsonValue>), assignment: { ...(p.assignment as unknown as Record<string, JsonValue>), assignee } };
}

/**
 * Rebuilds ONE record. `prev` is the REBUILT predecessor (or the unchanged one). Returns the original itself when neither its payload nor its supersedes pointer changes.
 * Deterministic: the same inputs always yield the same bytes, which is what makes a resumed migration idempotent.
 */
export function transformRecord(o: GovernanceRecord, prev: GovernanceRecord | null, target: string | null, commitments: ReadonlyMap<string, string>): Validation<GovernanceRecord> {
  const newPayload = payloadOf(o, target, commitments);
  const supersedesChanged = prev !== null && o.supersedes !== null && (prev.contentHash !== o.supersedes.contentHash || prev.recordId !== o.supersedes.recordId);
  if (newPayload === null && !supersedesChanged) return { ok: true, value: o };
  const payload = { ...(newPayload ?? (o.payload as Record<string, JsonValue>)), transformedFrom: transformedFrom(o) as unknown as JsonValue };
  return createGovernanceRecord({ kind: o.kind, idempotencyKey: o.idempotencyKey, createdAtUtc: o.createdAtUtc, actor: o.actor, payload, supersedes: o.supersedes === null ? null : { recordId: (prev as GovernanceRecord).recordId, contentHash: (prev as GovernanceRecord).contentHash } }, { payloadValidators: campaignPayloadValidators });
}

export interface CertEntry { readonly recordId: string; readonly transformedFrom: TransformedFrom; readonly transformedContentHash: string; readonly supersedes: { readonly recordId: string; readonly contentHash: string } | null; readonly index: number }
export interface TransformCertificateBody {
  readonly v: typeof TRANSFORM_VERSION; readonly kind: TransformKind; readonly rootRecordId: string; readonly state: 'PENDING' | 'COMPLETE'; readonly transformedAtUtc: string;
  readonly classes: readonly string[]; readonly entries: readonly CertEntry[];
  readonly headBefore: { readonly recordId: string; readonly contentHash: string }; readonly headAfter: { readonly recordId: string; readonly contentHash: string };
  /** ERASED = the identifying original was overwritten in place (no copy kept by the app). */
  readonly disposition: 'ORIGINAL_OVERWRITTEN_IN_PLACE'; readonly provenance: 'TRANSFORMED_AFTER_ERASURE';
  /** hash of the erasure target (never the pseudonym): a resume for another target is refused */
  readonly targetDigest: string;
}
export interface TransformCertificate extends TransformCertificateBody { readonly certificateDigest: string; readonly signature: PurposeSignature }
/** The digest signed with purpose 'redaction-v1': covers the body INCLUDING the state, so PENDING and COMPLETE are different signed documents. */
export const certificateDigestOf = (b: TransformCertificateBody): string => contentHashOf(b);

/** Plans the whole lineage rebuild. Ordered, deterministic; `changed` lists the records whose bytes differ. */
export function planLineage(originals: readonly GovernanceRecord[], target: string | null, commitments: ReadonlyMap<string, string>): Validation<{ rebuilt: GovernanceRecord[]; entries: CertEntry[] }> {
  const rebuilt: GovernanceRecord[] = []; const entries: CertEntry[] = [];
  try {
    originals.forEach((o, i) => {
      const t = transformRecord(o, i === 0 ? null : rebuilt[i - 1], target, commitments);
      if (!t.ok) throw new Error(t.errors[0]);
      rebuilt.push(t.value);
      if (t.value !== o) entries.push({ recordId: o.recordId, transformedFrom: transformedFrom(o), transformedContentHash: t.value.contentHash, supersedes: t.value.supersedes, index: i });
    });
  } catch (e) { return fail((e as Error).message || 'TRANSFORM_FAILED'); }
  return { ok: true, value: { rebuilt, entries } };
}

/** What a stored lineage claims about itself, checked against its certificate. */
export interface LineageVerdict {
  readonly provenance: ProvenanceState; readonly ok: boolean; readonly problems: readonly string[];
  /** The SYSTEM signature of the certificate (purpose 'redaction-v1'); never an authentication of the original. */
  readonly signature: 'SYSTEM_SIGNATURE_VALID' | 'SYSTEM_SIGNATURE_INVALID' | 'NO_CERTIFICATE'; readonly keyProvenance: 'VERIFIED' | 'UNVERIFIED_KEY_PROVENANCE' | null;
  readonly originalSignatureStatus: typeof ORIGINAL_SIGNATURE_STATUS | null;
}
export function verifyTransformedLineage(records: readonly unknown[], cert: unknown, scopeDigest: string, opts: { trustedFingerprints?: readonly string[] } = {}): LineageVerdict {
  const problems: string[] = []; const valid: GovernanceRecord[] = [];
  for (const r of records) { const v = validateGovernanceRecord(r, { payloadValidators: campaignPayloadValidators }); if (v.ok) valid.push(v.value); else problems.push('RECORD_INVALID'); }
  const lineage = verifyLineage(records, { payloadValidators: campaignPayloadValidators }); problems.push(...lineage.problems);
  const marked = valid.filter((r) => (r.payload as { transformedFrom?: unknown }).transformedFrom !== undefined);
  if (!cert) return { provenance: marked.length > 0 ? 'TRANSFORMED_AFTER_ERASURE' : 'ORIGINAL_SIGNED', ok: marked.length === 0 && problems.length === 0, problems: marked.length > 0 ? [...problems, 'CERTIFICATE_MISSING'] : problems, signature: 'NO_CERTIFICATE', keyProvenance: null, originalSignatureStatus: marked.length > 0 ? ORIGINAL_SIGNATURE_STATUS : null };
  const c = cert as TransformCertificate;
  let sig: LineageVerdict['signature'] = 'SYSTEM_SIGNATURE_INVALID'; let kp: LineageVerdict['keyProvenance'] = null;
  try {
    const { certificateDigest, signature, ...body } = c;
    if (certificateDigest !== certificateDigestOf(body as TransformCertificateBody)) problems.push('CERTIFICATE_DIGEST_MISMATCH');
    const v = verifyRedaction(certificateDigest, scopeDigest, signature, { trustedFingerprints: opts.trustedFingerprints });
    if (v.ok === true) { sig = "SYSTEM_SIGNATURE_VALID"; kp = v.provenance; } else problems.push(`SIGNATURE:${(v as { code: string }).code}`);
    const byId = new Map(valid.map((r) => [r.recordId, r]));
    for (const e of c.entries) {
      const r = byId.get(e.recordId);
      if (!r) { problems.push(`ENTRY_RECORD_MISSING:${e.recordId}`); continue; }
      const tf = (r.payload as { transformedFrom?: TransformedFrom }).transformedFrom;
      if (r.contentHash !== e.transformedContentHash) problems.push(`TRANSFORMED_HASH_MISMATCH:${e.recordId}`);
      if (!tf || tf.originalContentSha256 !== e.transformedFrom.originalContentSha256 || tf.recordId !== e.transformedFrom.recordId) problems.push(`TRANSFORMED_FROM_MISMATCH:${e.recordId}`);
      if (canonicalJson(r.supersedes) !== canonicalJson(e.supersedes)) problems.push(`CHAIN_POSITION_MISMATCH:${e.recordId}`);
    }
    for (const r of marked) if (!c.entries.some((e) => e.recordId === r.recordId)) problems.push(`MARKED_RECORD_NOT_CERTIFIED:${r.recordId}`);
    if (c.state !== 'COMPLETE') problems.push('MIGRATION_PENDING');
  } catch { problems.push('CERTIFICATE_MALFORMED'); }
  const sorted = [...new Set(problems)].sort();
  return { provenance: 'TRANSFORMED_AFTER_ERASURE', ok: sorted.length === 0 && sig === 'SYSTEM_SIGNATURE_VALID', problems: sorted, signature: sig, keyProvenance: kp, originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS };
}
export { immutableCoreHashOf };
