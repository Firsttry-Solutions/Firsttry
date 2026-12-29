/**
 * Storage and collection for the recertification data source (R77 OPINTEL). Family EXCEPTION_LEDGER, sub-prefixes `rcd:` (decision ledger) and `rco:` (observations): the family's retention (365 d max), delete-all and
 * enumeration apply unchanged. Every write is create-only (a lost race is reported, never hidden); every stored value is re-verified on read and an invalid one is REPORTED (counted), never skipped silently.
 * The collector reads the newest COMMITTED deep run from storage (no Jira call, no new egress) and records what it can and cannot say: complete-or-UNKNOWN.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import type { ActorRef } from '../../domain/enterprise/actorRef';
import type { ProjectAccess } from '../../domain/enterprise/grantAnalysis';
import { approvalHolds, approvalIdOf, buildApproval, buildDecision, buildObservation, digestOfKey, isDecisionShape, isObservationShape, type ObservationRecord, type RecertApprovalRecord, type RecertDecisionRecord } from '../../domain/enterprise/opintel/recertSource';
import { isAlreadyExists } from '../kvlock';
import { latestRun } from './inventoryService';

export const MAX_DECISION_KEYS = 2000;
export const MAX_OBSERVATIONS_READ = 24;
const P = (s: string): string => `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}${s}`;
const decisionKey = (key: string, seq: number): string => P(`rcd:${digestOfKey(key)}:${String(seq).padStart(6, '0')}`);
const decisionPrefix = (key: string): string => P(`rcd:${digestOfKey(key)}:`);
const approvalKey = (key: string, seq: number): string => P(`rca:${approvalIdOf(key, seq)}`);
const observationKey = (runId: string): string => P(`rco:${digestOfKey(runId)}`);
const listAll = async (kv: KvStore, prefix: string, cap: number): Promise<{ keys: string[]; truncated: boolean }> => {
  const keys: string[] = []; let cursor: string | null = null; let truncated = false;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; if (keys.length > cap) { truncated = true; break; } } while (cursor !== null);
  return { keys: keys.sort().slice(0, cap), truncated };
};

export type CollectOutcome =
  | { readonly status: 'OBSERVED'; readonly observation: ObservationRecord; readonly collectedAtUtc?: string; readonly newerRunsSkipped: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }
  | { readonly status: 'ALREADY_OBSERVED'; readonly observation: ObservationRecord; readonly collectedAtUtc?: string; readonly newerRunsSkipped: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }
  | { readonly status: 'NO_DEEP_RUN'; readonly reason: string; readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }
  | { readonly status: 'RUN_UNREADABLE' }
  | { readonly status: 'REFUSED'; readonly code: string };
export interface RunGrants { readonly runId: string; readonly contentHash: string; readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }>; readonly collectedAtUtc?: string; readonly grants: { readonly status?: unknown; readonly projects?: unknown; readonly projectsFailed?: unknown } | undefined }
export type RunSource = (kv: KvStore) => Promise<{ readonly status: 'OK'; readonly run: RunGrants } | { readonly status: 'NONE'; readonly reason: string; readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }>;
/** The shipped source: the newest committed run holding the deep datasets (stored evidence; no Jira call). */
export const committedDeepRun: RunSource = async (kv) => {
  const r = await latestRun(kv, true); if (r.status === 'NONE') return { status: 'NONE', reason: r.reason, newerRunsSkipped: r.newerRunsSkipped };
  return { status: 'OK', run: { runId: r.snap.probe.rec.runId, contentHash: r.snap.contentHash, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc as string, newerRunsSkipped: r.newerRunsSkipped, grants: r.snap.snapshot.accessGrants as RunGrants['grants'] } };
};
/** Read-only collection: derives ONE observation from the newest committed deep run and stores it once per run. An incomplete grant evaluation is stored as INCOMPLETE (UNKNOWN), never as complete. */
export async function collectObservation(kv: KvStore, nowUtc: string, source: RunSource = committedDeepRun): Promise<CollectOutcome> {
  const r = await source(kv);
  if (r.status === 'NONE') return { status: 'NO_DEEP_RUN', reason: r.reason, newerRunsSkipped: r.newerRunsSkipped ?? [] };
  const g = r.run.grants;
  if (!g || typeof g.status !== 'string' || !Array.isArray(g.projects) || typeof g.projectsFailed !== 'number') return { status: 'RUN_UNREADABLE' };
  const obs = buildObservation({ runId: r.run.runId, runContentHash: r.run.contentHash, observedAtUtc: nowUtc, grantsStatus: g.status, projectsFailed: g.projectsFailed, projects: g.projects as ProjectAccess[] });
  if (!isObservationShape(obs)) return { status: 'REFUSED', code: 'OBSERVATION_SHAPE_INVALID' };
  try { await kv.set(observationKey(obs.runId), obs, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); return { status: 'OBSERVED', observation: obs, collectedAtUtc: r.run.collectedAtUtc, newerRunsSkipped: r.run.newerRunsSkipped ?? [] }; }
  catch (e) {
    if (!isAlreadyExists(e)) throw e;
    const cur = await kv.get(observationKey(obs.runId)); return isObservationShape(cur) ? { status: 'ALREADY_OBSERVED', observation: cur, collectedAtUtc: r.run.collectedAtUtc, newerRunsSkipped: r.run.newerRunsSkipped ?? [] } : { status: 'REFUSED', code: 'STORED_OBSERVATION_INVALID' };
  }
}
export async function loadObservations(kv: KvStore): Promise<{ observations: ObservationRecord[]; invalid: number; truncated: boolean }> {
  const l = await listAll(kv, P('rco:'), 200); const out: ObservationRecord[] = []; let invalid = 0;
  for (const k of l.keys) { const v = await kv.get(k); if (isObservationShape(v)) out.push(v); else invalid++; }
  out.sort((a, b) => (a.observedAtUtc < b.observedAtUtc ? -1 : 1));
  return { observations: out.slice(-MAX_OBSERVATIONS_READ), invalid, truncated: l.truncated || out.length > MAX_OBSERVATIONS_READ };
}

