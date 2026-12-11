/**
 * WS6 (XP20-XP22) platform-neutral grant type. FIXTURE CONTRACT ONLY: no platform support is claimed, nothing here is wired into the product runtime.
 *
 * `NormalisedGrant` is one principal holding one effective level on one resource, WITH its provenance. Provenance is the point: several platforms return only the
 * highest effective level and cannot say whether it came from a direct grant, a group or inheritance. Such a grant carries `source: 'UNKNOWN'`; no mapper may promote
 * UNKNOWN to DIRECT/GROUP/INHERITED unless the platform's documented response says so (hostile-tested). The resource type is the existing neutral `ResourceRef` and the
 * principal is the existing platform-qualified pseudonym: no parallel identity types are introduced and no direct identifier (name, e-mail, login) is ever stored.
 *
 * Pure: no I/O, no clock, no randomness, no platform vocabulary in declared names (guarded by tests/domain/platform/neutralBoundary.test.ts).
 */
import { parseUtcIso, fail, type Validation } from '../enterprise/canonical';
import { parseActorRef } from '../enterprise/actorRef';
import { COVERAGE_STATES, PLATFORM_IDS, resourceKey, type Coverage, type PlatformActorRef, type PlatformId, type ResourceRef } from './contracts';

export const GRANT_PROVENANCE = ['DIRECT', 'GROUP', 'INHERITED', 'UNKNOWN'] as const;
export type GrantProvenance = (typeof GRANT_PROVENANCE)[number];
/** ACTIVE = in force now; ELIGIBLE = may be activated on request (time-bound elevation); NOT_APPLICABLE = the platform has no such distinction. */
export const GRANT_ACTIVATIONS = ['ACTIVE', 'ELIGIBLE', 'NOT_APPLICABLE'] as const;
export type GrantActivation = (typeof GRANT_ACTIVATIONS)[number];

/** Neutral alias: a resource is the existing neutral reference. */
export type NeutralResource = ResourceRef;

export interface NormalisedGrant {
  readonly platform: PlatformId;
  readonly principal: PlatformActorRef;
  readonly resource: NeutralResource;
  /** The platform's own level word (for example 'admin', '40', 'owner'). Not interpreted here. */
  readonly effectiveLevel: string;
  readonly source: GrantProvenance;
  readonly activation: GrantActivation;
  /** Logical dataset the grant came from (never a URL with identifiers). */
  readonly dataset: string;
  readonly observedAtUtc: string;
  readonly coverage: Coverage;
}

export const grantKey = (g: NormalisedGrant): string => `${resourceKey(g.resource)}|${g.principal.platform}|${g.principal.scope}|${g.principal.actor.kind === 'PSEUDONYM' ? g.principal.actor.ref : 'none'}|${g.activation}`;
export const sortGrants = (xs: readonly NormalisedGrant[]): NormalisedGrant[] => [...xs].sort((a, b) => { const ka = grantKey(a), kb = grantKey(b); return ka < kb ? -1 : ka > kb ? 1 : 0; });

export function validateGrant(g: unknown): Validation<NormalisedGrant> {
  if (!g || typeof g !== 'object') return fail('GRANT_NOT_AN_OBJECT');
  const x = g as any; const e: string[] = [];
  if (!PLATFORM_IDS.includes(x.platform)) e.push('GRANT_PLATFORM_INVALID');
  if (!x.principal || x.principal.platform !== x.platform || !parseActorRef(x.principal.actor).ok || x.principal.actor.kind !== 'PSEUDONYM') e.push('GRANT_PRINCIPAL_INVALID');
  if (!x.resource || x.resource.platform !== x.platform || typeof x.resource.nativeKind !== 'string') e.push('GRANT_RESOURCE_INVALID');
  if (typeof x.effectiveLevel !== 'string' || x.effectiveLevel === '' || x.effectiveLevel.length > 100) e.push('GRANT_LEVEL_INVALID');
  if (!GRANT_PROVENANCE.includes(x.source)) e.push('GRANT_SOURCE_INVALID');
  if (!GRANT_ACTIVATIONS.includes(x.activation)) e.push('GRANT_ACTIVATION_INVALID');
  if (typeof x.dataset !== 'string' || x.dataset === '') e.push('GRANT_DATASET_INVALID');
  if (parseUtcIso(x.observedAtUtc) === null) e.push('GRANT_OBSERVED_AT_INVALID');
  if (!COVERAGE_STATES.includes(x.coverage)) e.push('GRANT_COVERAGE_INVALID');
  return e.length ? fail(...e) : { ok: true, value: x as NormalisedGrant };
}

/** Distinct principals holding any grant on a resource, by provenance. Pure counting helper shared by the mapper tests. */
export function countByProvenance(xs: readonly NormalisedGrant[]): Record<GrantProvenance, number> {
  const o: Record<GrantProvenance, number> = { DIRECT: 0, GROUP: 0, INHERITED: 0, UNKNOWN: 0 };
  for (const g of xs) o[g.source]++;
  return o;
}

/** Result of mapping one fixture payload. `skipped` counts records dropped as malformed; any skip or unfetched page makes coverage PARTIAL. */
export interface GrantMapResult { readonly grants: readonly NormalisedGrant[]; readonly skipped: number; readonly coverage: Coverage; readonly reasons: readonly string[] }

/** Own-property read of a plain object field; never walks the prototype chain. */
export const ownField = (o: unknown, k: string): unknown => (o && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);
