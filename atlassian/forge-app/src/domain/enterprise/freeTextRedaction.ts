/**
 * Certified REDACTION of free text inside hashed governance records (R76 PRIV4). Pure, no Forge import.
 *
 *  Scope (bounded, testable cascade): the records of ONE review item's ledger (decisions, approvals, exceptions, remediation plans, verifications; `decisions/ledger.ts`). The text fields handled are the
 *  highest-risk administrator-typed ones: DECISION.justification, EXCEPTION.justification, APPROVAL.reason (REJECTED), REMEDIATION.ownerSlot and REMEDIATION.instructionsKey.
 *
 *  Cascade (what references the original by content hash, and what is done):
 *   1. the record itself                    -> rebuilt: same recordId / idempotencyKey / createdAtUtc / actor, field replaced by a fixed placeholder, request fingerprint recomputed (it covers the text),
 *                                              `transformedFrom { recordId, originalContentSha256, NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT }` INSIDE the hash;
 *   2. `supersedes` pointers to it          -> the successor of the same kind is rebuilt with the rebuilt predecessor's hash (verifyLineage keeps passing);
 *   3. RecordRef objects {recordId, contentHash} anywhere in a later record's payload (approval.target, exception.decision / approval, remediation.decision / verification, verification.remediation /
 *      priorVerification) -> the referrer is rebuilt with the new hash (fingerprints that cover the ref are recomputed), and so on transitively (references only point backwards in a ledger);
 *   4. the ledger head entries + headHash   -> rewritten (version + 1);
 *   5. a signed certificate (purpose 'redaction-v1') lists original -> new per rebuilt record.
 *  NOT in the cascade (stated, not hidden; see docs/enterprise/ERASURE_SCOPE_AND_LIMITS_R76.md): read-time views (derived), evidence packs and exports (exclude this text; downloaded copies are outside the app), the
 *  campaign / review-item lineages (their own transformation), template names, campaign keys, Jira-derived names. A ref to a record that is not in the item ledger is left untouched.
 *
 *  The pseudonymisation caveat of C6.1 applies: a placeholder replaces the text, so the field is ERASED once the original cell is overwritten; whether the REMAINING text is free of personal data is never claimed.
 */
import { canonicalJson, contentHashOf, type JsonValue } from './canonical';
import { createGovernanceRecord, type GovernanceRecord, type RecordKind } from './governanceRecord';
import { PAYLOAD_VALIDATORS, approvalFingerprint, decisionFingerprint, exceptionFingerprint, remediationFingerprint } from './decisions/payloads';
import { personalDataPatterns, type PersonalDataPattern } from './freeText';
import { verifyRedaction } from './signingPurpose';

export const REDACTION_VERSION = 1 as const;
export const ORIGINAL_SIGNATURE_STATUS = 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' as const;
/** Fixed placeholders. They satisfy the record validators (justification length, slug patterns) and contain no identifier shape. */
export const TEXT_PLACEHOLDER = 'Text removed by administrator erasure (redaction-v1)';
export const OWNER_SLOT_PLACEHOLDER = 'redacted-owner';
export const INSTRUCTIONS_PLACEHOLDER = 'redacted-instructions';

export type RedactableFieldId = 'DECISION_JUSTIFICATION' | 'EXCEPTION_JUSTIFICATION' | 'APPROVAL_REJECTION_REASON' | 'REMEDIATION_OWNER_SLOT' | 'REMEDIATION_INSTRUCTIONS_KEY';
export interface RedactableField { readonly fieldId: RedactableFieldId; readonly kind: RecordKind; readonly path: string; readonly placeholder: string }
export const REDACTABLE_FIELDS: readonly RedactableField[] = Object.freeze([
  { fieldId: 'DECISION_JUSTIFICATION', kind: 'DECISION', path: 'justification', placeholder: TEXT_PLACEHOLDER },
  { fieldId: 'EXCEPTION_JUSTIFICATION', kind: 'EXCEPTION', path: 'justification', placeholder: TEXT_PLACEHOLDER },
  { fieldId: 'APPROVAL_REJECTION_REASON', kind: 'APPROVAL', path: 'reason', placeholder: TEXT_PLACEHOLDER },
  { fieldId: 'REMEDIATION_OWNER_SLOT', kind: 'REMEDIATION', path: 'ownerSlot', placeholder: OWNER_SLOT_PLACEHOLDER },
  { fieldId: 'REMEDIATION_INSTRUCTIONS_KEY', kind: 'REMEDIATION', path: 'instructionsKey', placeholder: INSTRUCTIONS_PLACEHOLDER },
].map((f) => Object.freeze(f as RedactableField)));

