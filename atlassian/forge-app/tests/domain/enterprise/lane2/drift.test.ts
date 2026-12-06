/**
 * Lane 2 / (7) drift detection over two COMMITTED, COMPARABLE evidence descriptors: ADDED / REMOVED / CHANGED with direction, plus the non-claim categories
 * LOST_VISIBILITY, INCOMPLETE_EVIDENCE and UNSUPPORTED_COMPARISON. Project identity is the Jira project ID. MISSING DATA IS NEVER A REMOVAL.
 */
import { describe, it, expect } from 'vitest';
import {
  computeDrift, makesDriftClaim, MAX_DRIFT_ITEMS, COUNTS_ONLY_LIMITATION, DRIFT_LIMITATIONS, type DriftItem, type DriftResult,
} from '../../../../src/domain/enterprise/drift/driftEngine';
import {
  buildComparableSubset, buildDescriptor, comparableSubsetHash, normalizePermission, validateComparableSubset, validateDescriptor, SUBSET_SCHEMA_VERSION,
  type ComparableSubset, type CommittedEvidenceDescriptor, type PermissionFacts,
} from '../../../../src/domain/enterprise/drift/comparableSubset';
import { isEvidencePairComparable } from '../../../../src/domain/enterprise/evidenceRef';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { rngFor } from '../../../support/scale/index.mts';

type Proj = { id: string; key: string; name?: string; style?: string; isPrivate?: boolean; schemeId?: string };
type Acc = { projectId: string; browse?: Partial<PermissionFacts>; administer?: Partial<PermissionFacts> };
const P = (id: string, key: string, over: Partial<Proj> = {}): Proj => ({ id, key, name: `Project ${key}`, style: 'classic', isPrivate: false, schemeId: '1', ...over });

function subset(projects: Proj[], access: Acc[] | 'ALL' = 'ALL', over: { adminGroups?: string[]; accounts?: number | null; globalAdmins?: number | null; byType?: Record<string, number> } = {}): ComparableSubset {
  const acc = access === 'ALL' ? projects.map(p => ({ projectId: p.id })) : access;
  const r = buildComparableSubset({
    inventory: projects, access: acc.map(a => ({ projectId: a.projectId, browse: a.browse ?? {}, administer: a.administer ?? {} })), adminGroups: over.adminGroups ?? ['jira-administrators'],
    totals: { accounts: over.accounts === undefined ? 100 : over.accounts, globalAdmins: over.globalAdmins === undefined ? 3 : over.globalAdmins, accountsByType: over.byType ?? { atlassian: 90, customer: 8, app: 2 } },
  });
  if (!r.ok) throw new Error(`subset fixture: ${(r.errors ?? []).join()}`);
  return r.value;
}
const ALL_COMPLETE = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: '2026-12-05T10:00:00.000Z' }])) as any;

