/** R77 EFFCOV-DEEPER: pure interpretation of the groups-of-a-person read, the person/grant join and the security-level read. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { interpretGroups, interpretLevels, personAccessOf, personRef, ACCOUNT_ID, MAX_PERSON_PROJECT_ROWS, MAX_LEVEL_NAMES } from '../../../../src/domain/enterprise/access/personAccess';
import { personAccessDisplay, issueSecurityDisplay } from '../../../../src/domain/enterprise/access/deepAccessDisplay';
import type { PermissionAccess, ProjectAccess } from '../../../../src/domain/enterprise/grantAnalysis';

const perm = (o: Partial<PermissionAccess> = {}): PermissionAccess => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o });
const proj = (key: string, browse: Partial<PermissionAccess>, administer: Partial<PermissionAccess> = {}): ProjectAccess => ({ key, name: `Project ${key}`, style: 'classic', schemeId: '1', schemeName: 'S1', browse: perm(browse), administer: perm(administer) });
const hdr = { get: () => null };

describe('interpretGroups', () => {
  it('200 with the documented shape is COMPLETE, sorted and de-duplicated', () => {
    expect(interpretGroups(200, [{ name: 'b' }, { name: 'a' }, { name: 'a' }], null)).toEqual({ state: 'COMPLETE', groups: ['a', 'b'] });
  });
  it('an empty list is COMPLETE with zero groups (the person is in no group), not UNREADABLE', () => { expect(interpretGroups(200, [], null)).toEqual({ state: 'COMPLETE', groups: [] }); });
  it('NEGATIVE CONTROLS: every other status or shape is an explicit non-COMPLETE state, never an empty group list', () => {
    expect(interpretGroups(403, [], null).state).toBe('NOT_PERMITTED'); expect(interpretGroups(401, null, null).state).toBe('NOT_PERMITTED');
    expect(interpretGroups(404, {}, null).state).toBe('PERSON_NOT_FOUND');
    expect(interpretGroups(429, null, '7')).toEqual({ state: 'RATE_LIMITED', retryAfterSeconds: 7 }); expect(interpretGroups(429, null, 'x')).toEqual({ state: 'RATE_LIMITED' });
    for (const [s, b] of [[500, []], [200, {}], [200, null], [200, [{ name: 5 }]], [200, [{}]], [200, ['x']], [200, [{ name: '' }]], [200, Array.from({ length: 501 }, (_, i) => ({ name: `g${i}` }))]] as Array<[number, unknown]>) expect(interpretGroups(s, b, null).state, JSON.stringify(b).slice(0, 30)).toBe('UNREADABLE');
  });
});

describe('personAccessOf', () => {
  const projects = [
    proj('AAA', { groups: [{ name: 'devs', via: 'direct' }] }, { groups: [{ name: 'admins', via: 'direct' }] }),
    proj('BBB', { anyLoggedIn: true }),
    proj('CCC', { groups: [{ name: 'ops', via: 'role:Users' }], directUserGrants: 2 }),
    proj('DDD', { groups: [{ name: 'other', via: 'direct' }] }),
    proj('EEE', { roles: ['Developers'], roleUserActors: 3, applicationRoles: ['jira-software'] }),
    proj('FFF', { anyone: true }),
  ];
  const r = personAccessOf('SYN_person_1', ['devs', 'ops'], projects, null, true);
  const get = (k: string, p: string) => r.rows.find((x) => x.projectKey === k && x.permission === p)!;
  it('GRANTED only through a grant path that names a group of the person, anyone or any logged-in user, and the path is named', () => {
    expect(get('AAA', 'BROWSE_PROJECTS').verdict).toBe('GRANTED'); expect(get('AAA', 'BROWSE_PROJECTS').via.join()).toMatch(/directly to group "devs"/);
    expect(get('CCC', 'BROWSE_PROJECTS').verdict).toBe('GRANTED'); expect(get('CCC', 'BROWSE_PROJECTS').via.join()).toMatch(/project role "Users"; group "ops"/);
    expect(get('BBB', 'BROWSE_PROJECTS').verdict).toBe('GRANTED'); expect(get('FFF', 'BROWSE_PROJECTS').verdict).toBe('GRANTED');
  });
  it('a group the person is NOT in grants nothing; NOT_ESTABLISHED for classes whose members are not stored; NO_GRANT_FOUND otherwise (never worded as no access)', () => {
    expect(get('AAA', 'ADMINISTER_PROJECTS').verdict).toBe('NO_GRANT_FOUND');   // "admins" is not one of the person's groups
    expect(get('DDD', 'BROWSE_PROJECTS').verdict).toBe('NO_GRANT_FOUND');
    expect(get('EEE', 'BROWSE_PROJECTS').verdict).toBe('NOT_ESTABLISHED'); expect(get('EEE', 'BROWSE_PROJECTS').undetermined.length).toBeGreaterThan(0);
    expect(personAccessOf('SYN_x', [], [proj('CCC', { groups: [{ name: 'ops', via: 'direct' }], directUserGrants: 2 })], null, true).rows[0].verdict).toBe('NOT_ESTABLISHED');
    expect(JSON.stringify(r)).not.toMatch(/no access"/i);
  });
  it('a GRANTED row beats an undetermined one on the same permission, and the summary counts add up', () => {
    expect(get('CCC', 'BROWSE_PROJECTS').verdict).toBe('GRANTED');
    expect(r.summary.granted + r.summary.notEstablished + r.summary.noGrantFound).toBe(r.rowsTotal); expect(r.rowsTotal).toBe(12);
  });
  it('the project filter narrows to one project; the person reference is a short hash, the account identifier is not in the result', () => {
    const one = personAccessOf('SYN_person_1', ['devs'], projects, 'AAA', true); expect(one.rows.map((x) => x.projectKey)).toEqual(['AAA', 'AAA']);
    expect(JSON.stringify(r)).not.toContain('SYN_person_1'); expect(r.personRef).toBe(personRef('SYN_person_1')); expect(r.personRef).toMatch(/^[0-9a-f]{10}$/);
  });
  it('an incomplete collection yields PARTIAL, never EVALUATED; output is bounded', () => {
    expect(personAccessOf('a', [], projects, null, false).status).toBe('PARTIAL');
    const many = Array.from({ length: 400 }, (_, i) => proj(`P${String(i).padStart(3, '0')}`, { anyone: true }));
    const big = personAccessOf('a', [], many, null, true); expect(big.rows.length).toBe(MAX_PERSON_PROJECT_ROWS); expect(big.truncated).toBe(true); expect(big.rowsTotal).toBe(800);
  });
  it('account identifier syntax: bounded, no path characters', () => {
    for (const ok of ['5b10ac8d82e05b22cc7d4ef5', '712020:abc-def_1']) expect(ACCOUNT_ID.test(ok)).toBe(true);
    for (const no of ['', 'a/b', 'a b', 'a?b=1', '../x', 'a'.repeat(129), 'a&b']) expect(ACCOUNT_ID.test(no), no).toBe(false);
  });
});

describe('interpretLevels', () => {
  it('visible levels are listed (bounded, sorted); an empty list is NONE_VISIBLE, never "no scheme"', () => {
    const o = interpretLevels('AAA', 200, { levels: [{ name: 'z' }, { name: 'a' }] }); expect(o).toEqual({ projectKey: 'AAA', state: 'LEVELS_VISIBLE', levelCount: 2, levelNames: ['a', 'z'] });
    expect(interpretLevels('AAA', 200, { levels: Array.from({ length: 30 }, (_, i) => ({ name: `n${i}` })) })).toMatchObject({ levelCount: 30 }); expect((interpretLevels('A', 200, { levels: Array.from({ length: 30 }, (_, i) => ({ name: `n${i}` })) }) as any).levelNames.length).toBe(MAX_LEVEL_NAMES);
    expect(interpretLevels('AAA', 200, { levels: [] }).state).toBe('NONE_VISIBLE');
  });
  it('NEGATIVE CONTROLS: refusals, absence, rate limit and malformed bodies are distinct non-empty states', () => {
    expect(interpretLevels('A', 403, {}).state).toBe('NOT_PERMITTED'); expect(interpretLevels('A', 404, {}).state).toBe('PROJECT_NOT_VISIBLE'); expect(interpretLevels('A', 429, {}).state).toBe('NOT_READ_RATE_LIMITED');
    for (const b of [null, {}, { levels: 'x' }, { levels: [{ id: 1 }] }, []]) expect(interpretLevels('A', 200, b).state).toBe('UNREADABLE'); expect(interpretLevels('A', 500, { levels: [] }).state).toBe('UNREADABLE');
  });
});

describe('displays', () => {
  it('person display: every row has a state word, GRANTED is OBSERVED, others UNKNOWN; limits and the nested-groups disclosure are always present; a refusal is NOT_AVAILABLE, not a result', () => {
    const r: any = { ...personAccessOf('SYN_p', ['devs'], [proj('AAA', { groups: [{ name: 'devs', via: 'direct' }] })], null, true), evidence: { runId: 'run_abcdefghijkl', collectedAtUtc: '2026-12-01T00:00:00.000Z', projectsNotEvaluated: 0 } };
    const d = personAccessDisplay(r); const rows = d.sections.flatMap((s) => s.rows); expect(rows.every((x) => ['OBSERVED', 'ATTENTION', 'UNKNOWN', 'NOT_AVAILABLE', 'PARTIAL', 'NOT_PERMITTED'].includes(x.state))).toBe(true);
    expect(rows.find((x) => /AAA: Browse: granted/.test(x.label))?.state).toBe('OBSERVED'); expect(JSON.stringify(d)).toMatch(/Nested groups/); expect(d.sections[0].rows[2].detail).toContain('never "no access"'); expect(JSON.stringify(d)).not.toContain('SYN_p');
    for (const status of ['GROUPS_NOT_PERMITTED', 'GROUPS_PERSON_NOT_FOUND', 'GROUPS_RATE_LIMITED', 'GROUPS_UNREADABLE', 'NOT_AVAILABLE', 'PROJECT_NOT_EVALUATED']) { const x = personAccessDisplay({ status, reason: 'R' }); expect(x.sections[0].rows[0].state).toBe('NOT_AVAILABLE'); }
  });
  it('security display: levels are ATTENTION with the hidden-issues warning, none visible never claims none exist, members are stated as not read', () => {
    const r: any = { status: 'PARTIAL', evidence: { runId: 'run_abcdefghijkl', collectedAtUtc: 'x' }, projectsKnown: 3, nextOffset: 25, retryAfterSeconds: null, summary: { withLevels: 1, noneVisible: 1, notRead: 1 },
      outcomes: [interpretLevels('AAA', 200, { levels: [{ name: 'Internal' }] }), interpretLevels('BBB', 200, { levels: [] }), interpretLevels('CCC', 429, {})] };
    const d = issueSecurityDisplay(r); const rows = d.sections[1].rows;
    expect(rows[0].state).toBe('ATTENTION'); expect(rows[0].detail).toMatch(/may be hidden from people who hold project access/); expect(rows[1].detail).toMatch(/does not prove/); expect(rows[2].state).toBe('PARTIAL');
    expect(JSON.stringify(d)).toMatch(/Who is in each security level is NOT read/);
  });
});
