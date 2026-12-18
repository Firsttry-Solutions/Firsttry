/**
 * Comparable subset and committed-evidence descriptor (requirement D01, D04, D11): the part of a COMMITTED evidence run that two runs are compared on.
 *
 *  - Project identity is the Jira project ID; the key and name are labels. Records without an ID are refused (a key is never promoted to an identity).
 *  - The subset excludes everything that changes between two collections of identical Jira content (timestamps, durations, call counts, run ids), so two runs of
 *    identical content give an EQUAL `subsetHash`.
 *  - It stores counts for people (direct user grants, role user actors, account totals) and names for groups and roles, never an account id, display name or
 *    e-mail address. A string shaped like an account id or e-mail is rejected.
 *  - A descriptor is the evidence reference (Lane 1) + per-dataset coverage and freshness + the subset + its hash. It is built only for COMMITTED runs.
 */
import { HEX64, UTC_ISO_PATTERN, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, parseUtcIso, visitStrings, type Validation } from '../canonical';
import { containsDirectIdentifier } from '../actorRef';
import { validateEvidenceRef, type DatasetName, type EvidenceRef } from '../evidenceRef';
import { COVERAGE_DATASETS, type CoverageState } from '../../../resolvers/coverage';

export const SUBSET_SCHEMA_VERSION = 1 as const;
export const MAX_SUBSET_PROJECTS = 30_000;
export type { Freshness } from '../collection/planner';
import type { Freshness } from '../collection/planner';

export interface SubsetProject { readonly projectId: string; readonly keyLabel: string | null; readonly name: string | null; readonly style: string | null; readonly isPrivate: boolean | null; readonly schemeId: string | null }
export interface PermissionFacts {
  readonly anyone: boolean; readonly anyLoggedIn: boolean; readonly customerPortalOnly: boolean;
  readonly applicationRoles: readonly string[]; readonly roles: readonly string[]; readonly dynamicHolders: readonly string[];
  readonly groups: ReadonlyArray<{ readonly name: string; readonly via: string }>;
  readonly directUserGrants: number; readonly roleUserActors: number;
}
export interface SubsetProjectAccess { readonly projectId: string; readonly browse: PermissionFacts; readonly administer: PermissionFacts }
export interface ComparableSubset {
  readonly schemaVersion: typeof SUBSET_SCHEMA_VERSION;
  readonly projects: readonly SubsetProject[];
  /** Projects whose permission data was READ in this run. A project absent here was not evaluated: that is never "no grants". */
  readonly projectAccess: readonly SubsetProjectAccess[];
  readonly adminGroups: readonly string[];
  readonly totals: { readonly accounts: number | null; readonly globalAdmins: number | null; readonly accountsByType: { readonly [type: string]: number } };
}
export interface DescriptorDataset { readonly state: CoverageState; readonly freshness: Freshness; readonly readAtUtc: string | null }
export interface CommittedEvidenceDescriptor {
  readonly ref: EvidenceRef;
  readonly commitState: 'COMMITTED';
  readonly datasets: { readonly [k in DatasetName]: DescriptorDataset };
  readonly subset: ComparableSubset;
  readonly subsetHash: string;
}

const NAME = { type: 'string', minLength: 1, maxLength: 256 };
const STR_LIST = { type: 'array', maxItems: 1000, items: NAME };
const permSchema = {
  type: 'object', additionalProperties: false,
  required: ['anyone', 'anyLoggedIn', 'customerPortalOnly', 'applicationRoles', 'roles', 'dynamicHolders', 'groups', 'directUserGrants', 'roleUserActors'],
  properties: {
    anyone: { type: 'boolean' }, anyLoggedIn: { type: 'boolean' }, customerPortalOnly: { type: 'boolean' }, applicationRoles: STR_LIST, roles: STR_LIST, dynamicHolders: STR_LIST,
    groups: { type: 'array', maxItems: 5000, items: { type: 'object', additionalProperties: false, required: ['name', 'via'], properties: { name: NAME, via: NAME } } },
    directUserGrants: { type: 'integer', minimum: 0 }, roleUserActors: { type: 'integer', minimum: 0 },
  },
};
const PID = { type: 'string', pattern: '^[0-9]{1,20}$' };
const NULLABLE_STR = { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 256 }] };
const subsetSchema = {
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'projects', 'projectAccess', 'adminGroups', 'totals'],
  properties: {
    schemaVersion: { const: SUBSET_SCHEMA_VERSION },
    projects: { type: 'array', maxItems: MAX_SUBSET_PROJECTS, items: { type: 'object', additionalProperties: false, required: ['projectId', 'keyLabel', 'name', 'style', 'isPrivate', 'schemeId'], properties: { projectId: PID, keyLabel: NULLABLE_STR, name: NULLABLE_STR, style: NULLABLE_STR, isPrivate: { anyOf: [{ type: 'null' }, { type: 'boolean' }] }, schemeId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[0-9]{1,20}$' }] } } } },
    projectAccess: { type: 'array', maxItems: MAX_SUBSET_PROJECTS, items: { type: 'object', additionalProperties: false, required: ['projectId', 'browse', 'administer'], properties: { projectId: PID, browse: permSchema, administer: permSchema } } },
    adminGroups: STR_LIST,
    totals: { type: 'object', additionalProperties: false, required: ['accounts', 'globalAdmins', 'accountsByType'], properties: { accounts: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }] }, globalAdmins: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }] }, accountsByType: { type: 'object', maxProperties: 16, additionalProperties: { type: 'integer', minimum: 0 } } } },
  },
};
const STATE = { enum: ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] };
const dsSchema = { type: 'object', additionalProperties: false, required: ['state', 'freshness', 'readAtUtc'], properties: { state: STATE, freshness: { enum: ['FRESH', 'CARRIED_FORWARD', 'STALE', 'UNAVAILABLE'] }, readAtUtc: { anyOf: [{ type: 'null' }, { type: 'string', pattern: UTC_ISO_PATTERN }] } } };
const descriptorSchema = {
  type: 'object', additionalProperties: false, required: ['ref', 'commitState', 'datasets', 'subset', 'subsetHash'],
  properties: { ref: { type: 'object' }, commitState: { type: 'string' }, datasets: { type: 'object', additionalProperties: false, required: [...COVERAGE_DATASETS], properties: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, dsSchema])) }, subset: { type: 'object' }, subsetHash: { type: 'string', pattern: HEX64.source } },
};
const checkSubset = compileStrict(subsetSchema);
const checkDescriptor = compileStrict(descriptorSchema);

const sortStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Hash of the comparable subset (D01). Domain-tagged; no timestamp, run id or collection metadata is part of it. */
export const comparableSubsetHash = (s: ComparableSubset): string => contentHashOf({ kind: 'ft.comparable@1', subset: s });

/** Validate a subset: shape, unique sorted project IDs, access only for listed projects, no identifier-shaped string. Returns a frozen copy. */
export function validateComparableSubset(input: unknown): Validation<ComparableSubset> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('SUBSET_INVALID_SHAPE');
  const errors = checkSubset(input);
  if (errors.length > 0) return fail(...errors);
  const s = cloneJson(input) as ComparableSubset;
  const bad: string[] = [];
  const ids = s.projects.map(p => p.projectId);
  if (new Set(ids).size !== ids.length) bad.push('SUBSET_DUPLICATE_PROJECT_ID');
  if (ids.some((id, i) => i > 0 && ids[i - 1] >= id)) bad.push('SUBSET_PROJECTS_NOT_SORTED');
  const aids = s.projectAccess.map(p => p.projectId);
  if (new Set(aids).size !== aids.length) bad.push('SUBSET_DUPLICATE_ACCESS_ID');
  if (aids.some((id, i) => i > 0 && aids[i - 1] >= id)) bad.push('SUBSET_ACCESS_NOT_SORTED');
  const listed = new Set(ids);
  if (aids.some(id => !listed.has(id))) bad.push('SUBSET_ACCESS_FOR_UNLISTED_PROJECT');
  if (s.adminGroups.some((g, i) => i > 0 && s.adminGroups[i - 1] >= g)) bad.push('SUBSET_ADMIN_GROUPS_NOT_SORTED_UNIQUE');
  for (const a of s.projectAccess) for (const p of [a.browse, a.administer]) {
    for (const list of [p.applicationRoles, p.roles, p.dynamicHolders]) if (list.some((x, i) => i > 0 && list[i - 1] >= x)) bad.push('SUBSET_PERMISSION_LIST_NOT_SORTED_UNIQUE');
    if (p.groups.some((g, i) => i > 0 && `${p.groups[i - 1].name}\u0000${p.groups[i - 1].via}` >= `${g.name}\u0000${g.via}`)) bad.push('SUBSET_GROUPS_NOT_SORTED_UNIQUE');
  }
  let identifier = false;
  visitStrings(s, x => { if (containsDirectIdentifier(x)) identifier = true; });
  if (identifier) bad.push('SUBSET_CONTAINS_IDENTIFIER');
  return bad.length > 0 ? fail(...[...new Set(bad)].sort()) : { ok: true, value: deepFreeze(s) };
}

