/**
 * ReviewEvidenceDescriptor: the reduced, COMMITTED-evidence view a campaign is resolved against.
 *
 * Lane 1 / the C3 reader produces it from one COMMITTED run (bounded: at most MAX_DESCRIPTOR_PROJECTS project rows per resolution; a larger tenant
 * resolves a campaign in project-ID subsets). This module only validates the shape and offers `descriptorFromAccessGrants`, the pure adapter from the
 * snapshot's existing `accessGrants` object and project inventory. Identity is the Jira project ID: a row whose project cannot be tied to an ID by the
 * inventory is NOT included, it is reported as excluded (a key is never promoted to an identity; ambiguous or reused keys are excluded the same way).
 *
 * Personal data: group, role and project labels are customer-defined text already stored in snapshots; individuals are counts only. No identifiers.
 */
import { compileStrict, fail, cloneJson, deepFreeze, type Validation } from '../canonical';
import { validateEvidenceRef, type EvidenceRef } from '../evidenceRef';
import { indexInventory } from '../projectIdentity';
import type { AccessFinding, ProjectAccess } from '../../../resolvers/accessGrants';
import { FINDING_TYPES } from './types';

export const MAX_DESCRIPTOR_PROJECTS = 2000;
const MAX_LABELS = 200;

export interface GrantHolders {
  readonly anyone: boolean; readonly anyLoggedIn: boolean;
  readonly groups: ReadonlyArray<{ readonly name: string; readonly via: string }>;
  readonly roles: readonly string[];
  readonly directUserGrants: number; readonly roleUserActors: number; readonly dynamicHolders: readonly string[];
}
export interface ProjectEvidenceRow {
  readonly projectId: string; readonly keyLabel: string | null; readonly style: string | null;
  /** False when the project's grants could not be read in the bound evidence (the project then cannot back any grant review). */
  readonly grantsRead: boolean;
  readonly browse: GrantHolders; readonly administer: GrantHolders;
}
export interface FindingEvidenceRow { readonly findingId: string; readonly type: string; readonly severity: string; readonly projectIds: readonly string[] }
export interface SiteAdministratorsEvidence { readonly status: 'EVALUATED_BY_GROUP_NAME' | 'NOT_EVALUATED'; readonly memberCount: number; readonly matchedGroupNames: readonly string[] }
export interface ReviewEvidenceDescriptor {
  readonly evidenceRef: EvidenceRef;
  readonly projects: readonly ProjectEvidenceRow[];
  readonly findings: readonly FindingEvidenceRow[];
  readonly siteAdministrators: SiteAdministratorsEvidence | null;
  /** Rows the adapter could not tie to a Jira project ID (reported, never silently dropped). */
  readonly excludedProjectRows: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
}

const str = (max: number) => ({ type: 'string', minLength: 1, maxLength: max });
const holders = {
  type: 'object', additionalProperties: false, required: ['anyone', 'anyLoggedIn', 'groups', 'roles', 'directUserGrants', 'roleUserActors', 'dynamicHolders'],
  properties: {
    anyone: { type: 'boolean' }, anyLoggedIn: { type: 'boolean' },
    groups: { type: 'array', maxItems: MAX_LABELS, items: { type: 'object', additionalProperties: false, required: ['name', 'via'], properties: { name: str(255), via: str(300) } } },
    roles: { type: 'array', maxItems: MAX_LABELS, items: str(255) },
    directUserGrants: { type: 'integer', minimum: 0, maximum: 1_000_000 }, roleUserActors: { type: 'integer', minimum: 0, maximum: 1_000_000 },
    dynamicHolders: { type: 'array', maxItems: 20, items: str(64) },
  },
};
const checkShape = compileStrict({
  type: 'object', additionalProperties: false, required: ['evidenceRef', 'projects', 'findings', 'siteAdministrators', 'excludedProjectRows'],
  properties: {
    evidenceRef: { type: 'object' },
    projects: { type: 'array', maxItems: MAX_DESCRIPTOR_PROJECTS, items: {
      type: 'object', additionalProperties: false, required: ['projectId', 'keyLabel', 'style', 'grantsRead', 'browse', 'administer'],
      properties: { projectId: { type: 'string', pattern: '^[0-9]{1,20}$' }, keyLabel: { anyOf: [{ type: 'null' }, str(255)] }, style: { anyOf: [{ type: 'null' }, str(32)] }, grantsRead: { type: 'boolean' }, browse: holders, administer: holders },
    } },
    findings: { type: 'array', maxItems: 500, items: {
      type: 'object', additionalProperties: false, required: ['findingId', 'type', 'severity', 'projectIds'],
      properties: { findingId: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,63}$' }, type: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,63}$' }, severity: { enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] }, projectIds: { type: 'array', maxItems: MAX_DESCRIPTOR_PROJECTS, items: { type: 'string', pattern: '^[0-9]{1,20}$' } } },
    } },
    siteAdministrators: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['status', 'memberCount', 'matchedGroupNames'], properties: { status: { enum: ['EVALUATED_BY_GROUP_NAME', 'NOT_EVALUATED'] }, memberCount: { type: 'integer', minimum: 0, maximum: 10_000_000 }, matchedGroupNames: { type: 'array', maxItems: MAX_LABELS, items: str(255) } } }] },
    excludedProjectRows: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['reason', 'count'], properties: { reason: { type: 'string', pattern: '^[A-Z_]{1,64}$' }, count: { type: 'integer', minimum: 0, maximum: 10_000_000 } } } },
  },
});