export type RedactionScope = 'FLAGGED' | 'ALL_TEXT';
export interface RedactedField { readonly recordId: string; readonly fieldId: RedactableFieldId }
export interface RedactionEntry { readonly recordId: string; readonly transformedFrom: { readonly recordId: string; readonly originalContentSha256: string; readonly originalSignatureStatus: typeof ORIGINAL_SIGNATURE_STATUS }; readonly transformedContentHash: string; readonly supersedes: { readonly recordId: string; readonly contentHash: string } | null; readonly index: number }
export interface RedactionPlan { readonly rebuilt: GovernanceRecord[]; readonly entries: RedactionEntry[]; readonly redacted: RedactedField[]; readonly cascaded: number }

const isRef = (o: unknown): o is { recordId: string; contentHash: string } =>
  o !== null && typeof o === 'object' && !Array.isArray(o) && typeof (o as { recordId?: unknown }).recordId === 'string' && typeof (o as { contentHash?: unknown }).contentHash === 'string';

/** Which fields of ONE record would be redacted under `scope`. A field already holding its placeholder is never redacted again (idempotent resume). Text is never returned: only ids and pattern names. */
export function selectFields(r: GovernanceRecord, scope: RedactionScope): Array<{ field: RedactableField; patterns: PersonalDataPattern[] }> {
  const out: Array<{ field: RedactableField; patterns: PersonalDataPattern[] }> = [];
  for (const f of REDACTABLE_FIELDS) {
    if (f.kind !== r.kind) continue;
    const v = (r.payload as Record<string, unknown>)[f.path];
    if (typeof v !== 'string' || v === f.placeholder) continue;
    const patterns = personalDataPatterns(v);
    if (scope === 'ALL_TEXT' || patterns.length > 0) out.push({ field: f, patterns });
  }
  return out;
}

function remap(v: JsonValue, map: ReadonlyMap<string, { from: string; to: string }>): { value: JsonValue; changed: boolean } {
  if (Array.isArray(v)) { let ch = false; const a = v.map((x) => { const r = remap(x, map); ch = ch || r.changed; return r.value; }); return { value: ch ? a : v, changed: ch }; }
  if (v !== null && typeof v === 'object') {
    if (isRef(v)) { const m = map.get(v.recordId); if (m && v.contentHash === m.from) return { value: { ...(v as Record<string, JsonValue>), contentHash: m.to }, changed: true }; }
    let ch = false; const o: Record<string, JsonValue> = {};
    for (const [k, x] of Object.entries(v)) { const r = remap(x as JsonValue, map); ch = ch || r.changed; o[k] = r.value; }
    return { value: ch ? o : v, changed: ch };
  }
  return { value: v, changed: false };
}

/** The request fingerprint of a rebuilt payload, by kind (the same functions the validators use). VERIFICATION's fingerprint covers no text and no hash: unchanged. */
function refingerprint(kind: RecordKind, p: Record<string, JsonValue>): string | null {
  const x = p as any;
  switch (kind) {
    case 'DECISION': return decisionFingerprint({ ...x, evidenceContentHash: x.evidence.contentHash });
    case 'APPROVAL': return approvalFingerprint(x);
    case 'EXCEPTION': return exceptionFingerprint({ ...x, decisionRecordId: x.decision.recordId, approvalRecordId: x.approval.recordId });
    case 'REMEDIATION': return remediationFingerprint({ ...x, verificationRecordId: x.verification ? x.verification.recordId : null });
    default: return null;
  }
}

/**
 * Plans the redaction of an item ledger. `records` are in ledger order (references point backwards). `redact(record)` decides which fields to redact in a record (pure). `prior` carries the original -> rebuilt
 * hashes of an earlier, interrupted pass (records already rewritten on disk are passed in `records` in their rebuilt form and are not rebuilt again; later originals still reference the old hash). Deterministic:
 * the same inputs always produce the same bytes, which is what makes a resumed pass idempotent.
 */
