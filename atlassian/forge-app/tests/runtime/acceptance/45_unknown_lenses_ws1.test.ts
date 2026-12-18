/**
 * R77 WS1 XP07 / F06: the membership and nested-group lenses stay UNKNOWN. Through the REAL registry over a synthetic tenant: a group query answers what the group can REACH (stored grants), never who is in it;
 * no person identifier, no membership list, no nested resolution appears in any answer, display or export; the not-evaluated list names membership and nested groups in every state (also NOT_AVAILABLE);
 * a group that holds nothing in the evidence is an empty list that says it is not an all-clear. Label: LOCALLY_REACHABLE (simulated, no hosted proof).
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { NOT_EVALUATED } from '../../../src/domain/enterprise/access/accessIntelligence';

const who = { accountId: 'SYN_admin' };
const spec = () => customSpec('small', { name: 'unk1', users: 40, projects: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }
const layers = (d: any) => (d.notEvaluated as Array<{ layer: string }>).map((x) => x.layer);
const NO_PEOPLE = /SYN_|accountId|"email|@[a-z]+\.[a-z]|ap1_|"members"|"memberList"/i;

describe('membership and nested-group lenses are UNKNOWN unless data is present', () => {
  it('the declared not-evaluated list names group membership, nested groups and application role membership', () => {
    const l = NOT_EVALUATED.map((x) => x.layer); for (const must of ['Group membership', 'Nested groups', 'Application role membership', 'Individual users']) expect(l).toContain(must);
    expect(NOT_EVALUATED.find((x) => x.layer === 'Nested groups')!.reason).toMatch(/not resolved/);
  });
  it('NOT_AVAILABLE before a collection still discloses the unevaluated layers; after one, a GROUP lens states "Who is in these groups" as UNKNOWN and carries no member data', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec() as never });
    const none = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUP', group: 'jira-developers' }, who)).data; expect(none.status).toBe('NOT_AVAILABLE'); expect(layers(none)).toEqual(expect.arrayContaining(['Group membership', 'Nested groups']));
    await full(a, 'unk-collect-0001');
    const proj = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'P000' }, who)).data; const grp = proj.rows.find((r: any) => r.holderKind === 'GROUP_DIRECT')?.holder as string | undefined; expect(grp).toBeDefined();
    const g = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUP', group: grp }, who)).data;
    expect(g.status).toBe('EVALUATED'); expect(layers(g)).toEqual(expect.arrayContaining(['Group membership', 'Nested groups', 'Individual users']));
    const text = JSON.stringify(g.display); expect(text).toMatch(/Who is in these groups/); const row = g.display.sections.flatMap((s: any) => s.rows).find((r: any) => /Who is in these groups/.test(r.label ?? r.title ?? JSON.stringify(r)));
    expect(JSON.stringify(row)).toMatch(/UNKNOWN/); expect(JSON.stringify(row)).toMatch(/not stored/);
    expect(Object.keys(g)).not.toContain('members'); expect(JSON.stringify(g)).not.toMatch(NO_PEOPLE); expect(text).not.toMatch(NO_PEOPLE);
    // a group the evidence does not mention: empty, stated as not an all-clear, never "nobody has access"
    const none2 = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUP', group: 'no-such-group-zz' }, who)).data; expect(none2.rows).toEqual([]); expect(JSON.stringify(none2.display)).toMatch(/not an all-clear/i);
    // a nested-group name is never expanded: asking for two groups returns the union of their DIRECT grants only
    const two = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: [grp, 'no-such-group-zz'] }, who)).data; expect(two.rows.every((r: any) => r.holderKind !== 'GROUP_NESTED' && !/NESTED/.test(r.holderKind))).toBe(true); expect(JSON.stringify(two)).not.toMatch(NO_PEOPLE);
    const exp = (await a.call('ft_exportAccessIntelligence_v1', { view: 'ACCESS', lens: 'GROUP', group: grp }, who)).data; expect(JSON.stringify(exp.document)).not.toMatch(NO_PEOPLE); expect(JSON.stringify(exp.document)).toMatch(/Nested groups/);
    expect(a.errors).toEqual([]);
  }, 200000);
});