/** Validate a descriptor: shape, evidence reference, COMMITTED only, subset, and subset hash. A truncated, legacy or tampered descriptor is refused with a code. */
export function validateDescriptor(input: unknown): Validation<CommittedEvidenceDescriptor> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('DESCRIPTOR_INVALID_SHAPE');
  const errors = checkDescriptor(input);
  if (errors.length > 0) return fail(...errors);
  const d = input as CommittedEvidenceDescriptor;
  if (d.commitState !== 'COMMITTED') return fail('DESCRIPTOR_NOT_COMMITTED');
  const ref = validateEvidenceRef(d.ref);
  if (!ref.ok) return fail(...(ref.errors ?? ['REF_INVALID']).map(e => `REF:${e}`));
  const subset = validateComparableSubset(d.subset);
  if (!subset.ok) return fail(...(subset.errors ?? []).map(e => `SUBSET:${e}`));
  if (d.subsetHash !== comparableSubsetHash(subset.value)) return fail('SUBSET_HASH_MISMATCH');
  for (const k of COVERAGE_DATASETS) { const r = d.datasets[k].readAtUtc; if (r !== null && parseUtcIso(r) === null) return fail('DATASET_READ_AT_INVALID'); }
  return { ok: true, value: deepFreeze({ ref: ref.value, commitState: 'COMMITTED' as const, datasets: cloneJson(d.datasets), subset: subset.value, subsetHash: d.subsetHash }) };
}

/** Normalise a permission block (sort, dedupe): equal content always gives an equal block. */
export function normalizePermission(p: Partial<PermissionFacts> | null | undefined): PermissionFacts {
  const uniq = (a: readonly string[] | undefined) => [...new Set((a ?? []).map(String))].sort(sortStr);
  const seen = new Set<string>();
  const groups = (p?.groups ?? []).map(g => ({ name: String(g.name), via: String(g.via) })).filter(g => { const k = `${g.name}\u0000${g.via}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => sortStr(`${a.name}\u0000${a.via}`, `${b.name}\u0000${b.via}`));
  return { anyone: p?.anyone === true, anyLoggedIn: p?.anyLoggedIn === true, customerPortalOnly: p?.customerPortalOnly === true, applicationRoles: uniq(p?.applicationRoles), roles: uniq(p?.roles), dynamicHolders: uniq(p?.dynamicHolders), groups, directUserGrants: Number.isInteger(p?.directUserGrants) ? (p?.directUserGrants as number) : 0, roleUserActors: Number.isInteger(p?.roleUserActors) ? (p?.roleUserActors as number) : 0 };
}

/**
 * Build a subset from collector-shaped inputs (the legacy `projectInventory`, `accessGrants.projects` and detection results). Projects without a Jira ID are
 * counted in `unidentified` and left out of the subset (never matched by key); duplicate IDs make the subset unbuildable (`SUBSET_DUPLICATE_PROJECT_ID`).
 */
export function buildComparableSubset(i: {
  inventory: ReadonlyArray<{ id?: unknown; key?: unknown; name?: unknown; style?: unknown; isPrivate?: unknown; schemeId?: unknown }>;
  access: ReadonlyArray<{ projectId: string; browse: Partial<PermissionFacts>; administer: Partial<PermissionFacts> }>;
  adminGroups: readonly string[];
  totals: { accounts: number | null; globalAdmins: number | null; accountsByType: { [t: string]: number } };
}): Validation<ComparableSubset> & { unidentified?: number } {
  let unidentified = 0;
  const projects: SubsetProject[] = [];
  for (const p of i.inventory ?? []) {
    if (p === null || p === undefined || p.id === undefined || p.id === null || String(p.id) === '') { unidentified++; continue; }
    projects.push({ projectId: String(p.id), keyLabel: typeof p.key === 'string' ? p.key : null, name: typeof p.name === 'string' ? p.name : null, style: typeof p.style === 'string' ? p.style : null, isPrivate: typeof p.isPrivate === 'boolean' ? p.isPrivate : null, schemeId: p.schemeId === undefined || p.schemeId === null || p.schemeId === '' ? null : String(p.schemeId) });
  }
  projects.sort((a, b) => sortStr(a.projectId, b.projectId));
  const access = [...(i.access ?? [])].map(a => ({ projectId: String(a.projectId), browse: normalizePermission(a.browse), administer: normalizePermission(a.administer) })).sort((a, b) => sortStr(a.projectId, b.projectId));
  const r = validateComparableSubset({ schemaVersion: SUBSET_SCHEMA_VERSION, projects, projectAccess: access, adminGroups: [...new Set(i.adminGroups ?? [])].sort(sortStr), totals: { accounts: i.totals.accounts, globalAdmins: i.totals.globalAdmins, accountsByType: i.totals.accountsByType } });
  return { ...r, unidentified };
}

/** Assemble a descriptor from a COMMITTED run. The subset hash is computed here; the caller cannot supply it. */
export function buildDescriptor(i: { ref: EvidenceRef; datasets: CommittedEvidenceDescriptor['datasets']; subset: ComparableSubset }): Validation<CommittedEvidenceDescriptor> {
  const subset = validateComparableSubset(i?.subset);
  if (!subset.ok) return fail(...(subset.errors ?? []));
  return validateDescriptor({ ref: i.ref, commitState: 'COMMITTED', datasets: i.datasets, subset: subset.value, subsetHash: comparableSubsetHash(subset.value) });
}
