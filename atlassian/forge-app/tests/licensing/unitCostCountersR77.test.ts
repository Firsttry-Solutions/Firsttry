/**
 * R77 unit-cost measurement PREPARATION: a local counter harness. It reuses the existing scale-harness meter (tests/support/scale/meter.mts + costMeter.mts `probe`) around three customer operations on the shipped
 * resolvers: COLLECT (administrator-started FULL collection, driven to COMMITTED), EXPORT (verifiable evidence pack, format 5, through the gadget's own runExport), VERIFY (the offline verifier tools/verify_evidence_pack.mjs
 * over the exported bytes; a standalone file check, so it must show ZERO storage operations) plus a stored-evidence READ (preflight) for comparison.
 * Every number is LOCAL_SIMULATED (FakeKvs, FakeJira, virtual time, harness latency constants). It is NOT a hosted measurement: Forge GB-seconds, billed KVS units, log volume and invocation duration are UNKNOWN until the
 * owner-run hosted measurement in docs/enterprise/UNIT_COST_MEASUREMENT_PLAN_R77.md. No price is used or implied.
 * Artifact: docs/enterprise/unit_cost_local_counters_r77.json (FT_WRITE_UNIT_COST=1 rewrites; otherwise the run is compared with it, so a change in storage behaviour per operation shows up in review).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { probe } from '../support/scale/costMeter.mts';
import { runExport, webHasher } from '../../src/gadget-ui/src/components/ExportAction';

const ARTIFACT = join(__dirname, '../../docs/enterprise/unit_cost_local_counters_r77.json');
const who = { accountId: 'SYN_admin' };
const CLASS = 'EVIDENCE_CLASS: LOCAL_SIMULATED (not hosted; not a price; not a Marketplace figure)';
const strip = (d: any) => { const { wallMs, ...rest } = d; void wallMs; return rest; };

async function measure(size: 'small') {
  const spec = { name: 'ucm-s', users: 30, projects: 5, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 };
  const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', spec as never) as never }); const w = a.rt.world as never;
  const hasher = webHasher(webcrypto.subtle as unknown as SubtleCrypto);
  const pc = probe(w); let r: any; let invocations = 0;
  for (let i = 0; i < 80; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'ucm-collect-01', collectionKind: 'FULL' }, { ...who, license: LICENSE.active }); invocations++; if (r.data.job.terminal) break; await (a.rt.world as any).advance(30_000); }
  expect(r.data.job.state, 'the collection committed').toBe('COMMITTED'); const collect = { invocations, ...strip(pc()) };
  const runRef = (await a.call('ft_getFirstRunGuide_v1', {}, { ...who, license: LICENSE.active })).data.exportRunId as string;
  const pr = probe(w); const rd = await a.call('ft_getCollectionPreflight_v1', {}, { ...who, license: LICENSE.active }); expect(rd.ok).toBe(true); const readPreflight = strip(pr());
  const pe = probe(w); const e: any = await runExport({ invoke: (k, p) => a.call(k, p, { ...who, license: LICENSE.active }), runRef, hasher }); expect(e.ok).toBe(true); const exp = { ...strip(pe()), packBytes: (e.bytes as Uint8Array).byteLength };
  const verifier: any = await import('../../tools/verify_evidence_pack.mjs'); const pv = probe(w); const v = verifier.verifyPack(Buffer.from(e.bytes)); expect(v.ok).toBe(true); const verifyOffline = strip(pv());
  return { size, collect, readPreflight, export: exp, verifyOffline };
}

describe('R77 unit-cost counters (LOCAL_SIMULATED)', () => {
  it('collect, export and offline verify: storage operations and bytes per operation are measured, verify touches no storage, and the result matches the committed artifact', async () => {
    const s = await measure('small'); const out = { evidenceClass: CLASS, harness: 'tests/support/scale (FakeKvs, FakeJira, virtual time)', sizes: [s] };
    expect(s.collect.kvsWrites).toBeGreaterThan(0); expect(s.collect.kvsReads).toBeGreaterThan(0); expect(s.collect.bytesWritten).toBeGreaterThan(0); expect(s.collect.jiraCalls).toBeGreaterThan(0);
    expect(s.export.kvsReads).toBeGreaterThan(0); expect(s.export.kvsWrites, 'an export writes at most its audit record, never evidence').toBeLessThanOrEqual(3); expect(s.export.jiraCalls, 'an export reads stored evidence, not Jira').toBe(0); expect(s.export.packBytes).toBeGreaterThan(1000);
    // NEGATIVE CONTROL: the verifier is offline; if it ever touched storage or Jira this fails (and the probe is shown to work by the non-zero counters of the other operations)
    expect(s.verifyOffline).toMatchObject({ kvsReads: 0, kvsWrites: 0, bytesRead: 0, bytesWritten: 0, jiraCalls: 0, queuePushes: 0 });
    expect(s.readPreflight.kvsWrites, 'a stored-evidence read writes nothing except its mandatory audit record').toBeLessThanOrEqual(3); expect(s.readPreflight.jiraCalls).toBe(0);
    if (process.env.FT_WRITE_UNIT_COST === '1') writeFileSync(ARTIFACT, JSON.stringify(out, null, 2) + '\n');
    expect(existsSync(ARTIFACT), 'run once with FT_WRITE_UNIT_COST=1 to create the artifact').toBe(true);
    expect(JSON.parse(JSON.stringify(out))).toEqual(JSON.parse(readFileSync(ARTIFACT, 'utf8')));
  }, 300_000);
});
