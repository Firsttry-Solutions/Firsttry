/**
 * R77 platform-neutral contracts (PROTOTYPE, no platform support is claimed).
 *
 * Pure domain: no @forge import, no platform SDK, no I/O, no clock, no randomness. Type names carry no product vocabulary; platform-specific words live only in
 * `adapters/`. Reuses the existing ActorRef (pseudonym), canonical JSON hashing and coverage vocabulary instead of inventing parallel ones.
 *
 * Identity rules inherited from the existing domain: an id is the IDENTITY, a label is display text; an absent id means UNVERIFIED (never promoted from a label);
 * no direct identifier (account id, e-mail, display name) is stored: principals appear only as platform-qualified pseudonyms.
 */
import { createHash } from 'crypto';
import { contentHashOf, fail, parseUtcIso, type Validation } from '../enterprise/canonical';
import { containsDirectIdentifier, derivePseudonym, parseActorRef, type ActorHmac, type ActorRef } from '../enterprise/actorRef';

export const PLATFORM_IDS = ['JIRA_CLOUD', 'JIRA_DATA_CENTER', 'AZURE_DEVOPS', 'CONFLUENCE_CLOUD', 'GITHUB', 'ENTRA_ID', 'JSM_CLOUD', 'BITBUCKET_CLOUD', 'M365', 'GITLAB'] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

/** Same four states as the existing pack coverage vocabulary. */
export const COVERAGE_STATES = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] as const;
export type Coverage = (typeof COVERAGE_STATES)[number];
const RANK: Record<Coverage, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
export const worstCoverage = (xs: readonly Coverage[]): Coverage => xs.reduce<Coverage>((w, s) => (RANK[s] > RANK[w] ? s : w), 'COMPLETE');

/** How sure the documentation behind a claim is. Used on capability descriptors and docs; never on collected data. */
export type ClaimBasis = 'DOCUMENTED' | 'INFERRED' | 'UNKNOWN';

// ---- ActorRef (platform-qualified pseudonym) --------------------------------------------------------------------------------------------------------------

/** A person or service principal on one platform, reduced to a pseudonym. Two actors are the same only on the SAME platform and tenant scope. */
export interface PlatformActorRef { readonly platform: PlatformId; readonly scope: string; readonly actor: ActorRef }

const SCOPE_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const isValidScope = (s: unknown): s is string => typeof s === 'string' && SCOPE_RE.test(s);

/**
 * Derive the qualified pseudonym. For the original platform the native identifier goes straight into the existing derivation (so references already stored stay
 * equal: golden-tested). For every other platform the identifier is first bound to platform and scope with SHA-256 so characters outside the existing input
 * alphabet (descriptors, UPNs) never reach the HMAC message and equal native ids on different platforms or scopes cannot collide.
 */
export function derivePlatformActor(platform: PlatformId, scope: string, nativeId: string, hmac: ActorHmac): PlatformActorRef {
  if (!PLATFORM_IDS.includes(platform)) throw new Error('PLATFORM_INVALID');
  if (!isValidScope(scope)) throw new Error('SCOPE_INVALID');
  if (typeof nativeId !== 'string' || nativeId.length === 0 || nativeId.length > 512) throw new Error('ACTOR_INPUT_INVALID');
  const bound = platform === 'JIRA_CLOUD' ? nativeId : `${platform.toLowerCase()}.${createHash('sha256').update(`${platform}|${scope}|${nativeId}`, 'utf8').digest('hex').slice(0, 48)}`;
  return Object.freeze({ platform, scope, actor: derivePseudonym(bound, hmac) });
}

export const isSamePlatformActor = (a: PlatformActorRef, b: PlatformActorRef): boolean =>
  a.platform === b.platform && a.scope === b.scope && a.actor.kind === 'PSEUDONYM' && b.actor.kind === 'PSEUDONYM' && a.actor.ref === b.actor.ref;

// ---- ResourceRef ------------------------------------------------------------------------------------------------------------------------------------------

/** Neutral resource kinds. `nativeKind` keeps the platform's own word (for example 'azdo.project') so nothing is lost. */
export const RESOURCE_KINDS = ['CONTAINER', 'GROUP', 'ROLE', 'PERMISSION_SET', 'ORGANISATION'] as const;
export type ResourceKindN = (typeof RESOURCE_KINDS)[number];
export interface ResourceRef { readonly platform: PlatformId; readonly scope: string; readonly kind: ResourceKindN; readonly nativeKind: string; readonly id: string | null; readonly label: string | null; readonly verified: boolean }