interface DOpts { id?: string; at?: string; context?: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; datasets?: any; refCoverage?: any; schema?: string; hashKind?: 'CONTENT_HASH' | 'CANONICAL_HASH'; legacy?: boolean; historyTruncated?: boolean; identityPresent?: boolean }
function desc(sub: ComparableSubset, o: DOpts = {}): CommittedEvidenceDescriptor {
  const datasets = o.datasets ?? ALL_COMPLETE;
  const states = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, datasets[d].state]));
  const overall = COVERAGE_DATASETS.map(d => states[d]).reduce((w: string, s: string) => (['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'].indexOf(s) > ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'].indexOf(w) ? s : w), 'COMPLETE');
  const hash = comparableSubsetHash(sub);
  const ref: any = {
    snapshotId: o.id ?? 'snap-1', contentHash: o.hashKind === 'CANONICAL_HASH' ? '0'.repeat(64) : hash, hashKind: o.hashKind ?? 'CONTENT_HASH', evidenceSchemaVersion: o.schema ?? 'ecl.snapshot@2',
    collectionContext: o.context ?? 'ADMIN_INITIATED', collectedAtUtc: o.at ?? '2026-12-05T10:00:00.000Z',
    coverage: o.refCoverage ?? { legacy: o.legacy === true, overall, datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: o.historyTruncated === true, projectIdentityPresent: o.identityPresent !== false },
  };
  const r = validateDescriptor({ ref, commitState: 'COMMITTED', datasets, subset: sub, subsetHash: hash });
  if (!r.ok) throw new Error(`descriptor fixture: ${(r.errors ?? []).join()}`);
  return r.value;
}
const older = (s: ComparableSubset, o: DOpts = {}) => desc(s, { id: 'snap-old', at: '2026-12-05T10:00:00.000Z', ...o });
const newer = (s: ComparableSubset, o: DOpts = {}) => desc(s, { id: 'snap-new', at: '2026-12-06T10:00:00.000Z', ...o });
const items = (r: DriftResult, entity?: string): DriftItem[] => r.items.filter(i => !entity || i.entity === entity) as DriftItem[];
const codes = (r: DriftResult) => r.notices.map(n => `${n.category}:${n.code}${n.dataset ? ':' + n.dataset : ''}`);

describe('comparable subset: hash, identity, privacy', () => {
  it('two collections of identical Jira content give an EQUAL subset hash (no timestamps, run ids or collection metadata); any content change changes it', () => {
    const a = subset([P('10', 'AAA'), P('11', 'BBB')]), b = subset([P('11', 'BBB'), P('10', 'AAA')]);
    expect(comparableSubsetHash(a)).toBe(comparableSubsetHash(b));
    expect(comparableSubsetHash(subset([P('10', 'AAA'), P('11', 'BBB', { name: 'renamed' })]))).not.toBe(comparableSubsetHash(a));
    expect(comparableSubsetHash(subset([P('10', 'AAA'), P('11', 'BBB')], 'ALL', { accounts: 101 }))).not.toBe(comparableSubsetHash(a));
  });
  it('a project without a Jira ID is counted as unidentified and left out (a key is never promoted to an identity); duplicate IDs make the subset unbuildable; permission lists are normalised', () => {
    const r = buildComparableSubset({ inventory: [P('10', 'AAA'), { key: 'NOID' } as any, { id: '', key: 'EMPTY' } as any], access: [], adminGroups: [], totals: { accounts: 1, globalAdmins: 0, accountsByType: {} } });
    expect(r.ok).toBe(true);
    expect(r.unidentified).toBe(2);
    expect(r.value?.projects.map(p => p.projectId)).toEqual(['10']);
    expect(buildComparableSubset({ inventory: [P('10', 'A'), P('10', 'B')], access: [], adminGroups: [], totals: { accounts: 0, globalAdmins: 0, accountsByType: {} } }).errors).toContain('SUBSET_DUPLICATE_PROJECT_ID');
    const n = normalizePermission({ groups: [{ name: 'b', via: 'direct' }, { name: 'a', via: 'direct' }, { name: 'a', via: 'direct' }], roles: ['z', 'a', 'a'], applicationRoles: [], directUserGrants: 2 });
    expect(n.groups.map(g => g.name)).toEqual(['a', 'b']);
    expect(n.roles).toEqual(['a', 'z']);
  });
  it('never carries an identifier: a group or role name shaped like an e-mail address or an account id is refused', () => {
    expect(buildComparableSubset({ inventory: [P('10', 'A')], access: [{ projectId: '10', browse: { groups: [{ name: 'someone@example.com', via: 'direct' }] }, administer: {} }], adminGroups: [], totals: { accounts: 0, globalAdmins: 0, accountsByType: {} } }).errors).toContain('SUBSET_CONTAINS_IDENTIFIER');
    expect(buildComparableSubset({ inventory: [P('10', 'A')], access: [], adminGroups: ['5b10ac8d82e05b22cc7d4ef5'], totals: { accounts: 0, globalAdmins: 0, accountsByType: {} } }).errors).toContain('SUBSET_CONTAINS_IDENTIFIER');
  });
  it('rejects malformed, unsorted, unknown-field and cross-referencing subsets and descriptors', () => {
    const s = subset([P('10', 'A'), P('11', 'B')]);
    expect(validateComparableSubset({ ...s, extra: 1 }).ok).toBe(false);
    expect(validateComparableSubset({ ...s, projects: [...s.projects].reverse() }).errors).toContain('SUBSET_PROJECTS_NOT_SORTED');
    expect(validateComparableSubset({ ...s, projectAccess: [{ ...s.projectAccess[0], projectId: '99' }] }).errors).toContain('SUBSET_ACCESS_FOR_UNLISTED_PROJECT');
    expect(validateComparableSubset({ ...s, projects: [{ ...s.projects[0], projectId: 'KEY-1' }] }).ok).toBe(false);
    expect(validateComparableSubset(null).errors).toContain('SUBSET_INVALID_SHAPE');
    const d = older(s);
    expect(validateDescriptor({ ...d, commitState: 'DRAFT' }).errors).toContain('DESCRIPTOR_NOT_COMMITTED');
    expect(validateDescriptor({ ...d, subsetHash: 'f'.repeat(64) }).errors).toContain('SUBSET_HASH_MISMATCH');
    expect(validateDescriptor({ ...d, extra: 1 }).ok).toBe(false);
    const { subset: _s, ...truncated } = d as any;
    expect(validateDescriptor(truncated).ok).toBe(false);
    expect(validateDescriptor({ ...d, datasets: { ...d.datasets, accounts: undefined } }).ok).toBe(false);
    expect(buildDescriptor({ ref: d.ref, datasets: d.datasets, subset: { ...s, extra: 1 } as any }).ok).toBe(false);
    expect(s.schemaVersion).toBe(SUBSET_SCHEMA_VERSION);
  });
});

describe('a comparable pair: ADDED / REMOVED / CHANGED with direction', () => {
  it('identical content: COMPARED with no items (a real "no change"), equal hashes, deterministic driftHash', () => {
    const r = computeDrift(older(subset([P('10', 'AAA')])), newer(subset([P('10', 'AAA')])));
    expect(r).toMatchObject({ status: 'COMPARED', items: [], itemsTruncated: false, summary: { added: 0, removed: 0, changed: 0, widened: 0, narrowed: 0 } });
    expect(r.fromHash).toBe(r.toHash);
    expect(makesDriftClaim(r)).toBe(true);
    expect(computeDrift(older(subset([P('10', 'AAA')])), newer(subset([P('10', 'AAA')]))).driftHash).toBe(r.driftHash);
    expect(Object.isFrozen(r)).toBe(true);
  });
  it('projects by ID: ADDED, REMOVED (both listings complete), key rename is a CHANGED label, the same key on a DIFFERENT id is a different project (never a rename)', () => {
    const r = computeDrift(older(subset([P('10', 'AAA'), P('11', 'BBB')])), newer(subset([P('10', 'ZZZ'), P('12', 'BBB')])));
    expect(items(r, 'PROJECT').map(i => `${i.change}:${i.projectId}`).sort()).toEqual(['ADDED:12', 'REMOVED:11']);       // BBB moved from id 11 to id 12: remove + add
    expect(items(r, 'PROJECT_KEY_LABEL')).toMatchObject([{ projectId: '10', before: 'AAA', after: 'ZZZ', direction: 'NEUTRAL' }]);
    expect(items(r, 'PROJECT').find(i => i.change === 'REMOVED')?.limitation).toMatch(/NOT_LISTED_ON_COMPLETE_LISTING/);
    expect(r.items.every(i => /^drf_[0-9a-f]{32}$/.test(i.id))).toBe(true);
  });
  it('anonymous and any-logged-in grants: ADDED = WIDENED, REMOVED = NARROWED, per permission', () => {
    const o = subset([P('10', 'A')], [{ projectId: '10' }]);
    const n = subset([P('10', 'A')], [{ projectId: '10', browse: { anyone: true, anyLoggedIn: true }, administer: { anyLoggedIn: true } }]);
    const r = computeDrift(older(o), newer(n));
    expect(items(r, 'ANYONE_GRANT')).toMatchObject([{ change: 'ADDED', direction: 'WIDENED', permission: 'BROWSE_PROJECTS', projectId: '10' }]);
    expect(items(r, 'ANY_LOGGED_IN_GRANT').map(i => i.permission).sort()).toEqual(['ADMINISTER_PROJECTS', 'BROWSE_PROJECTS']);
    expect(r.summary).toMatchObject({ added: 3, widened: 3, narrowed: 0 });
    const back = computeDrift(newer(n, { id: 'snap-x', at: '2026-12-04T10:00:00.000Z' }), desc(o, { id: 'snap-y', at: '2026-12-07T10:00:00.000Z' }));
    expect(items(back, 'ANYONE_GRANT')).toMatchObject([{ change: 'REMOVED', direction: 'NARROWED' }]);
    expect(back.summary.narrowed).toBe(3);
  });
  it('group tuples (group, permission, via): added or removed grants through a role or directly are distinct tuples; admin groups and application roles likewise', () => {
    const g = (name: string, via: string) => ({ name, via });
    const o = subset([P('10', 'A')], [{ projectId: '10', browse: { groups: [g('devs', 'direct')], applicationRoles: ['jira-software'] }, administer: { groups: [g('leads', 'role:Administrators')] } }], { adminGroups: ['jira-administrators', 'old-admins'] });
    const n = subset([P('10', 'A')], [{ projectId: '10', browse: { groups: [g('devs', 'role:Developers'), g('everyone', 'direct')], applicationRoles: [] }, administer: { groups: [g('leads', 'role:Administrators')] } }], { adminGroups: ['jira-administrators', 'new-admins'] });
    const r = computeDrift(older(o), newer(n));
    expect(items(r, 'GROUP_GRANT').map(i => `${i.change}:${i.subject}:${i.direction}`).sort()).toEqual(['ADDED:devs|role:Developers:WIDENED', 'ADDED:everyone|direct:WIDENED', 'REMOVED:devs|direct:NARROWED']);
    expect(items(r, 'APPLICATION_ROLE_GRANT')).toMatchObject([{ change: 'REMOVED', subject: 'jira-software', direction: 'NARROWED' }]);
    expect(items(r, 'ADMIN_GROUP').map(i => `${i.change}:${i.subject}:${i.direction}`).sort()).toEqual(['ADDED:new-admins:WIDENED', 'REMOVED:old-admins:NARROWED']);
    expect(items(r, 'GROUP_GRANT').every(i => i.permission === 'BROWSE_PROJECTS')).toBe(true);
  });
  it('counts of people say "count changed, not who" (D06): direct user grants, role user actors, account totals, global admin count; direction by sign', () => {
    const o = subset([P('10', 'A')], [{ projectId: '10', browse: { directUserGrants: 2, roleUserActors: 5 } }], { accounts: 100, globalAdmins: 3, byType: { atlassian: 90, customer: 10 } });
    const n = subset([P('10', 'A')], [{ projectId: '10', browse: { directUserGrants: 4, roleUserActors: 1 } }], { accounts: 120, globalAdmins: 2, byType: { atlassian: 95, customer: 10, app: 15 } });
    const r = computeDrift(older(o), newer(n));
    expect(items(r, 'DIRECT_USER_GRANTS')).toMatchObject([{ change: 'CHANGED', before: 2, after: 4, direction: 'WIDENED', limitation: COUNTS_ONLY_LIMITATION }]);
    expect(items(r, 'ROLE_USER_ACTORS')).toMatchObject([{ before: 5, after: 1, direction: 'NARROWED', limitation: COUNTS_ONLY_LIMITATION }]);
    expect(items(r, 'GLOBAL_ADMIN_COUNT')).toMatchObject([{ before: 3, after: 2, direction: 'NARROWED', limitation: COUNTS_ONLY_LIMITATION }]);
    expect(items(r, 'ACCOUNT_TOTAL').map(i => `${i.subject}:${i.before}->${i.after}`).sort()).toEqual(['all:100->120', 'app:0->15', 'atlassian:90->95']);
    expect(items(r, 'ACCOUNT_TOTAL').every(i => i.direction === 'NEUTRAL' && i.limitation === COUNTS_ONLY_LIMITATION)).toBe(true);
    expect(COUNTS_ONLY_LIMITATION).toMatch(/NOT_WHO/);
    expect(JSON.stringify(r)).not.toMatch(/accountId|@/);
  });
  it('scheme reassignment is CHANGED / UNDETERMINED (the grant items carry the effect); privacy flips by direction; style and name are labels', () => {
    const o = subset([P('10', 'A', { schemeId: '1', isPrivate: true, style: 'classic', name: 'Old' })]);
    const n = subset([P('10', 'A', { schemeId: '2', isPrivate: false, style: 'next-gen', name: 'New' })]);
    const r = computeDrift(older(o), newer(n));
    expect(items(r, 'SCHEME_ASSIGNMENT')).toMatchObject([{ before: '1', after: '2', direction: 'UNDETERMINED' }]);
    expect(items(r, 'PROJECT_PRIVACY')).toMatchObject([{ before: true, after: false, direction: 'WIDENED' }]);
    expect(items(r, 'PROJECT_STYLE')).toMatchObject([{ direction: 'UNDETERMINED' }]);
    expect(items(r, 'PROJECT_NAME')).toMatchObject([{ direction: 'NEUTRAL' }]);
  });
  it('a NEW project is compared against "no grants" when its permission data was read (a new public project is a WIDENED anyone grant); a removed project does not flood the output with grant removals', () => {
    const o = subset([P('10', 'A')], [{ projectId: '10', browse: { anyone: true } }]);
    const n = subset([P('11', 'B')], [{ projectId: '11', browse: { anyone: true } }]);
    const r = computeDrift(older(o), newer(n));
    expect(items(r, 'ANYONE_GRANT').map(i => `${i.change}:${i.projectId}`)).toEqual(['ADDED:11']);
    expect(items(r, 'PROJECT').map(i => `${i.change}:${i.projectId}`).sort()).toEqual(['ADDED:11', 'REMOVED:10']);
  });
  it('output is deterministic and independent of input order; items sorted; ids stable', () => {
    const a = subset([P('1', 'A'), P('2', 'B'), P('3', 'C')], [{ projectId: '1', browse: { anyone: true } }, { projectId: '2' }, { projectId: '3' }]);
    const b = subset([P('3', 'C'), P('2', 'B'), P('1', 'A')], [{ projectId: '3', browse: { anyLoggedIn: true } }, { projectId: '2', browse: { anyone: true } }, { projectId: '1' }]);
    const r1 = computeDrift(older(a), newer(b));
    const b2 = subset([P('1', 'A'), P('2', 'B'), P('3', 'C')], [{ projectId: '1' }, { projectId: '2', browse: { anyone: true } }, { projectId: '3', browse: { anyLoggedIn: true } }]);
    expect(computeDrift(older(a), newer(b2)).driftHash).toBe(r1.driftHash);
    const sorted = [...r1.items].sort((x, y) => (`${x.entity}|${x.projectId}` < `${y.entity}|${y.projectId}` ? -1 : 1));
    expect(r1.items.map(i => i.id)).toEqual(sorted.map(i => i.id));
  });
  it('is bounded: 6,000 added projects are truncated at the maximum with the omitted count, while the summary still counts them all', () => {
    const many = Array.from({ length: 6000 }, (_, i) => P(String(1000 + i), `K${i}`));
    const r = computeDrift(older(subset([P('1', 'A')])), newer(subset([P('1', 'A'), ...many])));
    expect(r.items.length).toBe(MAX_DRIFT_ITEMS);
    expect(r).toMatchObject({ itemsTruncated: true, omittedItems: 6000 - MAX_DRIFT_ITEMS, summary: { added: 6000 } });
  });
});

describe('NOT comparable: no claim, only notices', () => {
  const s1 = subset([P('10', 'A')], [{ projectId: '10', browse: { anyone: true } }]);
  const s2 = subset([P('10', 'A')]);
  it('SCHEDULED_APP against ADMIN_INITIATED is a difference of coverage, not drift: NOT_COMPARABLE, UNSUPPORTED_COMPARISON, zero items', () => {
    const r = computeDrift(older(s1, { context: 'ADMIN_INITIATED' }), newer(s2, { context: 'SCHEDULED_APP' }));
    expect(r.status).toBe('NOT_COMPARABLE');
    expect(r.items).toEqual([]);
    expect(codes(r)).toContain('UNSUPPORTED_COMPARISON:CONTEXT_MISMATCH');
    expect(makesDriftClaim(r)).toBe(false);
  });
  it('schema mismatch, hash-kind mismatch, same snapshot and reversed time are each an UNSUPPORTED_COMPARISON', () => {
    expect(codes(computeDrift(older(s1, { schema: 'ecl.snapshot@1' }), newer(s2)))).toContain('UNSUPPORTED_COMPARISON:SCHEMA_VERSION_MISMATCH');
    expect(codes(computeDrift(older(s1), newer(s2, { hashKind: 'CANONICAL_HASH' })))).toEqual(expect.arrayContaining(['UNSUPPORTED_COMPARISON:HASH_KIND_MISMATCH', 'UNSUPPORTED_COMPARISON:NEWER_HASH_KIND_NOT_CONTENT_HASH']));
    expect(codes(computeDrift(older(s1, { id: 'same' }), newer(s2, { id: 'same' })))).toContain('UNSUPPORTED_COMPARISON:SAME_SNAPSHOT');
    expect(codes(computeDrift(newer(s1), older(s2)))).toContain('UNSUPPORTED_COMPARISON:NOT_CHRONOLOGICAL');
    for (const r of [computeDrift(newer(s1), older(s2))]) expect(r.items).toEqual([]);
  });
  it('an insufficient side is INCOMPLETE_EVIDENCE naming the dataset: PARTIAL, UNKNOWN, FAILED, CARRIED_FORWARD and STALE are all refused; nothing is claimed', () => {
    for (const [state, freshness] of [['PARTIAL', 'FRESH'], ['UNKNOWN', 'FRESH'], ['FAILED', 'FRESH'], ['COMPLETE', 'CARRIED_FORWARD'], ['COMPLETE', 'STALE']] as const) {
      const ds = { ...ALL_COMPLETE, projectRoles: { state, freshness, readAtUtc: '2026-12-01T10:00:00.000Z' } };
      const r = computeDrift(older(s1), newer(s2, { datasets: ds }));
      expect(r.status, `${state}/${freshness}`).toBe('NOT_COMPARABLE');
      expect(r.items).toEqual([]);
      expect(codes(r), `${state}/${freshness}`).toEqual(expect.arrayContaining(['INCOMPLETE_EVIDENCE:NEWER_DATASET_NOT_COMPLETE_AND_FRESH:projectRoles']));
      const older2 = computeDrift(older(s1, { datasets: ds }), newer(s2));
      expect(codes(older2)).toEqual(expect.arrayContaining(['INCOMPLETE_EVIDENCE:OLDER_DATASET_NOT_COMPLETE_AND_FRESH:projectRoles']));
    }
  });
  it('legacy, truncated-history and identity-less evidence flow through as INCOMPLETE_EVIDENCE with the Lane 1 reason', () => {
    expect(codes(computeDrift(older(s1, { legacy: true, datasets: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: 'UNKNOWN', freshness: 'FRESH', readAtUtc: null }])) }), newer(s2)))).toContain('INCOMPLETE_EVIDENCE:OLDER_LEGACY_EVIDENCE');
    expect(codes(computeDrift(older(s1), newer(s2, { historyTruncated: true })))).toContain('INCOMPLETE_EVIDENCE:NEWER_HISTORY_TRUNCATED');
    expect(codes(computeDrift(older(s1, { identityPresent: false }), newer(s2)))).toContain('INCOMPLETE_EVIDENCE:OLDER_PROJECT_IDENTITY_MISSING');
  });
  it('a reference that claims more than its descriptor, or is not bound to its subset, cannot pass: forged COMPLETE ref over PARTIAL datasets, content hash of another subset, canonical-hash ref', () => {
    const ds = { ...ALL_COMPLETE, projects: { state: 'PARTIAL', freshness: 'FRESH', readAtUtc: '2026-12-05T10:00:00.000Z' } };
    const forged = newer(s2, { datasets: ds, refCoverage: { legacy: false, overall: 'COMPLETE', datasets: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, 'COMPLETE'])), projectsBasis: 'X', historyTruncated: false, projectIdentityPresent: true } });
    const r = computeDrift(older(s1), forged);
    expect(r.status).toBe('NOT_COMPARABLE');
    expect(codes(r)).toContain('INCOMPLETE_EVIDENCE:NEWER_DATASET_NOT_COMPLETE_AND_FRESH:projects');
    const other = newer(s2); const unbound = { ...other, ref: { ...other.ref, contentHash: 'a'.repeat(64) } };
    expect(codes(computeDrift(older(s1), unbound as any))).toContain('UNSUPPORTED_COMPARISON:NEWER_CONTENT_HASH_DOES_NOT_MATCH_SUBSET');
    expect(codes(computeDrift(older(s1), newer(s2, { hashKind: 'CANONICAL_HASH' })))).toContain('UNSUPPORTED_COMPARISON:NEWER_HASH_KIND_NOT_CONTENT_HASH');
  });
  it('uncommitted, tampered, truncated and malformed descriptors never throw and never claim: NOT_COMPARABLE with UNSUPPORTED_COMPARISON', () => {
    const good = older(s1), goodN = newer(s2);
    for (const bad of [{ ...good, commitState: 'DRAFT' }, { ...good, subsetHash: 'e'.repeat(64) }, { ...good, subset: { ...good.subset, projects: [] } }, (({ subset, ...r }) => r)(good as any), null, undefined, 'str', 42, {}]) {
      for (const pair of [[bad, goodN], [good, bad]]) {
        const r = computeDrift(pair[0], pair[1]);
        expect(r.status).toBe('NOT_COMPARABLE');
        expect(r.items).toEqual([]);
        expect(r.notices.some(n => n.category === 'UNSUPPORTED_COMPARISON')).toBe(true);
      }
    }
  });
  it('the Lane 1 pair rule and the drift gate agree: a pair that is not comparable there is never compared here', () => {
    const cases: Array<[CommittedEvidenceDescriptor, CommittedEvidenceDescriptor]> = [
      [older(s1, { context: 'SCHEDULED_APP' }), newer(s2)], [older(s1), newer(s2, { schema: 'x@1' })], [newer(s1), older(s2)],
    ];
    for (const [a, b] of cases) { expect(isEvidencePairComparable(a.ref, b.ref).comparable).toBe(false); expect(computeDrift(a, b).status).toBe('NOT_COMPARABLE'); }
  });
});

