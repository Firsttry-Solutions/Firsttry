// Silent-failure P2 (R77): the trust snapshot names an unreadable Phase 4 timeline; the enqueue adapter reports a job status it could not write.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(async () => null), set: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) } }));
vi.mock('../../src/phase4/timeline', () => ({ getTimeline: vi.fn(async () => { throw new Error('TIMELINE_STORE_DOWN'); }) }));
vi.mock('../../src/jobs/v565/jobStatus', () => ({
  setJobStatus: vi.fn(async (_id: string, s: string) => { if (s === 'FAILED') throw new Error('STATUS_STORE_DOWN'); }),
  setJobMeta: vi.fn(async () => undefined),
}));
vi.mock('../../src/jobs/v565/workerAbort', () => ({ abortIfMasterFailed: vi.fn(async () => false) }));

import { generateTrustSnapshot } from '../../src/core/audit_snapshot/generateTrustSnapshot';
import { enqueueSnapshotMaster } from '../../src/jobs/v565/snapshotMasterEnqueueAdapter';

describe('trust snapshot: Phase 4 read failure (SF-P2)', () => {
  it('an unreadable timeline is reported as PHASE4_TIMELINE_READ_FAILED, not as a merely missing snapshot', async () => {
    const s: any = await generateTrustSnapshot('cloud-1');
    const p4 = (s.issues ?? s.completeness?.issues ?? []).find((i: any) => i.source === 'phase4');
    expect(p4, JSON.stringify(s).slice(0, 400)).toBeDefined();
    expect(p4.errorCode).toBe('PHASE4_TIMELINE_READ_FAILED');
  });
});

describe('enqueue adapter: FAILED status not written (SF-P2)', () => {
  it('the thrown failure says the job status could not be written', async () => {
    const e: any = await enqueueSnapshotMaster({ jobId: '00000000-0000-0000-0000-000000000001', executionContext: 'APP', trigger: 'MANUAL_UI', dryRun: false }).catch((x) => x);
    expect(String(e?.message)).toContain('FT_FAIL_ADAPTER_ENQUEUE_FAILED');
    expect(String(e?.message)).toContain('jobStatus=FAILED_NOT_WRITTEN');
  });
});