export type RecordOutcome = { readonly status: 'RECORDED'; readonly record: RecertDecisionRecord } | { readonly status: 'REFUSED'; readonly code: string } | { readonly status: 'CONFLICT' };
export async function recordDecision(kv: KvStore, i: { key: string; outcome: string; reasonCode: string; decidedAtUtc: string; decidedBy: ActorRef }): Promise<RecordOutcome> {
  const { observations } = await loadObservations(kv); const latest = observations[observations.length - 1];
  if (!latest) return { status: 'REFUSED', code: 'NO_OBSERVATION' };
  if (!latest.keys.includes(i.key)) return { status: 'REFUSED', code: 'ENTITLEMENT_NOT_OBSERVED' };   // a decision is recorded only for an entitlement the latest observation saw
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = (await listAll(kv, decisionPrefix(i.key), 1000)).keys; const seq = existing.length === 0 ? 1 : Number(existing[existing.length - 1].slice(existing[existing.length - 1].lastIndexOf(':') + 1)) + 1;
    const rec = buildDecision({ ...i, seq, observationRunId: latest.runId }); if ('code' in rec) return { status: 'REFUSED', code: rec.code };
    try { await kv.set(decisionKey(i.key, seq), rec, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); return { status: 'RECORDED', record: rec }; }
    catch (e) { if (!isAlreadyExists(e)) throw e; }
  }
  return { status: 'CONFLICT' };
}
export async function loadDecisions(kv: KvStore): Promise<{ decisions: RecertDecisionRecord[]; invalid: number; truncated: boolean }> {
  const l = await listAll(kv, P('rcd:'), MAX_DECISION_KEYS); const out: RecertDecisionRecord[] = []; let invalid = 0;
  for (const k of l.keys) { const v = await kv.get(k); if (isDecisionShape(v)) out.push(v); else invalid++; }
  return { decisions: out, invalid, truncated: l.truncated };
}

export type ApproveOutcome = { readonly status: 'APPROVED'; readonly approval: RecertApprovalRecord } | { readonly status: 'REFUSED'; readonly code: string };
/** Second-person approval of the LATEST decision of an entitlement when that decision is ACCEPT_RISK. Create-only: a second approval of the same decision is refused. */
export async function approveRisk(kv: KvStore, i: { key: string; seq: number; approvedBy: ActorRef; approvedAtUtc: string }): Promise<ApproveOutcome> {
  const keys = (await listAll(kv, decisionPrefix(i.key), 1000)).keys; if (keys.length === 0) return { status: 'REFUSED', code: 'DECISION_NOT_FOUND' };
  const latest = await kv.get(keys[keys.length - 1]); if (!isDecisionShape(latest) || latest.key !== i.key) return { status: 'REFUSED', code: 'DECISION_UNREADABLE' };
  if (latest.seq !== i.seq) return { status: 'REFUSED', code: i.seq < latest.seq ? 'DECISION_SUPERSEDED' : 'DECISION_NOT_FOUND' };
  const a = buildApproval(latest, i.approvedBy, i.approvedAtUtc); if ('code' in a) return { status: 'REFUSED', code: a.code };
  try { await kv.set(approvalKey(i.key, i.seq), a, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); return { status: 'APPROVED', approval: a }; }
  catch (e) { if (isAlreadyExists(e)) return { status: 'REFUSED', code: 'ALREADY_APPROVED' }; throw e; }
}
/** Stored approvals by id; each is validated against its decision by `recertInputs` (a stored approval that does not hold is simply not an approval). */
export async function loadApprovals(kv: KvStore, decisions: readonly RecertDecisionRecord[]): Promise<{ approvals: Map<string, unknown>; invalid: number }> {
  const approvals = new Map<string, unknown>(); let invalid = 0;
  for (const d of decisions) {
    if (d.outcome !== 'ACCEPT_RISK') continue;
    const v = await kv.get(approvalKey(d.key, d.seq)); if (v === undefined || v === null) continue;
    if (approvalHolds(v, d)) approvals.set(approvalIdOf(d.key, d.seq), v); else invalid++;
  }
  return { approvals, invalid };
}
export const decisionOf = async (kv: KvStore, key: string): Promise<RecertDecisionRecord | null> => { const ks = (await listAll(kv, decisionPrefix(key), 1000)).keys; if (ks.length === 0) return null; const v = await kv.get(ks[ks.length - 1]); return isDecisionShape(v) ? v : null; };
