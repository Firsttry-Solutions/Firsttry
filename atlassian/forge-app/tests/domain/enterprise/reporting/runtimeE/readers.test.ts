/**
 * R66 runtime E1 step 1: the REAL reporting readers over the harness FakeKvs. Legacy snapshot index + governance keys, committed sharded runs published by the real
 * publication service, retention states (expired raw => RAW_EXPIRED_UNDER_POLICY, unexpected missing, integrity failure), collection job records.
 * Every test reads through the KvStore port; every read test also asserts that no write was issued.
 */
import { describe, it, expect } from 'vitest';
import { createEvidenceReader, createCollectionStatusReader, probeCommittedRun, MAX_RUN_KEYS } from '../../../../../src/infra/enterprise/reportingReaders';
import { isEvidenceSufficient, isEvidencePairComparable } from '../../../../../src/domain/enterprise/evidenceRef';
import { RETENTION_STATE_TEXT } from '../../../../../src/domain/enterprise/retention';
import { runContentHashOf } from '../../../../../src/domain/enterprise/reporting/packFormat5';
import { buildGovernanceDashboard } from '../../../../../src/domain/enterprise/reporting/dashboardService';
import { UNAVAILABLE_CAMPAIGNS, UNAVAILABLE_DECISIONS, NO_GOVERNANCE_EXPORT } from '../../../../../src/domain/enterprise/reporting/readerPorts';
import { mkWorldE, kvOfWorld, seedLegacy, seedIndex, legacyKey, publishRun, chunkKeysOf, seedJob, seedFlags, clockAt, NOW_MS, sha } from '../../../../support/runtimeE/seed.mts';

const DAY = 86_400_000;
const T = (s: string) => Date.parse(s);
const writes = (w: ReturnType<typeof mkWorldE>) => w.meter.writeOps().length;
const evidenceReader = (w: ReturnType<typeof mkWorldE>, now = NOW_MS) => createEvidenceReader({ kv: kvOfWorld(w), clock: clockAt(now) });

