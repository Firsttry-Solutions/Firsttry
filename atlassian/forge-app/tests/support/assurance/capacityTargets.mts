/**
 * Test utility (Lane 5): the capacity targets T1 to T10 of r64_capacity_economics_model.md section 3.1 as DATA plus pure evaluators.
 *
 * MODEL versus MEASURED: `MODEL_TARGETS` holds the numbers of the capacity MODEL (a document, never a measurement). A `measured` object comes from the
 * deterministic scale harness (a simulation of Forge platform limits, never a hosted measurement). An evaluator compares the two and returns a status:
 *   PASS         every check holds against the unmodified targets;
 *   BLOCKED      at least one check fails on the CURRENT architecture; the target is NOT weakened, the failing checks are listed, and the dependency is named;
 *   UNVERIFIED   the harness cannot measure it (T9 memory).
 * There is no code path that turns a failing check into PASS (tested), and no tolerance beyond the model's own 125% / 110% factors, which are already in
 * the table below.
 */
import { KIB } from '../scale/index.mts';
import { contentHashOf } from '../../../src/domain/enterprise/canonical';

export type ClassName = 'small' | 'medium' | 'large' | 'xl';
export type TargetId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'T8' | 'T9' | 'T10';
export type Status = 'PASS' | 'BLOCKED' | 'UNVERIFIED';

export interface ModelTarget {
  jiraCalls: number;
  wallP95S: number;
  longestInvocationS: number;
  storageBytesPerCollection: number;
  exportPackBytes: number;
  queueEvents: number;
}
/** r64 capacity model section 3.1 (125% of the model, calls 100% exact). MODEL values, never measurements. */
export const MODEL_TARGETS: Readonly<Record<ClassName, Readonly<ModelTarget>>> = Object.freeze({
  small: Object.freeze({ jiraCalls: 206, wallP95S: 39, longestInvocationS: 20, storageBytesPerCollection: 32_000, exportPackBytes: 75_400, queueEvents: 6 }),
  medium: Object.freeze({ jiraCalls: 2_835, wallP95S: 128, longestInvocationS: 20, storageBytesPerCollection: 216_600, exportPackBytes: 429_000, queueEvents: 9 }),
  large: Object.freeze({ jiraCalls: 31_323, wallP95S: 14_066, longestInvocationS: 23, storageBytesPerCollection: 2_210_000, exportPackBytes: 4_220_000, queueEvents: 63 }),
  xl: Object.freeze({ jiraCalls: 131_403, wallP95S: 24_472, longestInvocationS: 26, storageBytesPerCollection: 7_290_000, exportPackBytes: 13_970_000, queueEvents: 246 }),
});
export const VALUE_CEILING_BYTES = 200 * KIB;
export const RESPONSE_CEILING_BYTES = 4_800_000;
export const UI_LIMIT_S = 25;
export const ASYNC_LIMIT_S = 900;

/**
 * Content hash of a stored snapshot with every collection-time field removed (T6 and T10 say "timestamps excluded"). The shipped `canonicalHash` is NOT
 * time-independent: it covers `buildUtc` and `collection.collectedAtUtc` (measured: two collections of the same fixture a week apart differ only in
 * those two fields, snapshotId and canonicalHash; a recovered run also differs in `collection.durationMs`). The comparison therefore uses this stripped hash, never the stored `canonicalHash`.
 */
export function timeFreeContentHash(snapshot: any): string {
  const copy = JSON.parse(JSON.stringify(snapshot));
  delete copy.buildUtc; delete copy.canonicalHash; delete copy.snapshotId;
  if (copy.collection) { delete copy.collection.collectedAtUtc; delete copy.collection.durationMs; }
  return contentHashOf(copy);
}

export interface Check { name: string; limit: number | string | boolean; measured: number | string | boolean | null; ok: boolean }
export interface Evaluation { target: TargetId; status: Status; checks: Check[]; blockedBy: string | null }

const BLOCKERS: Readonly<Record<TargetId, string | null>> = Object.freeze({
  T1: 'BLOCKED(depends on Lane 1/2: chunked, checkpointed collection)',
  T2: 'BLOCKED(depends on Lane 1/2: the call pattern of the chunked collector; the shipped single-invocation collector makes a different number of calls than the model formula, and skips the permission analysis at its 18 s deadline for medium and larger)',
  T3: 'BLOCKED(depends on Lane 1: sharded, compressed evidence storage)',
  T4: 'BLOCKED(depends on Lane 1/2: sharded export and pack format 5; the shipped pack stores entries uncompressed)',
  T5: 'BLOCKED(depends on Lane 2: the shipped product uses no queue)',
  T6: 'BLOCKED(depends on Lane 2: resumable checkpoints and an orphan-free commit)',
  T7: 'BLOCKED(depends on Lane 2: schedule slots and a run ledger with SKIPPED_DUPLICATE)',
  T8: 'BLOCKED(depends on the integration owner: licensedAdminOnly is not wired into the resolver registry and no scheduled trigger exists; and depends on Lane 1: the SCHEDULE_RUN governance record envelope is larger than the 300 B ledger target)',
  T9: 'UNVERIFIED(the harness has no memory meter for a Forge function)',
  T10: 'BLOCKED(depends on Lane 1/2: the shipped collector cannot store a snapshot for this class, so there is no content to compare)',
});

