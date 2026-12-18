/**
 * Governance by exception: BOUNDED, RESUMABLE PERSISTENCE of the ledger over the KvStore port (family EXCEPTION_LEDGER; no Forge import).
 *
 * Layout (every value <= BUCKET_BYTE_BUDGET = 192 KiB, measured on the serialised canonical JSON; the platform limit is 240 KiB):
 *   exl:head                    {version}                         mutable pointer, written LAST (a hint: readers also probe man:<version+1>)
 *   exl:man:<version>           manifest: run id, coverage, counts, bucket map {bucket -> ref}. CREATE-ONLY: creating man:<n+1> IS the commit, and only one writer can.
 *   exl:b:<bucket>:<runKey>     ledger bucket: the entries of the findings whose identity hash starts with <bucket> (256 buckets). Immutable, create-only, keyed by run.
 *   exl:o:<runKey>:<bucket>:<page>  latest outputs of that bucket for that run: candidates (each with its delivery record) and non-quiet suppressions. Immutable pages.
 *   exl:prog                    progress hint of an uncommitted run {runId, done buckets}; a lost hint costs one re-read per bucket, never correctness.
 *   exl:pol:<version>, exl:esc:<id>, exl:escx:<id>   escalation policy versions and human escalation records (escalation.ts).
 * A bucket (not the fingerprint) is chosen by the hash of the IDENTITY key, so a finding whose facts change stays in its bucket.
 *
 * Write order of one run: for each bucket, outputs then the bucket record (the bucket's commit); then man:<n+1> (the run's commit); then head. A kill between any two writes leaves
 * either nothing declared (orphans, deleted by the next run or by delete-all) or a complete run. The same runId resumes: create-only collisions on records carrying the same runId
 * mean "already written by this run". A different runId racing for man:<n+1> loses (CONCURRENT_UPDATE) and retries from the new head: optimistic concurrency per ledger version.
 * Work per invocation is bounded by `maxBucketsPerInvocation`; the pump calls again with the same observation until COMMITTED.
 */
import { byteLength, canonicalJson, parseUtcIso, sha256Hex } from '../canonical';
import { isAlreadyExists } from '../publication';
import { isRateLimited, retryAfterOf, type Fence, type KvStore } from '../kvPort';
import { exlBucketKey, exlHeadKey, exlManifestKey, exlOutputKey, exlProgressKey, ttlFor } from '../storageKeys';
import { CHUNK_BYTE_BUDGET } from '../shardedEvidence';
import { findingIdentityOf } from '../../../resolvers/findingLifecycle';
import {
  applyObservation, emptyLedger, MAX_LEDGER_ENTRIES, validateObservation, type CoverageLevel, type EvalContext, type Ledger, type LedgerEntry, type NotificationCandidate, type Observation, type SuppressionRecord,
} from './findingLedger';
import { validateEscalationPolicy } from './escalation';
import { applyDelivery, newDelivery, DEFAULT_DELIVERY_POLICY, type DeliveryEvent, type DeliveryPolicy, type DeliveryRecord } from './candidateLifecycle';
import { buildExceptionsView, compareViewItems, groupOf, viewItemOf, type ExceptionsView, type ViewItem } from './exceptionsView';

export const BUCKET_COUNT = 256;
export const BUCKET_BYTE_BUDGET = CHUNK_BYTE_BUDGET;
const PAGE_RESERVE = 2 * 1024;
export const DEFAULT_RESOLVED_RETENTION_DAYS = 90;
export const DEFAULT_MAX_BUCKETS_PER_INVOCATION = 64;
export const DEFAULT_GC_DELETES_PER_INVOCATION = 100;
const REFRESH_DAYS = 90, DAY_MS = 86_400_000, PROGRESS_SAVE_EVERY = 16, COVERAGE_BUCKET = 'cv';

export interface LedgerPersistPolicy {
  /** RESOLVED_OBSERVED entries older than this (since they were resolved) are pruned. A pruned finding that returns is NEW again (its history is gone). Default 90 days = the raw-evidence retention class. */
  readonly resolvedRetentionDays: number;
  readonly maxBucketsPerInvocation: number;
  readonly gcDeletesPerInvocation: number;
  /** May only LOWER the 192 KiB bucket budget (a test of the refusal, or an owner who wants more headroom). */
  readonly bucketByteBudget: number;
}
export const DEFAULT_PERSIST_POLICY: LedgerPersistPolicy = Object.freeze({ resolvedRetentionDays: DEFAULT_RESOLVED_RETENTION_DAYS, maxBucketsPerInvocation: DEFAULT_MAX_BUCKETS_PER_INVOCATION, gcDeletesPerInvocation: DEFAULT_GC_DELETES_PER_INVOCATION, bucketByteBudget: BUCKET_BYTE_BUDGET });

interface Summary { readonly actionable: number; readonly unchangedNonCritical: number; readonly improved: number; readonly exceptionAccepted: number; readonly resolvedObserved: number; /** Oldest lastChangedUtc among RESOLVED_OBSERVED entries (for pruning without reading the bucket). */ readonly resolvedOldestUtc: string | null }
interface BucketRef { readonly n: number; readonly bytes: number; readonly writtenAtUtc: string; readonly runKey: string; readonly summary: Summary }
type Counts = { candidates: number; suppressed: number; quietSuppressed: number };
interface Manifest {
  readonly schemaVersion: 1; readonly version: number; readonly runId: string | null; readonly runKey: string | null; readonly observedAtUtc: string | null; readonly committedFromObservedAtUtc: string | null;
  readonly coverage: Ledger['coverage']; readonly passingCount: number; readonly entryCount: number; readonly buckets: Readonly<Record<string, BucketRef>>; readonly outputs: Readonly<Record<string, { runKey: string; pages: number }>>;
  readonly counts: Counts; readonly prunedResolved: number;
}
interface BucketRecord { readonly schemaVersion: 1; readonly bucket: string; readonly runId: string; readonly writtenAtUtc: string; readonly entries: readonly LedgerEntry[] }
interface OutputItem { readonly candidate: NotificationCandidate; readonly delivery: DeliveryRecord }
interface OutputPage { readonly schemaVersion: 1; readonly runId: string; readonly bucket: string; readonly rev: number; readonly candidates: readonly OutputItem[]; readonly suppressed: readonly SuppressionRecord[] }
interface Progress { readonly schemaVersion: 1; readonly runId: string; readonly baseVersion: number; readonly done: Readonly<Record<string, BucketRef | null>>; readonly outputs: Readonly<Record<string, number>>; readonly counts: Counts; readonly pruned: number }