export function planFreeTextRedaction(records: readonly GovernanceRecord[], redact: (r: GovernanceRecord) => RedactableField[], prior: ReadonlyMap<string, { from: string; to: string }> = new Map()): { ok: true; value: RedactionPlan } | { ok: false; code: string } {
  const map = new Map(prior); const rebuilt: GovernanceRecord[] = []; const entries: RedactionEntry[] = []; const redacted: RedactedField[] = []; let cascaded = 0;
  const byId = new Map<string, GovernanceRecord>();
  for (let i = 0; i < records.length; i++) {
    const o = records[i];
    const fields = redact(o);
    let payload: Record<string, JsonValue> = { ...(o.payload as Record<string, JsonValue>) };
    let changed = false;
    for (const f of fields) { payload[f.path] = f.placeholder; changed = true; redacted.push({ recordId: o.recordId, fieldId: f.fieldId }); }
    const rm = remap(payload as JsonValue, map);
    const refChanged = rm.changed; if (rm.changed) payload = rm.value as Record<string, JsonValue>;
    let supersedes = o.supersedes; let supChanged = false;
    if (supersedes) { const m = map.get(supersedes.recordId); if (m && supersedes.contentHash === m.from) { supersedes = { recordId: supersedes.recordId, contentHash: m.to }; supChanged = true; } }
    if (!changed && !refChanged && !supChanged) { rebuilt.push(o); byId.set(o.recordId, o); continue; }
    const fp = refingerprint(o.kind, payload);
    if (fp !== null) payload.requestFingerprint = fp;
    payload.transformedFrom = { recordId: o.recordId, originalContentSha256: o.contentHash, originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS };
    const made = createGovernanceRecord({ kind: o.kind, idempotencyKey: o.idempotencyKey, createdAtUtc: o.createdAtUtc, actor: o.actor, payload, supersedes }, { payloadValidators: PAYLOAD_VALIDATORS });
    if (!made.ok) return { ok: false, code: `REBUILD_INVALID:${o.recordId}:${made.errors[0] ?? 'UNKNOWN'}` };
    if (made.value.recordId !== o.recordId) return { ok: false, code: `REBUILD_ID_CHANGED:${o.recordId}` };
    rebuilt.push(made.value); byId.set(o.recordId, made.value);
    map.set(o.recordId, { from: o.contentHash, to: made.value.contentHash });
    if (!changed) cascaded++;
    entries.push({ recordId: o.recordId, transformedFrom: { recordId: o.recordId, originalContentSha256: o.contentHash, originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS }, transformedContentHash: made.value.contentHash, supersedes: made.value.supersedes, index: i });
  }
  return { ok: true, value: { rebuilt, entries, redacted, cascaded } };
}

/** The rebuilt head of an item ledger: entries carry the new hashes; version + 1 (readers holding the old version must re-read); lastAtUtc kept. */
export function rebuiltHeadEntries<E extends { recordId: string; kind: string; contentHash: string }>(entries: readonly E[], rebuilt: readonly GovernanceRecord[]): E[] {
  const byId = new Map(rebuilt.map((r) => [r.recordId, r]));
  return entries.map((e) => ({ ...e, contentHash: (byId.get(e.recordId) as GovernanceRecord).contentHash }));
}

export interface RedactionCertificateBody {
  readonly v: typeof REDACTION_VERSION; readonly kind: 'ITEM_TEXT'; readonly rootRecordId: string; readonly state: 'PENDING' | 'COMPLETE'; readonly transformedAtUtc: string;
  readonly scope: RedactionScope; readonly classes: readonly string[]; readonly entries: readonly RedactionEntry[]; readonly redacted: readonly RedactedField[];
  readonly headBefore: { readonly version: number; readonly headHash: string }; readonly headAfter: { readonly version: number; readonly headHash: string };
  readonly disposition: 'ORIGINAL_OVERWRITTEN_IN_PLACE'; readonly provenance: 'TRANSFORMED_AFTER_ERASURE';
}
export const redactionDigestOf = (b: RedactionCertificateBody): string => contentHashOf(b as never);

