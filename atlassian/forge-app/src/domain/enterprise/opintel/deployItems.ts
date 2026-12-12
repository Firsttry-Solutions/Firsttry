/**
 * Glue between a cross-environment DEPLOY recommendation and ONE governed target-change item (R77 OPS-DEPLOY journey). PURE: no I/O, no clock, no write. A recommendation of kind TARGET_DEPLOY carries a flat,
 * non-person `change` that names BOTH sides of an explicit mapping: the source object as the SOURCE snapshot recorded it (`s_*`) and the target object as it must exist on the TARGET (`t_*`). This module turns it into the
 * engine's mapped item, computes the plan reference the engine will give it (so a plan is bound to the recommendation it came from) and names the TARGET object whose presence an independent read checks.
 * Nothing is matched by name or id: a mapping that is not spelled out is refused. A mapping never changes the permission key or the holder kind (a mapping is never an escalation). Only a permission grant (ADD) and a
 * group role actor (ADD) are expressible; every other kind of object is listed in DEPLOY_UNSUPPORTED and refused.
 */
import type { Recommendation } from './controlEngine';
import { itemOfRecommendation, itemOk, ADD_OPS, type EngineItem, type ItemOutcome } from './journeyItems';

export const DEPLOY_OPS: readonly string[] = Object.freeze(['DEPLOY_GRANT', 'DEPLOY_ACTOR']);
export type DeployChange = Readonly<Record<string, string>>;
export type DeployMapping = { readonly component: 'C5_PERMISSION' | 'C6_ROLE_ACTOR'; readonly source: Readonly<Record<string, unknown>>; readonly target: Readonly<Record<string, unknown>> };
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const flat = (o: unknown): Record<string, unknown> | null => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null);

/** What the deployment journey will NOT do, as stated to the administrator (stable codes; the text is shown verbatim). */
export const DEPLOY_UNSUPPORTED: ReadonlyArray<{ readonly code: string; readonly text: string }> = Object.freeze([
  { code: 'FIELDS', text: 'Custom fields: not deployed. A field restore needs the same field id on the same site; there is no documented single-object way to create a field with a chosen id on another site.' },
  { code: 'REMOVALS', text: 'Removals and deletions: never deployed. Objects that exist on the target but not on the source are left alone and are not reported as differences to fix.' },
  { code: 'PEOPLE', text: 'People: no person grant, person role actor, group membership or account is deployed. Only group, project-role and application-role holders are expressible.' },
  { code: 'WORKFLOWS', text: 'Workflows, workflow schemes, screens, screen schemes, issue types, issue type schemes, statuses, notification and issue security schemes: not deployed.' },
  { code: 'PROJECTS', text: 'Projects, project settings, project categories, components and versions: not created or changed.' },
  { code: 'SCHEMES_BEYOND_GRANTS', text: 'A permission scheme itself is never created or edited; only one grant is added to a scheme that already exists on the target.' },
  { code: 'ROLES_BEYOND_ACTORS', text: 'A project role itself is never created; only one group actor is added to a role that already exists on the target.' },
  { code: 'ISSUE_DATA', text: 'Issues, comments, attachments, worklogs and any user data: out of scope.' },
  { code: 'ATOMICITY', text: 'Not atomic: each item is its own plan, its own approval and its own run. There is no automated rollback and no claim that the two sites are equal afterwards.' },
]);

