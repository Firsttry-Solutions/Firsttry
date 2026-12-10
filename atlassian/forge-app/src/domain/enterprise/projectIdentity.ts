/**
 * Project identity helpers: the Jira project ID is the identity; the key is a label that can be renamed and reused by a different project.
 *
 * Nothing here defines identity afresh. The ID extraction is coverage.ts `projectIdOf`, and the finding identity ("<finding id>:<project ID>") is
 * findingLifecycle.ts `findingIdentityOf` and its key parsers, so the lifecycle recheck, drift, verification and exception matching cannot disagree.
 */
import { projectIdOf } from '../../resolvers/coverage';
import { findingIdentityOf, findingOfKey, projectOfKey } from '../../resolvers/findingLifecycle';

export { findingIdentityOf };

export interface ProjectIdentity { readonly projectId: string; readonly keyLabel: string | null }

/** Identity of a project record, or null when it carries no project ID (a key is never promoted to an identity). */
export function projectIdentityOf(p: unknown): ProjectIdentity | null {
  const projectId = projectIdOf(p);
  if (projectId === null) return null;
  const k = (p as { key?: unknown }).key;
  return { projectId, keyLabel: typeof k === 'string' && k !== '' ? k : null };
}

export type ProjectRelation = 'SAME_PROJECT_SAME_KEY' | 'SAME_PROJECT_RENAMED' | 'DIFFERENT_PROJECT_SAME_KEY' | 'DIFFERENT_PROJECT' | 'IDENTITY_MISSING';

export function relateProjects(a: ProjectIdentity | null, b: ProjectIdentity | null): ProjectRelation {
  if (!a || !b) return 'IDENTITY_MISSING';
  const sameKey = a.keyLabel !== null && a.keyLabel === b.keyLabel;
  if (a.projectId === b.projectId) return sameKey || (a.keyLabel === null && b.keyLabel === null) ? 'SAME_PROJECT_SAME_KEY' : 'SAME_PROJECT_RENAMED';
  return sameKey ? 'DIFFERENT_PROJECT_SAME_KEY' : 'DIFFERENT_PROJECT';
}

export const sameProject = (a: ProjectIdentity | null, b: ProjectIdentity | null): boolean => {
  const r = relateProjects(a, b);
  return r === 'SAME_PROJECT_SAME_KEY' || r === 'SAME_PROJECT_RENAMED';
};

/** Split "<finding id>:<project ID>" using the lifecycle key parsers; null for anything malformed. */
export function parseFindingIdentity(s: unknown): { findingId: string; projectId: string } | null {
  if (typeof s !== 'string' || !s.includes(':')) return null;
  const findingId = findingOfKey(s).trim(), projectId = projectOfKey(s).trim();
  return findingId !== '' && projectId !== '' ? { findingId, projectId } : null;
}

export interface InventoryIndex { byId: Map<string, ProjectIdentity>; duplicateIds: string[]; unidentifiedCount: number; identityComplete: boolean }

/** Index an inventory by project ID. Duplicate IDs and records without an ID make the identity incomplete; a duplicate is not indexed. */
export function indexInventory(inventory: unknown): InventoryIndex {
  if (!Array.isArray(inventory)) throw new Error('INVENTORY_NOT_AN_ARRAY');
  const byId = new Map<string, ProjectIdentity>(); const dup = new Set<string>(); let unidentified = 0;
  for (const p of inventory) {
    const id = projectIdentityOf(p);
    if (!id) { unidentified++; continue; }
    if (byId.has(id.projectId) || dup.has(id.projectId)) { dup.add(id.projectId); byId.delete(id.projectId); continue; }
    byId.set(id.projectId, id);
  }
  return { byId, duplicateIds: [...dup].sort(), unidentifiedCount: unidentified, identityComplete: unidentified === 0 && dup.size === 0 };
}

export interface InventoryDiff {
  renamed: Array<{ projectId: string; fromKey: string; toKey: string }>;
  keyReused: Array<{ key: string; olderProjectId: string; newerProjectId: string }>;
  missingFromNewer: string[];
  newInNewer: string[];
  unidentified: { older: number; newer: number };
  duplicateIds: { older: string[]; newer: string[] };
  identityComplete: boolean;
}

/** Compare two inventories by project ID. Deterministic (sorted); an identity-less side is reported, never matched by key. */
export function diffInventories(older: unknown, newer: unknown): InventoryDiff {
  const o = indexInventory(older), n = indexInventory(newer);
  const renamed: InventoryDiff['renamed'] = []; const keyReused: InventoryDiff['keyReused'] = [];
  const newerByKey = new Map<string, string>(); for (const p of n.byId.values()) if (p.keyLabel) newerByKey.set(p.keyLabel, p.projectId);
  for (const [id, a] of o.byId) {
    const b = n.byId.get(id);
    if (b && a.keyLabel && b.keyLabel && a.keyLabel !== b.keyLabel) renamed.push({ projectId: id, fromKey: a.keyLabel, toKey: b.keyLabel });
    if (a.keyLabel) { const other = newerByKey.get(a.keyLabel); if (other !== undefined && other !== id) keyReused.push({ key: a.keyLabel, olderProjectId: id, newerProjectId: other }); }
  }
  const sortId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    renamed: renamed.sort((a, b) => sortId(a.projectId, b.projectId)),
    keyReused: keyReused.sort((a, b) => sortId(a.key, b.key)),
    missingFromNewer: [...o.byId.keys()].filter(id => !n.byId.has(id)).sort(sortId),
    newInNewer: [...n.byId.keys()].filter(id => !o.byId.has(id)).sort(sortId),
    unidentified: { older: o.unidentifiedCount, newer: n.unidentifiedCount },
    duplicateIds: { older: o.duplicateIds, newer: n.duplicateIds },
    identityComplete: o.identityComplete && n.identityComplete,
  };
}
