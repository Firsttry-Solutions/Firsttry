/**
 * Drift detection (E04; requirements D01 to D05, D11): the difference between two COMMITTED, COMPARABLE evidence descriptors.
 *
 * What is claimed and what is not (every rule pinned by a test):
 *   - ADDED / REMOVED / CHANGED items, each with a DIRECTION (WIDENED = more access or exposure, NARROWED, NEUTRAL, UNDETERMINED), only for a pair that passes
 *     Lane 1's `isEvidencePairComparable` AND whose five coverage datasets are COMPLETE and FRESH on BOTH sides in the descriptors themselves. A pair that fails the
 *     gate is NOT_COMPARABLE and produces NO claim: only notices.
 *   - MISSING DATA IS NEVER A REMOVAL. A project whose permission data was not read on one side yields an INCOMPLETE_EVIDENCE notice, not grant removals. A project
 *     that is no longer LISTED to the collecting identity, where the listing is not complete, is LOST_VISIBILITY, never "removed". REMOVED needs both sides COMPLETE.
 *   - Categories of non-claims (notices): INCOMPLETE_EVIDENCE (a side is insufficient), UNSUPPORTED_COMPARISON (different context, schema, hash kind, not chronological,
 *     same snapshot, tampered or uncommitted descriptor), LOST_VISIBILITY (project IDs that were listed before and are not now, with the dataset states that explain why).
 *   - Project identity is the Jira project ID; a key change is a CHANGED label item, and the same key on a different ID is a different project.
 *   - Counts-only fields (direct user grants, role user actors, account totals, global admin count) say "count changed, not who" (D06): no person is identified.
 *   - Deterministic: sorted items, stable ids, `driftHash` over (from hash, to hash, items, notices); the output is bounded (`MAX_DRIFT_ITEMS`) and says when it was
 *     truncated; the summary counts are computed before truncation.
 * Pure: no clock, no storage. The inputs are descriptors of COMMITTED runs only.
 */
import { authorityOfRef } from '../collection/authority';
import { contentHashOf, sha256Hex, type JsonValue } from '../canonical';
import { isEvidencePairComparable, isEvidenceSufficient } from '../evidenceRef';
import { COVERAGE_DATASETS } from '../../../resolvers/coverage';
import { validateDescriptor, type CommittedEvidenceDescriptor, type PermissionFacts, type SubsetProjectAccess } from './comparableSubset';
import type { DatasetName } from '../evidenceRef';

export const MAX_DRIFT_ITEMS = 5000;
export const MAX_DRIFT_NOTICES = 500;
export type DriftChange = 'ADDED' | 'REMOVED' | 'CHANGED';
export type DriftDirection = 'WIDENED' | 'NARROWED' | 'NEUTRAL' | 'UNDETERMINED';
export type DriftEntity =
  | 'PROJECT' | 'PROJECT_KEY_LABEL' | 'PROJECT_NAME' | 'PROJECT_STYLE' | 'PROJECT_PRIVACY' | 'SCHEME_ASSIGNMENT' | 'ANYONE_GRANT' | 'ANY_LOGGED_IN_GRANT' | 'CUSTOMER_PORTAL_GRANT'
  | 'APPLICATION_ROLE_GRANT' | 'GROUP_GRANT' | 'ROLE_GRANT' | 'DYNAMIC_HOLDER' | 'DIRECT_USER_GRANTS' | 'ROLE_USER_ACTORS' | 'ADMIN_GROUP' | 'ACCOUNT_TOTAL' | 'GLOBAL_ADMIN_COUNT';
export type Permission = 'BROWSE_PROJECTS' | 'ADMINISTER_PROJECTS';
export const COUNTS_ONLY_LIMITATION = 'COUNT_CHANGED_NOT_WHO: Jira evidence stores counts for people, not identities.';

