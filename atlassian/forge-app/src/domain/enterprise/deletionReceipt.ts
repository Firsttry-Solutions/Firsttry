/**
 * Privacy-safe deletion receipt (R76). Pure, platform-free. A receipt states the authorised SCOPE of an operation, the VERIFIED RESULT of an independent re-enumeration of the
 * storage population after the operation, and the UNRESOLVED LIMITATIONS. It carries COUNTS ONLY per storage family (family labels are static registry names): no key, no record id,
 * no run id, no value, no actor reference, no account id. It is returned to the authorised caller as a downloadable JSON document and is NOT persisted by the app (a stored receipt
 * after complete deletion would itself be a new stored record).
 *
 * `contentHash` is the SHA-256 of the canonical JSON of the body. It lets a later reader detect that the receipt was altered after issue. It does NOT prove that the underlying
 * deletion happened independently of the platform, and it is not signed: anyone holding the receipt can recompute it for a forged body (see `statements`).
 */
import { canonicalJson, sha256Hex } from './canonical';

export const DELETION_RECEIPT_SCHEMA = 'ft.deletion-receipt.v1' as const;
export type ReceiptOperation = 'COMPLETE_DELETION' | 'SELECTIVE_DELETION' | 'IDENTITY_ERASURE';
export type ReceiptResult = 'ALL_ENUMERATED_FAMILIES_EMPTY' | 'SCOPE_VERIFIED' | 'IDENTITY_ERASURE_VERIFIED' | 'RECORDS_REMAIN_RERUN_REQUIRED' | 'NOT_FULLY_ENUMERATED' | 'ERASURE_INCOMPLETE';
export type FamilyVerdict = 'EMPTY' | 'REMAINING' | 'NOT_ENUMERABLE' | 'RETAINED_OUT_OF_SCOPE';
/** Counts per storage family label; null = the family could not be enumerated (never read as zero). */
export interface PopulationCounts { families: Record<string, number | null> }
export interface ReceiptFamilyRow { family: string; before: number | null; after: number | null; verdict: FamilyVerdict }
export interface ReceiptLimitation { code: string; family?: string; count?: number }
export interface DeletionReceiptBody {
  schema: typeof DELETION_RECEIPT_SCHEMA; operation: ReceiptOperation; issuedAtUtc: string;
  scope: Record<string, string | number | boolean | null>;
  result: ReceiptResult; families: ReceiptFamilyRow[]; limitations: ReceiptLimitation[]; scopeNotes: string[]; statements: string[];
}
export interface DeletionReceipt extends DeletionReceiptBody { hashAlgorithm: 'sha256-canonical-json'; contentHash: string }

const LABEL = /^[A-Za-z0-9_:.\-#]{1,80}$/;
export const RECEIPT_STATEMENTS: readonly string[] = Object.freeze([
  'This receipt holds counts only. It contains no keys, record identifiers, values, account identifiers or personal data.',
  'contentHash detects later alteration of this document. It is not a signature and does not prove that the deletion happened independently of the platform.',
  'The verification re-enumerated the listed storage families through the app\'s own storage adapter; platform backups, replicas and retention are outside the app and are not covered.',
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

/** Complete deletion: every enumerated family must be EMPTY after; a family that could not be enumerated is a limitation, never 'deleted'. */
export function buildCompleteDeletionReceipt(i: { before: PopulationCounts; after: PopulationCounts; nowMs: number; scopeNotes?: string[] }): DeletionReceipt {
  const families: ReceiptFamilyRow[] = []; const limitations: ReceiptLimitation[] = [];
  for (const f of labels(i.before, i.after)) {
    const before = num(i.before.families[f]), after = num(i.after.families[f]);
    const verdict: FamilyVerdict = after === null ? 'NOT_ENUMERABLE' : after === 0 ? 'EMPTY' : 'REMAINING';
    families.push({ family: f, before, after, verdict });
    if (verdict === 'NOT_ENUMERABLE') limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: f });
    if (verdict === 'REMAINING') limitations.push({ code: 'RECORDS_REMAIN_OR_WRITTEN_DURING_DELETION_RERUN_REQUIRED', family: f, count: after as number });
  }
  const result: ReceiptResult = limitations.some((l) => l.code === 'FAMILY_NOT_ENUMERABLE') ? 'NOT_FULLY_ENUMERATED' : limitations.length > 0 ? 'RECORDS_REMAIN_RERUN_REQUIRED' : 'ALL_ENUMERATED_FAMILIES_EMPTY';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'COMPLETE_DELETION', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'ALL_REGISTERED_FAMILIES' }), result, families, limitations, scopeNotes: i.scopeNotes ?? [], statements: [...RECEIPT_STATEMENTS] });
}

