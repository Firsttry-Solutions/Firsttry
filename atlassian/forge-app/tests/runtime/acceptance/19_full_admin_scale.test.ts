/**
 * R68: administrator FULL collection at size (MEASURED_IN_HARNESS, virtual time). The administrator repeats ft_startCollectionJob_v1 with one client request id, waiting the reported quota time between calls.
 * Root cause found here: the administrator project-listing comparison was not resumable, so a quota wait inside it threw the progress away and the whole listing was read again every window (6,861
 * project/search calls for 3,000 projects, never finishing). It now keeps the ids read in scratch chunks. A FULL job of a large site is paced by the hourly point cap and needs days: such jobs keep
 * their checkpoint for 7 days and end PARTIAL (DEADLINE_EXCEEDED) honestly when that passes. Medium and large (9.5 s locally) run by default since R76f; xl (82 s locally) runs with FT_SCALE_FULL=1 and is recorded in the artifact.
 */
import { COLLECTION_POLICY } from '../../../src/domain/enterprise/collection/policy';
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';

const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_CAPACITY === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/full_admin_capacity.json');
const results: Record<string, unknown> = {};
async function measure(cls: 'medium' | 'large' | 'xl') {
  const a = makeAcceptance({ identity: 'ON', tenant: cls, sizeClass: cls });
  const t0 = a.rt.world.clock.now(); let calls = 0; let last: any;
  while (calls++ < 2000) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `full-${cls}-0001`, collectionKind: 'FULL' }, { accountId: 'SYN_admin' });
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 60_000);
  }
  const m = a.rt.world.meter.jira; const job = last.data.job;
  return { state: job.state, terminalReason: job.terminalReason, notAttempted: job.notAttempted, resolverCalls: calls, virtualHours: Math.round((a.rt.world.clock.now() - t0) / 360_000) / 10, jiraCalls: m.calls, jiraPoints: m.points,
    projectSearchCalls: m.byEndpoint['project/search']?.calls ?? 0, uiInvocationMaxMs: Math.max(0, ...a.rt.world.runner.history.filter((h: any) => h.kind === 'ui').map((h: any) => h.elapsedMs)),
    sealed: (job.progress as Array<{ dataset: string; status: string }>).filter((p) => p.status === 'SEALED').map((p) => p.dataset).sort(), chunkKeysStored: a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:').length,
    byEndpoint: Object.fromEntries(Object.entries(m.byEndpoint as Record<string, { calls: number; points: number }>).map(([k, v]) => [k, { calls: v.calls, points: v.points }]).sort((x: any, y: any) => y[1].points - x[1].points)),
    unfinished: (job.progress as Array<{ dataset: string; status: string; failureCode?: string | null }>).filter((p) => p.status !== 'SEALED').map((p) => `${p.dataset}:${p.status}:${p.failureCode ?? ''}`).sort() };
}
describe('administrator FULL collection at size', () => {
  for (const cls of ['medium', 'large', 'xl'] as const) {
    ((cls !== 'xl' || FULL) ? it : it.skip)(`${cls}: every invocation stays under 26 s; the job completes or ends PARTIAL honestly; the project listing is read once per window of work, not once per window of waiting`, async () => {
      const r = await measure(cls); results[cls] = r;
      expect(r.uiInvocationMaxMs).toBeLessThan(26_000);
      // Always COMMITTED as PARTIAL_COMMITTED or COMPLETE: an unfinished dataset at the deadline reserve is closed FAILED(DEADLINE_RESERVE) and the sealed ones are committed (never COMPLETE, never lost).
      expect(r.state).toBe('COMMITTED'); expect(['COMPLETE', 'PARTIAL_COMMITTED']).toContain(r.terminalReason);
      expect(r.byEndpoint['project/{key}/role'], 'the role list call is not needed').toBeUndefined();
      // PARTIAL_COMMITTED is NAMED: the plan itself records that the administrator-group lookup is not in the runtime (globalAdminGroups, GROUP_LOOKUP_NOT_IN_RUNTIME, true at 89d1026a too); a job with a not-attempted dataset can never be COMPLETE.
      expect(r.notAttempted).toEqual([{ kind: 'globalAdminGroups', reason: 'GROUP_LOOKUP_NOT_IN_RUNTIME' }]);
      if (r.unfinished.length === 0) expect(r.terminalReason, 'every attempted dataset sealed, so the only reason left for PARTIAL is the named not-attempted dataset').toBe('PARTIAL_COMMITTED');
      expect(r.virtualHours, 'inside the fixed longest total time of an administrator FULL job').toBeLessThan(COLLECTION_POLICY.fullMaxTotalMs / 3_600_000);
      if (cls === 'xl') { expect(r.unfinished).toEqual([]); expect(r.terminalReason).toBe('PARTIAL_COMMITTED'); expect(r.sealed).toEqual(['accounts', 'permissionSchemes', 'projectRoles', 'projectSchemeMapping', 'projects']); }   // SIMULATION: since six-at-a-time project reads and the rolling 24 h no-progress deadline every dataset is sealed (before: projectRoles closed FAILED(DEADLINE_RESERVE)); the run is still PARTIAL_COMMITTED, never COMPLETE, and its cause is not re-derived here
      const projects = { medium: 300, large: 3000, xl: 10000 }[cls];
      expect(r.projectSearchCalls, 'the administrator listing is resumable: roughly two passes over the projects (app and administrator), not one per quota window').toBeLessThan((projects / 100) * 4 + 20);
    }, 900_000);
  }
  it('the committed artifact equals the fresh measurement (medium always; large and xl with FT_SCALE_FULL=1); FT_WRITE_CAPACITY=1 rewrites it', () => {
    const fresh = JSON.parse(JSON.stringify(results));
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { classes: {} };
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'MEASURED_IN_HARNESS', note: 'virtual time; hourly point cap 3,000 for large and xl (ASSUMPTION, policy.ts); no hosted measurement', classes: { ...stored.classes, ...fresh } }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], `class ${c}`).toEqual(stored.classes[c]);
  });
});
