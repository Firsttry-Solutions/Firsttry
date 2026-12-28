/**
 * `latestRun` names every NEWER committed run it passed over, and every screen or reader that uses its answer shows that. A reader that quietly uses an older run presents it as the latest.
 * The newest run's projects piece is altered after collection (valid shape, other content): the older, intact run is the one that is read, and the answer says which newer run was passed over and why.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { chunkKeyAddr, manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { deriveDatasetId } from '../../../../src/domain/enterprise/shardedEvidence';
import { effectiveAccessReview, deepRun, dependencyIntel, accountSectionAndGroups } from '../../../../src/infra/enterprise/inventoryService';
import { effectiveAccess } from '../../../../src/infra/enterprise/accessIntelService';
import { collectObservation } from '../../../../src/infra/enterprise/opintelRecert';
import { personAccess } from '../../../../src/infra/enterprise/deepAccessService';

const who = { accountId: 'SYN_admin' };
async function collected(name: string) {
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name, users: 60, projects: 12, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `${name}-0001`, collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined; await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  return { a, jobId: last.data.job.jobId as string };
}
async function twoRunsNewestDamaged(name: string) {
  const { a, jobId: older } = await collected(name);
  await a.rt.world.advance(25 * 3_600_000);
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `${name}-0002`, collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined; await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  const newer = last.data.job.jobId as string; expect(newer).not.toBe(older);
  const kv = a.rt.kv; const man: any = await kv.get(manifestKey(deriveDatasetId(newer, 'projects')));
  const key = chunkKeyAddr(deriveDatasetId(newer, 'projects'), 0, man.chunks[0].sha256.slice(0, 8)); const orig: any = await kv.get(key);
  await kv.set(key, { ...orig, items: orig.items.map((x: any, i: number) => (i === 0 ? { ...x, name: 'ALTERED' } : x)) });
  return { a, kv, older, newer };
}
describe('a reader that used an older run says which newer run it passed over', () => {
  it('every surface that uses latestRun carries newerRunsSkipped', async () => {
    const { a, kv, older, newer } = await twoRunsNewestDamaged('d53');
    const skipped = [{ runId: newer, reason: 'INTEGRITY:HASH_MISMATCH' }];
    const review: any = await effectiveAccessReview(kv); expect(review.evidence.runId).toBe(older); expect(review.evidence.newerRunsSkipped, 'review').toEqual(skipped);
    const deep: any = await deepRun(kv); expect(deep.runId).toBe(older); expect(deep.newerRunsSkipped, 'deepRun').toEqual(skipped);
    const dep: any = await dependencyIntel(kv, null); expect(dep.evidence.newerRunsSkipped, 'dependency intel').toEqual(skipped);
    const acc: any = await accountSectionAndGroups(kv); expect(acc.runId).toBe(older); expect(acc.newerRunsSkipped, 'accounts').toEqual(skipped);
    const eff: any = await effectiveAccess(kv, { lens: 'PROJECT', key: 'ANY' } as any, null); expect(eff.evidence.runId).toBe(older); expect(eff.evidence.newerRunsSkipped, 'effective access').toEqual(skipped);
    const obs: any = await collectObservation(kv, new Date(a.rt.world.clock.now()).toISOString()); expect(obs.status).toBe('OBSERVED'); expect(obs.observation.runId).toBe(older); expect(obs.newerRunsSkipped, 'recertification observation').toEqual(skipped);
    const port = { get: async () => ({ status: 200, headers: { get: () => null }, json: async () => [], text: async () => '[]' }) } as any;
    const pa: any = await personAccess(kv, port, 'SYN_u1', null); expect(pa.evidence?.runId ?? pa.runId).toBe(older); expect((pa.evidence ?? pa).newerRunsSkipped, 'person access').toEqual(skipped);
  }, 600_000);
  it('with no newer run passed over the field is an empty list, never absent', async () => {
    const { a } = await collected('d53none'); const kv = a.rt.kv;
    const review: any = await effectiveAccessReview(kv); expect(review.evidence.newerRunsSkipped).toEqual([]);
    const acc: any = await accountSectionAndGroups(kv); expect(acc.newerRunsSkipped).toEqual([]);
  }, 300_000);
});
