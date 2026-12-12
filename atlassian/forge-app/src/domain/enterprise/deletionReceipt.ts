/**
 * Privacy-safe deletion receipt (R76). Pure, platform-free. A receipt states the authorised SCOPE of an operation, the VERIFIED RESULT of an independent re-enumeration of the
 * storage population after the operation, and the UNRESOLVED LIMITATIONS. It carries COUNTS ONLY per storage family (family labels are static registry names): no key, no record id,
 * no run id, no value, no actor reference, no account id. It is returned to the authorised caller as a downloadable JSON document and is NOT persisted by the app (a stored receipt
 * after complete deletion would itself be a new stored record).
 *
 * `contentHash` is the SHA-256 of the canonical JSON of the body. It lets a later reader detect that the receipt was altered after issue; on its own it is not an authenticity proof (anyone can
 * recompute it for a forged body). R76 continuation A adds an optional Ed25519 `signature` block over the contentHash (receiptSignature.ts: trust limits stated there and in `statements`), a
 * `deletionState` (deletionCoverage.ts), per-family enumeration `coverage` and a `verification` block (direct-key and multi-pass evidence). All three are optional and counts-only: a field that
 * is absent is not emitted, so an older caller's body differs only by the (extended) fixed statements. NEVER claims physical destruction.
 */
import { canonicalJson, sha256Hex, parseUtcIso } from './canonical';
import { CONSISTENCY_STATEMENTS, DELETION_STATES, ENUMERATION_COVERAGE, type DeletionState, type EnumerationCoverage } from './deletionCoverage';
import { checkRevocation, verifyReceiptSignature, signReceiptHash, type ReceiptSignature } from './receiptSignature';

export const DELETION_RECEIPT_SCHEMA = 'ft.deletion-receipt.v1' as const;
export type ReceiptOperation = 'COMPLETE_DELETION' | 'SELECTIVE_DELETION' | 'IDENTITY_ERASURE';
export type ReceiptResult = 'ALL_ENUMERATED_FAMILIES_EMPTY' | 'SCOPE_VERIFIED' | 'IDENTITY_ERASURE_VERIFIED' | 'RECORDS_REMAIN_RERUN_REQUIRED' | 'NOT_FULLY_ENUMERATED' | 'ERASURE_INCOMPLETE';
export type FamilyVerdict = 'EMPTY' | 'REMAINING' | 'NOT_ENUMERABLE' | 'RETAINED_OUT_OF_SCOPE';
/** Counts per storage family label; null = the family could not be enumerated (never read as zero). */
export interface PopulationCounts { families: Record<string, number | null>; /** Per-family enumeration outcome of THIS pass (absent for callers that predate it). */ coverage?: Record<string, EnumerationCoverage>; /** Why a family could not be enumerated (error code per family; present only when at least one failed). Diagnostic: never part of a receipt verdict. */ codes?: Record<string, string> }
export interface ReceiptFamilyRow { family: string; before: number | null; after: number | null; verdict: FamilyVerdict; coverage?: EnumerationCoverage }
/** Counts-only evidence of HOW completeness was checked (no keys, no identifiers). */
export interface VerificationBlock { listingPasses: number; settleMs: number; directKeysChecked: number; directKeysPresent: number; manifestKeys: number; manifestComplete: boolean; secretsChecked: number; secretsPresent: number; signingKeyDeleted: boolean | null }
export interface ReceiptLimitation { code: string; family?: string; count?: number }
export interface DeletionReceiptBody {
  schema: typeof DELETION_RECEIPT_SCHEMA; operation: ReceiptOperation; issuedAtUtc: string;
  scope: Record<string, string | number | boolean | null>;
  result: ReceiptResult; families: ReceiptFamilyRow[]; limitations: ReceiptLimitation[]; scopeNotes: string[]; statements: string[];
  deletionState?: DeletionState; verification?: VerificationBlock;
  /** R76F (C6.1): per identity record class, the erasure state. Only ERASED (or a documented RETENTION_EXCEPTION) is complete; EXPORT_REDACTION / NOT_PROTECTED / NOT_ASSESSED are not. */
  classStates?: ReceiptClassState[];
}
export interface ReceiptClassState { classId: string; state: string; remaining: number | null; complete: boolean | null }
export interface DeletionReceipt extends DeletionReceiptBody { hashAlgorithm: 'sha256-canonical-json'; contentHash: string; signature?: ReceiptSignature }