export const bucketOf = (identityKey: string): string => sha256Hex(identityKey).slice(0, 2);
export const runKeyOf = (runId: string): string => sha256Hex(runId).slice(0, 24);
const emptyManifest = (): Manifest => ({ schemaVersion: 1, version: 0, runId: null, runKey: null, observedAtUtc: null, committedFromObservedAtUtc: null, coverage: { state: 'COMPLETE', unknownScopes: [] }, passingCount: 0, entryCount: 0, buckets: {}, outputs: {}, counts: { candidates: 0, suppressed: 0, quietSuppressed: 0 }, prunedResolved: 0 });
const TTL = () => ttlFor('EXCEPTION_LEDGER');
const sortStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type PersistStatus = 'COMMITTED' | 'IN_PROGRESS' | 'IDEMPOTENT_REPLAY' | 'INVALID' | 'CLOCK_REGRESSION' | 'CAPACITY_EXCEEDED' | 'CONCURRENT_UPDATE' | 'FENCE_LOST' | 'RATE_LIMITED' | 'LEDGER_CORRUPT';
export interface PersistResult {
  readonly status: PersistStatus; readonly reasons: readonly string[]; readonly version: number; readonly runId: string;
  /** Candidates produced by THIS invocation (or, on a replay, read back from storage). After a resumed run, readLatestCandidates returns all of the committed run. */
  readonly candidates: readonly NotificationCandidate[];
  readonly bucketsProcessed: number; readonly bucketsRemaining: number; readonly retryAfterSec?: number;
}
export interface LedgerDeps { readonly kv: KvStore; readonly ctx: EvalContext; readonly fence?: Fence; readonly policy?: Partial<LedgerPersistPolicy>; readonly clockMs?: () => number }

const refuse = (status: PersistStatus, runId: string, version: number, ...reasons: string[]): PersistResult => ({ status, reasons, version, runId, candidates: [], bucketsProcessed: 0, bucketsRemaining: 0 });

async function putOnce(kv: KvStore, key: string, value: { readonly runId?: string }): Promise<void> {
  try { await kv.set(key, value, { ttl: TTL(), failIfExists: true }); } catch (e) {
    if (!isAlreadyExists(e)) throw e;
    const cur = await kv.get(key) as { runId?: string } | undefined;
    if (!cur || cur.runId !== value.runId) throw new Error('LEDGER_KEY_CONFLICT');   // another run owns it
  }
}
async function readManifest(kv: KvStore, version: number): Promise<Manifest | null> {
  if (version === 0) return emptyManifest();
  const m = await kv.get(exlManifestKey(version)) as Manifest | undefined;
  return m && m.schemaVersion === 1 && m.version === version && typeof m.buckets === 'object' ? m : null;
}
/** head + manifest, rolling forward over a commit whose head write was lost. 3 reads (head, man:n, man:n+1). */
interface Head { readonly schemaVersion: 1; readonly version: number; readonly runId: string | null; readonly observedAtUtc: string | null; readonly entryCount: number }
const headOf = (m: Manifest): Head => ({ schemaVersion: 1, version: m.version, runId: m.runId, observedAtUtc: m.observedAtUtc, entryCount: m.entryCount });
async function readCurrent(kv: KvStore, retry = true): Promise<{ version: number; manifest: Manifest } | null> {
  const head = await kv.get(exlHeadKey()) as { version?: number } | undefined;
  let v = Number.isInteger(head?.version) ? head!.version as number : 0;
  let m = await readManifest(kv, v);
  if (!m) return retry ? readCurrent(kv, false) : null;   // a reader raced a commit that already collected the old manifest: the head has moved
  const next = await readManifest(kv, v + 1);
  if (next && v + 1 > 0 && next.version === v + 1) { v += 1; m = next; await kv.set(exlHeadKey(), headOf(next), { ttl: TTL() }); }
  return { version: v, manifest: m };
}
export interface LedgerStatus { version: number; runId: string | null; observedAtUtc: string | null; entryCount: number }
/** What the pump asks first: has this run already been applied? 2 reads (head, probe of the next manifest), a few hundred bytes, no write. */
export async function ledgerStatus(kv: KvStore): Promise<LedgerStatus> {
  const head = await kv.get(exlHeadKey()) as Head | undefined;
  const next = await readManifest(kv, (head?.version ?? 0) + 1);       // a commit whose head write was lost is still a commit
  const h = next ? headOf(next) : head;
  return { version: h?.version ?? 0, runId: h?.runId ?? null, observedAtUtc: h?.observedAtUtc ?? null, entryCount: h?.entryCount ?? 0 };
}

const bucketKeyOf = (b: string, ref: BucketRef): string => exlBucketKey(b, ref.runKey);
const readBucket = async (kv: KvStore, b: string, ref: BucketRef): Promise<BucketRecord | null> => { const r = await kv.get(bucketKeyOf(b, ref)) as BucketRecord | undefined; return r && r.schemaVersion === 1 && Array.isArray(r.entries) ? r : null; };
const outKeys = (runKey: string, bucket: string, pages: number): string[] => Array.from({ length: pages }, (_, i) => exlOutputKey(runKey, bucket, i));

