/**
 * R68: the idle hourly pump. Measures every storage operation (reads, writes, queries, entity operations, bytes) the pump performs when nothing is due, in three states: not opted in; opted in
 * with no committed evidence; opted in with several committed sharded runs. The budget below pins the minimum so a change that makes the idle path heavier fails.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { randomBytes } from 'node:crypto';

const who = { accountId: 'SYN_admin' };
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'idle', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return; await a.rt.world.advance(30_000); } }
function handlerOf(a: any) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  return createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => runPumpMaintenance({ ...(mode ? { mode } : {}), system: createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation-id:v1').slice(0, 32), clock: ports.clock }), kv: ports.kv, clock: ports.clock, entitlement, governance: a.governance as never, campaigns: createCampaignKv(ports.kv) }));
}
async function measure(a: any, h: any) {
  const m = a.rt.world.meter; const b = { r: m.kvs.reads, w: m.kvs.writes, br: m.kvs.bytesRead, bw: m.kvs.bytesWritten, ops: m.kvs.ops.length, j: m.jira.calls, q: m.queue.pushes };
  const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 });
  const kinds: Record<string, number> = {}; const fam: Record<string, number> = {}; for (const o of m.kvs.ops.slice(b.ops)) { kinds[o.op] = (kinds[o.op] ?? 0) + 1; for (const k of o.keys) { const f = String(k).replace(/[0-9a-f]{16,}/g, '#').split(':').slice(0, 5).join(':'); fam[`${o.op} ${f}`] = (fam[`${o.op} ${f}`] ?? 0) + 1; } }
  return { fam, outcome: out.value.outcome, reads: m.kvs.reads - b.r, writes: m.kvs.writes - b.w, bytesRead: m.kvs.bytesRead - b.br, bytesWritten: m.kvs.bytesWritten - b.bw, kinds, jira: m.jira.calls - b.j, pushes: m.queue.pushes - b.q, maintenance: (out.value.maintenance ?? []).map((x: any) => `${x.step}:${x.status}`) };
}
describe('idle pump storage budget', () => {
  it('not opted in: the flags read plus four essential idle probes, nothing else; opted in with nothing due: a small bounded read set that does not scan evidence, writes nothing, calls no Jira and pushes nothing', async () => {
    const a = fresh(); const h = handlerOf(a);
    // R76: a never-opted-in installation still gets ESSENTIAL maintenance behind cheap idle probes. The FIRST pump of a day also runs the daily retention sweep plan (one scan, once, plus the status record write); every later pump is the steady state below.
    const off0 = await measure(a, h); expect(off0).toMatchObject({ outcome: 'NOT_OPTED_IN', jira: 0, pushes: 0 }); expect(off0.writes, 'first pump: the status record only').toBeLessThanOrEqual(1);
    const off = await measure(a, h);
    expect(off).toMatchObject({ outcome: 'NOT_OPTED_IN', writes: 0, jira: 0, pushes: 0 }); expect(off.reads, JSON.stringify(off.fam)).toBeLessThanOrEqual(5); expect(off.bytesRead).toBeLessThanOrEqual(1_000);   // R76: 1 -> 5 reads: flags, the status record, and one probe each for drafts (job family), exception expiry (campaign heads) and history (ledger family); 0 writes, 0 Jira, 0 pushes
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    await measure(a, h);   // the first opted-in pump admits the due slot (writes); the idle state starts after it
    for (let i = 1; i <= 3; i++) { await a.rt.world.advance(25 * 3_600_000); await collect(a, `idle-collect-000${i}`); }
    await a.rt.world.advance(30 * 60_000); await measure(a, h);
    const idle3 = await measure(a, h);
    expect(idle3.outcome).toBe('RAN'); expect(idle3.writes).toBe(0); expect(idle3.jira).toBe(0); expect(idle3.pushes).toBe(0);
    expect(idle3.reads, JSON.stringify(idle3.fam)).toBeLessThanOrEqual(33); /* R77 integration: +1 = the policy-enforcement step lists the exl:pep policy versions (one query, idle, no write) on top of the OPS-JOURNEY 2 recurrence monitor listing (exl:rec); each branch alone was within 32; */ /* R76: +1 = the pump status record read (the failure-visibility record; written only on change); R75: +1 = the history step's single listing of the ledger family (nothing else when idle) */ expect(idle3.bytesRead, 'no evidence chunk or manifest set is read when nothing is due').toBeLessThanOrEqual(25_000);
    expect(idle3.maintenance).toContain('D.reevaluateAfterCollection:SKIPPED');   // no campaign: no review item to re-evaluate
    expect(Object.keys(idle3.fam).filter((k) => /manifest|rman|chunk/.test(k))).toEqual([]);
    for (let i = 4; i <= 6; i++) { await a.rt.world.advance(25 * 3_600_000); await collect(a, `idle-collect-000${i}`); }
    await a.rt.world.advance(30 * 60_000); await measure(a, h);
    const idle6 = await measure(a, h);
    expect(idle6.reads - idle3.reads, 'idle reads grow by about three small job-record reads per added run (two scans of the job family)').toBeLessThanOrEqual(12); expect(idle6.bytesRead).toBeLessThanOrEqual(40_000);
  }, 300000);
});