const LABEL = /^[A-Za-z0-9_:.\-#]{1,80}$/;
export const RECEIPT_STATEMENTS: readonly string[] = Object.freeze([
  'This receipt holds counts only. It contains no keys, record identifiers, values, account identifiers or personal data.',
  'contentHash detects later alteration of this document. On its own it does not authenticate the issuer and does not prove that the deletion happened independently of the platform.',
  'If a signature block is present it is an Ed25519 signature over contentHash. It proves the body is unchanged and was signed by the holder of the embedded key; it authenticates that key only if its fingerprint is compared with a value obtained independently. A signature does not prove that data was physically destroyed.',
  'The verification re-enumerated the listed storage families through the app\'s own storage adapter; platform backups, replicas and retention are outside the app and are not covered.',
  ...CONSISTENCY_STATEMENTS,
  'The app does not keep a copy of this receipt. Keep the downloaded file; if it is lost the app cannot reissue it.',
]);

const stableScope = (scope: DeletionReceiptBody['scope']) => {
  for (const [k, v] of Object.entries(scope)) { if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(k) || !(v === null || typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && /^[A-Z0-9_]{1,40}$/.test(v)))) throw new Error('RECEIPT_SCOPE_INVALID'); }
  return scope;
};
const hashOf = (body: DeletionReceiptBody) => sha256Hex(canonicalJson(body));
const seal = (body: DeletionReceiptBody): DeletionReceipt => {
  for (const f of body.families) if (!LABEL.test(f.family)) throw new Error('RECEIPT_FAMILY_LABEL_INVALID');
  for (const l of body.limitations) if (!LABEL.test(l.code) || (l.family !== undefined && !LABEL.test(l.family))) throw new Error('RECEIPT_LIMITATION_INVALID');
  return { ...body, hashAlgorithm: 'sha256-canonical-json', contentHash: hashOf(body) };
};
const iso = (nowMs: number) => new Date(nowMs).toISOString();
const labels = (b: PopulationCounts, a: PopulationCounts) => [...new Set([...Object.keys(b.families), ...Object.keys(a.families)])].sort();
const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** Row of one family: the verdict comes from the count, the coverage (when the pass supplied one) from how the count was obtained. A page-limited listing is a LOWER bound, never an empty family. */
const rowOf = (f: string, before: number | null, after: number | null, cov: EnumerationCoverage | undefined, nonEmpty: FamilyVerdict): ReceiptFamilyRow => {
  const verdict: FamilyVerdict = after === null || cov === 'NOT_ENUMERABLE' ? 'NOT_ENUMERABLE' : after === 0 && cov !== 'ENUMERATED_PAGE_LIMIT' ? 'EMPTY' : after === 0 ? 'NOT_ENUMERABLE' : nonEmpty;
  return { family: f, before, after, verdict, ...(cov ? { coverage: cov } : {}) };
};
const verificationLimitations = (v: VerificationBlock | undefined): ReceiptLimitation[] => {
  if (!v) return [];
  const out: ReceiptLimitation[] = [];
  if (v.listingPasses < 2) out.push({ code: 'SINGLE_LISTING_PASS', count: v.listingPasses });
  if (v.directKeysPresent > 0) out.push({ code: 'DIRECT_KEYS_STILL_PRESENT', count: v.directKeysPresent });
  if (!v.manifestComplete) out.push({ code: 'MANIFEST_BOUND_REACHED', count: v.manifestKeys });
  if (v.secretsPresent > 0) out.push({ code: 'SECRETS_STILL_PRESENT', count: v.secretsPresent });
  if (v.secretsChecked === 0) out.push({ code: 'SECRETS_NOT_VERIFIED' });
  if (v.signingKeyDeleted === false) out.push({ code: 'SIGNING_KEY_NOT_DELETED' });
  return out;
};
const NOT_PROVEN_CODES = new Set(['FAMILY_NOT_ENUMERABLE', 'ENUMERATION_PAGE_LIMIT', 'MANIFEST_BOUND_REACHED', 'SINGLE_LISTING_PASS', 'SECRETS_NOT_VERIFIED', 'LEGACY_RECORDS_NOT_PROVEN']);
const validVerification = (v: VerificationBlock | undefined): VerificationBlock | undefined => {
  if (!v) return undefined;
  for (const k of ['listingPasses', 'settleMs', 'directKeysChecked', 'directKeysPresent', 'manifestKeys', 'secretsChecked', 'secretsPresent'] as const) if (!Number.isInteger(v[k]) || v[k] < 0) throw new Error('RECEIPT_VERIFICATION_INVALID');
  if (typeof v.manifestComplete !== 'boolean' || !(v.signingKeyDeleted === null || typeof v.signingKeyDeleted === 'boolean')) throw new Error('RECEIPT_VERIFICATION_INVALID');
  return { listingPasses: v.listingPasses, settleMs: v.settleMs, directKeysChecked: v.directKeysChecked, directKeysPresent: v.directKeysPresent, manifestKeys: v.manifestKeys, manifestComplete: v.manifestComplete, secretsChecked: v.secretsChecked, secretsPresent: v.secretsPresent, signingKeyDeleted: v.signingKeyDeleted };
};
export const stateOfResult = (r: ReceiptResult): DeletionState => (r === 'ALL_ENUMERATED_FAMILIES_EMPTY' ? 'COMPLETE_VERIFIED_DELETION' : r === 'NOT_FULLY_ENUMERATED' ? 'IDENTIFIED_RECORD_DELETION' : 'PARTIAL_DELETION');

