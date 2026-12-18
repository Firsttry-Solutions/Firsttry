/**
 * Governed WRITE capability C5 "Permission scheme edits (access remediation)" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (the write scopes below are not in manifest.yml and no variant manifest exists).
 * Definition (docs/enterprise/WRITE_CAPABILITIES_DESIGN_R77.md section 1, row C5): "Permission scheme edits (access remediation) | POST/DELETE /permissionscheme/{id}/permission, PUT /permissionscheme/{id} |
 * write:permission:jira / delete:permission:jira / write:permission-scheme:jira + 6-10 read scopes | CRITICAL: changes who can administer or browse | A grant removed can be re-added only from a stored pre-image; an inventory is NOT a pre-image".
 * This slice: add or remove ONE grant (permission + non-person holder) per item. The pre-image of a grant is its own descriptor, which is configuration (group name, project role id, application role key), so the exact inverse is derivable
 * from the plan. Person-holder grants (type `user`) would need an account id: REFUSED, never stored. `PUT /permissionscheme/{id}` (rename) is not implemented. Escalation to an administrator-class permission and removal of the last holder are refused.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import type { PortOutcome } from './writePort';
import { platformWrites } from '../../../shared/writeAdapter';

export const WRITE_CAPABILITY_PERMISSION_SCHEME = 'PERMISSION_SCHEME' as const;
export const WRITE_FLAG_PERMISSION_SCHEME = 'ENTERPRISE_WRITE_PERMISSION_SCHEME' as const;
export const PERMISSION_MAX_ITEMS_PER_EXECUTION = 3;
export const PERMISSION_MAX_ITEMS_PER_DAY = 10;
export const HOLDER_TYPES = Object.freeze(['group', 'projectRole', 'applicationRole'] as const);
/** Administrator-class permissions: this capability never ADDS them (privilege escalation). Removal of them is allowed only under the same last-holder guard as any other permission. */
export const ADMIN_CLASS_PERMISSIONS: readonly string[] = Object.freeze(['ADMINISTER', 'ADMINISTER_PROJECTS', 'SYSTEM_ADMIN']);
/** Holder kinds that exist ONLY for the governed REMOVAL of a public grant (R76-03): "anyone" and "any logged-in user" are never added (privilege escalation) and only the access-removal capability accepts them. Their parameter is the fixed marker PUBLIC_PARAM. */
export const PUBLIC_HOLDER_TYPES = Object.freeze(['anyone', 'anyLoggedIn'] as const);
export const PUBLIC_PARAM = '-';
export const isPublicHolder = (t: unknown): boolean => (PUBLIC_HOLDER_TYPES as readonly unknown[]).includes(t);
export interface Grant { readonly permission: string; readonly holder: { readonly type: typeof HOLDER_TYPES[number] | typeof PUBLIC_HOLDER_TYPES[number]; readonly parameter: string } }
/** Does one raw scheme grant (as the platform lists it, with its own id) denote exactly this grant? The platform lists "anyone" as type anyone and "any logged-in" as an application role WITHOUT a parameter. */
export function grantMatches(raw: { permission?: unknown; holder?: { type?: unknown; parameter?: unknown } }, want: Grant): boolean {
  if (raw.permission !== want.permission) return false; const t = raw.holder?.type; const p = String(raw.holder?.parameter ?? '');
  if (want.holder.type === 'anyone') return t === 'anyone';
  if (want.holder.type === 'anyLoggedIn') return t === 'applicationRole' && p === '';
  return t === want.holder.type && p === want.holder.parameter;
}
/** What a read of one scheme returns for one grant. Person grants are reduced to a COUNT by the adapter; their identifiers never cross this port. */
export interface SchemeView { readonly exists: boolean; readonly name: string; readonly grantPresent: boolean; readonly holdersForPermission: number; readonly personHoldersForPermission: number; readonly grantsDigest: string; /** how many listed grants denote exactly this grant, and the platform id of the one when there is exactly one (the id the removal deletes) */ readonly matchCount?: number; readonly matchedGrantId?: string | null }
/** Reads plus exactly two writes (add one grant, remove one grant). No scheme create, rename or delete method exists. */
export interface PermissionSchemeWritePort {
  readScheme(schemeId: string, grant: Grant): Promise<PortOutcome<SchemeView>>;
  addGrant(schemeId: string, grant: Grant, idempotencyKey: string): Promise<PortOutcome<null>>;
  removeGrant(schemeId: string, grant: Grant, idempotencyKey: string): Promise<PortOutcome<null>>;
}
interface GrantChange { readonly op: 'ADD_GRANT' | 'REMOVE_GRANT'; readonly schemeId: string; readonly grant: Grant }
const asChange = (i: TargetItem): GrantChange => i.change as unknown as GrantChange;

export const PERMISSION_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'ACCESS_CHANGE', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'Changing a grant changes who can browse, administer or act in EVERY project that uses the scheme, immediately and without a per-project warning.' },
  { code: 'PROJECTS_USING_SCHEME', status: 'UNKNOWN', source: null, text: 'This capability does not read how many projects share the scheme; treat the blast radius as every project on the scheme.' },
  { code: 'PERSON_GRANTS_NOT_HANDLED', status: 'VERIFIED', source: 'CODE', text: 'Grants held by a named person are neither read nor changed: the plan holds configuration ids only, and a person holder is refused. Person grants on the same permission count toward the last-holder guard as a number only.' },
  { code: 'LOCKOUT_BEYOND_GUARD', status: 'UNKNOWN', source: null, text: 'Removal of the last holder of the named permission is refused; lock-out through inherited, role-membership or group-membership effects is not computed and may still happen.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the scheme. The inverse is the exact grant recorded in the plan, run as a new governed plan.' },
] as const);