describe('missing data is NEVER a removal', () => {
  it('a project whose permission data was not read on the newer side yields an INCOMPLETE_EVIDENCE notice and NO grant removals', () => {
    const o = subset([P('10', 'A')], [{ projectId: '10', browse: { anyone: true, groups: [{ name: 'g', via: 'direct' }] } }]);
    const n = subset([P('10', 'A')], []);                                   // listed, permission data NOT read
    const r = computeDrift(older(o), newer(n));
    expect(r.status).toBe('COMPARED');
    expect(r.items.filter(i => i.change === 'REMOVED')).toEqual([]);
    expect(items(r, 'ANYONE_GRANT')).toEqual([]);
    expect(codes(r)).toContain('INCOMPLETE_EVIDENCE:PROJECT_ACCESS_NOT_READ_ON_ONE_SIDE:projectSchemeMapping');
    const reverse = computeDrift(older(n), newer(o));
    expect(reverse.items.filter(i => i.change === 'ADDED')).toEqual([]);
    expect(codes(reverse)).toContain('INCOMPLETE_EVIDENCE:PROJECT_ACCESS_NOT_READ_ON_ONE_SIDE:projectSchemeMapping');
  });
  it('a NEW project whose permission data was not read is noted, not compared against anything', () => {
    const r = computeDrift(older(subset([P('10', 'A')])), newer(subset([P('10', 'A'), P('11', 'B')], [{ projectId: '10' }])));
    expect(codes(r)).toContain('INCOMPLETE_EVIDENCE:NEW_PROJECT_ACCESS_NOT_READ:projectSchemeMapping');
    expect(items(r, 'PROJECT')).toMatchObject([{ change: 'ADDED', projectId: '11' }]);
  });
  it('a project that is no longer LISTED while the newer listing is not complete is LOST_VISIBILITY (counts included), never REMOVED', () => {
    const o = subset([P('10', 'A'), P('11', 'B'), P('12', 'C')]);
    const n = subset([P('10', 'A')]);
    const ds = { ...ALL_COMPLETE, projects: { state: 'PARTIAL', freshness: 'FRESH', readAtUtc: '2026-12-06T10:00:00.000Z' } };
    const r = computeDrift(older(o), newer(n, { datasets: ds }));
    expect(r.status).toBe('NOT_COMPARABLE');
    expect(r.items).toEqual([]);
    expect(r.notices.filter(x => x.category === 'LOST_VISIBILITY').map(x => x.projectId)).toEqual(['11', '12']);
    expect(r.visibility).toEqual({ olderListedCount: 3, newerListedCount: 1, lostCount: 2, gainedCount: 0 });
    expect(r.items.some(i => i.change === 'REMOVED')).toBe(false);
  });
  it('no visibility signal across contexts or when the newer listing FAILED (nothing to compare)', () => {
    const o = subset([P('10', 'A'), P('11', 'B')]), n = subset([P('10', 'A')]);
    const failed = { ...ALL_COMPLETE, projects: { state: 'FAILED', freshness: 'FRESH', readAtUtc: null } };
    expect(computeDrift(older(o), newer(n, { datasets: failed })).visibility).toBeNull();
    expect(computeDrift(older(o, { context: 'ADMIN_INITIATED' }), newer(n, { context: 'SCHEDULED_APP', datasets: { ...ALL_COMPLETE, projects: { state: 'UNKNOWN', freshness: 'FRESH', readAtUtc: null } } })).visibility).toBeNull();
    expect(computeDrift(older(o), newer(n, { datasets: { ...ALL_COMPLETE, projects: { state: 'UNKNOWN', freshness: 'CARRIED_FORWARD', readAtUtc: null } } })).visibility).toBeNull();
  });
  it('PROPERTY: over many randomised dataset states, a REMOVED item is produced ONLY when every coverage dataset is COMPLETE and FRESH on BOTH sides; and any other pair produces no item at all', () => {
    const rng = rngFor('lane2-drift-property');
    const states = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'], fresh = ['FRESH', 'CARRIED_FORWARD', 'STALE', 'UNAVAILABLE'];
    const o = subset([P('10', 'A'), P('11', 'B')], [{ projectId: '10', browse: { anyone: true } }, { projectId: '11' }], { adminGroups: ['a', 'b'] });
    const n = subset([P('10', 'A')], [{ projectId: '10' }], { adminGroups: ['a'] });
    let compared = 0, notComparable = 0;
    for (let i = 0; i < 400; i++) {
      const mk = () => Object.fromEntries(COVERAGE_DATASETS.map(d => [d, rng.chance(0.93) ? { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: '2026-12-05T10:00:00.000Z' } : { state: rng.pick(states), freshness: rng.pick(fresh), readAtUtc: rng.chance(0.2) ? null : '2026-12-05T10:00:00.000Z' }]));
      const dsO = mk(), dsN = mk();
      const bothGood = (ds: any) => COVERAGE_DATASETS.every(d => ds[d].state === 'COMPLETE' && ds[d].freshness === 'FRESH');
      let r: DriftResult;
      try { r = computeDrift(older(o, { datasets: dsO }), newer(n, { datasets: dsN })); } catch (e) { throw new Error(`fixture/engine threw at ${i}: ${String(e)}`); }
      if (bothGood(dsO) && bothGood(dsN)) { compared++; expect(r.status).toBe('COMPARED'); expect(r.items.some(x => x.change === 'REMOVED')).toBe(true); }
      else { notComparable++; expect(r.status).toBe('NOT_COMPARABLE'); expect(r.items).toEqual([]); expect(makesDriftClaim(r)).toBe(false); }
    }
    expect(compared).toBeGreaterThan(60);
    expect(notComparable).toBeGreaterThan(60);
  });
});

describe('truncated and legacy evidence, limitations', () => {
  it('every result carries the limitation statements (what drift is and is not)', () => {
    const r = computeDrift(older(subset([P('10', 'A')])), newer(subset([P('10', 'A')])));
    expect(r.limitations).toEqual(DRIFT_LIMITATIONS);
    expect(r.limitations.join(' ')).toMatch(/not who changed it or when/);
  });
  it('a pre-sharding legacy snapshot shape (no descriptor) is refused, never adapted', () => {
    const legacy = { snapshotKind: 'GOVERNANCE', collection: { coverage: { legacy: true } }, projectInventory: [{ key: 'A' }] };
    const r = computeDrift(legacy, newer(subset([P('10', 'A')])));
    expect(r.status).toBe('NOT_COMPARABLE');
    expect(codes(r)[0]).toMatch(/^UNSUPPORTED_COMPARISON:OLDER_DESCRIPTOR_INVALID/);
  });
});
