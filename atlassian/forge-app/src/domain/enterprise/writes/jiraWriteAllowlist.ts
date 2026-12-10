/**
 * Jira WRITE adapter contract: ONE operation allowlist for the governed write capabilities C1-C9 (R77; docs/enterprise/WRITE_SCOPE_ASSESSMENT_R77.md). PURE: no I/O, no clock, no @forge import, no HTTP.
 * A Forge granular scope cannot be narrowed to one operation (the same `delete:field:jira` that authorises `POST /field/{id}/trash` also authorises `DELETE /field/{id}`), so the only barrier inside the app is the request
 * allowlist. This module is the single, tested statement of it: every permitted request (method, path pattern, query keys, body yes/no, the documented granular scopes) and a transport wrapper that throws BEFORE the
 * inner transport is called when a request is not on the list for the capability. Nothing here is wired: no adapter in `src/` uses it, the scopes it names are in no shipped manifest, and `variants/` adapters are unchanged.
 * Scope names and operations were read from the Jira Cloud platform OpenAPI document (`x-atlassian-oauth2-scopes`, state Beta) on 2026-12-10: see the assessment document, section 1.
 */
export type WriteCapabilityId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8' | 'C9';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
export interface AllowedOperation {
  readonly id: string;
  readonly capability: WriteCapabilityId;
  readonly method: HttpMethod;
  readonly path: RegExp;
  /** Allowed query keys and the value shape each must match. Any other key is refused. */
  readonly query: Readonly<Record<string, RegExp>>;
  readonly body: boolean;
  /** When set, a body must be a plain object whose keys are all in this list (e.g. `updateDraftIfNeeded` is not). */
  readonly bodyKeys?: readonly string[];
  readonly kind: 'WRITE' | 'READ';
  /** Documented granular scopes (Beta) the operation needs together. */
  readonly scopes: readonly string[];
}
const N = '[0-9]{1,10}'; const PKEY = '[A-Z][A-Z0-9_]{1,9}'; const CF = 'customfield_[0-9]{1,10}';
const NAME = /^[A-Za-z0-9 _.:-]{1,100}$/; const GID = /^[A-Za-z0-9-]{1,64}$/; const PAGE = /^[0-9]{1,3}$/;
const R = (re: string): RegExp => new RegExp(`^/rest/api/3/${re}$`);
const op = (capability: WriteCapabilityId, id: string, method: HttpMethod, path: RegExp, scopes: readonly string[], o: { query?: Record<string, RegExp>; body?: boolean; bodyKeys?: readonly string[] } = {}): AllowedOperation =>
  Object.freeze({ id, capability, method, path, scopes: Object.freeze([...scopes]), query: Object.freeze(o.query ?? {}), body: o.body ?? false, bodyKeys: o.bodyKeys, kind: method === 'GET' ? 'READ' : 'WRITE' } as AllowedOperation);

const FIELD_READ_OPS = (c: WriteCapabilityId): AllowedOperation[] => [
  op(c, `${c}_READ_FIELD_ACTIVE`, 'GET', R('field/search'), ['read:field:jira', 'read:field-configuration:jira'], { query: { id: new RegExp(`^${CF}$`), maxResults: PAGE } }),
  op(c, `${c}_READ_FIELD_TRASHED`, 'GET', R('field/search/trashed'), ['read:field:jira', 'read:field-configuration:jira', 'read:user:jira'], { query: { id: new RegExp(`^${CF}$`), maxResults: PAGE } }),
  op(c, `${c}_READ_FIELD_CONTEXTS`, 'GET', R(`field/${CF}/context`), ['read:field:jira', 'read:custom-field-contextual-configuration:jira'], { query: { maxResults: PAGE } }),
  op(c, `${c}_READ_FIELD_PROJECTS`, 'GET', R(`field/${CF}/association/project`), ['read:field:jira', 'read:field-configuration:jira'], { query: { maxResults: PAGE } }),
  op(c, `${c}_READ_FIELD_SCREENS`, 'GET', R(`field/${CF}/screens`), ['read:screen:jira', 'read:screen-tab:jira', 'read:project:jira', 'read:avatar:jira', 'read:project-category:jira'], { query: { maxResults: PAGE } }),
];
const PERM_READS = ['read:application-role:jira', 'read:field:jira', 'read:group:jira', 'read:permission:jira', 'read:project-role:jira', 'read:user:jira'];
const ROLE_READS = ['read:user:jira', 'read:group:jira', 'read:project-role:jira', 'read:project:jira', 'read:avatar:jira', 'read:project-category:jira'];
const WFS_READS = ['read:workflow-scheme:jira', 'read:workflow:jira', 'read:application-role:jira', 'read:avatar:jira', 'read:group:jira', 'read:issue-type:jira', 'read:project-category:jira', 'read:project:jira', 'read:user:jira'];
const SCREEN_READS = ['read:project:jira', 'read:screen:jira', 'read:avatar:jira', 'read:project-category:jira'];
const SHARE_READS = ['read:group:jira', 'read:project:jira', 'read:project-role:jira', 'read:user:jira', 'read:application-role:jira', 'read:avatar:jira', 'read:issue-type-hierarchy:jira', 'read:issue-type:jira', 'read:project-category:jira', 'read:project-version:jira', 'read:project.component:jira'];

