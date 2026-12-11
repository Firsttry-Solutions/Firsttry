/**
 * Review attestation ledger (R77 WS1, G11 / P10). Pure: no clock, no storage, no platform import.
 *
 * What it is: an append-only, hash-linked list of three kinds of entry about ONE committed run and ONE evaluation policy:
 *   SEAL    a person seals "this run, judged against this policy, is the review that was done" (binds the run content hash, the policy content hash and the chain-anchor state of the run at that time);
 *   ATTEST  a DIFFERENT person attests the seal;   REJECT  a different person rejects it. One decision per seal; a rejected or superseded seal is never edited, a new SEAL is appended.
 * Binding: `runContentHash` is the SAME value the format 5 evidence pack carries as `run.contentHash` (runContentHashOf over the dataset manifests), so an auditor can compare an attestation with the pack of that run
 * offline. The attestation export (`buildAttestationExport`) is a COMPANION document of that pack, not a file inside it: the pack format and its bundled verifier are unchanged.
 * Separation of duties: the stored actor is a per-seal salted COMMITMENT (never the pseudonym itself). The commitment of the deciding person is computed with the seal's nonce, so the same person yields the same commitment:
 *   SAME commitment  => refused at write time and flagged on verification;  different commitments => accepted.
 * LIMITS (stated in every export): the ledger is tamper-EVIDENT against accidental or naive modification (hash links, recomputable offline); it is UNSIGNED, so someone who can write storage can rebuild a self-consistent
 * ledger; it does not prove who a person is, that the review was adequate, or any compliance status. The nonce is outside the hash so it can be removed for erasure (the commitments then cannot be re-derived or linked).
 */
import { contentHashOf, HEX64, parseUtcIso, sha256Hex } from '../canonical';
import { ANCHOR_STATES, type AnchorState } from '../chainAnchor';

export const ATTESTATION_POLICY_ID = '_review-attestation';
export const MAX_ATTESTATIONS = 500;
export const ATTESTATION_EXPORT_SCHEMA = 'firsttry-attestation-ledger/1' as const;
export const ATTESTATION_ACTIONS = ['SEAL', 'ATTEST', 'REJECT'] as const;
export type AttestationAction = (typeof ATTESTATION_ACTIONS)[number];
const RUN_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const NONCE = /^[0-9a-f]{32}$/;

export const ATTESTATION_STATEMENT = 'An attestation records that a person sealed a specific stored run judged against a specific policy version, and that a different person attested or rejected that seal. It is not a certification, not an audit opinion and not a statement that the review was adequate or that any regulation is met.';
export const ATTESTATION_LIMITS: readonly string[] = Object.freeze([
  'The ledger is hash-linked and recomputable offline, but it is not signed: a person who can write to the installation storage could rebuild a self-consistent ledger. It detects accidental or naive change, not a determined insider.',
  'Separation of duties is checked on per-seal commitments of the acting pseudonym: it shows the two entries came from different pseudonyms, not that they are different people in the real world (one person with two accounts is not detected).',
  'The run content hash binds the attestation to the stored dataset content the format 5 evidence pack carries for that run. The attestation does not extend the pack and is not a file in it; the raw evidence behind the run expires under the retention policy (90 days by default), the ledger entry does not.',
  'The chain anchor state is the state when the entry was written; it is not re-verified by the export.',
  'A seal written while the chain anchor was not ANCHOR_VERIFIED (unverifiable, expired or not recorded) is LIMITED: it records a provisional review only. It can be read and REJECTED, but it cannot be attested, and it is never described as verified or provenance-checked. A tampered anchor refuses sealing.',
  'Persisting a person-derived pseudonym is switched off until the identity approval is given: with it off, nothing can be sealed or attested.',
]);

export interface PolicyBinding { readonly policyId: string; readonly policyVersion: number; readonly policyContentHash: string; readonly source: 'DEFAULT' | 'AUTHORED' }
export interface AttestationEntry {
  readonly schemaVersion: 1; readonly kind: 'REVIEW_ATTESTATION'; readonly seq: number; readonly action: AttestationAction; readonly sealSeq: number;
  readonly runId: string; readonly runContentHash: string; readonly policy: PolicyBinding; readonly runAnchorState: AnchorState;
  readonly actorCommitment: string; readonly atUtc: string; readonly previous: { seq: number; contentHash: string } | null; readonly contentHash: string;
  /** OUTSIDE the content hash: only on a SEAL, removable (set to null with `unattributedAtUtc`) for erasure; commitments cannot be re-derived without it. */
  readonly nonce: string | null; readonly unattributedAtUtc: string | null;
}
const HASHED_KEYS = ['schemaVersion', 'kind', 'seq', 'action', 'sealSeq', 'runId', 'runContentHash', 'policy', 'runAnchorState', 'actorCommitment', 'atUtc', 'previous'] as const;
const ALL_KEYS = [...HASHED_KEYS, 'contentHash', 'nonce', 'unattributedAtUtc'];
const bodyOf = (e: AttestationEntry) => Object.fromEntries(HASHED_KEYS.map((k) => [k, (e as unknown as Record<string, unknown>)[k]]));

