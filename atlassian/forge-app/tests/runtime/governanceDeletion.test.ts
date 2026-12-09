/** R68 B6: governance cells live in the declared `ftgov` entity; delete-all enumerates them through the by-family index and PROVES their removal; the manifest declares the entity. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { ALL_SECRET_KEYS } from '../../src/domain/enterprise/deletionCoverage';
import { createWorld, kvsModuleOf } from '../support/scale/index.mts';
import { withEntityQuery } from '../support/runtimeA/entityQuery.mts';
import { createForgeGovernanceStore } from '../../src/infra/enterprise/governanceStore';
import { buildEnterpriseRuntime, previewEnterprise, deleteEnterpriseStep } from '../../src/infra/enterprise/deletionWiring';
import { recordKey, lineageHeadKey, isGovernanceCellKey } from '../../src/domain/enterprise/storageKeys';

const K = recordKey('DECISION', `dec_${'1'.repeat(32)}`), A = recordKey('APPROVAL', `apr_${'2'.repeat(32)}`), H = lineageHeadKey('DECISION', `rvw_${'a'.repeat(32)}`), CH = lineageHeadKey('CAMPAIGN', `cmp_${'c'.repeat(32)}`);

describe('governance cells: ftgov entity, enumeration and delete-all', () => {
  it('the manifest declares ftgov (version, value, family; index by-family) and the scopes are unchanged', () => {
    const m: any = parse(readFileSync('manifest.yml', 'utf8'));
    const g = m.app.storage.entities.find((e: any) => e.name === 'ftgov');
    expect(Object.keys(g.attributes).sort()).toEqual(['family', 'value', 'version']);
    expect(g.indexes).toEqual([{ name: 'by-family', range: ['family'] }]);
    expect(m.app.storage.entities).toHaveLength(3);
    expect(m.permissions.scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app', 'report:personal-data']);
  });
  it('a cell written by the GovernanceStore is listed, read and deleted through the KvStore; campaign heads stay plain; deletion is PROVEN', async () => {
    const world = createWorld({ tenant: 'small', autoDrive: true });
    const m = kvsModuleOf(() => world.kvs) as any;
    const api = withEntityQuery(world.kvs);
    const store = createForgeGovernanceStore({ kvs: m.kvs, Filter: m.Filter, FilterConditions: m.FilterConditions });
    const rt = buildEnterpriseRuntime({ kvs: api, WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never);
    expect(await store.transact([{ key: K, expectVersion: null, value: '{"a":1}' }, { key: A, expectVersion: null, value: '{"b":1}' }, { key: H, expectVersion: null, value: '{"h":1}' }])).toEqual({ status: 'COMMITTED' });
    world.kvs.rawSet(CH, { h: 'plain' });
    expect([K, A, H].every(isGovernanceCellKey)).toBe(true); expect(isGovernanceCellKey(CH)).toBe(false);
    expect(world.kvs.entityRaw('ftgov', K)).toMatchObject({ version: 1, family: 'DECISION' });
    expect(await world.runAsync(() => rt.kv.get(K))).toMatchObject({ value: { a: 1 } });
    const listed = await world.runAsync(async () => { const out: string[] = []; for (const p of ['ft:gov:v1:dec:', 'ft:gov:v1:apr:', 'ft:gov:v1:head:']) { let c: string | null = null; do { const pg = await rt.kv.list(p, c, 50); out.push(...pg.keys); c = pg.nextCursor; } while (c); } return out.sort(); });
    expect(listed.value).toEqual([A, CH, H, K].sort());
    const done = await world.runAsync(async () => {
      const pv = await previewEnterprise(rt); if (!pv) throw new Error('no preview');
      let step = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 });
      for (let i = 0; i < 5 && !step.done; i++) step = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 });
      return step;
    });
    expect(done.value).toMatchObject({ done: true, proven: true, remaining: [] });
    expect(world.kvs.entityRaw('ftgov', K)).toBeUndefined(); expect(world.kvs.entityRaw('ftgov', H)).toBeUndefined(); expect(world.kvs.rawGet(CH)).toBeUndefined();
  }, 60000);
  it('ID-1 test-data deletion path: FULL delete-all removes actor links and the per-install secret, and the result is PROVEN', async () => {
    const world = createWorld({ tenant: 'small', autoDrive: true });
    const m = kvsModuleOf(() => world.kvs) as any;
    const deleted: string[] = []; const secrets = new Map<string, string>([['ft:gov:v1:actsec:1', 'a'.repeat(64)]]);
    const api = new Proxy(withEntityQuery(world.kvs), { get: (t, p) => (p === 'deleteSecret' ? async (k: string) => { deleted.push(k); secrets.delete(k); } : (t as any)[p]) });
    const rt = buildEnterpriseRuntime({ kvs: api, WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never);
    world.kvs.rawSet('ft:gov:v1:actlink:dec_' + 'a'.repeat(32), { recordId: 'dec_' + 'a'.repeat(32), actorRef: 'ap1_0123456789abcdef', nonce: 'c'.repeat(32) });
    const done = await world.runAsync(async () => { const pv = await previewEnterprise(rt); if (!pv) throw new Error('no preview'); let st = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 }); for (let i = 0; i < 5 && !st.done; i++) st = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 }); return st; });
    expect(done.value).toMatchObject({ done: true, proven: true });
    expect(world.kvs.rawKeys('ft:gov:v1:actlink:')).toEqual([]); expect(deleted).toEqual([...ALL_SECRET_KEYS]);   // R76: ALL derived secrets are deleted (actor secret, 64 keyed-reference and 16 receipt-signing generations; idempotent), not only the actor secret expect(secrets.size).toBe(0);
  }, 60000);
});