function paginate(candidates: OutputItem[], suppressed: SuppressionRecord[], base: { runId: string; bucket: string }): OutputPage[] {
  const mk = (c: OutputItem[], s: SuppressionRecord[]): OutputPage => ({ schemaVersion: 1, runId: base.runId, bucket: base.bucket, rev: 0, candidates: c, suppressed: s });
  const pages: OutputPage[] = []; let c: OutputItem[] = [], s: SuppressionRecord[] = [], size = PAGE_RESERVE;
  const flush = (): void => { pages.push(mk(c, s)); c = []; s = []; size = PAGE_RESERVE; };
  for (const it of candidates) { const n = byteLength(canonicalJson(it)) + 1; if (size + n > BUCKET_BYTE_BUDGET && (c.length || s.length)) flush(); c.push(it); size += n; }
  for (const it of suppressed) { const n = byteLength(canonicalJson(it)) + 1; if (size + n > BUCKET_BYTE_BUDGET && (c.length || s.length)) flush(); s.push(it); size += n; }
  if (c.length || s.length) flush();
  return pages;
}

/** The one pump-callable unit: evaluate an observation against the persisted ledger and persist the result, bounded and resumable. Never a customer action, never a Jira call. */
export async function evaluateAndPersist(deps: LedgerDeps, obs: Observation): Promise<PersistResult> {
  const kv = deps.kv, pol: LedgerPersistPolicy = { ...DEFAULT_PERSIST_POLICY, ...(deps.policy ?? {}) };
  const runId = typeof obs?.runId === 'string' ? obs.runId : '';
  const pbad = validateEscalationPolicy(deps.ctx?.policy); if (pbad.length > 0) return refuse('INVALID', runId, 0, 'ESCALATION_POLICY_INVALID', ...pbad);
  const bad = validateObservation(obs, deps.ctx); if (bad) return refuse('INVALID', runId, 0, bad);
  try { return await run(deps, pol, obs); } catch (e) {
    if (isRateLimited(e)) return { ...refuse('RATE_LIMITED', runId, 0), ...(retryAfterOf(e) !== null ? { retryAfterSec: retryAfterOf(e) as number } : {}) };
    if (e instanceof Error && e.message === 'LEDGER_KEY_CONFLICT') return refuse('CONCURRENT_UPDATE', runId, 0, 'LEDGER_KEY_CONFLICT');
    throw e;
  }
}

