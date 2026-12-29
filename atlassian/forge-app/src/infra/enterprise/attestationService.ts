/**
 * Review attestation ledger storage and binding (R77 WS1, G11): reads STORED committed evidence and writes the one small entry family. No Jira call, no scope, no collection, no outbound notification.
 * Storage: the existing POLICY_VERSION family under the id `_review-attestation` (create-only keys, same mechanism as the review baseline and acknowledgements); NO new storage family, so complete deletion,
 * the export inventory, retention TTL (365 d) and recovery already cover it (tests/runtime/attestationLedgerWs1.test.ts proves delete-all removes it).
 * Binding comes from existing readers only: the run content hash from the sharded snapshot (the value the format 5 pack carries), the policy from resolveEvaluationPolicy, the anchor from readRunAnchor.
 */
import { randomBytes } from 'node:crypto';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, policyVersionKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { ATTESTATION_POLICY_ID, MAX_ATTESTATIONS, commitmentOf, planDecision, planSeal, validateAttestationEntry, verifyAttestationLedger, unattributeEntries, type AttestationEntry, type LedgerVerdict, type RunBinding } from '../../domain/enterprise/attestation/ledger';
import type { AnchorState } from '../../domain/enterprise/chainAnchor';
import { newestCommittedRuns } from './reportingReaders';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { resolveEvaluationPolicy, type ResolvedEvaluationPolicy } from './evaluationPolicy';