const chk = (name: string, limit: Check['limit'], measured: Check['measured'], ok: boolean): Check => ({ name, limit, measured, ok });
const verdict = (target: TargetId, checks: Check[]): Evaluation => {
  const ok = checks.length > 0 && checks.every((c) => c.ok);
  return { target, status: ok ? 'PASS' : 'BLOCKED', checks, blockedBy: ok ? null : BLOCKERS[target] };
};

export interface CollectionMeasured {
  /** The collection finished with a stored, complete snapshot. */
  completed: boolean;
  coverageOverall: string | null;
  invocationStatus: string;
  longestInvocationS: number;
  jiraCalls: number;
  largestValueBytes: number;
  rejectedWrites: number;
  rejectedWriteDetail?: ReadonlyArray<{ op: string; keys: readonly string[]; bytes: number; code: string | null }>;
  storedBytesPerCollection: number;
  maxInvocationS429?: number;
}

export function evaluateT1(cls: ClassName, m: CollectionMeasured): Evaluation {
  const t = MODEL_TARGETS[cls];
  return verdict('T1', [
    // PARTIAL is expected here: every class plants projects hidden from the app identity. FAILED or UNKNOWN means the analysis did not run (the shipped collector skips it at its 18 s deadline).
    chk('collection completed with a stored snapshot and coverage neither FAILED nor UNKNOWN', true, m.completed && m.coverageOverall !== 'FAILED' && m.coverageOverall !== 'UNKNOWN' && m.coverageOverall !== null, m.completed && m.coverageOverall !== 'FAILED' && m.coverageOverall !== 'UNKNOWN' && m.coverageOverall !== null),
    chk(`longest single invocation <= ${t.longestInvocationS} s`, t.longestInvocationS, m.longestInvocationS, m.longestInvocationS <= t.longestInvocationS),
    chk(`every invocation <= ${UI_LIMIT_S} s at 1x latency`, UI_LIMIT_S, m.longestInvocationS, m.longestInvocationS <= UI_LIMIT_S),
    chk('invocation not killed', 'COMPLETED', m.invocationStatus, m.invocationStatus === 'COMPLETED'),
    chk(`wall time <= ${t.wallP95S} s`, t.wallP95S, m.longestInvocationS, m.longestInvocationS <= t.wallP95S),
  ]);
}
export function evaluateT2(cls: ClassName, m: CollectionMeasured): Evaluation {
  const t = MODEL_TARGETS[cls];
  return verdict('T2', [
    chk('Jira calls equal the model exactly on a clean run', t.jiraCalls, m.jiraCalls, m.jiraCalls === t.jiraCalls),
    chk('no calls beyond 125% of the model', Math.floor(t.jiraCalls * 1.25), m.jiraCalls, m.jiraCalls <= Math.floor(t.jiraCalls * 1.25)),
  ]);
}
export function evaluateT3(cls: ClassName, m: CollectionMeasured): Evaluation {
  const t = MODEL_TARGETS[cls];
  return verdict('T3', [
    chk('a snapshot was stored (a class that stores nothing does not pass the storage target)', true, m.storedBytesPerCollection > 0, m.storedBytesPerCollection > 0),
    chk('every KVS value <= 200 KiB', VALUE_CEILING_BYTES, m.largestValueBytes, m.largestValueBytes <= VALUE_CEILING_BYTES),
    chk('zero value-too-large rejections', 0, m.rejectedWrites, m.rejectedWrites === 0),
    chk('stored bytes per collection within the target', t.storageBytesPerCollection, m.storedBytesPerCollection, m.storedBytesPerCollection <= t.storageBytesPerCollection),
  ]);
}
export interface ExportMeasured { status: string; elapsedS: number; responseBytes: number | null; packBytes: number | null; verifierBytes: number; oneByteChangeFails: boolean; verifierFormats: Record<string, 'VERIFIED' | 'NOT_EXERCISED' | 'NOT_AVAILABLE'> }
export function evaluateT4(cls: ClassName, e: ExportMeasured): Evaluation {
  const t = MODEL_TARGETS[cls];
  const fmt = (f: string) => chk(`offline verifier returns INTEGRITY_VERIFIED on format ${f}`, 'VERIFIED', e.verifierFormats[f] ?? 'NOT_EXERCISED', e.verifierFormats[f] === 'VERIFIED');
  return verdict('T4', [
    chk('export invocation completed', 'COMPLETED', e.status, e.status === 'COMPLETED'),
    chk('response <= 4.8 MB', RESPONSE_CEILING_BYTES, e.responseBytes, e.responseBytes !== null && e.responseBytes <= RESPONSE_CEILING_BYTES),
    chk(`export invocation <= ${UI_LIMIT_S} s`, UI_LIMIT_S, e.elapsedS, e.elapsedS <= UI_LIMIT_S),
    chk('single pack within the target', t.exportPackBytes, e.packBytes, e.packBytes !== null && e.packBytes <= t.exportPackBytes),
    fmt('2'), fmt('3'), fmt('4'), fmt('5'),
    chk('a one-byte change to the pack fails verification', true, e.oneByteChangeFails, e.oneByteChangeFails),
  ]);
}
export interface QueueMeasured { queueUsed: boolean; eventsPerCollection: number | null }
export function evaluateT5(cls: ClassName, q: QueueMeasured): Evaluation {
  const t = MODEL_TARGETS[cls];
  return verdict('T5', [
    chk('the collection uses chunk events at all', true, q.queueUsed, q.queueUsed),
    chk('events per collection within the target', t.queueEvents, q.eventsPerCollection, q.eventsPerCollection !== null && q.eventsPerCollection <= t.queueEvents),
  ]);
}
export interface RecoveryCell { writeIndex: number; mode: 'kill-after-write'; snapshotsAfterRecovery: number; orphanChainEntries: number; canonicalHashEqualsClean: boolean; recovered: boolean }
export function evaluateT6(cells: readonly RecoveryCell[]): Evaluation {
  const checks: Check[] = [];
  for (const c of cells) {
    checks.push(chk(`write ${c.writeIndex}: the run recovers`, true, c.recovered, c.recovered));
    checks.push(chk(`write ${c.writeIndex}: no orphan chain entry`, 0, c.orphanChainEntries, c.orphanChainEntries === 0));
    checks.push(chk(`write ${c.writeIndex}: exactly one snapshot`, 1, c.snapshotsAfterRecovery, c.snapshotsAfterRecovery === 1));
    checks.push(chk(`write ${c.writeIndex}: final canonical hash equals the clean run`, true, c.canonicalHashEqualsClean, c.canonicalHashEqualsClean));
  }
  return verdict('T6', checks);
}
export interface DuplicateMeasured { deliveries: number; snapshots: number; jiraCallsAboveOneRun: number; duplicateLedgerEntries: number }
export function evaluateT7(rows: readonly DuplicateMeasured[]): Evaluation {
  const checks: Check[] = [];
  for (const r of rows) {
    checks.push(chk(`${r.deliveries} deliveries: exactly one snapshot`, 1, r.snapshots, r.snapshots === 1));
    checks.push(chk(`${r.deliveries} deliveries: no Jira calls beyond one run`, 0, r.jiraCallsAboveOneRun, r.jiraCallsAboveOneRun === 0));
    checks.push(chk(`${r.deliveries} deliveries: one SKIPPED_DUPLICATE ledger entry per duplicate`, r.deliveries - 1, r.duplicateLedgerEntries, r.duplicateLedgerEntries === r.deliveries - 1));
  }
  return verdict('T7', checks);
}
export interface LicenseMeasured {
  unlicensedJiraCalls: number; unlicensedKvsWritesPerDay: number; ledgerEntryBytes: number; paidResolverResult: string | null; freeFloorWorksWhenUnlicensed: boolean;
  midRunExtraChunks: number; midRunState: string; nonAdminForbiddenBeforeLicense: boolean;
}
export function evaluateT8(l: LicenseMeasured, wiredIntoProduct: boolean): Evaluation {
  return verdict('T8', [
    chk('unlicensed: zero Jira calls', 0, l.unlicensedJiraCalls, l.unlicensedJiraCalls === 0),
    chk('unlicensed: one KVS write per day (the ledger entry)', 1, l.unlicensedKvsWritesPerDay, l.unlicensedKvsWritesPerDay === 1),
    chk('ledger entry <= 300 B', 300, l.ledgerEntryBytes, l.ledgerEntryBytes <= 300),
    chk('paid resolver returns LICENSE_REQUIRED', 'LICENSE_REQUIRED', l.paidResolverResult, l.paidResolverResult === 'LICENSE_REQUIRED'),
    chk('read, export and delete still work when unlicensed', true, l.freeFloorWorksWhenUnlicensed, l.freeFloorWorksWhenUnlicensed),
    chk('licence flipped mid-run: at most one extra chunk', 1, l.midRunExtraChunks, l.midRunExtraChunks <= 1),
    chk('licence flipped mid-run: run marked ABORTED_LICENSE', 'ABORTED_LICENSE', l.midRunState, l.midRunState === 'ABORTED_LICENSE'),
    chk('non-administrator gets FORBIDDEN before any licence detail', true, l.nonAdminForbiddenBeforeLicense, l.nonAdminForbiddenBeforeLicense),
    chk('the gates are wired into the shipped resolvers and a scheduled trigger', true, wiredIntoProduct, wiredIntoProduct),
  ]);
}
export function evaluateT9(): Evaluation {
  return { target: 'T9', status: 'UNVERIFIED', checks: [chk('peak heap <= 70% of configured memory', '70% of 512 MB (1,024 MB for large and XL)', null, false)], blockedBy: BLOCKERS.T9 };
}
export function evaluateT10(r: { fixtureDigestEqual: boolean; expectedFindingsEqual: boolean; canonicalHashEqual: boolean }): Evaluation {
  return verdict('T10', [
    chk('two generator runs with the same seed: byte-identical fixtures', true, r.fixtureDigestEqual, r.fixtureDigestEqual),
    chk('identical expected findings', true, r.expectedFindingsEqual, r.expectedFindingsEqual),
    chk('collecting the same fixture twice yields the same canonical content hash', true, r.canonicalHashEqual, r.canonicalHashEqual),
  ]);
}

