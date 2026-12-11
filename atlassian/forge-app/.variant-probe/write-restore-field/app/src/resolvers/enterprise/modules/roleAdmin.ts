/**
 * roleAdminModule (R76 final closure, GOVB): the READ side of delegated role management, so the gadget can show WHO MAY review / approve / manage exceptions / manage remediation / audit before and after
 * an administrator grants or revokes a slot (ft_assignRole_v1 / ft_revokeRole_v1 are the writes, in the decisions module, unchanged).
 *
 *  ft_listRoles_v1   ADMIN VIEW_EVIDENCE (free floor: who holds delegated authority is evidence about the installation; a lapse never hides it)   {}   the role ledger as history:
 *                    every assignment (active, expired, revoked) newest first, bounded by the ledger cap, plus the slot catalogue (what each slot lets a delegate do, incompatible pairs, maximum duration).
 *
 * Privacy: the ledger stores opaque pseudonyms, never a Jira account id. The response carries NO pseudonym and no account id: each row has a short `personRef` (a one-way tag, equal for the same person
 * across rows) so the administrator can see that two rows belong to one person; to revoke, the administrator re-enters the person's Jira account id (the server derives the same pseudonym). An erased
 * identity shows as `personRef: "erased"`. Read only: no write, no audit event.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { ASSIGNABLE_SLOTS, ERASED_ACTOR_REF, ROLE_ASSIGNMENT_MAX_DAYS, ROLE_LEDGER_MAX_ENTRIES } from '../../../domain/enterprise/roleAssignments';
import { DELEGATED_CAPABILITY_ROLE } from '../../../domain/enterprise/sharedContracts';
import { INCOMPATIBLE_SLOT_PAIRS } from '../../../domain/enterprise/policyDefaults';
import { sha256Hex } from '../../../domain/enterprise/canonical';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const at = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const ENVELOPE = new Set(['uiReqId', 'correlationId', 'ui_req_id', 'correlation_id']);
const ISO = (ms: number): string => new Date(ms).toISOString();

/** What a slot lets a delegate do, derived from the central capability table (never restated by hand). */
export const SLOT_CAPABILITIES: Readonly<Record<string, readonly string[]>> = Object.freeze(Object.fromEntries(ASSIGNABLE_SLOTS.map((s) => [s, Object.entries(DELEGATED_CAPABILITY_ROLE).filter(([, slot]) => slot === s).map(([cap]) => cap).sort()])));

const listRoles: EnterpriseHandler = async (request, call) => {
  const payload = plain(plain(request)?.payload) ?? {};
  if (Object.keys(payload).some((k) => !ENVELOPE.has(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const roles = call.deps.roles; if (!roles) return bad(call, 'ROLE_STORE_UNAVAILABLE');
  let ledger; try { ledger = await roles.read(); } catch { return { ...bad(call, 'LEDGER_UNAVAILABLE', ['The role ledger could not be read; nothing is shown rather than a partial list.']), retryable: true }; }
  const now = call.deps.clock.nowMs();
  const assignments = [...ledger.entries].reverse().map((e) => {
    const status = e.revokedAtMs !== null ? 'REVOKED' : now >= e.expiresAtMs ? 'EXPIRED' : now < e.grantedAtMs ? 'NOT_STARTED' : 'ACTIVE';
    return {
      assignmentId: e.assignmentId, slot: e.slot, status, personRef: e.actor === ERASED_ACTOR_REF ? 'erased' : `p-${sha256Hex(e.actor).slice(0, 8)}`,
      grantedAtUtc: ISO(e.grantedAtMs), expiresAtUtc: ISO(e.expiresAtMs), revokedAtUtc: e.revokedAtMs === null ? null : ISO(e.revokedAtMs),
    };
  });
  return {
    ok: true as const, generatedAtUtc: at(call), data: {
      ledgerVersion: ledger.version, assignments, active: assignments.filter((a) => a.status === 'ACTIVE').length, capacity: { used: ledger.entries.length, max: ROLE_LEDGER_MAX_ENTRIES },
      catalogue: { slots: ASSIGNABLE_SLOTS.map((s) => ({ slot: s, allows: SLOT_CAPABILITIES[s] ?? [] })), incompatiblePairs: INCOMPATIBLE_SLOT_PAIRS.map((p) => [...p]), maxDurationDays: ROLE_ASSIGNMENT_MAX_DAYS },
      text: 'A delegate holds a slot only while an administrator-granted assignment is active; revoking or expiry takes effect on the delegate\'s very next request. Jira administrators always hold every slot. The list shows a short person reference, never an account id.',
    },
  };
};

export const roleAdminModule: EnterpriseResolverModule = {
  name: 'roleadmin',
  resolvers: { ft_listRoles_v1: listRoles },
  classification: { ft_listRoles_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } },
};