export interface DriftItem {
  readonly id: string;
  readonly change: DriftChange;
  readonly entity: DriftEntity;
  readonly direction: DriftDirection;
  readonly projectId: string | null;
  readonly permission: Permission | null;
  readonly subject: string | null;
  readonly before: JsonValue | null;
  readonly after: JsonValue | null;
  readonly limitation: string | null;
}
export type NoticeCategory = 'LOST_VISIBILITY' | 'INCOMPLETE_EVIDENCE' | 'UNSUPPORTED_COMPARISON';
export interface DriftNotice { readonly category: NoticeCategory; readonly code: string; readonly projectId: string | null; readonly dataset: DatasetName | null }
export interface DriftSummary { readonly added: number; readonly removed: number; readonly changed: number; readonly widened: number; readonly narrowed: number }
export interface DriftResult {
  readonly schemaVersion: 1;
  readonly status: 'COMPARED' | 'NOT_COMPARABLE';
  readonly fromSnapshotId: string | null;
  readonly toSnapshotId: string | null;
  readonly fromHash: string | null;
  readonly toHash: string | null;
  readonly items: readonly DriftItem[];
  readonly itemsTruncated: boolean;
  readonly omittedItems: number;
  readonly notices: readonly DriftNotice[];
  readonly noticesTruncated: boolean;
  readonly summary: DriftSummary;
  readonly visibility: { readonly olderListedCount: number; readonly newerListedCount: number; readonly lostCount: number; readonly gainedCount: number } | null;
  readonly limitations: readonly string[];
  readonly driftHash: string;
}
export const DRIFT_LIMITATIONS: readonly string[] = Object.freeze([
  'Drift is computed between two committed evidence runs of the same collection context, both complete and fresh for every coverage dataset; it describes what changed in what the FirstTry app could read, not who changed it or when between the two collections.',
  'People are represented by counts only: a changed count says that the number changed, not which accounts.',
  'A project that is not listed in a run is not necessarily deleted: archived and deleted projects are not covered, and listing depends on the collecting identity.',
]);

const sortStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const itemId = (p: { change: string; entity: string; projectId: string | null; permission: string | null; subject: string | null }): string => `drf_${sha256Hex([p.entity, p.projectId ?? '', p.permission ?? '', p.subject ?? '', p.change].join('|')).slice(0, 32)}`;

function mk(i: Omit<DriftItem, 'id' | 'limitation'> & { limitation?: string | null }): DriftItem {
  const base = { ...i, limitation: i.limitation ?? null };
  return Object.freeze({ id: itemId(base), ...base });
}

// ---- gate ----------------------------------------------------------------------------------------------------------------------------------------

export function datasetsNotCompleteFresh(d: CommittedEvidenceDescriptor): DatasetName[] {
  return COVERAGE_DATASETS.filter(k => d.datasets[k].state !== 'COMPLETE' || d.datasets[k].freshness !== 'FRESH');
}

function notComparable(older: CommittedEvidenceDescriptor | null, newer: CommittedEvidenceDescriptor | null, notices: DriftNotice[], visibility: DriftResult['visibility']): DriftResult {
  const sorted = [...notices].sort((a, b) => sortStr(`${a.category}|${a.code}|${a.projectId ?? ''}|${a.dataset ?? ''}`, `${b.category}|${b.code}|${b.projectId ?? ''}|${b.dataset ?? ''}`));
  const kept = sorted.slice(0, MAX_DRIFT_NOTICES);
  const body = { status: 'NOT_COMPARABLE' as const, fromHash: older?.subsetHash ?? null, toHash: newer?.subsetHash ?? null, items: [] as DriftItem[], notices: kept };
  return Object.freeze({
    schemaVersion: 1 as const, status: 'NOT_COMPARABLE' as const, fromSnapshotId: older?.ref.snapshotId ?? null, toSnapshotId: newer?.ref.snapshotId ?? null, fromHash: body.fromHash, toHash: body.toHash,
    items: [], itemsTruncated: false, omittedItems: 0, notices: kept, noticesTruncated: sorted.length > kept.length, summary: { added: 0, removed: 0, changed: 0, widened: 0, narrowed: 0 }, visibility,
    limitations: DRIFT_LIMITATIONS, driftHash: contentHashOf(body),
  });
}

