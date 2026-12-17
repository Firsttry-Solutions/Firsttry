/**
 * R77: composeScheduledBackupPort (variants/ops-composed): the pump port for K.scheduledBackup built from the SAME read port and trust source as the interactive backup entry.
 * SYNTHETIC Jira and signing material; LOCAL_PROVEN only. No manifest, no production wiring.
 */
import { describe, it, expect } from 'vitest';
import { composeScheduledBackupPort } from '../../variants/ops-composed/compose';
import { grantSchedule } from '../../src/infra/enterprise/scheduledBackup';
import { platformContextEvidence } from '../../src/domain/enterprise/licenceFreshness';
import { memoryKv } from '../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../support/r77/syntheticJira.mts';
import { AuditSink } from '../support/r77/writeFakes.mts';
import { sourcePortOf } from '../support/r77/backupWorld.mts';
import { C9_SEED } from '../support/r77/governedFixtures.mts';

const T0 = Date.parse('2026-12-14T10:00:00Z');
function build(o: { withPort?: boolean; signer?: boolean } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE'); const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: T0 };
  const env: Record<string, string | undefined> = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }; const port = sourcePortOf(jira, { fn: null }, []);
  const port$ = composeScheduledBackupPort({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t, ...(o.withPort === false ? {} : { snapshotReadPort: () => port }), ...(o.signer === false ? {} : { snapshotTrust: () => ({ policy: null, signer: { seedHex: C9_SEED, generation: 1 } }) }) }, { tenantId: 'tenant-A', audit, licence: () => ({ evidence: platformContextEvidence({}), entitlement: { state: 'LICENSED', reason: 'ACTIVE' } }) });
  return { kv, audit, clock, port$ };
}
describe('composeScheduledBackupPort', () => {
  it('no read port: the step is not wired (undefined)', () => { expect(build({ withPort: false }).port$).toBeUndefined(); });
  it('no standing authorisation: SKIPPED, nothing collected', async () => { const w = build(); expect(await w.port$!()).toEqual({ skip: 'AUTHORISATION_ABSENT_OR_WRONG_OPERATION' }); });
  it('with a standing authorisation and a signer: one snapshot is taken; a second call in the same period is a skip, not a second snapshot', async () => {
    const w = build(); expect(await grantSchedule(w.kv, { tenantId: 'tenant-A', environment: 'staging', intervalDays: 1, keep: 3, expiresInDays: 30, grantedBy: 'ap1_0000000000000001', nowMs: T0 })).toMatchObject({ ok: true });
    const r1 = await w.port$!(); expect(typeof r1 === 'string' && /^snapshot=/.test(r1), JSON.stringify(r1)).toBe(true); const r2 = await w.port$!(); expect(r2).toMatchObject({ skip: expect.any(String) });
  });
  it('without a signer the tick FAILS (an unsigned snapshot is never counted as protection)', async () => {
    const w = build({ signer: false }); await grantSchedule(w.kv, { tenantId: 'tenant-A', environment: 'staging', intervalDays: 1, keep: 3, expiresInDays: 30, grantedBy: 'ap1_0000000000000001', nowMs: T0 });
    await expect(w.port$!()).rejects.toThrow(/SCHEDULED_BACKUP_FAILED:/);
  });
});
