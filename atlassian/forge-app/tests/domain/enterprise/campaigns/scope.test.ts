/** Lane 3A: what can be reviewed (catalogue), descriptor validation and adapter, scope resolution on committed evidence. */
import { describe, it, expect } from 'vitest';
import { REVIEW_ITEM_CATALOG, UNSUPPORTED_REVIEW_SEMANTICS } from '../../../../src/domain/enterprise/campaigns/reviewability';
import { REVIEW_ITEM_TYPES, GRANT_KINDS, GRANT_KIND_ITEM_TYPE } from '../../../../src/domain/enterprise/campaigns/types';
import { validateDescriptor, descriptorFromAccessGrants, MAX_DESCRIPTOR_PROJECTS } from '../../../../src/domain/enterprise/campaigns/evidenceDescriptor';
import { resolveScope, validateScope, MAX_CAMPAIGN_ITEMS } from '../../../../src/domain/enterprise/campaigns/scope';
import { buildProjectAccess, deriveFindings } from '../../../../src/resolvers/accessGrants';
import { mkDescriptor, mkProject, ALL_SCOPE, legacyRef, partialRef, refWithHash } from '../../../__mocks__/campaign-fixtures';
import { mkRef } from '../../../__mocks__/enterprise-fixtures';

const resolve = (d: unknown, s: unknown) => { const r = resolveScope(d, s); if (!r.ok) throw new Error(r.errors.join(',')); return r.value; };

describe('review item catalogue: what the evidence supports and what it does not', () => {
  it('has an entry for every item type, each stating support, non-support and dataset dependencies', () => {
    for (const t of REVIEW_ITEM_TYPES) {
      const e = REVIEW_ITEM_CATALOG[t];
      expect(e.type).toBe(t);
      expect(e.supports.length).toBeGreaterThan(0);
      expect(e.doesNotSupport.length).toBeGreaterThan(0);
      expect(e.dependsOn.length).toBeGreaterThan(0);
    }
  });
  it('never claims effective per-user access in a "supports" statement and lists it as unsupported', () => {
    for (const t of REVIEW_ITEM_TYPES) for (const s of REVIEW_ITEM_CATALOG[t].supports) expect(s).not.toMatch(/effective|who can|can access/i);
    expect(UNSUPPORTED_REVIEW_SEMANTICS.join(' ')).toMatch(/Effective per-user access/);
    expect(UNSUPPORTED_REVIEW_SEMANTICS.join(' ')).toMatch(/nested groups/i);
  });
  it('maps every grant kind to exactly one distinct item type', () => {
    const types = GRANT_KINDS.map(k => GRANT_KIND_ITEM_TYPE[k]);
    expect(new Set(types).size).toBe(GRANT_KINDS.length);
  });
});

describe('descriptor validation', () => {
  it('accepts a well-formed descriptor and returns a frozen copy', () => {
    const v = validateDescriptor(mkDescriptor());
    expect(v.ok).toBe(true);
    expect(Object.isFrozen(v.value)).toBe(true);
  });
  it.each([
    ['not an object', 'x'], ['unknown field', { ...mkDescriptor(), extra: 1 }], ['non-numeric project id', mkDescriptor({ projects: [mkProject('ABC')] })],
    ['duplicate project id', mkDescriptor({ projects: [mkProject('1'), mkProject('1')] })], ['unknown finding type', mkDescriptor({ findings: [{ findingId: 'X_Y', type: 'NOPE', severity: 'LOW', projectIds: [] }] })],
    ['invalid evidence ref', mkDescriptor({ evidenceRef: { ...mkRef(), contentHash: 'zz' } as any })],
  ])('refuses %s', (_n, input) => { expect(validateDescriptor(input).ok).toBe(false); });
  it('bounds the number of project rows', () => {
    const many = Array.from({ length: MAX_DESCRIPTOR_PROJECTS + 1 }, (_, i) => mkProject(String(i + 1)));
    expect(validateDescriptor(mkDescriptor({ projects: many })).ok).toBe(false);
  });
});

