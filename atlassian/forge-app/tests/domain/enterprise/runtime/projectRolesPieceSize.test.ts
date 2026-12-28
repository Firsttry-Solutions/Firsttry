/** A batch of project roles (300 projects, 10 groups each, 200-letter names) is split into pieces below the chunk budget by UTF-8 bytes; one project too large for a piece carries the named error PROJECT_RECORD_TOO_LARGE. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { CHUNK_BYTE_BUDGET } from '../../../../src/domain/enterprise/shardedEvidence';

const who = { accountId: 'SYN_admin' };
const NAME = 'é'.repeat(200);   // 200 letters, 2 UTF-8 bytes each: 400 bytes per name
async function run(oneHuge: boolean) {
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('large', { name: 'pr-large', users: 60, projects: 300, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any), sizeClass: 'large' } as never);
  const jira = a.rt.world.jira as any; const orig = jira.asUser.bind(jira); let hugeKey: string | null = null;
  jira.asUser = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); const m = String(route).match(/project\/([^/]+)\/role\/\d+/);
    if (!m || res.status !== 200) return res;
    if (hugeKey === null) hugeKey = m[1];
    const body = await res.json(); const huge = oneHuge && m[1] === hugeKey;
    body.actors = Array.from({ length: huge ? 70 : 10 }, (_, i) => ({ type: 'atlassian-group-role-actor', displayName: `${NAME}${i}`, actorGroup: { displayName: huge ? 'é'.repeat(4000) + i : NAME + i } }));
    return { ...res, json: async () => body, text: async () => JSON.stringify(body) };
  } }; };
  let last: any;
  for (let i = 0; i < 600; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'pr-admin-0001', collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  const job: any = await a.rt.store.getJob(last.data.job.jobId);
  const ds = job.checkpoint.datasets.projectRoles;
  const kv = a.rt.kv; const sizes: number[] = []; const items: any[] = []; let cursor: string | null = null;
  do { const p: any = await kv.list('ft:gov:v1:chunk:', cursor, 100); for (const k of p.keys) { const v: any = await kv.get(k); const txt = JSON.stringify(v); if (/projectRoles|roles/.test(txt.slice(0, 400)) || (v && v.items && v.items[0] && 'roles' in v.items[0])) { sizes.push(Buffer.byteLength(txt, 'utf8')); items.push(...v.items); } } cursor = p.nextCursor; } while (cursor);
  return { job, ds, sizes, items };
}
describe('project roles are written in pieces below the chunk budget', () => {
  it('300 projects, 10 groups, 200-letter names: every piece is below the budget, nothing is lost, the dataset is sealed with all 300 projects', async () => {
    const r = await run(false);
    expect(r.ds.status).toBe('SEALED'); expect(r.ds.recordsCollected).toBe(300); expect(r.ds.chunksWritten).toBeGreaterThan(1);
    expect(r.sizes.length).toBeGreaterThan(1); for (const n of r.sizes) expect(n).toBeLessThan(CHUNK_BYTE_BUDGET);
    expect(r.items.filter((i) => i.roles && i.roles.length > 0).length).toBeGreaterThan(0); expect(r.items.some((i) => i.error === 'PROJECT_RECORD_TOO_LARGE')).toBe(false);
  }, 300_000);
  it('one project too large for a piece is recorded with the named reason PROJECT_RECORD_TOO_LARGE; the others are kept and the dataset is not COMPLETE', async () => {
    const r = await run(true);
    expect(r.ds.status).toBe('SEALED'); const big = r.items.filter((i) => i.error === 'PROJECT_RECORD_TOO_LARGE');
    expect(big.length).toBe(1); expect(big[0].roles).toEqual([]);
    expect(r.items.filter((i) => i.roles && i.roles.length > 0).length).toBeGreaterThan(100);
    for (const n of r.sizes) expect(n).toBeLessThan(CHUNK_BYTE_BUDGET); expect(r.ds.coverageState).not.toBe('COMPLETE');
  }, 300_000);
});
