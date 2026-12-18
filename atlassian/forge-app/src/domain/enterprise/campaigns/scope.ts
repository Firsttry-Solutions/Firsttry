/**
 * Campaign scope selection and its resolution against a COMMITTED evidence descriptor.
 *
 * Scope = project IDs (or all projects in the descriptor) x grant kinds x finding types. Resolution is deterministic and total: every grant or finding the
 * scope selects either becomes a review item or is reported in `excluded` with a reason. Items on evidence that is not sufficient for BASELINE_FOR_DECISION
 * (legacy, partial, truncated history, missing project identity, a dataset that is not COMPLETE) are produced but flagged NOT_REVIEWABLE with the reasons:
 * they are never silently included as reviewable and never silently dropped. A scope that resolves to zero items is reported (`zeroItems`), not turned
 * into an empty campaign.
 */
import { containsDirectIdentifier } from '../actorRef';
import { compileStrict, contentHashOf, fail, sha256Hex, cloneJson, type JsonValue, type Validation } from '../canonical';
import { isEvidenceSufficient } from '../evidenceRef';
import { FINDING_TYPES, GRANT_KINDS, GRANT_KIND_ITEM_TYPE, type FindingType, type GrantKind, type ReviewItemType } from './types';
import { validateDescriptor, type GrantHolders, type ReviewEvidenceDescriptor } from './evidenceDescriptor';

/** One item is one KVS write: bounded so materialisation fits the platform's per-minute write limit in resumable batches. */
export const MAX_CAMPAIGN_ITEMS = 1000;
export const MAX_SCOPE_PROJECT_IDS = 1000;

export interface CampaignScope { readonly projectIds: readonly string[] | null; readonly grantKinds: readonly GrantKind[]; readonly findingTypes: readonly FindingType[] }

const checkScope = compileStrict({
  type: 'object', additionalProperties: false, required: ['projectIds', 'grantKinds', 'findingTypes'],
  properties: {
    projectIds: { anyOf: [{ type: 'null' }, { type: 'array', minItems: 1, maxItems: MAX_SCOPE_PROJECT_IDS, items: { type: 'string', pattern: '^[0-9]{1,20}$' } }] },
    grantKinds: { type: 'array', maxItems: GRANT_KINDS.length, items: { enum: [...GRANT_KINDS] } },
    findingTypes: { type: 'array', maxItems: FINDING_TYPES.length, items: { enum: [...FINDING_TYPES] } },
  },
});

/** Validate and normalise (sorted, de-duplicated). An empty selection (no grant kind and no finding type) is refused. */
export function validateScope(input: unknown): Validation<CampaignScope> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('SCOPE_INVALID_SHAPE');
  const errors = checkScope(input);
  if (errors.length > 0) return fail(...errors);
  const s = cloneJson(input) as { projectIds: string[] | null; grantKinds: GrantKind[]; findingTypes: FindingType[] };
  if (s.grantKinds.length === 0 && s.findingTypes.length === 0) return fail('SCOPE_EMPTY_SELECTION');
  const uniq = <T extends string>(a: T[]): T[] => [...new Set(a)].sort();
  if (s.projectIds && new Set(s.projectIds).size !== s.projectIds.length) return fail('SCOPE_DUPLICATE_PROJECT_ID');
  return { ok: true, value: Object.freeze({ projectIds: s.projectIds ? uniq(s.projectIds) : null, grantKinds: uniq(s.grantKinds), findingTypes: uniq(s.findingTypes) }) };
}

export interface ResolvedItem {
  readonly itemKey: string;
  readonly type: ReviewItemType;
  readonly projectId: string | null;
  readonly evidenceSupport: { readonly [k: string]: JsonValue };
  readonly reviewable: boolean;
  readonly notReviewableReasons: readonly string[];
  /** Team-managed project: indicative evidence only. */
  readonly indicative: boolean;
}
export interface ExcludedSubject { readonly reason: string; readonly projectId: string | null }
export interface ScopeResolution {
  readonly items: readonly ResolvedItem[];
  readonly excluded: readonly ExcludedSubject[];
  readonly unknownProjectIds: readonly string[];
  readonly itemSetHash: string;
  readonly reviewableCount: number;
  readonly notReviewableCount: number;
  readonly zeroItems: boolean;
  readonly evidenceReasons: readonly string[];
}

