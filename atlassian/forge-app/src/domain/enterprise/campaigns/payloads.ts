/**
 * Campaign payloads carried by Lane 1 GovernanceRecords:
 *   kind CAMPAIGN, payloadType TEMPLATE   immutable template version (create-only key from templateId + version)
 *   kind CAMPAIGN, payloadType INSTANCE   one record per status VERSION of a campaign instance (v1 = creation, each transition supersedes the previous)
 *   kind REVIEW_ITEM                      one record per assignment REVISION of an item (seq 1 = creation; reassignment supersedes)
 *
 * Immutable core of an instance (identical in every version): campaignKey, revision, evidence binding, template body + hash, scope, scope resolution,
 * item list, period, series, approvers, rebasedFrom, creation fingerprint. Only `version`, `status` and `lastTransition` change between versions.
 * Derived values (overdue, item status, progress) are never stored.
 */
import { assessedSeverityOfNewItem } from './priorityIndex';
import { HEX64, UTC_ISO_PATTERN, compileStrict, contentHashOf, fail, parseUtcIso, type JsonValue, type Validation } from '../canonical';
import { createGovernanceRecord, deriveIdempotencyKey, deriveRecordId, validateGovernanceRecord, verifyLineage, type GovernanceRecord, type PayloadValidators } from '../governanceRecord';
import { NO_ACTOR, type ActorRef } from '../actorRef';
import { validateEvidenceRef, type EvidenceRef } from '../evidenceRef';
import { CAMPAIGN_STATUSES, type AssigneeRef, type CampaignStatus, type ReviewItemType, REVIEW_ITEM_TYPES, SEPARATION_FLAGS, type SeparationFlag } from './types';
import { validateTemplate, verifyTemplateIntegrity, type CampaignTemplate } from './template';
import { validateScope, type CampaignScope, type ScopeResolution } from './scope';
import { sha256Hex } from '../canonical';

export const MAX_APPROVERS = 20;
export const MAX_EXCLUDED_REPORTED = 200;
const REASON = '^[A-Z][A-Z0-9_]{2,63}$';
const REQ_ID = '^[A-Za-z0-9._:-]{8,128}$';
const ID = '^[a-z]{2,4}_[0-9a-f]{32}$';
const UTC = { type: 'string', pattern: UTC_ISO_PATTERN };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const h16 = (s: string): string => sha256Hex(s).slice(0, 16);