const SCHEME_ID = /^[0-9]{1,10}$/; const PERMISSION = /^[A-Z][A-Z0-9_]{1,63}$/; const PARAM = /^[A-Za-z0-9 _.:-]{1,100}$/;
export function normalisePermissionItem(raw: unknown, allowPublicRemoval = false): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ['op', 'schemeId', 'permission', 'holder'])) return { ok: false, code: 'ITEM_INVALID' };
  const { op, schemeId, permission, holder } = raw;
  if (op !== 'ADD_GRANT' && op !== 'REMOVE_GRANT') return { ok: false, code: 'OP_UNSUPPORTED' };
  if (typeof schemeId !== 'string' || !SCHEME_ID.test(schemeId)) return { ok: false, code: 'SCHEME_ID_INVALID' };
  if (typeof permission !== 'string' || !PERMISSION.test(permission)) return { ok: false, code: 'PERMISSION_INVALID' };
  if (!isPlainObject(holder) || !hasOnlyKeys(holder, ['type', 'parameter'])) return { ok: false, code: 'HOLDER_INVALID' };
  if (holder.type === 'user') return { ok: false, code: 'PERSON_HOLDER_REFUSED' };
  if (isPublicHolder(holder.type)) { if (!allowPublicRemoval) return { ok: false, code: 'HOLDER_TYPE_REFUSED' }; if (op !== 'REMOVE_GRANT') return { ok: false, code: 'PUBLIC_HOLDER_REMOVAL_ONLY' }; if (holder.parameter !== PUBLIC_PARAM) return { ok: false, code: 'HOLDER_INVALID' }; }
  else if (!(HOLDER_TYPES as readonly unknown[]).includes(holder.type)) return { ok: false, code: 'HOLDER_TYPE_REFUSED' };
  if (typeof holder.parameter !== 'string' || !PARAM.test(holder.parameter)) return { ok: false, code: 'HOLDER_INVALID' };
  const change: Json = { op, schemeId, grant: { permission, holder: { type: holder.type as string, parameter: holder.parameter } } };
  return { ok: true, item: { ref: `permissionscheme:${schemeId}:${permission}:${holder.type}:${holder.parameter.replace(/ /g, '_')}`, change, label: '' } };
}

const spec: CapabilitySpec<PermissionSchemeWritePort> = {
  capability: WRITE_CAPABILITY_PERMISSION_SCHEME, keyStem: 'PermissionScheme', flag: WRITE_FLAG_PERMISSION_SCHEME, auditPrefix: 'WRITE_PERMISSION_SCHEME', nounPlural: 'permission grants', risk: 'CRITICAL',
  capPerExecution: PERMISSION_MAX_ITEMS_PER_EXECUTION, capPerDay: PERMISSION_MAX_ITEMS_PER_DAY, effects: PERMISSION_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, ...platformWrites.permissionScheme.scopes },
  rollbackStatement: 'Exact reversal of each applied grant change (newest first) derived from the plan: the opposite operation on the same grant. FirstTry does not run it from this capability: it is a new governed plan with its own approval. It restores the grant only, not any access a person lost or gained while it was changed. This is not a backup of the permission scheme.',
  normalise(raw: unknown): Normalised {
    const o = raw as { items: readonly unknown[] }; const items: TargetItem[] = [];
    for (const r of o.items) { const n = normalisePermissionItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); }
    return { ok: true, items };
  },
  async read(port, item): Promise<PortOutcome<TargetImage>> {
    const c = asChange(item); const r = await port.readScheme(c.schemeId, c.grant); if (r.status !== 'OK') return r;
    const v = r.value; return { status: 'OK', value: { exists: v.exists, label: v.name, image: { grantPresent: v.grantPresent, holders: v.holdersForPermission, personHolders: v.personHoldersForPermission, grantsDigest: v.grantsDigest, matchCount: v.matchCount ?? (v.grantPresent ? 1 : 0), matchedGrantId: v.matchedGrantId ?? null } } };
  },
  precondition(item, live): string | null {
    const c = asChange(item); const im = live.image as { grantPresent: boolean; holders: number; matchCount?: number };
    if (c.op === 'ADD_GRANT') { if (ADMIN_CLASS_PERMISSIONS.includes(c.grant.permission)) return 'PRIVILEGE_ESCALATION_REFUSED'; return im.grantPresent ? 'ALREADY_APPLIED' : null; }
    if (!im.grantPresent) return 'GRANT_NOT_PRESENT';
    if ((im.matchCount ?? 1) > 1) return 'GRANT_AMBIGUOUS';
    return im.holders <= 1 ? 'LAST_HOLDER_REFUSED' : null;
  },
  isApplied(item, live): boolean { const present = (live.image as { grantPresent: boolean }).grantPresent; return asChange(item).op === 'ADD_GRANT' ? present : !present; },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = asChange(item); return c.op === 'ADD_GRANT' ? port.addGrant(c.schemeId, c.grant, key) : port.removeGrant(c.schemeId, c.grant, key); },
  inverse(item) { const c = asChange(item); return platformWrites.permissionScheme.inverse(c.schemeId, c.op === 'REMOVE_GRANT'); },
};
export const permissionSchemeEngine = createGovernedEngine(spec);
export { spec as permissionSchemeSpec };
