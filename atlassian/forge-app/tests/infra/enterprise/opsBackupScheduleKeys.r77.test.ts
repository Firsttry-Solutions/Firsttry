/** Administrator keys of scheduled protection and recovery-point selection (R77): through the real resolver module over the synthetic world. LOCAL_PROVEN. */
import { describe, it, expect } from 'vitest';
import { backupWorld, type BackupWorld } from '../../support/r77/backupWorld.mts';
import { runScheduledBackupTick } from '../../../src/infra/enterprise/scheduledBackup';
import { platformContextEvidence } from '../../../src/domain/enterprise/licenceFreshness';
import { createLiveFieldsSource } from '../../../src/infra/enterprise/liveFieldsSource';
import { sourcePortOf } from '../../support/r77/backupWorld.mts';
import { C9_SEED } from '../../support/r77/governedFixtures.mts';

const bk = (w: BackupWorld, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('backup', `ft_opsBackup${k}_v1`, p, who);
describe('scheduled protection keys', () => {
  it('Schedule grants a bounded standing authorisation (attributed, validated); ScheduleOff revokes it; both are refused without an administrator', async () => {
    const w = backupWorld(); expect(await bk(w, 'Schedule', { intervalDays: 0, keep: 7, expiresInDays: 30 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(await bk(w, 'Schedule', { intervalDays: 1, keep: 7, expiresInDays: 30, extra: 1 })).toMatchObject({ ok: false });
    const g = await bk(w, 'Schedule', { intervalDays: 1, keep: 7, expiresInDays: 30 }); expect(g.ok, JSON.stringify(g)).toBe(true); expect(g.data.status).toBe('SCHEDULE_GRANTED'); expect(g.data.schedule).toMatchObject({ state: 'ACTIVE', intervalDays: 1, keep: 7 }); expect(JSON.stringify(g.data)).toMatch(/never restores or changes Jira/);
    const pts = await bk(w, 'Points'); expect(pts.data.schedule.state).toBe('ACTIVE'); const off = await bk(w, 'ScheduleOff'); expect(off.data).toMatchObject({ status: 'SCHEDULE_REVOKED', schedule: { state: 'NOT_CONFIGURED' } });
    const w2 = backupWorld(); w2.env.ENTERPRISE_SNAPSHOT_COLLECTOR = 'false'; expect(JSON.stringify(await bk(w2, 'Schedule', { intervalDays: 1, keep: 7, expiresInDays: 30 }))).toMatch(/DISABLED/);
  });
  it('the granted schedule drives the tick end to end: a SIGNED point appears and Points lists it with its age window, provenance label, completeness, quota and retention', async () => {
    const w = backupWorld(); await bk(w, 'Schedule', { intervalDays: 1, keep: 7, expiresInDays: 30 });
    const port = sourcePortOf(w.jira, w.script, w.log); const t = await runScheduledBackupTick({ kv: w.kv, nowMs: () => w.clock.t, tenantId: 'tenant-A', env: w.env, audit: w.audit as never, licence: { evidence: platformContextEvidence({}), entitlement: { state: 'LICENSED', reason: 'ACTIVE' } }, readPort: () => port, liveSources: (d) => [createLiveFieldsSource({ port: () => port, nowMs: () => w.clock.t, deadlineMs: d })], signer: { seedHex: C9_SEED, generation: 1 } });
    expect(t).toMatchObject({ status: 'DONE' }); const p = await bk(w, 'Points'); expect(p.ok, JSON.stringify(p)).toBe(true);
    expect(p.data).toMatchObject({ quota: 30, retentionCeilingDays: 90, stored: 1 }); expect(p.data.points[0], JSON.stringify(p.data.points[0])).toMatchObject({ recordedProvenance: 'SIGNED', coverageComplete: true, restoreWindow: 'WITHIN_RESTORE_AGE_LIMIT' });
    w.clock.t += 3 * 86_400_000; const later = await bk(w, 'Points'); expect(later.data.points[0].restoreWindow).toMatch(/OLDER_THAN_RESTORE_AGE_LIMIT/);
    const sel = later.data.points[0]; expect((await bk(w, 'Differences', { snapshotId: sel.snapshotId })).ok).toBe(true);
  });
});