/** Complete deletion: every enumerated family must be EMPTY after; a family that could not be enumerated (or only to a page limit) is a limitation, never 'deleted'. With a `verification` block the receipt also needs two listing passes, direct reads of every known key, a complete manifest and absent secrets before it can read ALL_ENUMERATED_FAMILIES_EMPTY. */
export function buildCompleteDeletionReceipt(i: { before: PopulationCounts; after: PopulationCounts; nowMs: number; scopeNotes?: string[]; verification?: VerificationBlock; /** Facts the caller established that bound the claim (for example LEGACY_RECORDS_NOT_PROVEN). */ extraLimitations?: ReceiptLimitation[] }): DeletionReceipt {
  const families: ReceiptFamilyRow[] = []; const limitations: ReceiptLimitation[] = [];
  for (const f of labels(i.before, i.after)) {
    const before = num(i.before.families[f]), after = num(i.after.families[f]);
    const row = rowOf(f, before, after, i.after.coverage?.[f], 'REMAINING');
    families.push(row);
    if (row.coverage === 'ENUMERATED_PAGE_LIMIT') limitations.push({ code: 'ENUMERATION_PAGE_LIMIT', family: f, ...(after !== null ? { count: after } : {}) });
    else if (row.verdict === 'NOT_ENUMERABLE') limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: f });
    if (row.verdict === 'REMAINING') limitations.push({ code: 'RECORDS_REMAIN_OR_WRITTEN_DURING_DELETION_RERUN_REQUIRED', family: f, count: after as number });
  }
  const verification = validVerification(i.verification);
  limitations.push(...verificationLimitations(verification), ...(i.extraLimitations ?? []));
  const result: ReceiptResult = limitations.some((l) => NOT_PROVEN_CODES.has(l.code)) ? 'NOT_FULLY_ENUMERATED' : limitations.length > 0 ? 'RECORDS_REMAIN_RERUN_REQUIRED' : 'ALL_ENUMERATED_FAMILIES_EMPTY';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'COMPLETE_DELETION', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'ALL_REGISTERED_FAMILIES' }), result, families, limitations, scopeNotes: i.scopeNotes ?? [], statements: [...RECEIPT_STATEMENTS],
    ...(verification ? { deletionState: stateOfResult(result), verification } : {}) });
}

