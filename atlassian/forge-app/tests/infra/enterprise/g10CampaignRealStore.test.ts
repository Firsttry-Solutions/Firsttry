/** G10 with the REAL campaign store: a campaign created through the real campaign service (past its due date) reaches the alert inbox as one REVIEW_REMINDER through the real createCampaignReader and runPumpMaintenance; nothing is mocked between the store and the inbox. */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { listInbox } from '../../../src/domain/enterprise/alerting/engine';
import { world } from '../../support/alerting/alertingFakes.mts';
import { newWorld, seedCampaign, adminCtx } from '../../__mocks__/campaign-fixtures';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const sealer = () => createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
describe('G10 against the real campaign store', () => {
  it('an ACTIVE campaign past its due date raises exactly one in-app reminder (second pump: duplicate); a campaign not yet due raises none', async () => {
    const cw = newWorld(); const created = await seedCampaign(cw);
    const act = await cw.svc.transitionCampaign(adminCtx(), created.id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-g10', expectedVersion: 1 } as never) as any;
    const w = world(); const pump = async () => { const s = sealer(); return ((await runPumpMaintenance({ system: createSystemAuthority({ sealer: s, tenantId: CLOUD, invocationId: s.seal('invocation:g10') as never, clock: w.clock } as never), kv: w.kv, clock: w.clock, governance: { get: async () => null, transact: async () => ({ status: 'CONFLICT' }) } as never, campaigns: cw.kv as never, entitlement: 'LICENSED' as never, alerting: { secrets: w.secrets, env: w.deps.env } } as never)) as any[]).find((r) => r.step === 'N.deliverAlerts'); };
    const rem = async () => ((await listInbox(w.deps, 50)) as any).items.filter((x: any) => x.kind === 'REVIEW_REMINDER');
    expect(act.ok, JSON.stringify(act)).toBe(true);
    (w.clock as any).ms = Date.parse('2026-12-10T00:00:00.000Z');   // before the 2026-12-15 due date
    expect((await pump()).status).toBe('DONE'); expect(await rem()).toHaveLength(0);
    (w.clock as any).ms = Date.parse('2026-12-20T00:00:00.000Z');   // after it
    expect((await pump()).status).toBe('DONE'); expect(await rem()).toHaveLength(1);
    await pump(); expect(await rem()).toHaveLength(1);
  });
});