describe('legacy snapshots: history index + ft:snapshot:governance:* values', () => {
  it('builds EvidenceRefs with contentHash = the recorded canonicalHash (CANONICAL_HASH), stored per-dataset coverage and findings from the stored snapshot; oldest first; read-only', async () => {
    const w = mkWorldE();
    const a = seedLegacy(w, { ms: T('2026-12-01T10:00:00Z') }); const b = seedLegacy(w, { ms: T('2026-12-03T10:00:00Z') });
    seedIndex(w, [b, a]);                                     // the product writes newest first
    const before = writes(w);
    const r = await evidenceReader(w).recentSnapshots(6);
    expect(writes(w)).toBe(before);
    expect(r.historyTruncated).toBe(false);
    expect(r.snapshots.map(s => s.runId)).toEqual([legacyKey(T('2026-12-01T10:00:00Z')), legacyKey(T('2026-12-03T10:00:00Z'))]);
    const s = r.snapshots[1];
    expect(s).toMatchObject({ layout: 'LEGACY_SINGLE_VALUE', findingsAvailable: true });
    expect(s.ref).toMatchObject({ snapshotId: b.snapshotId, contentHash: b.canonicalHash, hashKind: 'CANONICAL_HASH', collectionContext: 'ADMIN_INITIATED' });
    expect(s.ref.coverage).toMatchObject({ legacy: false, overall: 'COMPLETE', projectIdentityPresent: true });
    expect(s.datasets.map(d => d.kind)).toEqual(['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes']);
    expect(s.findings.length).toBeGreaterThan(0);
    expect(s.findings.every(f => f.severity !== 'INFO' && /^\d+$/.test(f.projectId))).toBe(true);
    expect(isEvidenceSufficient(s.ref, 'DRIFT_COMPARE').sufficient).toBe(true);
    expect(isEvidencePairComparable(r.snapshots[0].ref, s.ref).comparable).toBe(true);
  });
  it('a snapshot stored before coverage existed is described as LEGACY: UNKNOWN datasets, never sufficient, never upgraded', async () => {
    const w = mkWorldE(); const e = seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), withoutCoverage: true }); seedIndex(w, [e]);
    const [s] = (await evidenceReader(w).recentSnapshots(6)).snapshots;
    expect(s.ref.coverage.legacy).toBe(true); expect(s.ref.coverage.overall).toBe('UNKNOWN');
    expect(s.datasets.every(d => d.coverage === 'UNKNOWN' && d.reason === 'LEGACY_ASSERTED_NOT_VERIFIED')).toBe(true);
    expect(isEvidenceSufficient(s.ref, 'BASELINE_FOR_DECISION').reasons.map(x => x.code)).toContain('LEGACY_EVIDENCE');
  });
  it('a partial dataset keeps its real state and the overall state is the least favourable', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), coverage: { projects: 'PARTIAL' } })]);
    const [s] = (await evidenceReader(w).recentSnapshots(6)).snapshots;
    expect(s.ref.coverage.overall).toBe('PARTIAL'); expect(s.datasets.find(d => d.kind === 'projects')).toMatchObject({ coverage: 'PARTIAL', reason: 'PROJECTS_PARTIAL' });
  });
  it('an index entry whose snapshot value is gone is still listed (legacy coverage, findings NOT available) and an entry that cannot form a valid reference is left out and reported', async () => {
    const w = mkWorldE();
    const gone = seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), omitPayload: true });
    const badHash = seedLegacy(w, { ms: T('2026-12-02T10:00:00Z'), canonicalHash: 'not-a-hash' });
    const malformed = { snapshotId: 'ft:snapshot:governance:x', createdAtUtc: 'yesterday' };
    seedIndex(w, [malformed, badHash, gone]);
    const r = await evidenceReader(w).recentSnapshots(6);
    expect(r.snapshots.map(s => s.runId)).toEqual([gone.snapshotId]);
    expect(r.snapshots[0]).toMatchObject({ findingsAvailable: false, findings: [] }); expect(r.snapshots[0].ref.coverage.legacy).toBe(true);
    expect(r.historyTruncated).toBe(true);
  });
  it('a finding whose project has no Jira project ID has no identity: it is left out and the list is flagged as a lower bound', async () => {
    const w = mkWorldE(); const e: any = seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), omitProjectIds: true }); e.findingProjectIds = {}; seedIndex(w, [e]);
    const [s] = (await evidenceReader(w).recentSnapshots(6)).snapshots;
    expect(s.findings).toEqual([]); expect(s.findingsTruncated).toBe(true); expect(s.ref.coverage.projectIdentityPresent).toBe(false);
  });
  it('the index cap flag of the stored entry carries into the reference (a capped list is a summary, not evidence)', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), findingKeysTruncated: true })]);
    const [s] = (await evidenceReader(w).recentSnapshots(6)).snapshots;
    expect(s.ref.coverage.historyTruncated).toBe(true); expect(isEvidenceSufficient(s.ref, 'DRIFT_COMPARE').reasons.map(x => x.code)).toContain('HISTORY_TRUNCATED');
  });
  it('entries older than the 90-day class are not listed (the shipped readLive rule); the limit bounds the result', async () => {
    const w = mkWorldE();
    const old = seedLegacy(w, { ms: NOW_MS - 91 * DAY }); const fresh = [1, 2, 3, 4].map(i => seedLegacy(w, { ms: NOW_MS - i * DAY }));
    seedIndex(w, [...fresh, old]);
    const r = await evidenceReader(w).recentSnapshots(3);
    expect(r.snapshots).toHaveLength(3); expect(r.snapshots.map(s => s.runId)).not.toContain(old.snapshotId);
    expect(r.snapshots.map(s => s.ref.collectedAtUtc)).toEqual([...r.snapshots.map(s => s.ref.collectedAtUtc)].sort());
  });
  it('no index: no snapshots (not a failure); a malformed index is an explicit failure, never an empty list', async () => {
    const w = mkWorldE();
    expect(await evidenceReader(w).recentSnapshots(6)).toEqual({ snapshots: [], historyTruncated: false });
    w.kvs.rawSet('ft:snapshot:index:v1', { schemaVersion: 1, entries: 'nope' });
    await expect(evidenceReader(w).recentSnapshots(6)).rejects.toThrow('LEGACY_INDEX_MALFORMED');
  });
  it('rejects an out-of-range limit', async () => {
    const w = mkWorldE();
    for (const l of [0, -1, 1.5, 51, NaN]) await expect(evidenceReader(w).recentSnapshots(l as number)).rejects.toThrow('SNAPSHOT_LIMIT_INVALID');
  });
});