/** Selective deletion (oldest runs / tranche): retained families are expected; the scope is verified by the authorised run keys remaining (null = not enumerable). */
export function buildSelectiveDeletionReceipt(i: { before: PopulationCounts; after: PopulationCounts; authorisedRunCount: number; runsStillToDelete: number; authorisedKeysRemaining: number | null; nowMs: number; scopeNotes?: string[]; verification?: VerificationBlock }): DeletionReceipt {
  const families: ReceiptFamilyRow[] = []; const limitations: ReceiptLimitation[] = [];
  for (const f of labels(i.before, i.after)) {
    const before = num(i.before.families[f]), after = num(i.after.families[f]);
    const row = rowOf(f, before, after, i.after.coverage?.[f], 'RETAINED_OUT_OF_SCOPE'); const verdict = row.verdict;
    families.push(row);
    if (verdict === 'NOT_ENUMERABLE') limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: f });
    if (before !== null && after !== null && after > before) limitations.push({ code: 'COUNT_INCREASED_DURING_OPERATION', family: f, count: after - before });
  }
  const left = num(i.authorisedKeysRemaining);
  if (left === null) limitations.push({ code: 'AUTHORISED_SCOPE_NOT_ENUMERABLE' });
  else if (left > 0) limitations.push({ code: 'AUTHORISED_RECORDS_REMAIN_RERUN_REQUIRED', count: left });
  if (i.runsStillToDelete > 0) limitations.push({ code: 'FURTHER_RUNS_NOT_IN_SCOPE', count: i.runsStillToDelete });
  const verification = validVerification(i.verification);
  limitations.push(...verificationLimitations(verification).filter((l) => l.code === 'DIRECT_KEYS_STILL_PRESENT' || l.code === 'MANIFEST_BOUND_REACHED'));
  const blocking = limitations.filter((l) => l.code !== 'FURTHER_RUNS_NOT_IN_SCOPE' && l.code !== 'COUNT_INCREASED_DURING_OPERATION');
  const result: ReceiptResult = blocking.some((l) => l.code === 'FAMILY_NOT_ENUMERABLE' || l.code === 'AUTHORISED_SCOPE_NOT_ENUMERABLE' || l.code === 'MANIFEST_BOUND_REACHED') ? 'NOT_FULLY_ENUMERATED' : blocking.length > 0 || limitations.some((l) => l.code === 'COUNT_INCREASED_DURING_OPERATION') ? 'RECORDS_REMAIN_RERUN_REQUIRED' : 'SCOPE_VERIFIED';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'SELECTIVE_DELETION', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'AUTHORISED_RUNS_OLDEST_FIRST', authorisedRunCount: i.authorisedRunCount, runsStillToDelete: i.runsStillToDelete }), result, families, limitations, scopeNotes: i.scopeNotes ?? [], statements: [...RECEIPT_STATEMENTS], ...(verification ? { deletionState: 'PARTIAL_DELETION' as DeletionState, verification } : {}) });
}