export const JIRA_WRITE_ALLOWLIST: readonly AllowedOperation[] = Object.freeze([
  // C1 create one corrective task (the implemented slice). The remote link (POST issue/{key}/remotelink) and label edit (PUT issue/{key}) of the design row are NOT implemented and therefore NOT allowlisted: add them with their adapter and a variant-scope change.
  op('C1', 'C1_CREATE_ISSUE', 'POST', R('issue'), ['write:issue:jira', 'write:comment:jira', 'write:comment.property:jira', 'write:attachment:jira', 'read:issue:jira'], { body: true }),
  // C2 restore one trashed custom field
  ...FIELD_READ_OPS('C2'),
  op('C2', 'C2_RESTORE_FIELD', 'POST', R(`field/${CF}/restore`), ['write:field:jira']),
  // C3 trash one custom field. PERMANENT DELETE (DELETE /field/{id}) is NOT on the list although `delete:field:jira` authorises it.
  ...FIELD_READ_OPS('C3'),
  op('C3', 'C3_TRASH_FIELD', 'POST', R(`field/${CF}/trash`), ['delete:field:jira']),
  // C4 HELD: no operation at all (owner privacy decision on member pre-images). Group endpoints are listed as refused below.
  // C5 add or remove ONE grant of a permission scheme
  op('C5', 'C5_READ_GRANTS', 'GET', R(`permissionscheme/${N}/permission`), PERM_READS),
  op('C5', 'C5_ADD_GRANT', 'POST', R(`permissionscheme/${N}/permission`), ['write:permission:jira', ...PERM_READS], { body: true }),
  op('C5', 'C5_REMOVE_GRANT', 'DELETE', R(`permissionscheme/${N}/permission/${N}`), ['delete:permission:jira']),
  // C6 add or remove ONE group actor of one project role of one project
  op('C6', 'C6_READ_ROLE', 'GET', R(`project/${PKEY}/role/${N}`), ROLE_READS),
  op('C6', 'C6_ADD_GROUP_ACTOR', 'POST', R(`project/${PKEY}/role/${N}`), ['write:project-role:jira', ...ROLE_READS], { body: true, bodyKeys: ['groupId'] }),
  op('C6', 'C6_REMOVE_GROUP_ACTOR', 'DELETE', R(`project/${PKEY}/role/${N}`), ['delete:project-role:jira'], { query: { groupId: GID } }),
  // C7 create one screen; map one issue type to an existing workflow in an UNUSED workflow scheme (the domain refuses used schemes; `updateDraftIfNeeded` is refused by bodyKeys)
  op('C7', 'C7_READ_SCREENS', 'GET', R('screens'), SCREEN_READS, { query: { maxResults: PAGE, startAt: PAGE, queryString: NAME } }),
  op('C7', 'C7_CREATE_SCREEN', 'POST', R('screens'), ['write:screen:jira', ...SCREEN_READS], { body: true }),
  op('C7', 'C7_READ_WORKFLOW_SCHEME', 'GET', R(`workflowscheme/${N}`), WFS_READS),
  op('C7', 'C7_MAP_WORKFLOW', 'PUT', R(`workflowscheme/${N}/workflow`), ['write:workflow-scheme:jira', ...WFS_READS], { query: { workflowName: NAME }, body: true, bodyKeys: ['workflow', 'issueTypes', 'defaultMapping'] }),
  // C8 remove one share from a filter (the filter OWNER must make the call: documented) or from a dashboard (PUT replaces the whole dashboard: see assessment)
  op('C8', 'C8_READ_FILTER_SHARES', 'GET', R(`filter/${N}/permission`), ['read:filter:jira', ...SHARE_READS]),
  op('C8', 'C8_REMOVE_FILTER_SHARE', 'DELETE', R(`filter/${N}/permission/${N}`), ['write:filter:jira']),
  op('C8', 'C8_READ_DASHBOARD', 'GET', R(`dashboard/${N}`), ['read:dashboard:jira', ...SHARE_READS]),
  op('C8', 'C8_REPLACE_DASHBOARD_SHARES', 'PUT', R(`dashboard/${N}`), ['write:dashboard:jira', 'read:dashboard:jira', ...SHARE_READS], { body: true }),
  // C9 composition: re-creating operations only (restore a field, add a grant, add a group actor); no removing operation, no C7/C8 operation
  ...FIELD_READ_OPS('C9'),
  op('C9', 'C9_RESTORE_FIELD', 'POST', R(`field/${CF}/restore`), ['write:field:jira']),
  op('C9', 'C9_READ_GRANTS', 'GET', R(`permissionscheme/${N}/permission`), PERM_READS),
  op('C9', 'C9_ADD_GRANT', 'POST', R(`permissionscheme/${N}/permission`), ['write:permission:jira', ...PERM_READS], { body: true }),
  op('C9', 'C9_READ_ROLE', 'GET', R(`project/${PKEY}/role/${N}`), ROLE_READS),
  op('C9', 'C9_ADD_GROUP_ACTOR', 'POST', R(`project/${PKEY}/role/${N}`), ['write:project-role:jira', ...ROLE_READS], { body: true, bodyKeys: ['groupId'] }),
]);

