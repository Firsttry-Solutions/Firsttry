/**
 * ACCESS SAFETY of re-creating permission grants and role actors (R77 operational execution, owner rule: a HISTORICAL signed snapshot proves historical configuration, NOT present authorisation). PURE: no I/O, no clock.
 * Before any access-granting item of a restore or of a target-side change is planned (at proposal) and again before it runs (at execution, through the engine hook that must reproduce the recorded context exactly):
 *   1. CURRENT POLICY     the installation's present restore-access policy is read: the component must be currently allowed and the permission must not be on the policy's deny list (administrator-class grants are refused by the permission capability's own precondition).
 *   2. CURRENT HOLDER     the holder named by the historical record (a group, a project role, an application role) must STILL EXIST now; a holder that no longer exists, or whose existence cannot be established, refuses the item
 *                         (re-creating access for a holder that was deleted and perhaps re-created by someone else is a new access decision, not a restoration).
 *   3. CURRENT AUTHORISATION  the acting administrator's CURRENT platform right is established by a read; an unreadable answer is a refusal.
 *   4. EFFECTIVE ACCESS   what the change would grant is recorded in the plan context (policy hash, holder standing, scheme exposure as KNOWN or UNKNOWN). Who is now a member of a group, and which projects use a scheme, ARE read live (shared
 *                         affected-project reader) and bound to the plan; group membership stays NOT read (person data): that implication stays UNKNOWN and are acknowledged in the effects list.
 * The assessment becomes part of the plan context, so the approval is bound to it; if policy, holder standing or authorisation differ at execution the context no longer matches and the run is refused (CONTEXT_CHANGED).
 * Stale-plan prevention rests on the engine: every plan item carries the digest of the live image read at proposal and execution re-reads it (drift refuses). Result verification is the engine's per-item read-back.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { Json } from './governedWriteEngine';
import type { PortOutcome } from './writePort';
import type { SchemeProjectsPort } from './schemeProjects';

export const ACCESS_COMPONENTS = Object.freeze(['C5_PERMISSION', 'C6_ROLE_ACTOR'] as const);
export type AccessComponent = typeof ACCESS_COMPONENTS[number];
export interface RestoreAccessPolicy { readonly version: string; readonly allowedComponents: readonly AccessComponent[]; readonly deniedPermissions: readonly string[] }
export type HolderKind = 'group' | 'projectRole' | 'applicationRole';
/** Reads only. Every method answers a typed outcome; a failure is a refusal of the plan, never a pass. */
export interface RestoreAccessPort {
  readPolicy(): Promise<PortOutcome<RestoreAccessPolicy>>;
  /** Does the named holder exist NOW? (a bool answer must come from a complete read; anything else is an ERROR outcome) */
  holderExistsNow(kind: HolderKind, parameter: string): Promise<PortOutcome<boolean>>;
  /** Does the acting administrator CURRENTLY hold the platform administration right? */
  actorMayAdminister(): Promise<PortOutcome<boolean>>;
  /** LIVE affected projects of a permission scheme (the shared complete-or-unknown reader). Required, fail closed, whenever the plan re-creates a permission grant. */
  readonly scheme?: SchemeProjectsPort;
}
export interface AccessItem { readonly ref: string; readonly component: AccessComponent; readonly permission: string | null; /** the permission scheme a C5 item changes (null for role actors) */ readonly schemeId?: string | null; readonly holder: { readonly kind: HolderKind; readonly parameter: string } }
export type AccessVerdict = { readonly ok: true; readonly context: Json } | { readonly ok: false; readonly code: string; readonly detail?: string };
const fail = (code: string, detail?: string): AccessVerdict => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });
const policyOk = (p: unknown): p is RestoreAccessPolicy => typeof p === 'object' && p !== null && typeof (p as RestoreAccessPolicy).version === 'string' && (p as RestoreAccessPolicy).version.length > 0 && Array.isArray((p as RestoreAccessPolicy).allowedComponents)
  && (p as RestoreAccessPolicy).allowedComponents.every((c) => (ACCESS_COMPONENTS as readonly string[]).includes(c)) && Array.isArray((p as RestoreAccessPolicy).deniedPermissions) && (p as RestoreAccessPolicy).deniedPermissions.every((x) => typeof x === 'string');