/** The commitment of an acting pseudonym for ONE seal: equal for the same person within a seal, unrelated across seals. */
export const commitmentOf = (sealSeq: number, actorRef: string, nonce: string): string => sha256Hex(`ft-attestcommit:v1:${sealSeq}:${actorRef}:${nonce}`);

const policyOk = (p: unknown): p is PolicyBinding => !!p && typeof p === 'object' && Object.keys(p).sort().join() === 'policyContentHash,policyId,policyVersion,source'
  && typeof (p as PolicyBinding).policyId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test((p as PolicyBinding).policyId) && Number.isInteger((p as PolicyBinding).policyVersion) && (p as PolicyBinding).policyVersion >= 1
  && HEX64.test((p as PolicyBinding).policyContentHash) && ((p as PolicyBinding).source === 'DEFAULT' || (p as PolicyBinding).source === 'AUTHORED');

export interface NewEntryInput { seq: number; action: AttestationAction; sealSeq: number; runId: string; runContentHash: string; policy: PolicyBinding; runAnchorState: AnchorState; actorCommitment: string; atUtc: string; nonce: string | null }
export function createAttestationEntry(i: NewEntryInput, previous: AttestationEntry | null): AttestationEntry {
  const b = { schemaVersion: 1 as const, kind: 'REVIEW_ATTESTATION' as const, seq: i.seq, action: i.action, sealSeq: i.sealSeq, runId: i.runId, runContentHash: i.runContentHash, policy: { policyId: i.policy.policyId, policyVersion: i.policy.policyVersion, policyContentHash: i.policy.policyContentHash, source: i.policy.source },
    runAnchorState: i.runAnchorState, actorCommitment: i.actorCommitment, atUtc: i.atUtc, previous: previous ? { seq: previous.seq, contentHash: previous.contentHash } : null };
  return { ...b, contentHash: contentHashOf(b), nonce: i.nonce, unattributedAtUtc: null };
}
/** Shape and hash of ONE entry (not its place in the ledger). Null = invalid. */
export function validateAttestationEntry(v: unknown): AttestationEntry | null {
  const e = v as AttestationEntry | null;
  if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).length !== ALL_KEYS.length || !ALL_KEYS.every((k) => k in e)) return null;
  if (e.schemaVersion !== 1 || e.kind !== 'REVIEW_ATTESTATION' || !Number.isInteger(e.seq) || e.seq < 1 || e.seq > MAX_ATTESTATIONS || !(ATTESTATION_ACTIONS as readonly unknown[]).includes(e.action)) return null;
  if (!Number.isInteger(e.sealSeq) || e.sealSeq < 1 || e.sealSeq > e.seq || (e.action === 'SEAL') !== (e.sealSeq === e.seq)) return null;
  if (typeof e.runId !== 'string' || !RUN_ID.test(e.runId) || typeof e.runContentHash !== 'string' || !HEX64.test(e.runContentHash) || !policyOk(e.policy) || !(ANCHOR_STATES as readonly unknown[]).includes(e.runAnchorState)) return null;
  if (typeof e.actorCommitment !== 'string' || !HEX64.test(e.actorCommitment) || parseUtcIso(e.atUtc) === null || typeof e.contentHash !== 'string' || !HEX64.test(e.contentHash)) return null;
  if (!((e.seq === 1) === (e.previous === null)) || (e.previous !== null && (Object.keys(e.previous).sort().join() !== 'contentHash,seq' || e.previous.seq !== e.seq - 1 || !HEX64.test(e.previous.contentHash)))) return null;
  if (e.nonce !== null && (typeof e.nonce !== 'string' || !NONCE.test(e.nonce) || e.action !== 'SEAL')) return null;
  if (e.unattributedAtUtc !== null && (parseUtcIso(e.unattributedAtUtc) === null || e.nonce !== null)) return null;
  return e.contentHash === contentHashOf(bodyOf(e)) ? e : null;
}

