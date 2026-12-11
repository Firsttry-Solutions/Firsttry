/**
 * Pure normalisers of the Jira SOURCE ADAPTER for the three C9 restore datasets (R77). DOMAIN: no I/O, no Forge import, no clock. They turn what a read-only source returned (an inventory snapshot's field list, the body of
 * GET /permissionscheme, the bodies of the project role reads) into `SourceObject`s whose ref and descriptor are PRODUCED BY THE SAME NORMALISERS the restore capability uses to build its plan items
 * (normalisePermissionItem, normaliseRoleItem and the C2 field id rule), so a stored descriptor can only ever match a plan item if both are the one shape the restore accepts.
 *   fields               ref `C2_FIELD:field:customfield_N`, descriptor `{ fieldId }`   (custom fields only; system fields are not restorable and are not objects of this dataset)
 *   permissionSchemes    ref `C5_PERMISSION:permissionscheme:...`, descriptor `{ op:'ADD_GRANT', schemeId, grant }`   (group / project role / application role holders only)
 *   projectRoleActors    ref `C6_ROLE_ACTOR:project:...`, descriptor `{ op:'ADD_GROUP_ACTOR', projectKey, roleId, groupId }`   (group actors only; each depends on nothing else here)
 * PERSON DATA AND MEMBERSHIP. A user holder or a user role actor is NEVER turned into an object: it is counted (`personExcluded`, a number) and dropped before anything is stored. No group member list is read at all.
 * Anything else that cannot be normalised (an unknown holder type, a malformed entry) is counted as unreadable and makes the dataset PARTIAL: absence from a partial dataset proves nothing, so it can never be restored from.
 */
import { normalisePermissionItem } from './permissionScheme';
import { normaliseRoleItem } from './projectRoleActors';
import type { SourceDataset, SourceObject } from './snapshotCollector';
import type { FieldEntry } from '../inventory/inventory';

const FIELD_ID = /^customfield_[0-9]{1,10}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const MAX_SOURCE_OBJECTS = 2000;
export interface Normalised { readonly objects: SourceObject[]; readonly unreadable: number; readonly personExcluded: number }

/** Custom fields of the newest saved inventory. `complete` only when the inventory field section is COMPLETE and its lists loaded and verified. */
export function fieldsDatasetOf(fields: readonly FieldEntry[] | null, sectionState: string, listsState: string, collectedAtUtc: string): SourceDataset {
  if (fields === null) return { objects: [], complete: false, collectedAtUtc };
  const objects: SourceObject[] = []; let unreadable = 0;
  for (const f of fields) {
    if (!isObj(f) || typeof f.i !== 'string') { unreadable += 1; continue; }
    if (f.c !== true) continue;   // a system field: not restorable, not part of this dataset by definition
    if (!FIELD_ID.test(f.i)) { unreadable += 1; continue; }
    objects.push({ ref: `C2_FIELD:field:${f.i}`, descriptor: { fieldId: f.i } });
  }
  return { objects, complete: sectionState === 'COMPLETE' && listsState === 'LOADED' && unreadable === 0, collectedAtUtc };
}

/** Body of GET /rest/api/3/permissionscheme?expand=permissions: `{ permissionSchemes: [{ id, permissions: [{ permission, holder: { type, parameter } }] }] }`. Names and descriptions are never read. */
export function normalisePermissionSchemesBody(body: unknown): Normalised | null {
  if (!isObj(body) || !Array.isArray(body.permissionSchemes)) return null;
  const objects: SourceObject[] = []; const seen = new Set<string>(); let unreadable = 0, personExcluded = 0;
  for (const s of body.permissionSchemes) {
    const id = isObj(s) ? (typeof s.id === 'number' && Number.isSafeInteger(s.id) && s.id >= 0 ? String(s.id) : typeof s.id === 'string' ? s.id : null) : null;
    if (!isObj(s) || id === null || !Array.isArray(s.permissions)) { unreadable += 1; continue; }
    for (const g of s.permissions) {
      const h = isObj(g) && isObj(g.holder) ? g.holder : null;
      if (!isObj(g) || h === null || typeof g.permission !== 'string') { unreadable += 1; continue; }
      if (h.type === 'user') { personExcluded += 1; continue; }   // never read further, never stored
      const n = normalisePermissionItem({ op: 'ADD_GRANT', schemeId: id, permission: g.permission, holder: { type: h.type, parameter: h.parameter } });
      if ('code' in n) { if (n.code === 'PERSON_HOLDER_REFUSED') personExcluded += 1; else unreadable += 1; continue; }
      const ref = `C5_PERMISSION:${n.item.ref}`; if (seen.has(ref)) continue;   // the same grant listed twice is one object
      seen.add(ref); objects.push({ ref, descriptor: n.item.change });
    }
  }
  return { objects, unreadable, personExcluded };
}

/** Body of GET /rest/api/3/project/{key}/role/{id}: `{ actors: [{ type, actorGroup: { name, groupId } | actorUser: {...} }] }`. A user actor is counted only: its accountId is never read. */
/** The wire type names of a user actor and a group actor are supplied by the source adapter (the platform vocabulary stays out of the domain). */
export interface RoleActorTypes { readonly user: string; readonly group: string }
export function normaliseRoleActorsBody(projectKey: string, roleId: string, body: unknown, types: RoleActorTypes): Normalised | null {
  if (!isObj(body) || !Array.isArray(body.actors)) return null;
  const objects: SourceObject[] = []; const seen = new Set<string>(); let unreadable = 0, personExcluded = 0;
  for (const a of body.actors) {
    if (!isObj(a)) { unreadable += 1; continue; }
    if (a.type === types.user || 'actorUser' in a) { personExcluded += 1; continue; }
    if (a.type !== types.group || !isObj(a.actorGroup)) { unreadable += 1; continue; }
    const g = a.actorGroup; const groupId = typeof g.groupId === 'string' ? g.groupId : typeof g.name === 'string' ? g.name : null;
    if (groupId === null) { unreadable += 1; continue; }
    const n = normaliseRoleItem({ op: 'ADD_GROUP_ACTOR', projectKey, roleId, groupId });
    if ('code' in n) { unreadable += 1; continue; }
    const ref = `C6_ROLE_ACTOR:${n.item.ref}`; if (seen.has(ref)) continue;
    seen.add(ref); objects.push({ ref, descriptor: n.item.change });
  }
  return { objects, unreadable, personExcluded };
}