const h16 = (s: string): string => sha256Hex(s).slice(0, 16);
const safeLabel = (name: string): { label: string; withheld: boolean } => (containsDirectIdentifier(name) ? { label: `[label withheld:${h16(name).slice(0, 8)}]`, withheld: true } : { label: name, withheld: false });
const PERM = { browse: 'BROWSE_PROJECTS', administer: 'ADMINISTER_PROJECTS' } as const;
const PCODE = { browse: 'B', administer: 'A' } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Resolve a validated scope against a descriptor. Fails (value-level) only on invalid input or a scope that is too large. */
export function resolveScope(descriptorInput: unknown, scopeInput: unknown): Validation<ScopeResolution> {
  const d = validateDescriptor(descriptorInput);
  if (!d.ok) return fail(...d.errors);
  const s = validateScope(scopeInput);
  if (!s.ok) return fail(...s.errors);
  const desc: ReviewEvidenceDescriptor = d.value, scope = s.value;
  const suff = isEvidenceSufficient(desc.evidenceRef, 'BASELINE_FOR_DECISION');
  const evidenceReasons = [...new Set(suff.reasons.map(r => (r.dataset ? `${r.code}:${r.dataset}` : r.code)))].sort();
  const rowById = new Map(desc.projects.map(p => [p.projectId, p]));
  const selected = scope.projectIds ? scope.projectIds : [...rowById.keys()].sort(cmp);
  const unknownProjectIds = scope.projectIds ? scope.projectIds.filter(id => !rowById.has(id)).sort(cmp) : [];
  const excluded: ExcludedSubject[] = unknownProjectIds.map(projectId => ({ reason: 'PROJECT_NOT_IN_EVIDENCE', projectId }));
  const items = new Map<string, ResolvedItem>();
  const add = (item: Omit<ResolvedItem, 'reviewable' | 'notReviewableReasons'> & { extraReasons?: string[] }): void => {
    const reasons = [...new Set([...evidenceReasons, ...(item.extraReasons ?? [])])].sort();
    const { extraReasons: _ignored, ...rest } = item;
    if (items.has(item.itemKey)) { excluded.push({ reason: 'DUPLICATE_SUBJECT', projectId: item.projectId }); return; }
    items.set(item.itemKey, { ...rest, reviewable: reasons.length === 0, notReviewableReasons: reasons });
  };
  const kinds = new Set(scope.grantKinds);
  const holderEntries = (h: GrantHolders, which: 'browse' | 'administer', p: { projectId: string; style: string | null }) => {
    const base = { projectId: p.projectId, indicative: p.style === 'next-gen' };
    if (kinds.has('GROUP')) for (const g of h.groups) {
      const l = safeLabel(g.name), v = safeLabel(g.via);
      add({ ...base, itemKey: `pgg:${p.projectId}:${PCODE[which]}:${h16(`${g.name}\n${g.via}`)}`, type: 'PROJECT_GROUP_GRANT', evidenceSupport: { permission: PERM[which], groupLabel: l.label, via: v.label, labelWithheld: l.withheld || v.withheld } });
    }
    if (kinds.has('ROLE')) for (const r of h.roles) {
      const l = safeLabel(r);
      const viaGroups = h.groups.filter(g => g.via === `role:${r}`).map(g => safeLabel(g.name).label).sort(cmp);
      add({ ...base, itemKey: `prg:${p.projectId}:${PCODE[which]}:${h16(r)}`, type: 'PROJECT_ROLE_GRANT', evidenceSupport: { permission: PERM[which], roleLabel: l.label, actorGroupLabels: viaGroups, userActorsOnPermissionAggregate: h.roleUserActors, labelWithheld: l.withheld } });
    }
  };
  for (const id of selected) {
    const p = rowById.get(id);
    if (!p) continue;
    if (!p.grantsRead) { excluded.push({ reason: 'PROJECT_GRANTS_NOT_READ', projectId: id }); continue; }
    const base = { projectId: id, indicative: p.style === 'next-gen' };
    if (kinds.has('PUBLIC') && p.browse.anyone) add({ ...base, itemKey: `ppb:${id}`, type: 'PROJECT_PUBLIC_BROWSE', evidenceSupport: { permission: 'BROWSE_PROJECTS', holder: 'anyone' } });
    if (kinds.has('ANY_LOGGED_IN') && p.browse.anyLoggedIn) add({ ...base, itemKey: `alb:${id}`, type: 'PROJECT_ANY_LOGGED_IN_BROWSE', evidenceSupport: { permission: 'BROWSE_PROJECTS', holder: 'anyLoggedIn' } });
    if (kinds.has('DIRECT_USER') && p.browse.directUserGrants + p.administer.directUserGrants > 0) add({ ...base, itemKey: `pdu:${id}`, type: 'PROJECT_DIRECT_USER_GRANTS', evidenceSupport: { browseGrantCount: p.browse.directUserGrants, administerGrantCount: p.administer.directUserGrants } });
    holderEntries(p.browse, 'browse', p);
    holderEntries(p.administer, 'administer', p);
  }
  if (kinds.has('SITE_ADMIN_GROUPS')) {
    const a = desc.siteAdministrators;
    if (!a || a.status !== 'EVALUATED_BY_GROUP_NAME') excluded.push({ reason: 'SITE_ADMINISTRATORS_NOT_EVALUATED', projectId: null });
    else add({ itemKey: 'sag:site', type: 'SITE_ADMIN_GROUPS', projectId: null, indicative: false, evidenceSupport: { memberCount: a.memberCount, groupLabels: a.matchedGroupNames.map(n => safeLabel(n).label).sort(cmp), detection: 'GROUP_NAME_RULE' } });
  }
  const selectedSet = new Set(selected);
  for (const f of [...desc.findings].sort((a, b) => cmp(a.findingId, b.findingId))) {
    if (!(scope.findingTypes as readonly string[]).includes(f.type)) continue;
    for (const pid of [...f.projectIds].sort(cmp)) {
      if (!selectedSet.has(pid)) continue;
      const row = rowById.get(pid);
      const extra: string[] = row && !row.grantsRead ? ['PROJECT_GRANTS_NOT_READ'] : row ? [] : ['PROJECT_NOT_IN_EVIDENCE'];
      add({ itemKey: `fnd:${f.findingId}:${pid}`, type: 'FINDING_ON_PROJECT', projectId: pid, indicative: row?.style === 'next-gen', extraReasons: extra, evidenceSupport: { findingId: f.findingId, findingType: f.type, severity: f.severity } });
    }
  }
  const list = [...items.values()].sort((a, b) => cmp(a.itemKey, b.itemKey));
  if (list.length > MAX_CAMPAIGN_ITEMS) return fail(`SCOPE_TOO_LARGE:${list.length}`);
  excluded.sort((a, b) => cmp(`${a.reason}|${a.projectId ?? ''}`, `${b.reason}|${b.projectId ?? ''}`));
  const reviewableCount = list.filter(i => i.reviewable).length;
  return { ok: true, value: Object.freeze({
    items: Object.freeze(list), excluded: Object.freeze(excluded), unknownProjectIds, itemSetHash: contentHashOf(list), reviewableCount, notReviewableCount: list.length - reviewableCount,
    zeroItems: list.length === 0, evidenceReasons,
  }) };
}

export { GRANT_KIND_ITEM_TYPE };