async function run(deps: LedgerDeps, pol: LedgerPersistPolicy, obs: Observation): Promise<PersistResult> {
  const kv = deps.kv, runId = obs.runId, runKey = runKeyOf(runId), nowMs = parseUtcIso(obs.observedAtUtc) as number;
  const cur = await readCurrent(kv); if (!cur) return refuse('LEDGER_CORRUPT', runId, 0, 'HEAD_WITHOUT_MANIFEST');
  const { version: V, manifest: M } = cur;
  if (M.runId === runId) { const r = await readLatestCandidates(kv); await collectGarbage(kv, pol.gcDeletesPerInvocation); return { ...refuse('IDEMPOTENT_REPLAY', runId, V), candidates: r }; }   // a commit that was killed before its cleanup is finished here
  if (M.observedAtUtc !== null && nowMs < (parseUtcIso(M.observedAtUtc) as number)) return refuse('CLOCK_REGRESSION', runId, V, 'OBSERVED_BEFORE_LAST_OBSERVATION');

  // progress hint (valid only for this run on this base version); a different uncommitted run's orphans are deleted, bounded
  const stored = await kv.get(exlProgressKey()) as Progress | undefined;
  const P: Progress = stored && stored.schemaVersion === 1 && stored.runId === runId && stored.baseVersion === V ? stored : { schemaVersion: 1, runId, baseVersion: V, done: {}, outputs: {}, counts: { candidates: 0, suppressed: 0, quietSuppressed: 0 }, pruned: 0 };
  let gcBudget = pol.gcDeletesPerInvocation;
  if (stored && P !== stored) { gcBudget -= await deleteBuckets(kv, stored.done, stored.outputs, runKeyOf(stored.runId), gcBudget, M); }

  // group the observation by bucket
  const findings = new Map<string, Observation['findings'][number][]>(), evaluated = new Map<string, string[]>(), excs = new Map<string, NonNullable<Observation['exceptions']>[number][]>();
  for (const f of obs.findings) { const b = bucketOf(findingIdentityOf(f.findingId, f.projectId)); (findings.get(b) ?? findings.set(b, []).get(b) as typeof obs.findings[number][]).push(f); }
  for (const k of obs.evaluatedScopes) { const b = bucketOf(k); (evaluated.get(b) ?? evaluated.set(b, []).get(b) as string[]).push(k); }
  for (const x of obs.exceptions ?? []) if (x && typeof x.findingId === 'string' && typeof x.projectId === 'string') { const b = bucketOf(findingIdentityOf(x.findingId, x.projectId)); (excs.get(b) ?? excs.set(b, []).get(b) as typeof x[]).push(x); }
  const todo = [...new Set([...Object.keys(M.buckets), ...findings.keys()])].sort(sortStr);

  const done: Record<string, BucketRef | null> = { ...P.done }; const outputs: Record<string, number> = { ...P.outputs }; const counts = { ...P.counts }; let pruned = P.pruned;
  const candidates: NotificationCandidate[] = []; let processed = 0, sinceSave = 0;
  const entryTotal = (): number => { let n = 0; for (const b of new Set([...Object.keys(M.buckets), ...Object.keys(done)])) n += b in done ? (done[b]?.n ?? 0) : M.buckets[b].n; return n; };
  const save = async (): Promise<void> => { await kv.set(exlProgressKey(), { schemaVersion: 1, runId, baseVersion: V, done, outputs, counts, pruned } as Progress, { ttl: TTL() }); };
  const lost = async (): Promise<boolean> => !!deps.fence && !(await deps.fence.check());

  // coverage: one candidate per run, in the pseudo-bucket 'cv'
  if (!(COVERAGE_BUCKET in outputs)) {
    const r = applyObservation({ ...emptyLedger(), version: V, lastRunId: M.runId, lastObservedAtUtc: M.observedAtUtc, coverage: M.coverage }, { ...obs, findings: [], evaluatedScopes: [], exceptions: [] }, deps.ctx);
    const items = r.candidates.filter(c => c.kind === 'COVERAGE_DEGRADED').map((c): OutputItem => ({ candidate: c, delivery: newDelivery(c.id) }));
    const sup = r.suppressed.filter(s => s.identityKey === '*coverage*');
    const pages = paginate(items, sup, { runId, bucket: COVERAGE_BUCKET });
    if (pages.length > 0 && await lost()) return refuse('FENCE_LOST', runId, V);
    for (let i = 0; i < pages.length; i++) await putOnce(kv, exlOutputKey(runKey, COVERAGE_BUCKET, i), pages[i]);
    outputs[COVERAGE_BUCKET] = pages.length; counts.candidates += items.length; counts.suppressed += sup.length; candidates.push(...items.map(i => i.candidate));
  }

  for (const b of todo) {
    if (b in done) continue;
    if (processed >= pol.maxBucketsPerInvocation) break;
    const ref = M.buckets[b]; let entries: LedgerEntry[] = [];
    // nothing to do for a bucket that holds only resolved entries, none old enough to prune, and has no finding this run: no read, no rewrite (refreshed before its TTL matters)
    if (ref && !findings.has(b) && ref.n > 0 && ref.summary.resolvedObserved === ref.n && ref.summary.resolvedOldestUtc !== null && nowMs - (parseUtcIso(ref.summary.resolvedOldestUtc) as number) <= pol.resolvedRetentionDays * DAY_MS
      && nowMs - (parseUtcIso(ref.writtenAtUtc) as number) < REFRESH_DAYS * DAY_MS) { done[b] = ref; continue; }
    if (ref) { const rec = await readBucket(kv, b, ref); if (!rec) return refuse('LEDGER_CORRUPT', runId, V, `BUCKET_MISSING:${b}`); entries = [...rec.entries]; }
    const before = entries.length;
    entries = entries.filter(e => !(e.state === 'RESOLVED_OBSERVED' && nowMs - (parseUtcIso(e.lastChangedUtc) as number) > pol.resolvedRetentionDays * DAY_MS));
    const prunedHere = before - entries.length; pruned += prunedHere;
    const fs = findings.get(b) ?? [];
    if (fs.length === 0 && entries.length === 0) { done[b] = null; continue; }
    const slice: Ledger = { ...emptyLedger(), version: V, lastRunId: M.runId, lastObservedAtUtc: M.observedAtUtc, coverage: M.coverage, passingCount: M.passingCount, entries: Object.fromEntries(entries.map(e => [e.identityKey, e])) };
    const r = applyObservation(slice, { ...obs, findings: fs, evaluatedScopes: evaluated.get(b) ?? [], exceptions: excs.get(b) ?? [] }, deps.ctx);
    if (r.status !== 'APPLIED') return refuse(r.status === 'CLOCK_REGRESSION' ? 'CLOCK_REGRESSION' : 'INVALID', runId, V, ...r.reasons);
    const next = Object.values(r.ledger.entries).sort((x, y) => sortStr(x.identityKey, y.identityKey));
    const rec: BucketRecord = { schemaVersion: 1, bucket: b, runId, writtenAtUtc: obs.observedAtUtc, entries: next };
    const bytes = byteLength(canonicalJson(rec));
    if (bytes > Math.min(pol.bucketByteBudget, BUCKET_BYTE_BUDGET)) return refuse('CAPACITY_EXCEEDED', runId, V, `BUCKET_OVERFLOW:${b}:${bytes}`);
    done[b] = null; const provisional = entryTotal() + next.length; delete done[b];
    if (provisional > MAX_LEDGER_ENTRIES) return refuse('CAPACITY_EXCEEDED', runId, V, 'LEDGER_ENTRY_LIMIT');
    const cands = r.candidates.filter(c => c.identityKey !== '*coverage*'), quiet = r.suppressed.filter(s => s.reason === 'QUIET_UNCHANGED_NONCRITICAL').length, sup = r.suppressed.filter(s => s.identityKey !== '*coverage*' && s.reason !== 'QUIET_UNCHANGED_NONCRITICAL');
    const pages = paginate(cands.map((c): OutputItem => ({ candidate: c, delivery: newDelivery(c.id) })), sup, { runId, bucket: b });
    if (await lost()) return { ...refuse('FENCE_LOST', runId, V), candidates, bucketsProcessed: processed };
    for (let i = 0; i < pages.length; i++) await putOnce(kv, exlOutputKey(runKey, b, i), pages[i]);
    const v = buildExceptionsView({ ...slice, entries: r.ledger.entries });
    const nref: BucketRef = { n: next.length, bytes, writtenAtUtc: obs.observedAtUtc, runKey, summary: { actionable: v.actionable.length, ...v.quiet, resolvedOldestUtc: next.filter(e => e.state === 'RESOLVED_OBSERVED').map(e => e.lastChangedUtc).sort(sortStr)[0] ?? null } };
    await putOnce(kv, exlBucketKey(b, runKey), rec);
    done[b] = nref; outputs[b] = pages.length; counts.candidates += cands.length; counts.suppressed += sup.length; counts.quietSuppressed += quiet; candidates.push(...cands);
    processed++; if (++sinceSave >= PROGRESS_SAVE_EVERY) { await save(); sinceSave = 0; }
  }
  const remaining = todo.filter(b => !(b in done)).length;
  if (remaining > 0) { await save(); return { ...refuse('IN_PROGRESS', runId, V), candidates, bucketsProcessed: processed, bucketsRemaining: remaining }; }

  // commit: man:<V+1> create-only is the run's commit; the head follows
  const buckets: Record<string, BucketRef> = { ...M.buckets };
  for (const [b, r] of Object.entries(done)) { if (r === null) delete buckets[b]; else buckets[b] = r; }
  const entryCount = Object.values(buckets).reduce((n, r) => n + r.n, 0);
  if (entryCount > MAX_LEDGER_ENTRIES) return refuse('CAPACITY_EXCEEDED', runId, V, 'LEDGER_ENTRY_LIMIT');
  const outs: Record<string, { runKey: string; pages: number }> = {};
  for (const [b, pages] of Object.entries(outputs)) if (pages > 0) outs[b] = { runKey, pages };
  const man: Manifest = { schemaVersion: 1, version: V + 1, runId, runKey, observedAtUtc: obs.observedAtUtc, committedFromObservedAtUtc: M.observedAtUtc, coverage: { state: obs.coverage.state as CoverageLevel, unknownScopes: [...new Set(obs.coverage.unknownScopes)].sort(sortStr) },
    passingCount: obs.passingCount, entryCount, buckets, outputs: outs, counts, prunedResolved: pruned };
  if (await lost()) return refuse('FENCE_LOST', runId, V);
  await putOnce(kv, exlManifestKey(V + 1), man as unknown as { runId: string });
  await kv.set(exlHeadKey(), headOf(man), { ttl: TTL() });
  await kv.delete(exlProgressKey());
  await sweep(kv, V + 1, man, gcBudget);
  return { ...refuse('COMMITTED', runId, V + 1), candidates, bucketsProcessed: processed, bucketsRemaining: 0 };
}