describe('adapter from the existing snapshot accessGrants rows and project inventory', () => {
  const scheme = { id: 's1', name: 'Scheme', permissions: [
    { permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } },
    { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs', group: { name: 'devs' } } },
    { permission: 'ADMINISTER_PROJECTS', holder: { type: 'user', parameter: 'x' } },
  ] };
  const rows = [buildProjectAccess({ key: 'AAA', name: 'A', style: 'classic' }, scheme, new Map()), buildProjectAccess({ key: 'BBB', name: 'B', style: 'next-gen' }, scheme, new Map())];
  const { findings } = deriveFindings(rows);
  it('keys everything by Jira project ID taken from the inventory, never by key', () => {
    const d = descriptorFromAccessGrants({ evidenceRef: mkRef(), accessGrants: { projects: rows, findings }, inventory: [{ id: '501', key: 'AAA' }, { id: '502', key: 'BBB' }] });
    expect(d.projects.map(p => p.projectId)).toEqual(['501', '502']);
    expect(d.projects[0].browse.anyone).toBe(true);
    expect(d.findings.find(f => f.type === 'PUBLIC_PROJECT_ACCESS')!.projectIds).toEqual(['501', '502']);
    expect(validateDescriptor(d).ok).toBe(true);
  });
  it('excludes (and counts) a key the inventory cannot tie to exactly one project ID', () => {
    const d = descriptorFromAccessGrants({ evidenceRef: mkRef(), accessGrants: { projects: rows, findings }, inventory: [{ id: '501', key: 'AAA' }, { id: '600', key: 'BBB' }, { id: '601', key: 'BBB' }] });
    expect(d.projects.map(p => p.projectId)).toEqual(['501']);
    expect(d.excludedProjectRows).toContainEqual({ reason: 'KEY_MAPS_TO_MORE_THAN_ONE_PROJECT_ID', count: 1 });
  });
  it('excludes rows when the inventory has no project id (key is never promoted to identity)', () => {
    const d = descriptorFromAccessGrants({ evidenceRef: mkRef(), accessGrants: { projects: rows, findings }, inventory: [{ key: 'AAA' }, { key: 'BBB' }] });
    expect(d.projects).toEqual([]);
    expect(d.excludedProjectRows.find(r => r.reason === 'PROJECT_ID_NOT_IN_INVENTORY')!.count).toBe(2);
  });
  it('keeps projects whose grant read failed as grantsRead=false', () => {
    const d = descriptorFromAccessGrants({ evidenceRef: mkRef(), accessGrants: { projects: [rows[0]], findings: [] }, inventory: [{ id: '501', key: 'AAA' }, { id: '502', key: 'BBB' }], grantsFailedKeys: ['BBB'] });
    expect(d.projects.find(p => p.projectId === '502')!.grantsRead).toBe(false);
  });
});

describe('scope validation', () => {
  it('normalises (sorted, unique) and freezes', () => {
    const s = validateScope({ projectIds: ['2', '1'], grantKinds: ['ROLE', 'GROUP'], findingTypes: [] });
    expect(s.value).toEqual({ projectIds: ['1', '2'], grantKinds: ['GROUP', 'ROLE'], findingTypes: [] });
  });
  it.each([
    ['empty selection', { projectIds: null, grantKinds: [], findingTypes: [] }], ['empty project list', { projectIds: [], grantKinds: ['GROUP'], findingTypes: [] }],
    ['duplicate project id', { projectIds: ['1', '1'], grantKinds: ['GROUP'], findingTypes: [] }], ['unknown grant kind', { projectIds: null, grantKinds: ['ALL'], findingTypes: [] }],
    ['project key instead of id', { projectIds: ['ABC'], grantKinds: ['GROUP'], findingTypes: [] }], ['extra field', { projectIds: null, grantKinds: ['GROUP'], findingTypes: [], x: 1 }],
  ])('refuses %s', (_n, s) => { expect(validateScope(s).ok).toBe(false); });
});

