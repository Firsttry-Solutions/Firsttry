/**
 * Lane 1 / retention and deletion enumeration: every key family of a run is enumerated from the run id (not from a caller-supplied key list), planned in
 * resumable tranches (no 1,500-key cap), removal is PROVEN only when a listing shows nothing left, TTL classes are assigned per family, retention sweeps
 * are planned from an injected clock, and legacy single-value snapshots are included in deletion/retention but never migrated.
 */
import { priorityShardKey } from '../../../../src/domain/enterprise/campaigns/priorityIndex';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  enumerateRunKeys, enumerateInstallationKeys, planDeletion, deleteRuns, verifyRemoval, planRetentionSweep, ttlAssignment, PLANNER_COVERAGE, historyIdForRun,
} from '../../../../src/domain/enterprise/runKeys';
import { publishDatasets } from '../../../../src/domain/enterprise/publication';
import { readBudgetKey,
  KEY_FAMILIES, DELETION_COVERAGE, alertInboxKey, auditRecordWatermarkKey, extendedDatasetKey, configSnapshotHeaderKey, importedSourceKey, writeChangeSlotKey, auditHeadKey, recordKey, runCheckpointKey, historyIndexKey, historyPageKey, evidenceRefKey, lineageHeadKey, policyVersionKey, actorLinkKey, transformCertKey, erasureJobKey, exlHeadKey, remediationLinkKey, chunkKey, jobKey, jobEntityKey, manifestKey, ttlOrNull, templateKey, entitlementObservationKey, licenceCacheKey, controlRecordKey,
  type KeyFamilyId,
} from '../../../../src/domain/enterprise/storageKeys';
import { RECORD_KINDS, createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { mkWorld, kvOf, mkInput, mkDeps, FenceDouble, invoke, govKeys, lastWriteSeq, SNAP } from '../../../__mocks__/publication-harness';

const DAY = 86_400_000;
const RID = 'job_pub00001';

/** A committed run plus one key of every other run-bound family, all linked to the run id. */
async function populated(w = mkWorld()) {
  const fence = new FenceDouble(); const kv = kvOf(w); const input = mkInput(RID);
  const r = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
  expect(r.value.status).toBe('COMMITTED');
  const ttl = { ttl: { unit: 'DAYS' as const, value: 365 } };
  const recs: Record<string, string> = {};
  for (const kind of RECORD_KINDS) {
    const c = createGovernanceRecord({ kind, idempotencyKey: `${kind.toLowerCase()}:link:${RID}`, createdAtUtc: '2026-12-05T10:00:00.000Z', actor: NO_ACTOR, payload: { runId: RID } });
    if (!c.ok) throw new Error(c.errors.join());
    await invoke(w, () => kv.set(recordKey(kind, c.value.recordId), c.value, ttl)); recs[kind] = c.value.recordId;
  }
  // an unrelated record (other run) that must never be enumerated
  const other = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:other:run-2', createdAtUtc: '2026-12-05T10:00:00.000Z', actor: NO_ACTOR, payload: { runId: 'job_other0002' } });
  if (!other.ok) throw new Error(); await invoke(w, () => kv.set(recordKey('DECISION', other.value.recordId), other.value, ttl));
  const hid = historyIdForRun(RID);
  await invoke(w, async () => {
    await kv.set(historyIndexKey(hid), { stub: 'index' }, ttl); await kv.set(historyPageKey(hid, 0), { stub: 'p0' }, ttl); await kv.set(historyPageKey(hid, 1), { stub: 'p1' }, ttl);
    await kv.set(runCheckpointKey(RID), { stub: 'ckpt' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(runCheckpointKey(RID) + ':s:0000000001', { stub: 'ckpt shard' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(evidenceRefKey(SNAP), { stub: 'evref' }, ttl);
    await kv.set(lineageHeadKey('DECISION', recs.DECISION), { stub: 'head' }, ttl);
    await kv.set(policyVersionKey('access-baseline', 1), { stub: 'policy' }, ttl);
    await kv.set(templateKey(recs.CAMPAIGN), { stub: 'template version' }, ttl);
    await kv.set(actorLinkKey('dec_' + 'a'.repeat(32)), { stub: 'actor link' }, ttl);
    await kv.set(transformCertKey('dec_' + 'a'.repeat(32)), { stub: 'transformation certificate' }, ttl);
    await kv.set(exlHeadKey(), { stub: 'exception ledger head' }, ttl);
    await kv.set(auditHeadKey(), { stub: 'audit trail head (R76)' }, ttl);
    await kv.set(auditRecordWatermarkKey(), { stub: 'Jira audit-record watermark (R77, flag-gated family)' }, ttl);
    await kv.set(writeChangeSlotKey('wc_' + 'a'.repeat(32), 1), { stub: 'write change slot (R77 WRITE C2, flag-gated family)' }, ttl);
    await kv.set(configSnapshotHeaderKey('0123456789abcdef', 'snap_0123456789abcdef'), { stub: 'verified configuration snapshot header (R77, flag-gated family)' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(importedSourceKey('0123456789abcdef', 'snap_0123456789abcdef'), { stub: 'imported source snapshot (R77 OPS-DEPLOY, flag-gated family)' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(alertInboxKey('2026-01-01T00:00:00.000Z', 'alr_' + 'a'.repeat(24)), { stub: 'alert inbox record (LMR-03)' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(extendedDatasetKey('workflows'), { stub: 'extended dataset result (R77, flag-gated family)' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(remediationLinkKey('rvw_' + 'a'.repeat(32)), { stub: 'remediation link ledger' }, ttl);
    await kv.set(erasureJobKey(), { stub: 'identity erasure control cell' }, { ttl: { unit: 'DAYS', value: 90 } });
    await kv.set(priorityShardKey('cmp_' + 'a'.repeat(32), 0), { stub: 'campaign priority index shard' }, ttl);   // R76
    await kv.set(entitlementObservationKey(), { stub: 'lapse memory (reserved family)' }, ttl);
    await kv.set(licenceCacheKey(), { stub: 'licence fallback cache (R76)' }, { ttl: { unit: 'DAYS', value: 1 } });
    await kv.set(readBudgetKey(29_000_000, 0), { stub: 'installation read-budget claim (round 6)' }, { ttl: { unit: 'DAYS', value: 1 } });
    await kv.set(controlRecordKey('installation'), { stub: 'installation control (no ttl)' });
    await kv.set(controlRecordKey('flags'), { stub: 'flags (no ttl)' });
    await kv.set(jobEntityKey(RID), { stub: 'entity job record (ftjob via the adapter routing)' }, { ttl: { unit: 'DAYS', value: 90 } });
  });
  return { w, kv, input, recs, otherKey: recordKey('DECISION', other.value.recordId) };
}

describe('enumerateRunKeys: every family, from the run id', () => {
  it('finds chunks, dataset manifests, run manifest, job state, checkpoints (+shards), history index and pages, governance records of every kind, evidence ref and lineage head; never another run\'s record or the policy version', async () => {
    const { w, kv, input, otherKey } = await populated();
    const e = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    expect(e.layout).toBe('SHARDED');
    expect(e.scanTruncated).toBe(false);
    const keys = e.keys.map((k: any) => k.key);
    expect(keys).not.toContain(otherKey);
    expect(keys.some((k: string) => k.startsWith('ft:gov:v1:policy:'))).toBe(false);
    const fams = new Set(e.keys.map((k: any) => k.familyId));
    for (const f of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) if (PLANNER_COVERAGE[f] === 'RUN_SCOPE') expect(fams.has(f), f).toBe(true); else expect(fams.has(f), `${f} is installation-scoped`).toBe(false);
    expect(keys).toContain(jobKey(RID)); expect(keys).toContain(runManifestKey(RID));
    for (const d of input.datasets) expect(keys).toContain(manifestKey(d.manifest.dataset.datasetId));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('orders deletion so that the job record (the derivation anchor) is last and chunks come before their manifests', async () => {
    const { w, kv } = await populated();
    const e = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    const keys = e.keys.map((k: any) => k.key);
    expect(keys[keys.length - 1]).toBe(jobKey(RID));
    const iLastChunk = Math.max(...keys.map((k: string, i: number) => (k.startsWith(KEY_FAMILIES.DATASET_CHUNK.prefix) ? i : -1)));
    const iFirstManifest = keys.findIndex((k: string) => k.startsWith(KEY_FAMILIES.DATASET_MANIFEST.prefix));
    expect(iLastChunk).toBeLessThan(iFirstManifest);
    expect(keys.indexOf(runManifestKey(RID))).toBeGreaterThan(keys.findIndex((k: string) => k.startsWith(KEY_FAMILIES.DATASET_MANIFEST.prefix)));
  });
  it('finds the leftovers of an interrupted (DRAFT) run too, from the job record alone', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w);
    w.faults.killAfterWrite(5);
    await invoke(w, () => publishDatasets(mkInput(RID), mkDeps(w, fence.acquire())));
    const e = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    expect(e.keys.map((k: any) => k.key).sort()).toEqual(govKeys(w));
  });
  it('an unknown or malformed run id enumerates nothing (and never lists by prefix of another run: run-1 does not match run-10)', async () => {
    const { w, kv } = await populated();
    expect((await invoke(w, () => enumerateRunKeys('job_nothere01', kv))).value.keys).toEqual([]);
    await invoke(w, () => kv.set(runCheckpointKey('job_pub000010'), { x: 1 }));
    const e = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    expect(e.keys.map((k: any) => k.key)).not.toContain(runCheckpointKey('job_pub000010'));
    await expect(invoke(w, () => enumerateRunKeys('../x', kv)).then(r => { if (r.status === 'THREW') throw r.error; return r.value; })).rejects.toThrow();
  });
  it('enumerates through paged listing (page size <= 100) across thousands of keys without caps, and reports truncation honestly when the scan budget is exceeded', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const ds = mkInput(RID).datasets[0].manifest.dataset.datasetId;
    w.kvs.rawSet(jobKey(RID), { schemaVersion: 1, runId: RID, snapshotId: SNAP, runContentHash: 'a'.repeat(64), fenceToken: 1, job: { jobId: RID, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });
    for (let i = 0; i < 2300; i++) w.kvs.rawSet(chunkKey(ds, i), { i });
    const e = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    expect(e.keys.filter((k: any) => k.familyId === 'DATASET_CHUNK')).toHaveLength(2300);
    const small = (await invoke(w, () => enumerateRunKeys(RID, kv, { maxScanKeys: 500 }))).value;
    expect(small.scanTruncated).toBe(true);
  });
});

describe('planDeletion: tranches with a resumable cursor, no 1,500-key cap', () => {
  it('plans only authorised runs and returns bounded tranches', async () => {
    const { w, kv, otherKey } = await populated();
    const p = (await invoke(w, () => planDeletion([RID], kv, { maxKeys: 7 }))).value;
    expect(p.tranche).toHaveLength(7); expect(p.hasMore).toBe(true);
    expect(p.tranche.every((t: any) => t.runId === RID)).toBe(true);
    expect(p.tranche.map((t: any) => t.key)).not.toContain(otherKey);
  });
  it('rejects caller-supplied key lists, duplicates, empty and malformed ids', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    for (const bad of [[], ['ft:gov:v1:chunk:x'], [RID, RID], [''], [5 as any], 'x' as any, null as any]) {
      const r = await invoke(w, () => planDeletion(bad as any, kv));
      expect(r.status === 'THREW' || r.value?.status === 'REFUSED', JSON.stringify(bad)).toBe(true);
    }
  });
  it('deletes 2,300 chunk keys (more than the current tool\'s 1,500-key cap) through repeated tranches and proves removal', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const ds = mkInput(RID).datasets[0].manifest.dataset.datasetId;
    w.kvs.rawSet(jobKey(RID), { schemaVersion: 1, runId: RID, snapshotId: SNAP, runContentHash: 'a'.repeat(64), fenceToken: 1, job: { jobId: RID, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });
    for (let i = 0; i < 2300; i++) w.kvs.rawSet(chunkKey(ds, i), { i });
    const r = await w.runAsync(() => deleteRuns([RID], kv, { fence: { token: 1, check: async () => true } }, { maxKeys: 400 }));
    expect(r.value).toMatchObject({ status: 'DELETED_PROVEN', deleted: 2301 });
    expect(w.kvs.rawKeys('ft:gov:v1:')).toEqual([]);
  }, 60_000);
  it('a stale fence stops the deletion before any delete', async () => {
    const { w, kv } = await populated(); const seq = lastWriteSeq(w);
    const r = await invoke(w, () => deleteRuns([RID], kv, { fence: { token: 1, check: async () => false } }));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
    expect(lastWriteSeq(w)).toBe(seq);
  });
  it('cursor resumes at the first unfinished run', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const p = (await invoke(w, () => planDeletion(['job_aaaaaaaa1', 'job_bbbbbbbb2'], kv, { maxKeys: 10, cursor: '1' }))).value;
    expect(p.hasMore).toBe(false); expect(p.nextCursor).toBeNull();
    await expect(invoke(w, () => planDeletion(['job_aaaaaaaa1'], kv, { cursor: '9' })).then(r => { if (r.status === 'THREW') throw r.error; return r.value.status === 'REFUSED' ? (() => { throw new Error('refused'); })() : r.value; })).rejects.toThrow();
  });
});

describe('kill during deletion at every write, then resume', () => {
  it('deleteRuns is resumable: after a kill at any delete the next call finishes and removal is PROVEN', async () => {
    const probe = (await populated()); const n = lastWriteSeq(probe.w);
    const base = n; await invoke(probe.w, () => deleteRuns([RID], probe.kv, { fence: { token: 1, check: async () => true } }));
    const dels = lastWriteSeq(probe.w) - base;
    expect(dels).toBeGreaterThanOrEqual(20);
    for (let j = 1; j <= dels; j++) {
      const { w, kv } = await populated();
      const b = lastWriteSeq(w);
      w.faults.killAfterWrite(b + j);
      const k = await invoke(w, () => deleteRuns([RID], kv, { fence: { token: 1, check: async () => true } }));
      expect(k.status, `j=${j}`).toBe('KILLED_FAULT');
      const again = await invoke(w, () => deleteRuns([RID], kv, { fence: { token: 1, check: async () => true } }));
      expect(again.value.status, `j=${j}`).toBe('DELETED_PROVEN');
      const v = (await invoke(w, () => verifyRemoval([RID], kv))).value;
      expect(v.status).toBe('DELETED_PROVEN');
      // the unrelated record of another run and the policy version survive
      expect(govKeys(w).some(k2 => k2.startsWith('ft:gov:v1:dec:'))).toBe(true);
      expect(govKeys(w).some(k2 => k2.startsWith('ft:gov:v1:policy:'))).toBe(true);
    }
  }, 180_000);
});

describe('verifyRemoval: PROVEN only when true', () => {
  it('REMAINING lists what is left; UNPROVEN when the scan budget is exceeded; DELETED_PROVEN only with nothing found', async () => {
    const { w, kv } = await populated();
    expect((await invoke(w, () => verifyRemoval([RID], kv))).value).toMatchObject({ status: 'REMAINING' });
    expect((await invoke(w, () => verifyRemoval([RID], kv, { maxScanKeys: 3 }))).value.status).not.toBe('DELETED_PROVEN');
    await invoke(w, () => deleteRuns([RID], kv, { fence: { token: 1, check: async () => true } }));
    expect((await invoke(w, () => verifyRemoval([RID], kv))).value).toEqual({ status: 'DELETED_PROVEN', remaining: [], scanTruncated: false });
  });
  it('a key the platform refuses to delete keeps the result PARTIAL/REMAINING (never PROVEN)', async () => {
    const { w, kv } = await populated();
    w.kvs.failDeleteOf([runManifestKey(RID)]);
    const r = await invoke(w, () => deleteRuns([RID], kv, { fence: { token: 1, check: async () => true } }));
    expect(r.status === 'THREW' || r.value.status === 'PARTIAL').toBe(true);
    expect((await invoke(w, () => verifyRemoval([RID], kv))).value.status).toBe('REMAINING');
  });
});

describe('TTL class assignment and retention sweep planning', () => {
  it('every registered key has exactly one TTL class: raw chunks/checkpoints 90 days, the rest audit-period <= 365 days; foreign keys have none', () => {
    expect(ttlAssignment(chunkKey('ds_' + 'a'.repeat(32), 0))).toMatchObject({ familyId: 'DATASET_CHUNK', ttlClass: 'RAW_90D', ttl: { unit: 'DAYS', value: 90 } });
    expect(ttlAssignment(runManifestKey(RID))).toMatchObject({ ttlClass: 'AUDIT_PERIOD_MAX_365D', ttl: { unit: 'DAYS', value: 365 } });
    expect(ttlAssignment('ft:snapshot:governance:1796494736356')).toMatchObject({ familyId: null, ttlClass: 'RAW_90D', ttl: { unit: 'DAYS', value: 90 } });   // legacy raw evidence
    expect(ttlAssignment('something-else')).toBeNull();
    for (const id of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) { const t = ttlOrNull(id); if (t !== null) expect(t.value).toBeLessThanOrEqual(365); else expect(KEY_FAMILIES[id].ttlClass).toBe('CONTROL_NO_EXPIRY'); }
  });
  it('plans a raw sweep at 90 days (chunks, checkpoints) and a full sweep at the audit period; nothing before; the audit period is capped at 365 days', async () => {
    const { w, kv } = await populated();
    const created = Date.parse('2026-12-05T10:00:00.000Z');
    const at = (days: number) => invoke(w, () => planRetentionSweep(kv, created + days * DAY, { auditDays: 365 })).then(r => r.value);
    expect((await at(89)).runs).toEqual([]);
    const raw = await at(91);
    expect(raw.runs).toEqual([expect.objectContaining({ runId: RID, expired: 'RAW' })]);
    expect(raw.runs[0].keys.every((k: string) => k.startsWith(KEY_FAMILIES.DATASET_CHUNK.prefix) || k.startsWith(KEY_FAMILIES.RUN_CHECKPOINT.prefix))).toBe(true);
    expect(raw.runs[0].keys.length).toBeGreaterThan(0);
    const audit = await at(366);
    expect(audit.runs).toEqual([expect.objectContaining({ runId: RID, expired: 'AUDIT' })]);
    expect(audit.runs[0].keys).toContain(jobKey(RID));
    const bad = await invoke(w, () => planRetentionSweep(kv, created, { auditDays: 400 }));
    expect(bad.status === 'THREW' || bad.value?.status === 'REFUSED').toBe(true);
  });
  it('legacy single-value snapshots are included in the sweep by the id timestamp (raw 90 days) and never rewritten', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const fx = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
    for (const [k, v] of Object.entries(fx)) w.kvs.rawSet(k, v);
    const before = JSON.stringify(w.kvs.rawGet('ft:snapshot:governance:1796494736356'));
    const created = 1796494736356;
    const none = (await invoke(w, () => planRetentionSweep(kv, created + 10 * DAY, {}))).value;
    expect(none.legacy).toEqual([]);
    const sweep = (await invoke(w, () => planRetentionSweep(kv, created + 100 * DAY, {}))).value;
    expect(sweep.legacy).toEqual([expect.objectContaining({ key: 'ft:snapshot:governance:1796494736356', ageDays: 100 })]);
    expect(JSON.stringify(w.kvs.rawGet('ft:snapshot:governance:1796494736356'))).toBe(before);
    expect(w.meter.writeOps()).toHaveLength(0);
  });
  it('legacy runs are enumerated for deletion (snapshot key + its chain entry) and survive migration-free: no write happens during enumeration', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const fx = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
    for (const [k, v] of Object.entries(fx)) w.kvs.rawSet(k, v);
    const e = (await invoke(w, () => enumerateRunKeys('ft:snapshot:governance:1796494736356', kv))).value;
    expect(e.layout).toBe('LEGACY_SINGLE_VALUE');
    expect(e.keys.map((k: any) => k.key)).toEqual(['ft:chain:v2:e:0000000000', 'ft:snapshot:governance:1796494736356']);
    expect(w.meter.writeOps()).toHaveLength(0);
  });
});

describe('planner covers 100% of the declared key families', () => {
  it('PLANNER_COVERAGE declares a scope for every family in KEY_FAMILIES and nothing else', () => {
    expect(Object.keys(PLANNER_COVERAGE).sort()).toEqual(Object.keys(KEY_FAMILIES).sort());
    for (const s of Object.values(PLANNER_COVERAGE)) expect(['RUN_SCOPE', 'INSTALLATION_SCOPE']).toContain(s);
  });
  it('behaviourally: run-scope enumeration plus installation enumeration reaches a key of every family, and DELETION_COVERAGE says so while the real tool stays unwired', async () => {
    const { w, kv } = await populated();
    const run = (await invoke(w, () => enumerateRunKeys(RID, kv))).value;
    const inst = (await invoke(w, () => enumerateInstallationKeys(kv))).value;
    const seen = new Set<string>([...run.keys.map((k: any) => k.familyId), ...inst.keys.map((k: any) => k.familyId)]);
    for (const id of Object.keys(KEY_FAMILIES)) expect(seen.has(id), id).toBe(true);
    for (const r of DELETION_COVERAGE.filter(x => x.source === 'LANE1_GOVERNANCE')) { expect(r.coveredByPurePlanner, r.pattern).toBe(true); expect(r.wiredInDeletionTool, r.pattern).toBe(true); }   // R66 Integration A: wired through the enterprise stage (proved by runtimeA/deletionTool.test.ts)
    const src = readFileSync(join(__dirname, '../../../../src/resolvers/ft_deleteSnapshots_v1.ts'), 'utf8');
    expect(src).not.toContain('ft:gov:v1');
  });
  it('installation enumeration lists every governance key and the legacy prefixes and pointer keys, paged', async () => {
    const { w, kv } = await populated();
    w.kvs.rawSet('ft:snapshot:governance:1700000000000', { a: 1 }); w.kvs.rawSet('ft:snapshot:index:v1', { b: 1 });
    const inst = (await invoke(w, () => enumerateInstallationKeys(kv))).value;
    const keys = inst.keys.map((k: any) => k.key);
    for (const k of govKeys(w)) expect(keys).toContain(k);
    expect(keys).toContain('ft:snapshot:governance:1700000000000'); expect(keys).toContain('ft:snapshot:index:v1');
  });
});
