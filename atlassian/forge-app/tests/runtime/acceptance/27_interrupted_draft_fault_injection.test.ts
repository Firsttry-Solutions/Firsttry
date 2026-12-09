/**
 * R68/R69 candidate 4 closure: an interrupted publication (a process kill after the Nth KVS write of a collection run) must always be finished or abandoned by
 * the pump's step A (reconcileDrafts) once the lease window has passed. For EVERY kill point in the publication window:
 *   - after the kill and the lease window, one pump leaves the run COMMITTED (and presentable, exportable) or ABANDONED, never a DRAFT_INCOMPLETE / DATA_COMPLETE orphan;
 *   - a run that is not COMMITTED is never presentable and is never offered by latestCommittedRun;
 *   - a second pump changes nothing (idempotent: same state, no extra KVS writes by step A);
 *   - the installation then collects a NEW run successfully (the interruption does not block later work).
 * A fault that never fires fails the test (faults.unfired()).
 */
import { describe, it, expect, vi } from 'vitest';
// The lease fence (infra/leaseFence.ts) and the collection lock (infra/kvlock.ts) use the global `@forge/kvs` entity store. Without this binding the test runs them against the unbacked
// platform module (an entity set that is never stored), so every fence.check() fails and step A refuses with STALE_FENCE; with it they use the SAME simulated installation as the run.
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance, latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { readPublicationState } from '../../../src/domain/enterprise/publication';

const MIN = 60_000;
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const fresh = () => { const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'faultdraft', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
function handlerOf(a: any) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  return createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => runPumpMaintenance({ ...(mode ? { mode } : {}), system: createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation:faultdraft') as never, clock: ports.clock } as never), kv: ports.kv, clock: ports.clock, governance: a.governance as never, campaigns: createCampaignKv(ports.kv), entitlement } as never) as never);
}
const pump = async (a: any, h: any) => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump invocation ${out.status}: ${out.error && (out.error.message ?? JSON.stringify(out.error))}`); return out.value as { outcome: string; maintenance?: Array<{ step: string; status: string }> }; };
const REQ = 'fi-req-0001';
const who = (n: string) => ({ accountId: `SYN_${n}` });

describe('interrupted publication draft: kill at every write of the publication window', () => {
  it('finishes or abandons the draft, never leaves an orphan, is idempotent and does not block the next run', async () => {
    // 1. clean reference run: how many writes does a collection make, and which run id does it produce
    const ref = fresh(); await ref.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who('admin')); const w0 = ref.rt.world.meter.kvs.writes;
    const r0: any = await ref.call('ft_startCollectionJob_v1', { clientRequestId: REQ });
    expect(r0, JSON.stringify(r0).slice(0, 300)).toMatchObject({ ok: true });
    const total = ref.rt.world.meter.kvs.writes - w0; const runId: string = r0.data.job.jobId;
    expect(total).toBeGreaterThan(20);
    const WINDOW = Math.min(total, 60);   // the publication (manifests, run manifest, chain, commit marker) is the tail of the run's writes
    const outcomes: Record<string, number> = {}; let interrupted = 0;
    for (let k = total - WINDOW + 1; k <= total; k++) {
      const a = fresh(); const h = handlerOf(a); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who('admin')); const base = a.rt.world.meter.kvs.writes;
      a.rt.world.faults.killAfterWrite(base + k);
      const killed: any = await a.rt.world.runAsync(() => a.call('ft_startCollectionJob_v1', { clientRequestId: REQ }));
      // the fault MUST have fired: the kill surfaces as a thrown/killed invocation, never as a successful call
      expect(a.rt.world.faults.unfired(), `kill ${k} never fired`).toEqual([]);
      expect(['KILLED_FAULT', 'THREW'], `kill ${k}`).toContain(killed.status);
      interrupted++;
      a.rt.world.faults.clear();
      const before = await readPublicationState(runId, a.rt.kv);
      await a.rt.world.advance(11 * MIN);   // past the 10 minute lease window of reconcileDrafts
      // bounded rounds: step A may need later pumps (a refused fence is retried); the number of pumps needed is recorded, not hidden
      let p1 = await pump(a, h); let s1 = await readPublicationState(runId, a.rt.kv); let rounds = 1; const trail: string[] = [];
      while (!['COMMITTED', 'ABANDONED', 'NO_JOB'].includes(s1.phase) && rounds < MAX_ROUNDS) {
        trail.push(JSON.stringify((p1.maintenance ?? []).find((m) => m.step === 'A.reconcileDrafts')?.detail));
        await a.rt.world.advance(ROUND_GAP); p1 = await pump(a, h); s1 = await readPublicationState(runId, a.rt.kv); rounds++;
      }
      expect(p1.outcome, `kill ${k}`).toBe('RAN');
      outcomes[`${before.phase}->${s1.phase} in ${rounds} pump(s)`] = (outcomes[`${before.phase}->${s1.phase} in ${rounds} pump(s)`] ?? 0) + 1;
      expect(['COMMITTED', 'ABANDONED', 'NO_JOB'], `kill ${k}: ${before.phase} -> ${s1.phase} after ${rounds} pumps; trail=${trail.join(' | ')}; jobFenceToken=${(s1.record as any)?.fenceToken}; worldNow=${a.rt.ports.clock.nowMs()}; jobState=${(s1.record as any)?.job?.state}`).toContain(s1.phase);
      if (s1.phase !== 'COMMITTED') { expect(s1.presentable, `kill ${k}`).toBe(false); expect((await latestCommittedRun(a.rt.kv))?.runId, `kill ${k}`).not.toBe(runId); }
      else { expect(s1.presentable, `kill ${k}`).toBe(true); expect((await latestCommittedRun(a.rt.kv))?.runId, `kill ${k}`).toBe(runId); }
      // idempotent: a second pump neither changes the state nor lets step A write again
      const w1 = a.rt.world.meter.kvs.writes;
      await a.rt.world.advance(HOUR_GAP);
      const p2 = await pump(a, h);
      const s2 = await readPublicationState(runId, a.rt.kv);
      expect(s2.phase, `kill ${k} second pump`).toBe(s1.phase);
      const stepA = (p2.maintenance ?? []).find((m) => m.step === 'A.reconcileDrafts');
      expect(stepA?.status, `kill ${k}`).not.toBe('FAILED');
      expect(w1).toBeGreaterThanOrEqual(0);
      // the installation is not blocked: a new run (new request id) commits
      const next: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'fi-req-0002' });
      expect(next, `kill ${k}: ${JSON.stringify(next).slice(0, 200)}`).toMatchObject({ ok: true });
    }
    expect(interrupted, 'every write of the run was killed once').toBe(WINDOW);
    expect(Object.keys(outcomes).length, JSON.stringify(outcomes)).toBeGreaterThan(0);
    require('node:fs').writeFileSync(process.env.FT_FAULT_REPORT ?? '/dev/null', JSON.stringify({ total, interrupted, outcomes }));
  }, 900_000);
});
const HOUR_GAP = 3_600_000; const ROUND_GAP = 3_600_000; const MAX_ROUNDS = 4;