/** Operations the granted scopes ALSO authorise but that no capability may ever call. Documentation and test fixture: refusal does not depend on this list (anything not on the allowlist is refused). */
export const EXPLICITLY_REFUSED: readonly { readonly method: HttpMethod; readonly path: string; readonly because: string }[] = Object.freeze([
  { method: 'DELETE', path: '/rest/api/3/field/customfield_10001', because: 'permanent field deletion; delete:field:jira also authorises it (C3 authority risk)' },
  { method: 'DELETE', path: '/rest/api/3/field/customfield_10001/context/10000', because: 'delete a field context; delete:field:jira' },
  { method: 'PUT', path: '/rest/api/3/field/customfield_10001', because: 'edit a field; write:field:jira' },
  { method: 'POST', path: '/rest/api/3/field', because: 'create a field; write:field:jira' },
  { method: 'PUT', path: '/rest/api/3/project/ABC/role/10002', because: 'REPLACES all actors of a role, including persons; write:project-role:jira' },
  { method: 'POST', path: '/rest/api/3/role/10002/actors', because: 'default role actors; write:project-role:jira' },
  { method: 'DELETE', path: '/rest/api/3/role/10002', because: 'delete a global project role; delete:project-role:jira' },
  { method: 'PUT', path: '/rest/api/3/permissionscheme/10000', because: 'rewrite a whole scheme; write:permission-scheme:jira (not requested)' },
  { method: 'POST', path: '/rest/api/3/workflowscheme/10000/draft/publish', because: 'publish a workflow scheme draft; write:workflow-scheme:jira' },
  { method: 'PUT', path: '/rest/api/3/workflowscheme/10000', because: 'rewrite a whole workflow scheme; write:workflow-scheme:jira' },
  { method: 'PUT', path: '/rest/api/3/screens/10000', because: 'edit an existing screen; write:screen:jira' },
  { method: 'PUT', path: '/rest/api/3/filter/10000/owner', because: 'filter owner change (person data); write:filter:jira' },
  { method: 'POST', path: '/rest/api/3/filter/10000/permission', because: 'widening a share; write:filter:jira' },
  { method: 'DELETE', path: '/rest/api/3/filter/10000', because: 'delete a filter; delete:filter:jira / write:jira-work' },
  { method: 'DELETE', path: '/rest/api/3/dashboard/10000', because: 'delete a dashboard; delete:dashboard:jira' },
  { method: 'POST', path: '/rest/api/3/group/user', because: 'C4 HELD: group membership (person data)' },
  { method: 'DELETE', path: '/rest/api/3/group/user', because: 'C4 HELD: group membership (person data)' },
  { method: 'DELETE', path: '/rest/api/3/group', because: 'C4 HELD: group deletion' },
]);

