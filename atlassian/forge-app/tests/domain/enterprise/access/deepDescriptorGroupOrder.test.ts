/** R77 root-cause regression: permission facts for the drift engine order groups as the comparable-subset validator requires. A group name that is a prefix of another ("dev", "dev-ops") made the ordering differ, the subset invalid and the whole run unreadable (drift NOT_AVAILABLE RUN_NOT_READABLE). */
import { describe, it, expect } from 'vitest';
import { permissionFactsOf } from '../../../../src/infra/enterprise/inventoryService';
import { validateComparableSubset } from '../../../../src/domain/enterprise/drift/comparableSubset';

const perm = (groups: Array<{ name: string; via: string }>) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups, roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] }) as any;
const subsetWith = (groups: Array<{ name: string; via: string }>) => ({ schemaVersion: 1, projects: [{ projectId: '1', keyLabel: 'AAA', name: 'n', style: 'classic', isPrivate: null, schemeId: null }], projectAccess: [{ projectId: '1', browse: permissionFactsOf(perm(groups)), administer: permissionFactsOf(perm([])) }], adminGroups: [], totals: { accounts: 1, globalAdmins: null, accountsByType: { atlassian: 1 } } });
describe('permissionFactsOf group order', () => {
  it('prefix-related group names, mixed vias and any input order always give a valid, identical subset', () => {
    const g = [{ name: 'dev', via: 'direct' }, { name: 'dev-ops', via: 'direct' }, { name: 'dev', via: 'role:Developers' }, { name: 'dev ', via: 'direct' }, { name: 'Dev', via: 'direct' }, { name: 'dev-ops', via: 'role:A' }];
    const a = validateComparableSubset(subsetWith(g)); expect(a.ok, JSON.stringify((a as any).errors)).toBe(true);
    for (const rotated of [[...g].reverse(), [g[3], g[0], g[5], g[1], g[4], g[2]]]) { const b = validateComparableSubset(subsetWith(rotated)); expect(b.ok).toBe(true); expect(JSON.stringify((b as any).value)).toBe(JSON.stringify((a as any).value)); }
  });
});
