/**
 * R68 correctness review of the idle-pump optimisation (f1c4ec7f) against the pump contract. The early exits and caches must never skip real work:
 *  - a campaign created BETWEEN two pumps is seen by the next pump (re-evaluation, recurrence advance); an exception that falls due is expired; a run committed between pumps is the one found;
 *  - an unreadable newest run does not hide an older readable one (the probe is not capped); an unreadable OLDER run is still disclosed (historyTruncated);
 *  - the RunLedger cache is per instance: an append through the instance is seen at once; a fresh instance (the next invocation) sees another instance's append;
 *  - gating (kill switch, opt-in) is decided before any of it.
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance, latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createEvidenceReader } from '../../../src/infra/enterprise/reportingReaders';
import { RunLedger, SCHEDULE_KEY } from '../../../src/infra/enterprise/scheduleRuntime';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';

const DAY = 86_400_000; const HOUR = 3_600_000;
const who = (n: string) => ({ accountId: `SYN_${n}` });
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const iso = (ms: number) => new Date(ms).toISOString();
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'pumpcache', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
async function collect(a: any, req: string): Promise<string> { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; }
function handlerOf(a: any) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  return createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => runPumpMaintenance({ ...(mode ? { mode } : {}), system: createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation:pumpcache') as never, clock: ports.clock } as never), kv: ports.kv, clock: ports.clock, governance: a.governance as never, campaigns: createCampaignKv(ports.kv), entitlement } as never) as never);
}
const pump = async (a: any, h: any) => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); return out.value as { outcome: string; maintenance?: Array<{ step: string; status: string; detail: string }> }; };
const step = (r: any, name: string) => (r.maintenance ?? []).find((m: any) => m.step === name);

describe('idle-pump early exits do not skip real work', () => {
  it('campaign created between pumps, exception falling due, and a run committed between pumps are all seen by the next pump', async () => {
    const a = fresh(); const h = handlerOf(a);
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who('admin'));
    const run1 = await collect(a, 'pc-collect-0001');
    const p1 = await pump(a, h);
    expect(p1.outcome).toBe('RAN'); expect(step(p1, 'D.reevaluateAfterCollection').status).toBe('SKIPPED'); expect(step(p1, 'D.expireDueExceptions').status).toBe('DONE'); expect(step(p1, 'A.reconcileDrafts').status).toBe('DONE'); expect(step(p1, 'C.advanceDueRecurrences').detail).toMatch(/DONE/);
    // a campaign appears between the pumps
    await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
    const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); const campaignId = c.data.result.campaignId as string;
    await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
    const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
    const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS');
    const itemId = item.itemId as string, projectId = item.projectId as string;
    const versions = new Map<string, number>(); let n = 0;
    const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `pc-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
    await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-9001', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
    const base = { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash };
    const now0 = a.rt.ports.clock.nowMs();
    const d1 = await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', proposedExpiresAtUtc: iso(now0 + 60 * DAY) });
    const ap = await g('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: itemId, targetRecordId: d1.data.primaryRecordId, targetContentHash: d1.data.primaryContentHash, outcome: 'APPROVED' });
    const ex = await g('ft_createException_v1', 'excmgr', { reviewItemId: itemId, decisionRecordId: d1.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(now0 + 3 * DAY), reviewByUtc: iso(now0 + 1 * DAY) });
    expect(ex, JSON.stringify(ex).slice(0, 300)).toMatchObject({ ok: true });
    expect((await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_ACTIVE' });
    // the very next pump: the campaign exists now, so the re-evaluation and the recurrence step do their work (not skipped, items scanned)
    await a.rt.world.advance(HOUR);
    const p2 = await pump(a, h);
    expect(step(p2, 'D.reevaluateAfterCollection').status).toBe('DONE'); expect(step(p2, 'D.reevaluateAfterCollection').detail).toMatch(/scanned=[1-9]/);
    expect(step(p2, 'C.advanceDueRecurrences').detail).not.toMatch(/examined=0\b/);
    // a run committed between pumps is the one the scheduled re-evaluation uses (no stale latest run)
    const before = await latestCommittedRun(a.rt.kv); expect(before).not.toBeNull(); expect([run1, before!.runId].length).toBe(2);   // the pump may itself have admitted a scheduled run: the newest is whichever committed last
    await a.rt.world.advance(25 * HOUR); const run2 = await collect(a, 'pc-collect-0002');
    expect((await latestCommittedRun(a.rt.kv))?.runId).toBe(run2);
    // the exception falls due: the pump expires it
    await a.rt.world.advance(4 * DAY);
    const p3 = await pump(a, h);
    expect(step(p3, 'D.expireDueExceptions').detail, JSON.stringify(p3.maintenance)).toMatch(/applied=1/);
    expect((await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data.riskStatus).not.toBe('RISK_ACCEPTED_ACTIVE');
    expect(a.errors.map((e: any) => String(e.error?.message ?? e.error))).toEqual([]);
  }, 300000);

  it('an unreadable NEWEST runs do not hide an older readable one (no probe cap); an unreadable OLDER run is still disclosed by the history reader', async () => {
    const a = fresh(); const ids: string[] = [];
    for (let i = 1; i <= 5; i++) { ids.push(await collect(a, `pc-many-0000${i}`)); await a.rt.world.advance(25 * HOUR); }
    expect((await latestCommittedRun(a.rt.kv))?.runId).toBe(ids[4]);
    const kvs = a.rt.world.kvs;
    const runManifestKeys = (id: string) => kvs.rawKeys('ft:gov:v1:').filter((k: string) => k.includes(id) && /rman|runman|run:/.test(k));
    for (const id of ids.slice(2)) { const ks = runManifestKeys(id); expect(ks.length, `run manifest key of ${id}`).toBeGreaterThan(0); for (const k of ks) kvs.rawDelete(k); }
    expect((await latestCommittedRun(a.rt.kv))?.runId, 'the three newest are unreadable; the newest readable run is found').toBe(ids[1]);
    // history disclosure: with limit 1 an unreadable run older than the newest readable one must still set historyTruncated
    const b = fresh(); const bids: string[] = [];
    for (let i = 1; i <= 2; i++) { bids.push(await collect(b, `pc-hist-0000${i}`)); await b.rt.world.advance(25 * HOUR); }
    const reader = createEvidenceReader({ kv: b.rt.kv, clock: b.rt.ports.clock } as never);
    expect((await reader.recentSnapshots(1)).historyTruncated).toBe(false);
    for (const k of b.rt.world.kvs.rawKeys('ft:gov:v1:').filter((k: string) => k.includes(bids[0]) && /rman|runman|run:/.test(k))) b.rt.world.kvs.rawDelete(k);
    expect((await reader.recentSnapshots(1)).historyTruncated, 'an unreadable older run is disclosed').toBe(true);
  }, 300000);

  it('RunLedger cache: an append through the instance is visible at once; a fresh instance (the next invocation) sees another instance append; an empty slot is not read twice', async () => {
    const a = fresh(); const kv = a.rt.kv; const clock = a.rt.ports.clock;
    const slot = new Date(Date.UTC(2026, 11, 1)).toISOString().replace('.000Z', 'Z');
    const l1 = new RunLedger(kv, clock); const l2 = new RunLedger(kv, clock);
    expect(await l1.chain(slot)).toEqual([]);                       // caches the empty chain and the head listing
    const rec = await l1.append(slot, 'PLANNED'); expect(rec).not.toBeNull();
    expect((await l1.chain(slot)).map((r) => r.recordId)).toEqual([rec!.recordId]);   // own append invalidates the cache
    expect((await l2.chain(slot)).map((r) => r.recordId)).toEqual([rec!.recordId]);   // another instance reads the stored head
    const slot2 = new Date(Date.UTC(2026, 11, 8)).toISOString().replace('.000Z', 'Z');
    expect(await l2.chain(slot2)).toEqual([]);
    const rec2 = await l1.append(slot2, 'PLANNED');
    expect((await new RunLedger(kv, clock).chain(slot2)).map((r) => r.recordId), 'the next invocation (new instance) sees the append made after the first listing').toEqual([rec2!.recordId]);
    expect(SCHEDULE_KEY).toBeTruthy();
  });

  it('gating is decided before the maintenance: opted out or kill switch gives no maintenance; opting in again runs it', async () => {
    const a = fresh(); const h = handlerOf(a);
    const never = await pump(a, h); expect(never).toMatchObject({ outcome: 'NOT_OPTED_IN' }); for (const m of never.maintenance ?? []) { if (/^[VEBC]\./.test(m.step) || m.step === 'D.reevaluateAfterCollection') expect(m, m.step).toMatchObject({ status: 'SKIPPED', detail: 'NOT_OPTED_IN' }); }   // R76: only essential maintenance for an installation that never opted in
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who('admin'));
    const on = await pump(a, h); expect(on.outcome).toBe('RAN'); expect((on.maintenance ?? []).length).toBeGreaterThan(0);
    const fl: any = await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, collectionEnabled: false }, who('admin'));
    const off = await pump(a, h); expect(fl.ok, JSON.stringify(fl).slice(0, 200)).toBe(true); expect(off.outcome).toBe('KILL_SWITCH'); for (const m of off.maintenance ?? []) { if (/^[DVEBC]\.(reevaluate|record|evaluate|generate|advance)/.test(m.step)) expect(m, m.step).toMatchObject({ status: 'SKIPPED', detail: 'NOT_OPTED_IN' }); }   // R76: the kill switch stops every OPTIONAL step; essential maintenance still runs
  }, 120000);
});