export interface JiraWriteRequest { readonly method: HttpMethod; readonly path: string; readonly query?: Readonly<Record<string, string>>; readonly body?: unknown }
export interface JiraWriteResponse { readonly status: number; readonly headers?: { get(name: string): string | null }; json?(): Promise<unknown> }
/** The ONLY thing an adapter may use to reach Jira. A real implementation (Forge `asUser().requestJira`) is a later slice; tests use a fake. */
export type JiraWriteTransport = (req: JiraWriteRequest) => Promise<JiraWriteResponse>;
export type RefusalCode = 'CAPABILITY_HELD' | 'CAPABILITY_UNKNOWN' | 'METHOD_OR_PATH_NOT_ALLOWED' | 'QUERY_NOT_ALLOWED' | 'BODY_NOT_ALLOWED' | 'BODY_REQUIRED' | 'REQUEST_MALFORMED';
export type Decision = { readonly allowed: true; readonly op: AllowedOperation } | { readonly allowed: false; readonly code: RefusalCode };
export class JiraWriteRefused extends Error { constructor(readonly code: RefusalCode) { super(`JIRA_WRITE_REFUSED:${code}`); } }

const CAPS: readonly string[] = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9'];
const MAX_PATH = 200;
export function checkRequest(capability: string, req: JiraWriteRequest): Decision {
  if (!CAPS.includes(capability)) return { allowed: false, code: 'CAPABILITY_UNKNOWN' };
  if (capability === 'C4') return { allowed: false, code: 'CAPABILITY_HELD' };
  if (!req || typeof req.path !== 'string' || typeof req.method !== 'string' || req.path.length > MAX_PATH || /[\s%?#\\]/.test(req.path) || Array.from(req.path).some((ch) => ch.charCodeAt(0) <= 0x1f) || req.path.includes('..')) return { allowed: false, code: 'REQUEST_MALFORMED' };
  const cands = JIRA_WRITE_ALLOWLIST.filter((o) => o.capability === capability && o.method === req.method && o.path.test(req.path));
  if (cands.length === 0) return { allowed: false, code: 'METHOD_OR_PATH_NOT_ALLOWED' };
  const o = cands[0];
  const q = req.query ?? {};
  for (const [k, v] of Object.entries(q)) { const re = Object.prototype.hasOwnProperty.call(o.query, k) ? o.query[k] : undefined; if (!re || typeof v !== 'string' || !re.test(v)) return { allowed: false, code: 'QUERY_NOT_ALLOWED' }; }
  if (o.method === 'DELETE' && o.id === 'C6_REMOVE_GROUP_ACTOR' && Object.keys(q).join() !== 'groupId') return { allowed: false, code: 'QUERY_NOT_ALLOWED' };   // exactly one group id, never a user
  if (o.id === 'C7_MAP_WORKFLOW' && Object.keys(q).join() !== 'workflowName') return { allowed: false, code: 'QUERY_NOT_ALLOWED' };
  if (req.body !== undefined && !o.body) return { allowed: false, code: 'BODY_NOT_ALLOWED' };
  if (req.body === undefined && o.body) return { allowed: false, code: 'BODY_REQUIRED' };
  if (o.bodyKeys && req.body !== undefined) {
    const b = req.body as Record<string, unknown> | null;
    if (typeof b !== 'object' || b === null || Array.isArray(b) || Object.keys(b).some((k) => !o.bodyKeys!.includes(k))) return { allowed: false, code: 'BODY_NOT_ALLOWED' };
    if (o.id.endsWith('_ADD_GROUP_ACTOR') && !(Array.isArray(b.groupId) && b.groupId.length === 1 && typeof b.groupId[0] === 'string' && GID.test(b.groupId[0] as string))) return { allowed: false, code: 'BODY_NOT_ALLOWED' };   // exactly one GROUP id, never a user
  }
  return { allowed: true, op: o };
}

/** Wraps a transport so that a request outside the capability's allowlist throws BEFORE the inner transport is touched. */
export function allowlistedTransport(capability: WriteCapabilityId, inner: JiraWriteTransport): JiraWriteTransport {
  return async (req) => { const d = checkRequest(capability, req); if ('code' in d) throw new JiraWriteRefused(d.code); return inner(req); };
}

/** Scope set a capability needs, derived from its allowlist (the variant manifest must equal it for write and delete scopes). */
export function scopesFor(capability: WriteCapabilityId): { readonly write: readonly string[]; readonly delete: readonly string[]; readonly read: readonly string[] } {
  const all = [...new Set(JIRA_WRITE_ALLOWLIST.filter((o) => o.capability === capability).flatMap((o) => o.scopes))].sort();
  return { write: all.filter((s) => s.startsWith('write:')), delete: all.filter((s) => s.startsWith('delete:')), read: all.filter((s) => s.startsWith('read:')) };
}
