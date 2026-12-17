/**
 * R77 pump step K.scheduledBackup: registry pin, licence gate, system capability, port-absent default, and the tick-result mapping
 * (a failed or unsigned tick is a FAILED step with its code, never a success). Direct runPumpMaintenance with in-memory ports; synthetic.
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createSystemAuthority, runPumpMaintenance, PUMP_STEP_TIERS } from '../../../src/infra/enterprise/pumpMaintenance';
import { scheduledBackupStepBody } from '../../../src/infra/enterprise/scheduledBackup';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { SYSTEM_CAPABILITIES } from '../../../src/domain/enterprise/sharedContracts';
import { world } from '../../support/alerting/alertingFakes.mts';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const STEP = 'K.scheduledBackup';
async function pump(o: { entitlement?: string; port?: () => Promise<any>; caps?: string[] } = {}) {
  const w = world(); const s = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  const res = await runPumpMaintenance({
    system: createSystemAuthority({ sealer: s, tenantId: CLOUD, invocationId: s.seal('invocation:backup') as never, clock: w.clock, ...(o.caps ? { capabilities: o.caps as never } : {}) } as never), kv: w.kv, clock: w.clock, governance: null, campaigns: null, entitlement: (o.entitlement ?? 'LICENSED') as never,
    ...(o.port ? { scheduledBackup: o.port } : {}),
  } as never);
  return (res as any[]).find((r) => r.step === STEP);
}

describe('registry', () => { it('is a PAID step with its own system capability and no feature switch', () => { expect(PUMP_STEP_TIERS[STEP]).toEqual({ capability: 'SYSTEM_SCHEDULED_BACKUP', tier: 'PAID' }); expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_SCHEDULED_BACKUP'); }); });

describe('gates', () => {
  it.each(['UNLICENSED', 'EXPIRED', 'UNKNOWN'])('entitlement %s: SKIPPED LICENCE_NOT_ACTIVE and the port is never called', async (e) => {
    let called = 0; const r = await pump({ entitlement: e, port: async () => { called++; return 'x'; } }); expect(r).toEqual({ step: STEP, status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' }); expect(called).toBe(0);
  });
  it('without the system capability the step is denied and the port is never called', async () => { let called = 0; const r = await pump({ caps: SYSTEM_CAPABILITIES.filter((c) => c !== 'SYSTEM_SCHEDULED_BACKUP'), port: async () => { called++; return 'x'; } }); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/SYSTEM_AUTHORITY_DENIED/); expect(called).toBe(0); });
  it('port absent: the step is not run at all', async () => { expect(await pump()).toBeUndefined(); });
});

describe('tick result mapping', () => {
  it('DONE -> DONE with the snapshot id; SKIPPED -> SKIPPED with the reason', async () => {
    const done = await pump({ port: () => scheduledBackupStepBody(async () => ({ status: 'DONE', snapshotId: 'snap1', provenance: 'SIGNED', rotated: 2, housekeeping: {} }) as never) }); expect(done).toMatchObject({ status: 'DONE' }); expect(done.detail).toMatch(/snapshot=snap1 .*rotated=2/);
    const skip = await pump({ port: () => scheduledBackupStepBody(async () => ({ status: 'SKIPPED', reason: 'NOT_DUE' }) as never) }); expect(skip).toMatchObject({ status: 'SKIPPED', detail: 'NOT_DUE' });
  });
  it('FAILED tick -> FAILED step carrying the code (an unsigned or incomplete snapshot is never shown as protection)', async () => {
    const r = await pump({ port: () => scheduledBackupStepBody(async () => ({ status: 'FAILED', code: 'SNAPSHOT_NOT_COMPLETE_AND_SIGNED', housekeeping: {} }) as never) }); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/SNAPSHOT_NOT_COMPLETE_AND_SIGNED/);
  });
});
