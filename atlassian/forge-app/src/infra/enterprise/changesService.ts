/**
 * Changes since last review (R77 CR-14/A9/A10): reads STORED committed evidence and the two small stored entry families. No Jira call, no scope, no collection.
 * Comparison = the existing drift engine (`computeDrift` over `deepDescriptor`); this file only picks the pair (designated baseline vs newest deep run, or the two newest deep runs of one context).
 * Storage: the existing POLICY_VERSION family under the ids `_review-baseline` and `_drift-ack` (create-only keys, same mechanism as the saved review views); no new family.
 */
import { authorityOfRunManifests } from '../../domain/enterprise/collection/authority';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, policyVersionKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { newestCommittedRuns, passedOver, hasPermissionDatasets } from './reportingReaders';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { deepDescriptorOutcome } from './inventoryService';
import { computeDrift } from '../../domain/enterprise/drift/driftEngine';
import { ACK_POLICY_ID, BASELINE_POLICY_ID, MAX_ACKS, MAX_BASELINES, ackStateOf, buildComparedView, createAckEntry, createBaselineEntry, validateAckEntry, validateBaselineEntry, type AckEntry, type AckReason, type BaselineEntry, type ChangesView, type Ends } from '../../domain/enterprise/changes/changesSinceReview';

const prefixOf = (id: string) => `${KEY_FAMILIES.POLICY_VERSION.prefix}${id}:`;
const MAX_KEY_SCAN = 1200;
async function sortedKeys(kv: KvStore, id: string): Promise<{ keys: string[]; capped: boolean }> {
  const prefix = prefixOf(id); const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= MAX_KEY_SCAN);
  keys.sort();
  return { keys, capped: cursor !== null };
}

export async function latestBaseline(kv: KvStore): Promise<{ entry: BaselineEntry | null; invalid: boolean; count: number }> {
  const { keys } = await sortedKeys(kv, BASELINE_POLICY_ID);
  if (keys.length === 0) return { entry: null, invalid: false, count: 0 };
  const last = keys[keys.length - 1]; const e = validateBaselineEntry(await kv.get(last));
  return e && policyVersionKey(BASELINE_POLICY_ID, e.seq) === last ? { entry: e, invalid: false, count: keys.length } : { entry: null, invalid: true, count: keys.length };
}
/** Newest acknowledgements first, only down to those of the given baseline (acknowledgements are chronological and baselines only move forward). Bounded scan. */
export async function acksOfBaseline(kv: KvStore, baselineSeq: number | null): Promise<{ acks: AckEntry[]; latest: AckEntry | null; invalid: boolean; latestSeq: number; count: number }> {
  const { keys } = await sortedKeys(kv, ACK_POLICY_ID);
  const out: AckEntry[] = []; let latestSeq = 0; let latest: AckEntry | null = null;
  for (let i = keys.length - 1, n = 0; i >= 0 && n < 100; i--, n++) {
    const e = validateAckEntry(await kv.get(keys[i]));
    if (!e || policyVersionKey(ACK_POLICY_ID, e.seq) !== keys[i]) return { acks: [], latest: null, invalid: true, latestSeq: 0, count: keys.length };
    if (i === keys.length - 1) { latestSeq = e.seq; latest = e; }
    if (baselineSeq !== null && e.baselineSeq < baselineSeq) break;
    out.push(e);
  }
  return { acks: out, latest, invalid: false, latestSeq, count: keys.length };
}

type Probe = Awaited<ReturnType<typeof newestCommittedRuns>>['probes'][number];
const hasDeep = (p: Probe) => hasPermissionDatasets(p);
async function deepProbes(kv: KvStore): Promise<Probe[]> { return (await deepProbesWithEvidence(kv)).deep; }
/** The deep runs plus the facts of the run really used (the newest deep one): every more recent committed run passed over (no permission data, or its own records missing / invalid) is named with its reason. */
async function deepProbesWithEvidence(kv: KvStore): Promise<{ deep: Probe[]; evidence: RunEvidence }> {
  const res = await newestCommittedRuns(kv, 8, { match: hasDeep, noMatchReason: 'NO_DEEP_DATASETS' }); const deep = res.probes; const used = deep[0] ?? null;
  const extra = new Map<string, string>();
  return { deep, evidence: { runId: used ? used.rec.runId : null, collectedAtUtc: used ? used.run.createdAtUtc : null, newerRunsSkipped: passedOver(res, used ? used.rec.runId : null, extra) } };
}
export interface RunEvidence { readonly runId: string | null; readonly collectedAtUtc: string | null; readonly newerRunsSkipped: ReadonlyArray<{ runId: string; reason: string }> }
const readDesc = async (kv: KvStore, runId: string, nowIso: string) => { const o = await deepDescriptorOutcome(kv, runId, nowIso); return o.status === 'OK' ? o.descriptor : null; };   // an unreadable or expired run is reported by every caller as BASELINE_NOT_READABLE or RUN_NOT_READABLE and is never compared

