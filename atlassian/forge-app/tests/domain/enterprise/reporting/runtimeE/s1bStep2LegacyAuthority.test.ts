/**
 * S1b step 2: legacy snapshots are never elevated by the ADMIN_INITIATED schema placeholder. Through the REAL evidence reader and the REAL dashboard view model:
 * a legacy snapshot is LEGACY_UNKNOWN and carries the owner-approved notice; a sharded run is labelled by its real context; stored evidence bytes/hashes are unchanged.
 */
import { describe, it, expect } from 'vitest';
import { createEvidenceReader, createCollectionStatusReader } from '../../../../../src/infra/enterprise/reportingReaders';
import { buildGovernanceDashboard } from '../../../../../src/domain/enterprise/reporting/dashboardService';
import { buildDashboardViewModel } from '../../../../../src/domain/enterprise/reporting/viewModels';
import { UNAVAILABLE_CAMPAIGNS, UNAVAILABLE_DECISIONS, NO_GOVERNANCE_EXPORT } from '../../../../../src/domain/enterprise/reporting/readerPorts';
import { authorityOfRef, LEGACY_AUTHORITY_NOTICE } from '../../../../../src/domain/enterprise/collection/authority';
import { mkWorldE, kvOfWorld, seedLegacy, seedIndex, publishRun, seedFlags, clockAt, NOW_MS } from '../../../../support/runtimeE/seed.mts';

const T = (s: string) => Date.parse(s);
const reader = (w: ReturnType<typeof mkWorldE>) => createEvidenceReader({ kv: kvOfWorld(w), clock: clockAt(NOW_MS) });

describe('S1b step 2: authority of snapshots read through the real reader', () => {
  it('a legacy snapshot with complete stored coverage is LEGACY_UNKNOWN (the ADMIN_INITIATED placeholder is never authority) and its recorded hash is unchanged', async () => {
    const w = mkWorldE(); const e = seedLegacy(w, { ms: T('2026-12-01T10:00:00Z') }); seedIndex(w, [e]);
    const [s] = (await reader(w).recentSnapshots(6)).snapshots;
    expect(s.ref.coverage.overall).toBe('COMPLETE'); expect(s.ref.coverage.legacy).toBe(false);
    expect(s.ref.collectionContext).toBe('ADMIN_INITIATED');      // schema placeholder, unchanged for compatibility
    expect(s.ref.contentHash).toBe(e.canonicalHash);
    expect(authorityOfRef(s.ref)).toBe('LEGACY_UNKNOWN');
    expect(authorityOfRef(s.ref)).not.toBe('ADMIN_INITIATED_USER');
  });
  it('a legacy snapshot without stored coverage is LEGACY_UNKNOWN too', async () => {
    const w = mkWorldE(); seedIndex(w, [seedLegacy(w, { ms: T('2026-12-01T10:00:00Z'), withoutCoverage: true })]);
    expect(authorityOfRef((await reader(w).recentSnapshots(6)).snapshots[0].ref)).toBe('LEGACY_UNKNOWN');
  });
  it('sharded runs are labelled from their real stored context: scheduled => APP_SCHEDULED, administrator run => INVOKING_USER_UNVERIFIED (never ADMIN_INITIATED_USER)', async () => {
    const w = mkWorldE();
    await publishRun(w, { jobId: 'job_s1b_sched_1', context: 'SCHEDULED_APP', snapshotId: '1796000000001', createdAtUtc: '2026-12-04T10:00:00.000Z', withProjectIds: true });
    await publishRun(w, { jobId: 'job_s1b_admin_1', context: 'ADMIN_INITIATED', snapshotId: '1796000000002', createdAtUtc: '2026-12-05T10:00:00.000Z', withProjectIds: true });
    const byId = new Map((await reader(w).recentSnapshots(6)).snapshots.map(s => [s.runId, authorityOfRef(s.ref)]));
    expect(byId.get('job_s1b_sched_1')).toBe('APP_SCHEDULED'); expect(byId.get('job_s1b_admin_1')).toBe('INVOKING_USER_UNVERIFIED');
  });
  it('the dashboard states the exact approved notice for legacy evidence, never as complete good news, and does not for a sharded scheduled run', async () => {
    const mk = async (legacy: boolean) => {
      const w = mkWorldE();
      if (legacy) seedIndex(w, [seedLegacy(w, { ms: T('2026-12-03T10:00:00Z') })]); else await publishRun(w, { jobId: 'job_s1b_sched_2', context: 'SCHEDULED_APP', createdAtUtc: '2026-12-03T10:00:00.000Z', withProjectIds: true });
      seedFlags(w, false);
      const ports = { evidence: reader(w), collection: createCollectionStatusReader({ kv: kvOfWorld(w), clock: clockAt(NOW_MS) }), campaigns: UNAVAILABLE_CAMPAIGNS, decisions: UNAVAILABLE_DECISIONS, governanceExport: NO_GOVERNANCE_EXPORT };
      const gate = (d: { allow: boolean }) => (d.allow ? null : { status: 'DENIED' as const, reason: 'NOT_ADMINISTRATOR' as const });
      const b = await buildGovernanceDashboard(ports, { campaigns: { allow: true, capability: 'VIEW_CAMPAIGNS' }, audit: { allow: true, capability: 'VIEW_AUDIT_HISTORY' } }, gate as never, NOW_MS);
      return JSON.stringify(buildDashboardViewModel(b.input as never));
    };
    expect(await mk(true)).toContain(LEGACY_AUTHORITY_NOTICE);
    expect(await mk(false)).not.toContain(LEGACY_AUTHORITY_NOTICE);
  });
});
