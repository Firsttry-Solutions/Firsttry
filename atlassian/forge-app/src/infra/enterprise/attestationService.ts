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
import { resolveEvaluationPolicy } from './evaluationPolicy';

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
export type BindingResult = { status: 'OK'; binding: RunBinding } | { status: 'REFUSED'; code: 'RUN_NOT_ELIGIBLE' | 'RUN_NOT_READABLE' };
/** The binding of one committed run (one of the 8 newest) and the policy in force NOW. */
export async function bindingFor(kv: KvStore, runId: string, ports: BindingPorts): Promise<BindingResult> {
  const probe = (await newestCommittedRuns(kv, 8)).probes.find((p) => p.rec.runId === runId);
  if (!probe) return { status: 'REFUSED', code: 'RUN_NOT_ELIGIBLE' };
  const snap = await materializeShardedSnapshot(kv, runId);
  if (snap.status !== 'OK') return { status: 'REFUSED', code: 'RUN_NOT_READABLE' };
  const pol = await resolveEvaluationPolicy(kv);
  let anchor: AnchorState; try { anchor = await ports.anchorOf(runId); } catch { anchor = 'ANCHOR_UNVERIFIABLE'; }   // AUDIT-ALLOW: an unreadable chain is recorded as ANCHOR_UNVERIFIABLE, never as verified
  return { status: 'OK', binding: { runId, runContentHash: snap.contentHash, policy: { policyId: pol.policy.policyId, policyVersion: pol.policy.version, policyContentHash: pol.policy.contentHash, source: pol.source }, runAnchorState: anchor } };
}
async function readRunHash(kv: KvStore, runId: string): Promise<string | null> {
  try { const snap = await materializeShardedSnapshot(kv, runId); return snap.status === 'OK' ? snap.contentHash : null; } catch { return null; }   // AUDIT-ALLOW: unreadable evidence is reported as not readable
}
async function readPolicyHash(kv: KvStore): Promise<string | null> {
  try { return (await resolveEvaluationPolicy(kv)).policy.contentHash; } catch { return null; }   // AUDIT-ALLOW: an unreadable policy is reported as changed
}
/** Is the run of a seal still readable and unchanged, and is the policy still the sealed one (read-only, for display)? */
export async function bindingNowOf(kv: KvStore, seal: { runId: string; runContentHash: string; policy: { policyContentHash: string } }): Promise<{ runReadable: boolean; runHashMatches: boolean; policyHashMatches: boolean }> {
  const run = await readRunHash(kv, seal.runId); const pol = await readPolicyHash(kv);
  const runReadable = run !== null, runHashMatches = run !== null && run === seal.runContentHash, policyHashMatches = pol !== null && pol === seal.policy.policyContentHash;
  return { runReadable, runHashMatches, policyHashMatches };
}

export type WriteResult = { status: 'APPLIED' | 'REPLAY'; entry: AttestationEntry } | { status: 'REFUSED'; code: string; reasons?: string[] };
async function append(kv: KvStore, entry: AttestationEntry): Promise<WriteResult> {
  try { await kv.set(policyVersionKey(ATTESTATION_POLICY_ID, entry.seq), entry, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) {
    const cur = await readAttestationLedger(kv); if (cur.status === 'OK' && cur.entries.length >= entry.seq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] }; throw e;
  }
  return { status: 'APPLIED', entry };
}
/** `actorRef` is the pseudonym of the acting person (null when none may be stored): it is used for the commitment only and is NEVER stored. */
export async function sealReview(kv: KvStore, nowIso: string, actorRef: string | null, req: { runId: string; expectedSeq: number }, ports: BindingPorts): Promise<WriteResult> {
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return { status: 'REFUSED', code: cur.code };
  const last = cur.entries[cur.entries.length - 1];
  if (actorRef !== null && last && last.action === 'SEAL' && last.runId === req.runId && cur.entries.length === req.expectedSeq + 1 && last.nonce !== null && commitmentOf(last.seq, actorRef, last.nonce) === last.actorCommitment) return { status: 'REPLAY', entry: last };
  if (cur.entries.length !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] };
  const b = await bindingFor(kv, req.runId, ports); if (b.status !== 'OK') return { status: 'REFUSED', code: b.code };
  const plan = planSeal(cur.entries, actorRef, randomBytes(16).toString('hex'), b.binding, nowIso);
  return plan.ok === true ? append(kv, plan.entry) : { status: 'REFUSED', code: plan.code };
}
export async function decideSeal(kv: KvStore, nowIso: string, actorRef: string | null, req: { sealSeq: number; outcome: 'ATTEST' | 'REJECT'; expectedSeq: number }, ports: BindingPorts): Promise<WriteResult> {
  const cur = await readAttestationLedger(kv); if (cur.status !== 'OK') return { status: 'REFUSED', code: cur.code };
  const seal = cur.entries.find((e) => e.action === 'SEAL' && e.seq === req.sealSeq);
  if (!seal) return { status: 'REFUSED', code: 'SEAL_NOT_FOUND' };
  const last = cur.entries[cur.entries.length - 1];
  if (actorRef !== null && last.action === req.outcome && last.sealSeq === req.sealSeq && cur.entries.length === req.expectedSeq + 1 && seal.nonce !== null && commitmentOf(req.sealSeq, actorRef, seal.nonce) === last.actorCommitment) return { status: 'REPLAY', entry: last };
  if (cur.entries.length !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] };
  const b = await bindingFor(kv, seal.runId, ports); if (b.status !== 'OK') return { status: 'REFUSED', code: b.code === 'RUN_NOT_ELIGIBLE' ? 'RUN_CHANGED_SINCE_SEAL' : b.code };
  const plan = planDecision(cur.entries, actorRef, req.sealSeq, req.outcome, b.binding, nowIso);
  return plan.ok === true ? append(kv, plan.entry) : { status: 'REFUSED', code: plan.code };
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
