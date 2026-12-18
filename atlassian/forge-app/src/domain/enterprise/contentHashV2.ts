/**
 * contentHashV2 (R66 item 6): a hash of the SUBSTANTIVE Jira content of a snapshot, distinct from the historical `canonicalHash`.
 *
 * Why: `canonicalHash` covers the whole snapshot including `buildUtc`, `collection.collectedAtUtc`, durations and paging counters, so two collections of an
 * unchanged Jira configuration have different canonical hashes. Substantive comparison ("did anything change in Jira?") needs a hash that moves only when the
 * Jira configuration evidence moves. `contentHashV2` is that hash. It is a NEW field concept: `canonicalHash`, `buildUtc`, `collectedAtUtc`, chain records and
 * every stored or downloaded artifact stay byte-identical. This module never writes, never edits a snapshot and is not wired into the snapshot builder.
 *
 * Construction (documented field by field in docs/enterprise/CONTENT_HASH_V2.md; a test keeps the document and the projection in step):
 *  - ALLOW-LIST projection: only the fields below enter the hash. A field added to the snapshot later does NOT change contentHashV2 until a new version
 *    (contentHashV3) names it, so an unrelated build change cannot silently invalidate comparisons. Time, build identity, paging and call counters are excluded.
 *  - Every array in the included subtree is a SET in Jira terms (project lists, grants, findings, group names): it is sorted by the canonical JSON of its
 *    elements, so the order Jira returned items in never matters. The project inventory is sorted by project ID.
 *  - Identity is the Jira project ID. A snapshot whose projects carry no ID (legacy) is NOT ELIGIBLE: it gets no V2 hash and is never upgraded or guessed.
 *    A key rename (same ID, new key) changes contentHashV2 AND the inventory component but NOT the identity-set component, so tooling can tell a rename from a
 *    replacement (different ID) which changes both.
 *  - The result is a domain-tagged SHA-256 over the canonical JSON (sorted keys) of the projection: deterministic, no clock, no randomness.
 */
import { canonicalJson, contentHashOf, HEX64, isJsonSafe } from './canonical';
import { COVERAGE_DATASETS, isCoverageState } from '../../resolvers/coverage';

export const CONTENT_HASH_V2_LABEL = 'ft.content@2';
export const CONTENT_HASH_V2_FIELD = 'contentHashV2';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const pick = (o: unknown, keys: readonly string[]): Obj => { const out: Obj = {}; if (isObj(o)) for (const k of keys) out[k] = o[k] === undefined ? null : o[k]; else for (const k of keys) out[k] = null; return out; };
const orNull = (v: unknown): unknown => (v === undefined ? null : v);

/** Sorts every array of the value (recursively) by the canonical JSON of its elements: arrays are sets here. Objects are left to the canonical serializer (sorted keys). */
export function normalizeSets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalizeSets).map((e) => [canonicalJson(e), e] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((p) => p[1]);
  if (isObj(v)) { const o: Obj = {}; for (const k of Object.keys(v)) o[k] = normalizeSets(v[k]); return o; }
  return orNull(v);
}

const INVENTORY_FIELDS = ['id', 'key', 'name', 'projectTypeKey', 'style', 'isPrivate'] as const;
const padId = (id: string): string => id.padStart(24, '0');

export interface ContentHashV2Components {
  /** Hash of the sorted set of project IDs only. Equal across a key rename; different across a replacement. */
  readonly projectIdentitySetHash: string;
  /** Hash of the inventory (id, key, name, type, style, privacy) sorted by ID. */
  readonly inventoryHash: string;
  readonly accessGrantsHash: string;
  readonly findingsHash: string;
  readonly coverageHash: string;
}
export type ContentHashV2Result =
  | { readonly status: 'OK'; readonly label: typeof CONTENT_HASH_V2_LABEL; readonly hash: string; readonly components: ContentHashV2Components }
  | { readonly status: 'NOT_ELIGIBLE'; readonly reasons: readonly string[] };

