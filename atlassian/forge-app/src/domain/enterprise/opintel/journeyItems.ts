/**
 * Glue between a typed recommendation and ONE governed engine item (R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT journeys). PURE: no I/O, no clock. A recommendation carries a flat, non-person `change`
 * (`op` = RESTORE_FIELD | ADD_GRANT | ADD_GROUP_ACTOR | REMOVE_GRANT | REMOVE_GROUP_ACTOR plus object ids); this module turns it into the engine's item, computes the plan reference the engine will give that
 * item (so a plan can be bound to the recommendation it came from), and reads the item's CURRENT presence through the component ports (for independent verification and monitoring). It performs no write.
 * Holder types that the component ports cannot address (for example "anyone") are refused here with a code; person holders and person actors are never expressible.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { Recommendation } from './controlEngine';
import type { PermissionSchemeWritePort } from '../writes/permissionScheme';
import type { ProjectRoleWritePort } from '../writes/projectRoleActors';
import type { FieldRestoreWritePort, PortOutcome } from '../writes/writePort';

export type ItemComponent = 'C2_FIELD' | 'C5_PERMISSION' | 'C6_ROLE_ACTOR';
export interface EngineItem { readonly component: ItemComponent; readonly item: Readonly<Record<string, unknown>> }
export type ItemOutcome = { readonly ok: true; readonly engineItem: EngineItem; readonly ref: string; readonly op: string; /** the object whose presence an independent read checks, when it is not the engine item itself (a cross-environment change reads the TARGET object) */ readonly readItem?: EngineItem } | { readonly ok: false; readonly code: string };
/** Type guard (the project's tsconfig is not strict: `!o.ok` does not narrow). */
export const itemOk = (o: ItemOutcome): o is Extract<ItemOutcome, { ok: true }> => o.ok === true;
const FIELD = /^customfield_[0-9]{1,10}$/;
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const HOLDERS: readonly string[] = ['group', 'projectRole', 'applicationRole', 'anyone', 'anyLoggedIn'];
export const ADD_OPS: readonly string[] = Object.freeze(['RESTORE_FIELD', 'ADD_GRANT', 'ADD_GROUP_ACTOR']);
export const REMOVE_OPS: readonly string[] = Object.freeze(['REMOVE_GRANT', 'REMOVE_GROUP_ACTOR']);

/** The engine item and plan reference a recommendation asks for. `allowed` limits the operations a journey accepts (restore journey: ADD_OPS; access journeys: REMOVE_OPS). */
export function itemOfRecommendation(r: Recommendation, allowed: readonly string[]): ItemOutcome {
  const c = r.proposal.change; let op = s(c?.op);
  if (op === '' && r.proposal.kind === 'DRIFT_RESTORE' && FIELD.test(r.proposal.subject.id)) op = 'RESTORE_FIELD';   // an inventory-drift restore names the field in its subject
  if (!allowed.includes(op)) return { ok: false, code: op === '' ? 'NO_EXECUTABLE_CHANGE' : 'OPERATION_NOT_SUPPORTED_BY_THIS_JOURNEY' };
  if (op === 'RESTORE_FIELD') { const id = s(c?.fieldId) || r.proposal.subject.id; return FIELD.test(id) ? { ok: true, engineItem: { component: 'C2_FIELD', item: { fieldId: id } }, ref: `C2_FIELD:field:${id}`, op } : { ok: false, code: 'FIELD_ID_INVALID' }; }
  if (op === 'ADD_GRANT' || op === 'REMOVE_GRANT') {
    const type = s(c?.holderType), param = s(c?.holderParameter), scheme = s(c?.schemeId), perm = s(c?.permission);
    if (!HOLDERS.includes(type) || ((type === 'anyone' || type === 'anyLoggedIn') && (op === 'ADD_GRANT' || param !== '-'))) return { ok: false, code: 'HOLDER_TYPE_NOT_SUPPORTED' };   // a person or anything else is not addressable; a public holder is removal-only   // anyone, a person, anything else: not addressable by the ports
    if (scheme === '' || perm === '' || param === '') return { ok: false, code: 'CHANGE_INCOMPLETE' };
    return { ok: true, engineItem: { component: 'C5_PERMISSION', item: { op, schemeId: scheme, permission: perm, holder: { type, parameter: param } } }, ref: `C5_PERMISSION:permissionscheme:${scheme}:${perm}:${type}:${param.replace(/ /g, '_')}`, op };
  }
  const key = s(c?.projectKey), role = s(c?.roleId), group = s(c?.groupId); if (key === '' || role === '' || group === '') return { ok: false, code: 'CHANGE_INCOMPLETE' };
  return { ok: true, engineItem: { component: 'C6_ROLE_ACTOR', item: { op, projectKey: key, roleId: role, groupId: group } }, ref: `C6_ROLE_ACTOR:project:${key}:role:${role}:group:${group.replace(/ /g, '_')}`, op };
}

/** A fresh independent read of the item's presence. `present` is what the platform shows now; `evidenceHash` identifies exactly what was observed (no person data). */
export interface PresencePort { readonly fields?: FieldRestoreWritePort; readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort }
export type Presence = PortOutcome<{ readonly present: boolean; readonly evidenceHash: string }>;
export async function readPresence(port: PresencePort, e: EngineItem): Promise<Presence> {
  const it = e.item as Record<string, any>;
  if (e.component === 'C2_FIELD') {
    if (!port.fields) return { status: 'ERROR', transient: false, detail: 'NO_FIELD_PORT' };
    const r = await port.fields.readField(String(it.fieldId)); if (r.status !== 'OK') return r;
    return { status: 'OK', value: { present: r.value.state === 'ACTIVE', evidenceHash: sha256Hex(canonicalJson({ k: 'field', id: it.fieldId, state: r.value.state })) } };
  }
  if (e.component === 'C5_PERMISSION') {
    const r = await port.permissions.readScheme(String(it.schemeId), { permission: String(it.permission), holder: { type: it.holder.type, parameter: String(it.holder.parameter) } }); if (r.status !== 'OK') return r;
    if (!r.value.exists) return { status: 'ERROR', transient: false, detail: 'SCHEME_NOT_FOUND' };
    return { status: 'OK', value: { present: r.value.grantPresent, evidenceHash: sha256Hex(canonicalJson({ k: 'grant', ref: `${it.schemeId}:${it.permission}:${it.holder.type}:${it.holder.parameter}`, present: r.value.grantPresent, digest: r.value.grantsDigest })) } };
  }
  const r = await port.roles.readRole(String(it.projectKey), String(it.roleId), String(it.groupId)); if (r.status !== 'OK') return r;
  if (!r.value.exists) return { status: 'ERROR', transient: false, detail: 'ROLE_NOT_FOUND' };
  return { status: 'OK', value: { present: r.value.groupActorPresent, evidenceHash: sha256Hex(canonicalJson({ k: 'actor', ref: `${it.projectKey}:${it.roleId}:${it.groupId}`, present: r.value.groupActorPresent, digest: r.value.actorsDigest })) } };
}