export type SealState = 'OPEN' | 'ATTESTED' | 'REJECTED';
/** VERIFIED only when the chain anchor was ANCHOR_VERIFIED; every other state is LIMITED. Derived from the hashed anchor state, never stored separately, so it cannot be forged or drift. */
export type AnchorAssurance = 'VERIFIED' | 'LIMITED';
export const anchorAssuranceOf = (a: AnchorState): AnchorAssurance => (a === 'ANCHOR_VERIFIED' ? 'VERIFIED' : 'LIMITED');
export interface SealView { readonly sealSeq: number; readonly runId: string; readonly runContentHash: string; readonly policy: PolicyBinding; readonly sealedAtUtc: string; readonly runAnchorStateAtSeal: AnchorState; readonly anchorAssurance: AnchorAssurance; readonly decisionAnchorState: AnchorState | null; readonly decisionAssurance: AnchorAssurance | null; readonly state: SealState; readonly decisionSeq: number | null; readonly decidedAtUtc: string | null; readonly separation: 'DIFFERENT_COMMITMENTS' | 'NOT_DECIDED' }
export interface LedgerVerdict { readonly ok: boolean; readonly reasons: readonly string[]; readonly headSeq: number; readonly headHash: string | null; readonly seals: readonly SealView[] }

/** Whole-ledger verification: contiguous sequence, hash links, binding fields copied exactly from the seal, one decision per seal, different commitments, non-decreasing time. Total over hostile input. */
export function verifyAttestationLedger(input: unknown): LedgerVerdict {
  const reasons = new Set<string>();
  const bad = (code: string): LedgerVerdict => { reasons.add(code); return { ok: false, reasons: [...reasons].sort(), headSeq: 0, headHash: null, seals: [] }; };
  if (!Array.isArray(input)) return bad('LEDGER_NOT_A_LIST');
  if (input.length > MAX_ATTESTATIONS) return bad('LEDGER_TOO_LONG');
  const es: AttestationEntry[] = [];
  for (const raw of input) { const e = validateAttestationEntry(raw); if (!e) return bad('ENTRY_INVALID'); es.push(e); }
  const seals = new Map<number, { e: AttestationEntry; decision: AttestationEntry | null }>();
  let prev: AttestationEntry | null = null;
  for (let i = 0; i < es.length; i++) {
    const e = es[i];
    if (e.seq !== i + 1) reasons.add('SEQUENCE_GAP_OR_DISORDER');
    if (prev && (e.previous === null || e.previous.contentHash !== prev.contentHash || e.previous.seq !== prev.seq)) reasons.add('LINK_BROKEN');
    if (prev && Date.parse(e.atUtc) < Date.parse(prev.atUtc)) reasons.add('TIME_REGRESSION');
    if (e.action === 'SEAL') seals.set(e.seq, { e, decision: null });
    else {
      const s = seals.get(e.sealSeq);
      if (!s) reasons.add('DECISION_WITHOUT_SEAL');
      else {
        if (s.decision) reasons.add('DUPLICATE_DECISION'); else s.decision = e;
        if (s.e.runId !== e.runId || s.e.runContentHash !== e.runContentHash || s.e.policy.policyContentHash !== e.policy.policyContentHash || s.e.policy.policyId !== e.policy.policyId || s.e.policy.policyVersion !== e.policy.policyVersion) reasons.add('DECISION_BINDING_MISMATCH');
        if (s.e.actorCommitment === e.actorCommitment) reasons.add('SELF_ATTESTATION');
        if (Date.parse(e.atUtc) < Date.parse(s.e.atUtc)) reasons.add('TIME_REGRESSION');
      }
    }
    prev = e;
  }
  const views: SealView[] = [...seals.values()].map(({ e, decision }) => ({ sealSeq: e.seq, runId: e.runId, runContentHash: e.runContentHash, policy: e.policy, sealedAtUtc: e.atUtc, runAnchorStateAtSeal: e.runAnchorState, anchorAssurance: anchorAssuranceOf(e.runAnchorState), decisionAnchorState: decision ? decision.runAnchorState : null, decisionAssurance: decision ? anchorAssuranceOf(decision.runAnchorState) : null, state: decision === null ? 'OPEN' : decision.action === 'ATTEST' ? 'ATTESTED' : 'REJECTED', decisionSeq: decision ? decision.seq : null, decidedAtUtc: decision ? decision.atUtc : null, separation: decision ? 'DIFFERENT_COMMITMENTS' : 'NOT_DECIDED' }));
  return { ok: reasons.size === 0, reasons: [...reasons].sort(), headSeq: es.length, headHash: es.length ? es[es.length - 1].contentHash : null, seals: views };
}