/** Why a snapshot cannot carry a V2 hash. Empty = eligible. */
export function contentHashV2Ineligibility(snapshot: unknown): string[] {
  const why: string[] = [];
  if (!isObj(snapshot)) return ['SNAPSHOT_NOT_AN_OBJECT'];
  if (!isJsonSafe(snapshot)) return ['SNAPSHOT_NOT_JSON_SAFE'];
  if (snapshot.snapshotKind !== 'GOVERNANCE') why.push('NOT_A_GOVERNANCE_SNAPSHOT');
  if (typeof snapshot.schemaVersion !== 'string' || typeof snapshot.ruleSetVersion !== 'string') why.push('SCHEMA_OR_RULESET_VERSION_MISSING');
  const cov = isObj(snapshot.collection) ? snapshot.collection.coverage : undefined;
  if (!isObj(cov) || typeof cov.version !== 'number' || !COVERAGE_DATASETS.every((d) => isObj(cov[d]) && isCoverageState((cov[d] as Obj).state))) why.push('NO_COVERAGE_STATES_LEGACY');
  const inv = snapshot.projectInventory;
  if (!Array.isArray(inv)) why.push('PROJECT_INVENTORY_MISSING');
  else {
    const ids = inv.map((p) => (isObj(p) && typeof p.id === 'string' && p.id !== '' ? p.id : null));
    if (ids.some((i) => i === null)) why.push('PROJECT_ID_MISSING_LEGACY');
    else if (new Set(ids).size !== ids.length) why.push('PROJECT_ID_DUPLICATED');
  }
  if (!isObj(snapshot.totals) || !isObj(snapshot.exposure)) why.push('TOTALS_OR_EXPOSURE_MISSING');
  const g = snapshot.accessGrants;
  if (g !== null && g !== undefined && !isObj(g)) why.push('ACCESS_GRANTS_MALFORMED');
  return why;
}

const GRANT_FIELDS = ['status', 'reason', 'schemesRead', 'projectsEvaluated', 'projectsFailed', 'failedByCode', 'projects', 'groupProjectAccess'] as const;
const COVERAGE_KEYS = ['state', 'reason', 'basis'] as const;
const PROJECT_COVERAGE_EXTRA = ['appCount', 'adminCount', 'notVisibleToAppCount', 'appOnlyCount', 'notVisibleToAppKeys'] as const;

/** The exact projection that is hashed (exported for tests and for the document table). */
export function contentProjectionV2(snapshot: Obj): Obj {
  const inv = (snapshot.projectInventory as unknown[]).map((p) => pick(p, INVENTORY_FIELDS)).sort((a, b) => { const x = padId(String(a.id)); const y = padId(String(b.id)); return x < y ? -1 : x > y ? 1 : 0; });
  const grants = isObj(snapshot.accessGrants) ? snapshot.accessGrants : null;
  const cov = (snapshot.collection as Obj).coverage as Obj;
  const coverage: Obj = { overall: orNull(cov.overall) };
  for (const d of COVERAGE_DATASETS) coverage[d] = pick(cov[d], d === 'projects' ? [...COVERAGE_KEYS, ...PROJECT_COVERAGE_EXTRA] : d === 'accounts' ? [...COVERAGE_KEYS, 'collected'] : COVERAGE_KEYS);
  const exposure = snapshot.exposure as Obj;
  return {
    schemaVersion: snapshot.schemaVersion, ruleSetVersion: snapshot.ruleSetVersion, snapshotKind: snapshot.snapshotKind, siteId: orNull(snapshot.siteId), privilegeContext: orNull(snapshot.privilegeContext),
    totals: pick(snapshot.totals, ['totalUsers', 'activeUsers', 'externalUsers']),
    userBreakdown: pick(snapshot.userBreakdown, ['atlassian', 'customer', 'app', 'other', 'inactive']),
    exposure: { globalAdminCount: orNull(exposure.globalAdminCount), externalElevatedUserCount: orNull(exposure.externalElevatedUserCount), publicProjects: orNull(exposure.publicProjects), projectAdmins: orNull(exposure.projectAdmins) },
    toxicFindings: orNull(snapshot.toxicFindings), riskModel: orNull(snapshot.riskModel), adminGroupNames: orNull(snapshot.adminGroupNames),
    projectInventory: inv,
    accessGrants: grants === null ? null : { ...pick(grants, GRANT_FIELDS), findings: orNull(grants.findings) },
    coverage,
    evaluation: pick(snapshot.evaluation, ['externalUsers', 'globalAdmins', 'publicProjects', 'permissionGrants', 'appAccounts']),
  };
}

