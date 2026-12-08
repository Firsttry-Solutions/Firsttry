/**
 * Export scope (R76 G20, contracts C3 / C6.5 / C6.6). PURE: no I/O, no clock, no @forge import.
 *
 * Effective scope of ONE export = INTERSECTION of: requester permissions, a valid delegation (grant), evidence-class scope, project scope, campaign scope and the
 * applicable source permissions. It is computed on the server from the live grant on EVERY page; nothing the client sends is an input.
 *
 * Pipeline contract (C3): authorise -> effective scope -> build content ONLY from in-scope records (`ScopeFilter` runs BEFORE any count, manifest or digest is computed)
 * -> coverage manifest from the FILTERED content -> sign (PACKINTEG) -> reauthorise at delivery of every page / the final archive -> deliver.
 *
 * Disclosure rules enforced here: the filter never returns a count, flag or reason that depends on records OUTSIDE the scope. A section that cannot be filtered or
 * verified for the scope is declared UNKNOWN/ABSENT with a STATIC reason code (never a fabricated empty section). Records whose scope attribution cannot be verified are
 * excluded (fail closed) WITHOUT being counted.
 */
import { canonicalJson, sha256Hex } from './canonical';

export const EXPORT_EVIDENCE_CLASSES = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'] as const;
export type ExportEvidenceClass = typeof EXPORT_EVIDENCE_CLASSES[number];

export interface ExportScope {
  readonly classes: readonly ExportEvidenceClass[];
  /** 'ALL' or an explicit, sorted, de-duplicated list. */
  readonly projectIds: readonly string[] | 'ALL';
  readonly campaignIds: readonly string[] | 'ALL';
  /** true: the requester is a delegate (no administrator authority): viewer-authorised sources only. */
  readonly viewerRestricted: boolean;
  /** Grant binding of a delegated export (null for the owner/admin path). */
  readonly delegationRef: DelegationRef | null;
}
export interface DelegationRef { readonly grantId: string; /** monotonic revision of the grant as authorised now (see scopeRevisionOf) */ readonly grantVersion: string; readonly tenantId: string }

/** Owner / administrator export: scope ALL, not viewer-restricted. */
export const ADMIN_EXPORT_SCOPE: ExportScope = Object.freeze({ classes: EXPORT_EVIDENCE_CLASSES, projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null });

const sortedUnique = (a: readonly string[]): readonly string[] => Object.freeze([...new Set(a)].sort());
export function normaliseScope(s: ExportScope): ExportScope {
  return Object.freeze({
    classes: Object.freeze([...new Set(s.classes)].filter((c) => (EXPORT_EVIDENCE_CLASSES as readonly string[]).includes(c)).sort()) as readonly ExportEvidenceClass[],
    projectIds: s.projectIds === 'ALL' ? 'ALL' : sortedUnique(s.projectIds), campaignIds: s.campaignIds === 'ALL' ? 'ALL' : sortedUnique(s.campaignIds),
    viewerRestricted: s.viewerRestricted === true, delegationRef: s.delegationRef ? Object.freeze({ ...s.delegationRef }) : null,
  });
}
/** Canonical digest of the scope DECLARATION (what the manifest states and what an export session is bound to). Deterministic. */
export const scopeDigestOf = (s: ExportScope): string => sha256Hex(canonicalJson({ domain: 'ft.export-scope@1', scope: normaliseScope(s) }));
export const isFullScope = (s: ExportScope): boolean => s.classes.length === EXPORT_EVIDENCE_CLASSES.length && s.projectIds === 'ALL' && s.campaignIds === 'ALL' && !s.viewerRestricted;