async function deleteBuckets(kv: KvStore, refs: Readonly<Record<string, BucketRef | null>>, outs: Readonly<Record<string, number>>, runKey: string, budget: number, keep: Manifest): Promise<number> {
  let n = 0;
  const keepKeys = new Set([...Object.entries(keep.buckets).map(([b, r]) => bucketKeyOf(b, r)), ...Object.entries(keep.outputs).flatMap(([b, o]) => outKeys(o.runKey, b, o.pages))]);
  for (const [b, pages] of Object.entries(outs)) for (const k of outKeys(runKey, b, pages)) { if (n >= budget) return n; if (!keepKeys.has(k)) { await kv.delete(k); n++; } }
  for (const [b, r] of Object.entries(refs)) { if (!r) continue; if (n >= budget) return n; const k = bucketKeyOf(b, r); if (!keepKeys.has(k)) { await kv.delete(k); n++; } }
  return n;
}
/** Deletes what an OLDER manifest referenced and the current one does not (bounded); the older manifest goes last, so its existence means "garbage may remain" and a later sweep continues. Returns the budget left. */
async function gc(kv: KvStore, prev: Manifest, next: Manifest, budget: number): Promise<number> {
  const keep = new Set([...Object.entries(next.buckets).map(([b, r]) => bucketKeyOf(b, r)), ...Object.entries(next.outputs).flatMap(([b, o]) => outKeys(o.runKey, b, o.pages))]);
  const garbage = [...Object.entries(prev.buckets).map(([b, r]) => bucketKeyOf(b, r)), ...Object.entries(prev.outputs).flatMap(([b, o]) => outKeys(o.runKey, b, o.pages))].filter(k => !keep.has(k));
  let n = 0;
  for (const k of garbage) { if (n >= budget) return 0; if (await exists(kv, k)) { await kv.delete(k); n++; } }
  if (prev.version > 0) { await kv.delete(exlManifestKey(prev.version)); n++; }
  return Math.max(0, budget - n);
}
/** Existence without reading the value (a bucket is up to 192 KiB = 20 read units): a one-key prefix listing. */
const exists = async (kv: KvStore, key: string): Promise<boolean> => (await kv.list(key, null, 1)).keys[0] === key;
const SWEEP_WINDOW = 4;
/** Garbage of the last SWEEP_WINDOW superseded manifests (a commit whose cleanup budget ran out is finished by later sweeps; at most 4 older manifests are probed). */
async function sweep(kv: KvStore, version: number, current: Manifest, budget: number): Promise<void> {
  let left = budget;
  for (let v = version - 1; v >= Math.max(1, version - SWEEP_WINDOW) && left > 0; v--) { const prev = await readManifest(kv, v); if (prev) left = await gc(kv, prev, current, left); }
}
/** Continues the garbage collection of an earlier commit and drops a stale progress hint (what the pump calls when idle; one replay of a run also does it). 4 reads when there is nothing to collect. Bounded. */
export async function collectGarbage(kv: KvStore, budget = DEFAULT_GC_DELETES_PER_INVOCATION): Promise<void> {
  const cur = await readCurrent(kv); if (!cur) return;
  const prog = await kv.get(exlProgressKey()) as Progress | undefined;
  if (prog && prog.baseVersion < cur.version) { await deleteBuckets(kv, prog.done, prog.outputs, runKeyOf(prog.runId), budget, cur.manifest); await kv.delete(exlProgressKey()); }   // the hint of a run that has since been committed (or superseded)
  await sweep(kv, cur.version, cur.manifest, budget);
}

// ---- readers -------------------------------------------------------------------------------------------------------------------------------------------

/** The latest committed run's candidates with their delivery records. One read per output page. */
export async function readLatestOutputs(kv: KvStore): Promise<{ runId: string | null; items: OutputItem[]; suppressed: SuppressionRecord[]; quietSuppressed: number }> {
  const cur = await readCurrent(kv); const items: OutputItem[] = [], suppressed: SuppressionRecord[] = [];
  if (!cur) return { runId: null, items, suppressed, quietSuppressed: 0 };
  for (const [b, o] of Object.entries(cur.manifest.outputs).sort(([x], [y]) => sortStr(x, y))) for (const k of outKeys(o.runKey, b, o.pages)) { const p = await kv.get(k) as OutputPage | undefined; if (!p) continue; items.push(...p.candidates); suppressed.push(...p.suppressed); }
  return { runId: cur.manifest.runId, items, suppressed, quietSuppressed: cur.manifest.counts.quietSuppressed };
}
export const readLatestCandidates = async (kv: KvStore): Promise<NotificationCandidate[]> => (await readLatestOutputs(kv)).items.map(i => i.candidate);