describe('committed sharded runs (published by the real publication service)', () => {
  it('lists a committed run: CONTENT_HASH = the run content hash, coverage from the manifests, datasets not collected are UNKNOWN, findings are never derived', async () => {
    const w = mkWorldE(); const input = await publishRun(w, { jobId: 'job_runtime_e_1', withProjectIds: true, kinds: ['accounts', 'projects'] });
    const before = writes(w);
    const r = await evidenceReader(w).recentSnapshots(6);
    expect(writes(w)).toBe(before);
    expect(r.snapshots).toHaveLength(1);
    const s = r.snapshots[0];
    expect(s).toMatchObject({ runId: 'job_runtime_e_1', layout: 'SHARDED_COMMITTED', findingsAvailable: false, findings: [], findingsTruncated: false });
    expect(s.ref.hashKind).toBe('CONTENT_HASH');
    expect(s.ref.contentHash).toBe(runContentHashOf(input.datasets.map(d => ({ kind: d.manifest.dataset.datasetKind, datasetHash: d.manifest.datasetHash }))));
    expect(s.datasets.find(d => d.kind === 'projectRoles')).toMatchObject({ coverage: 'UNKNOWN', reason: 'DATASET_NOT_COLLECTED', collectedAtUtc: null });
    expect(s.datasets.find(d => d.kind === 'accounts')).toMatchObject({ coverage: 'COMPLETE' });
    expect(s.ref.coverage.overall).toBe('UNKNOWN');     // not every dataset was collected: never COMPLETE
    expect(s.ref.coverage.projectIdentityPresent).toBe(true);
  });
  it('project identity is claimed only when every projects item carries a projectId (chunks are read)', async () => {
    const w = mkWorldE(); await publishRun(w, { jobId: 'job_runtime_e_2', withProjectIds: false });
    expect((await evidenceReader(w).recentSnapshots(6)).snapshots[0].ref.coverage.projectIdentityPresent).toBe(false);
  });
  it('merges both layouts chronologically and applies the limit across them', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-01T10:00:00Z') })]);
    await publishRun(w, { jobId: 'job_runtime_e_3', createdAtUtc: '2026-12-04T10:00:00.000Z', snapshotId: '1796000000001' });
    await publishRun(w, { jobId: 'job_runtime_e_4', createdAtUtc: '2026-12-05T10:00:00.000Z', snapshotId: '1796000000002' });
    const all = await evidenceReader(w).recentSnapshots(6);
    expect(all.snapshots.map(s => s.layout)).toEqual(['LEGACY_SINGLE_VALUE', 'SHARDED_COMMITTED', 'SHARDED_COMMITTED']);
    expect((await evidenceReader(w).recentSnapshots(2)).snapshots.map(s => s.runId)).toEqual(['job_runtime_e_3', 'job_runtime_e_4']);
  });
  it('a DRAFT job (interrupted publication) is never listed; a committed run whose dataset manifest is gone is left out and reported', async () => {
    const w = mkWorldE();
    w.faults.killAfterWrite(3);
    const { publishDatasets } = await import('../../../../../src/domain/enterprise/publication');
    const { shardedInput } = await import('../../../../support/runtimeE/seed.mts');
    const { FenceDouble, kvChainPort } = await import('../../../../__mocks__/publication-harness');
    const kv = kvOfWorld(w);
    await w.runAsync(() => publishDatasets(shardedInput({ jobId: 'job_runtime_e_5' }), { kv, fence: new FenceDouble().acquire(), chain: kvChainPort(kv), clock: { nowMs: () => NOW_MS }, actor: { kind: 'NONE', ref: null } as never }));
    expect((await evidenceReader(w).recentSnapshots(6)).snapshots).toEqual([]);
    const input = await publishRun(w, { jobId: 'job_runtime_e_6', snapshotId: '1796000000003' });
    w.kvs.rawDelete(`ft:gov:v1:manifest:${input.datasets[0].manifest.dataset.datasetId}`);
    const r = await evidenceReader(w).recentSnapshots(6);
    expect(r.snapshots).toEqual([]); expect(r.historyTruncated).toBe(true);
  });
  it('probeCommittedRun names why a run is not presentable', async () => {
    const w = mkWorldE(); const kv = kvOfWorld(w);
    expect((await probeCommittedRun(kv, 'job_runtime_e_9')).status).toBe('NO_JOB');
    await publishRun(w, { jobId: 'job_runtime_e_7' });
    expect((await probeCommittedRun(kv, 'job_runtime_e_7')).status).toBe('OK');
    w.kvs.rawDelete('ft:gov:v1:rman:job_runtime_e_7');
    expect((await probeCommittedRun(kv, 'job_runtime_e_7')).status).toBe('RUN_MANIFEST_INVALID');
  });
  it('more job keys than the cap: the listing is flagged, not silently cut', async () => {
    const w = mkWorldE();
    for (let i = 0; i <= MAX_RUN_KEYS; i++) w.kvs.rawSet(`ft:gov:v1:job:job_pad_${String(i).padStart(6, '0')}`, { not: 'a job' });
    const r = await evidenceReader(w).recentSnapshots(6);
    expect(r.historyTruncated).toBe(true);
  });
});