export interface CampaignRef { readonly recordId: string; readonly campaignKey: string; readonly revision: number; readonly evidenceContentHash: string }
export interface LastTransition { readonly requestId: string; readonly fromStatus: CampaignStatus | null; readonly toStatus: CampaignStatus; readonly reasonCode: string; readonly atUtc: string }
export interface CampaignPeriod { readonly startUtc: string; readonly endUtc: string; readonly dueAtUtc: string }
export interface ScopeResolutionSummary {
  readonly itemSetHash: string; readonly itemCount: number; readonly reviewableCount: number; readonly notReviewableCount: number; readonly evidenceReasons: readonly string[];
  readonly excluded: ReadonlyArray<{ reason: string; projectId: string | null }>; readonly excludedTotal: number; readonly unknownProjectIds: readonly string[];
}
export interface CampaignInstancePayload {
  readonly payloadType: 'INSTANCE';
  readonly campaignKey: string; readonly revision: number; readonly rootRecordId: string;
  readonly rebasedFrom: { readonly recordId: string; readonly evidenceContentHash: string } | null;
  readonly version: number; readonly status: CampaignStatus; readonly lastTransition: LastTransition;
  readonly template: CampaignTemplate; readonly templateHash: string;
  readonly evidence: EvidenceRef; readonly bindingHash: string;
  readonly scope: CampaignScope; readonly scopeResolution: ScopeResolutionSummary;
  readonly itemRecordIds: readonly string[];
  readonly period: CampaignPeriod;
  readonly series: { readonly seriesId: string; readonly index: number } | null;
  /** v1 only (hashed pseudonyms). Absent in v2 and in a transformed record. */
  readonly approvers?: readonly string[];
  /** v2 (R76F IDENT2): the approver slots; `commitment` null = erased by a transformation. The identity lives only in the erasable, bound link outside the hash. */
  readonly attrVersion?: 2; readonly approverSlots?: readonly ApproverSlot[];
  readonly transformedFrom?: TransformedFrom;
  readonly creationFingerprint: string;
}
export interface ApproverSlot { readonly slotId: string; readonly commitment: string | null }
/** C6.2: a record that was rewritten by an authorised erasure states what it was rewritten from. The original signature/hash never authenticates the transformed content. */
export interface TransformedFrom { readonly recordId: string; readonly originalContentSha256: string; readonly originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' }
/** Stored (v2) assignee forms; consumers only ever see the resolved `AssigneeRef` view (campaigns/attributionView.ts). */
export type StoredAssignee = { readonly kind: 'ACTOR_COMMITTED'; readonly ref: string } | { readonly kind: 'ACTOR_ERASED'; readonly ref: 'ERASED' };
export const ERASED_ASSIGNEE_MARK = 'ERASED' as const;
export interface TemplatePayload { readonly payloadType: 'TEMPLATE'; readonly template: CampaignTemplate; readonly templateHash: string }
export interface ItemAssignment {
  readonly assignee: AssigneeRef; readonly assignedAtUtc: string; readonly dueAtUtc: string; readonly requestId: string;
  readonly reasonCode: string | null; readonly separation: SeparationFlag; readonly dueChangeReason: string | null;
}
export interface ReviewItemPayload {
  readonly campaign: { readonly recordId: string; readonly campaignKey: string; readonly revision: number };
  readonly rootRecordId: string; readonly itemKey: string; readonly itemType: ReviewItemType; readonly projectId: string | null; readonly indicative: boolean;
  readonly evidenceContentHash: string; readonly evidenceSupport: { readonly [k: string]: JsonValue };
  readonly reviewable: boolean; readonly notReviewableReasons: readonly string[];
  readonly seq: number; readonly assignment: ItemAssignment | null; readonly creationFingerprint: string;
  /** R76c: the catalogue severity assessed when the item was created (grant-derived types only). Absent on items created earlier: they keep the frozen legacy classification. Outside creationFingerprint and the item-set hash. */
  readonly assessedSeverity?: string;
  readonly transformedFrom?: TransformedFrom;
}

// ---- schemas -------------------------------------------------------------------------------------------------------------------------------------

const lastTransitionSchema = { type: 'object', additionalProperties: false, required: ['requestId', 'fromStatus', 'toStatus', 'reasonCode', 'atUtc'], properties: { requestId: { type: 'string', pattern: REQ_ID }, fromStatus: { anyOf: [{ type: 'null' }, { enum: [...CAMPAIGN_STATUSES] }] }, toStatus: { enum: [...CAMPAIGN_STATUSES] }, reasonCode: { type: 'string', pattern: REASON }, atUtc: UTC } };
const instanceSchemaObj = {
  type: 'object', additionalProperties: false,
  required: ['payloadType', 'campaignKey', 'revision', 'rootRecordId', 'rebasedFrom', 'version', 'status', 'lastTransition', 'template', 'templateHash', 'evidence', 'bindingHash', 'scope', 'scopeResolution', 'itemRecordIds', 'period', 'series', 'approvers', 'creationFingerprint'],
  properties: {
    payloadType: { const: 'INSTANCE' }, campaignKey: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' }, revision: { type: 'integer', minimum: 1, maximum: 9999 }, rootRecordId: { type: 'string', pattern: ID },
    rebasedFrom: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['recordId', 'evidenceContentHash'], properties: { recordId: { type: 'string', pattern: ID }, evidenceContentHash: { type: 'string', pattern: HEX64.source } } }] },
    version: { type: 'integer', minimum: 1, maximum: 9999 }, status: { enum: [...CAMPAIGN_STATUSES] }, lastTransition: lastTransitionSchema,
    template: { type: 'object' }, templateHash: { type: 'string', pattern: HEX64.source }, evidence: { type: 'object' }, bindingHash: { type: 'string', pattern: HEX64.source },
    scope: { type: 'object' },
    scopeResolution: { type: 'object', additionalProperties: false, required: ['itemSetHash', 'itemCount', 'reviewableCount', 'notReviewableCount', 'evidenceReasons', 'excluded', 'excludedTotal', 'unknownProjectIds'], properties: {
      itemSetHash: { type: 'string', pattern: HEX64.source }, itemCount: { type: 'integer', minimum: 1, maximum: 1000 }, reviewableCount: { type: 'integer', minimum: 0, maximum: 1000 }, notReviewableCount: { type: 'integer', minimum: 0, maximum: 1000 },
      evidenceReasons: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 100 } },
      excluded: { type: 'array', maxItems: MAX_EXCLUDED_REPORTED, items: { type: 'object', additionalProperties: false, required: ['reason', 'projectId'], properties: { reason: { type: 'string', pattern: REASON }, projectId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[0-9]{1,20}$' }] } } } },
      excludedTotal: { type: 'integer', minimum: 0, maximum: 1_000_000 }, unknownProjectIds: { type: 'array', maxItems: MAX_EXCLUDED_REPORTED, items: { type: 'string', pattern: '^[0-9]{1,20}$' } },
    } },
    itemRecordIds: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'string', pattern: ID } },
    period: { type: 'object', additionalProperties: false, required: ['startUtc', 'endUtc', 'dueAtUtc'], properties: { startUtc: UTC, endUtc: UTC, dueAtUtc: UTC } },
    series: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['seriesId', 'index'], properties: { seriesId: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,48}$' }, index: { type: 'integer', minimum: 0, maximum: 100000 } } }] },
    approvers: { type: 'array', maxItems: MAX_APPROVERS, items: { type: 'string', pattern: '^ap1_[0-9a-f]{16}$' } },
    creationFingerprint: { type: 'string', pattern: HEX64.source },
  },
};
const TRANSFORMED_FROM_SCHEMA = { type: 'object', additionalProperties: false, required: ['recordId', 'originalContentSha256', 'originalSignatureStatus'], properties: { recordId: { type: 'string', pattern: ID }, originalContentSha256: { type: 'string', pattern: HEX64.source }, originalSignatureStatus: { const: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' } } };
const SLOT_ID = '^[a-z][a-z0-9-]{0,23}$';
const instanceSchema = compileStrict(instanceSchemaObj);
const instanceSchemaV2 = compileStrict({
  ...instanceSchemaObj,
  required: [...instanceSchemaObj.required.filter(k => k !== 'approvers'), 'attrVersion', 'approverSlots'],
  properties: { ...Object.fromEntries(Object.entries(instanceSchemaObj.properties).filter(([k]) => k !== 'approvers')), attrVersion: { const: 2 }, transformedFrom: TRANSFORMED_FROM_SCHEMA,
    approverSlots: { type: 'array', maxItems: MAX_APPROVERS, items: { type: 'object', additionalProperties: false, required: ['slotId', 'commitment'], properties: { slotId: { type: 'string', pattern: SLOT_ID }, commitment: { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] } } } } },
});
/** One audit event carried as a CAMPAIGN record (the actor is the record's own actor field: NONE unless the identity flag is on). */
const auditSchema = compileStrict({ type: 'object', additionalProperties: false, required: ['payloadType', 'event'], properties: { payloadType: { const: 'AUDIT_EVENT' }, event: { type: 'object', additionalProperties: false,
  required: ['eventId', 'occurredAtUtc', 'kind', 'capability', 'outcome', 'subjectRef', 'evidenceContentHash', 'reasonCode'],
  properties: { eventId: { type: 'string', pattern: '^aud_[0-9a-f]{32}$' }, occurredAtUtc: UTC, kind: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{2,63}$' }, capability: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[A-Z_]{3,40}$' }] },
    outcome: { enum: ['ALLOWED', 'DENIED', 'FAILED'] }, subjectRef: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 120 }] }, evidenceContentHash: { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] }, reasonCode: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 80 }] } } } } });