/**
 * The exceptions view without reading the whole ledger: only buckets that hold actionable items are read (their count is in the manifest); quiet counts of the others come from the
 * manifest summaries. Same ordering rules as buildExceptionsView.
 */
export async function readExceptionsView(kv: KvStore): Promise<ExceptionsView | null> {
  const cur = await readCurrent(kv); if (!cur) return null;
  const m = cur.manifest, entries: Record<string, LedgerEntry> = {}; const extra = { unchangedNonCritical: 0, improved: 0, exceptionAccepted: 0, resolvedObserved: 0 };
  for (const [b, ref] of Object.entries(m.buckets)) {
    if (ref.summary.actionable === 0) { extra.unchangedNonCritical += ref.summary.unchangedNonCritical; extra.improved += ref.summary.improved; extra.exceptionAccepted += ref.summary.exceptionAccepted; extra.resolvedObserved += ref.summary.resolvedObserved; continue; }
    const rec = await readBucket(kv, b, ref); if (!rec) throw new Error('LEDGER_CORRUPT');
    for (const e of rec.entries) entries[e.identityKey] = e;
  }
  const v = buildExceptionsView({ schemaVersion: 1, version: m.version, lastRunId: m.runId, lastObservedAtUtc: m.observedAtUtc, coverage: m.coverage, passingCount: m.passingCount, entries });
  return { ...v, quiet: { unchangedNonCritical: v.quiet.unchangedNonCritical + extra.unchangedNonCritical, improved: v.quiet.improved + extra.improved, exceptionAccepted: v.quiet.exceptionAccepted + extra.exceptionAccepted, resolvedObserved: v.quiet.resolvedObserved + extra.resolvedObserved } };
}
/** Every entry of the committed ledger (reads every bucket: tests, export and migration only; the view and the pump never need it). */
export async function readFullLedger(kv: KvStore): Promise<Ledger | null> {
  const cur = await readCurrent(kv); if (!cur) return null;
  const entries: Record<string, LedgerEntry> = {};
  for (const [b, ref] of Object.entries(cur.manifest.buckets)) { const rec = await readBucket(kv, b, ref); if (!rec) throw new Error('LEDGER_CORRUPT'); for (const e of rec.entries) entries[e.identityKey] = e; }
  const m = cur.manifest; return { schemaVersion: 1, version: m.version, lastRunId: m.runId, lastObservedAtUtc: m.observedAtUtc, coverage: m.coverage, passingCount: m.passingCount, entries };
}

// ---- bounded readers (R76h): every DTO below has a size that does NOT grow with the ledger ---------------------------------------------------------------
//
// readExceptionsView (above) builds EVERY actionable item (about 677 bytes each: 13.5 MB at 19,998 findings, MEASURED_LOCAL) and is for the pump only; no response may carry it.
// The administrator surface uses readExceptionsHeadline (summary + the top HEADLINE_TOP items in the fixed priority order + delivery state of those items only) and readExceptionsPage
// (complete detail, cursor-paged in a stable order: bucket ascending, then identityKey ascending; each entry appears in exactly one page of one snapshot).

export const HEADLINE_TOP = 200, PAGE_DEFAULT_LIMIT = 100, PAGE_MAX_LIMIT = 200, PAGE_MAX_BUCKET_READS = 24, SUMMARY_TOP_PROJECTS = 20, SUMMARY_MAX_FINDING_TYPES = 100;
export interface ExceptionsSnapshot { readonly version: number; readonly runId: string | null; readonly observedAtUtc: string | null }
export interface ExceptionsSummary {
  readonly snapshot: ExceptionsSnapshot;
  /** Actionable entries only (what needs attention); quiet entries are counted in `quiet` of the view, as before. */
  readonly actionable: number; readonly byGroup: Readonly<Record<string, number>>; readonly bySeverity: Readonly<Record<string, number>>; readonly byState: Readonly<Record<string, number>>;
  readonly byFinding: Readonly<Record<string, number>>; readonly escalated: number;
  readonly topProjects: ReadonlyArray<{ readonly projectId: string; readonly count: number }>; readonly projectsDistinct: number; readonly otherProjectsActionable: number;
}
export interface ExceptionsHeadline {
  readonly snapshot: ExceptionsSnapshot; readonly view: ExceptionsView; readonly summary: ExceptionsSummary; readonly actionableTotal: number;
  readonly delivery: Readonly<Record<string, DeliveryRecord>>;
}
const snapshotOf = (m: Manifest): ExceptionsSnapshot => ({ version: m.version, runId: m.runId, observedAtUtc: m.observedAtUtc });
const bump = (o: Record<string, number>, k: string, cap = Infinity): void => { if (k in o || Object.keys(o).length < cap) o[k] = (o[k] ?? 0) + 1; else o.OTHER = (o.OTHER ?? 0) + 1; };

async function deliveryOf(kv: KvStore, m: Manifest, buckets: Iterable<string>, keys: ReadonlySet<string>): Promise<Record<string, DeliveryRecord>> {
  const out: Record<string, DeliveryRecord> = {};
  for (const b of [...new Set(buckets)].sort(sortStr)) { const o = m.outputs[b]; if (!o) continue; for (const k of outKeys(o.runKey, b, o.pages)) { const p = await kv.get(k) as OutputPage | undefined; if (!p) continue; for (const i of p.candidates) if (keys.has(i.candidate.identityKey)) out[i.candidate.identityKey] = i.delivery; } }
  return out;
}