const dimIntersect = (a: readonly string[] | 'ALL', b: readonly string[] | 'ALL'): readonly string[] | 'ALL' => (a === 'ALL' ? b : b === 'ALL' ? a : sortedUnique(a.filter((x) => b.includes(x))));
/** Intersection of two scopes (never wider than either). The delegation of the narrower-or-first-named scope that carries one is kept. */
export function intersectScopes(a: ExportScope, b: ExportScope): ExportScope {
  return normaliseScope({
    classes: a.classes.filter((c) => b.classes.includes(c)), projectIds: dimIntersect(a.projectIds, b.projectIds), campaignIds: dimIntersect(a.campaignIds, b.campaignIds),
    viewerRestricted: a.viewerRestricted || b.viewerRestricted, delegationRef: a.delegationRef ?? b.delegationRef,
  });
}
/** true when `inner` discloses nothing that `outer` does not. */
export function isWithin(inner: ExportScope, outer: ExportScope): boolean {
  const dim = (i: readonly string[] | 'ALL', o: readonly string[] | 'ALL'): boolean => (o === 'ALL' ? true : i === 'ALL' ? false : i.every((x) => o.includes(x)));
  return inner.classes.every((c) => outer.classes.includes(c)) && dim(inner.projectIds, outer.projectIds) && dim(inner.campaignIds, outer.campaignIds) && (!outer.viewerRestricted || inner.viewerRestricted);
}

/** The shape of a stored auditor grant this module needs (kept structural so the domain has no dependency on the ledger module). */
export interface GrantLike { readonly grantId: string; readonly tenantId: string; readonly classes: readonly string[]; readonly campaigns: readonly string[]; readonly exportAllowed: boolean; readonly grantedAtMs: number; readonly expiresAtMs: number; readonly revokedAtMs: number | null; readonly projects?: readonly string[] }
/** A grant is immutable, so its revision is the digest of the fields that define what it authorises. Any change (scope reduction = a NEW grant id) changes it. */
export const scopeRevisionOf = (g: GrantLike): string => sha256Hex(canonicalJson({ d: 'ft.grant-rev@1', id: g.grantId, t: g.tenantId, c: [...g.classes].sort(), m: [...g.campaigns].sort(), p: g.projects ? [...g.projects].sort() : 'ALL', x: g.exportAllowed, e: g.expiresAtMs })).slice(0, 32);
/** Scope of a delegated export from a grant. A grant without `exportAllowed` yields null (no export scope). */
export function scopeFromGrant(g: GrantLike): ExportScope | null {
  if (!g.exportAllowed) return null;
  const classes = g.classes.filter((c): c is ExportEvidenceClass => (EXPORT_EVIDENCE_CLASSES as readonly string[]).includes(c));
  return normaliseScope({ classes, projectIds: g.projects && g.projects.length > 0 ? g.projects : 'ALL', campaignIds: g.campaigns.length > 0 ? g.campaigns : 'ALL', viewerRestricted: true, delegationRef: { grantId: g.grantId, grantVersion: scopeRevisionOf(g), tenantId: g.tenantId } });
}

// ---- export session binding (C6.6) ---------------------------------------------------------------------------------------------------------------------
/** What an export session (a plan and its pages) is bound to. Stateless: it is recomputed from the live grant on every page and compared. No archive is retained. */
export interface ExportSessionBinding { readonly grantId: string; readonly grantVersion: string; readonly scopeDigest: string; readonly tenantId: string }
export function bindingOf(scope: ExportScope): ExportSessionBinding | null {
  const d = scope.delegationRef; return d ? Object.freeze({ grantId: d.grantId, grantVersion: d.grantVersion, scopeDigest: scopeDigestOf(scope), tenantId: d.tenantId }) : null;
}
export type SessionCheck = { ok: true } | { ok: false; code: 'SESSION_NOT_BOUND' | 'GRANT_GONE' | 'GRANT_REVOKED' | 'GRANT_EXPIRED' | 'GRANT_CHANGED' | 'SCOPE_CHANGED' | 'EXPORT_NOT_GRANTED' | 'TENANT_MISMATCH' };
/**
 * Delivery-time reauthorisation of a session against the grant AS IT IS NOW (a fresh ledger read by the caller). Any difference at all, including a scope REDUCTION or a
 * different grant id, ends the session: the client must open a new export under the new scope. `current` null = the grant no longer exists for this caller.
 */
