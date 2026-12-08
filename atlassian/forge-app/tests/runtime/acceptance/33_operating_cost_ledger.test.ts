/**
 * R76d: operating-cost measurement, part 2: the exception-ledger step E (and the briefing step B on a large ledger) at 1,000 and 20,000 findings, through the full maintenance (runPumpMaintenance, every switch ON) with an
 * INJECTED evidence descriptor (the stored real evidence does not yet carry project permission data, see SYSTEM_GOVERNANCE_PUMP.md; same technique as 28_system_governance_pump). Records, per pump, storage reads and writes,
 * bytes and virtual invocation time until the ledger converges, then the steady state and the administrator view read. EVIDENCE CLASS: LOCAL HARNESS (FakeKvs, virtual time); NOT hosted.
 * Artifact: tests/support/scale/results/operating_cost_ledger.json (FT_WRITE_COST=1 rewrites; otherwise compared, wall-clock fields excluded).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { probe, withoutWall, type Delta } from '../../support/scale/costMeter.mts';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { descriptorOfRun } from '../../../src/infra/enterprise/collectionEvaluation';
import { validateEvidenceRef } from '../../../src/domain/enterprise/evidenceRef';
import { ledgerStatus, readExceptionsView, readFullLedger } from '../../../src/domain/enterprise/exceptions/ledgerStore';

vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const who = { accountId: 'SYN_admin' };
const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_COST === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/operating_cost_ledger.json');

const perm = (o: Partial<{ anyone: boolean; anyLoggedIn: boolean }> = {}) => ({ anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0, ...o });
/** n synthetic projects (clones of the first stored project) all exposed to "anyone" (HIGH) and, for the first `loggedIn` of them, also to any-logged-in (MEDIUM). */
function describeMany(n: number, loggedIn: number) {
  return async (kv: any, runId: string, nowIso: string) => {
    const d: any = await descriptorOfRun(kv, runId, nowIso); if (!d) return d;
    const states = Object.fromEntries(Object.keys(d.ref.coverage.datasets).map((k) => [k, 'COMPLETE']));
    const ref = validateEvidenceRef({ ...d.ref, coverage: { ...d.ref.coverage, overall: 'COMPLETE', datasets: states, projectsBasis: 'TEST_COMPLETE_GRANTS' } });
    if (!ref.ok) throw new Error('TEST_REF_INVALID ' + JSON.stringify(ref));
    const base = d.subset.projects[0];
    const projects = Array.from({ length: n }, (_, i) => ({ ...base, projectId: String(100000 + i) }));
    const subset = { ...d.subset, projects, projectAccess: projects.map((p: any, i: number) => ({ projectId: p.projectId, browse: perm({ anyone: true, anyLoggedIn: i < loggedIn }), administer: perm() })) };
    const datasets = Object.fromEntries(Object.keys(d.datasets).map((k) => [k, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: d.ref.collectedAtUtc }]));
    return { ...d, ref: ref.value, subset, datasets };
  };
}
async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(30_000); } throw new Error('collection did not finish'); }
async function pumpWith(a: any, describeRun: unknown) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) })); const done = probe(a.rt.world);
  const out: any = await a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:cost') as never, clock: a.rt.ports.clock } as never), kv: a.rt.kv, clock: a.rt.ports.clock, governance: a.governance as never, campaigns: createCampaignKv(a.rt.kv), entitlement: 'LICENSED' as never, describeRun } as never), { limitMs: 55_000 });
  if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error && (out.error.message ?? JSON.stringify(out.error))}`);
  const steps = out.value as Array<{ step: string; status: string; detail: string }>; const e = steps.find((s) => s.step === 'E.evaluateExceptions')!; const b = steps.find((s) => s.step === 'B.generateBriefings')!;
  return { eStatus: e.status, eDetail: e.detail.slice(0, 60), bDetail: b.detail.slice(0, 40), virtualInvocationMs: out.elapsedMs as number, ...done() as Delta };
}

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