export async function assessRestoreAccess(port: RestoreAccessPort | undefined, items: readonly AccessItem[]): Promise<AccessVerdict> {
  if (items.length === 0) return { ok: true, context: null };
  if (!port) return fail('ACCESS_POLICY_UNAVAILABLE', 'NO_ACCESS_PORT');
  let pol: PortOutcome<RestoreAccessPolicy>; try { pol = await port.readPolicy(); } catch { return fail('ACCESS_POLICY_UNAVAILABLE', 'POLICY_READ_THREW'); }
  if (pol.status !== 'OK' || !policyOk(pol.value)) return fail('ACCESS_POLICY_UNAVAILABLE', pol.status === 'OK' ? 'POLICY_MALFORMED' : pol.status);
  const policy = pol.value; const denied = new Set(policy.deniedPermissions);   // administrator-class grants are refused separately by the permission capability's own precondition
  let auth: PortOutcome<boolean>; try { auth = await port.actorMayAdminister(); } catch { return fail('CURRENT_AUTHORISATION_UNKNOWN', 'READ_THREW'); }
  if (auth.status !== 'OK') return fail('CURRENT_AUTHORISATION_UNKNOWN', auth.status); if (auth.value !== true) return fail('CURRENT_AUTHORISATION_MISSING');
  const holders: { ref: string; existsNow: true }[] = [];
  // Affected projects, read LIVE for every scheme a permission grant is re-created in (same reader as access removal). Part of the plan context: a changed set refuses the run (CONTEXT_CHANGED); unreadable/incomplete refuses.
  const schemeIds = [...new Set(items.filter((i) => i.component === 'C5_PERMISSION').map((i) => i.schemeId ?? ''))].sort(); const projectsUsingScheme: Record<string, string[]> = {};
  if (schemeIds.length > 0 && !port.scheme) return fail('AFFECTED_PROJECTS_UNKNOWN', 'NO_SCHEME_READER');
  for (const id of schemeIds) {
    let u: PortOutcome<readonly string[]>; try { u = await port.scheme!.projectsUsing(id); } catch { return fail('AFFECTED_PROJECTS_UNKNOWN', 'READ_THREW'); }
    if (u.status !== 'OK') return fail('AFFECTED_PROJECTS_UNKNOWN', u.status === 'ERROR' && u.detail ? u.detail : u.status); projectsUsingScheme[id] = [...u.value].sort();
  }
  for (const it of [...items].sort((a, b) => (a.ref < b.ref ? -1 : 1))) {
    if (!policy.allowedComponents.includes(it.component)) return fail('RESTORE_POLICY_DENIES_COMPONENT', it.component);
    if (it.permission !== null && denied.has(it.permission)) return fail('RESTORE_POLICY_DENIES_PERMISSION', it.permission);
    let h: PortOutcome<boolean>; try { h = await port.holderExistsNow(it.holder.kind, it.holder.parameter); } catch { return fail('RESTORE_HOLDER_UNKNOWN', it.ref); }
    if (h.status !== 'OK') return fail('RESTORE_HOLDER_UNKNOWN', it.ref);
    if (h.value !== true) return fail('RESTORE_HOLDER_NOT_CURRENT', it.ref);
    holders.push({ ref: it.ref, existsNow: true });
  }
  const body = { policyVersion: policy.version, policyHash: sha256Hex(canonicalJson({ v: policy.version, c: [...policy.allowedComponents].sort(), d: [...denied].sort() })), authorisedNow: true, holders, membershipOfHolders: 'NOT_READ', projectsUsingScheme: schemeIds.length === 0 ? 'NOT_APPLICABLE_NO_SCHEME_GRANT' : projectsUsingScheme };
  return { ok: true, context: body as unknown as Json };
}