const NATIVE_KIND_RE = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_.-]{0,63}$/;
/** Same rule as the existing resource identity: only a non-empty string or finite number is an id; a label that looks like a person identifier is dropped. */
export function makeResourceRef(platform: PlatformId, scope: string, kind: ResourceKindN, nativeKind: string, id: unknown, label: unknown): ResourceRef {
  if (!PLATFORM_IDS.includes(platform)) throw new Error('PLATFORM_INVALID');
  if (!isValidScope(scope)) throw new Error('SCOPE_INVALID');
  if (!RESOURCE_KINDS.includes(kind)) throw new Error('RESOURCE_KIND_INVALID');
  if (!NATIVE_KIND_RE.test(nativeKind)) throw new Error('NATIVE_KIND_INVALID');
  const idv = typeof id === 'string' && id.trim() !== '' && id.length <= 512 ? id : typeof id === 'number' && Number.isFinite(id) ? String(id) : null;
  const lab = typeof label === 'string' && label !== '' && label.length <= 200 && !containsDirectIdentifier(label) ? label : null;
  return Object.freeze({ platform, scope, kind, nativeKind, id: idv, label: lab, verified: idv !== null });
}
export const resourceKey = (r: ResourceRef): string => `${r.platform}|${r.scope}|${r.nativeKind}|${r.id ?? ''}`;

// ---- PermissionFact ---------------------------------------------------------------------------------------------------------------------------------------

export type SubjectRef =
  | { readonly type: 'PRINCIPAL'; readonly actor: PlatformActorRef }
  | { readonly type: 'GROUP'; readonly group: ResourceRef }
  | { readonly type: 'ROLE'; readonly role: ResourceRef }
  | { readonly type: 'DYNAMIC'; readonly holder: string }   // resolved at evaluation time (for example "the reporter"); never expanded to people
  | { readonly type: 'ANYONE' }              // unauthenticated / public
  | { readonly type: 'AUTHENTICATED_ANY' };  // any signed-in member of the tenant

export const GRANT_KINDS = ['DIRECT', 'GROUP', 'ROLE', 'PUBLIC', 'AUTHENTICATED_ANY', 'INHERITED'] as const;
export type GrantKind = (typeof GRANT_KINDS)[number];
export interface FactSource { readonly adapter: string; /** Logical dataset the fact came from, never a URL with identifiers. */ readonly dataset: string; readonly recordRef: string | null }
export interface PermissionFact {
  readonly subject: SubjectRef;
  readonly resource: ResourceRef;
  /** The platform's own permission or operation name; the neutral layer does not interpret it. */
  readonly permission: string;
  readonly effect: 'ALLOW' | 'DENY';
  readonly grantKind: GrantKind;
  readonly source: FactSource;
  readonly observedAtUtc: string;
  readonly coverage: Coverage;
}

export function subjectKey(s: SubjectRef): string {
  switch (s.type) {
    case 'PRINCIPAL': return `P|${s.actor.platform}|${s.actor.scope}|${s.actor.actor.kind === 'PSEUDONYM' ? s.actor.actor.ref : 'none'}`;
    case 'GROUP': return `G|${resourceKey(s.group)}`;
    case 'ROLE': return `R|${resourceKey(s.role)}`;
    case 'DYNAMIC': return `D|${s.holder}`;
    default: return s.type;
  }
}