/** Project IDs that were LISTED before and are not now (and the reverse), from the subsets. Only meaningful for same-context runs. */
function visibilityOf(older: CommittedEvidenceDescriptor, newer: CommittedEvidenceDescriptor): { view: NonNullable<DriftResult['visibility']>; lost: string[] } {
  const o = new Set(older.subset.projects.map(p => p.projectId)), n = new Set(newer.subset.projects.map(p => p.projectId));
  const lost = [...o].filter(id => !n.has(id)).sort(sortStr);
  const gained = [...n].filter(id => !o.has(id));
  return { view: { olderListedCount: o.size, newerListedCount: n.size, lostCount: lost.length, gainedCount: gained.length }, lost };
}

// ---- the diff ------------------------------------------------------------------------------------------------------------------------------------

const PERMS: ReadonlyArray<[Permission, 'browse' | 'administer']> = [['BROWSE_PROJECTS', 'browse'], ['ADMINISTER_PROJECTS', 'administer']];

function diffSet(out: DriftItem[], entity: DriftEntity, projectId: string, permission: Permission, before: readonly string[], after: readonly string[]): void {
  const b = new Set(before), a = new Set(after);
  for (const x of after) if (!b.has(x)) out.push(mk({ change: 'ADDED', entity, direction: 'WIDENED', projectId, permission, subject: x, before: null, after: x }));
  for (const x of before) if (!a.has(x)) out.push(mk({ change: 'REMOVED', entity, direction: 'NARROWED', projectId, permission, subject: x, before: x, after: null }));
}
function diffFlag(out: DriftItem[], entity: DriftEntity, projectId: string, permission: Permission, before: boolean, after: boolean, narrowerIsTrue = false): void {
  if (before === after) return;
  const widened = narrowerIsTrue ? !after : after;
  out.push(mk({ change: after ? 'ADDED' : 'REMOVED', entity, direction: widened ? 'WIDENED' : 'NARROWED', projectId, permission, subject: null, before, after }));
}
function diffCount(out: DriftItem[], entity: DriftEntity, projectId: string, permission: Permission, before: number, after: number): void {
  if (before === after) return;
  out.push(mk({ change: 'CHANGED', entity, direction: after > before ? 'WIDENED' : 'NARROWED', projectId, permission, subject: null, before, after, limitation: COUNTS_ONLY_LIMITATION }));
}

const EMPTY: PermissionFacts = { anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0 };

function diffPermission(out: DriftItem[], projectId: string, permission: Permission, b: PermissionFacts, a: PermissionFacts): void {
  diffFlag(out, 'ANYONE_GRANT', projectId, permission, b.anyone, a.anyone);
  diffFlag(out, 'ANY_LOGGED_IN_GRANT', projectId, permission, b.anyLoggedIn, a.anyLoggedIn);
  if (b.customerPortalOnly !== a.customerPortalOnly) out.push(mk({ change: a.customerPortalOnly ? 'ADDED' : 'REMOVED', entity: 'CUSTOMER_PORTAL_GRANT', direction: 'UNDETERMINED', projectId, permission, subject: null, before: b.customerPortalOnly, after: a.customerPortalOnly }));
  diffSet(out, 'APPLICATION_ROLE_GRANT', projectId, permission, b.applicationRoles, a.applicationRoles);
  diffSet(out, 'ROLE_GRANT', projectId, permission, b.roles, a.roles);
  diffSet(out, 'DYNAMIC_HOLDER', projectId, permission, b.dynamicHolders, a.dynamicHolders);
  diffSet(out, 'GROUP_GRANT', projectId, permission, b.groups.map(g => `${g.name}|${g.via}`), a.groups.map(g => `${g.name}|${g.via}`));
  diffCount(out, 'DIRECT_USER_GRANTS', projectId, permission, b.directUserGrants, a.directUserGrants);
  diffCount(out, 'ROLE_USER_ACTORS', projectId, permission, b.roleUserActors, a.roleUserActors);
}