const templateSchema = compileStrict({ type: 'object', additionalProperties: false, required: ['payloadType', 'template', 'templateHash'], properties: { payloadType: { const: 'TEMPLATE' }, template: { type: 'object' }, templateHash: { type: 'string', pattern: HEX64.source } } });
const assignmentSchema = { type: 'object', additionalProperties: false, required: ['assignee', 'assignedAtUtc', 'dueAtUtc', 'requestId', 'reasonCode', 'separation', 'dueChangeReason'], properties: {
  assignee: { anyOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'ref'], properties: { kind: { enum: ['ACTOR', 'ROLE_SLOT'] }, ref: { type: 'string', pattern: '^(ap1_[0-9a-f]{16}|[A-Z][A-Z0-9_]{1,39})$' } } },
    { type: 'object', additionalProperties: false, required: ['kind', 'ref'], properties: { kind: { const: 'ACTOR_COMMITTED' }, ref: { type: 'string', pattern: HEX64.source } } },
    { type: 'object', additionalProperties: false, required: ['kind', 'ref'], properties: { kind: { const: 'ACTOR_ERASED' }, ref: { const: 'ERASED' } } },
  ] },
  assignedAtUtc: UTC, dueAtUtc: UTC, requestId: { type: 'string', pattern: REQ_ID }, reasonCode: { anyOf: [{ type: 'null' }, { type: 'string', pattern: REASON }] },
  separation: { enum: [...SEPARATION_FLAGS] }, dueChangeReason: { anyOf: [{ type: 'null' }, { type: 'string', pattern: REASON }] },
} };
const itemSchema = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['campaign', 'rootRecordId', 'itemKey', 'itemType', 'projectId', 'indicative', 'evidenceContentHash', 'evidenceSupport', 'reviewable', 'notReviewableReasons', 'seq', 'assignment', 'creationFingerprint'],
  properties: {
    campaign: { type: 'object', additionalProperties: false, required: ['recordId', 'campaignKey', 'revision'], properties: { recordId: { type: 'string', pattern: ID }, campaignKey: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' }, revision: { type: 'integer', minimum: 1, maximum: 9999 } } },
    rootRecordId: { type: 'string', pattern: ID }, itemKey: { type: 'string', minLength: 3, maxLength: 200 }, itemType: { enum: [...REVIEW_ITEM_TYPES] },
    projectId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[0-9]{1,20}$' }] }, indicative: { type: 'boolean' }, evidenceContentHash: { type: 'string', pattern: HEX64.source }, evidenceSupport: { type: 'object' },
    reviewable: { type: 'boolean' }, notReviewableReasons: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 100 } },
    seq: { type: 'integer', minimum: 1, maximum: 9999 }, assignment: { anyOf: [{ type: 'null' }, assignmentSchema] }, creationFingerprint: { type: 'string', pattern: HEX64.source }, assessedSeverity: { enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] }, transformedFrom: TRANSFORMED_FROM_SCHEMA,
  },
});

