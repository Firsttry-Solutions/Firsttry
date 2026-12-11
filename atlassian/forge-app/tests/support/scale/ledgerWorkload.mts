/**
 * Shared LOCAL-HARNESS ledger workload (R76d, extracted R76h): n synthetic projects with an INJECTED evidence descriptor, collected and pumped through the full maintenance.
 * The caller's test file must vi.mock('@forge/kvs') to the world of the returned acceptance (see 33_operating_cost_ledger / 34_ledger_view_scale_r76h).
 */
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../runtime/acceptanceWorld.mts';
import { customSpec } from './index.mts';
import { probe, type Delta } from './costMeter.mts';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { descriptorOfRun } from '../../../src/infra/enterprise/collectionEvaluation';
import { validateEvidenceRef } from '../../../src/domain/enterprise/evidenceRef';

export const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; export const HOUR = 3_600_000; export const who = { accountId: 'SYN_admin' };
const perm = (o: Partial<{ anyone: boolean; anyLoggedIn: boolean }> = {}) => ({ anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0, ...o });
/** n synthetic projects (clones of the first stored project) all exposed to "anyone" (HIGH) and, for the first `loggedIn` of them, also to any-logged-in (MEDIUM). */
export function describeMany(n: number, loggedIn: number) {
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
export async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(30_000); } throw new Error('collection did not finish'); }
export async function pumpWith(a: any, describeRun: unknown) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) })); const done = probe(a.rt.world);
  const out: any = await a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:cost') as never, clock: a.rt.ports.clock } as never), kv: a.rt.kv, clock: a.rt.ports.clock, governance: a.governance as never, campaigns: createCampaignKv(a.rt.kv), entitlement: 'LICENSED' as never, describeRun } as never), { limitMs: 55_000 });
  if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error && (out.error.message ?? JSON.stringify(out.error))}`);
  const steps = out.value as Array<{ step: string; status: string; detail: string }>; const e = steps.find((s) => s.step === 'E.evaluateExceptions')!; const b = steps.find((s) => s.step === 'B.generateBriefings')!;
  return { eStatus: e.status, eDetail: e.detail.slice(0, 60), bDetail: b.detail.slice(0, 40), virtualInvocationMs: out.elapsedMs as number, ...done() as Delta };
}


/** A fresh acceptance world, one FULL collection, then pumps until the ledger converges. Returns the world, the describeRun and the per-pump measurements. */
export async function buildLedger(projects: number, loggedIn: number, tag: string, onWorld: (w: unknown) => void, maxPumps = 40) {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ledger', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); onWorld(a.rt.world);
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who); await collect(a, `${tag}-0001`); await a.rt.world.advance(HOUR);
  const describeRun = describeMany(projects, loggedIn); const pumps: unknown[] = []; let converged = -1;
  for (let i = 1; i <= maxPumps; i++) { const p: any = await pumpWith(a, describeRun); pumps.push(p); await a.rt.world.advance(HOUR); if (/UP_TO_DATE/.test(p.eDetail) && i > 1) { converged = i; break; } if (/^Error/.test(p.eDetail)) break; }
  return { a, describeRun, pumps, converged };
}
