/**
 * Governed WRITE capability C8 "Filter / dashboard owner and share fixes" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (scopes not in manifest.yml; no variant manifest).
 * Definition (design doc section 1, row C8): "Filter / dashboard owner and share fixes | PUT /filter/{id}/owner, PUT /dashboard/{id} | write:filter:jira + read; write:dashboard:jira + read | MEDIUM | Pre-image of owner/share only".
 * This slice: REMOVE ONE share (global, any logged-in user, group, project, project role) from a filter or dashboard: it only NARROWS exposure, and its exact inverse is the recorded share descriptor (configuration).
 * OWNER CHANGE is NOT implemented: it needs the new owner's account id (person data) and records the previous owner (person data): BLOCKED_BY_PERMISSION_DECISION plus a privacy decision; any item that names an owner is refused.
 * Widening a share is not expressible. The exact Jira operation (the owner endpoint cited in the design does not remove shares) is UNVERIFIED until a hosted run.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import type { PortOutcome } from './writePort';

export const WRITE_CAPABILITY_FILTER_DASHBOARD = 'FILTER_DASHBOARD' as const;
export const WRITE_FLAG_FILTER_DASHBOARD = 'ENTERPRISE_WRITE_FILTER_DASHBOARD' as const;
export const SHARE_MAX_ITEMS_PER_EXECUTION = 10;
export const SHARE_MAX_ITEMS_PER_DAY = 50;
export const SHARE_TYPES = Object.freeze(['global', 'authenticated', 'group', 'project', 'projectRole'] as const);
export type ShareKind = 'FILTER' | 'DASHBOARD';
export interface ShareDescriptor { readonly type: typeof SHARE_TYPES[number]; readonly parameter: string | null }
export interface SharesView { readonly exists: boolean; readonly name: string; readonly sharePresent: boolean; readonly shareCount: number; readonly sharesDigest: string }
/** Reads plus exactly one write (remove one share). No add-share, owner or delete method exists. */
export interface FilterDashboardWritePort {
  readShares(kind: ShareKind, objectId: string, share: ShareDescriptor): Promise<PortOutcome<SharesView>>;
  removeShare(kind: ShareKind, objectId: string, share: ShareDescriptor, idempotencyKey: string): Promise<PortOutcome<null>>;
}
interface ShareChange { readonly kind: ShareKind; readonly objectId: string; readonly share: ShareDescriptor }
const asChange = (i: TargetItem): ShareChange => i.change as unknown as ShareChange;
export const SHARE_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'VISIBILITY_NARROWED', status: 'VERIFIED', source: 'CODE', text: 'Removing a share hides the filter or dashboard from the people it was shared with; boards, subscriptions and gadgets that use it may stop showing data for them.' },
  { code: 'OWNER_UNCHANGED', status: 'VERIFIED', source: 'CODE', text: 'The owner is neither read nor changed; owner changes are refused (person data, pending a privacy decision).' },
  { code: 'DEPENDENTS', status: 'UNKNOWN', source: null, text: 'Which boards, dashboards, subscriptions and automation rules depend on the share is not read; their behaviour may change.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the filter or dashboard. The inverse is the exact share recorded in the plan, run as a new governed plan.' },
] as const);
const ID = /^[0-9]{1,10}$/; const PARAM = /^[A-Za-z0-9 _.:\-]{1,100}$/; const OWNER_KEYS = ['owner', 'ownerAccountId', 'accountId', 'newOwner'];
export function normaliseShareItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw)) return { ok: false, code: 'ITEM_INVALID' };
  if (raw.op === 'CHANGE_OWNER' || Object.keys(raw).some((k) => OWNER_KEYS.includes(k))) return { ok: false, code: 'OWNER_CHANGE_BLOCKED' };
  if (!hasOnlyKeys(raw, ['op', 'kind', 'objectId', 'share'])) return { ok: false, code: 'ITEM_INVALID' };
  if (raw.op !== 'REMOVE_SHARE') return { ok: false, code: 'OP_UNSUPPORTED' };
  if (raw.kind !== 'FILTER' && raw.kind !== 'DASHBOARD') return { ok: false, code: 'KIND_INVALID' };
  if (typeof raw.objectId !== 'string' || !ID.test(raw.objectId)) return { ok: false, code: 'OBJECT_ID_INVALID' };
  const s = raw.share; if (!isPlainObject(s) || !hasOnlyKeys(s, ['type', 'parameter'])) return { ok: false, code: 'SHARE_INVALID' };
  if (!(SHARE_TYPES as readonly unknown[]).includes(s.type)) return { ok: false, code: 'SHARE_TYPE_REFUSED' };
  const needsParam = s.type === 'group' || s.type === 'project' || s.type === 'projectRole';
  if (needsParam ? typeof s.parameter !== 'string' || !PARAM.test(s.parameter) : s.parameter !== undefined && s.parameter !== null) return { ok: false, code: 'SHARE_INVALID' };
  const parameter = needsParam ? (s.parameter as string) : null;
  const change: Json = { op: 'REMOVE_SHARE', kind: raw.kind, objectId: raw.objectId, share: { type: s.type as string, parameter } };
  return { ok: true, item: { ref: `${raw.kind.toLowerCase()}:${raw.objectId}:share:${s.type}:${(parameter ?? '').replace(/ /g, '_')}`, change, label: '' } };
}
const spec: CapabilitySpec<FilterDashboardWritePort> = {
  capability: WRITE_CAPABILITY_FILTER_DASHBOARD, keyStem: 'FilterDashboard', flag: WRITE_FLAG_FILTER_DASHBOARD, auditPrefix: 'WRITE_FILTER_DASHBOARD', nounPlural: 'filter and dashboard shares', risk: 'HIGH',
  capPerExecution: SHARE_MAX_ITEMS_PER_EXECUTION, capPerDay: SHARE_MAX_ITEMS_PER_DAY, effects: SHARE_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: ['write:filter:jira', 'write:dashboard:jira'], read: ['UNVERIFIED_SET: filter and dashboard read scopes, see design doc section 1'], rejectedClassic: ['write:jira-work'], note: 'Not in manifest.yml; no variant manifest exists. Owner change additionally needs a privacy decision.' },
  rollbackStatement: 'Exact reversal of each removed share (newest first) derived from the plan: the same share added again. FirstTry does not run it from this capability: it is a new governed plan. It restores the share only, not any view or subscription state. This is not a backup of the filter or dashboard.',
  normalise(raw: unknown): Normalised { const items: TargetItem[] = []; for (const r of (raw as { items: readonly unknown[] }).items) { const n = normaliseShareItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); } return { ok: true, items }; },
  async read(port, item): Promise<PortOutcome<TargetImage>> {
    const c = asChange(item); const r = await port.readShares(c.kind, c.objectId, c.share); if (r.status !== 'OK') return r; const v = r.value;
    return { status: 'OK', value: { exists: v.exists, label: v.name, image: { sharePresent: v.sharePresent, shares: v.shareCount, sharesDigest: v.sharesDigest } } };
  },
  precondition(_item, live): string | null { return (live.image as { sharePresent: boolean }).sharePresent ? null : 'SHARE_NOT_PRESENT'; },
  isApplied(_item, live): boolean { return !(live.image as { sharePresent: boolean }).sharePresent; },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = asChange(item); return port.removeShare(c.kind, c.objectId, c.share, key); },
  inverse(item) {
    const c = asChange(item); const base = c.kind === 'FILTER' ? 'filter' : 'dashboard';
    return { operation: 'ADD_SHARE', jiraOperation: `PUT /rest/api/3/${base}/${c.objectId} (share permission re-added; exact operation UNVERIFIED)`, requiresScope: c.kind === 'FILTER' ? 'write:filter:jira' : 'write:dashboard:jira',
      manualAlternative: `The ${base} owner or a Jira administrator shares the ${base} again from its sharing settings.`, verifyBy: `GET /rest/api/3/${base}/${c.objectId} lists the share` };
  },
};
export const filterDashboardEngine = createGovernedEngine(spec);
export { spec as filterDashboardSpec };