describe('scope resolution against a committed evidence descriptor', () => {
  it('derives one item per selected grant and finding, deterministic and sorted', () => {
    const r = resolve(mkDescriptor(), ALL_SCOPE);
    const types = r.items.map(i => i.type);
    expect(types).toContain('PROJECT_PUBLIC_BROWSE'); expect(types).toContain('PROJECT_ANY_LOGGED_IN_BROWSE'); expect(types).toContain('PROJECT_GROUP_GRANT');
    expect(types).toContain('PROJECT_ROLE_GRANT'); expect(types).toContain('PROJECT_DIRECT_USER_GRANTS'); expect(types).toContain('SITE_ADMIN_GROUPS'); expect(types).toContain('FINDING_ON_PROJECT');
    expect(r.items.map(i => i.itemKey)).toEqual([...r.items.map(i => i.itemKey)].sort());
    expect(r.reviewableCount).toBe(r.items.length);
    expect(r.zeroItems).toBe(false);
  });
  it('is independent of the order of rows in the descriptor', () => {
    const d = mkDescriptor();
    const rev = mkDescriptor({ projects: [...d.projects].reverse(), findings: [...d.findings].reverse() });
    expect(resolve(rev, ALL_SCOPE).itemSetHash).toBe(resolve(d, ALL_SCOPE).itemSetHash);
  });
  it('selects by project ID and reports unknown IDs instead of ignoring them', () => {
    const r = resolve(mkDescriptor(), { projectIds: ['10001', '99999'], grantKinds: ['PUBLIC', 'GROUP'], findingTypes: [] });
    expect(r.items.map(i => i.projectId)).toEqual(['10001']);
    expect(r.unknownProjectIds).toEqual(['99999']);
    expect(r.excluded).toContainEqual({ reason: 'PROJECT_NOT_IN_EVIDENCE', projectId: '99999' });
  });
  it('selects by grant kind and by finding type independently', () => {
    expect(resolve(mkDescriptor(), { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: [] }).items.map(i => i.type)).toEqual(['PROJECT_PUBLIC_BROWSE']);
    expect(resolve(mkDescriptor(), { projectIds: null, grantKinds: [], findingTypes: ['PUBLIC_PROJECT_ACCESS'] }).items.map(i => i.type)).toEqual(['FINDING_ON_PROJECT']);
  });
  it('HOSTILE: a scope that resolves to zero items is reported as zeroItems, not an empty success', () => {
    const r = resolve(mkDescriptor(), { projectIds: ['10001'], grantKinds: ['ROLE'], findingTypes: [] });
    expect(r.zeroItems).toBe(true); expect(r.items).toEqual([]);
    const none = resolve(mkDescriptor({ projects: [] }), ALL_SCOPE);
    expect(none.zeroItems).toBe(false);   // findings + site administrators still resolve (finding rows refer to projects absent from the evidence)
    expect(none.items.filter(i => i.type === 'FINDING_ON_PROJECT').every(i => !i.reviewable && i.notReviewableReasons.includes('PROJECT_NOT_IN_EVIDENCE'))).toBe(true);
  });
  it('HOSTILE: legacy evidence yields NOT_REVIEWABLE items with reasons, never reviewable ones and never dropped', () => {
    const r = resolve(mkDescriptor({ evidenceRef: legacyRef() }), ALL_SCOPE);
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.reviewableCount).toBe(0);
    for (const i of r.items) { expect(i.reviewable).toBe(false); expect(i.notReviewableReasons).toContain('LEGACY_EVIDENCE'); }
    expect(r.evidenceReasons).toContain('LEGACY_EVIDENCE');
  });
  it('HOSTILE: partial evidence flags every item NOT_REVIEWABLE naming the incomplete dataset', () => {
    const r = resolve(mkDescriptor({ evidenceRef: partialRef() }), ALL_SCOPE);
    expect(r.reviewableCount).toBe(0);
    for (const i of r.items) expect(i.notReviewableReasons).toContain('DATASET_NOT_COMPLETE:projectRoles');
  });
  it('HOSTILE: truncated history and missing project identity also make items not reviewable', () => {
    const h = resolve(mkDescriptor({ evidenceRef: mkRef({ coverage: { ...mkRef().coverage, historyTruncated: true } }) }), ALL_SCOPE);
    expect(h.items.every(i => i.notReviewableReasons.includes('HISTORY_TRUNCATED'))).toBe(true);
    const m = resolve(mkDescriptor({ evidenceRef: mkRef({ coverage: { ...mkRef().coverage, projectIdentityPresent: false } }) }), ALL_SCOPE);
    expect(m.items.every(i => i.notReviewableReasons.includes('PROJECT_IDENTITY_MISSING'))).toBe(true);
  });
  it('excludes projects whose grants were not read and reports them', () => {
    const d = mkDescriptor({ projects: [mkProject('10001', { browse: { anyone: true } }), mkProject('10009', { grantsRead: false })] });
    const r = resolve(d, { projectIds: null, grantKinds: ['PUBLIC', 'GROUP'], findingTypes: [] });
    expect(r.excluded).toContainEqual({ reason: 'PROJECT_GRANTS_NOT_READ', projectId: '10009' });
    expect(r.items.every(i => i.projectId !== '10009')).toBe(true);
  });
  it('a finding on a project whose grants were not read is not reviewable', () => {
    const d = mkDescriptor({ projects: [mkProject('10009', { grantsRead: false })], findings: [{ findingId: 'PUBLIC_PROJECT_ACCESS', type: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', projectIds: ['10009'] }] });
    const r = resolve(d, { projectIds: null, grantKinds: [], findingTypes: ['PUBLIC_PROJECT_ACCESS'] });
    expect(r.items[0].reviewable).toBe(false); expect(r.items[0].notReviewableReasons).toContain('PROJECT_GRANTS_NOT_READ');
  });
  it('site administrators not evaluated are excluded with a reason, not invented', () => {
    const r = resolve(mkDescriptor({ siteAdministrators: { status: 'NOT_EVALUATED', memberCount: 0, matchedGroupNames: [] } }), { projectIds: null, grantKinds: ['SITE_ADMIN_GROUPS'], findingTypes: [] });
    expect(r.zeroItems).toBe(true); expect(r.excluded).toContainEqual({ reason: 'SITE_ADMINISTRATORS_NOT_EVALUATED', projectId: null });
  });
  it('direct user grants are carried as counts only (no identities exist to carry)', () => {
    const it = resolve(mkDescriptor(), { projectIds: null, grantKinds: ['DIRECT_USER'], findingTypes: [] }).items[0];
    expect(it.evidenceSupport).toEqual({ browseGrantCount: 2, administerGrantCount: 1 });
    expect(it.indicative).toBe(true);   // next-gen project
  });
  it('group and role items keep the permission and the role-actor groups, and never claim membership', () => {
    const r = resolve(mkDescriptor(), { projectIds: ['10002'], grantKinds: ['GROUP', 'ROLE'], findingTypes: [] });
    const role = r.items.find(i => i.type === 'PROJECT_ROLE_GRANT')!;
    expect(role.evidenceSupport).toMatchObject({ permission: 'ADMINISTER_PROJECTS', roleLabel: 'Administrators', actorGroupLabels: ['proj-admins'], userActorsOnPermissionAggregate: 2 });
    expect(JSON.stringify(r.items)).not.toMatch(/member/i);
  });
  it('withholds identifier-shaped group labels instead of failing or storing them', () => {
    const d = mkDescriptor({ projects: [mkProject('10001', { browse: { groups: [{ name: 'jane.doe@example.com', via: 'direct' }] } })] });
    const it = resolve(d, { projectIds: null, grantKinds: ['GROUP'], findingTypes: [] }).items[0];
    expect(JSON.stringify(it)).not.toContain('@');
    expect(it.evidenceSupport.labelWithheld).toBe(true);
  });
  it('refuses a scope larger than the per-campaign item bound with an explicit code', () => {
    const projects = Array.from({ length: MAX_CAMPAIGN_ITEMS + 5 }, (_, i) => mkProject(String(i + 1), { browse: { anyone: true } }));
    const r = resolveScope(mkDescriptor({ projects }), { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: [] });
    expect(r.ok).toBe(false); expect(r.errors[0]).toMatch(/^SCOPE_TOO_LARGE:/);
  });
  it('propagates validation failures of descriptor or scope', () => {
    expect(resolveScope({}, ALL_SCOPE).ok).toBe(false);
    expect(resolveScope(mkDescriptor(), { projectIds: null, grantKinds: [], findingTypes: [] }).ok).toBe(false);
  });
  it('item set hash changes when the evidence content changes', () => {
    const a = resolve(mkDescriptor(), ALL_SCOPE).itemSetHash;
    const b = resolve(mkDescriptor({ projects: [mkProject('10001', { browse: { anyone: true } })] }), ALL_SCOPE).itemSetHash;
    expect(a).not.toBe(b);
    expect(resolve(mkDescriptor({ evidenceRef: refWithHash('b') }), ALL_SCOPE).itemSetHash).toBe(a);   // same items on a different (equally sufficient) snapshot: binding, not items, differs
  });
});