/** One scan of the actionable buckets: summary counts (bounded keys), the top HEADLINE_TOP items in priority order, delivery state of those items. No full item list is ever held. */
export async function readExceptionsHeadline(kv: KvStore, top = HEADLINE_TOP): Promise<ExceptionsHeadline | null> {
  const cur = await readCurrent(kv); if (!cur || cur.version === 0) return null;                // version 0 = no ledger committed yet (never an all-clear)
  const m = cur.manifest, unknown = m.coverage.unknownScopes; const extra = { unchangedNonCritical: 0, improved: 0, exceptionAccepted: 0, resolvedObserved: 0 }, quiet = { ...extra };
  const byGroup: Record<string, number> = {}, bySeverity: Record<string, number> = {}, byState: Record<string, number> = {}, byFinding: Record<string, number> = {}, byProject = new Map<string, number>();
  let keep: Array<{ e: LedgerEntry; g: number }> = [], actionable = 0, escalated = 0; const lessThan = (x: { e: LedgerEntry; g: number }, y: { e: LedgerEntry; g: number }): number => compareViewItems({ group: x.g, severity: x.e.severity, firstSeenUtc: x.e.firstSeenUtc, identityKey: x.e.identityKey }, { group: y.g, severity: y.e.severity, firstSeenUtc: y.e.firstSeenUtc, identityKey: y.e.identityKey });
  for (const [b, ref] of Object.entries(m.buckets).sort(([x], [y]) => sortStr(x, y))) {
    if (ref.summary.actionable === 0) { extra.unchangedNonCritical += ref.summary.unchangedNonCritical; extra.improved += ref.summary.improved; extra.exceptionAccepted += ref.summary.exceptionAccepted; extra.resolvedObserved += ref.summary.resolvedObserved; continue; }
    const rec = await readBucket(kv, b, ref); if (!rec) throw new Error('LEDGER_CORRUPT');
    for (const e of rec.entries) {
      const g = groupOf(e);
      if (g < 0) { if (e.state === 'UNCHANGED') quiet.unchangedNonCritical++; else if (e.state === 'IMPROVED') quiet.improved++; else if (e.state === 'EXCEPTION_ACCEPTED') quiet.exceptionAccepted++; else quiet.resolvedObserved++; continue; }
      actionable++; if (e.escalation) escalated++; bump(byGroup, String(g)); bump(bySeverity, e.severity); bump(byState, e.state); bump(byFinding, e.findingId, SUMMARY_MAX_FINDING_TYPES); byProject.set(e.projectId, (byProject.get(e.projectId) ?? 0) + 1);
      keep.push({ e, g }); if (keep.length > 4 * top) { keep.sort(lessThan); keep = keep.slice(0, top); }
    }
  }
  keep.sort(lessThan); keep = keep.slice(0, top);
  const projects = [...byProject.entries()].sort(([ax, an], [bx, bn]) => bn - an || sortStr(ax, bx)); const topProjects = projects.slice(0, SUMMARY_TOP_PROJECTS).map(([projectId, count]) => ({ projectId, count }));
  const base = buildExceptionsView({ schemaVersion: 1, version: m.version, lastRunId: m.runId, lastObservedAtUtc: m.observedAtUtc, coverage: m.coverage, passingCount: m.passingCount, entries: {} });
  const items = keep.map(({ e, g }) => viewItemOf(e, g, unknown));
  const view: ExceptionsView = { ...base, actionable: items, quiet: { unchangedNonCritical: quiet.unchangedNonCritical + extra.unchangedNonCritical, improved: quiet.improved + extra.improved, exceptionAccepted: quiet.exceptionAccepted + extra.exceptionAccepted, resolvedObserved: quiet.resolvedObserved + extra.resolvedObserved } };
  const delivery = await deliveryOf(kv, m, items.map(i => bucketOf(i.identityKey)), new Set(items.map(i => i.identityKey)));
  const snapshot = snapshotOf(m);
  return { snapshot, view, actionableTotal: actionable, delivery, summary: { snapshot, actionable, byGroup, bySeverity, byState, byFinding, escalated, topProjects, projectsDistinct: projects.length, otherProjectsActionable: projects.slice(SUMMARY_TOP_PROJECTS).reduce((s, [, n]) => s + n, 0) } };
}

export interface PageFilter { readonly severity?: string; readonly state?: string; readonly findingId?: string; readonly projectId?: string; readonly escalation?: boolean }
export type PageScope = 'ACTIONABLE' | 'ALL';
export interface PageRequest { readonly cursor?: string | null; readonly limit?: number; readonly scope?: PageScope; readonly filter?: PageFilter }
export type PageResult =
  | { readonly status: 'NO_LEDGER' }
  | { readonly status: 'CURSOR_INVALID'; readonly reason: string }
  | { readonly status: 'SNAPSHOT_CHANGED'; readonly pinned: ExceptionsSnapshot; readonly current: ExceptionsSnapshot }
  | { readonly status: 'OK'; readonly snapshot: ExceptionsSnapshot; readonly scope: PageScope; readonly items: readonly ViewItem[]; readonly delivery: Readonly<Record<string, DeliveryRecord>>; readonly nextCursor: string | null; readonly complete: boolean; readonly bucketsRead: number; readonly limit: number };
interface CursorBody { readonly v: number; readonly r: string | null; readonly s: PageScope; readonly f: string; readonly b: string; readonly k: string }
const filterKey = (f: PageFilter | undefined): string => sha256Hex(canonicalJson({ severity: f?.severity ?? null, state: f?.state ?? null, findingId: f?.findingId ?? null, projectId: f?.projectId ?? null, escalation: f?.escalation ?? null })).slice(0, 16);
export const encodeCursor = (c: CursorBody): string => Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
function decodeCursor(raw: string): CursorBody | null {
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try { const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>; return Number.isInteger(c.v) && (c.v as number) >= 0 && (c.r === null || typeof c.r === 'string') && (c.s === 'ACTIONABLE' || c.s === 'ALL') && typeof c.f === 'string' && typeof c.b === 'string' && typeof c.k === 'string' && c.k.length <= 300 ? c as unknown as CursorBody : null; } catch { return null; }
}
const matches = (e: LedgerEntry, f: PageFilter | undefined): boolean => !f || ((f.severity === undefined || e.severity === f.severity) && (f.state === undefined || e.state === f.state) && (f.findingId === undefined || e.findingId === f.findingId) && (f.projectId === undefined || e.projectId === f.projectId) && (f.escalation === undefined || e.escalation === f.escalation));

