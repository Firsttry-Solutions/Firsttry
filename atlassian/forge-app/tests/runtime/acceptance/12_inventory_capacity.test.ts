/**
 * R68 objective 4000, resumable inventory read at size (MEASURED_IN_HARNESS, virtual time, FakeJira latency and KVS limits; NOT a hosted measurement).
 * Field catalogues of 200 / 1,500 / 5,000 / 12,000 fields stand for small / medium / large / xl sites. For each: pages read, virtual elapsed time of the administrator invocation,
 * KVS writes and bytes, chunks, state and reason. The committed artifact is compared with the fresh measurement; FT_WRITE_CAPACITY=1 rewrites it. What a HOSTED acceptance would need is in
 * docs/enterprise/INVENTORY_CAPACITY_R68.md. Hosted behaviour stays HOSTED_UNVERIFIED.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const WRITE = process.env.FT_WRITE_CAPACITY === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/inventory_capacity.json');
const SIZES: Array<[string, number]> = [['small', 200], ['medium', 1500], ['large', 5000], ['xl', 12000]];
const who = { accountId: 'SYN_admin' };

describe('inventory capacity (harness)', () => {
  const results: Record<string, unknown> = {};
  for (const [cls, n] of SIZES) {
    it(`${cls}: ${n} fields in one administrator invocation complete across resumable invocations, each under the 26 s target`, async () => {
      const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: `invcap-${cls}`, users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
      a.rt.world.jira.fieldData.fields = Array.from({ length: n }, (_, k) => ({ id: `customfield_${100000 + k}`, name: `Custom field number ${k}`, schema: { type: 'string', custom: 'c' }, screensCount: k % 3, contextsCount: 1 }));
      const m = a.rt.world.meter; const t0 = a.rt.world.clock.now(); const w0 = m.kvs.writes; const calls0 = m.jira.calls;
      let r: any; let invocations = 0; let maxInvocationMs = 0;
      for (; invocations < 60;) {
        const t1 = a.rt.world.clock.now(); r = await a.call('ft_collectInventory_v1', { clientRequestId: `cap-${cls}-0001` }, who); invocations++;
        maxInvocationMs = Math.max(maxInvocationMs, a.rt.world.clock.now() - t1);
        expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);
        if (!['IN_PROGRESS', 'WAITING_QUOTA'].includes(r.data.status)) break;
      }
      const chunks = a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:').length;
      const bytes = a.rt.world.kvs.rawKeys('ft:gov:v1:').reduce((s, k) => s + Buffer.byteLength(JSON.stringify(a.rt.world.kvs.rawGet(k)), 'utf8'), 0);
      results[cls] = { fields: n, state: r.data.fieldsState, reason: r.data.fieldsReason, invocations, jiraPages: m.jira.calls - calls0, maxInvocationVirtualMs: maxInvocationMs, totalVirtualMs: a.rt.world.clock.now() - t0, kvsWrites: m.kvs.writes - w0, chunks, storedBytes: bytes, largestValueBytes: m.kvs.largestValueBytes, kvsRejected: m.kvs.rejected };
      expect(m.kvs.rejected).toBe(0);
      expect(maxInvocationMs).toBeLessThan(26_000);   // the per-invocation engineering target
      expect(r.data).toMatchObject({ status: 'CREATED', fieldsState: 'COMPLETE' });   // every size completes across invocations
    }, 300_000);
  }
  it('the committed artifact equals the fresh measurement; FT_WRITE_CAPACITY=1 rewrites it', () => {
    const fresh = JSON.parse(JSON.stringify(results));
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'MEASURED_IN_HARNESS', note: 'virtual time; FakeJira field latency is the project-page latency (ASSUMPTION); no hosted measurement', classes: fresh }, null, 1) + '\n'); return; }
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { classes: {} };
    expect(fresh).toEqual(stored.classes);
  });
});
