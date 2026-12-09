/**
 * R76d: operating-cost measurement, part 2: the exception-ledger step E (and the briefing step B on a large ledger) at 1,000 and 20,000 findings, through the full maintenance (runPumpMaintenance, every switch ON) with an
 * INJECTED evidence descriptor (the stored real evidence does not yet carry project permission data, see SYSTEM_GOVERNANCE_PUMP.md; same technique as 28_system_governance_pump). Records, per pump, storage reads and writes,
 * bytes and virtual invocation time until the ledger converges, then the steady state and the administrator view read. EVIDENCE CLASS: LOCAL HARNESS (FakeKvs, virtual time); NOT hosted.
 * Artifact: tests/support/scale/results/operating_cost_ledger.json (FT_WRITE_COST=1 rewrites; otherwise compared, wall-clock fields excluded).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { HOUR, who, describeMany, collect, pumpWith } from '../../support/scale/ledgerWorkload.mts';
import { customSpec } from '../../support/scale/index.mts';
import { probe, withoutWall, type Delta } from '../../support/scale/costMeter.mts';
import { ledgerStatus, readExceptionsView, readFullLedger } from '../../../src/domain/enterprise/exceptions/ledgerStore';

vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_COST === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/operating_cost_ledger.json');

async function measure(projects: number, maxPumps = 40) {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ledger', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world;
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who); await collect(a, `cost-ledger-${projects}-0001`); await a.rt.world.advance(HOUR);
  const describeRun = describeMany(projects, projects);
  const pumps: unknown[] = []; let converged = -1;
  for (let i = 1; i <= maxPumps; i++) {
    const p = await pumpWith(a, describeRun); pumps.push(p); await a.rt.world.advance(HOUR);
    if (/UP_TO_DATE/.test(p.eDetail) && i > 1) { converged = i; break; }
    if (/^Error/.test(p.eDetail)) break;
  }
  const st = await ledgerStatus(a.rt.kv);
  const full = await readFullLedger(a.rt.kv); const ledgerCoverage = full ? { state: full.coverage.state, unknownScopes: [...full.coverage.unknownScopes].filter((x: string) => x.startsWith('FINDINGS_TRUNCATED')), resolvedEntries: Object.values(full.entries).filter((e: any) => /RESOLVED/.test(String(e.state ?? e.status ?? ''))).length } : null;
  const steady = await pumpWith(a, describeRun);
  // the administrator view reader (today only the briefing step calls it) as a 25 s UI invocation: documents the 5 MB response limit at this size
  const doneView = probe(a.rt.world);
  const viewRun: any = await a.rt.world.runUi(() => readExceptionsView(a.rt.kv), { limitMs: 25_000 }); const viewDelta = doneView();
  const view = viewRun.value as any;
  const w = a.rt.world; const ledgerBytes = w.kvs.rawKeys('ft:gov:v1:exl:').reduce((s: number, k: string) => s + Buffer.byteLength(JSON.stringify(w.kvs.rawGet(k)), 'utf8'), 0);
  const ledgerKeys = w.kvs.rawKeys('ft:gov:v1:exl:').length;
  // weekly briefing pump on the converged ledger (B reads the exceptions view inside the pump)
  await a.rt.world.advance(8 * 24 * HOUR); const briefingPump = await pumpWith(a, describeRun);
  // a SECOND collection with unchanged findings: how many pumps and bytes to apply the next observation to a ledger of this size
  await collect(a, `cost-ledger-${projects}-0002`); await a.rt.world.advance(HOUR);
  const secondRun: unknown[] = []; let secondConverged = -1;
  for (let i = 1; i <= maxPumps; i++) { const p = await pumpWith(a, describeRun); secondRun.push(p); await a.rt.world.advance(HOUR); if (/UP_TO_DATE/.test(p.eDetail)) { secondConverged = i; break; } if (/^Error/.test(p.eDetail)) break; }
  const w2 = a.rt.world; const ledgerBytesAfterSecond = w2.kvs.rawKeys('ft:gov:v1:exl:').reduce((s: number, k: string) => s + Buffer.byteLength(JSON.stringify(w2.kvs.rawGet(k)), 'utf8'), 0);
  return { projects, ledgerCoverage, ledgerEntries: st.entryCount, pumpsToConverge: converged, pumps, steadyPump: steady, adminViewRead: { status: viewRun.status, virtualInvocationMs: viewRun.elapsedMs, rows: Array.isArray(view?.items) ? view.items.length : null, responseBytes: viewRun.value === undefined ? null : Buffer.byteLength(JSON.stringify(view), 'utf8'), ...viewDelta }, ledgerNamespaceBytes: ledgerBytes, ledgerKeys, weeklyBriefingPump: briefingPump, secondRunPumpsToConverge: secondConverged, secondRunPumps: secondRun, ledgerNamespaceBytesAfterSecondRun: ledgerBytesAfterSecond };
}

describe('R76d exception-ledger operating-cost measurement (LOCAL HARNESS)', () => {
  const results: Record<string, unknown> = {};
  // every project carries 3 findings (the 'anyone' exposure yields two rules, any-logged-in one more); the measured ledger entry count is recorded. MAX_OBSERVED_FINDINGS = 20,000 per observation.
  const CASES = [{ name: 'findings999', projects: 333, big: false, capped: false }, { name: 'findings19998', projects: 6_666, big: true, capped: false }, { name: 'findings20001Degraded', projects: 6_667, big: true, capped: true }] as const;
  for (const c of CASES) {
    ((FULL || !c.big) ? it : it.skip)(`${c.name}: pumps to converge, bytes per pump, steady state and the administrator view`, async () => {
      const r: any = await measure(c.projects); results[c.name] = r;
      if (c.capped) { expect(r.ledgerEntries, 'degraded mode keeps the top 20,000').toBe(20_000); expect(r.ledgerCoverage).toMatchObject({ state: 'PARTIAL', unknownScopes: ['FINDINGS_TRUNCATED:1'], resolvedEntries: 0 }); }
      expect(r.pumpsToConverge, 'the ledger converges').toBeGreaterThan(0);
      for (const p of r.pumps) expect(p.virtualInvocationMs).toBeLessThanOrEqual(55_000);
      expect(r.steadyPump.kvsWrites).toBeLessThanOrEqual(2);
    });
  }
  it('the committed artifact equals the fresh measurement (wall-clock fields excluded); FT_WRITE_COST=1 rewrites the entries that ran', () => {
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { cases: {} };
    const fresh = withoutWall(results);
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'LOCAL_HARNESS', note: 'FakeKvs, virtual time, injected evidence descriptor; not hosted; wall-clock fields excluded from comparison', cases: { ...stored.cases, ...JSON.parse(JSON.stringify(results)) } }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], c).toEqual(withoutWall(stored.cases[c]));
  });
});