export function checkSession(binding: ExportSessionBinding | null, current: GrantLike | null, tenantId: string, nowMs: number): SessionCheck {
  if (!binding) return { ok: false, code: 'SESSION_NOT_BOUND' };
  if (!current) return { ok: false, code: 'GRANT_GONE' };
  if (current.tenantId !== tenantId || binding.tenantId !== tenantId) return { ok: false, code: 'TENANT_MISMATCH' };
  if (current.grantId !== binding.grantId) return { ok: false, code: 'GRANT_CHANGED' };
  if (current.revokedAtMs !== null) return { ok: false, code: 'GRANT_REVOKED' };
  if (nowMs >= current.expiresAtMs || nowMs < current.grantedAtMs) return { ok: false, code: 'GRANT_EXPIRED' };
  if (!current.exportAllowed) return { ok: false, code: 'EXPORT_NOT_GRANTED' };
  if (scopeRevisionOf(current) !== binding.grantVersion) return { ok: false, code: 'GRANT_CHANGED' };
  const s = scopeFromGrant(current); if (!s || scopeDigestOf(s) !== binding.scopeDigest) return { ok: false, code: 'SCOPE_CHANGED' };
  return { ok: true };
}

// ---- ScopeFilter ---------------------------------------------------------------------------------------------------------------------------------------
/** The scope attribution of ONE record as the source can VERIFY it (never guessed). null = not attributable. */
export interface RecordAttribution { readonly projectId: string | null; readonly campaignId: string | null }
export type AttributionOf<T> = (record: T) => RecordAttribution;

export type SectionStatus = 'PRESENT' | 'ABSENT' | 'UNKNOWN';
/** STATIC reason codes only: a reason never depends on data outside the scope. */
export type SectionReason =
  | 'IN_SCOPE' | 'CLASS_NOT_IN_SCOPE' | 'SNAPSHOT_EVIDENCE_NOT_FILTERABLE_BY_SCOPE' | 'VIEWER_AUTHORISED_JIRA_ACCESS_UNAVAILABLE' | 'SOURCE_NOT_AVAILABLE' | 'FILTERED_TO_SCOPE';
export interface SectionDeclaration {
  readonly section: string; readonly evidenceClass: ExportEvidenceClass; readonly status: SectionStatus; readonly reason: SectionReason;
  /** Count of records IN the delivered section (never of the source). null when status is not PRESENT. */
  readonly recordCount: number | null; readonly contentDigest: string | null;
  /** Declaration of the filter applied to this section (the scope digest), so the manifest states what the section is scoped to. */
  readonly scopeDigest: string;
}
export interface FilteredSection<T> { readonly records: readonly T[]; readonly declaration: SectionDeclaration }

/** Is this record inside the scope? A restricted dimension with an unverifiable attribution EXCLUDES the record (fail closed). */
export function inScope(scope: ExportScope, a: RecordAttribution): boolean {
  if (scope.projectIds !== 'ALL' && (a.projectId === null || !scope.projectIds.includes(a.projectId))) return false;
  if (scope.campaignIds !== 'ALL' && (a.campaignId === null || !scope.campaignIds.includes(a.campaignId))) return false;
  return true;
}

export interface ScopeFilter {
  readonly scope: ExportScope;
  readonly scopeDigest: string;
  /** Filter one record section. The class gates the section; records are filtered by attribution; the declaration describes ONLY the delivered content. */
  section<T>(name: string, evidenceClass: ExportEvidenceClass, source: readonly T[] | null, attribution: AttributionOf<T>, opts?: { viewerAuthorisedRequired?: boolean; viewerAuthorisedAvailable?: boolean }): FilteredSection<T>;
  /** A section that cannot be filtered per scope (installation-wide evidence): delivered only for a FULL scope, otherwise ABSENT with a static reason. */
  wholeSection<T>(name: string, evidenceClass: ExportEvidenceClass, source: T | null): { value: T | null; declaration: SectionDeclaration };
  /** Run-level metadata with NO project/campaign dimension (for example the exportable run reference): gated by class only. */
  runLevel<T>(name: string, evidenceClass: ExportEvidenceClass, source: T | null): { value: T | null; declaration: SectionDeclaration };
}
const declare = (scope: ExportScope, section: string, evidenceClass: ExportEvidenceClass, status: SectionStatus, reason: SectionReason, items: readonly unknown[] | null): SectionDeclaration =>
  Object.freeze({ section, evidenceClass, status, reason, recordCount: status === 'PRESENT' && items ? items.length : null, contentDigest: status === 'PRESENT' && items ? sha256Hex(canonicalJson({ d: 'ft.section@1', section, items })) : null, scopeDigest: scopeDigestOf(scope) });