/** Payload validators injected into every createGovernanceRecord / validateGovernanceRecord call of this lane. */
export const campaignPayloadValidators: PayloadValidators = Object.freeze({
  CAMPAIGN: (payload: Record<string, JsonValue>): string[] => {
    if (payload.payloadType === 'TEMPLATE') {
      const e = templateSchema(payload); if (e.length) return e;
      const t = verifyTemplateIntegrity(payload.template, payload.templateHash); return t.ok ? [] : [t.code as string];
    }
    if (payload.payloadType === 'AUDIT_EVENT') return auditSchema(payload);
    if (payload.payloadType !== 'INSTANCE') return ['CAMPAIGN_PAYLOAD_TYPE_UNKNOWN'];
    const v2 = (payload as { attrVersion?: unknown }).attrVersion === 2;
    const e = (v2 ? instanceSchemaV2 : instanceSchema)(payload); if (e.length) return e;
    const p = payload as unknown as CampaignInstancePayload;
    const bad: string[] = [];
    const tpl = verifyTemplateIntegrity(p.template, p.templateHash); if (!tpl.ok) bad.push(tpl.code as string);
    const ev = validateEvidenceRef(p.evidence); if (!ev.ok) bad.push('EVIDENCE_REF_INVALID'); else if (contentHashOf(ev.value) !== p.bindingHash) bad.push('EVIDENCE_BINDING_HASH_MISMATCH');
    if (!validateScope(p.scope).ok) bad.push('SCOPE_INVALID');
    const s = parseUtcIso(p.period.startUtc), en = parseUtcIso(p.period.endUtc), due = parseUtcIso(p.period.dueAtUtc);
    if (s === null || en === null || due === null || en <= s || due < s || due > en) bad.push('PERIOD_INVALID');
    if (new Set(p.itemRecordIds).size !== p.itemRecordIds.length) bad.push('ITEM_IDS_NOT_UNIQUE');
    if (p.itemRecordIds.length !== p.scopeResolution.itemCount) bad.push('ITEM_COUNT_MISMATCH');
    if (p.scopeResolution.reviewableCount + p.scopeResolution.notReviewableCount !== p.scopeResolution.itemCount) bad.push('ITEM_COUNTS_INCONSISTENT');
    if (p.lastTransition.toStatus !== p.status) bad.push('LAST_TRANSITION_STATUS_MISMATCH');
    if ((p.version === 1) !== (p.lastTransition.fromStatus === null)) bad.push('VERSION_TRANSITION_INCONSISTENT');
    if (v2) {
      const slots = p.approverSlots ?? [];
      if (new Set(slots.map(x => x.slotId)).size !== slots.length) bad.push('APPROVER_SLOTS_NOT_UNIQUE');
      const cs = slots.map(x => x.commitment).filter((x): x is string => x !== null);
      if (new Set(cs).size !== cs.length) bad.push('APPROVER_COMMITMENTS_NOT_UNIQUE');
    } else if (new Set(p.approvers).size !== (p.approvers ?? []).length) bad.push('APPROVERS_NOT_UNIQUE');
    return bad;
  },
  REVIEW_ITEM: (payload: Record<string, JsonValue>): string[] => {
    const e = itemSchema(payload); if (e.length) return e;
    const p = payload as unknown as ReviewItemPayload;
    const bad: string[] = [];
    if (p.reviewable === (p.notReviewableReasons.length > 0)) bad.push('REVIEWABLE_FLAG_INCONSISTENT');
    if (p.assignment) {
      const a = parseUtcIso(p.assignment.assignedAtUtc), d = parseUtcIso(p.assignment.dueAtUtc);
      if (a === null || d === null) bad.push('ASSIGNMENT_TIME_INVALID');
      if (!p.reviewable) bad.push('NOT_REVIEWABLE_ITEM_CANNOT_BE_ASSIGNED');
    }
    return bad;
  },
});

