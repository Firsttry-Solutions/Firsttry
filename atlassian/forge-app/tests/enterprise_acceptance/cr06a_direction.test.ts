/** R77 CR-06a: widened / narrowed direction is deterministic, documented for every entity, and recalls a seeded mutation set 100%. Harness proof only. */
import { describe, it, expect } from 'vitest';
import { DIRECTION_RULES, DIRECTION_NOT_EVALUATED, computeDrift, type DriftEntity } from '../../src/domain/enterprise/drift/driftEngine';
import { readFileSync } from 'node:fs';
import { buildComparableSubset, comparableSubsetHash, validateDescriptor } from '../../src/domain/enterprise/drift/comparableSubset';
import { COVERAGE_DATASETS } from '../../src/resolvers/coverage';

const ents = [...readFileSync('src/domain/enterprise/drift/driftEngine.ts', 'utf8').match(/export type DriftEntity =([^;]+);/)![1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]) as DriftEntity[];
const P = (id: string, key: string) => ({ id, key, name: key, projectTypeKey: 'software', style: 'classic', isPrivate: false });
const sub = (access: Array<{ projectId: string; browse?: any; administer?: any }>, groups = ['jira-administrators']) => { const r = buildComparableSubset({ inventory: [P('10', 'AAA')], access: access.map((a) => ({ projectId: a.projectId, browse: a.browse ?? {}, administer: a.administer ?? {} })), adminGroups: groups, totals: { accounts: 5, globalAdmins: 2, accountsByType: { atlassian: 5 } } } as never); if (!r.ok) throw new Error(JSON.stringify(r)); return r.value; };
const DS = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: '2026-12-05T10:00:00.000Z' }])) as any;
const desc = (s: any, id: string, at: string) => { const hash = comparableSubsetHash(s); const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, 'COMPLETE'])); const r = validateDescriptor({ ref: { snapshotId: id, contentHash: hash, hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: at, coverage: { legacy: false, overall: 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } }, commitState: 'COMMITTED', datasets: DS, subset: s, subsetHash: hash }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.value; };

describe('CR-06a direction rules', () => {
  it('every drift entity has exactly one documented rule with listed directions and no stray rule exists', () => {
    expect(Object.keys(DIRECTION_RULES).sort()).toEqual([...ents].sort());
    for (const k of ents) { expect(DIRECTION_RULES[k].rule.length).toBeGreaterThan(10); expect(DIRECTION_RULES[k].directions.length).toBeGreaterThan(0); }
    expect(DIRECTION_NOT_EVALUATED.join(' ')).toMatch(/not a risk score[\s\S]*who made it[\s\S]*hold no grants/);
  });
  it('seeded mutations are all detected with the documented direction (recall 100%), deterministically; an unchanged hash gives no items', () => {
    const before = sub([{ projectId: '10', browse: { groups: [{ name: 'devs', via: 'direct' }], roles: ['Admins'] }, administer: { anyone: false } }]);
    const after = sub([{ projectId: '10', browse: { anyone: true, groups: [{ name: 'devs', via: 'role:Developers' }, { name: 'everyone', via: 'direct' }], roles: [] }, administer: {} }], ['jira-administrators', 'new-admins']);
    const r = computeDrift(desc(before, 'a', '2026-12-05T10:00:00.000Z'), desc(after, 'b', '2026-12-06T10:00:00.000Z'));
    const got = r.items.map((i: any) => `${i.entity}:${i.change}:${i.direction}`).sort();
    for (const want of ['ANYONE_GRANT:ADDED:WIDENED', 'GROUP_GRANT:ADDED:WIDENED', 'GROUP_GRANT:REMOVED:NARROWED', 'ADMIN_GROUP:ADDED:WIDENED']) expect(got, want).toContain(want);
    for (const i of r.items as any[]) expect(DIRECTION_RULES[i.entity as DriftEntity].directions).toContain(i.direction);
    expect(JSON.stringify(computeDrift(desc(before, 'a', '2026-12-05T10:00:00.000Z'), desc(after, 'b', '2026-12-06T10:00:00.000Z')).items)).toBe(JSON.stringify(r.items));
    const same = computeDrift(desc(before, 'a', '2026-12-05T10:00:00.000Z'), desc(before, 'b', '2026-12-06T10:00:00.000Z')); expect(same.items).toEqual([]);
  });
});