/**
 * Comparison of a committed artifact entry with a fresh measurement. Everything must be equal EXCEPT stored and transferred byte counts, which depend on the
 * length of the generated build identity (src/build/backend_build.ts holds a 7 to 40 hex character SHA that the repository's own tests regenerate): a byte
 * figure may differ by at most max(64 bytes, 0.2%). Counts of calls, points, writes, seconds, statuses, check names and limits are compared exactly.
 */
export function artifactMismatches(committed: unknown, fresh: unknown, path = '$', keyHint = ''): string[] {
  const isBytes = /bytes?\b|pack|response|value|stored/i.test(keyHint);
  if (typeof committed === 'number' && typeof fresh === 'number') {
    if (committed === fresh) return [];
    const tol = Math.max(64, Math.abs(committed) * 0.002);
    return isBytes && Math.abs(committed - fresh) <= tol ? [] : [`${path}: ${committed} != ${fresh}`];
  }
  if (Array.isArray(committed) && Array.isArray(fresh)) {
    if (committed.length !== fresh.length) return [`${path}: length ${committed.length} != ${fresh.length}`];
    return committed.flatMap((c, i) => {
      // a failing check carries its figure in `measured`: byte tolerance applies when the check is about bytes
      const hint = c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string' ? (c as { name: string }).name : keyHint;
      return artifactMismatches(c, fresh[i], `${path}[${i}]`, hint);
    });
  }
  if (committed !== null && fresh !== null && typeof committed === 'object' && typeof fresh === 'object') {
    const ck = Object.keys(committed as object).sort(), fk = Object.keys(fresh as object).sort();
    if (ck.join('|') !== fk.join('|')) return [`${path}: keys ${ck.join(',')} != ${fk.join(',')}`];
    return ck.flatMap((k) => {
      const hint = k === 'measured' || k === 'limit' ? keyHint : k;
      return artifactMismatches((committed as Record<string, unknown>)[k], (fresh as Record<string, unknown>)[k], `${path}.${k}`, hint);
    });
  }
  return committed === fresh ? [] : [`${path}: ${JSON.stringify(committed)} != ${JSON.stringify(fresh)}`];
}