// ---- keys and ids --------------------------------------------------------------------------------------------------------------------------------

export const templateIdempotencyKey = (templateId: string, version: number): string => deriveIdempotencyKey('CAMPAIGN', ['tpl', templateId, `v${version}`]);
export const instanceIdempotencyKey = (campaignKey: string, revision: number, version: number): string => deriveIdempotencyKey('CAMPAIGN', ['i', campaignKey, `r${revision}`, `v${version}`]);
export const campaignRootId = (campaignKey: string, revision: number): string => deriveRecordId('CAMPAIGN', instanceIdempotencyKey(campaignKey, revision, 1));
export const itemIdempotencyKey = (campaignRecordId: string, itemKey: string, seq: number): string => deriveIdempotencyKey('REVIEW_ITEM', [campaignRecordId, h16(itemKey), `s${String(seq).padStart(6, '0')}`]);
export const itemRootId = (campaignRecordId: string, itemKey: string): string => deriveRecordId('REVIEW_ITEM', itemIdempotencyKey(campaignRecordId, itemKey, 1));
export const bindingHashOf = (ref: EvidenceRef): string => contentHashOf(ref);

// ---- builders ------------------------------------------------------------------------------------------------------------------------------------

type Built = Validation<GovernanceRecord>;
const obj = (p: object): { [k: string]: unknown } => p as unknown as { [k: string]: unknown };
export function buildTemplateRecord(templateInput: unknown, createdAtUtc: string, actor: ActorRef = NO_ACTOR): Built {
  const t = validateTemplate(templateInput);
  if (!t.ok) return fail(...t.errors);
  const payload: TemplatePayload = { payloadType: 'TEMPLATE', template: t.value, templateHash: contentHashOf(t.value) };
  return createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: templateIdempotencyKey(t.value.templateId, t.value.version), createdAtUtc, actor, payload: obj(payload) }, { payloadValidators: campaignPayloadValidators });
}