function diffSubsets(older: CommittedEvidenceDescriptor, newer: CommittedEvidenceDescriptor, notices: DriftNotice[]): DriftItem[] {
  const out: DriftItem[] = [];
  const op = new Map(older.subset.projects.map(p => [p.projectId, p])), np = new Map(newer.subset.projects.map(p => [p.projectId, p]));
  const oa = new Map(older.subset.projectAccess.map(a => [a.projectId, a])), na = new Map(newer.subset.projectAccess.map(a => [a.projectId, a]));

  for (const [id, o] of op) {
    const n = np.get(id);
    if (!n) { out.push(mk({ change: 'REMOVED', entity: 'PROJECT', direction: 'NEUTRAL', projectId: id, permission: null, subject: o.keyLabel, before: o.keyLabel, after: null, limitation: 'NOT_LISTED_ON_COMPLETE_LISTING: deleted, archived, moved or no longer listed; both listings were complete.' })); continue; }
    if (o.keyLabel !== n.keyLabel) out.push(mk({ change: 'CHANGED', entity: 'PROJECT_KEY_LABEL', direction: 'NEUTRAL', projectId: id, permission: null, subject: null, before: o.keyLabel, after: n.keyLabel }));
    if (o.name !== n.name) out.push(mk({ change: 'CHANGED', entity: 'PROJECT_NAME', direction: 'NEUTRAL', projectId: id, permission: null, subject: null, before: o.name, after: n.name }));
    if (o.style !== n.style) out.push(mk({ change: 'CHANGED', entity: 'PROJECT_STYLE', direction: 'UNDETERMINED', projectId: id, permission: null, subject: null, before: o.style, after: n.style }));
    if (o.isPrivate !== n.isPrivate && o.isPrivate !== null && n.isPrivate !== null) out.push(mk({ change: 'CHANGED', entity: 'PROJECT_PRIVACY', direction: n.isPrivate ? 'NARROWED' : 'WIDENED', projectId: id, permission: null, subject: null, before: o.isPrivate, after: n.isPrivate }));
    if (o.schemeId !== n.schemeId) out.push(mk({ change: 'CHANGED', entity: 'SCHEME_ASSIGNMENT', direction: 'UNDETERMINED', projectId: id, permission: null, subject: null, before: o.schemeId, after: n.schemeId }));
  }
  for (const [id, n] of np) if (!op.has(id)) out.push(mk({ change: 'ADDED', entity: 'PROJECT', direction: 'NEUTRAL', projectId: id, permission: null, subject: n.keyLabel, before: null, after: n.keyLabel }));

  // Grants: compared only where the permission data was READ on both sides; a project NEW in the newer run is compared against "no grants" only if its data was read.
  const listedBoth = [...np.keys()].filter(id => op.has(id));
  for (const id of listedBoth) {
    const a = oa.get(id), b = na.get(id);
    if (!a || !b) { notices.push({ category: 'INCOMPLETE_EVIDENCE', code: 'PROJECT_ACCESS_NOT_READ_ON_ONE_SIDE', projectId: id, dataset: 'projectSchemeMapping' }); continue; }
    for (const [perm, key] of PERMS) diffPermission(out, id, perm, a[key], b[key]);
  }
  for (const [id, b] of na) {
    if (op.has(id)) continue;
    for (const [perm, key] of PERMS) diffPermission(out, id, perm, EMPTY, (b as SubsetProjectAccess)[key]);
  }
  for (const [id] of np) if (!op.has(id) && !na.has(id)) notices.push({ category: 'INCOMPLETE_EVIDENCE', code: 'NEW_PROJECT_ACCESS_NOT_READ', projectId: id, dataset: 'projectSchemeMapping' });

  const og = new Set(older.subset.adminGroups), ng = new Set(newer.subset.adminGroups);
  for (const g of newer.subset.adminGroups) if (!og.has(g)) out.push(mk({ change: 'ADDED', entity: 'ADMIN_GROUP', direction: 'WIDENED', projectId: null, permission: null, subject: g, before: null, after: g }));
  for (const g of older.subset.adminGroups) if (!ng.has(g)) out.push(mk({ change: 'REMOVED', entity: 'ADMIN_GROUP', direction: 'NARROWED', projectId: null, permission: null, subject: g, before: g, after: null }));

  const ot = older.subset.totals, nt = newer.subset.totals;
  if (ot.accounts !== null && nt.accounts !== null && ot.accounts !== nt.accounts) out.push(mk({ change: 'CHANGED', entity: 'ACCOUNT_TOTAL', direction: 'NEUTRAL', projectId: null, permission: null, subject: 'all', before: ot.accounts, after: nt.accounts, limitation: COUNTS_ONLY_LIMITATION }));
  for (const t of [...new Set([...Object.keys(ot.accountsByType), ...Object.keys(nt.accountsByType)])].sort(sortStr)) {
    const b = ot.accountsByType[t] ?? 0, a = nt.accountsByType[t] ?? 0;
    if (b !== a) out.push(mk({ change: 'CHANGED', entity: 'ACCOUNT_TOTAL', direction: 'NEUTRAL', projectId: null, permission: null, subject: t, before: b, after: a, limitation: COUNTS_ONLY_LIMITATION }));
  }
  if (ot.globalAdmins !== null && nt.globalAdmins !== null && ot.globalAdmins !== nt.globalAdmins) out.push(mk({ change: 'CHANGED', entity: 'GLOBAL_ADMIN_COUNT', direction: nt.globalAdmins > ot.globalAdmins ? 'WIDENED' : 'NARROWED', projectId: null, permission: null, subject: null, before: ot.globalAdmins, after: nt.globalAdmins, limitation: COUNTS_ONLY_LIMITATION }));
  return out;
}