export interface ErasureSummaryItem { status: string; linkRemoved: boolean }
/** Identity erasure: accepts the per-record erasure result summaries (status + linkRemoved only; ids are never read) and a re-enumeration of the actor link family and of the records still carrying a pseudonym. */
export function buildIdentityErasureReceipt(i: {
  results: readonly ErasureSummaryItem[]; linksBefore: number | null; linksAfter: number | null; recordsStillAttributedAfter: number | null; nowMs: number;
  /** R76 B (optional, additive): per-status counts when the per-record results are not kept (a resumable job keeps counters only). */
  tally?: Readonly<Record<string, number>>;
  /** Optional: remaining operational-ledger cells naming the erased reference after the operation (null = not enumerable). Omitted = location not reported. */
  ledgerCellsStillAttributedAfter?: number | null;
  /** Optional: occurrences of the reference INSIDE hashed record payloads (not erasable without breaking a chain). null = not enumerable. Omitted = location not reported. */
  payloadReferencesAfter?: number | null;
  /** Optional: remaining entries of the delegated role-assignment ledger naming the erased reference (null = not enumerable). Omitted = location not reported. */
  roleEntriesStillAttributedAfter?: number | null;
  /** R76F: per-class erasure states (see identityErasureService.classStatesOf). */
  classStates?: readonly ReceiptClassState[];
  /** Optional: the scope of the request as a closed vocabulary (SELF / LISTED / ALL); the receipt never names an identity. */
  targetKind?: 'SELF' | 'LISTED' | 'ALL' | 'CLOSED_ACCOUNT';
}): DeletionReceipt {
  const tally: Record<string, number> = { ...(i.tally ?? {}) };
  for (const r of i.results) { const s = /^[A-Z_]{1,32}$/.test(r.status) ? r.status : 'INVALID'; tally[s] = (tally[s] ?? 0) + 1; }
  const families: ReceiptFamilyRow[] = Object.keys(tally).sort().map((s) => ({ family: `ERASURE_STATUS:${s}`, before: null, after: tally[s], verdict: 'RETAINED_OUT_OF_SCOPE' as FamilyVerdict }));
  const la = num(i.linksAfter), ra = num(i.recordsStillAttributedAfter);
  families.push({ family: 'ACTOR_LINK', before: num(i.linksBefore), after: la, verdict: la === null ? 'NOT_ENUMERABLE' : la === 0 ? 'EMPTY' : 'REMAINING' });
  families.push({ family: 'RECORDS_STILL_ATTRIBUTED', before: null, after: ra, verdict: ra === null ? 'NOT_ENUMERABLE' : ra === 0 ? 'EMPTY' : 'REMAINING' });
  if (i.ledgerCellsStillAttributedAfter !== undefined) { const v = num(i.ledgerCellsStillAttributedAfter); families.push({ family: 'LEDGER_CELLS_STILL_ATTRIBUTED', before: null, after: v, verdict: v === null ? 'NOT_ENUMERABLE' : v === 0 ? 'EMPTY' : 'REMAINING' }); }
  if (i.payloadReferencesAfter !== undefined) { const v = num(i.payloadReferencesAfter); families.push({ family: 'HASHED_PAYLOAD_REFERENCES', before: null, after: v, verdict: v === null ? 'NOT_ENUMERABLE' : v === 0 ? 'EMPTY' : 'RETAINED_OUT_OF_SCOPE' }); }
  if (i.roleEntriesStillAttributedAfter !== undefined) { const v = num(i.roleEntriesStillAttributedAfter); families.push({ family: 'ROLE_ENTRIES_STILL_ATTRIBUTED', before: null, after: v, verdict: v === null ? 'NOT_ENUMERABLE' : v === 0 ? 'EMPTY' : 'REMAINING' }); }
  const limitations: ReceiptLimitation[] = [];
  if (i.roleEntriesStillAttributedAfter !== undefined) { const v = num(i.roleEntriesStillAttributedAfter); if (v === null) limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: 'ROLE_ENTRIES_STILL_ATTRIBUTED' }); else if (v > 0) limitations.push({ code: 'ROLE_ENTRIES_REMAIN_RERUN_REQUIRED', family: 'ROLE_ENTRIES_STILL_ATTRIBUTED', count: v }); }
  if (i.ledgerCellsStillAttributedAfter !== undefined) { const v = num(i.ledgerCellsStillAttributedAfter); if (v === null) limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: 'LEDGER_CELLS_STILL_ATTRIBUTED' }); else if (v > 0) limitations.push({ code: 'LEDGER_REFERENCES_REMAIN_RERUN_REQUIRED', family: 'LEDGER_CELLS_STILL_ATTRIBUTED', count: v }); }
  if (i.payloadReferencesAfter !== undefined) { const v = num(i.payloadReferencesAfter); if (v === null) limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: 'HASHED_PAYLOAD_REFERENCES' }); else if (v > 0) limitations.push({ code: 'HASHED_PAYLOAD_REFERENCE_NOT_ERASABLE', family: 'HASHED_PAYLOAD_REFERENCES', count: v }); }
  if (la === null) limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: 'ACTOR_LINK' }); else if (la > 0) limitations.push({ code: 'LINKS_REMAIN_RERUN_REQUIRED', family: 'ACTOR_LINK', count: la });
  if (ra === null) limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: 'RECORDS_STILL_ATTRIBUTED' }); else if (ra > 0) limitations.push({ code: 'RECORDS_REMAIN_ATTRIBUTED_RERUN_REQUIRED', family: 'RECORDS_STILL_ATTRIBUTED', count: ra });
  for (const bad of ['CONFLICT', 'INVALID', 'NOT_FOUND']) if (tally[bad]) limitations.push({ code: `ERASURE_${bad}`, count: tally[bad] });
  for (const c of i.classStates ?? []) if (c.complete === false) limitations.push({ code: 'CLASS_NOT_ERASED', family: c.classId, ...(c.remaining !== null ? { count: c.remaining } : {}) });   // R76F: EXPORT_REDACTION / NOT_PROTECTED are never complete
  const notEnum = limitations.some((l) => l.code === 'FAMILY_NOT_ENUMERABLE');
  const result: ReceiptResult = notEnum ? 'NOT_FULLY_ENUMERATED' : limitations.length > 0 ? 'ERASURE_INCOMPLETE' : 'IDENTITY_ERASURE_VERIFIED';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'IDENTITY_ERASURE', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'ACTOR_ATTRIBUTION', erasureRequests: Object.values(tally).reduce((a, b) => a + b, 0), ...(i.targetKind ? { target: i.targetKind } : {}) }), result, families, limitations, ...(i.classStates ? { classStates: i.classStates.map((c) => ({ ...c })) } : {}), scopeNotes: ['Erasure unattributes governance records; their content hashes are unchanged by design. Separation-of-duties evidence that depended on the erased pseudonym can no longer be re-derived.'], statements: [...RECEIPT_STATEMENTS] });
}