/**
 * Complete detail, one bounded page per call. Order: bucket ascending, identityKey ascending (stable, independent of state changes within a snapshot). The cursor pins the committed ledger version: if the
 * ledger was replaced between two calls the answer is SNAPSHOT_CHANGED (naming both snapshots) and the caller restarts: a page set never mixes two versions, so nothing is omitted or duplicated within a snapshot.
 * A call reads at most PAGE_MAX_BUCKET_READS buckets: when that bound is hit with a short page the cursor still advances (an empty page with a nextCursor is valid; `complete` is true only when the last bucket was passed).
 */
export async function readExceptionsPage(kv: KvStore, req: PageRequest): Promise<PageResult> {
  const scope: PageScope = req.scope ?? 'ACTIONABLE'; const limit = Math.min(PAGE_MAX_LIMIT, Math.max(1, Math.trunc(req.limit ?? PAGE_DEFAULT_LIMIT))); const fk = filterKey(req.filter);
  const cur = await readCurrent(kv); if (!cur || cur.version === 0) return { status: 'NO_LEDGER' };
  let from: CursorBody | null = null;
  if (req.cursor) {
    from = decodeCursor(req.cursor); if (!from) return { status: 'CURSOR_INVALID', reason: 'CURSOR_MALFORMED' };
    if (from.s !== scope || from.f !== fk) return { status: 'CURSOR_INVALID', reason: 'CURSOR_REQUEST_MISMATCH' };
    if (from.v !== cur.version || from.r !== cur.manifest.runId) return { status: 'SNAPSHOT_CHANGED', pinned: { version: from.v, runId: from.r, observedAtUtc: null }, current: snapshotOf(cur.manifest) };
  }
  const m = cur.manifest, unknown = m.coverage.unknownScopes, order = Object.keys(m.buckets).sort(sortStr); const items: ViewItem[] = []; let reads = 0, next: CursorBody | null = null, i = 0, lastB = '';
  const pin = (b: string, k: string): CursorBody => ({ v: m.version, r: m.runId, s: scope, f: fk, b, k });
  if (from) { while (i < order.length && order[i] < from.b) i++; }
  for (; i < order.length; i++) {
    const b = order[i], ref = m.buckets[b]; const resumeKey = from && from.b === b ? from.k : '';
    if (scope === 'ACTIONABLE' && ref.summary.actionable === 0) continue;
    if (reads >= PAGE_MAX_BUCKET_READS) { next = pin(b, resumeKey); break; }
    reads++; const rec = await readBucket(kv, b, ref);
    if (!rec) { const now = await readCurrent(kv); if (now && (now.version !== m.version || now.manifest.runId !== m.runId)) return { status: 'SNAPSHOT_CHANGED', pinned: snapshotOf(m), current: snapshotOf(now.manifest) }; throw new Error('LEDGER_CORRUPT'); }
    const sorted = [...rec.entries].sort((x, y) => sortStr(x.identityKey, y.identityKey));
    for (let j = 0; j < sorted.length; j++) {
      const e = sorted[j]; if (resumeKey && e.identityKey <= resumeKey) continue;
      const g = groupOf(e); if (scope === 'ACTIONABLE' && g < 0) continue; if (!matches(e, req.filter)) continue;
      if (items.length >= limit) { next = pin(lastB, items[items.length - 1].identityKey); break; }   // the cursor names the bucket of the LAST RETURNED item, never the bucket where the overflow was noticed
      items.push(viewItemOf(e, g, unknown)); lastB = b;
    }
    if (next) break;
  }
  const delivery = await deliveryOf(kv, m, items.map(x => bucketOf(x.identityKey)), new Set(items.map(x => x.identityKey)));
  return { status: 'OK', snapshot: snapshotOf(m), scope, items, delivery, nextCursor: next ? encodeCursor(next) : null, complete: next === null, bucketsRead: reads, limit };
}

// ---- delivery -----------------------------------------------------------------------------------------------------------------------------------------

/** Records a delivery event for a candidate of the latest committed run (found by bucket: the candidate's identity key). Read-modify-write of one page with a revision check right before the write (plain KVS has no compare-and-set: the delivery worker runs under the pump lease). */
export async function recordDeliveryEvent(kv: KvStore, candidate: NotificationCandidate, ev: DeliveryEvent, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): Promise<{ ok: true; record: DeliveryRecord } | { ok: false; reason: string }> {
  const cur = await readCurrent(kv); if (!cur) return { ok: false, reason: 'NO_LEDGER' };
  const b = candidate.identityKey === '*coverage*' ? COVERAGE_BUCKET : bucketOf(candidate.identityKey), o = cur.manifest.outputs[b];
  if (!o) return { ok: false, reason: 'CANDIDATE_NOT_IN_LATEST_RUN' };
  for (const k of outKeys(o.runKey, b, o.pages)) {
    const p = await kv.get(k) as OutputPage | undefined; const i = p ? p.candidates.findIndex(x => x.candidate.id === candidate.id) : -1;
    if (!p || i < 0) continue;
    const r = applyDelivery(p.candidates[i].delivery, ev, policy); if (!r.ok) return { ok: false, reason: (r as { reason: string }).reason };
    const again = await kv.get(k) as OutputPage | undefined; if (!again || again.rev !== p.rev) return { ok: false, reason: 'CONCURRENT_DELIVERY_UPDATE' };
    const items = p.candidates.map((x, j) => (j === i ? { ...x, delivery: r.record } : x));
    await kv.set(k, { ...p, rev: p.rev + 1, candidates: items }, { ttl: TTL() });
    return { ok: true, record: r.record };
  }
  return { ok: false, reason: 'CANDIDATE_NOT_IN_LATEST_RUN' };
}