// ---- write planning (pure): the server computes the commitment and the bound fields, the client supplies only the seal and the outcome --------------------------------------------------
export type Refusal = { ok: false; code: string };
export interface RunBinding { readonly runId: string; readonly runContentHash: string; readonly policy: PolicyBinding; readonly runAnchorState: AnchorState }
export function planSeal(entries: readonly AttestationEntry[], actorRef: string | null, nonce: string, binding: RunBinding, atUtc: string): { ok: true; entry: AttestationEntry } | Refusal {
  if (actorRef === null) return { ok: false, code: 'NO_PERSON_ACTOR' };
  if (entries.length >= MAX_ATTESTATIONS) return { ok: false, code: 'HISTORY_LIMIT' };
  const v = verifyAttestationLedger(entries); if (!v.ok) return { ok: false, code: 'LEDGER_INVALID' };
  if (binding.runAnchorState === 'ANCHOR_TAMPERED') return { ok: false, code: 'ANCHOR_TAMPERED' };   // investigate, do not seal
  if (v.seals.some((s) => s.state === 'OPEN' && s.runId === binding.runId && s.policy.policyContentHash === binding.policy.policyContentHash)) return { ok: false, code: 'SEAL_ALREADY_OPEN' };
  const seq = entries.length + 1;
  return { ok: true, entry: createAttestationEntry({ seq, action: 'SEAL', sealSeq: seq, ...binding, actorCommitment: commitmentOf(seq, actorRef, nonce), atUtc, nonce }, entries.length ? entries[entries.length - 1] : null) };
}
export function planDecision(entries: readonly AttestationEntry[], actorRef: string | null, sealSeq: number, outcome: 'ATTEST' | 'REJECT', now: RunBinding, atUtc: string): { ok: true; entry: AttestationEntry } | Refusal {
  if (actorRef === null) return { ok: false, code: 'NO_PERSON_ACTOR' };
  if (entries.length >= MAX_ATTESTATIONS) return { ok: false, code: 'HISTORY_LIMIT' };
  const v = verifyAttestationLedger(entries); if (!v.ok) return { ok: false, code: 'LEDGER_INVALID' };
  const seal = entries.find((e) => e.action === 'SEAL' && e.seq === sealSeq); const view = v.seals.find((s) => s.sealSeq === sealSeq);
  if (!seal || !view) return { ok: false, code: 'SEAL_NOT_FOUND' };
  if (view.state !== 'OPEN') return { ok: false, code: 'SEAL_ALREADY_DECIDED' };
  if (seal.nonce === null) return { ok: false, code: 'SEPARATION_UNKNOWN' };   // attribution erased: separation cannot be proven, so nothing is decided on it
  const mine = commitmentOf(sealSeq, actorRef, seal.nonce);
  if (mine === seal.actorCommitment) return { ok: false, code: 'SELF_ATTESTATION_PROHIBITED' };
  // the decision binds to what the SEAL bound; the CURRENT run and policy must still be those, else the seal is stale and nothing is decided on it
  if (now.runContentHash !== seal.runContentHash || now.runId !== seal.runId) return { ok: false, code: 'RUN_CHANGED_SINCE_SEAL' };
  if (now.policy.policyContentHash !== seal.policy.policyContentHash || now.policy.policyId !== seal.policy.policyId || now.policy.policyVersion !== seal.policy.policyVersion) return { ok: false, code: 'POLICY_CHANGED_SINCE_SEAL' };
  // an attestation claims a review of verified provenance: it needs the chain anchor verified NOW. Rejection never does (a person can always reject and investigate).
  if (outcome === 'ATTEST' && now.runAnchorState !== 'ANCHOR_VERIFIED') return { ok: false, code: 'ANCHOR_NOT_VERIFIED' };
  const seq = entries.length + 1;
  return { ok: true, entry: createAttestationEntry({ seq, action: outcome, sealSeq, runId: seal.runId, runContentHash: seal.runContentHash, policy: seal.policy, runAnchorState: now.runAnchorState, actorCommitment: mine, atUtc, nonce: null }, entries[entries.length - 1]) };
}
/** Erasure of a person: removes the nonce of every seal whose seal or decision commitment is derived from this pseudonym (outside the hash; hashes and links stay valid). Returns the changed entries. */
export function unattributeEntries(entries: readonly AttestationEntry[], actorRef: string, nowIso: string): AttestationEntry[] {
  const out: AttestationEntry[] = [];
  for (const s of entries) {
    if (s.action !== 'SEAL' || s.nonce === null) continue;
    const mine = commitmentOf(s.seq, actorRef, s.nonce);
    if (mine === s.actorCommitment || entries.some((d) => d.sealSeq === s.seq && d.action !== 'SEAL' && d.actorCommitment === mine)) out.push({ ...s, nonce: null, unattributedAtUtc: nowIso });
  }
  return out;
}

