/**
 * WS6 (XP22 rank 6) Entra ID role-shape MAPPERS + stale-privilege policy over fake fixtures. FIXTURE CONTRACT ONLY; no platform support is claimed (verdict DEFER / NO-GO standalone).
 * learn.microsoft.com is NOT reachable from this session; shapes come from priv/xplat/entra_id_feasibility.md (earlier-session verification, NOT re-fetched now):
 *  - GET /roleManagement/directory/roleAssignments                      {value:[{id,principalId,roleDefinitionId,directoryScopeId,appScopeId}]}   active assignments, no provenance field => source=UNKNOWN
 *  - GET /roleManagement/directory/roleEligibilityScheduleInstances      {value:[{id,principalId,roleDefinitionId,directoryScopeId,appScopeId,startDateTime,endDateTime,memberType}]}  memberType Direct|Group|Inherited => known provenance
 *  - GET /roleManagement/directory/roleDefinitions                      {value:[{id,displayName,isBuiltIn,templateId,isPrivileged?}]}   UNVERIFIED: the isPrivileged property
 *  - GET /users?$select=id,signInActivity                               signInActivity{lastSignInDateTime,lastNonInteractiveSignInDateTime,lastSuccessfulSignInDateTime}; needs P1/P2 + AuditLog.Read.All; absent = UNKNOWN
 * Roles assigned to a group or service principal are NOT resolved (only users in the supplied user list): they are skipped and disclosed, never mapped to a person.
 * Privacy: object ids become platform-qualified pseudonyms; names and UPNs are never copied.
 */
import { derivePlatformActor, makeResourceRef, type Coverage } from '../contracts';
import type { ActorHmac } from '../../enterprise/actorRef';
import { parseUtcIso } from '../../enterprise/canonical';
import type { GrantMapResult, GrantProvenance, NormalisedGrant } from '../normalised';
import { ownField as own, sortGrants } from '../normalised';

export const ENTRA_MAX_RECORDS = 10_000;
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const SCOPE_ID = /^\/[A-Za-z0-9/_.-]{0,200}$/;
export interface RoleDef { readonly id: string; readonly name: string; readonly isPrivileged: boolean | null }
export interface SignIn { readonly lastSignInUtc: string | null; readonly known: boolean }
export interface EntraMapContext { readonly tenant: string; readonly nowUtc: string; readonly hmac: ActorHmac; readonly roles: ReadonlyMap<string, RoleDef>; /** Object ids (lower case) of users resolved by the user list. */ readonly userIds: ReadonlySet<string> }

export function parseRoleDefinitions(body: unknown): Map<string, RoleDef> {
  const m = new Map<string, RoleDef>(); const v = own(body, 'value'); if (!Array.isArray(v)) return m;
  for (const r of v.slice(0, 2000)) { const o = obj(r); const id = own(o, 'id'); const n = own(o, 'displayName'); if (!o || typeof id !== 'string' || !GUID.test(id) || typeof n !== 'string' || n.length === 0 || n.length > 120) continue; const p = own(o, 'isPrivileged'); m.set(id.toLowerCase(), { id: id.toLowerCase(), name: n, isPrivileged: typeof p === 'boolean' ? p : null }); }
  return m;
}
/** Users with an object id; signInActivity absent (no P1/P2 licence or no permission) is UNKNOWN, a present object with all-null times is "never signed in". */
export function parseUsersSignIn(body: unknown): { users: Map<string, SignIn>; skipped: number } {
  const users = new Map<string, SignIn>(); let skipped = 0; const v = own(body, 'value'); if (!Array.isArray(v)) return { users, skipped };
  for (const r of v.slice(0, ENTRA_MAX_RECORDS)) {
    const o = obj(r); const id = own(o, 'id'); if (!o || typeof id !== 'string' || !GUID.test(id)) { skipped++; continue; }
    const s = obj(own(o, 'signInActivity'));
    if (!s) { users.set(id.toLowerCase(), { lastSignInUtc: null, known: false }); continue; }
    const times = ['lastSuccessfulSignInDateTime', 'lastSignInDateTime', 'lastNonInteractiveSignInDateTime'].map((k) => own(s, k)).map((x) => (typeof x === 'string' && parseUtcIso(x) !== null ? x : null));
    const pick = times[0] ?? [times[1], times[2]].filter((x): x is string => x !== null).sort().pop() ?? null;
    users.set(id.toLowerCase(), { lastSignInUtc: pick, known: true });
  }
  return { users, skipped };
}