export type ItemLedgerProvenance = 'ORIGINAL_SIGNED' | 'TRANSFORMED_AFTER_ERASURE';
export interface ItemLedgerVerdict { readonly provenance: ItemLedgerProvenance; readonly ok: boolean; readonly problems: readonly string[]; readonly signature: 'SYSTEM_SIGNATURE_VALID' | 'SYSTEM_SIGNATURE_INVALID' | 'NO_CERTIFICATE'; readonly keyProvenance: 'VERIFIED' | 'UNVERIFIED_KEY_PROVENANCE' | null; readonly originalSignatureStatus: typeof ORIGINAL_SIGNATURE_STATUS | null }
/**
 * What a stored item ledger claims about itself, checked against its certificate (C6.2): record validity, per-kind supersedes chain, certificate digest + system signature (purpose redaction-v1), every
 * entry's new hash / transformedFrom / chain position, every record that carries `transformedFrom` is certified, and the certificate is COMPLETE. The original signature never authenticates the content.
 */
export function verifyRedactedItemLedger(records: readonly GovernanceRecord[], cert: unknown, scopeDigest: string, opts: { trustedFingerprints?: readonly string[] } = {}): ItemLedgerVerdict {
  const problems: string[] = [];
  const marked = records.filter((r) => (r.payload as { transformedFrom?: unknown }).transformedFrom !== undefined);
  if (!cert) return { provenance: marked.length > 0 ? 'TRANSFORMED_AFTER_ERASURE' : 'ORIGINAL_SIGNED', ok: marked.length === 0, problems: marked.length > 0 ? ['CERTIFICATE_MISSING'] : [], signature: 'NO_CERTIFICATE', keyProvenance: null, originalSignatureStatus: marked.length > 0 ? ORIGINAL_SIGNATURE_STATUS : null };
  const c = cert as RedactionCertificateBody & { certificateDigest: string; signature: unknown };
  let sig: ItemLedgerVerdict['signature'] = 'SYSTEM_SIGNATURE_INVALID'; let kp: ItemLedgerVerdict['keyProvenance'] = null;
  try {
    const { certificateDigest, signature, ...rest } = c;
    if (certificateDigest !== redactionDigestOf(rest as RedactionCertificateBody)) problems.push('CERTIFICATE_DIGEST_MISMATCH');
    const v = verifyRedaction(certificateDigest, scopeDigest, signature, { trustedFingerprints: opts.trustedFingerprints });
    if (v.ok === true) { sig = 'SYSTEM_SIGNATURE_VALID'; kp = v.provenance as ItemLedgerVerdict['keyProvenance']; } else problems.push(`SIGNATURE:${(v as { code: string }).code}`);
    const byId = new Map(records.map((r) => [r.recordId, r]));
    for (const e of c.entries) {
      const r = byId.get(e.recordId);
      if (!r) { problems.push(`ENTRY_RECORD_MISSING:${e.recordId}`); continue; }
      const tf = (r.payload as { transformedFrom?: { recordId: string; originalContentSha256: string } }).transformedFrom;
      if (r.contentHash !== e.transformedContentHash) problems.push(`TRANSFORMED_HASH_MISMATCH:${e.recordId}`);
      if (!tf || tf.originalContentSha256 !== e.transformedFrom.originalContentSha256 || tf.recordId !== e.transformedFrom.recordId) problems.push(`TRANSFORMED_FROM_MISMATCH:${e.recordId}`);
      if (canonicalJson(r.supersedes as never) !== canonicalJson(e.supersedes as never)) problems.push(`CHAIN_POSITION_MISMATCH:${e.recordId}`);
    }
    for (const r of marked) if (!c.entries.some((e) => e.recordId === r.recordId)) problems.push(`MARKED_RECORD_NOT_CERTIFIED:${r.recordId}`);
    if (c.state !== 'COMPLETE') problems.push('MIGRATION_PENDING');
  } catch { problems.push('CERTIFICATE_MALFORMED'); }
  const sorted = [...new Set(problems)].sort();
  return { provenance: 'TRANSFORMED_AFTER_ERASURE', ok: sorted.length === 0 && sig === 'SYSTEM_SIGNATURE_VALID', problems: sorted, signature: sig, keyProvenance: kp, originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS };
}