const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${ATTESTATION_POLICY_ID}:`;
export type LedgerRead = { status: 'OK'; entries: AttestationEntry[]; verdict: LedgerVerdict } | { status: 'INVALID'; code: 'ATTESTATION_STORE_INVALID'; entries: AttestationEntry[] };
export async function readAttestationLedger(kv: KvStore): Promise<LedgerRead> {
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= MAX_ATTESTATIONS);
  if (keys.length > MAX_ATTESTATIONS) return { status: 'INVALID', code: 'ATTESTATION_STORE_INVALID', entries: [] };
  keys.sort();
  const entries: AttestationEntry[] = [];
  for (const k of keys) {
    const e = validateAttestationEntry(await kv.get(k));
    if (!e || policyVersionKey(ATTESTATION_POLICY_ID, e.seq) !== k) return { status: 'INVALID', code: 'ATTESTATION_STORE_INVALID', entries: [] };
    entries.push(e);
  }
  const verdict = verifyAttestationLedger(entries);
  return verdict.ok ? { status: 'OK', entries, verdict } : { status: 'INVALID', code: 'ATTESTATION_STORE_INVALID', entries };
}

export interface BindingPorts { anchorOf(runId: string): Promise<AnchorState> }
/**
 * Privacy-safe diagnostic of a failed read. FIXED codes only: `detail` is either an Error class name (letters, digits and underscore, 64 characters at most) or one of the fixed fallback reason codes of the policy resolver.
 * It NEVER carries an error message, a stack, a key, a payload, a run content or any user, account or customer value.
 */
export type ReadDiagnostic = { readonly code: 'RUN_EVIDENCE_NOT_READABLE' | 'POLICY_NOT_READABLE' | 'ANCHOR_READ_FAILED'; readonly cause: 'STATUS_NOT_OK' | 'READ_THREW' | 'SELECTION_FALLBACK'; readonly detail: string | null };
const CLASS_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/, FIXED_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
import { isStorageReadStop } from '../../domain/enterprise/chunkAddress';
const errorClassOf = (e: unknown): string => (e instanceof Error && CLASS_NAME.test(e.name) ? e.name : 'UnknownError');
const fixedCodeOf = (c: string | null): string | null => (c !== null && FIXED_CODE.test(c) ? c : c === null ? null : 'UNRECOGNISED_REASON');
export type BindingResult = { status: 'OK'; binding: RunBinding; diagnostics: ReadDiagnostic[] } | { status: 'REFUSED'; code: 'RUN_NOT_ELIGIBLE' | 'RUN_NOT_READABLE' | 'POLICY_NOT_READABLE'; reasons: string[] };
/** The policy in force NOW, or a typed failure: a resolver FALLBACK to the default (the selected policy could not be read or verified) is NOT the policy in force and is never presented as one. */
type PolicyRead = { ok: true; policy: ResolvedEvaluationPolicy } | { ok: false; diagnostic: ReadDiagnostic };
async function readPolicy(kv: KvStore): Promise<PolicyRead> {
  try {
    const pol = await resolveEvaluationPolicy(kv);
    if (pol.fallbackReason !== null) return { ok: false, diagnostic: { code: 'POLICY_NOT_READABLE', cause: 'SELECTION_FALLBACK', detail: fixedCodeOf(pol.fallbackReason) } };
    return { ok: true, policy: pol };
  } catch (e) { return { ok: false, diagnostic: { code: 'POLICY_NOT_READABLE', cause: 'READ_THREW', detail: errorClassOf(e) } }; }
}
/** The binding of one committed run (one of the 8 newest) and the policy in force NOW. An unreadable policy REFUSES (POLICY_NOT_READABLE); an unreadable chain is recorded as ANCHOR_UNVERIFIABLE with a diagnostic, never as verified. */
export async function bindingFor(kv: KvStore, runId: string, ports: BindingPorts): Promise<BindingResult> {
  const probe = (await newestCommittedRuns(kv, 8)).probes.find((p) => p.rec.runId === runId);
  if (!probe) return { status: 'REFUSED', code: 'RUN_NOT_ELIGIBLE', reasons: [] };
  const snap = await materializeShardedSnapshot(kv, runId);
  if (snap.status !== 'OK') return { status: 'REFUSED', code: 'RUN_NOT_READABLE', reasons: [] };
  const pol = await readPolicy(kv);
  if (pol.ok === false) return { status: 'REFUSED', code: 'POLICY_NOT_READABLE', reasons: [pol.diagnostic.cause, ...(pol.diagnostic.detail ? [pol.diagnostic.detail] : [])] };
  let anchor: AnchorState; let anchorReadFailure: ReadDiagnostic | null = null;
  try { anchor = await ports.anchorOf(runId); } catch (e) { anchor = 'ANCHOR_UNVERIFIABLE'; anchorReadFailure = { code: 'ANCHOR_READ_FAILED', cause: 'READ_THREW', detail: errorClassOf(e) }; }   // typed state ANCHOR_UNVERIFIABLE plus a diagnostic returned to the caller
  const policy = pol.policy.policy;
  return { status: 'OK', diagnostics: anchorReadFailure ? [anchorReadFailure] : [], binding: { runId, runContentHash: snap.contentHash, policy: { policyId: policy.policyId, policyVersion: policy.version, policyContentHash: policy.contentHash, source: pol.policy.source }, runAnchorState: anchor } };
}
type HashRead = { ok: true; hash: string } | { ok: false; diagnostic: ReadDiagnostic };
async function readRunHash(kv: KvStore, runId: string): Promise<HashRead> {
  try {
    const snap = await materializeShardedSnapshot(kv, runId);
    return snap.status === 'OK' ? { ok: true, hash: snap.contentHash } : { ok: false, diagnostic: { code: 'RUN_EVIDENCE_NOT_READABLE', cause: 'STATUS_NOT_OK', detail: null } };
  } catch (e) { if (isStorageReadStop(e)) throw e; return { ok: false, diagnostic: { code: 'RUN_EVIDENCE_NOT_READABLE', cause: 'READ_THREW', detail: errorClassOf(e) } }; }
}
export interface BindingNowState { runReadable: boolean; runHashMatches: boolean; policyReadable: boolean; policyHashMatches: boolean; diagnostics: ReadDiagnostic[] }
/** Is the run of a seal still readable and unchanged, and is the policy still the sealed one (read-only, for display)? An unreadable run or policy is reported as NOT readable, never as changed or as matching. */
export async function bindingNowOf(kv: KvStore, seal: { runId: string; runContentHash: string; policy: { policyContentHash: string } }): Promise<BindingNowState> {
  const run = await readRunHash(kv, seal.runId); const pol = await readPolicy(kv);
  const diagnostics: ReadDiagnostic[] = []; if (run.ok === false) diagnostics.push(run.diagnostic); if (pol.ok === false) diagnostics.push(pol.diagnostic);
  return {
    runReadable: run.ok, runHashMatches: run.ok && run.hash === seal.runContentHash,
    policyReadable: pol.ok, policyHashMatches: pol.ok && pol.policy.policy.contentHash === seal.policy.policyContentHash, diagnostics,
  };
}

export type WriteResult = { status: 'APPLIED' | 'REPLAY'; entry: AttestationEntry; diagnostics?: ReadDiagnostic[] } | { status: 'REFUSED'; code: string; reasons?: string[] };
async function append(kv: KvStore, entry: AttestationEntry, diagnostics: ReadDiagnostic[]): Promise<WriteResult> {
  try { await kv.set(policyVersionKey(ATTESTATION_POLICY_ID, entry.seq), entry, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) {
    const cur = await readAttestationLedger(kv); if (cur.status === 'OK' && cur.entries.length >= entry.seq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] }; throw e;
  }
  return { status: 'APPLIED', entry, diagnostics };
}
/** `actorRef` is the pseudonym of the acting person (null when none may be stored): it is used for the commitment only and is NEVER stored. */
export async function sealReview(kv: KvStore, nowIso: string, actorRef: string | null, req: { runId: string; expectedSeq: number }, ports: BindingPorts): Promise<WriteResult> {
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return { status: 'REFUSED', code: cur.code };
  const last = cur.entries[cur.entries.length - 1];
  if (actorRef !== null && last && last.action === 'SEAL' && last.runId === req.runId && cur.entries.length === req.expectedSeq + 1 && last.nonce !== null && commitmentOf(last.seq, actorRef, last.nonce) === last.actorCommitment) return { status: 'REPLAY', entry: last };
  if (cur.entries.length !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] };
  const b = await bindingFor(kv, req.runId, ports); if (b.status !== 'OK') return { status: 'REFUSED', code: b.code, reasons: b.reasons };
  const plan = planSeal(cur.entries, actorRef, randomBytes(16).toString('hex'), b.binding, nowIso);
  return plan.ok === true ? append(kv, plan.entry, b.diagnostics) : { status: 'REFUSED', code: plan.code };
}
export async function decideSeal(kv: KvStore, nowIso: string, actorRef: string | null, req: { sealSeq: number; outcome: 'ATTEST' | 'REJECT'; expectedSeq: number }, ports: BindingPorts): Promise<WriteResult> {
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return { status: 'REFUSED', code: cur.code };
  const seal = cur.entries.find((e) => e.action === 'SEAL' && e.seq === req.sealSeq);
  if (!seal) return { status: 'REFUSED', code: 'SEAL_NOT_FOUND' };
  const last = cur.entries[cur.entries.length - 1];
  if (actorRef !== null && last.action === req.outcome && last.sealSeq === req.sealSeq && cur.entries.length === req.expectedSeq + 1 && seal.nonce !== null && commitmentOf(req.sealSeq, actorRef, seal.nonce) === last.actorCommitment) return { status: 'REPLAY', entry: last };
  if (cur.entries.length !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] };
  const b = await bindingFor(kv, seal.runId, ports); if (b.status !== 'OK') return { status: 'REFUSED', code: b.code === 'RUN_NOT_ELIGIBLE' ? 'RUN_CHANGED_SINCE_SEAL' : b.code, reasons: b.reasons };
  const plan = planDecision(cur.entries, actorRef, req.sealSeq, req.outcome, b.binding, nowIso);
  return plan.ok === true ? append(kv, plan.entry, b.diagnostics) : { status: 'REFUSED', code: plan.code };
}
/** Separation hook input: the stored seal's commitment vs the acting pseudonym. UNKNOWN when anything cannot be established. */
export async function separationOf(kv: KvStore, sealSeq: unknown, actorRef: string | null): Promise<'DIFFERENT_ACTOR' | 'SAME_ACTOR' | 'UNKNOWN'> {
  if (actorRef === null || typeof sealSeq !== 'number' || !Number.isInteger(sealSeq)) return 'UNKNOWN';
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return 'UNKNOWN';
  const seal = cur.entries.find((e) => e.action === 'SEAL' && e.seq === sealSeq); if (!seal || seal.nonce === null) return 'UNKNOWN';
  return commitmentOf(sealSeq, actorRef, seal.nonce) === seal.actorCommitment ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
}
/** Erasure of one person from the ledger (nonce removal, outside the hashes). Bounded to the ledger size; idempotent. Returns the number of seals unattributed. */
export async function unattributeActor(kv: KvStore, nowIso: string, actorRef: string): Promise<number> {
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return 0;
  const changed = unattributeEntries(cur.entries, actorRef, nowIso);
  for (const e of changed) await kv.set(policyVersionKey(ATTESTATION_POLICY_ID, e.seq), e, { ttl: ttlFor('POLICY_VERSION') });
  return changed.length;
}