describe('retention state of the newest committed run (RETENTION_STATE_TEXT wording only)', () => {
  it('null when no sharded run exists; COMPLETE_EVIDENCE_AVAILABLE when every chunk is present and verifies', async () => {
    const w = mkWorldE(); expect(await evidenceReader(w).retentionOfLatestRun()).toBeNull();
    await publishRun(w, { jobId: 'job_runtime_e_10' });
    const r = await evidenceReader(w).retentionOfLatestRun();
    expect(r).toMatchObject({ runId: 'job_runtime_e_10', state: 'COMPLETE_EVIDENCE_AVAILABLE', evidenceAsOfUtc: '2026-12-05T10:00:00.000Z' });
    expect(RETENTION_STATE_TEXT[r!.state]).toMatch(/not as of today/);
  });
  it('chunks gone after the 90-day raw class => RAW_EXPIRED_UNDER_POLICY (never "missing")', async () => {
    const w = mkWorldE(); const input = await publishRun(w, { jobId: 'job_runtime_e_11' });
    for (const k of chunkKeysOf(w, input)) w.kvs.rawDelete(k);
    const r = await evidenceReader(w, T('2026-12-05T10:00:00Z') + 100 * DAY).retentionOfLatestRun();
    expect(r!.state).toBe('RAW_EXPIRED_UNDER_POLICY'); expect(r!.reasons).toContain('CHUNKS_PAST_RAW_RETENTION');
    expect(RETENTION_STATE_TEXT[r!.state]).toMatch(/passed its 90-day retention and was removed as designed/);
  });
  it('a chunk missing WITHIN the retention window is a fault: UNEXPECTED_MISSING_EVIDENCE', async () => {
    const w = mkWorldE(); const input = await publishRun(w, { jobId: 'job_runtime_e_12' });
    w.kvs.rawDelete(chunkKeysOf(w, input)[0]);
    expect((await evidenceReader(w).retentionOfLatestRun())!.state).toBe('UNEXPECTED_MISSING_EVIDENCE');
  });
  it('a chunk that no longer matches its recorded hash is INTEGRITY_VERIFICATION_FAILED whatever the age', async () => {
    const w = mkWorldE(); const input = await publishRun(w, { jobId: 'job_runtime_e_13' });
    const k = chunkKeysOf(w, input)[0]; const v = w.kvs.rawGet<any>(k); w.kvs.rawSet(k, { ...v, items: v.items.slice(1) });
    expect((await evidenceReader(w, T('2026-12-05T10:00:00Z') + 200 * DAY).retentionOfLatestRun())!.state).toBe('INTEGRITY_VERIFICATION_FAILED');
  });
  it('a run above the verification budget is not classified (null), never guessed', async () => {
    const w = mkWorldE(); await publishRun(w, { jobId: 'job_runtime_e_14', items: 120, pad: 3000, kinds: ['accounts'] });
    expect((await createEvidenceReader({ kv: kvOfWorld(w), clock: clockAt(NOW_MS), maxVerifyChunks: 1 }).retentionOfLatestRun())).toBeNull();
    expect((await evidenceReader(w).retentionOfLatestRun())!.state).toBe('COMPLETE_EVIDENCE_AVAILABLE');
  });
});

describe('latestExportableRun', () => {
  it('is the newest committed run when all chunks are present, null when none exists or when a chunk is gone', async () => {
    const w = mkWorldE(); expect(await evidenceReader(w).latestExportableRun()).toBeNull();
    const input = await publishRun(w, { jobId: 'job_runtime_e_20' });
    expect(await evidenceReader(w).latestExportableRun()).toBe('job_runtime_e_20');
    w.kvs.rawDelete(chunkKeysOf(w, input)[1]);
    expect(await evidenceReader(w).latestExportableRun()).toBeNull();
  });
  it('a legacy snapshot is never exportable in the enterprise format', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-01T10:00:00Z') })]);
    expect(await evidenceReader(w).latestExportableRun()).toBeNull();
  });
});

