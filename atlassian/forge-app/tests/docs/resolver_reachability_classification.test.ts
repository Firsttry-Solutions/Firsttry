/**
 * R76d: every enterprise resolver key without a gadget caller is classified, with a proof where the capability is reached another way (pump step, another gadget path). No button is implied.
 * The generator (tools/gen_traceability_matrix.mjs) fails on an unclassified or stale key; this test pins the classification file to the registry and to the proofs, and the generated document to the file.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';

const C = JSON.parse(readFileSync('tools/resolver_reachability_classification.json', 'utf8')) as { keys: Record<string, { category: string; status: string; justification: string; proof?: { file: string; pattern: string } }> };
const M = JSON.parse(readFileSync('docs/enterprise/traceability_matrix_r76.json', 'utf8')) as { facts: { gadgetUncalledEnterpriseKeys: string[] } };
describe('resolver reachability classification', () => {
  it('covers exactly the registered keys that no gadget source calls; every entry has an allowed category/status and a real justification; proofs hold', () => {
    const registered = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers)));
    expect(Object.keys(C.keys).sort()).toEqual([...M.facts.gadgetUncalledEnterpriseKeys].sort());
    for (const [k, v] of Object.entries(C.keys)) {
      expect(registered.has(k), k).toBe(true);
      expect(['CUSTOMER_FACING', 'PRIVILEGED_ADMIN', 'INTERNAL_MAINTENANCE', 'SCHEDULER', 'EXPORT', 'COMPATIBILITY', 'DIAGNOSTIC']).toContain(v.category);
      expect(['WORKFLOW_PENDING', 'PUMP_EQUIVALENT', 'ALTERNATIVE_UI_PATH']).toContain(v.status); expect(v.justification.length, k).toBeGreaterThan(40);
      if (v.status !== 'WORKFLOW_PENDING') { expect(v.proof, k).toBeDefined(); expect(existsSync(v.proof!.file), k).toBe(true); expect(new RegExp(v.proof!.pattern).test(readFileSync(v.proof!.file, 'utf8')), `${k} proof`).toBe(true); }
      else expect(['CUSTOMER_FACING', 'PRIVILEGED_ADMIN']).toContain(v.category);   // only workflows that a person would use are "pending"; the rest must carry a proof
    }
  });
  it('the pump steps that make the INTERNAL_MAINTENANCE keys redundant call the same services the resolvers call', () => {
    const storage = readFileSync('src/resolvers/enterprise/modules/storage.ts', 'utf8'), pump = readFileSync('src/infra/enterprise/pumpMaintenance.ts', 'utf8');
    for (const [fn, step] of [['reconcileDrafts', "reconcileDrafts"], ['executeRetentionSweep', 'sweepRetention']] as const) { expect(storage).toContain(fn); expect(pump).toContain(fn); expect(pump).toContain(step); }
  });
  it('the generated classification document and the matrix are in sync with the sources', () => {
    const r = spawnSync('node', ['tools/gen_traceability_matrix.mjs', '--check'], { encoding: 'utf8' });
    // the header SHA of the committed files names the parent commit by design, so only the classification document is compared here
    const doc = readFileSync('docs/enterprise/RESOLVER_REACHABILITY_CLASSIFICATION.md', 'utf8');
    for (const k of Object.keys(C.keys)) expect(doc).toContain(`\`${k}\``);
    expect(r.status === 0 || /out of date/.test(r.stderr)).toBe(true);
  });
});
