import { describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { listInbox } from '../../../src/domain/enterprise/alerting/engine';
const rem = async (w: any): Promise<any[]> => ((await listInbox(w.deps, 50)) as any).items.filter((x: any) => x.kind === 'REVIEW_REMINDER');
import { world } from '../../support/alerting/alertingFakes.mts';

// Pump-level wiring for G10: runPumpMaintenance builds the campaign reader from the governance and campaign stores and hands it to the N.deliverAlerts step.
// The reader itself is replaced (its own behaviour is covered by the governance reader tests); this proves the pump passes it through and the reminder lands in the inbox.
const H = vi.hoisted(() => ({ mode: 'rows' as 'rows' | 'unavailable' | 'throws' }));
vi.mock('../../../src/infra/enterprise/governanceReaders', async (orig) => {
  const real: any = await orig();
  return { ...real, createCampaignReader: () => ({ campaigns: async () => {
    if (H.mode === 'throws') throw new Error('reader down');
    if (H.mode === 'unavailable') return { available: false, reason: 'NOT_COLLECTED' };
    return { available: true, value: { rows: [{ campaignId: 'cmp-overdue', state: 'ACTIVE', dueAtUtc: '2026-05-30T00:00:00.000Z', itemsTotal: 4, itemsDecided: 1 }], activeTotal: 1, overdueTotal: 1 } };
  } }) };
});
const sealer = () => createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
async function pump(w: ReturnType<typeof world>, o: { stores?: boolean } = {}) {
  const s = sealer();
  const res = await runPumpMaintenance({
    system: createSystemAuthority({ sealer: s, tenantId: CLOUD, invocationId: s.seal('invocation:reminders') as never, clock: w.clock } as never), kv: w.kv, clock: w.clock,
    governance: o.stores === false ? null : ({} as never), campaigns: o.stores === false ? null : ({} as never), entitlement: 'LICENSED' as never,
    alerting: { secrets: w.secrets, env: w.deps.env },
  } as never);
  return (res as any[]).find((r) => r.step === 'N.deliverAlerts');
}
describe('G10 pump wiring: campaign deadlines reach the alert inbox through N.deliverAlerts', () => {
  it('stores wired: an overdue campaign raises one in-app REVIEW_REMINDER, a second pump the same day is a duplicate', async () => {
    H.mode = 'rows'; const w = world();
    const r = await pump(w); expect(r.status).toBe('DONE');
    const inbox = await rem(w); expect(inbox).toHaveLength(1); expect(inbox[0]).toMatchObject({ severity: 'HIGH', count: 3 });
    await pump(w); expect(await rem(w)).toHaveLength(1);
  });
  it('governance or campaign store absent: the step runs and raises no reminder', async () => {
    H.mode = 'rows'; const w = world(); const r = await pump(w, { stores: false });
    expect(r.status).toBe('DONE'); expect(await rem(w)).toHaveLength(0);
  });
  it('an unavailable campaign reader is stated in the step detail; a throwing one is a FAILED step (never a silent zero)', async () => {
    const w = world();
    H.mode = 'unavailable'; const a = await pump(w); expect(a.status).toBe('DONE'); expect(a.detail).toMatch(/campaignReminders=UNAVAILABLE:NOT_COLLECTED/); expect(await rem(w)).toHaveLength(0);   // stated in the step detail, not a failure and not a zero
    H.mode = 'throws'; const b = await pump(w); expect(b.status).toBe('FAILED'); expect(b.detail).toMatch(/ALERTING_FAILURES/);
  });
});
