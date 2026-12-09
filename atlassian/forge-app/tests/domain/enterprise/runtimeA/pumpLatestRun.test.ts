/** latestCommittedRun (pump step D source): the LEGACY branch (a committed publication job with a bare numeric snapshot id) yields a full snapshot key that re-evaluation accepts; the newest of legacy and sharded wins; drafts and unreadable records are ignored. */
import { describe, it, expect } from 'vitest';
import { memKv } from '../../../support/runtime/decisionsWorld.mts';
import { latestCommittedRun } from '../../../../src/infra/enterprise/pumpMaintenance';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { SNAPSHOT_KEY } from '../../../../src/infra/enterprise/decisionPorts';

const P = KEY_FAMILIES.JOB_STATE.prefix;
const rec = (runId: string, snapshotId: string, state: 'DRAFT' | 'COMMITTED', createdAtUtc: string) => ({ schemaVersion: 1, runId, snapshotId, job: { jobId: runId, state, expectedDatasets: ['accounts'], createdAtUtc } });

describe('latestCommittedRun legacy branch', () => {
  it('returns the newest committed legacy job as a full snapshot key accepted by re-evaluation, ignores drafts and corrupt records', async () => {
    const kv = memKv();
    kv.map.set(`${P}run-old-00001`, rec('run-old-00001', '1796000000000', 'COMMITTED', '2026-12-01T00:00:00.000Z'));
    kv.map.set(`${P}run-new-00002`, rec('run-new-00002', '1796100000000', 'COMMITTED', '2026-12-02T00:00:00.000Z'));
    kv.map.set(`${P}run-draft-003`, rec('run-draft-003', '1796200000000', 'DRAFT', '2026-12-03T00:00:00.000Z'));
    kv.map.set(`${P}run-bad-00004`, { schemaVersion: 2, junk: true });
    const r = await latestCommittedRun(kv);
    expect(r).toEqual({ runId: 'run-new-00002', snapshotId: 'ft:snapshot:governance:1796100000000', createdAtUtc: '2026-12-02T00:00:00.000Z', collectionContext: 'SCHEDULED_APP' });
    expect(SNAPSHOT_KEY.test(r!.snapshotId)).toBe(true);
  });
  it('returns null when nothing is committed', async () => { const kv = memKv(); kv.map.set(`${P}run-draft-003`, rec('run-draft-003', '1796200000000', 'DRAFT', '2026-12-03T00:00:00.000Z')); expect(await latestCommittedRun(kv)).toBeNull(); });
});