export type ReceiptVerification = { ok: true } | { ok: false; code: 'RECEIPT_MALFORMED' | 'RECEIPT_HASH_MISMATCH' };
const RESULTS = ['ALL_ENUMERATED_FAMILIES_EMPTY', 'SCOPE_VERIFIED', 'IDENTITY_ERASURE_VERIFIED', 'RECORDS_REMAIN_RERUN_REQUIRED', 'NOT_FULLY_ENUMERATED', 'ERASURE_INCOMPLETE'];
const OPERATIONS = ['COMPLETE_DELETION', 'SELECTIVE_DELETION', 'IDENTITY_ERASURE'];
const VERDICTS = ['EMPTY', 'REMAINING', 'NOT_ENUMERABLE', 'RETAINED_OUT_OF_SCOPE'];
const isCount = (v: unknown) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0);
/** Schema check of a parsed receipt (shape only; the hash and signature are separate checks). Returns the list of violations. */
export function receiptShapeErrors(r: unknown): string[] {
  const e: string[] = []; const b = r as Record<string, any>;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return ['NOT_AN_OBJECT'];
  if (b.schema !== DELETION_RECEIPT_SCHEMA) e.push('SCHEMA');
  if (!OPERATIONS.includes(b.operation)) e.push('OPERATION'); if (!RESULTS.includes(b.result)) e.push('RESULT');
  if (parseUtcIso(b.issuedAtUtc) === null) e.push('ISSUED_AT');
  if (!b.scope || typeof b.scope !== 'object' || Array.isArray(b.scope)) e.push('SCOPE');
  if (!Array.isArray(b.families) || !b.families.every((f: any) => f && typeof f.family === 'string' && LABEL.test(f.family) && isCount(f.before) && isCount(f.after) && VERDICTS.includes(f.verdict) && (f.coverage === undefined || ENUMERATION_COVERAGE.includes(f.coverage)))) e.push('FAMILIES');
  if (!Array.isArray(b.limitations) || !b.limitations.every((l: any) => l && typeof l.code === 'string' && LABEL.test(l.code))) e.push('LIMITATIONS');
  if (!Array.isArray(b.scopeNotes) || !b.scopeNotes.every((x: unknown) => typeof x === 'string')) e.push('SCOPE_NOTES');
  if (!Array.isArray(b.statements) || b.statements.length === 0 || !b.statements.every((x: unknown) => typeof x === 'string')) e.push('STATEMENTS');
  if (b.classStates !== undefined && !(Array.isArray(b.classStates) && b.classStates.every((c: any) => c && typeof c.classId === 'string' && LABEL.test(c.classId) && typeof c.state === 'string' && /^[A-Z_]{1,40}$/.test(c.state) && isCount(c.remaining) && (c.complete === null || typeof c.complete === 'boolean')))) e.push('CLASS_STATES');
  if (b.deletionState !== undefined && !(DELETION_STATES as readonly string[]).includes(b.deletionState)) e.push('DELETION_STATE');
  return e;
}
/** Recompute the content hash of a receipt (as parsed from the downloaded file). Detects alteration; does not authenticate the issuer (see verifyDeletionReceiptFull for the signature). */
export function verifyDeletionReceipt(r: unknown): ReceiptVerification {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  const { contentHash, hashAlgorithm, signature: _signature, ...body } = r as Record<string, unknown>;
  void _signature;
  if (body.schema !== DELETION_RECEIPT_SCHEMA || hashAlgorithm !== 'sha256-canonical-json' || typeof contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(contentHash)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  let h: string; try { h = sha256Hex(canonicalJson(body)); } catch { return { ok: false, code: 'RECEIPT_MALFORMED' }; }
  return h === contentHash ? { ok: true } : { ok: false, code: 'RECEIPT_HASH_MISMATCH' };
}

/** Adds a signature over the content hash. The receipt body (and so the hash) is unchanged; a receipt can be signed once, by one key. */
export function signDeletionReceipt(receipt: DeletionReceipt, key: { seedHex: string; generation: number }): DeletionReceipt {
  if (receipt.signature !== undefined) throw new Error('RECEIPT_ALREADY_SIGNED');
  return { ...receipt, signature: signReceiptHash(receipt.contentHash, key.seedHex, key.generation) };
}

export type FullReceiptVerdict =
  | { ok: true; integrity: 'HASH_VERIFIED'; signature: 'VALID' | 'ABSENT'; keyId?: string; fingerprint?: string; revocation?: 'NOT_LISTED' | 'SIGNED_BEFORE_REVOCATION' | 'NOT_CHECKED' }
  | { ok: false; code: 'RECEIPT_MALFORMED' | 'RECEIPT_SCHEMA_INVALID' | 'RECEIPT_HASH_MISMATCH' | 'SIGNATURE_REQUIRED' | 'SIGNATURE_MALFORMED' | 'SIGNATURE_KEY_ID_MISMATCH' | 'SIGNATURE_FINGERPRINT_MISMATCH' | 'SIGNATURE_INVALID' | 'KEY_FINGERPRINT_NOT_TRUSTED' | 'KEY_REVOKED' | 'REVOCATION_LIST_INVALID'; detail?: string[] };
/** Schema, hash, signature, optional out-of-band fingerprint and optional revocation list; offline, no network. tools/verify_deletion_receipt.mjs implements the same checks without importing this repository. */
export function verifyDeletionReceiptFull(r: unknown, o: { trustedFingerprint?: string; revocations?: unknown; strictRevocation?: boolean; requireSignature?: boolean } = {}): FullReceiptVerdict {
  const h = verifyDeletionReceipt(r); if (h.ok === false) return { ok: false, code: h.code };
  const shape = receiptShapeErrors(r); if (shape.length > 0) return { ok: false, code: 'RECEIPT_SCHEMA_INVALID', detail: shape };
  const rec = r as DeletionReceipt;
  if (rec.signature === undefined) return o.requireSignature || o.trustedFingerprint !== undefined ? { ok: false, code: 'SIGNATURE_REQUIRED' } : { ok: true, integrity: 'HASH_VERIFIED', signature: 'ABSENT' };
  const sv = verifyReceiptSignature(rec.contentHash, rec.signature, o.trustedFingerprint !== undefined ? { trustedFingerprint: o.trustedFingerprint } : {});
  if (sv.ok === false) return { ok: false, code: sv.code };
  if (o.revocations === undefined) return { ok: true, integrity: 'HASH_VERIFIED', signature: 'VALID', keyId: sv.keyId, fingerprint: sv.fingerprint, revocation: 'NOT_CHECKED' };
  const rv = checkRevocation(sv.keyId, rec.issuedAtUtc, o.revocations, o.strictRevocation === true);
  if (rv.ok === false) return { ok: false, code: rv.code };
  return { ok: true, integrity: 'HASH_VERIFIED', signature: 'VALID', keyId: sv.keyId, fingerprint: sv.fingerprint, revocation: rv.revoked ? 'SIGNED_BEFORE_REVOCATION' : 'NOT_LISTED' };
}