// ---- the export (companion of the format 5 pack) and its offline verifier ---------------------------------------------------------------------------------------------------------
export interface AttestationExport {
  readonly schema: typeof ATTESTATION_EXPORT_SCHEMA; readonly generatedAtUtc: string;
  readonly packBinding: { readonly packFormat: 5; readonly field: string; readonly note: string };
  readonly statement: string; readonly limitations: readonly string[];
  readonly ledger: { readonly entryCount: number; readonly headSeq: number; readonly headHash: string | null; readonly verification: { ok: boolean; reasons: readonly string[] } };
  readonly seals: readonly SealView[];
  readonly entries: ReadonlyArray<Omit<AttestationEntry, 'nonce' | 'unattributedAtUtc'>>;
  readonly contentHash: string;
}
const exportBody = (d: Omit<AttestationExport, 'contentHash'>) => d;
export function buildAttestationExport(entries: readonly AttestationEntry[], generatedAtUtc: string): AttestationExport {
  const v = verifyAttestationLedger(entries);
  const body = {
    schema: ATTESTATION_EXPORT_SCHEMA as typeof ATTESTATION_EXPORT_SCHEMA, generatedAtUtc,
    packBinding: { packFormat: 5 as const, field: 'enterprise.json run.contentHash (the run content hash of the format 5 pack)', note: 'Each seal states the run content hash of the stored run; the format 5 pack exported for that run carries the same value. Compare them; this document is not a file in the pack and does not change the pack or its verifier.' },
    statement: ATTESTATION_STATEMENT, limitations: ATTESTATION_LIMITS,
    ledger: { entryCount: entries.length, headSeq: v.headSeq, headHash: v.headHash, verification: { ok: v.ok, reasons: v.reasons } },
    seals: v.seals,
    entries: entries.map((e) => ({ ...bodyOf(e), contentHash: e.contentHash }) as unknown as Omit<AttestationEntry, 'nonce' | 'unattributedAtUtc'>),
  };
  return { ...body, contentHash: contentHashOf(exportBody(body)) };
}
/** Offline verification of an exported document: recomputes every entry hash, the links, the binding, the separation check, the head and the document hash. Needs no storage and no network. */
export function verifyAttestationExport(doc: unknown): { ok: boolean; reasons: string[] } {
  const reasons = new Set<string>();
  const d = doc as AttestationExport | null;
  if (!d || typeof d !== 'object' || d.schema !== ATTESTATION_EXPORT_SCHEMA || !Array.isArray(d.entries) || typeof d.contentHash !== 'string' || !d.ledger || typeof d.ledger !== 'object') return { ok: false, reasons: ['EXPORT_SHAPE_INVALID'] };
  const { contentHash, ...rest } = d;
  if (contentHashOf(rest) !== contentHash) reasons.add('DOCUMENT_HASH_MISMATCH');
  const entries = d.entries.map((e) => ({ ...(e as object), nonce: null, unattributedAtUtc: null }));
  const v = verifyAttestationLedger(entries);
  for (const r of v.reasons) reasons.add(r);
  if (d.ledger.entryCount !== entries.length || d.ledger.headSeq !== v.headSeq || d.ledger.headHash !== v.headHash) reasons.add('HEAD_MISMATCH');
  if (JSON.stringify(d.seals) !== JSON.stringify(v.seals)) reasons.add('SEAL_SUMMARY_MISMATCH');
  return { ok: reasons.size === 0, reasons: [...reasons].sort() };
}
/** Compares the seals of an export with the format 5 pack of a run: 'MATCH' only when an ATTESTED seal with a VERIFIED anchor at decision carries the pack's run content hash; a matching seal that is open, rejected or LIMITED is 'MATCH_LIMITED' (never a verified match). */
export const sealMatchesPack = (doc: AttestationExport, runId: string, packRunContentHash: string): 'MATCH' | 'MATCH_LIMITED' | 'MISMATCH' | 'NO_SEAL_FOR_RUN' => {
  const ss = doc.seals.filter((s) => s.runId === runId);
  if (ss.length === 0) return 'NO_SEAL_FOR_RUN';
  const same = ss.filter((s) => s.runContentHash === packRunContentHash);
  if (same.length === 0) return 'MISMATCH';
  return same.some((s) => s.state === 'ATTESTED' && s.decisionAssurance === 'VERIFIED') ? 'MATCH' : 'MATCH_LIMITED';
};