/**
 * Compare two committed evidence descriptors. Never throws for hostile input: an invalid, uncommitted, truncated, legacy, tampered or incomparable pair is a
 * NOT_COMPARABLE result with notices and NO drift claim.
 */
export function computeDrift(olderIn: unknown, newerIn: unknown): DriftResult {
  const notices: DriftNotice[] = [];
  const vo = validateDescriptor(olderIn), vn = validateDescriptor(newerIn);
  const unsupported = (code: string) => notices.push({ category: 'UNSUPPORTED_COMPARISON', code, projectId: null, dataset: null });
  if (!vo.ok) unsupported(`OLDER_DESCRIPTOR_INVALID:${(vo.errors ?? [])[0] ?? 'UNKNOWN'}`.slice(0, 100));
  if (!vn.ok) unsupported(`NEWER_DESCRIPTOR_INVALID:${(vn.errors ?? [])[0] ?? 'UNKNOWN'}`.slice(0, 100));
  if (!vo.ok || !vn.ok) return notComparable(vo.ok ? vo.value : null, vn.ok ? vn.value : null, notices, null);
  const older = vo.value, newer = vn.value;

  // Gate 1: Lane 1's pair rule (both sufficient for DRIFT_COMPARE, same context, schema and hash kind, chronological, not the same snapshot).
  const pair = isEvidencePairComparable(older.ref, newer.ref);
  for (const r of pair.reasons) {
    if (r.code === 'OLDER_INSUFFICIENT' || r.code === 'NEWER_INSUFFICIENT') {
      const side = r.code === 'OLDER_INSUFFICIENT' ? 'OLDER' : 'NEWER';
      for (const why of isEvidenceSufficient(side === 'OLDER' ? older.ref : newer.ref, 'DRIFT_COMPARE').reasons) notices.push({ category: 'INCOMPLETE_EVIDENCE', code: `${side}_${why.code}`, projectId: null, dataset: why.dataset });
    } else unsupported(r.code);
  }
  // Gate 2: the descriptors themselves must agree with their references (a reference cannot claim more than its datasets), and the reference must be bound to the subset.
  for (const [side, d] of [['OLDER', older], ['NEWER', newer]] as const) {
    if (d.ref.hashKind !== 'CONTENT_HASH') unsupported(`${side}_HASH_KIND_NOT_CONTENT_HASH`);
    else if (d.ref.contentHash !== d.subsetHash) unsupported(`${side}_CONTENT_HASH_DOES_NOT_MATCH_SUBSET`);
    for (const k of datasetsNotCompleteFresh(d)) notices.push({ category: 'INCOMPLETE_EVIDENCE', code: `${side}_DATASET_NOT_COMPLETE_AND_FRESH`, projectId: null, dataset: k });
  }
  const gateOpen = pair.comparable && notices.length === 0;
  if (!gateOpen) {
    // Visibility analysis for same-context runs: which project IDs stopped being listed. It is a signal about coverage, never a removal.
    let visibility: DriftResult['visibility'] = null;
    if (older.ref.collectionContext === newer.ref.collectionContext && authorityOfRef(older.ref) === authorityOfRef(newer.ref) && older.datasets.projects.freshness === 'FRESH' && newer.datasets.projects.freshness === 'FRESH' && newer.datasets.projects.state !== 'FAILED' && older.datasets.projects.state !== 'FAILED') {
      const v = visibilityOf(older, newer);
      visibility = v.view;
      for (const id of v.lost) notices.push({ category: 'LOST_VISIBILITY', code: 'PROJECT_NO_LONGER_LISTED', projectId: id, dataset: 'projects' });
    }
    return notComparable(older, newer, dedupe(notices), visibility);
  }

  const items = diffSubsets(older, newer, notices);
  const sorted = [...items].sort((a, b) => sortStr(`${a.entity}|${a.projectId ?? ''}|${a.permission ?? ''}|${a.subject ?? ''}|${a.change}`, `${b.entity}|${b.projectId ?? ''}|${b.permission ?? ''}|${b.subject ?? ''}|${b.change}`));
  const kept = sorted.slice(0, MAX_DRIFT_ITEMS);
  const summary: DriftSummary = {
    added: sorted.filter(i => i.change === 'ADDED').length, removed: sorted.filter(i => i.change === 'REMOVED').length, changed: sorted.filter(i => i.change === 'CHANGED').length,
    widened: sorted.filter(i => i.direction === 'WIDENED').length, narrowed: sorted.filter(i => i.direction === 'NARROWED').length,
  };
  const nots = dedupe(notices).slice(0, MAX_DRIFT_NOTICES);
  const body = { status: 'COMPARED' as const, fromHash: older.subsetHash, toHash: newer.subsetHash, items: kept, notices: nots };
  const v = visibilityOf(older, newer);
  return Object.freeze({
    schemaVersion: 1 as const, status: 'COMPARED' as const, fromSnapshotId: older.ref.snapshotId, toSnapshotId: newer.ref.snapshotId, fromHash: older.subsetHash, toHash: newer.subsetHash,
    items: kept, itemsTruncated: sorted.length > kept.length, omittedItems: sorted.length - kept.length, notices: nots, noticesTruncated: dedupe(notices).length > nots.length, summary, visibility: v.view,
    limitations: DRIFT_LIMITATIONS, driftHash: contentHashOf(body),
  });
}