export interface NewCampaignInput {
  campaignKey: string; revision: number; rebasedFrom: CampaignInstancePayload['rebasedFrom'];
  template: CampaignTemplate; evidence: EvidenceRef; scope: CampaignScope; resolution: ScopeResolution; period: CampaignPeriod;
  series: CampaignInstancePayload['series']; approvers: readonly string[];
  /** v2: when present the record is written with commitments only and `approvers` is ignored. */ approverSlots?: readonly ApproverSlot[];
  requestId: string; createdAtUtc: string; actor: ActorRef;
}
/** Fingerprint of everything a creation request means (no timestamps, no request id): two requests with the same fingerprint are the same creation. */
export const creationFingerprintOf = (i: Pick<NewCampaignInput, 'campaignKey' | 'revision' | 'rebasedFrom' | 'template' | 'evidence' | 'scope' | 'period' | 'series' | 'approvers'> & { itemSetHash: string }): string =>
  contentHashOf({ campaignKey: i.campaignKey, revision: i.revision, rebasedFrom: i.rebasedFrom, templateHash: contentHashOf(i.template), bindingHash: contentHashOf(i.evidence), scope: i.scope, period: i.period, series: i.series, approvers: [...i.approvers].sort(cmp), itemSetHash: i.itemSetHash });

/**
 * R77 (IDENT2 finding): what the creation fingerprint of a campaign INSTANCE payload is made of.
 *  KEYED_COMMITMENTS  v2 (`attrVersion: 2`): taken over per-slot commitments (installation scope + subject binding key; an attacker who knows the pseudonyms cannot recompute it);
 *  UNKEYED_LEGACY     v1 record that still lists pseudonyms: the fingerprint is an unkeyed hash over that list and CAN confirm a guessed list (flagged; removed by the identity transformation / erasure);
 *  NO_IDENTITY        no approvers at all.
 */
export type CreationFingerprintClass = 'KEYED_COMMITMENTS' | 'UNKEYED_LEGACY' | 'NO_IDENTITY';
export function creationFingerprintClassOf(p: Pick<CampaignInstancePayload, 'attrVersion' | 'approvers' | 'approverSlots'>): CreationFingerprintClass {
  if (p.attrVersion === 2) return (p.approverSlots ?? []).length > 0 ? 'KEYED_COMMITMENTS' : 'NO_IDENTITY';
  return (p.approvers ?? []).length > 0 ? 'UNKEYED_LEGACY' : 'NO_IDENTITY';
}

export function buildCampaignV1(i: NewCampaignInput): Built {
  // R77 FPRINT: named approvers are written ONLY as keyed commitments (approverSlots). The legacy v1 shape (pseudonym list + UNKEYED creation fingerprint over it) is never generated.
  if (i.approvers.length > 0 && !i.approverSlots) return { ok: false, errors: ['LEGACY_UNKEYED_APPROVERS_NOT_GENERATED'] } as Built;
  const rootRecordId = campaignRootId(i.campaignKey, i.revision);
  const itemRecordIds = i.resolution.items.map(it => itemRootId(rootRecordId, it.itemKey)).sort(cmp);
  const payload: CampaignInstancePayload = {
    payloadType: 'INSTANCE', campaignKey: i.campaignKey, revision: i.revision, rootRecordId, rebasedFrom: i.rebasedFrom, version: 1, status: 'DRAFT',
    lastTransition: { requestId: i.requestId, fromStatus: null, toStatus: 'DRAFT', reasonCode: 'CAMPAIGN_CREATED', atUtc: i.createdAtUtc },
    template: i.template, templateHash: contentHashOf(i.template), evidence: i.evidence, bindingHash: bindingHashOf(i.evidence), scope: i.scope,
    scopeResolution: {
      itemSetHash: i.resolution.itemSetHash, itemCount: i.resolution.items.length, reviewableCount: i.resolution.reviewableCount, notReviewableCount: i.resolution.notReviewableCount,
      evidenceReasons: [...i.resolution.evidenceReasons], excluded: i.resolution.excluded.slice(0, MAX_EXCLUDED_REPORTED).map(x => ({ reason: x.reason, projectId: x.projectId })), excludedTotal: i.resolution.excluded.length,
      unknownProjectIds: i.resolution.unknownProjectIds.slice(0, MAX_EXCLUDED_REPORTED),
    },
    itemRecordIds, period: i.period, series: i.series,
    ...(i.approverSlots ? { attrVersion: 2 as const, approverSlots: i.approverSlots.map(x => ({ slotId: x.slotId, commitment: x.commitment })) } : { approvers: [...i.approvers].sort(cmp) }),
    // v2: the fingerprint is taken over COMMITMENTS, never over pseudonyms (an unkeyed hash of a pseudonym list is a lookup handle for the identity)
    creationFingerprint: creationFingerprintOf({ ...i, approvers: i.approverSlots ? i.approverSlots.map(x => x.commitment ?? 'ERASED') : i.approvers, itemSetHash: i.resolution.itemSetHash }),
  };
  return createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: instanceIdempotencyKey(i.campaignKey, i.revision, 1), createdAtUtc: i.createdAtUtc, actor: i.actor, payload: obj(payload) }, { payloadValidators: campaignPayloadValidators });
}

