/**
 * accessDeepeningModule (R77 EFFCOV-DEEPER). Administrator-only, LICENSED (live reads are new analysis, not stored evidence), read-only, no write, no new scope, nothing stored.
 *
 *  ft_getPersonAccess_v1          ADMIN_LICENSED VIEW_CAMPAIGNS  {accountId, projectKey?}          grant paths that reach ONE person through the groups Jira reports for them (live), over the newest stored deep collection.
 *  ft_getIssueSecurityOverview_v1 ADMIN_LICENSED VIEW_CAMPAIGNS  {keys?: string[<=25]} | {offset}   issue security levels visible per project (live, bounded); who is in a level is not read.
 * The account identifier is validated, used for one read and never stored, logged or returned (only a short hash reference).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { personAccess, issueSecurityOverview, groupMembers, type DeepReadPort } from '../../../infra/enterprise/deepAccessService';
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { ACCOUNT_ID, MAX_SECURITY_PROJECTS } from '../../../domain/enterprise/access/personAccess';
import { GROUP_NAME } from '../../../domain/enterprise/access/groupMembers';
import { personAccessDisplay, issueSecurityDisplay, groupMembersDisplay } from '../../../domain/enterprise/access/deepAccessDisplay';
import { sha256Hex } from '../../../domain/enterprise/canonical';
import { readerKindOfCall } from '../../../infra/enterprise/disclosureGuard';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
/**
 * S1b: these three keys join STORED grants of the latest committed run (whose collection authority is at best INVOKING_USER_UNVERIFIED) with a live read, and return run ids, collection
 * times, project keys, security level names and group member references. A delegated role holder is not a verified administrator, so they are administrator-only like the sibling
 * effective-access keys: the reader class is derived from the sealed call (never the payload) BEFORE any stored or Jira read.
 */
const NOT_ADMIN = { ok: false as const, status: 'FORBIDDEN' as const, reason: 'Jira administrator permission is required for this action.', debugCode: 'NOT_ADMINISTRATOR', retryable: false, nextStep: 'Ask a Jira administrator (Settings > User management) to open this page or to grant you the administrator permission.' };
const verifiedAdminOnly = (h: EnterpriseHandler): EnterpriseHandler => async (request, call) =>
  readerKindOfCall({ authz: call.authz, auth: call.auth as never, auditor: call.auditor }) === 'VERIFIED_ADMIN' ? h(request, call) : (NOT_ADMIN as never);
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const KEY = /^[A-Za-z][A-Za-z0-9_]{1,9}$/;
const only = (p: Json, allowed: readonly string[]) => Object.keys(p).every((k) => allowed.includes(k));
const emit = (kind: string, subjectRef: string, outcome: string) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', kind, outcome, capability: 'VIEW_CAMPAIGNS', subjectRef }));

export interface DeepAccessDeps { readPort: () => DeepReadPort }
export function createAccessDeepeningModule(deps: DeepAccessDeps): EnterpriseResolverModule {
  const person: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!only(p, ['accountId', 'projectKey'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    if (typeof p.accountId !== 'string' || !ACCOUNT_ID.test(p.accountId)) return bad(call, 'REQUEST_INVALID', ['ACCOUNT_ID_INVALID']);
    if (p.projectKey !== undefined && (typeof p.projectKey !== 'string' || !KEY.test(p.projectKey))) return bad(call, 'REQUEST_INVALID', ['PROJECT_KEY_INVALID']);
    const r = await personAccess(call.deps.kv, deps.readPort(), p.accountId, (p.projectKey as string | undefined) ?? null);
    emit('PERSON_ACCESS_READ', sha256Hex(`ft.person-ref@1\n${p.accountId}`).slice(0, 10), r.status);
    return ok(call, withFallbackDisclosure({ ...r, display: personAccessDisplay(r) }, call.deps.clock.nowMs()));
  };
  const security: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!only(p, ['keys', 'offset'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    if (p.keys !== undefined && p.offset !== undefined) return bad(call, 'REQUEST_INVALID', ['KEYS_AND_OFFSET_EXCLUSIVE']);
    if (p.keys !== undefined && (!Array.isArray(p.keys) || p.keys.length === 0 || p.keys.length > MAX_SECURITY_PROJECTS || !p.keys.every((k) => typeof k === 'string' && KEY.test(k)))) return bad(call, 'REQUEST_INVALID', ['KEYS_INVALID']);
    if (p.offset !== undefined && (!Number.isInteger(p.offset) || (p.offset as number) < 0 || (p.offset as number) % MAX_SECURITY_PROJECTS !== 0 || (p.offset as number) > 5000)) return bad(call, 'REQUEST_INVALID', ['OFFSET_INVALID']);
    const r = await issueSecurityOverview(call.deps.kv, deps.readPort(), p.keys ? [...new Set(p.keys as string[])] : null, (p.offset as number | undefined) ?? 0, () => call.deps.clock.nowMs());
    emit('ISSUE_SECURITY_READ', 'projects', r.status);
    return ok(call, withFallbackDisclosure({ ...r, display: issueSecurityDisplay(r) }, call.deps.clock.nowMs()));
  };
  const group: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!only(p, ['groupName'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    if (typeof p.groupName !== 'string' || !GROUP_NAME.test(p.groupName)) return bad(call, 'REQUEST_INVALID', ['GROUP_NAME_INVALID']);
    const r = await groupMembers(call.deps.kv, deps.readPort(), p.groupName, () => call.deps.clock.nowMs());
    emit('GROUP_MEMBERS_READ', sha256Hex(`ft.group-ref@1\n${p.groupName}`).slice(0, 10), r.status);
    return ok(call, withFallbackDisclosure({ ...r, display: groupMembersDisplay(r) }, call.deps.clock.nowMs()));
  };
  return {
    name: 'access-deepening',
    resolvers: { ft_getPersonAccess_v1: verifiedAdminOnly(person), ft_getIssueSecurityOverview_v1: verifiedAdminOnly(security), ft_getGroupMembers_v1: verifiedAdminOnly(group) },
    classification: { ft_getPersonAccess_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' }, ft_getIssueSecurityOverview_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' }, ft_getGroupMembers_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' } },
  };
}
/** Production module: the Forge adapter is loaded lazily (only an authorised administrator-context call reaches it; a dynamic import, never evaluated at module load). */
export const accessDeepeningModule: EnterpriseResolverModule = createAccessDeepeningModule({
  readPort: () => ({ get: async (path: string) => (await import('../../../infra/enterprise/deepAccessForgePort')).forgeDeepAccessReadPort().get(path) }),
});