/**
 * The pack bundles the offline verifier (verify.mjs), so a pack's size moves by exactly the verifier's size when another lane changes the verifier (measured
 * at integration: the verifier grew from 17,331 to 34,869 bytes and every pack grew by 17,532). `adjustForVerifier` rewrites a COMMITTED entry to the
 * verifier size of the tree under test before comparison: pack figures change by the verifier delta, response figures (base64) by 4/3 of it. Nothing else is
 * adjusted, and the byte tolerance of artifactMismatches still applies on top.
 */
export function adjustForVerifier<T>(entry: T, committedVerifierBytes: number, freshVerifierBytes: number): T {
  const delta = freshVerifierBytes - committedVerifierBytes;
  const copy = JSON.parse(JSON.stringify(entry));
  const exp = copy?.measured?.export;
  if (exp && typeof exp.packBytes === 'number') { exp.packBytes += delta; exp.verifierBytes = freshVerifierBytes; }
  if (exp && typeof exp.responseBytes === 'number') exp.responseBytes += Math.round((delta * 4) / 3);
  for (const e of Object.values(copy?.evaluation?.T4 ? { T4: copy.evaluation.T4 } : {}) as any[]) {
    for (const c of e.failingChecks ?? []) if (/single pack/.test(c.name) && typeof c.measured === 'number') c.measured += delta;
  }
  return copy;
}