/** Next status version of a campaign: same immutable core, new version/status/lastTransition, supersedes the previous version. */
export function buildCampaignNextVersion(prev: GovernanceRecord, next: { status: CampaignStatus; lastTransition: LastTransition }, createdAtUtc: string, actor: ActorRef): Built {
  const p = prev.payload as unknown as CampaignInstancePayload;
  const payload: CampaignInstancePayload = { ...p, version: p.version + 1, status: next.status, lastTransition: next.lastTransition };
  return createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: instanceIdempotencyKey(p.campaignKey, p.revision, p.version + 1), createdAtUtc, actor, payload: obj(payload), supersedes: { recordId: prev.recordId, contentHash: prev.contentHash } }, { payloadValidators: campaignPayloadValidators });
}

export function buildItemV1(campaign: GovernanceRecord, r: ScopeResolution['items'][number], createdAtUtc: string, actor: ActorRef): Built {
  const c = campaign.payload as unknown as CampaignInstancePayload;
  const root = itemRootId(c.rootRecordId, r.itemKey);
  const payload: ReviewItemPayload = {
    campaign: { recordId: c.rootRecordId, campaignKey: c.campaignKey, revision: c.revision }, rootRecordId: root, itemKey: r.itemKey, itemType: r.type, projectId: r.projectId, indicative: r.indicative,
    evidenceContentHash: c.evidence.contentHash, evidenceSupport: r.evidenceSupport, reviewable: r.reviewable, notReviewableReasons: [...r.notReviewableReasons], seq: 1, assignment: null,
    creationFingerprint: contentHashOf({ campaign: c.rootRecordId, item: r }),
    ...(assessedSeverityOfNewItem(r.type) !== undefined ? { assessedSeverity: assessedSeverityOfNewItem(r.type) as string } : {}),
  };
  return createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: itemIdempotencyKey(c.rootRecordId, r.itemKey, 1), createdAtUtc, actor, payload: obj(payload) }, { payloadValidators: campaignPayloadValidators });
}

export type StoredItemAssignment = Omit<ItemAssignment, 'assignee'> & { readonly assignee: AssigneeRef | StoredAssignee };
export function buildItemNextRevision(prev: GovernanceRecord, assignment: ItemAssignment | StoredItemAssignment, createdAtUtc: string, actor: ActorRef): Built {
  const p = prev.payload as unknown as ReviewItemPayload;
  const payload: ReviewItemPayload = { ...p, seq: p.seq + 1, assignment: assignment as ItemAssignment };
  return createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: itemIdempotencyKey(p.campaign.recordId, p.itemKey, p.seq + 1), createdAtUtc, actor, payload: obj(payload), supersedes: { recordId: prev.recordId, contentHash: prev.contentHash } }, { payloadValidators: campaignPayloadValidators });
}

export const auditIdempotencyKey = (eventId: string): string => deriveIdempotencyKey('CAMPAIGN', ['aud', eventId]);
/** Audit event as an append-only governance record (create-only; the id is derived from the deterministic event id, so a replayed mutation appends nothing twice). */
export function buildAuditRecord(event: { eventId: string; occurredAtUtc: string; kind: string; capability: string | null; outcome: string; subjectRef: string | null; evidenceContentHash: string | null; reasonCode: string | null }, actor: ActorRef): Built {
  const { eventId, occurredAtUtc, kind, capability, outcome, subjectRef, evidenceContentHash, reasonCode } = event;
  return createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: auditIdempotencyKey(eventId), createdAtUtc: occurredAtUtc, actor, payload: obj({ payloadType: 'AUDIT_EVENT', event: { eventId, occurredAtUtc, kind, capability, outcome, subjectRef, evidenceContentHash, reasonCode } }) }, { payloadValidators: campaignPayloadValidators });
}
export const campaignPayloadOf = (r: GovernanceRecord): CampaignInstancePayload => r.payload as unknown as CampaignInstancePayload;
export const itemPayloadOf = (r: GovernanceRecord): ReviewItemPayload => r.payload as unknown as ReviewItemPayload;
export const campaignRefOf = (r: GovernanceRecord): CampaignRef => { const p = campaignPayloadOf(r); return { recordId: p.rootRecordId, campaignKey: p.campaignKey, revision: p.revision, evidenceContentHash: p.evidence.contentHash }; };