/** Selective deletion (oldest runs / tranche): retained families are expected; the scope is verified by the authorised run keys remaining (null = not enumerable). */
export function buildSelectiveDeletionReceipt(i: { before: PopulationCounts; after: PopulationCounts; authorisedRunCount: number; runsStillToDelete: number; authorisedKeysRemaining: number | null; nowMs: number; scopeNotes?: string[] }): DeletionReceipt {
  const families: ReceiptFamilyRow[] = []; const limitations: ReceiptLimitation[] = [];
  for (const f of labels(i.before, i.after)) {
    const before = num(i.before.families[f]), after = num(i.after.families[f]);
    const verdict: FamilyVerdict = after === null ? 'NOT_ENUMERABLE' : after === 0 ? 'EMPTY' : 'RETAINED_OUT_OF_SCOPE';
    families.push({ family: f, before, after, verdict });
    if (verdict === 'NOT_ENUMERABLE') limitations.push({ code: 'FAMILY_NOT_ENUMERABLE', family: f });
    if (before !== null && after !== null && after > before) limitations.push({ code: 'COUNT_INCREASED_DURING_OPERATION', family: f, count: after - before });
  }
  const left = num(i.authorisedKeysRemaining);
  if (left === null) limitations.push({ code: 'AUTHORISED_SCOPE_NOT_ENUMERABLE' });
  else if (left > 0) limitations.push({ code: 'AUTHORISED_RECORDS_REMAIN_RERUN_REQUIRED', count: left });
  if (i.runsStillToDelete > 0) limitations.push({ code: 'FURTHER_RUNS_NOT_IN_SCOPE', count: i.runsStillToDelete });
  const blocking = limitations.filter((l) => l.code !== 'FURTHER_RUNS_NOT_IN_SCOPE' && l.code !== 'COUNT_INCREASED_DURING_OPERATION');
  const result: ReceiptResult = blocking.some((l) => l.code === 'FAMILY_NOT_ENUMERABLE' || l.code === 'AUTHORISED_SCOPE_NOT_ENUMERABLE') ? 'NOT_FULLY_ENUMERATED' : blocking.length > 0 || limitations.some((l) => l.code === 'COUNT_INCREASED_DURING_OPERATION') ? 'RECORDS_REMAIN_RERUN_REQUIRED' : 'SCOPE_VERIFIED';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'SELECTIVE_DELETION', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'AUTHORISED_RUNS_OLDEST_FIRST', authorisedRunCount: i.authorisedRunCount, runsStillToDelete: i.runsStillToDelete }), result, families, limitations, scopeNotes: i.scopeNotes ?? [], statements: [...RECEIPT_STATEMENTS] });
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
  const notEnum = limitations.some((l) => l.code === 'FAMILY_NOT_ENUMERABLE');
  const result: ReceiptResult = notEnum ? 'NOT_FULLY_ENUMERATED' : limitations.length > 0 ? 'ERASURE_INCOMPLETE' : 'IDENTITY_ERASURE_VERIFIED';
  return seal({ schema: DELETION_RECEIPT_SCHEMA, operation: 'IDENTITY_ERASURE', issuedAtUtc: iso(i.nowMs), scope: stableScope({ population: 'ACTOR_ATTRIBUTION', erasureRequests: Object.values(tally).reduce((a, b) => a + b, 0), ...(i.targetKind ? { target: i.targetKind } : {}) }), result, families, limitations, scopeNotes: ['Erasure unattributes governance records; their content hashes are unchanged by design. Separation-of-duties evidence that depended on the erased pseudonym can no longer be re-derived.'], statements: [...RECEIPT_STATEMENTS] });
}

export type ReceiptVerification = { ok: true } | { ok: false; code: 'RECEIPT_MALFORMED' | 'RECEIPT_HASH_MISMATCH' };
/** Recompute the content hash of a receipt (as parsed from the downloaded file). Detects alteration; does not authenticate the issuer. */
export function verifyDeletionReceipt(r: unknown): ReceiptVerification {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  const { contentHash, hashAlgorithm, ...body } = r as Record<string, unknown>;
  if (body.schema !== DELETION_RECEIPT_SCHEMA || hashAlgorithm !== 'sha256-canonical-json' || typeof contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(contentHash)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  let h: string; try { h = sha256Hex(canonicalJson(body)); } catch { return { ok: false, code: 'RECEIPT_MALFORMED' }; }
  return h === contentHash ? { ok: true } : { ok: false, code: 'RECEIPT_HASH_MISMATCH' };
}