/** Computes the V2 hash of an ELIGIBLE snapshot. A legacy or malformed snapshot returns NOT_ELIGIBLE: it is never upgraded, guessed or mutated. */
export function contentHashV2(snapshot: unknown): ContentHashV2Result {
  const why = contentHashV2Ineligibility(snapshot);
  if (why.length > 0) return Object.freeze({ status: 'NOT_ELIGIBLE' as const, reasons: Object.freeze(why) });
  const s = snapshot as Obj;
  const projection = normalizeSets(contentProjectionV2(s)) as Obj;
  const ids = (s.projectInventory as Obj[]).map((p) => String(p.id)).sort((a, b) => (padId(a) < padId(b) ? -1 : 1));
  const components: ContentHashV2Components = Object.freeze({
    projectIdentitySetHash: contentHashOf({ label: `${CONTENT_HASH_V2_LABEL}/ids`, ids }),
    inventoryHash: contentHashOf({ label: `${CONTENT_HASH_V2_LABEL}/inventory`, inventory: projection.projectInventory }),
    accessGrantsHash: contentHashOf({ label: `${CONTENT_HASH_V2_LABEL}/grants`, grants: projection.accessGrants }),
    findingsHash: contentHashOf({ label: `${CONTENT_HASH_V2_LABEL}/findings`, toxic: projection.toxicFindings, grantFindings: isObj(projection.accessGrants) ? (projection.accessGrants as Obj).findings : null }),
    coverageHash: contentHashOf({ label: `${CONTENT_HASH_V2_LABEL}/coverage`, coverage: projection.coverage }),
  });
  return Object.freeze({ status: 'OK' as const, label: CONTENT_HASH_V2_LABEL, hash: contentHashOf({ label: CONTENT_HASH_V2_LABEL, projection }), components });
}

/** The V2 hash a snapshot STORES (the field `contentHashV2`), or null. Never computes: a legacy snapshot has none and is not given one by reading it. */
export function storedContentHashV2(snapshot: unknown): string | null {
  const v = isObj(snapshot) ? snapshot[CONTENT_HASH_V2_FIELD] : undefined;
  return typeof v === 'string' && HEX64.test(v) ? v : null;
}

export type ContentHashV2Verdict = 'MATCH' | 'MISMATCH' | 'ABSENT' | 'NOT_ELIGIBLE';
/** Checks a stored V2 hash against the snapshot's content. ABSENT (no stored value) is not a mismatch; NOT_ELIGIBLE (legacy) is reported, never repaired. */
export function verifyStoredContentHashV2(snapshot: unknown): ContentHashV2Verdict {
  const stored = storedContentHashV2(snapshot);
  const r = contentHashV2(snapshot);
  if (r.status === 'NOT_ELIGIBLE') return 'NOT_ELIGIBLE';
  if (stored === null) return 'ABSENT';
  return stored === r.hash ? 'MATCH' : 'MISMATCH';
}

export type ContentComparison = 'IDENTICAL_CONTENT' | 'DIFFERENT_CONTENT' | 'NOT_COMPARABLE';
/** Substantive comparison of two snapshots by V2 hash. Either side not eligible (legacy) is NOT_COMPARABLE: V2 never compares a legacy snapshot. */
export function compareContentV2(a: unknown, b: unknown): ContentComparison {
  const x = contentHashV2(a); const y = contentHashV2(b);
  if (x.status !== 'OK' || y.status !== 'OK') return 'NOT_COMPARABLE';
  return x.hash === y.hash ? 'IDENTICAL_CONTENT' : 'DIFFERENT_CONTENT';
}