export interface Computed { evidence?: RunEvidence; view: ChangesView; baseline: BaselineEntry | null; driftHash: string | null; toRunId: string | null; itemCount: number; ackedState: ReturnType<typeof ackStateOf> | null; comparedPermissionRelevant: number }
/** The comparison of the newest deep run with the baseline (or, without one, with the previous deep run of the same context). */
export async function changesSinceReview(kv: KvStore, nowIso: string, page: { offset: number; limit: number; includeAcknowledged: boolean }): Promise<Computed & { code?: string }> {
  const held: { evidence?: RunEvidence } = {};
  const none = (view: ChangesView, extra: Partial<Computed> = {}): Computed => ({ view, baseline: null, driftHash: null, toRunId: null, itemCount: 0, ackedState: null, comparedPermissionRelevant: 0, ...(held.evidence ? { evidence: held.evidence } : {}), ...extra });
  const b = await latestBaseline(kv);
  if (b.invalid) return { ...none({ status: 'NOT_AVAILABLE', reason: 'BASELINE_STORE_INVALID' }), code: 'BASELINE_STORE_INVALID' };
  const dp = await deepProbesWithEvidence(kv); const deep = dp.deep; held.evidence = dp.evidence;
  if (deep.length === 0) return none({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS', baselineSeq: b.entry?.seq ?? null, candidates: [] });
  const newer = deep[0];
  const candidates = deep.map((p) => ({ runId: p.rec.runId, collectedAtUtc: p.run.createdAtUtc }));
  let older: { runId: string; collectedAtUtc: string } | null; let basis: 'BASELINE' | 'PREVIOUS_RUN';
  if (b.entry) {
    basis = 'BASELINE'; older = { runId: b.entry.runId, collectedAtUtc: b.entry.collectedAtUtc };
    if (b.entry.runId === newer.rec.runId) return none({ status: 'BASELINE_IS_NEWEST', baseline: { seq: b.entry.seq, runId: b.entry.runId, collectedAtUtc: b.entry.collectedAtUtc, designatedAtUtc: b.entry.designatedAtUtc }, statement: 'The most recent usable collection is the designated baseline; there is no later collection to compare yet. This is not an all-clear: it says nothing about changes after the newest collection.', candidates }, { baseline: b.entry });
  } else {
    basis = 'PREVIOUS_RUN';
    const prev = deep.find((p, k) => k > 0 && p.run.collectionContext === newer.run.collectionContext && authorityOfRunManifests(p.manifests) === authorityOfRunManifests(newer.manifests));   // S1b: same context AND same authority
    if (!prev) return none({ status: 'NOT_AVAILABLE', reason: deep.length === 1 ? 'ONLY_ONE_RUN_WITH_DEEP_DATASETS' : 'NO_COMPARABLE_CONTEXT', baselineSeq: null, candidates });
    older = { runId: prev.rec.runId, collectedAtUtc: prev.run.createdAtUtc };
  }
  const a = await readDesc(kv, older.runId, nowIso), c = await readDesc(kv, newer.rec.runId, nowIso);
  if (!a || !c) return none({ status: 'NOT_AVAILABLE', reason: !a && basis === 'BASELINE' ? 'BASELINE_NOT_READABLE' : 'RUN_NOT_READABLE', baselineSeq: b.entry?.seq ?? null, candidates, note: 'A run whose stored evidence expired or no longer verifies is never compared. Designate a newer baseline.' }, { baseline: b.entry });
  const d = computeDrift(a, c);
  const to: Ends = { runId: newer.rec.runId, collectedAtUtc: newer.run.createdAtUtc };
  const acks = await acksOfBaseline(kv, b.entry?.seq ?? null);
  if (acks.invalid) return { ...none({ status: 'NOT_AVAILABLE', reason: 'ACK_STORE_INVALID' }, { baseline: b.entry }), code: 'ACK_STORE_INVALID' };
  const ack = ackStateOf(acks.acks, b.entry ? b.entry.seq : null, d.driftHash, acks.latestSeq);
  const v = buildComparedView({ basis, baseline: b.entry, from: older, to, cmp: { status: d.status, driftHash: d.driftHash, items: d.items, omittedItems: d.omittedItems, notices: d.notices }, ack, page });
  return { evidence: dp.evidence, view: { ...v, candidates } as ChangesView, baseline: b.entry, driftHash: d.driftHash, toRunId: to.runId, itemCount: v.summary.permissionRelevant, ackedState: ack, comparedPermissionRelevant: v.summary.permissionRelevant };
}

export type DesignateResult = { status: 'APPLIED' | 'REPLAY'; entry: BaselineEntry } | { status: 'REFUSED'; code: string; reasons?: string[] };
export async function designateBaseline(kv: KvStore, nowIso: string, req: { runId: string; expectedSeq: number }): Promise<DesignateResult> {
  const cur = await latestBaseline(kv);
  if (cur.invalid) return { status: 'REFUSED', code: 'BASELINE_STORE_INVALID' };
  const seq = cur.entry ? cur.entry.seq : 0;
  if (cur.entry && cur.entry.runId === req.runId && (seq === req.expectedSeq || seq === req.expectedSeq + 1)) return { status: 'REPLAY', entry: cur.entry };
  if (seq !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['BASELINE_CHANGED'] };
  if (cur.count >= MAX_BASELINES) return { status: 'REFUSED', code: 'HISTORY_LIMIT' };
  const probe = (await deepProbes(kv)).find((p) => p.rec.runId === req.runId);
  if (!probe) return { status: 'REFUSED', code: 'RUN_NOT_ELIGIBLE', reasons: ['NOT_A_RECENT_COMMITTED_RUN_WITH_DEEP_DATASETS'] };
  const snap = await materializeShardedSnapshot(kv, req.runId);
  if (snap.status !== 'OK' || !(await readDesc(kv, req.runId, nowIso))) return { status: 'REFUSED', code: 'RUN_NOT_READABLE' };
  const made = createBaselineEntry({ seq: seq + 1, runId: req.runId, runContentHash: snap.contentHash, collectedAtUtc: probe.run.createdAtUtc, designatedAtUtc: nowIso }, cur.entry);
  try { await kv.set(policyVersionKey(BASELINE_POLICY_ID, made.seq), made, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) { if ((await latestBaseline(kv)).entry?.seq === made.seq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['BASELINE_CHANGED'] }; throw e; }
  return { status: 'APPLIED', entry: made };
}

export type AckResult = { status: 'APPLIED' | 'REPLAY'; entry: AckEntry } | { status: 'REFUSED'; code: string; reasons?: string[] };
export async function acknowledgeChanges(kv: KvStore, nowIso: string, req: { baselineSeq: number; driftHash: string; reasonCode: AckReason; note: string | null; expectedSeq: number }): Promise<AckResult> {
  const comp = await changesSinceReview(kv, nowIso, { offset: 0, limit: 1, includeAcknowledged: true });
  if (comp.code) return { status: 'REFUSED', code: comp.code };
  if (!comp.baseline) return { status: 'REFUSED', code: 'NO_BASELINE_DESIGNATED' };
  if (comp.baseline.seq !== req.baselineSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['BASELINE_CHANGED'] };
  if (comp.view.status !== 'COMPARED') return { status: 'REFUSED', code: 'NOTHING_COMPARED', reasons: [String(comp.view.status)] };
  if (comp.driftHash !== req.driftHash) return { status: 'REFUSED', code: 'CHANGE_SET_CHANGED' };
  if (comp.itemCount < 1) return { status: 'REFUSED', code: 'NO_CHANGES_TO_ACKNOWLEDGE' };
  const acks = await acksOfBaseline(kv, req.baselineSeq);
  if (acks.invalid) return { status: 'REFUSED', code: 'ACK_STORE_INVALID' };
  const existing = acks.acks.find((a) => a.driftHash === req.driftHash);
  if (existing) return { status: 'REPLAY', entry: existing };
  if (acks.latestSeq !== req.expectedSeq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['ACKNOWLEDGEMENTS_CHANGED'] };
  if (acks.count >= MAX_ACKS) return { status: 'REFUSED', code: 'HISTORY_LIMIT' };
  const prev = acks.latest;
  const made = createAckEntry({ seq: acks.latestSeq + 1, baselineSeq: req.baselineSeq, baselineRunId: comp.baseline.runId, toRunId: comp.toRunId as string, driftHash: req.driftHash, itemCount: comp.itemCount, reasonCode: req.reasonCode, note: req.note, acknowledgedAtUtc: nowIso }, prev);
  try { await kv.set(policyVersionKey(ACK_POLICY_ID, made.seq), made, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) { const l = await acksOfBaseline(kv, req.baselineSeq); if (l.latestSeq === made.seq) return { status: 'REFUSED', code: 'CONFLICT', reasons: ['ACKNOWLEDGEMENTS_CHANGED'] }; throw e; }
  return { status: 'APPLIED', entry: made };
}
