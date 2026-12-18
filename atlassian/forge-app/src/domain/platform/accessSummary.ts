/**
 * R77 neutral access summary: reduces PermissionFacts to per-container flags (public, any-authenticated, groups, roles, direct principals) for one permission name.
 * Pure and deterministic. This is the single place the three adapters meet the existing pack shape, so the Jira golden test proves the neutral path reproduces
 * the flags the existing collector computes.
 */
import { resourceKey, sortFacts, subjectKey, type PermissionFact, type ResourceRef } from './contracts';

export interface AccessFlags { anyone: boolean; anyAuthenticated: boolean; groups: string[]; roles: string[]; directPrincipals: number; dynamicHolders: string[] }
export function summariseAccess(facts: readonly PermissionFact[], resource: ResourceRef, permission: string): AccessFlags {
  const key = resourceKey(resource);
  const mine = sortFacts(facts).filter(f => resourceKey(f.resource) === key && f.permission === permission && f.effect === 'ALLOW');
  const groups = new Set<string>(); const roles = new Set<string>(); const direct = new Set<string>(); const dynamic = new Set<string>();
  for (const f of mine) {
    if (f.subject.type === 'GROUP') groups.add(f.subject.group.label ?? f.subject.group.id ?? '');
    else if (f.subject.type === 'ROLE') roles.add(f.subject.role.label ?? f.subject.role.id ?? '');
    else if (f.subject.type === 'PRINCIPAL') direct.add(subjectKey(f.subject));
    else if (f.subject.type === 'DYNAMIC') dynamic.add(f.subject.holder);
  }
  return { anyone: mine.some(f => f.subject.type === 'ANYONE'), anyAuthenticated: mine.some(f => f.subject.type === 'AUTHENTICATED_ANY'), groups: [...groups].filter(Boolean).sort(), roles: [...roles].filter(Boolean).sort(), directPrincipals: direct.size, dynamicHolders: [...dynamic].sort() };
}
