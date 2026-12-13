/**
 * G10 campaign-deadline reminders against the REAL campaign store and the REAL createCampaignReader through runPumpMaintenance (synthetic tenant, scale harness).
 *  - small real campaign: due within 3 days -> one in-app REVIEW_REMINDER (LOW), overdue -> HIGH, counts and ids only;
 *  - large inventory (more than MAX_ITEMS review items): the reader's work is capped, the answer is UNAVAILABLE (never a partial count and never zero), the step detail says so, no reminder is raised;
 *  - operating cost of one pump over that inventory is measured with the scale probe and bounded.
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { probe } from '../../support/scale/costMeter.mts';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { createCampaignReader, MAX_ITEMS } from '../../../src/infra/enterprise/governanceReaders';
import { listInbox } from '../../../src/domain/enterprise/alerting/engine';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';

const DAY = 86_400_000; const who = (n: string) => ({ accountId: `SYN_${n}` }); const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
async function world(projects: number) {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'g10', users: 10, projects, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
  let r: any; for (let i = 0; i < 600; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'g10-collect-0001', collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(projects > 50 ? 300_000 : 30_000); }
  expect(r?.data?.job?.state, JSON.stringify(r).slice(0, 400)).toBe('COMMITTED');
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const now = a.rt.ports.clock.nowMs(); const c = await a.call('ft_campCreateCampaign_v1', createReq({ period: { startUtc: new Date(now).toISOString(), endUtc: new Date(now + 90 * DAY).toISOString() } }), who('admin'));
  expect(c, JSON.stringify(c).slice(0, 300)).toMatchObject({ ok: true }); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const reader = createCampaignReader({ governance: a.governance as never, campaigns: createCampaignKv(a.rt.kv) });
  return { a, reader, campaignId };
}
async function pump(a: any) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  const res = await runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: CLOUD, invocationId: sealer.seal('invocation:g10') as never, clock: a.rt.ports.clock } as never), kv: a.rt.kv, clock: a.rt.ports.clock, entitlement: 'LICENSED' as never,
    governance: a.governance as never, campaigns: createCampaignKv(a.rt.kv), alerting: { secrets: { async get() { return undefined; }, async set() {}, async delete() {} }, env: () => ({}) } } as never);
  return (res as any[]).find((r) => r.step === 'N.deliverAlerts');
}
const inbox = async (a: any): Promise<any[]> => ((await listInbox({ kv: a.rt.kv } as never, 50)) as any).items;
const reminders = async (a: any) => (await inbox(a)).filter((x: any) => x.kind === 'REVIEW_REMINDER');
const limitNotes = async (a: any) => (await inbox(a)).filter((x: any) => x.kind === 'REVIEW_REMINDER_LIMIT');

describe('G10 campaign reminders over the real campaign store', () => {
  it('real campaign: not due yet = no reminder; due within 3 days = LOW; overdue = HIGH; ids and counts only', async () => {
    const { a, reader } = await world(6);
    const rows = await reader.campaigns(); expect(rows.available).toBe(true); const row = (rows as any).value.rows[0]; expect(row.state).toBe('ACTIVE'); expect(row.itemsTotal).toBeGreaterThan(0); const due = Date.parse(row.dueAtUtc);
    expect((await pump(a)).status).toBe('DONE'); expect(await reminders(a)).toHaveLength(0);
    await a.rt.world.advance(due - 2 * DAY - a.rt.ports.clock.nowMs()); expect((await pump(a)).status).toBe('DONE'); const soon = await reminders(a); expect(soon).toHaveLength(1); expect(soon[0]).toMatchObject({ severity: 'LOW', count: row.itemsTotal - row.itemsDecided });
    await a.rt.world.advance(4 * DAY); await pump(a); const late = await reminders(a); expect(late.some((x) => x.severity === 'HIGH')).toBe(true);
    expect(JSON.stringify(late)).not.toMatch(/Quarterly|SYN_|accountId/);
  }, 300000);
  it('large inventory (campaign with > MAX_ITEMS review items, 100 projects): bounded work, TOO_LARGE reason, one visible in-app limit notice, never a partial count', async () => {
    const { a, reader } = await world(100);
    const cost = probe(a.rt.world as never); const rows = await reader.campaigns(); const d = cost();
    expect(rows).toMatchObject({ available: false, reason: 'TOO_LARGE' }); expect(d.kvsReads).toBeLessThan(20);   // refused up front from the campaign head: reads do not grow with the inventory (measured 5)
    const c2 = probe(a.rt.world as never); const step = await pump(a); const pumpCost = c2();
    expect(step.status).toBe('DONE'); expect(step.detail).toMatch(/campaignReminders=UNAVAILABLE:TOO_LARGE/);
    expect(await reminders(a)).toHaveLength(0);   // the limit is NOT a reviewer reminder
    const lim = await limitNotes(a); expect(lim).toHaveLength(1); expect(lim[0]).toMatchObject({ kind: 'REVIEW_REMINDER_LIMIT', severity: 'LOW' });   // its own kind; the panel shows no count for it
    await pump(a); expect((await limitNotes(a)).filter((x) => !x.suppressed)).toHaveLength(1);   // raised once; a repeat is suppressed, not re-sent
    expect(pumpCost.kvsReads).toBeLessThan(400);
  }, 600000);
});
