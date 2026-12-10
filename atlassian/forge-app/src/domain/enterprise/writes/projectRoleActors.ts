/**
 * Governed WRITE capability C6 "Project role actors" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (scope not in manifest.yml; no variant manifest).
 * Definition (design doc section 1, row C6): "Project role actors | PUT /project/{key}/role/{id} | write:project-role:jira + 6 read scopes | HIGH | Same pre-image limit" (a pre-image of members is needed to reverse).
 * This slice: add or remove ONE GROUP actor of one project role per item. Actors that are people (account ids) are REFUSED and never stored; the pre-image of a group actor is its group id, which is configuration.
 * The adapter must change exactly one actor (it must not send a full actor list, which would require reading and re-sending person actors). The exact operation is UNVERIFIED until a hosted run.
 * Removal of the last actor of a role is refused (counts of person actors are numbers only).
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import type { PortOutcome } from './writePort';

export const WRITE_CAPABILITY_PROJECT_ROLE_ACTORS = 'PROJECT_ROLE_ACTORS' as const;
export const WRITE_FLAG_PROJECT_ROLE_ACTORS = 'ENTERPRISE_WRITE_PROJECT_ROLE_ACTORS' as const;
export const ROLE_MAX_ITEMS_PER_EXECUTION = 5;
export const ROLE_MAX_ITEMS_PER_DAY = 25;
export interface RoleView { readonly exists: boolean; readonly name: string; readonly groupActorPresent: boolean; readonly groupActorCount: number; readonly personActorCount: number; readonly actorsDigest: string }
export interface ProjectRoleWritePort {
  readRole(projectKey: string, roleId: string, groupId: string): Promise<PortOutcome<RoleView>>;
  addGroupActor(projectKey: string, roleId: string, groupId: string, idempotencyKey: string): Promise<PortOutcome<null>>;
  removeGroupActor(projectKey: string, roleId: string, groupId: string, idempotencyKey: string): Promise<PortOutcome<null>>;
}
interface ActorChange { readonly op: 'ADD_GROUP_ACTOR' | 'REMOVE_GROUP_ACTOR'; readonly projectKey: string; readonly roleId: string; readonly groupId: string }
const asChange = (i: TargetItem): ActorChange => i.change as unknown as ActorChange;
export const ROLE_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'ACCESS_CHANGE', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'Project role membership feeds permission schemes, issue security and notification schemes: changing an actor can change access across the project at once.' },
  { code: 'PERSON_ACTORS_NOT_HANDLED', status: 'VERIFIED', source: 'CODE', text: 'Individual people in the role are neither read nor changed; only group actors can be planned, and a person actor is refused. Person actors count toward the last-actor guard as a number only.' },
  { code: 'DEPENDENT_SCHEMES', status: 'UNKNOWN', source: null, text: 'Which schemes, workflow conditions, automation rules and filters reference the role is not read; their behaviour may change.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the role membership. The inverse is the exact group actor recorded in the plan, run as a new governed plan.' },
] as const);
const KEY = /^[A-Z][A-Z0-9_]{1,9}$/; const ID = /^[0-9]{1,10}$/; const GROUP = /^[A-Za-z0-9 _.:\-]{1,100}$/; const PERSON_KEYS = ['accountId', 'user', 'userId', 'users', 'email', 'actorUsers'];
export function normaliseRoleItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw)) return { ok: false, code: 'ITEM_INVALID' };
  if (Object.keys(raw).some((k) => PERSON_KEYS.includes(k))) return { ok: false, code: 'PERSON_ACTOR_REFUSED' };
  if (!hasOnlyKeys(raw, ['op', 'projectKey', 'roleId', 'groupId'])) return { ok: false, code: 'ITEM_INVALID' };
  const { op, projectKey, roleId, groupId } = raw;
  if (op !== 'ADD_GROUP_ACTOR' && op !== 'REMOVE_GROUP_ACTOR') return { ok: false, code: 'OP_UNSUPPORTED' };
  if (typeof projectKey !== 'string' || !KEY.test(projectKey)) return { ok: false, code: 'PROJECT_KEY_INVALID' };
  if (typeof roleId !== 'string' || !ID.test(roleId)) return { ok: false, code: 'ROLE_ID_INVALID' };
  if (typeof groupId !== 'string' || !GROUP.test(groupId)) return { ok: false, code: 'GROUP_INVALID' };
  const change: Json = { op, projectKey, roleId, groupId };
  return { ok: true, item: { ref: `project:${projectKey}:role:${roleId}:group:${groupId.replace(/ /g, '_')}`, change, label: '' } };
}
const spec: CapabilitySpec<ProjectRoleWritePort> = {
  capability: WRITE_CAPABILITY_PROJECT_ROLE_ACTORS, keyStem: 'ProjectRoleActors', flag: WRITE_FLAG_PROJECT_ROLE_ACTORS, auditPrefix: 'WRITE_PROJECT_ROLE_ACTORS', nounPlural: 'project role group actors', risk: 'HIGH',
  capPerExecution: ROLE_MAX_ITEMS_PER_EXECUTION, capPerDay: ROLE_MAX_ITEMS_PER_DAY, effects: ROLE_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: ['write:project-role:jira'], read: ['UNVERIFIED_SET: 6 granular read scopes, see design doc section 1'], rejectedClassic: ['manage:jira-project'], note: 'Not in manifest.yml; no variant manifest exists.' },
  rollbackStatement: 'Exact reversal of each applied group actor change (newest first) derived from the plan. FirstTry does not run it from this capability: it is a new governed plan. It restores the group actor only; person actors were never read or changed. This is not a backup of the project role.',
  normalise(raw: unknown): Normalised { const items: TargetItem[] = []; for (const r of (raw as { items: readonly unknown[] }).items) { const n = normaliseRoleItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); } return { ok: true, items }; },
  async read(port, item): Promise<PortOutcome<TargetImage>> {
    const c = asChange(item); const r = await port.readRole(c.projectKey, c.roleId, c.groupId); if (r.status !== 'OK') return r; const v = r.value;
    return { status: 'OK', value: { exists: v.exists, label: v.name, image: { groupActorPresent: v.groupActorPresent, groupActors: v.groupActorCount, personActors: v.personActorCount, actorsDigest: v.actorsDigest } } };
  },
  precondition(item, live): string | null {
    const c = asChange(item); const im = live.image as { groupActorPresent: boolean; groupActors: number; personActors: number };
    if (c.op === 'ADD_GROUP_ACTOR') return im.groupActorPresent ? 'ALREADY_APPLIED' : null;
    if (!im.groupActorPresent) return 'ACTOR_NOT_PRESENT';
    return im.groupActors + im.personActors <= 1 ? 'LAST_ACTOR_REFUSED' : null;
  },
  isApplied(item, live): boolean { const present = (live.image as { groupActorPresent: boolean }).groupActorPresent; return asChange(item).op === 'ADD_GROUP_ACTOR' ? present : !present; },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = asChange(item); return c.op === 'ADD_GROUP_ACTOR' ? port.addGroupActor(c.projectKey, c.roleId, c.groupId, key) : port.removeGroupActor(c.projectKey, c.roleId, c.groupId, key); },
  inverse(item) {
    const c = asChange(item); const add = c.op === 'REMOVE_GROUP_ACTOR';
    return { operation: add ? 'ADD_GROUP_ACTOR' : 'REMOVE_GROUP_ACTOR', jiraOperation: add ? `POST /rest/api/3/project/${c.projectKey}/role/${c.roleId} (group actor)` : `DELETE /rest/api/3/project/${c.projectKey}/role/${c.roleId} (group actor)`, requiresScope: 'write:project-role:jira',
      manualAlternative: 'A project administrator changes the role members in Project settings > People.', verifyBy: `GET /rest/api/3/project/${c.projectKey}/role/${c.roleId} ${add ? 'lists' : 'no longer lists'} the group actor` };
  },
};
export const projectRoleEngine = createGovernedEngine(spec);
export { spec as projectRoleSpec };