// ---- binding and lineage integrity ---------------------------------------------------------------------------------------------------------------

export const immutableCoreHashOf = (p: CampaignInstancePayload): string => immutableCore(p);
const immutableCore = (p: CampaignInstancePayload): string => { const { version: _v, status: _s, lastTransition: _l, transformedFrom: _t, ...core } = p; /* transformedFrom is per-version provenance (R76F), not part of the immutable core */ return contentHashOf(core); };

/**
 * Verify the immutable evidence binding and the structure of one stored campaign: every status version validates and chains; the evidence binding, template,
 * scope, item list and every other core field are identical in every version (so the bound reference was never changed); versions are consecutive; every
 * supplied item record carries the campaign's evidence hash and belongs to the campaign. `expectedEvidenceHash` additionally asserts the binding equals a
 * hash the caller holds from elsewhere (for example the committed run manifest).
 */
export function verifyCampaignIntegrity(versions: readonly unknown[], items: readonly unknown[] = [], opts: { expectedEvidenceHash?: string } = {}): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const lineage = verifyLineage(versions, { payloadValidators: campaignPayloadValidators });
  problems.push(...lineage.problems);
  const valid: GovernanceRecord[] = [];
  for (const v of versions) { const r = validateGovernanceRecord(v, { payloadValidators: campaignPayloadValidators }); if (r.ok) valid.push(r.value); }
  if (valid.length === 0) return { ok: false, problems: [...new Set([...problems, 'NO_VALID_CAMPAIGN_VERSION'])].sort() };
  const ordered = [...valid].sort((a, b) => campaignPayloadOf(a).version - campaignPayloadOf(b).version);
  const first = campaignPayloadOf(ordered[0]);
  const core = immutableCore(first);
  ordered.forEach((r, n) => {
    const p = campaignPayloadOf(r);
    if (r.kind !== 'CAMPAIGN' || p.payloadType !== 'INSTANCE') problems.push('NOT_A_CAMPAIGN_INSTANCE');
    if (p.version !== n + 1) problems.push('VERSIONS_NOT_CONSECUTIVE');
    if (immutableCore(p) !== core) problems.push('IMMUTABLE_CORE_CHANGED');
    if (p.evidence.contentHash !== first.evidence.contentHash || p.bindingHash !== first.bindingHash) problems.push('EVIDENCE_BINDING_CHANGED');
    if (n === 0 && (r.recordId !== p.rootRecordId || r.supersedes !== null)) problems.push('ROOT_RECORD_MISMATCH');
    if (n > 0 && r.supersedes?.recordId !== ordered[n - 1].recordId) problems.push('VERSION_NOT_CHAINED_TO_PREVIOUS');
  });
  if (opts.expectedEvidenceHash !== undefined && opts.expectedEvidenceHash !== first.evidence.contentHash) problems.push('BOUND_EVIDENCE_DIFFERS_FROM_EXPECTED');
  const idSet = new Set(first.itemRecordIds);
  for (const raw of items) {
    const r = validateGovernanceRecord(raw, { payloadValidators: campaignPayloadValidators });
    if (!r.ok) { problems.push('ITEM_RECORD_INVALID'); continue; }
    const ip = itemPayloadOf(r.value);
    if (r.value.kind !== 'REVIEW_ITEM') { problems.push('NOT_A_REVIEW_ITEM'); continue; }
    if (ip.campaign.recordId !== first.rootRecordId) problems.push('ITEM_BELONGS_TO_OTHER_CAMPAIGN');
    if (ip.evidenceContentHash !== first.evidence.contentHash) problems.push('ITEM_EVIDENCE_HASH_DIFFERS_FROM_CAMPAIGN');
    if (!idSet.has(ip.rootRecordId)) problems.push('ITEM_NOT_IN_CAMPAIGN_ITEM_LIST');
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)].sort() };
}