function dedupe(n: DriftNotice[]): DriftNotice[] {
  const seen = new Set<string>(); const out: DriftNotice[] = [];
  for (const x of n) { const k = `${x.category}|${x.code}|${x.projectId ?? ''}|${x.dataset ?? ''}`; if (!seen.has(k)) { seen.add(k); out.push(x); } }
  return out;
}

/** True when the result makes a claim about change (only a COMPARED result does). Consumers must never render NOT_COMPARABLE as "no change". */
export const makesDriftClaim = (r: DriftResult): boolean => r.status === 'COMPARED';

/** CR-06a: the documented, deterministic direction rule of every entity (shown to customers beside drift results). A test pins that every DriftEntity has exactly one rule and the engine yields only the directions listed. */
export const DIRECTION_RULES: Readonly<Record<DriftEntity, { readonly rule: string; readonly directions: readonly DriftDirection[] }>> = Object.freeze({
  PROJECT: { rule: 'A project appearing or disappearing from the listing is NEUTRAL: it says nothing about access.', directions: ['NEUTRAL'] },
  PROJECT_KEY_LABEL: { rule: 'A key change is NEUTRAL.', directions: ['NEUTRAL'] }, PROJECT_NAME: { rule: 'A name change is NEUTRAL.', directions: ['NEUTRAL'] },
  PROJECT_STYLE: { rule: 'A style change (classic/team-managed) is UNDETERMINED: its effect on access is not read.', directions: ['UNDETERMINED'] },
  PROJECT_PRIVACY: { rule: 'Public to private is NARROWED; private to public is WIDENED. Only when both sides state it.', directions: ['WIDENED', 'NARROWED'] },
  SCHEME_ASSIGNMENT: { rule: 'Moving a project to another permission scheme is UNDETERMINED: the two schemes are compared by their grants in the same result, not by this item.', directions: ['UNDETERMINED'] },
  ANYONE_GRANT: { rule: 'Anonymous access added is WIDENED, removed is NARROWED, per permission.', directions: ['WIDENED', 'NARROWED'] },
  ANY_LOGGED_IN_GRANT: { rule: 'Any-logged-in access added is WIDENED, removed is NARROWED.', directions: ['WIDENED', 'NARROWED'] },
  CUSTOMER_PORTAL_GRANT: { rule: 'Customer-portal-only holder changes are UNDETERMINED (a different audience, not clearly more or less).', directions: ['UNDETERMINED'] },
  APPLICATION_ROLE_GRANT: { rule: 'An application role gaining the permission is WIDENED, losing it NARROWED.', directions: ['WIDENED', 'NARROWED'] },
  GROUP_GRANT: { rule: 'A group gaining the permission (directly or via a role) is WIDENED, losing it NARROWED. Group membership is not read.', directions: ['WIDENED', 'NARROWED'] },
  ROLE_GRANT: { rule: 'A project role gaining the permission is WIDENED, losing it NARROWED. Role actors are compared as counts only.', directions: ['WIDENED', 'NARROWED'] },
  DYNAMIC_HOLDER: { rule: 'A dynamic holder (assignee, reporter, lead, custom field) added is WIDENED, removed NARROWED.', directions: ['WIDENED', 'NARROWED'] },
  DIRECT_USER_GRANTS: { rule: 'A higher count of directly granted people is WIDENED, a lower count NARROWED. Counts only: who is not known.', directions: ['WIDENED', 'NARROWED'] },
  ROLE_USER_ACTORS: { rule: 'A higher count of people in holding roles is WIDENED, lower NARROWED. Counts only.', directions: ['WIDENED', 'NARROWED'] },
  ADMIN_GROUP: { rule: 'A group added to the administrator groups is WIDENED, removed NARROWED.', directions: ['WIDENED', 'NARROWED'] },
  ACCOUNT_TOTAL: { rule: 'Account totals are NEUTRAL: a count of accounts is not access.', directions: ['NEUTRAL'] },
  GLOBAL_ADMIN_COUNT: { rule: 'More global administrators is WIDENED, fewer NARROWED. Counts only.', directions: ['WIDENED', 'NARROWED'] },
});
export const DIRECTION_NOT_EVALUATED: readonly string[] = Object.freeze([
  'Direction is a fixed rule per kind of change (see the rules); it is not a risk score and not a judgement that a change was wrong.',
  'Permissions other than browse and administer, issue-level security, and membership of groups are not read, so changes there get no direction.',
  'A change between the two collection times is shown; who made it and when inside that window is not known.',
  'Inventory snapshots (fields, groups, issue types, schemes) hold no grants, so a field or issue-type change has no widened/narrowed direction.',
]);