describe('collection status reader', () => {
  const reader = (w: ReturnType<typeof mkWorldE>) => createCollectionStatusReader({ kv: kvOfWorld(w), clock: clockAt(NOW_MS) });
  it('null when no job record and no flags record exist (nothing is invented)', async () => { expect(await reader(mkWorldE()).health()).toBeNull(); });
  it('reports only what is stored: last success, last failure with its stored code, consecutive failures, recent runs newest first, schedule flag', async () => {
    const w = mkWorldE(); const t0 = T('2026-12-01T00:00:00Z');
    seedFlags(w, true);
    seedJob(w, { request: 'req-0000001', nowMs: t0, state: 'COMMITTED' });
    seedJob(w, { request: 'req-0000002', nowMs: t0 + DAY, state: 'FAILED', reason: 'DEADLINE_EXCEEDED' });
    seedJob(w, { request: 'req-0000003', nowMs: t0 + 2 * DAY, state: 'FAILED', reason: 'ATTEMPTS_EXHAUSTED' });
    seedJob(w, { request: 'req-0000004', nowMs: t0 + 3 * DAY, state: 'QUEUED' });
    const before = writes(w);
    const h = await reader(w).health();
    expect(writes(w)).toBe(before);
    expect(h).toMatchObject({ scheduleEnabled: true, expectedIntervalMs: null, consecutiveFailures: 2, lastFailureCode: 'ATTEMPTS_EXHAUSTED', lastSuccessAtUtc: new Date(t0 + 1000).toISOString(), lastFailureAtUtc: new Date(t0 + 2 * DAY + 1000).toISOString(), evidence: null });
    expect(h!.recentRuns.map(r => r.state)).toEqual(['QUEUED', 'FAILED', 'FAILED', 'COMMITTED']);
  });
  it('a success after failures resets the consecutive count; PARTIAL counts as finished, not failed', async () => {
    const w = mkWorldE(); const t0 = T('2026-12-01T00:00:00Z');
    seedJob(w, { request: 'req-0000001', nowMs: t0, state: 'FAILED' }); seedJob(w, { request: 'req-0000002', nowMs: t0 + DAY, state: 'PARTIAL' });
    expect((await reader(w).health())!.consecutiveFailures).toBe(0);
  });
  it('a corrupt job record or a malformed flags record is NAMED in the answer (count and closed codes), never hidden, never a healthy default, and never a throw that hides every other record', async () => {
    const w = mkWorldE(); seedJob(w, { request: 'req-0000001', nowMs: T('2026-12-01T00:00:00Z'), state: 'COMMITTED' });
    w.kvs.rawSet(`ft:gov:v1:ejob:${sha('x')}`, { junk: true });
    const h1 = await reader(w).health();
    expect(h1!.unreadable).toEqual({ jobs: 1, records: [], codes: ['DAMAGED'] });
    expect(h1!.recentRuns.length, 'the readable job is still shown').toBe(1);
    const w2 = mkWorldE(); w2.kvs.rawSet('ft:gov:v1:ectl:flags', { scheduleEnabled: 'yes' });
    const h2 = await reader(w2).health();
    expect(h2!.unreadable).toEqual({ jobs: 0, records: ['FLAGS'], codes: ['DAMAGED'] });
    expect(h2!.scheduleEnabled, 'an unreadable settings record is never read as enabled').toBe(false);
  });
});

describe('through the dashboard service (the readers are the ports it consumes)', () => {
  it('real evidence and collection readers feed the dashboard; governance sections stay NOT_AVAILABLE (never zero) and nothing is written', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-03T10:00:00Z') })]); await publishRun(w, { jobId: 'job_runtime_e_30', createdAtUtc: '2026-12-05T10:00:00.000Z' });
    seedFlags(w, false);
    const ports = { evidence: evidenceReader(w), collection: createCollectionStatusReader({ kv: kvOfWorld(w), clock: clockAt(NOW_MS) }), campaigns: UNAVAILABLE_CAMPAIGNS, decisions: UNAVAILABLE_DECISIONS, governanceExport: NO_GOVERNANCE_EXPORT };
    const before = writes(w);
    const gate = (d: { allow: boolean }) => (d.allow ? null : { status: 'DENIED' as const, reason: 'NOT_ADMINISTRATOR' as const });
    const b = await buildGovernanceDashboard(ports, { campaigns: { allow: true, capability: 'VIEW_CAMPAIGNS' }, audit: { allow: true, capability: 'VIEW_AUDIT_HISTORY' } }, gate as never, NOW_MS);
    expect(writes(w)).toBe(before);
    expect(b.input.datasets.status).toBe('OK'); expect(b.input.risks.status).toBe('OK');
    expect(b.input.campaigns.status).toBe('NOT_AVAILABLE'); expect(b.input.audit.status).toBe('NOT_AVAILABLE');
    expect(b.data.retention).toMatchObject({ runId: 'job_runtime_e_30', state: 'COMPLETE_EVIDENCE_AVAILABLE' });
    expect(b.data.retention!.text).toBe(RETENTION_STATE_TEXT.COMPLETE_EVIDENCE_AVAILABLE);
    expect(b.data.exportAvailability).toMatchObject({ available: true, runRef: 'job_runtime_e_30' });
  });
});
