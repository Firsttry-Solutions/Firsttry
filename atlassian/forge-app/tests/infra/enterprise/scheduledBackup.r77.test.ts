/**
 * SCHEDULED BACKUP (R77, non-production runtime; not wired to any manifest): standing installation-scoped authorisation, app execution identity, licence enforcement, one attempt per period, lease, bounded failure handling,
 * rotation inside the 30-snapshot quota, durable state, SYSTEM_JOB audit. SYNTHETIC Jira and signing material; LOCAL_PROVEN only. A schedule is never restoration authority.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { grantSchedule, revokeSchedule, readSchedule, runScheduledBackupTick, type TickDeps } from '../../../src/infra/enterprise/scheduledBackup';
import { createKvConfigSnapshotStore } from '../../../src/infra/enterprise/configSnapshotStore';
import { createLiveFieldsSource } from '../../../src/infra/enterprise/liveFieldsSource';
import { configSnapshotScheduleKey } from '../../../src/domain/enterprise/storageKeys';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { platformContextEvidence, appContextEvidence } from '../../../src/domain/enterprise/licenceFreshness';
import { DAY_MS, MAX_CONSECUTIVE_FAILURES } from '../../../src/domain/enterprise/writes/scheduledBackup';
import { memoryKv } from '../../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { AuditSink } from '../../support/r77/writeFakes.mts';
import { sourcePortOf } from '../../support/r77/backupWorld.mts';
import { C9_SEED } from '../../support/r77/governedFixtures.mts';

const T0 = Date.parse('2026-12-14T10:00:00Z'); const ACTIVE = { state: 'LICENSED', reason: 'ACTIVE' };
function world(o: { signer?: boolean } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE').addScheme('10000').addRole('OPS', '10002').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGroupActor('OPS', '10002', 'legacy-actors');
  const sch = jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.type === 'group');
  const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: T0 }; const script = { fn: null as any }; const log: string[] = [];
  const env: Record<string, string | undefined> = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' };
  const port = sourcePortOf(jira, script, log);
  const deps = (over: Partial<TickDeps> = {}, tenantId = 'tenant-A'): TickDeps => ({ kv, nowMs: () => clock.t, tenantId, env, audit, licence: { evidence: platformContextEvidence({}), entitlement: ACTIVE }, readPort: () => port,
    liveSources: (d) => [createLiveFieldsSource({ port: () => port, nowMs: () => clock.t, deadlineMs: d })], ...(o.signer === false ? {} : { signer: { seedHex: C9_SEED, generation: 1 } }), ...over });
  const grant = (over: Record<string, unknown> = {}, tenantId = 'tenant-A') => grantSchedule(kv, { tenantId, environment: 'staging', intervalDays: 1, keep: 3, expiresInDays: 30, grantedBy: 'ap1_0000000000000001', nowMs: clock.t, ...over } as never);
  const tick = (over: Partial<TickDeps> = {}, tenantId = 'tenant-A') => runScheduledBackupTick(deps(over, tenantId));
  const listed = async (tenantId = 'tenant-A') => (await createKvConfigSnapshotStore(kv, true, () => clock.t).list(scopeDigestOf(tenantId))) as any;
  return { jira, kv, audit, clock, env, script, tick, grant, listed };
}
const day = (w: ReturnType<typeof world>, n = 1) => { w.clock.t += n * DAY_MS; };

describe('standing authorisation', () => {
  it('is explicit, bounded and attributable; nothing runs without it', async () => {
    const w = world(); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'AUTHORISATION_ABSENT_OR_WRONG_OPERATION' });
    for (const [bad, code] of [[{ intervalDays: 0 }, 'INTERVAL_DAYS_INVALID'], [{ intervalDays: 31 }, 'INTERVAL_DAYS_INVALID'], [{ keep: 2 }, 'KEEP_INVALID'], [{ keep: 29 }, 'KEEP_INVALID'], [{ expiresInDays: 91 }, 'EXPIRY_INVALID'], [{ expiresInDays: 0 }, 'EXPIRY_INVALID'], [{ grantedBy: null }, 'GRANTING_ACTOR_NOT_ATTRIBUTABLE']] as const) expect(await w.grant(bad), code).toMatchObject({ ok: false, code });
    expect(w.audit.events).toHaveLength(0); expect((await readSchedule(w.kv, 'tenant-A', 'staging', w.clock.t)).state).toBe('NOT_CONFIGURED');
  });
  it('expires, can be revoked, and a copy on another installation or environment or an edited record never verifies', async () => {
    const w = world(); await w.grant({ expiresInDays: 2 }); expect((await readSchedule(w.kv, 'tenant-A', 'staging', w.clock.t)).state).toBe('ACTIVE');
    const k = configSnapshotScheduleKey(scopeDigestOf('tenant-A').slice(0, 16), 'auth'); const rec = await w.kv.get(k); const kb = configSnapshotScheduleKey(scopeDigestOf('tenant-B').slice(0, 16), 'auth');
    await w.kv.set(kb, rec); expect(await w.tick({}, 'tenant-B')).toMatchObject({ status: 'SKIPPED', reason: 'AUTHORISATION_OTHER_INSTALLATION' });
    w.env.ENTERPRISE_SIGNING_ENVIRONMENT = 'production'; expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'AUTHORISATION_OTHER_ENVIRONMENT' }); w.env.ENTERPRISE_SIGNING_ENVIRONMENT = 'staging';
    await w.kv.set(k, { ...(rec as object), keep: 20 }); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'AUTHORISATION_BINDING_INVALID' }); await w.kv.set(k, rec);
    day(w, 3); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'AUTHORISATION_EXPIRED' }); expect((await readSchedule(w.kv, 'tenant-A', 'staging', w.clock.t)).state).toBe('EXPIRED');
    const w2 = world(); await w2.grant(); expect(await revokeSchedule(w2.kv, 'tenant-A')).toBe(true); expect(await w2.tick()).toMatchObject({ status: 'SKIPPED' });
  });
});

describe('scheduled run', () => {
  it('runs as the app (SYSTEM_JOB audit, no administrator), creates a SIGNED snapshot, once per period; a duplicate delivery does nothing', async () => {
    const w = world(); await w.grant(); const r = await w.tick(); expect(r).toMatchObject({ status: 'DONE' }); expect((r as any).provenance).toBe('SIGNED');
    expect(w.audit.kinds()).toEqual(['SCHEDULED_BACKUP_STARTED', 'SCHEDULED_BACKUP_FINISHED']); expect(JSON.stringify(w.audit.events)).not.toMatch(/ap1_0000000000000001/); expect((await w.listed()).entries).toHaveLength(1);
    expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'NOT_DUE' });
    await w.kv.set(configSnapshotScheduleKey(scopeDigestOf('tenant-A').slice(0, 16), 'state'), { consecutiveFailures: 0, nextAttemptAtMs: 0, lastSuccessAtMs: null, lastFailureCode: null, lastRunId: null });   // state lost, period claim kept
    expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'PERIOD_ALREADY_CLAIMED' }); expect((await w.listed()).entries).toHaveLength(1);
    expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);   // reads Jira, writes nothing to Jira
  });
  it('next period runs again; the durable state and the schedule view say so', async () => {
    const w = world(); await w.grant(); await w.tick(); day(w); expect(await w.tick()).toMatchObject({ status: 'DONE' });
    const v = await readSchedule(w.kv, 'tenant-A', 'staging', w.clock.t); expect(v).toMatchObject({ state: 'ACTIVE', suspended: false }); expect(v.runState.lastSuccessAtMs).toBe(w.clock.t); expect(v.statement).toMatch(/does not authorise any restoration/);
  });
  it('flag off and unlabelled environment do nothing', async () => {
    const w = world(); await w.grant(); w.env.ENTERPRISE_SNAPSHOT_COLLECTOR = 'false'; expect(await w.tick()).toMatchObject({ reason: 'FLAG_OFF' }); w.env.ENTERPRISE_SNAPSHOT_COLLECTOR = 'true'; delete w.env.ENTERPRISE_SIGNING_ENVIRONMENT; expect(await w.tick()).toMatchObject({ reason: 'SIGNING_ENVIRONMENT_UNSET' }); expect((await w.listed()).entries).toHaveLength(0);
  });
  it('licence: stale, missing, test-injected or lapsed evidence starts no new scheduled work', async () => {
    const w = world(); await w.grant();
    for (const [ev, ent, reason] of [[{ ...platformContextEvidence({}), status: 'STALE' }, ACTIVE, 'LICENCE_EVIDENCE_NOT_FRESH'], [{ ...platformContextEvidence({}), status: 'MISSING', source: 'NONE' }, ACTIVE, 'LICENCE_EVIDENCE_NOT_FRESH'], [{ ...appContextEvidence({}, w.clock.t), source: 'TEST_INJECTION' }, ACTIVE, 'LICENCE_EVIDENCE_NOT_FRESH'], [platformContextEvidence({}), { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' }, 'LICENCE_NOT_ACTIVE']] as const)
      expect(await w.tick({ licence: { evidence: ev as never, entitlement: ent } }), reason).toMatchObject({ status: 'SKIPPED', reason });
    expect((await w.listed()).entries).toHaveLength(0); expect(await w.tick()).toMatchObject({ status: 'DONE' });
  });
  it('audit is mandatory: if the start event cannot be written nothing is collected and the period is released', async () => {
    const w = world(); await w.grant(); w.audit.failWith = new Error('down'); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'AUDIT_UNAVAILABLE' }); expect((await w.listed()).entries).toHaveLength(0); w.audit.failWith = null; expect(await w.tick()).toMatchObject({ status: 'DONE' });
  });
});

describe('concurrency and failure', () => {
  it('a live lease stops a concurrent tick; a stale lease is taken over', async () => {
    const w = world(); await w.grant(); const lk = configSnapshotScheduleKey(scopeDigestOf('tenant-A').slice(0, 16), 'lease');
    await w.kv.set(lk, { atMs: w.clock.t - 1000 }); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'ANOTHER_TICK_RUNNING' }); expect((await w.listed()).entries).toHaveLength(0);
    await w.kv.set(lk, { atMs: w.clock.t - 6 * 60_000 }); expect(await w.tick()).toMatchObject({ status: 'DONE' }); expect(await w.kv.get(lk)).toBeUndefined();
  });
  it('failure: backoff, bounded retry in the same period, suspension after the limit, re-grant clears it; no leaked quota slot', async () => {
    const w = world(); await w.grant(); const boom = { readPort: () => { throw new Error('boom'); } };
    expect(await w.tick(boom)).toMatchObject({ status: 'FAILED' }); expect(await w.tick()).toMatchObject({ status: 'SKIPPED', reason: 'BACKOFF' }); w.clock.t += 16 * 60_000; expect(await w.tick()).toMatchObject({ status: 'DONE' });
    const w2 = world(); await w2.grant({ intervalDays: 30 }); for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) { expect(await w2.tick(boom)).toMatchObject({ status: 'FAILED' }); w2.clock.t += 7 * 3_600_000; }
    expect(await w2.tick()).toMatchObject({ status: 'SKIPPED', reason: 'SUSPENDED_AFTER_FAILURES' }); expect((await readSchedule(w2.kv, 'tenant-A', 'staging', w2.clock.t)).suspended).toBe(true);
    expect(w2.audit.events.filter((e) => e.outcome === 'FAILED')).toHaveLength(MAX_CONSECUTIVE_FAILURES);   // each incomplete attempt is kept as honest evidence, never reported as protection
    expect((await w2.listed()).entries.length).toBeLessThanOrEqual(MAX_CONSECUTIVE_FAILURES);
    await w2.grant({ intervalDays: 30 }); expect(await w2.tick()).toMatchObject({ status: 'DONE' });
  });
});

describe('retention and rotation inside the quota', () => {
  it('repeated daily backups keep at most `keep` recovery points; the newest signed one is never rotated out; installations are separate', async () => {
    const w = world(); await w.grant({ keep: 3 }); await w.grant({ keep: 3 }, 'tenant-B'); await w.tick({}, 'tenant-B'); const ids: string[] = [];
    for (let i = 0; i < 8; i++) { const r = await w.tick(); expect(r, `day ${i}`).toMatchObject({ status: 'DONE' }); ids.push((r as any).snapshotId); const l = await w.listed(); expect(l.entries.length).toBeLessThanOrEqual(3); day(w); }
    const l = await w.listed(); expect(l.entries.map((e: any) => e.snapshotId).sort()).toEqual(ids.slice(-3).sort()); expect(l.entries.some((e: any) => e.provenance === 'SIGNED')).toBe(true);
    expect((await w.listed('tenant-B')).entries).toHaveLength(1);   // the other installation's recovery point was not touched
  });
  it('a recovery point younger than the minimum age is not rotated out (quota is refused instead of silently dropping it)', async () => {
    const w = world(); await w.grant({ intervalDays: 1, keep: 3 }); for (let i = 0; i < 3; i++) { await w.tick(); w.clock.t += 3_600_000 * 25; }   // 3 snapshots, each > 1 day apart
    const store = createKvConfigSnapshotStore(w.kv, true, () => w.clock.t); const scope = scopeDigestOf('tenant-A'); const before = (await store.list(scope)).entries.length;
    const r = await store.rotate(scope, { keep: 1, minAgeMs: 10 * DAY_MS, protectIds: new Set() }, w.clock.t); expect(r).toMatchObject({ status: 'OK', rotated: 0 }); expect(r.protectedOverTarget).toBe(before - 1);
    const p = await store.rotate(scope, { keep: 1, minAgeMs: 0, protectIds: new Set([(await store.list(scope)).entries[1].snapshotId]) }, w.clock.t); expect(p.status).toBe('OK'); const rest = (await store.list(scope)).entries; expect(rest.length).toBe(2);   // newest + the protected one
    expect(await store.rotate(scope, { keep: 0, minAgeMs: 0, protectIds: new Set() }, w.clock.t)).toMatchObject({ status: 'ERROR' });
  });
  it('incomplete scheduled snapshots never displace the newest complete signed recovery point', async () => {
    const w = world(); await w.grant({ keep: 3 }); const good = await w.tick(); expect(good).toMatchObject({ status: 'DONE' }); const boom = { readPort: () => { throw new Error('boom'); } };
    for (let i = 0; i < 4; i++) { day(w); expect(await w.tick(boom)).toMatchObject({ status: 'FAILED' }); }
    const ids = (await w.listed()).entries.map((e: any) => e.snapshotId); expect(ids).toContain((good as any).snapshotId); expect(ids.length).toBeLessThanOrEqual(3);
  });
});

describe('purpose separation', () => {
  it('no restoration, approval or write engine reads the schedule or its authorisation', () => {
    const root = join(__dirname, '../../..'); for (const f of ['src/domain/enterprise/writes/configRestore.ts', 'src/domain/enterprise/writes/governedWriteEngine.ts', 'src/domain/enterprise/writes/restoreAccessSafety.ts', 'src/domain/enterprise/writes/targetChange.ts', 'src/domain/enterprise/writes/accessRemoval.ts', 'variants/write-config-restore/jiraConfigRestorePort.ts'])
      expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/scheduledBackup|StandingAuthorisation|configSnapshotScheduleKey/);
    expect(readFileSync(join(root, 'src/infra/enterprise/scheduledBackup.ts'), 'utf8')).not.toMatch(/VERIFIED_ADMIN|adminCheck/);   // never impersonates an administrator
  });
});