export function validatePermissionFact(f: unknown): Validation<PermissionFact> {
  const e: string[] = [];
  if (!f || typeof f !== 'object') return fail('FACT_NOT_AN_OBJECT');
  const x = f as any;
  if (!x.subject || typeof x.subject !== 'object') e.push('FACT_SUBJECT_MISSING');
  else if (x.subject.type === 'PRINCIPAL') { if (!x.subject.actor || !PLATFORM_IDS.includes(x.subject.actor.platform) || !parseActorRef(x.subject.actor.actor).ok) e.push('FACT_SUBJECT_ACTOR_INVALID'); }
  else if (x.subject.type === 'GROUP' || x.subject.type === 'ROLE') { const r = x.subject.type === 'GROUP' ? x.subject.group : x.subject.role; if (!r || typeof r.kind !== 'string') e.push('FACT_SUBJECT_RESOURCE_INVALID'); }
  else if (x.subject.type === 'DYNAMIC') { if (typeof x.subject.holder !== 'string' || x.subject.holder === '' || x.subject.holder.length > 100) e.push('FACT_SUBJECT_DYNAMIC_INVALID'); }
  else if (x.subject.type !== 'ANYONE' && x.subject.type !== 'AUTHENTICATED_ANY') e.push('FACT_SUBJECT_TYPE_UNKNOWN');
  if (!x.resource || !PLATFORM_IDS.includes(x.resource.platform) || !RESOURCE_KINDS.includes(x.resource.kind)) e.push('FACT_RESOURCE_INVALID');
  if (typeof x.permission !== 'string' || x.permission === '' || x.permission.length > 200) e.push('FACT_PERMISSION_INVALID');
  if (x.effect !== 'ALLOW' && x.effect !== 'DENY') e.push('FACT_EFFECT_INVALID');
  if (!GRANT_KINDS.includes(x.grantKind)) e.push('FACT_GRANT_KIND_INVALID');
  if (!x.source || typeof x.source.adapter !== 'string' || typeof x.source.dataset !== 'string') e.push('FACT_SOURCE_INVALID');
  if (parseUtcIso(x.observedAtUtc) === null) e.push('FACT_OBSERVED_AT_INVALID');
  if (!COVERAGE_STATES.includes(x.coverage)) e.push('FACT_COVERAGE_INVALID');
  return e.length ? fail(...e) : { ok: true, value: x as PermissionFact };
}

/** Deterministic order so equal inputs always give equal evidence. */
export const sortFacts = (facts: readonly PermissionFact[]): PermissionFact[] =>
  [...facts].sort((a, b) => { const ka = `${resourceKey(a.resource)}|${a.permission}|${subjectKey(a.subject)}|${a.effect}`, kb = `${resourceKey(b.resource)}|${b.permission}|${subjectKey(b.subject)}|${b.effect}`; return ka < kb ? -1 : ka > kb ? 1 : 0; });

// ---- EvidenceRecord envelope ------------------------------------------------------------------------------------------------------------------------------