/** The flat recommendation change for one mapping item, or a refusal code. Both sides are validated by the SAME item glue the same-site journeys use. */
export function changeOfMapping(m: unknown): { readonly ok: true; readonly change: DeployChange } | { readonly ok: false; readonly code: string } {
  const o = flat(m); if (!o) return { ok: false, code: 'MAPPING_INVALID' };
  const extra = Object.keys(o).filter((k) => k !== 'component' && k !== 'source' && k !== 'target'); if (extra.length > 0) return { ok: false, code: 'MAPPING_UNKNOWN_FIELD' };
  const comp = s(o.component); const src = flat(o.source), tgt = flat(o.target);
  if (comp !== 'C5_PERMISSION' && comp !== 'C6_ROLE_ACTOR') return { ok: false, code: 'COMPONENT_UNSUPPORTED' };
  if (!src || !tgt) return { ok: false, code: 'MAPPING_INCOMPLETE' };
  const side = (x: Record<string, unknown>, p: 's_' | 't_'): Record<string, string> | { code: string } => {
    if (comp === 'C5_PERMISSION') { const h = flat(x.holder); if (x.op !== 'ADD_GRANT' || !h) return { code: 'ITEM_NOT_DEPLOYABLE' }; return { [`${p}schemeId`]: s(x.schemeId), [`${p}permission`]: s(x.permission), [`${p}holderType`]: s(h.type), [`${p}holderParameter`]: s(h.parameter) }; }
    if (x.op !== 'ADD_GROUP_ACTOR') return { code: 'ITEM_NOT_DEPLOYABLE' };
    return { [`${p}projectKey`]: s(x.projectKey), [`${p}roleId`]: s(x.roleId), [`${p}groupId`]: s(x.groupId) };
  };
  const a = side(src, 's_'), b = side(tgt, 't_'); if ('code' in a) return { ok: false, code: a.code }; if ('code' in b) return { ok: false, code: b.code };
  const change: DeployChange = { op: comp === 'C5_PERMISSION' ? 'DEPLOY_GRANT' : 'DEPLOY_ACTOR', ...a, ...b };
  const r = itemOfDeploy(change); if (!itemOk(r)) return { ok: false, code: r.code };
  return { ok: true, change };
}

const unprefixed = (c: Record<string, unknown>, p: 's_' | 't_', op: 'ADD_GRANT' | 'ADD_GROUP_ACTOR'): Record<string, unknown> => {
  const out: Record<string, unknown> = { op }; for (const [k, v] of Object.entries(c)) if (k.startsWith(p)) out[k.slice(2)] = v; return out;
};
/** The engine item (the mapped raw item), its plan reference, and the TARGET item a read-back checks. */
export function itemOfDeploy(change: Readonly<Record<string, unknown>> | null): ItemOutcome {
  const c = change ?? {}; const op = s(c.op); if (!DEPLOY_OPS.includes(op)) return { ok: false, code: op === '' ? 'NO_EXECUTABLE_CHANGE' : 'OPERATION_NOT_SUPPORTED_BY_THIS_JOURNEY' };
  const addOp = op === 'DEPLOY_GRANT' ? 'ADD_GRANT' : 'ADD_GROUP_ACTOR';
  const side = (p: 's_' | 't_') => { const f = unprefixed(c, p, addOp); const flatChange = op === 'DEPLOY_GRANT' ? { op: addOp, schemeId: f.schemeId, permission: f.permission, holderType: f.holderType, holderParameter: f.holderParameter } : f;
    return itemOfRecommendation({ proposal: { kind: 'DRIFT_RESTORE', subject: { id: 'x' }, change: flatChange } } as unknown as Recommendation, ADD_OPS); };
  const src = side('s_'), tgt = side('t_'); if (!itemOk(src)) return { ok: false, code: `SOURCE_${src.code}` }; if (!itemOk(tgt)) return { ok: false, code: `TARGET_${tgt.code}` };
  if (src.engineItem.component !== tgt.engineItem.component) return { ok: false, code: 'MAPPING_CHANGES_COMPONENT' };
  const mapped = { component: tgt.engineItem.component, source: src.engineItem.item, target: tgt.engineItem.item };
  return { ok: true, engineItem: mapped as unknown as EngineItem, ref: `TARGET:${tgt.ref}`, op, readItem: tgt.engineItem };
}
export const itemOfDeployRecommendation = (r: Recommendation): ItemOutcome => itemOfDeploy(r.proposal.change);