export function createScopeFilter(scopeIn: ExportScope): ScopeFilter {
  const scope = normaliseScope(scopeIn); const scopeDigest = scopeDigestOf(scope);
  return Object.freeze({
    scope, scopeDigest,
    section<T>(name: string, evidenceClass: ExportEvidenceClass, source: readonly T[] | null, attribution: AttributionOf<T>, opts: { viewerAuthorisedRequired?: boolean; viewerAuthorisedAvailable?: boolean } = {}): FilteredSection<T> {
      if (!scope.classes.includes(evidenceClass)) return { records: [], declaration: declare(scope, name, evidenceClass, 'ABSENT', 'CLASS_NOT_IN_SCOPE', null) };
      if (opts.viewerAuthorisedRequired && scope.viewerRestricted && opts.viewerAuthorisedAvailable !== true) return { records: [], declaration: declare(scope, name, evidenceClass, 'UNKNOWN', 'VIEWER_AUTHORISED_JIRA_ACCESS_UNAVAILABLE', null) };
      if (source === null) return { records: [], declaration: declare(scope, name, evidenceClass, 'UNKNOWN', 'SOURCE_NOT_AVAILABLE', null) };
      // FILTER FIRST: the delivered array is the only thing counted or digested.
      const kept = source.filter((r) => { try { return inScope(scope, attribution(r)); } catch { return false; } });
      return { records: kept, declaration: declare(scope, name, evidenceClass, 'PRESENT', isFullScope(scope) || (scope.projectIds === 'ALL' && scope.campaignIds === 'ALL') ? 'IN_SCOPE' : 'FILTERED_TO_SCOPE', kept) };
    },
    runLevel<T>(name: string, evidenceClass: ExportEvidenceClass, source: T | null) {
      if (!scope.classes.includes(evidenceClass)) return { value: null, declaration: declare(scope, name, evidenceClass, 'ABSENT', 'CLASS_NOT_IN_SCOPE', null) };
      if (source === null) return { value: null, declaration: declare(scope, name, evidenceClass, 'UNKNOWN', 'SOURCE_NOT_AVAILABLE', null) };
      return { value: source, declaration: declare(scope, name, evidenceClass, 'PRESENT', 'IN_SCOPE', [source]) };
    },
    wholeSection<T>(name: string, evidenceClass: ExportEvidenceClass, source: T | null) {
      if (!scope.classes.includes(evidenceClass)) return { value: null, declaration: declare(scope, name, evidenceClass, 'ABSENT', 'CLASS_NOT_IN_SCOPE', null) };
      if (scope.projectIds !== 'ALL' || scope.campaignIds !== 'ALL') return { value: null, declaration: declare(scope, name, evidenceClass, 'ABSENT', 'SNAPSHOT_EVIDENCE_NOT_FILTERABLE_BY_SCOPE', null) };
      if (source === null) return { value: null, declaration: declare(scope, name, evidenceClass, 'UNKNOWN', 'SOURCE_NOT_AVAILABLE', null) };
      return { value: source, declaration: declare(scope, name, evidenceClass, 'PRESENT', 'IN_SCOPE', [source]) };
    },
  });
}

/** Coverage manifest body (PACKINTEG signs `manifestDigest`). Built ONLY from the declarations of the filtered content plus the pinned heads/instant (C6.5). */
export interface PinnedHeads { readonly generatedAtUtc: string; readonly heads: Readonly<Record<string, string | null>> }
export interface ScopedCoverageManifest { readonly schema: 'firsttry-coverage-manifest/1'; readonly scope: ExportScope; readonly scopeDigest: string; readonly pinned: PinnedHeads; readonly sections: readonly SectionDeclaration[]; readonly manifestDigest: string }
export function buildCoverageManifest(scope: ExportScope, sections: readonly SectionDeclaration[], pinned: PinnedHeads): ScopedCoverageManifest {
  const s = normaliseScope(scope); const sorted = [...sections].sort((a, b) => (a.section < b.section ? -1 : a.section > b.section ? 1 : 0));
  const body = { schema: 'firsttry-coverage-manifest/1' as const, scope: s, scopeDigest: scopeDigestOf(s), pinned, sections: sorted };
  return Object.freeze({ ...body, manifestDigest: sha256Hex(canonicalJson({ d: 'ft.coverage-manifest@1', body })) });
}