export const EVIDENCE_RECORD_SCHEMA = 'firsttry-platform-evidence/1';
export const EVIDENCE_KINDS = ['PERMISSION_FACTS', 'PRINCIPALS', 'RESOURCES', 'MEMBERSHIPS', 'AUDIT_EVENTS'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export interface EvidenceRecord {
  readonly schema: typeof EVIDENCE_RECORD_SCHEMA;
  readonly platform: PlatformId; readonly scope: string; readonly kind: EvidenceKind;
  readonly observedAtUtc: string; readonly coverage: Coverage;
  /** Why coverage is not COMPLETE; null when COMPLETE. */
  readonly coverageReason: string | null;
  readonly count: number;
  readonly payload: readonly unknown[];
  /** sha256 over the canonical JSON of every other field. */
  readonly contentHash: string;
}

export function makeEvidenceRecord(i: { platform: PlatformId; scope: string; kind: EvidenceKind; observedAtUtc: string; coverage: Coverage; coverageReason: string | null; payload: readonly unknown[] }): EvidenceRecord {
  if (!PLATFORM_IDS.includes(i.platform)) throw new Error('PLATFORM_INVALID');
  if (!isValidScope(i.scope)) throw new Error('SCOPE_INVALID');
  if (!EVIDENCE_KINDS.includes(i.kind)) throw new Error('EVIDENCE_KIND_INVALID');
  if (parseUtcIso(i.observedAtUtc) === null) throw new Error('OBSERVED_AT_INVALID');
  if (i.coverage === 'COMPLETE' && i.coverageReason !== null) throw new Error('COVERAGE_REASON_ON_COMPLETE');
  if (i.coverage !== 'COMPLETE' && !i.coverageReason) throw new Error('COVERAGE_REASON_REQUIRED');
  const body = { schema: EVIDENCE_RECORD_SCHEMA, platform: i.platform, scope: i.scope, kind: i.kind, observedAtUtc: i.observedAtUtc, coverage: i.coverage, coverageReason: i.coverageReason, count: i.payload.length, payload: i.payload };
  return Object.freeze({ ...body, contentHash: contentHashOf(body) }) as EvidenceRecord;
}
/** Independent recomputation: true only if the stored hash equals the hash of the other fields. */
export function verifyEvidenceRecord(r: EvidenceRecord): boolean {
  if (!r || r.schema !== EVIDENCE_RECORD_SCHEMA || !Array.isArray(r.payload) || r.count !== r.payload.length) return false;
  const { contentHash, ...body } = r as any;
  try { return contentHashOf(body) === contentHash; } catch { return false; }
}

// ---- PlatformCapabilities ---------------------------------------------------------------------------------------------------------------------------------

export type PaginationStyle = 'OFFSET' | 'CURSOR' | 'CONTINUATION_TOKEN' | 'NONE';
export interface EvidenceCapability { readonly kind: EvidenceKind; readonly readable: boolean; readonly basis: ClaimBasis; readonly note: string }
export interface PlatformCapabilities {
  readonly platform: PlatformId;
  readonly evidence: readonly EvidenceCapability[];
  readonly pagination: { readonly style: PaginationStyle; readonly maxPageSize: number | null; readonly basis: ClaimBasis };
  readonly rateLimit: { readonly model: string; readonly basis: ClaimBasis; /** What the adapter does on a throttle response. */ readonly onThrottle: 'STOP_AND_MARK_PARTIAL' };
  /** Days the platform keeps its own audit log; null = UNKNOWN. */
  readonly auditLogRetentionDays: number | null;
  readonly auditRetentionBasis: ClaimBasis;
  /** Always false: the neutral layer has no write path. R68 requires a separate assessment per write capability. */
  readonly writeSupported: false;
  readonly maturity: 'VERIFIED_IN_PRODUCT' | 'PROTOTYPE_FAKE_FIXTURES';
}

// ---- CollectionAdapter port -------------------------------------------------------------------------------------------------------------------------------

/** Which service host the request targets (Azure DevOps uses separate hosts for core, graph/identity and audit). The host injects the real base URL. */
export type TransportService = 'default' | 'core' | 'vssps' | 'auditservice';
export interface TransportRequest { readonly service?: TransportService; readonly dataset: string; readonly path: string; readonly query?: Readonly<Record<string, string | number>>; readonly continuation?: string | null }
export interface TransportResponse { readonly status: number; readonly body: unknown; /** Value of a Retry-After style header, in seconds, when the platform sent one. */ readonly retryAfterSeconds?: number | null; /** Continuation token or next-page marker from the platform, if any. */ readonly next?: string | null }
/** Read-only transport. The domain never constructs credentials: the host injects an implementation (real HTTP in production, fixtures in tests). */
export interface ReadTransport { get(req: TransportRequest): Promise<TransportResponse> }

export interface CollectionLimits { readonly maxPagesPerDataset: number; readonly maxRecordsPerDataset: number; readonly maxBodyBytes: number }
export const DEFAULT_LIMITS: CollectionLimits = Object.freeze({ maxPagesPerDataset: 50, maxRecordsPerDataset: 10_000, maxBodyBytes: 1_000_000 });

export interface CollectionDiagnostic { readonly dataset: string; readonly code: string; readonly detail: string | null }
export interface CollectionContext { readonly transport: ReadTransport; readonly hmac: ActorHmac; readonly scope: string; readonly nowUtc: string; readonly limits?: CollectionLimits }
export interface PrincipalRecord { readonly actor: PlatformActorRef; readonly memberOf: readonly string[] }
export interface CollectionResult {
  readonly platform: PlatformId; readonly scope: string; readonly observedAtUtc: string;
  readonly resources: readonly ResourceRef[];
  readonly principals: readonly PrincipalRecord[];
  readonly facts: readonly PermissionFact[];
  readonly evidence: readonly EvidenceRecord[];
  readonly coverageByDataset: Readonly<Record<string, Coverage>>;
  readonly coverage: Coverage;
  readonly diagnostics: readonly CollectionDiagnostic[];
}
export interface CollectionAdapter {
  readonly id: string;
  capabilities(): PlatformCapabilities;
  collect(ctx: CollectionContext): Promise<CollectionResult>;
}
