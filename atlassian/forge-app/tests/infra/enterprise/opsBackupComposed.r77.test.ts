/**
 * OPS-BACKUP in the COMPOSED non-production product (R77): the REAL composeOpsWiring supplies deps.opsBackup (coverage, fresh snapshot, differences, drift-restore recommendations) next to the composed restore journey, over ONE KV
 * and a SYNTHETIC Jira. Production configures NO signing key, so by default every snapshot is comparison-only; the signed path is exercised with the test seam only. LOCAL_PROVEN; no hosted claim, no configuration write by the backup keys.
 */
import { describe, it, expect } from 'vitest';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { opsBackupModule } from '../../../src/resolvers/enterprise/modules/opsBackup';
import { memoryKv } from '../../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { AuditSink, actorOf } from '../../support/r77/writeFakes.mts';
import { sourcePortOf } from '../../support/r77/backupWorld.mts';
import { C9_POLICY, C9_SEED } from '../../support/r77/governedFixtures.mts';

function world(o: { signed?: boolean; port?: boolean; flag?: boolean } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE').addScheme('10000').addRole('OPS', '10002').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGroupActor('OPS', '10002', 'legacy-actors');
  const sch = jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.type === 'group'); for (const g of ['temp-contractors', 'legacy-actors']) jira.groups.add(g);
  const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-14T10:00:00Z') }; const log: string[] = []; const script = { fn: null as any };
  const env: Record<string, string | undefined> = { ...(o.flag === false ? {} : { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }) };
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t,
    ...(o.port === false ? {} : { snapshotReadPort: () => sourcePortOf(jira, script, log) }), ...(o.signed ? { snapshotTrust: () => ({ policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } }) } : {}) });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const bk = async (k: string, p: Record<string, unknown> = {}, who = 1): Promise<any> => { clock.t += 1000; return (opsBackupModule.resolvers as Record<string, (r: unknown, c: unknown) => Promise<any>>)[`ft_opsBackup${k}_v1`]({ payload: p }, call(who)); };
  return { jira, kv, wired, bk, env, log };
}

describe('backup and recovery entry in the composed product', () => {
  it('not wired without the read port (the shell/other overlays): every key answers ENTERPRISE_ADAPTER_NOT_WIRED', async () => {
    const w = world({ port: false }); expect((w.wired as any).opsBackup).toBeUndefined(); for (const k of ['Coverage', 'Run']) expect(await w.bk(k, k === 'Run' ? { clientRequestId: 'req-00000001' } : {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
  });
  it('flag ENTERPRISE_SNAPSHOT_COLLECTOR off: wired but the key answers DISABLED and nothing is read', async () => {
    const w = world({ flag: false }); const r = await w.bk('Run', { clientRequestId: 'req-00000001' }); expect(JSON.stringify(r)).toMatch(/DISABLED/); expect(w.log).toHaveLength(0);
  });
  it('production-like (no signing key): a fresh snapshot is created, coverage says nothing is RESTORABLE, differences stay compare-only and no recommendation is queued; no configuration write', async () => {
    const w = world(); const run = await w.bk('Run', { clientRequestId: 'req-00000001' }); expect(run.ok, JSON.stringify(run)).toBe(true); expect(run.data.status).toBe('DONE');
    const cov = await w.bk('Coverage'); expect(cov.ok).toBe(true); expect(JSON.stringify(cov.data.rows.filter((r: any) => r.effective === 'RESTORABLE'))).toBe('[]');
    w.jira.schemes.get('10000')!.grants = []; const d = await w.bk('Differences', { snapshotId: run.data.snapshotId }); expect(d.ok, JSON.stringify(d)).toBe(true); expect(d.data.restorable).toEqual([]);
    expect(await w.bk('Recommend', { snapshotId: run.data.snapshotId })).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('with a trust configuration (test seam): Run is SIGNED, coverage shows RESTORABLE datasets, a removed grant is a restorable difference and Recommend queues a DRIFT_RESTORE recommendation for the composed restore journey', async () => {
    const w = world({ signed: true }); const run = await w.bk('Run', { clientRequestId: 'req-00000001' }); expect(run.ok, JSON.stringify(run)).toBe(true);
    expect((await w.bk('Coverage')).data.rows.some((r: any) => r.effective === 'RESTORABLE')).toBe(true);
    w.jira.schemes.get('10000')!.grants = []; const d = await w.bk('Differences', { snapshotId: run.data.snapshotId }); expect(d.data.restorable.length).toBeGreaterThan(0);
    const q = await w.bk('Recommend', { snapshotId: run.data.snapshotId }); expect(q.ok, JSON.stringify(q)).toBe(true); expect(q.data.created.length).toBeGreaterThan(0); expect(q.data.nextStep.key).toBe('ft_opsRestorePropose_v1'); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
    const col = await (await import('../../../src/resolvers/enterprise/modules/opsRestore')).opsRestoreModule.resolvers['ft_opsRestoreCollect_v1']({ payload: {} }, { key: 'k', capability: 'VIEW', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(1) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null, deps: { kv: w.kv, clock: { nowMs: () => Date.parse('2026-12-14T11:00:00Z') }, flagEnv: () => w.env, audit: { append: async () => undefined }, ...w.wired } } as any);
    expect(col.ok, JSON.stringify(col)).toBe(true); expect(col.data.eligible.length).toBeGreaterThan(0);   // the composed restore journey sees the queued recommendation
  });
});
