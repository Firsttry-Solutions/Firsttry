/**
 * Governed ACCESS REMOVAL (R77 operational execution; capability ACCESS_REMOVAL, intent NARROW_ACCESS, default OFF). REMOVES ONE permission-scheme grant (C5) or ONE group role actor (C6) per item, through the SAME governed engine
 * and the SAME component read/precondition/inverse as the C5 and C6 capabilities (no new engine). It exists as its own capability so that removal has its own flag, its own non-shipped manifest variant and scope, and its own
 * removal port; the restore adapter can only add. What a plan needs before it exists and again before it runs:
 *   - CURRENT STATE precondition (component rule, read live): the grant or actor must be present NOW (GRANT_NOT_PRESENT / ACTOR_NOT_PRESENT otherwise) and must not be the LAST holder of the permission or the last actor of the role
 *     (LAST_HOLDER_REFUSED / LAST_ACTOR_REFUSED); the live image digest is part of the plan and execution re-reads it (a drifted target refuses, STALE_SNAPSHOT);
 *   - CURRENT AUTHORISATION: the acting administrator's present right is read at proposal and at execution and recorded in the plan context (an unreadable or negative answer refuses);
 *   - AFFECTED PROJECTS: the projects using each scheme are read LIVE at proposal and at execution and are part of the plan context (CONTEXT_CHANGED if they differ; AFFECTED_PROJECTS_UNKNOWN if unreadable or oversized).
 *   - EFFECTIVE-ACCESS DISCLOSURE: who loses access is NOT computed (group membership, nested groups, role inheritance are not read). The plan says so as UNKNOWN effects the approver
 *     must acknowledge; it never claims that access was narrowed for anyone in particular;
 *   - INDEPENDENT APPROVAL by a different administrator bound to the plan hash; explicit confirmation; per-item READ-BACK verification (a 2xx answer is never proof); kill switch read before every write; audit chain.
 * Person grants and person actors are never addressed. Rollback is NOT universal and NOT automated: the compensating action is the C5/C6 re-add of the exact recorded grant or group actor as a NEW governed plan (the restore
 * adapter); it cannot restore access a person lost meanwhile, nor anything the removal cascaded to.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import { permissionSchemeSpec, normalisePermissionItem, PERMISSION_EFFECTS, type PermissionSchemeWritePort } from './permissionScheme';
import { projectRoleSpec, normaliseRoleItem, ROLE_EFFECTS, type ProjectRoleWritePort } from './projectRoleActors';
import type { PortOutcome } from './writePort';
import { platformWrites } from '../../../shared/writeAdapter';
import type { RestoreAccessPort } from './restoreAccessSafety';
import type { SchemeProjectsPort } from './schemeProjects';

export const WRITE_CAPABILITY_ACCESS_REMOVAL = 'ACCESS_REMOVAL' as const;
export const WRITE_FLAG_ACCESS_REMOVAL = 'ENTERPRISE_WRITE_ACCESS_REMOVAL' as const;
export const REMOVAL_MAX_ITEMS_PER_EXECUTION = 3;
export const REMOVAL_MAX_ITEMS_PER_DAY = 10;
export const REMOVAL_COMPONENTS = Object.freeze(['C5_PERMISSION', 'C6_ROLE_ACTOR'] as const);
export type RemovalComponent = typeof REMOVAL_COMPONENTS[number];
/** Live, complete answer to "which projects use this permission scheme right now" (sorted project keys). An incomplete read is an ERROR outcome, never an empty list. */
export type { SchemeProjectsPort } from './schemeProjects';
export interface AccessRemovalWritePort {
  /** Required for scheme-grant removals (C5): without it a plan is refused (AFFECTED_PROJECTS_UNKNOWN). */
  readonly scheme?: SchemeProjectsPort;
  readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort;
  /** Current authorisation of the acting administrator (required; fail closed). */
  readonly access?: Pick<RestoreAccessPort, 'actorMayAdminister'>;
}
interface RemovalChange { readonly component: RemovalComponent; readonly inner: Json }
const asChange = (i: TargetItem): RemovalChange => i.change as unknown as RemovalChange;
const inner = (i: TargetItem): TargetItem => ({ ref: i.ref.slice(i.ref.indexOf(':') + 1), change: asChange(i).inner, label: i.label });

export const REMOVAL_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'ACCESS_IS_REDUCED', status: 'VERIFIED', source: 'CODE', text: 'Applying this plan removes access that exists now. People who rely on it (directly, through a group, a role or a project) lose it immediately.' },
  { code: 'EFFECTIVE_ACCESS_NOT_COMPUTED', status: 'UNKNOWN', source: null, text: 'Who loses access is NOT computed: group membership, nested groups and role inheritance are not read. The projects that use the scheme ARE read live and recorded in the plan (a change of that set after approval refuses the run); treat the blast radius as every one of those projects and every current member of the holder.' },
  { code: 'NOT_UNIVERSALLY_REVERSIBLE', status: 'VERIFIED', source: 'CODE', text: 'The compensating action is re-adding the exact recorded grant or group actor as a new governed plan, where that capability is enabled. It restores that grant only; it does not restore anything that changed because of the removal, and it is never run automatically.' },
  { code: 'CURRENT_AUTHORISATION_RECORDED', status: 'VERIFIED', source: 'CODE', text: 'The acting administrator\'s present right was read before this plan was made and is read again before it runs; a change refuses the run.' },
  ...PERMISSION_EFFECTS.filter((e) => e.code !== 'NOT_A_BACKUP' && e.code !== 'PROJECTS_USING_SCHEME').map((e) => ({ ...e, code: `C5_${e.code}` })),
  ...ROLE_EFFECTS.filter((e) => e.code !== 'NOT_A_BACKUP').map((e) => ({ ...e, code: `C6_${e.code}` })),
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the scheme or the role; the plan holds the one object it removes.' },
] as const);

function normaliseRemovalItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ['component', 'item'])) return { ok: false, code: 'ITEM_INVALID' };
  const c = raw.component as RemovalComponent; if (!(REMOVAL_COMPONENTS as readonly unknown[]).includes(c)) return { ok: false, code: 'COMPONENT_UNSUPPORTED' };
  if (isPlainObject(raw.item) && raw.item.op !== (c === 'C5_PERMISSION' ? 'REMOVE_GRANT' : 'REMOVE_GROUP_ACTOR')) return { ok: false, code: 'REMOVAL_ONLY' };   // an add is a restore, a different capability
  const n = c === 'C5_PERMISSION' ? normalisePermissionItem(raw.item, true) : normaliseRoleItem(raw.item); if ('code' in n) return n;
  return { ok: true, item: { ref: `${c}:${n.item.ref}`, change: { component: c, inner: n.item.change } as unknown as Json, label: '' } };
}
const sub = (c: RemovalComponent) => (c === 'C5_PERMISSION' ? permissionSchemeSpec : projectRoleSpec);

const spec: CapabilitySpec<AccessRemovalWritePort> = {
  capability: WRITE_CAPABILITY_ACCESS_REMOVAL, keyStem: 'AccessRemoval', flag: WRITE_FLAG_ACCESS_REMOVAL, auditPrefix: 'WRITE_ACCESS_REMOVAL', nounPlural: 'access entries to remove', risk: 'CRITICAL',
  capPerExecution: REMOVAL_MAX_ITEMS_PER_EXECUTION, capPerDay: REMOVAL_MAX_ITEMS_PER_DAY, effects: REMOVAL_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, ...platformWrites.accessRemoval.scopes },
  rollbackStatement: 'Not a universal rollback. The compensating action of each applied removal is the component re-add of the exact grant or group actor recorded in the plan, as a new governed plan with its own approval, where that capability is enabled. FirstTry does not run it.',
  normalise(raw: unknown): Normalised {
    const o = raw as { items: readonly unknown[] }; const items: TargetItem[] = []; const seen = new Set<string>();
    for (const r of o.items) { const n = normaliseRemovalItem(r); if ('code' in n) return { ok: false, code: n.code }; if (seen.has(n.item.ref)) return { ok: false, code: 'DUPLICATE_ITEM' }; seen.add(n.item.ref); items.push(n.item); }
    return { ok: true, items };
  },
  async verifyContext(port, _tenantId, _nowMs, _context, _items) {
    if (!port.access) return { ok: false, code: 'CURRENT_AUTHORISATION_UNKNOWN', detail: 'NO_ACCESS_PORT' };
    let r: PortOutcome<boolean>; try { r = await port.access.actorMayAdminister(); } catch { return { ok: false, code: 'CURRENT_AUTHORISATION_UNKNOWN', detail: 'READ_THREW' }; }
    if (r.status !== 'OK') return { ok: false, code: 'CURRENT_AUTHORISATION_UNKNOWN', detail: r.status };
    if (r.value !== true) return { ok: false, code: 'CURRENT_AUTHORISATION_MISSING' };
    // Affected projects, read LIVE for every scheme a C5 item removes a grant from, at proposal and again at execution. The set is part of the plan context, so a plan approved for one set cannot run against another
    // (the engine refuses CONTEXT_CHANGED); an unreadable or oversized answer refuses (unknown impact is never zero impact). Who holds access in those projects is still NOT computed.
    const schemeIds = [...new Set(_items.filter((i) => asChange(i).component === 'C5_PERMISSION').map((i) => String((asChange(i).inner as { schemeId?: unknown }).schemeId ?? '')))].sort();
    const projectsUsingScheme: Record<string, string[]> = {};
    if (schemeIds.length > 0 && !port.scheme) return { ok: false, code: 'AFFECTED_PROJECTS_UNKNOWN', detail: 'NO_SCHEME_READER' };
    for (const id of schemeIds) {
      let u: PortOutcome<readonly string[]>; try { u = await port.scheme!.projectsUsing(id); } catch { return { ok: false, code: 'AFFECTED_PROJECTS_UNKNOWN', detail: 'READ_THREW' }; }
      if (u.status !== 'OK') return { ok: false, code: 'AFFECTED_PROJECTS_UNKNOWN', detail: u.status === 'ERROR' && u.detail ? u.detail : u.status };
      projectsUsingScheme[id] = [...u.value].sort();
    }
    return { ok: true, context: { kind: 'ACCESS_REMOVAL_NARROW_ACCESS', authorisedNow: true, effectiveAccess: 'NOT_COMPUTED', membershipOfHolders: 'NOT_READ', projectsUsingScheme: schemeIds.length === 0 ? 'NOT_APPLICABLE_NO_SCHEME_GRANT' : projectsUsingScheme } };
  },
  async read(port, item): Promise<PortOutcome<TargetImage>> { const c = asChange(item).component; return c === 'C5_PERMISSION' ? permissionSchemeSpec.read(port.permissions, inner(item)) : projectRoleSpec.read(port.roles, inner(item)); },
  precondition(item, live): string | null { return sub(asChange(item).component).precondition(inner(item), live); },
  isApplied(item, live): boolean { return sub(asChange(item).component).isApplied(inner(item), live); },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = asChange(item).component; return c === 'C5_PERMISSION' ? permissionSchemeSpec.apply(port.permissions, inner(item), key) : projectRoleSpec.apply(port.roles, inner(item), key); },
  inverse(item) { return sub(asChange(item).component).inverse(inner(item)); },
};
export const accessRemovalEngine = createGovernedEngine(spec);
export { spec as accessRemovalSpec };