const PROV: Record<string, GrantProvenance> = { Direct: 'DIRECT', Group: 'GROUP', Inherited: 'INHERITED' };
export function mapRoleGrants(kind: 'ACTIVE_ASSIGNMENTS' | 'ELIGIBLE_INSTANCES', body: unknown, c: EntraMapContext): GrantMapResult {
  const v = own(body, 'value'); if (!Array.isArray(v)) return { grants: [], skipped: 0, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const reasons = new Set<string>(); const grants: NormalisedGrant[] = []; let skipped = 0;
  const rows = v.length > ENTRA_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), v.slice(0, ENTRA_MAX_RECORDS)) : v;
  for (const r of rows) {
    const o = obj(r); const pid = own(o, 'principalId'); const rd = own(o, 'roleDefinitionId'); const sc = own(o, 'directoryScopeId');
    if (!o || typeof pid !== 'string' || !GUID.test(pid) || typeof rd !== 'string' || !GUID.test(rd) || typeof sc !== 'string' || !SCOPE_ID.test(sc)) { skipped++; continue; }
    if (!c.userIds.has(pid.toLowerCase())) { reasons.add('PRINCIPAL_NOT_A_KNOWN_USER'); continue; }
    let source: GrantProvenance = 'UNKNOWN';
    if (kind === 'ELIGIBLE_INSTANCES') { const mt = own(o, 'memberType'); source = typeof mt === 'string' && Object.prototype.hasOwnProperty.call(PROV, mt) ? PROV[mt] : 'UNKNOWN'; }
    const def = c.roles.get(rd.toLowerCase());
    grants.push(Object.freeze({ platform: 'ENTRA_ID', principal: derivePlatformActor('ENTRA_ID', c.tenant, pid.toLowerCase(), c.hmac), resource: makeResourceRef('ENTRA_ID', c.tenant, 'ROLE', 'entra.role_scope', `${rd.toLowerCase()}@${sc}`, def?.name ?? null), effectiveLevel: def?.name ?? rd.toLowerCase(), source, activation: kind === 'ACTIVE_ASSIGNMENTS' ? 'ACTIVE' : 'ELIGIBLE', dataset: kind === 'ACTIVE_ASSIGNMENTS' ? 'role-assignments' : 'role-eligibility-instances', observedAtUtc: c.nowUtc, coverage: 'COMPLETE' as Coverage }));
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED');
  const coverage: Coverage = reasons.size === 0 ? 'COMPLETE' : grants.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  return { grants: sortGrants(grants).map((g) => (coverage === 'COMPLETE' ? g : { ...g, coverage })), skipped, coverage, reasons: [...reasons].sort() };
}

export interface StaleFinding { readonly code: 'STANDING_PRIVILEGE' | 'STALE_PRIVILEGE' | 'SIGNIN_ACTIVITY_UNKNOWN'; readonly principalRef: string; readonly role: string }
export interface StalePolicyInput { readonly grants: readonly NormalisedGrant[]; readonly roles: ReadonlyMap<string, RoleDef>; /** principal object id (lower case) -> sign-in; keyed by the SAME object id used to derive the pseudonym. */ readonly signIns: ReadonlyMap<string, SignIn>; readonly hmac: ActorHmac; readonly tenant: string; readonly asOfUtc: string; readonly staleDays: number }
/** Findings for ACTIVE grants of roles flagged isPrivileged===true. ELIGIBLE grants are not standing privilege. Roles with unknown classification are not flagged and are counted in `unclassifiedRoles`. */
export function evaluateStalePrivilege(i: StalePolicyInput): { findings: StaleFinding[]; unclassifiedRoles: number } {
  const asOf = parseUtcIso(i.asOfUtc); if (asOf === null || !Number.isSafeInteger(i.staleDays) || i.staleDays < 1 || i.staleDays > 3650) throw new Error('POLICY_INPUT_INVALID');
  const byRef = new Map<string, SignIn>(); for (const [oid, s] of i.signIns) byRef.set((derivePlatformActor('ENTRA_ID', i.tenant, oid, i.hmac).actor as { ref: string }).ref, s);
  const defByName = new Map<string, RoleDef>(); for (const d of i.roles.values()) defByName.set(d.name, d);
  const out: StaleFinding[] = []; const unclassified = new Set<string>();
  for (const g of i.grants) {
    if (g.activation !== 'ACTIVE') continue;
    const d = defByName.get(g.effectiveLevel); if (!d || d.isPrivileged === null) { unclassified.add(g.effectiveLevel); continue; } if (!d.isPrivileged) continue;
    const ref = (g.principal.actor as { ref: string }).ref; out.push({ code: 'STANDING_PRIVILEGE', principalRef: ref, role: g.effectiveLevel });
    const s = byRef.get(ref);
    if (!s || !s.known) out.push({ code: 'SIGNIN_ACTIVITY_UNKNOWN', principalRef: ref, role: g.effectiveLevel });
    else if (s.lastSignInUtc === null || (parseUtcIso(s.lastSignInUtc) as number) <= asOf - i.staleDays * 86_400_000) out.push({ code: 'STALE_PRIVILEGE', principalRef: ref, role: g.effectiveLevel });
  }
  out.sort((a, b) => (`${a.principalRef}|${a.role}|${a.code}` < `${b.principalRef}|${b.role}|${b.code}` ? -1 : 1));
  return { findings: out, unclassifiedRoles: unclassified.size };
}