/** Validate an untrusted descriptor; duplicates project IDs are refused (an ambiguous identity is never resolved by picking one). Returns a frozen copy. */
export function validateDescriptor(input: unknown): Validation<ReviewEvidenceDescriptor> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('DESCRIPTOR_INVALID_SHAPE');
  const errors = checkShape(input);
  if (errors.length > 0) return fail(...errors);
  const ref = validateEvidenceRef((input as { evidenceRef: unknown }).evidenceRef);
  if (!ref.ok) return fail(...ref.errors.map(e => `DESCRIPTOR_${e}`));
  const d = cloneJson(input) as ReviewEvidenceDescriptor;
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const p of d.projects) { if (seen.has(p.projectId)) bad.push('DESCRIPTOR_DUPLICATE_PROJECT_ID'); seen.add(p.projectId); }
  for (const f of d.findings) {
    if (!(FINDING_TYPES as readonly string[]).includes(f.type)) bad.push('DESCRIPTOR_FINDING_TYPE_UNKNOWN');
    if (new Set(f.projectIds).size !== f.projectIds.length) bad.push('DESCRIPTOR_FINDING_DUPLICATE_PROJECT_ID');
  }
  return bad.length > 0 ? fail(...new Set(bad)) : { ok: true, value: deepFreeze({ ...d, evidenceRef: ref.value }) };
}

const toHolders = (a: ProjectAccess['browse']): GrantHolders => ({
  anyone: a.anyone === true, anyLoggedIn: a.anyLoggedIn === true,
  groups: (a.groups ?? []).map(g => ({ name: String(g.name), via: String(g.via) })),
  roles: [...(a.roles ?? [])], directUserGrants: a.directUserGrants ?? 0, roleUserActors: a.roleUserActors ?? 0, dynamicHolders: [...(a.dynamicHolders ?? [])],
});
const NO_HOLDERS: GrantHolders = { anyone: false, anyLoggedIn: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] };

/**
 * Pure adapter: the stored snapshot's `accessGrants` (projects[] rows keyed by project KEY, findings[] with appliesTo keys) plus the project inventory
 * (which carries the Jira project IDs) become a descriptor keyed by project ID. A key that the inventory does not map to exactly one project ID is excluded
 * and counted. `grantsFailedKeys` are projects whose grant read failed (their rows are kept with grantsRead=false and empty holders).
 */
export function descriptorFromAccessGrants(input: {
  evidenceRef: EvidenceRef;
  accessGrants: { projects: ProjectAccess[]; findings: AccessFinding[] } | null;
  inventory: unknown;
  grantsFailedKeys?: readonly string[];
  siteAdministrators?: SiteAdministratorsEvidence | null;
}): ReviewEvidenceDescriptor {
  const idx = indexInventory(input.inventory);
  const keyToIds = new Map<string, string[]>();
  for (const p of idx.byId.values()) if (p.keyLabel) keyToIds.set(p.keyLabel, [...(keyToIds.get(p.keyLabel) ?? []), p.projectId]);
  const resolveKey = (k: string): string | null => { const ids = keyToIds.get(k); return ids && ids.length === 1 ? ids[0] : null; };
  const excluded = new Map<string, number>();
  const bump = (r: string) => excluded.set(r, (excluded.get(r) ?? 0) + 1);
  const projects: ProjectEvidenceRow[] = [];
  const seen = new Set<string>();
  for (const row of input.accessGrants?.projects ?? []) {
    const id = resolveKey(row.key);
    if (id === null) { bump(keyToIds.has(row.key) ? 'KEY_MAPS_TO_MORE_THAN_ONE_PROJECT_ID' : 'PROJECT_ID_NOT_IN_INVENTORY'); continue; }
    if (seen.has(id)) { bump('DUPLICATE_PROJECT_ROW'); continue; }
    seen.add(id);
    projects.push({ projectId: id, keyLabel: row.key, style: row.style ?? null, grantsRead: true, browse: toHolders(row.browse), administer: toHolders(row.administer) });
  }
  for (const k of input.grantsFailedKeys ?? []) {
    const id = resolveKey(k);
    if (id === null) { bump('PROJECT_ID_NOT_IN_INVENTORY'); continue; }
    if (!seen.has(id)) { seen.add(id); projects.push({ projectId: id, keyLabel: k, style: null, grantsRead: false, browse: NO_HOLDERS, administer: NO_HOLDERS }); }
  }
  const findings: FindingEvidenceRow[] = (input.accessGrants?.findings ?? []).map(f => {
    const ids: string[] = [];
    for (const k of f.appliesTo ?? []) { const id = resolveKey(k); if (id === null) bump('FINDING_PROJECT_ID_NOT_IN_INVENTORY'); else if (!ids.includes(id)) ids.push(id); }
    return { findingId: f.id, type: f.type, severity: f.severity, projectIds: ids.sort() };
  });
  projects.sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
  return {
    evidenceRef: input.evidenceRef, projects, findings, siteAdministrators: input.siteAdministrators ?? null,
    excludedProjectRows: [...excluded.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([reason, count]) => ({ reason, count })),
  };
}
