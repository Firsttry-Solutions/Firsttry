/**
 * Campaign orchestration service over an INJECTED storage interface. No Jira call, no ambient clock, no global state.
 *
 * Storage layout (Lane 1 key registry, nothing invented):
 *   recordKey('CAMPAIGN', id)            template versions (create-only) and campaign status versions (create-only, one key per version)
 *   recordKey('REVIEW_ITEM', id)         item revisions (create-only, one key per sequence number)
 *   lineageHeadKey('CAMPAIGN', root)     head pointer { recordId, contentHash, version, materialized }  (the ONLY mutable cell of a campaign; moved by CAS)
 *   lineageHeadKey('REVIEW_ITEM', root)  head pointer { recordId, contentHash, seq }                     (moved by CAS)
 * Write protocol for a new revision: create-only write of the record, then CAS of the head from the exact head value that was read. A crash between the two
 * leaves an orphan revision that chains to the current head; the next writer ROLLS FORWARD (adopts it) instead of being blocked. Two concurrent writers: one wins
 * the create-only slot, the other receives CONFLICT and re-reads. Nothing is ever deleted or overwritten.
 *
 * Every operation re-authorises through authorizeCampaignAction first, returns an audit event as data (DENIED included), and validates all input.
 */
import { authorityNotice, authorityOfRef, type CollectionAuthority } from '../collection/authority';
import { canonicalJson, parseUtcIso } from '../canonical';
import { deriveRecordId, validateGovernanceRecord, type GovernanceRecord } from '../governanceRecord';
import { lineageHeadKey, recordKey, templateKey, KEY_FAMILIES } from '../storageKeys';
import { DEFAULT_SOD_CONFIG, type SodConfig } from '../policyDefaults';
import { containsDirectIdentifier, NO_ACTOR, type ActorRef } from '../actorRef';
import { FREE_TEXT_LIMITS, refuseLabel } from '../freeText';
import type { AuditEvent, AuthVerifier, Clock, Page, PageRequest } from '../sharedContracts';
import { MAX_PAGE_LIMIT } from '../sharedContracts';
import { makeAuditEvent } from './audit';
import { authorizeCampaignAction, isAdministratorContext, projectItemForViewer, viewTierForItem, type AuthContext, type CampaignAction, type ItemViewDto } from './authorization';
import { contributorKey, contributorReadyKey, CONTRIBUTOR_CELL } from './contributorIndex';
import { campaignContributorToken } from '../attributionBinding';
import { planAssignment, type AssignmentRequest } from './assignment';
import {
  buildCampaignNextVersion, buildCampaignV1, buildItemNextRevision, buildItemV1, buildTemplateRecord, campaignPayloadOf, campaignPayloadValidators, itemPayloadOf, templateIdempotencyKey, verifyCampaignIntegrity,
  itemRootId, campaignRootId, itemIdempotencyKey, type CampaignInstancePayload, type CampaignPeriod,
} from './payloads';
import { MAX_APPROVERS, immutableCoreHashOf, type StoredItemAssignment } from './payloads';
import { ASSIGNEE_PURPOSE, ASSIGNEE_SLOT, APPROVER_PURPOSE, resolveApprovers, viewItemRecord, type AttributionWriter } from './attributionView';
import { buildShard, chunkOfIndex, priorityEntryOf, priorityShardKey, reconcileCampaignIndex, PRIORITY_SHARD_SIZE } from './priorityIndex';
import { resolveScope, validateScope, type ScopeResolution } from './scope';
import { computeProgress, effectiveDueUtc, isItemOverdue, itemStatusOf, planTransition, type CampaignProgress, type TransitionRequest } from './stateMachine';
import { instanceWindow, nextInstanceToCreate, seriesCampaignKey } from './recurrence';
import { validateDescriptor, type ReviewEvidenceDescriptor } from './evidenceDescriptor';
import type { CampaignTemplate } from './template';
import type { CampaignStatus, ItemDecisionSummary } from './types';
import type { EntitlementState } from '../sharedContracts';
import type { CampaignSignoffView, ReviewItemView } from '../decisions/ports';

/** Storage the service needs. The Forge adapter (not part of this slice) implements it with KVS get / transactional set / listing by prefix. */
export interface CampaignKv {
  get(key: string): Promise<string | null>;
  /** Writes only when the key is absent. Returns false (and writes nothing) when it exists. */
  createIfAbsent(key: string, value: string): Promise<boolean>;
  /** Writes `next` only when the current value equals `expected` (null = absent). Returns whether it wrote. */
  compareAndSet(key: string, expected: string | null, next: string): Promise<boolean>;
  listKeys(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; next: string | null }>;
}
/** Lane 3B supplies this; the default (absent) means no decisions exist. This lane never writes decisions. */
export interface DecisionSummaryProvider { summariesFor(itemRecordIds: readonly string[]): Promise<ItemDecisionSummary[]> }
export interface ServiceDeps {
  kv: CampaignKv; clock: Clock; decisions?: DecisionSummaryProvider;
  /** Verifier built from the caller's OWN request (sealer, tenant, invocation). Absent: every authorised action is denied (fail closed). */
  verifier?: AuthVerifier;
  /** Shared policy default (SEPARATION_REQUIRED unless an explicit single-administrator opt-in). */
  sod?: SodConfig;
  /** Feature flag, default OFF: real (pseudonymous) actor identity is persisted only when on. OFF: records and audit events carry NONE and person-attributed assignment is refused. */
  identityPersistence?: boolean;
  /** R76F IDENT2: when present, NEW person references are written as payload v2 (commitment inside the hash, bound erasable link outside it). Absent: writes that name a person (approvers, ACTOR assignee) are REFUSED with ATTRIBUTION_STORE_UNAVAILABLE (R77: legacy v1 writes are no longer generated); reads of stored v1 records still work and are labelled LEGACY_UNKEYED_V1. Production composition injects it. */
  attribution?: AttributionWriter;
}

export interface ServiceResult<T> { ok: boolean; data?: T; code?: string; detail?: string[]; replay?: boolean; audit: AuditEvent[] }

const MAX_SCAN_PER_PAGE = 200;
const MATERIALISE_BATCH_MAX = 25;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface CampaignHead { recordId: string; contentHash: string; version: number; materialized: number }
interface ItemHead { recordId: string; contentHash: string; seq: number }
const headText = (h: CampaignHead | ItemHead): string => canonicalJson(h);
/** JSON.parse with an explicit failure state: the caller decides what an unparseable value means (here always STORAGE_CORRUPT). */
function tryParse(text: string): { parsed: true; value: unknown; error?: undefined } | { parsed: false; error: string; value?: undefined } {
  try { return { parsed: true, value: JSON.parse(text) }; } catch (e) { return { parsed: false, error: 'UNPARSEABLE_JSON' }; }
}

export interface CreateInput {
  campaignKey?: string; template: { templateId: string; version: number }; scope: unknown; descriptor: unknown;
  period?: { startUtc: string; endUtc: string }; series?: { seriesId: string; index: number };
  approvers?: readonly string[]; requestId: string; expectedEvidenceHash?: string;
  /** Internal: set by reviseCampaignForNewEvidence. */
  revision?: number; rebasedFrom?: { recordId: string; evidenceContentHash: string };
}
export type CreateOut = { campaignId: string; version: number; status: CampaignStatus; itemCount: number; reviewableCount: number; notReviewableCount: number };

export function createCampaignService(deps: ServiceDeps) {
  const nowUtc = (): string => new Date(deps.clock.nowMs()).toISOString();
  const sod = deps.sod ?? DEFAULT_SOD_CONFIG;
  const identityOn = deps.identityPersistence === true;
  /** The actor that may be PERSISTED (records, audit events). In-memory authority checks keep using the verified actor. */
  const persisted = (a: ActorRef): ActorRef => (identityOn ? a : NO_ACTOR);

  // ---- helpers -----------------------------------------------------------------------------------------------------------------------------------
  const done = <T>(data: T, audit: AuditEvent[], replay = false): ServiceResult<T> => ({ ok: true, data, replay, audit });
  const failed = <T = never>(code: string, audit: AuditEvent[], detail: string[] = []): ServiceResult<T> => ({ ok: false, code, detail, audit });
  const audit = (a: { kind: string; actor: ActorRef; capability: AuditEvent['capability']; outcome: AuditEvent['outcome']; subjectRef: string | null; evidence?: string | null; reason: string | null; discriminator?: string }): AuditEvent =>
    makeAuditEvent({ kind: a.kind, occurredAtUtc: nowUtc(), actor: persisted(a.actor), capability: a.capability, outcome: a.outcome, subjectRef: a.subjectRef, evidenceContentHash: a.evidence ?? null, reasonCode: a.reason, discriminator: a.discriminator });

  /** null when allowed; otherwise the denial result (code DENIED:<reason>) carrying a DENIED audit event. */
  function gate(action: CampaignAction, auth: AuthContext, subjectRef: string | null): ServiceResult<never> | null {
    const d = authorizeCampaignAction(action, auth, deps.verifier, deps.clock.nowMs());
    if (d.allow) return null;
    const reason = (d as { reason: string }).reason;
    return failed<never>(`DENIED:${reason}`, [audit({ kind: `CAMPAIGN_${action}`, actor: NO_ACTOR, capability: d.capability, outcome: 'DENIED', subjectRef, reason })]);
  }

  function parseRecord(text: string | null): GovernanceRecord | null {
    if (text === null) return null;
    const parsed = tryParse(text);   // unparseable text yields null here and is reported by every caller as STORAGE_CORRUPT, never treated as absent
    if (!parsed.parsed) return null;
    const v = validateGovernanceRecord(parsed.value, { payloadValidators: campaignPayloadValidators });
    return v.ok ? v.value : null;
  }
  function parseHead<T extends CampaignHead | ItemHead>(text: string | null): T | null {
    if (text === null) return null;
    const parsed = tryParse(text);
    if (!parsed.parsed) return null;
    const h = parsed.value as T;
    return h && typeof h.recordId === 'string' && /^[0-9a-f]{64}$/.test(h.contentHash) ? h : null;
  }

  async function loadCampaign(rootId: string): Promise<{ head: CampaignHead; headText: string; record: GovernanceRecord } | { error: string }> {
    const key = lineageHeadKey('CAMPAIGN', rootId);
    const ht = await deps.kv.get(key);
    if (ht === null) return { error: 'CAMPAIGN_NOT_FOUND' };
    const head = parseHead<CampaignHead>(ht);
    if (!head) return { error: 'STORAGE_CORRUPT:CAMPAIGN_HEAD' };
    const rt = await deps.kv.get(recordKey('CAMPAIGN', head.recordId));
    const record = parseRecord(rt);
    if (!record) return { error: rt === null ? 'STORAGE_INCONSISTENT:CAMPAIGN_HEAD_WITHOUT_RECORD' : 'STORAGE_CORRUPT:CAMPAIGN_RECORD' };
    if (record.contentHash !== head.contentHash) return { error: 'STORAGE_CORRUPT:CAMPAIGN_HEAD_HASH_MISMATCH' };
    if (campaignPayloadOf(record).rootRecordId !== rootId) return { error: 'STORAGE_CORRUPT:CAMPAIGN_ROOT_MISMATCH' };
    return { head, headText: ht, record };
  }
  async function loadItem(rootId: string): Promise<{ head: ItemHead; headText: string; record: GovernanceRecord; view: GovernanceRecord } | { error: string }> {
    const ht = await deps.kv.get(lineageHeadKey('REVIEW_ITEM', rootId));
    if (ht === null) return { error: 'ITEM_NOT_FOUND' };
    const head = parseHead<ItemHead>(ht);
    if (!head) return { error: 'STORAGE_CORRUPT:ITEM_HEAD' };
    const rt = await deps.kv.get(recordKey('REVIEW_ITEM', head.recordId));
    const record = parseRecord(rt);
    if (!record) return { error: rt === null ? 'STORAGE_INCONSISTENT:ITEM_HEAD_WITHOUT_RECORD' : 'STORAGE_CORRUPT:ITEM_RECORD' };
    if (record.contentHash !== head.contentHash) return { error: 'STORAGE_CORRUPT:ITEM_HEAD_HASH_MISMATCH' };
    return { head, headText: ht, record, view: await viewItemRecord(record, deps.attribution ?? null) };
  }

  /**
   * Append one revision: create-only record write, then CAS of the head from the exact value read. Returns APPENDED, ADOPTED_OTHER (a different writer's revision
   * occupied the slot and was rolled forward: the caller must report CONFLICT) or a failure code. `sameRequest` recognises our own earlier, crashed attempt.
   */
  async function commitNext(kind: 'CAMPAIGN' | 'REVIEW_ITEM', headKey: string, prevHeadText: string, prev: GovernanceRecord, next: GovernanceRecord, headFor: (r: GovernanceRecord) => CampaignHead | ItemHead, sameRequest: (r: GovernanceRecord) => boolean):
    Promise<{ status: 'APPENDED' | 'ADOPTED_SAME_REQUEST' | 'CONFLICT' | 'FAILED'; code?: string }> {
    const key = recordKey(kind, next.recordId);
    const created = await deps.kv.createIfAbsent(key, canonicalJson(next));
    let landed = next;
    if (!created) {
      const existing = parseRecord(await deps.kv.get(key));
      if (!existing) return { status: 'FAILED', code: 'STORAGE_CORRUPT:REVISION_SLOT' };
      if (existing.supersedes?.recordId !== prev.recordId || existing.supersedes.contentHash !== prev.contentHash) return { status: 'FAILED', code: 'STORAGE_CORRUPT:REVISION_DOES_NOT_CHAIN' };
      landed = existing;
    }
    const wrote = await deps.kv.compareAndSet(headKey, prevHeadText, headText(headFor(landed)));
    if (!wrote) {
      const cur = parseHead<CampaignHead | ItemHead>(await deps.kv.get(headKey));
      if (cur && cur.recordId === landed.recordId) return created ? { status: 'APPENDED' } : sameRequest(landed) ? { status: 'ADOPTED_SAME_REQUEST' } : { status: 'CONFLICT' };
      return { status: 'CONFLICT' };
    }
    if (created) return { status: 'APPENDED' };
    return sameRequest(landed) ? { status: 'ADOPTED_SAME_REQUEST' } : { status: 'CONFLICT' };
  }

  async function readDecisions(ids: readonly string[]): Promise<ItemDecisionSummary[]> {
    return deps.decisions ? deps.decisions.summariesFor(ids) : [];
  }

  async function readAllItems(c: CampaignInstancePayload, asView = false): Promise<{ items: GovernanceRecord[]; missing: number }> {
    const items: GovernanceRecord[] = []; let missing = 0;
    for (const id of c.itemRecordIds) { const l = await loadItem(id); if ('error' in l) missing++; else items.push(asView ? l.view : l.record); }
    return { items, missing };
  }

  // ---- templates ---------------------------------------------------------------------------------------------------------------------------------

  async function createTemplate(auth: AuthContext, templateInput: unknown): Promise<ServiceResult<{ templateId: string; version: number; templateHash: string }>> {
    const g = gate('CREATE_TEMPLATE', auth, null); if (g) return g;
    const nm = (templateInput as { name?: unknown } | null)?.name; const nameRefusal = nm === undefined ? null : refuseLabel(nm, FREE_TEXT_LIMITS.TEMPLATE_NAME_MAX);   // R76 PRIV3: minimisation of a free-text label (shape guard; a person's name cannot be detected)
    if (nameRefusal !== null) return failed('INPUT_INVALID', [audit({ kind: 'CAMPAIGN_TEMPLATE_CREATE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: null, reason: 'INPUT_INVALID' })], ['TEMPLATE_NAME_' + nameRefusal]);
    const rec = buildTemplateRecord(templateInput, nowUtc(), persisted(auth.actor));
    if (!rec.ok) return failed('INPUT_INVALID', [audit({ kind: 'CAMPAIGN_TEMPLATE_CREATE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: null, reason: 'INPUT_INVALID' })], rec.errors);
    const p = rec.value.payload as unknown as { template: CampaignTemplate; templateHash: string };
    const key = templateKey(rec.value.recordId);
    const subject = `template:${p.template.templateId}:v${p.template.version}`;
    const created = await deps.kv.createIfAbsent(key, canonicalJson(rec.value));
    const data = { templateId: p.template.templateId, version: p.template.version, templateHash: p.templateHash };
    if (created) return done(data, [audit({ kind: 'CAMPAIGN_TEMPLATE_CREATED', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: subject, reason: null })]);
    const existing = parseRecord(await deps.kv.get(key));
    if (!existing) return failed('STORAGE_CORRUPT:TEMPLATE_RECORD', [audit({ kind: 'CAMPAIGN_TEMPLATE_CREATE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, reason: 'STORAGE_CORRUPT' })]);
    if ((existing.payload as { templateHash?: string }).templateHash === p.templateHash) return done(data, [], true);
    return failed('TEMPLATE_VERSION_IMMUTABLE', [audit({ kind: 'CAMPAIGN_TEMPLATE_CREATE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, reason: 'TEMPLATE_VERSION_IMMUTABLE' })], ['publish a new version number']);
  }

  async function loadTemplate(templateId: string, version: number): Promise<{ template: CampaignTemplate; hash: string } | { error: string }> {
    let id: string;
    try { id = deriveRecordId('CAMPAIGN', templateIdempotencyKey(templateId, version)); } catch (e) { return { error: 'TEMPLATE_REF_INVALID' }; }
    const rec = parseRecord(await deps.kv.get(templateKey(id)));
    if (!rec) return { error: 'TEMPLATE_NOT_FOUND' };
    const p = rec.payload as unknown as { template: CampaignTemplate; templateHash: string };
    return { template: p.template, hash: p.templateHash };
  }

  // ---- campaign creation -------------------------------------------------------------------------------------------------------------------------

  /** Dry run: what a scope would resolve to, with no write. Requires MANAGE_CAMPAIGNS (the preview exposes evidence detail). */
  async function previewScope(auth: AuthContext, descriptor: unknown, scope: unknown): Promise<ServiceResult<ScopeResolution>> {
    const g = gate('CREATE_CAMPAIGN', auth, null); if (g) return g;
    const r = resolveScope(descriptor, scope);
    return r.ok ? done(r.value, []) : failed('INPUT_INVALID', [], r.errors);
  }

  async function createCampaign(auth: AuthContext, input: CreateInput): Promise<ServiceResult<CreateOut>> {
    const g = gate('CREATE_CAMPAIGN', auth, null); if (g) return g;
    return createCampaignAs(auth.actor, input, null);
  }

  /** Shared body. `systemReason` is set only by the recurrence path (scheduled, no user: actor NONE, reason recorded on the audit event). Authorisation is the caller's job. */
  async function createCampaignAs(actor: ActorRef, input: CreateInput, systemReason: string | null): Promise<ServiceResult<CreateOut>> {
    const auth = { actor };
    const fail1 = (code: string, detail: string[] = []) => failed<never>(code, [audit({ kind: 'CAMPAIGN_CREATE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: null, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_') })], detail);
    if (!input || typeof input !== 'object' || typeof input.requestId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(input.requestId) || containsDirectIdentifier(input.requestId)) return fail1('INPUT_INVALID', ['REQUEST_ID_INVALID']);
    const tpl = await loadTemplate(input.template?.templateId, input.template?.version);
    if ('error' in tpl) return fail1(tpl.error);
    const d = validateDescriptor(input.descriptor); if (!d.ok) return fail1('INPUT_INVALID', d.errors);
    const sc = validateScope(input.scope); if (!sc.ok) return fail1('INPUT_INVALID', sc.errors);
    if (input.expectedEvidenceHash !== undefined && input.expectedEvidenceHash !== d.value.evidenceRef.contentHash) return fail1('EVIDENCE_HASH_MISMATCH');
    const approvers = input.approvers ?? [];
    if (!Array.isArray(approvers) || approvers.length > MAX_APPROVERS || approvers.some(a => typeof a !== 'string' || !/^ap1_[0-9a-f]{16}$/.test(a))) return fail1('INPUT_INVALID', ['APPROVERS_INVALID']);
    if (approvers.length > 0 && !identityOn) return fail1('IDENTITY_PERSISTENCE_NOT_APPROVED');
    const now = nowUtc();
    let period: CampaignPeriod, campaignKey: string, series: CampaignInstancePayload['series'] = null;
    if (input.series) {
      const rule = tpl.template.recurrence;
      if (!rule) return fail1('TEMPLATE_HAS_NO_RECURRENCE');
      let w;
      try { w = instanceWindow(rule, input.series.index, tpl.template.dueOffsetDays); campaignKey = seriesCampaignKey(input.series.seriesId, input.series.index); } catch (e) { return fail1('INPUT_INVALID', ['SERIES_INVALID']); }
      if (input.campaignKey !== undefined && input.campaignKey !== campaignKey) return fail1('INPUT_INVALID', ['CAMPAIGN_KEY_DOES_NOT_MATCH_SERIES']);
      if ((parseUtcIso(w.periodStartUtc) as number) > (parseUtcIso(now) as number)) return fail1('SERIES_INSTANCE_NOT_YET_DUE');
      period = { startUtc: w.periodStartUtc, endUtc: w.periodEndUtc, dueAtUtc: w.dueAtUtc };
      series = { seriesId: input.series.seriesId, index: input.series.index };
    } else {
      if (typeof input.campaignKey !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(input.campaignKey) || containsDirectIdentifier(input.campaignKey)) return fail1('INPUT_INVALID', ['CAMPAIGN_KEY_INVALID']);
      campaignKey = input.campaignKey;
      const s = parseUtcIso(input.period?.startUtc), e = parseUtcIso(input.period?.endUtc);
      if (s === null || e === null || e <= s || e - s > 366 * 86_400_000) return fail1('INPUT_INVALID', ['PERIOD_INVALID']);
      period = { startUtc: new Date(s).toISOString(), endUtc: new Date(e).toISOString(), dueAtUtc: new Date(Math.min(s + tpl.template.dueOffsetDays * 86_400_000, e)).toISOString() };
    }
    const revision = input.revision ?? 1;
    if (revision > 1 && !input.rebasedFrom) return fail1('INPUT_INVALID', ['REVISION_REQUIRES_REBASED_FROM']);
    const res = resolveScope(d.value, sc.value); if (!res.ok) return fail1('INPUT_INVALID', res.errors);
    if (res.value.zeroItems) return fail1('SCOPE_RESOLVES_TO_ZERO_ITEMS', [`excluded:${res.value.excluded.length}`, `unknownProjectIds:${res.value.unknownProjectIds.length}`]);
    let approverSlots: { slotId: string; commitment: string | null }[] | undefined;
    const sortedApprovers = [...approvers].sort(cmp);
    const rootId = campaignRootId(campaignKey, revision);
    // R77 FPRINT: the legacy v1 write (pseudonyms hashed into the record, UNKEYED creation fingerprint over the pseudonym list) is never produced again. No keyed attribution provider = typed refusal, nothing written.
    if (sortedApprovers.length > 0 && !deps.attribution) return fail1('ATTRIBUTION_STORE_UNAVAILABLE', ['KEYED_ATTRIBUTION_PROVIDER_UNAVAILABLE', 'no unkeyed fingerprint is generated; configure the attribution store and repeat the request, or create the campaign without named approvers']);
    if (deps.attribution && sortedApprovers.length > 0) {
      approverSlots = [];
      for (let i = 0; i < sortedApprovers.length; i++) {
        const pr = await deps.attribution.prepare({ recordId: rootId, slotId: `apv-${i}`, purpose: APPROVER_PURPOSE }, sortedApprovers[i]).catch(() => 'PREPARE_FAILED' as const);
        if (pr === null || pr === 'PREPARE_FAILED') return fail1('ATTRIBUTION_STORE_UNAVAILABLE', pr === 'PREPARE_FAILED' ? ['ATTRIBUTION_PREPARE_FAILED'] : undefined);
        approverSlots.push({ slotId: `apv-${i}`, commitment: pr.commitment });
      }
    }
    const built = buildCampaignV1({
      campaignKey, revision, rebasedFrom: input.rebasedFrom ?? null, template: tpl.template, evidence: d.value.evidenceRef, scope: sc.value, resolution: res.value, period, series, approvers, ...(approverSlots ? { approverSlots } : {}),
      requestId: input.requestId, createdAtUtc: now, actor: persisted(auth.actor),
    });
    if (!built.ok) return fail1('INPUT_INVALID', built.errors);
    const rec = built.value, p = campaignPayloadOf(rec);
    const summary = { campaignId: p.rootRecordId, version: 1, status: 'DRAFT' as CampaignStatus, itemCount: p.itemRecordIds.length, reviewableCount: p.scopeResolution.reviewableCount, notReviewableCount: p.scopeResolution.notReviewableCount };
    const subject = `campaign:${p.rootRecordId}`;
    const created = await deps.kv.createIfAbsent(recordKey('CAMPAIGN', rec.recordId), canonicalJson(rec));
    let isReplay = false;
    if (!created) {
      const existing = parseRecord(await deps.kv.get(recordKey('CAMPAIGN', rec.recordId)));
      if (!existing) return fail1('STORAGE_CORRUPT:CAMPAIGN_RECORD');
      if (campaignPayloadOf(existing).creationFingerprint !== p.creationFingerprint) return fail1('IDEMPOTENCY_KEY_CONFLICT', ['same campaign key and revision with different content (new evidence needs a new revision)']);
      isReplay = true;
    }
    // After a crash between the record write and the head write the STORED record is authoritative: a rebuilt record has a new createdAt and so a new content hash.
    const stored = isReplay ? (parseRecord(await deps.kv.get(recordKey('CAMPAIGN', rec.recordId))) ?? rec) : rec;
    if (approverSlots && deps.attribution) {
      const bound = immutableCoreHashOf(campaignPayloadOf(stored));
      for (let i = 0; i < sortedApprovers.length; i++) {
        const sealed = await deps.attribution.seal({ recordId: rootId, slotId: `apv-${i}`, purpose: APPROVER_PURPOSE }, bound, sortedApprovers[i]).catch(() => 'REFUSED' as const);
        if (sealed === 'REFUSED') return fail1('ATTRIBUTION_PENDING', ['repeat the same request to seal the attribution']);
      }
    }
    const headCreated = await deps.kv.createIfAbsent(lineageHeadKey('CAMPAIGN', rec.recordId), headText({ recordId: stored.recordId, contentHash: stored.contentHash, version: 1, materialized: 0 }));
    if (!headCreated && !isReplay) return fail1('STORAGE_INCONSISTENT:HEAD_EXISTS_WITHOUT_RECORD');
    // R77 FUTUREINT: only a campaign created by this code (fresh head) is marked; items cannot exist before this, so every assignment of a marked campaign has its contributor cell. A crash before this line leaves an unmarked campaign: the sign-off check then keeps using the item scan.
    if (headCreated) await deps.kv.createIfAbsent(contributorReadyKey(rec.recordId), CONTRIBUTOR_CELL);
    if (isReplay) {
      const cur = await loadCampaign(rec.recordId);
      if ('error' in cur) return fail1(cur.error);
      const cp = campaignPayloadOf(cur.record);
      // R77 FUTUREINT: a replay that finishes an interrupted creation (head written, marker not yet) marks the campaign only while NO item can exist (nothing materialised, first item head absent):
      // a campaign created before the index (items, assignments) is never marked, so it keeps the item scan.
      if (cur.head.materialized === 0 && cp.itemRecordIds.length > 0 && (await deps.kv.get(lineageHeadKey('REVIEW_ITEM', cp.itemRecordIds[0]))) === null) await deps.kv.createIfAbsent(contributorReadyKey(rec.recordId), CONTRIBUTOR_CELL);
      return done({ ...summary, version: cp.version, status: cp.status }, [audit({ kind: 'CAMPAIGN_CREATED', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: subject, evidence: p.evidence.contentHash, reason: systemReason })], true);
    }
    return done(summary, [audit({ kind: 'CAMPAIGN_CREATED', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: subject, evidence: p.evidence.contentHash, reason: systemReason })]);
  }

  // ---- item materialisation ----------------------------------------------------------------------------------------------------------------------

  async function materializeItems(auth: AuthContext, campaignId: string, descriptor: unknown, batchSize = MATERIALISE_BATCH_MAX): Promise<ServiceResult<{ materialized: number; total: number; complete: boolean }>> {
    const g = gate('MATERIALIZE_ITEMS', auth, `campaign:${String(campaignId).slice(0, 40)}`); if (g) return g;
    const fail1 = (code: string, detail: string[] = []) => failed<never>(code, [audit({ kind: 'CAMPAIGN_ITEMS_MATERIALIZE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: `campaign:${String(campaignId).slice(0, 40)}`, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_') })], detail);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MATERIALISE_BATCH_MAX) return fail1('INPUT_INVALID', ['BATCH_SIZE_INVALID']);
    const cur = await loadCampaign(campaignId); if ('error' in cur) return fail1(cur.error);
    const c = campaignPayloadOf(cur.record);
    if (c.status !== 'DRAFT') return fail1('CAMPAIGN_NOT_IN_DRAFT');
    const total = c.itemRecordIds.length;
    // Replay of a completed materialisation carries the final batch's event again (same deterministic id: `upto-<n>`), so an event lost with a crashed attempt is healed and a stored one is deduplicated.
    const completeEvent = () => audit({ kind: 'CAMPAIGN_ITEMS_MATERIALIZED', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: `campaign:${c.rootRecordId}`, evidence: c.evidence.contentHash, reason: null, discriminator: `upto-${total}` });
    if (cur.head.materialized >= total) return done({ materialized: total, total, complete: true }, [completeEvent()], true);
    const d = validateDescriptor(descriptor); if (!d.ok) return fail1('INPUT_INVALID', d.errors);
    if (!contentHashEq(d.value.evidenceRef, c.evidence)) return fail1('BOUND_EVIDENCE_MISMATCH');
    const res = resolveScope(d.value, c.scope); if (!res.ok) return fail1('INPUT_INVALID', res.errors);
    if (res.value.itemSetHash !== c.scopeResolution.itemSetHash) return fail1('RESOLUTION_DIFFERS_FROM_CAMPAIGN');
    const byRoot = new Map(res.value.items.map(i => [itemRootId(c.rootRecordId, i.itemKey), i]));
    const from = cur.head.materialized, to = Math.min(total, from + batchSize);
    const now = nowUtc();
    const shardEntries: ReturnType<typeof priorityEntryOf>[] = [];
    for (let n = from; n < to; n++) {
      const resolved = byRoot.get(c.itemRecordIds[n]);
      if (!resolved) return fail1('RESOLUTION_DIFFERS_FROM_CAMPAIGN');
      const built = buildItemV1(cur.record, resolved, now, persisted(auth.actor));
      if (!built.ok) return fail1('INPUT_INVALID', built.errors);
      const rec = built.value;
      const created = await deps.kv.createIfAbsent(recordKey('REVIEW_ITEM', rec.recordId), canonicalJson(rec));
      let landedItem = rec;
      if (!created) {
        const ex = parseRecord(await deps.kv.get(recordKey('REVIEW_ITEM', rec.recordId)));
        if (!ex || itemPayloadOf(ex).creationFingerprint !== itemPayloadOf(rec).creationFingerprint) return fail1('STORAGE_CORRUPT:ITEM_RECORD_DIFFERS');
        landedItem = ex;      // a crash between the record and its head: the stored record is authoritative (a rebuilt one has a new createdAt, so a new hash)
      }
      shardEntries.push(priorityEntryOf(itemPayloadOf(landedItem)));
      const headOk = await deps.kv.createIfAbsent(lineageHeadKey('REVIEW_ITEM', rec.recordId), headText({ recordId: landedItem.recordId, contentHash: landedItem.contentHash, seq: 1 }));
      if (!headOk) {
        const li = await loadItem(rec.recordId);   // an existing head (earlier attempt, or an already-assigned item) must resolve to a valid record
        if ('error' in li) return fail1(li.error);
      }
    }
    // R76: the priority index shard of a FULL aligned chunk, written with the items it describes (create-only; a replay writes the same bytes, an existing shard is left as it is)
    if (from % PRIORITY_SHARD_SIZE === 0 && to - from === Math.min(PRIORITY_SHARD_SIZE, total - from)) await deps.kv.createIfAbsent(priorityShardKey(c.rootRecordId, chunkOfIndex(from)), buildShard(c.rootRecordId, c.scopeResolution.itemSetHash, chunkOfIndex(from), shardEntries));
    // R76c: the final batch seals the index (manifest written LAST, only when every shard verifies; verify-and-seal only, never a rebuild here: a campaign materialised in small batches is finished by the pump backfill)
    if (to === total) await reconcileCampaignIndex({ read: (k) => deps.kv.get(k), write: (k, t) => deps.kv.createIfAbsent(k, t), entryOf: async () => null, mayWrite: async () => true }, { campaignId: c.rootRecordId, itemSetHash: c.scopeResolution.itemSetHash, itemRecordIds: c.itemRecordIds }, { builds: 0, reads: 1000, overwrite: false });
    const advanced = await deps.kv.compareAndSet(lineageHeadKey('CAMPAIGN', c.rootRecordId), cur.headText, headText({ ...cur.head, materialized: to }));
    if (!advanced) return fail1('CONFLICT');
    return done({ materialized: to, total, complete: to === total }, [audit({ kind: 'CAMPAIGN_ITEMS_MATERIALIZED', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: `campaign:${c.rootRecordId}`, evidence: c.evidence.contentHash, reason: null, discriminator: `upto-${to}` })]);
  }

  // ---- transitions -------------------------------------------------------------------------------------------------------------------------------

  async function loadProgressOf(cur: { record: GovernanceRecord }): Promise<{ progress: CampaignProgress; missing: number }> {
    const c = campaignPayloadOf(cur.record);
    const { items, missing } = await readAllItems(c, true);
    const decisions = await readDecisions(c.itemRecordIds);
    return { progress: computeProgress(cur.record, items, decisions, nowUtc()), missing };
  }

  async function transitionCampaign(auth: AuthContext, campaignId: string, req: TransitionRequest): Promise<ServiceResult<{ status: CampaignStatus; version: number }>> {
    const subject = `campaign:${String(campaignId).slice(0, 40)}`;
    const g = gate('TRANSITION_CAMPAIGN', auth, subject); if (g) return g;
    const fail1 = (code: string, detail: string[] = [], ev: string | null = null) => failed<never>(code, [audit({ kind: 'CAMPAIGN_TRANSITION', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, evidence: ev, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_'), discriminator: String(req?.requestId) })], detail);
    const cur = await loadCampaign(campaignId); if ('error' in cur) return fail1(cur.error);
    const c = campaignPayloadOf(cur.record);
    let progress: CampaignProgress | null = null;
    if (req && req.toStatus === 'COMPLETED') {
      const lp = await loadProgressOf(cur);
      if (lp.missing > 0) return fail1('STORAGE_INCONSISTENT:ITEMS_MISSING', [`missing:${lp.missing}`], c.evidence.contentHash);
      progress = lp.progress;
    }
    const plan = planTransition(cur.record, req, { nowUtc: nowUtc(), materializedCount: cur.head.materialized, progress });
    if (plan.status === 'REFUSED') return fail1(plan.code, [...plan.detail], c.evidence.contentHash);
    const transitionEvent = (reason: string) => audit({ kind: `CAMPAIGN_${req.toStatus}`, actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: subject, evidence: c.evidence.contentHash, reason, discriminator: req.requestId });
    // Replays carry the same (deterministic-id) event again: an event lost with a crashed first attempt is never lost for good; consumers de-duplicate by eventId.
    if (plan.status === 'REPLAY') return done({ status: c.status, version: c.version }, [transitionEvent(c.lastTransition.reasonCode)], true);
    const built = buildCampaignNextVersion(cur.record, plan.next, nowUtc(), persisted(auth.actor));
    if (!built.ok) return fail1('INPUT_INVALID', built.errors);
    const next = built.value;
    const r = await commitNext('CAMPAIGN', lineageHeadKey('CAMPAIGN', c.rootRecordId), cur.headText, cur.record, next, rec => ({ recordId: rec.recordId, contentHash: rec.contentHash, version: campaignPayloadOf(rec).version, materialized: cur.head.materialized }),
      rec => campaignPayloadOf(rec).lastTransition.requestId === req.requestId);
    if (r.status === 'FAILED') return fail1(r.code as string);
    if (r.status === 'CONFLICT') return fail1('VERSION_CONFLICT', [], c.evidence.contentHash);
    return done({ status: plan.next.status, version: c.version + 1 }, [transitionEvent(plan.next.lastTransition.reasonCode)], r.status === 'ADOPTED_SAME_REQUEST');
  }

  // ---- assignment --------------------------------------------------------------------------------------------------------------------------------

  async function assignItem(auth: AuthContext, campaignId: string, itemId: string, request: AssignmentRequest): Promise<ServiceResult<{ itemId: string; seq: number }>> {
    const subject = `item:${String(itemId).slice(0, 40)}`;
    const g = gate('ASSIGN_ITEM', auth, subject); if (g) return g;
    const fail1 = (code: string, ev: string | null = null) => failed<never>(code, [audit({ kind: 'ITEM_ASSIGN', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, evidence: ev, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_'), discriminator: String(request?.requestId) })]);
    const camp = await loadCampaign(campaignId); if ('error' in camp) return fail1(camp.error);
    const item = await loadItem(itemId); if ('error' in item) return fail1(item.error);
    const c = campaignPayloadOf(camp.record), ip = itemPayloadOf(item.view);
    const dec = (await readDecisions([itemId])).filter(d => d.itemRecordId === itemId).sort((a, b) => cmp(b.decidedAtUtc, a.decidedAtUtc))[0] ?? null;
    const approverRefs = (await resolveApprovers(camp.record, deps.attribution ?? null)).refs;
    const plan = planAssignment({ campaign: camp.record, item: item.view, request, nowUtc: nowUtc(), assigner: auth.actor, decision: dec, sod, identityPersistence: identityOn, approvers: approverRefs });
    if (plan.status === 'REFUSED') return fail1(plan.code, c.evidence.contentHash);
    const assignEvent = (kind: string, reason: string | null) => audit({ kind, actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: subject, evidence: c.evidence.contentHash, reason, discriminator: request.requestId });
    if (plan.status === 'REPLAY') return done({ itemId, seq: ip.seq }, [assignEvent(ip.seq > 2 ? 'ITEM_REASSIGNED' : 'ITEM_ASSIGNED', ip.assignment ? ip.assignment.reasonCode : null)], true);
    // v2 (R76F): a named person is committed inside the hash; the identity goes to a bound, erasable link written FIRST (unsealed) and sealed after the record exists.
    let stored: StoredItemAssignment = plan.assignment; let slot: { recordId: string; ref: string } | null = null;
    if (plan.assignment.assignee.kind === 'ACTOR' && !deps.attribution) return fail1('ATTRIBUTION_STORE_UNAVAILABLE', c.evidence.contentHash);   // R77 FPRINT: never write the identity into the hashed record (legacy v1); ROLE_SLOT assignment needs no identity and still works
    if (plan.assignment.assignee.kind === 'ACTOR' && deps.attribution) {
      const nextId = deriveRecordId('REVIEW_ITEM', itemIdempotencyKey(ip.campaign.recordId, ip.itemKey, ip.seq + 1));
      const pr = await deps.attribution.prepare({ recordId: nextId, slotId: ASSIGNEE_SLOT, purpose: ASSIGNEE_PURPOSE }, plan.assignment.assignee.ref).catch(() => 'PREPARE_FAILED' as const);
      if (pr === null || pr === 'PREPARE_FAILED') return fail1('ATTRIBUTION_STORE_UNAVAILABLE', c.evidence.contentHash);   // fail closed: never fall back to hashing the identity
      // R77 FUTUREINT: the contributor cell is written BEFORE the item revision (create-only, idempotent); failure refuses the assignment, so no assignee can exist without a cell.
      try {
        const key = await deps.attribution.keyFor(plan.assignment.assignee.ref);
        if (key === null) return fail1('ATTRIBUTION_STORE_UNAVAILABLE', c.evidence.contentHash);
        await deps.kv.createIfAbsent(contributorKey(c.rootRecordId, campaignContributorToken(key, deps.attribution.scopeDigest, c.rootRecordId)), CONTRIBUTOR_CELL);
      } catch { return fail1('ATTRIBUTION_STORE_UNAVAILABLE', c.evidence.contentHash); }
      stored = { ...plan.assignment, assignee: { kind: 'ACTOR_COMMITTED', ref: pr.commitment } }; slot = { recordId: nextId, ref: plan.assignment.assignee.ref };
    }
    const built = buildItemNextRevision(item.record, stored, nowUtc(), persisted(auth.actor));
    if (!built.ok) return fail1('INPUT_INVALID');
    const r = await commitNext('REVIEW_ITEM', lineageHeadKey('REVIEW_ITEM', itemId), item.headText, item.record, built.value, rec => ({ recordId: rec.recordId, contentHash: rec.contentHash, seq: itemPayloadOf(rec).seq }),
      rec => itemPayloadOf(rec).assignment?.requestId === request.requestId);
    if (r.status === 'FAILED') return fail1(r.code as string);
    if (r.status === 'CONFLICT') return fail1('ITEM_SEQUENCE_CONFLICT', c.evidence.contentHash);
    if (slot !== null && deps.attribution) {
      const landed = parseRecord(await deps.kv.get(recordKey('REVIEW_ITEM', slot.recordId)));
      const sealed = landed ? await deps.attribution.seal({ recordId: slot.recordId, slotId: ASSIGNEE_SLOT, purpose: ASSIGNEE_PURPOSE }, landed.contentHash, slot.ref).catch(() => 'REFUSED' as const) : 'REFUSED' as const;
      if (sealed === 'REFUSED') return failed('ATTRIBUTION_PENDING', [audit({ kind: 'ITEM_ASSIGN', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, reason: 'ATTRIBUTION_PENDING', discriminator: request.requestId })], ['repeat the same request to seal the attribution']);
    }
    return done({ itemId, seq: ip.seq + 1 }, [assignEvent(ip.assignment ? 'ITEM_REASSIGNED' : 'ITEM_ASSIGNED', plan.assignment.reasonCode)], r.status === 'ADOPTED_SAME_REQUEST');
  }

  // ---- revision on new evidence ------------------------------------------------------------------------------------------------------------------

  /**
   * A new evidence snapshot never rebinds a campaign. It creates revision n+1 of the same campaign key (same template, scope, period, approvers, series) resolved against
   * the NEW descriptor, then cancels the prior revision with reason SUPERSEDED_BY_NEWER_EVIDENCE. Both writes are idempotent; a crash between them is repaired by repeating the call.
   */
  async function reviseCampaignForNewEvidence(auth: AuthContext, priorCampaignId: string, input: { descriptor: unknown; requestId: string; expectedEvidenceHash?: string }): Promise<ServiceResult<{ campaignId: string; revision: number; priorCancelled: boolean }>> {
    const subject = `campaign:${String(priorCampaignId).slice(0, 40)}`;
    const g = gate('REVISE_CAMPAIGN', auth, subject); if (g) return g;
    const fail1 = (code: string, detail: string[] = []) => failed<never>(code, [audit({ kind: 'CAMPAIGN_REVISE', actor: auth.actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_') })], detail);
    const prior = await loadCampaign(priorCampaignId); if ('error' in prior) return fail1(prior.error);
    const p = campaignPayloadOf(prior.record);
    const d = validateDescriptor(input?.descriptor); if (!d.ok) return fail1('INPUT_INVALID', d.errors);
    const newer = d.value.evidenceRef;
    if (newer.contentHash === p.evidence.contentHash) return fail1('EVIDENCE_NOT_NEWER');
    if ((parseUtcIso(newer.collectedAtUtc) as number) <= (parseUtcIso(p.evidence.collectedAtUtc) as number)) return fail1('EVIDENCE_NOT_CHRONOLOGICALLY_NEWER');
    if (p.status === 'COMPLETED') return fail1('PRIOR_CAMPAIGN_COMPLETED');
    const revision = p.revision + 1;
    if (p.status !== 'CANCELLED') {
      const created = await createCampaign(auth, {
        campaignKey: p.campaignKey, template: { templateId: p.template.templateId, version: p.template.version }, scope: p.scope, descriptor: d.value, period: p.series ? undefined : { startUtc: p.period.startUtc, endUtc: p.period.endUtc },
        series: p.series ?? undefined, approvers: (await resolveApprovers(prior.record, deps.attribution ?? null)).refs, requestId: input.requestId, expectedEvidenceHash: input.expectedEvidenceHash, revision, rebasedFrom: { recordId: p.rootRecordId, evidenceContentHash: p.evidence.contentHash },
      });
      if (!created.ok) return { ok: false, code: created.code, detail: created.detail, audit: created.audit };
      const cancel = await transitionCampaign(auth, p.rootRecordId, { toStatus: 'CANCELLED', reasonCode: 'SUPERSEDED_BY_NEWER_EVIDENCE', requestId: `rev:${(created.data as { campaignId: string }).campaignId}`.slice(0, 128), expectedVersion: p.version });
      if (!cancel.ok && cancel.code !== 'VERSION_CONFLICT') return { ok: false, code: cancel.code, detail: cancel.detail, audit: [...created.audit, ...cancel.audit] };
      return done({ campaignId: (created.data as { campaignId: string }).campaignId, revision, priorCancelled: cancel.ok }, [...created.audit, ...cancel.audit], created.replay === true);
    }
    // Prior already cancelled: a repeat of a completed revision is a replay; anything else has nothing to revise.
    if (p.lastTransition.reasonCode === 'SUPERSEDED_BY_NEWER_EVIDENCE') {
      const nextId = campaignRootId(p.campaignKey, revision);
      const nxt = await loadCampaign(nextId);
      if (!('error' in nxt) && campaignPayloadOf(nxt.record).evidence.contentHash === newer.contentHash) return done({ campaignId: nextId, revision, priorCancelled: true }, [], true);
    }
    return fail1('PRIOR_CAMPAIGN_CANCELLED_NOTHING_TO_REVISE');
  }


  // ---- template listing ----------------------------------------------------------------------------------------------------------------------------

  async function listTemplates(auth: AuthContext, page: PageRequest): Promise<ServiceResult<Page<TemplateSummaryDto>>> {
    const g = gate('LIST_TEMPLATES', auth, null); if (g) return g;
    const lim = clampLimit(page); if (lim === null) return failed('INPUT_INVALID', [], ['PAGE_LIMIT_INVALID']);
    const listed = await deps.kv.listKeys(KEY_FAMILIES.TEMPLATE.prefix, page.cursor ?? null, lim);
    const out: TemplateSummaryDto[] = [];
    for (const k of listed.keys) {
      const rec = parseRecord(await deps.kv.get(k));
      if (!rec) return failed('STORAGE_CORRUPT:TEMPLATE_RECORD', []);
      const p = rec.payload as unknown as { template: CampaignTemplate; templateHash: string };
      out.push({ templateId: p.template.templateId, version: p.template.version, name: p.template.name, dueOffsetDays: p.template.dueOffsetDays, recurrence: p.template.recurrence, completion: p.template.completion, templateHash: p.templateHash });
    }
    return done({ items: out, nextCursor: listed.next, total: null, truncated: listed.next !== null }, []);
  }

  // ---- recurrence ----------------------------------------------------------------------------------------------------------------------------------

  /**
   * Materialise the next instance of a recurring series (compute + create, idempotent: the instance key is derived from the series id and index, so a repeat or a
   * concurrent call is a replay, and the same index with different evidence is IDEMPOTENCY_KEY_CONFLICT, never a second instance). Drift-free: windows come from the anchor.
   * Two origins: an administrator (full authorisation, MANAGE_CAMPAIGNS) or the SYSTEM (a scheduled invocation has NO administrator authority: it can only create the
   * DRAFT instance that an earlier administrator-created series already implies, records NO actor, and needs an entitlement of LICENSED or TRIAL: otherwise nothing is written).
   * Nothing is activated or assigned here; an administrator still has to materialise items and activate.
   */
  async function advanceRecurrence(origin: { auth: AuthContext } | { system: { entitlement: EntitlementState } }, fromCampaignId: string, descriptor: unknown): Promise<ServiceResult<RecurrenceAdvance>> {
    const subject = `campaign:${String(fromCampaignId).slice(0, 40)}`;
    let actor: ActorRef; let reason: string | null;
    if ('auth' in origin) { const g = gate('ADVANCE_RECURRENCE', origin.auth, subject); if (g) return g; actor = origin.auth.actor; reason = null; }
    else {
      if (origin.system?.entitlement !== 'LICENSED' && origin.system?.entitlement !== 'TRIAL') return failed('LICENSE_REQUIRED', []);
      actor = NO_ACTOR; reason = 'SCHEDULED_RECURRENCE';
    }
    const fail1 = (code: string, detail: string[] = []) => failed<never>(code, [audit({ kind: 'CAMPAIGN_RECURRENCE_ADVANCE', actor, capability: 'MANAGE_CAMPAIGNS', outcome: 'FAILED', subjectRef: subject, reason: code.slice(0, 60).replace(/[^A-Z0-9_]/g, '_') })], detail);
    const cur = await loadCampaign(fromCampaignId); if ('error' in cur) return fail1(cur.error);
    const p = campaignPayloadOf(cur.record);
    const rule = p.template.recurrence;
    if (!p.series || !rule) return done({ status: 'NOT_A_SERIES' }, []);
    const next = nextInstanceToCreate(rule, p.template.dueOffsetDays, nowUtc(), { index: p.series.index, createdAtUtc: p.lastTransition.atUtc });
    if (next.status === 'NOT_YET_DUE') return done({ status: 'NOT_YET_DUE', at: next.firstInstanceStartUtc }, []);
    if (next.status === 'UP_TO_DATE') return done({ status: 'UP_TO_DATE', at: next.nextStartsAtUtc }, []);
    if (next.status === 'CLOCK_REGRESSION') return fail1('CLOCK_REGRESSION', [`lastTransitionAtUtc:${next.lastCreatedAtUtc}`]);
    const index = next.instance.index;
    const created = await createCampaignAs(actor, {
      template: { templateId: p.template.templateId, version: p.template.version }, scope: p.scope, descriptor, series: { seriesId: p.series.seriesId, index },
      approvers: (await resolveApprovers(cur.record, deps.attribution ?? null)).refs, requestId: `adv:${p.series.seriesId}:${index}`.slice(0, 128),
    }, reason);
    if (!created.ok) return { ok: false, code: created.code, detail: created.detail, audit: created.audit };
    return done({ status: 'CREATED', campaignId: (created.data as CreateOut).campaignId, index, skipped: next.skipped, skippedCount: next.skippedCount }, created.audit, created.replay === true);
  }


  // ---- ports for Lane 3B (internal: no caller authority, the decisions service authorises its own caller) ----------------------------------------------

  /** Finding identity of an item for Lane 3B: the collector's finding id where the item type has one, else a stable synthetic id (such an item can never verify as resolved). */
  const FINDING_OF_TYPE: Readonly<Record<string, string>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 'PUBLIC_PROJECT_ACCESS', PROJECT_ANY_LOGGED_IN_BROWSE: 'ANY_LOGGED_IN_BROWSE', PROJECT_DIRECT_USER_GRANTS: 'DIRECT_USER_GRANTS' });
  async function reviewItemView(itemId: string): Promise<ReviewItemView | null> {
    if (typeof itemId !== 'string' || !/^rvw_[0-9a-f]{32}$/.test(itemId)) return null;
    const it = await loadItem(itemId); if ('error' in it) return null;
    const ip = itemPayloadOf(it.record);
    const camp = await loadCampaign(ip.campaign.recordId); if ('error' in camp) return null;
    const c = campaignPayloadOf(camp.record);
    const findingId = ip.itemType === 'FINDING_ON_PROJECT' ? String(ip.evidenceSupport.findingId ?? '') : (FINDING_OF_TYPE[ip.itemType] ?? `GRANT_REVIEW_${ip.itemType}`);
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(findingId)) return null;
    return {
      reviewItemId: itemId, campaignId: c.rootRecordId, state: ip.reviewable ? 'REVIEWABLE' : 'NOT_REVIEWABLE', notReviewableReasons: [...ip.notReviewableReasons],
      findingId, projectId: ip.projectId ?? 'SITE', observedIn: c.evidence,
      policyVersion: { policyId: `campaign-${c.template.templateId}`, version: c.template.version, contentHash: c.templateHash },
    };
  }
  async function campaignSignoffView(campaignId: string): Promise<CampaignSignoffView | null> {
    const cur = await loadCampaign(campaignId); if ('error' in cur) return null;
    const c = campaignPayloadOf(cur.record);
    const { items, missing } = await readAllItems(c, true);
    if (missing > 0) return null;
    const refs = new Set<string>();
    for (const it of items) { const a = itemPayloadOf(it).assignment?.assignee; if (a && a.kind === 'ACTOR') refs.add(a.ref); }
    const reviewerActors = [...refs].sort().map(ref => ({ kind: 'PSEUDONYM', ref }) as unknown as ActorRef);
    return { campaignId: c.rootRecordId, recordId: c.rootRecordId, contentHash: cur.record.contentHash, state: c.status === 'CLOSING' ? 'OPEN_FOR_SIGNOFF' : 'NOT_OPEN', reviewerActors };
  }

  // ---- reads (Lane 4 DTOs) -----------------------------------------------------------------------------------------------------------------------

  async function getCampaign(auth: AuthContext, campaignId: string): Promise<ServiceResult<CampaignSummaryDto>> {
    const g = gate('VIEW_CAMPAIGN', auth, `campaign:${String(campaignId).slice(0, 40)}`); if (g) return g;
    const cur = await loadCampaign(campaignId); if ('error' in cur) return failed(cur.error, []);
    return done(summaryOf(cur.record, cur.head.materialized, nowUtc()), []);
  }

  async function listCampaigns(auth: AuthContext, page: PageRequest): Promise<ServiceResult<Page<CampaignSummaryDto>>> {
    const g = gate('LIST_CAMPAIGNS', auth, null); if (g) return g;
    const lim = clampLimit(page); if (lim === null) return failed('INPUT_INVALID', [], ['PAGE_LIMIT_INVALID']);
    const prefix = CAMPAIGN_HEAD_PREFIX;
    const listed = await deps.kv.listKeys(prefix, page.cursor ?? null, lim);
    const out: CampaignSummaryDto[] = [];
    for (const k of listed.keys) {
      const root = k.slice(prefix.length);
      const cur = await loadCampaign(root);
      if ('error' in cur) return failed(cur.error, []);
      out.push(summaryOf(cur.record, cur.head.materialized, nowUtc()));
    }
    return done({ items: out, nextCursor: listed.next, total: null, truncated: listed.next !== null }, []);
  }

  async function getProgress(auth: AuthContext, campaignId: string): Promise<ServiceResult<CampaignProgressDto>> {
    const subject = `campaign:${String(campaignId).slice(0, 40)}`;
    const g = gate('VIEW_PROGRESS', auth, subject); if (g) return g;
    const cur = await loadCampaign(campaignId); if ('error' in cur) return failed(cur.error, []);
    const { progress, missing } = await loadProgressOf(cur);
    if (missing > 0) return failed('STORAGE_INCONSISTENT:ITEMS_MISSING', [], [`missing:${missing}`]);
    const full = isAdministratorContext(auth) || auth.roles.includes('APPROVER');
    const dto: CampaignProgressDto = {
      campaignId: progress.campaignId, status: progress.status, version: progress.version, asOfUtc: progress.asOfUtc, itemCount: progress.itemCount, itemsRead: progress.itemsRead, byStatus: progress.byStatus, overdueCount: progress.overdueCount,
      completion: { met: progress.completion.met, unmet: full ? progress.completion.unmet : [] },
      detail: full ? { byAssignee: progress.byAssignee, overdueItemIds: progress.overdueItemIds } : null,
    };
    return done(dto, []);
  }

  async function listItems(auth: AuthContext, campaignId: string, page: PageRequest, heldSlotIds: readonly string[] = []): Promise<ServiceResult<Page<ItemViewDto>>> {
    const g = gate('LIST_ITEMS', auth, `campaign:${String(campaignId).slice(0, 40)}`); if (g) return g;
    const lim = clampLimit(page); if (lim === null) return failed('INPUT_INVALID', [], ['PAGE_LIMIT_INVALID']);
    const cur = await loadCampaign(campaignId); if ('error' in cur) return failed(cur.error, []);
    const c = campaignPayloadOf(cur.record);
    const start = page.cursor === null || page.cursor === undefined ? 0 : Number(page.cursor);
    if (!Number.isInteger(start) || start < 0 || start > c.itemRecordIds.length || !/^\d+$/.test(String(page.cursor ?? '0'))) return failed('INPUT_INVALID', [], ['CURSOR_INVALID']);
    const decisions = await readDecisions(c.itemRecordIds);
    const dmap = new Map<string, ItemDecisionSummary>(); for (const d of decisions) { const x = dmap.get(d.itemRecordId); if (!x || d.decidedAtUtc > x.decidedAtUtc) dmap.set(d.itemRecordId, d); }
    const now = nowUtc();
    const out: ItemViewDto[] = []; let i = start, scanned = 0;
    while (i < c.itemRecordIds.length && out.length < lim && scanned < MAX_SCAN_PER_PAGE) {
      const id = c.itemRecordIds[i]; i++; scanned++;
      const li = await loadItem(id); if ('error' in li) return failed(li.error, []);
      const ip = itemPayloadOf(li.view);
      if (viewTierForItem(auth, ip.assignment?.assignee ?? null, heldSlotIds) === null) continue;   // a reviewer never learns that other items exist beyond the aggregate counts
      const status = itemStatusOf(li.record, dmap.get(id) ?? null, c.template);
      const dto = projectItemForViewer(auth, {
        itemId: id, campaignId: c.rootRecordId, itemType: ip.itemType, projectId: ip.projectId, status, isOverdue: isItemOverdue(c.status, status, effectiveDueUtc(li.record, cur.record), now),
        reviewable: ip.reviewable, notReviewableReasons: ip.notReviewableReasons, indicative: ip.indicative, evidenceSupport: ip.evidenceSupport, dueAtUtc: ip.assignment ? ip.assignment.dueAtUtc : c.period.dueAtUtc,
        assignee: ip.assignment?.assignee ?? null, separation: ip.assignment?.separation ?? 'NONE', seq: ip.seq,
      }, heldSlotIds);
      if (dto) out.push(dto);
    }
    const more = i < c.itemRecordIds.length;
    return done({ items: out, nextCursor: more ? String(i) : null, total: null, truncated: more }, []);
  }

  /** Re-verify the stored campaign: lineage, immutable evidence binding, template hash, item bindings. Reads every item head (bounded by MAX_CAMPAIGN_ITEMS). */
  async function verifyCampaign(auth: AuthContext, campaignId: string, opts: { expectedEvidenceHash?: string } = {}): Promise<ServiceResult<{ ok: boolean; problems: string[] }>> {
    const g = gate('VIEW_CAMPAIGN', auth, `campaign:${String(campaignId).slice(0, 40)}`); if (g) return g;
    if (!(isAdministratorContext(auth) || auth.roles.includes('APPROVER'))) return failed('DENIED:ROLE_NOT_ASSIGNED', []);
    const cur = await loadCampaign(campaignId); if ('error' in cur) return failed(cur.error, []);
    const versions: GovernanceRecord[] = [];
    let id: string | null = cur.head.recordId;
    while (id !== null) {
      const rec = parseRecord(await deps.kv.get(recordKey('CAMPAIGN', id)));
      if (!rec) return done({ ok: false, problems: ['VERSION_RECORD_MISSING_OR_CORRUPT'] }, []);
      versions.push(rec);
      id = rec.supersedes ? rec.supersedes.recordId : null;
    }
    const { items, missing } = await readAllItems(campaignPayloadOf(cur.record));
    const r = verifyCampaignIntegrity(versions, items, opts);
    const problems = missing > 0 && cur.head.materialized >= campaignPayloadOf(cur.record).itemRecordIds.length ? [...r.problems, 'ITEM_RECORD_MISSING'] : r.problems;
    return done({ ok: problems.length === 0, problems: [...new Set(problems)].sort() }, []);
  }

  return { reviewItemView, campaignSignoffView, createTemplate, listTemplates, advanceRecurrence, previewScope, createCampaign, materializeItems, transitionCampaign, assignItem, reviseCampaignForNewEvidence, getCampaign, listCampaigns, getProgress, listItems, verifyCampaign };
}

// ---- Lane 4 DTOs ---------------------------------------------------------------------------------------------------------------------------------

export interface CampaignSummaryDto {
  readonly campaignId: string; readonly campaignKey: string; readonly revision: number; readonly status: CampaignStatus; readonly version: number;
  readonly template: { readonly templateId: string; readonly version: number };
  readonly period: CampaignPeriod; readonly isPastDue: boolean; readonly series: { readonly seriesId: string; readonly index: number } | null;
  readonly evidence: { readonly snapshotId: string; readonly contentHash: string; readonly collectedAtUtc: string; readonly coverageOverall: string; readonly legacy: boolean; readonly collectionContext: string; /** S1b: authority DERIVED at read time from the stored evidence reference (never stored, never a grant). */ readonly authority: CollectionAuthority; readonly authorityNotice: string | null };
  readonly counts: { readonly itemCount: number; readonly reviewableCount: number; readonly notReviewableCount: number; readonly materialized: number };
  readonly rebasedFromCampaignId: string | null;
  /** R77: how person references in this campaign are protected. LEGACY_UNKEYED_V1 = stored before R76F: pseudonyms (and an unkeyed creation fingerprint over them) sit inside the hashed record; weaker guarantee, readable, transformable. */
  readonly attributionGuarantee: 'KEYED_COMMITMENT_V2' | 'LEGACY_UNKEYED_V1' | 'NO_PERSON_REFERENCES';
}
export interface TemplateSummaryDto { readonly templateId: string; readonly version: number; readonly name: string; readonly dueOffsetDays: number; readonly recurrence: CampaignTemplate['recurrence']; readonly completion: CampaignTemplate['completion']; readonly templateHash: string }
export type RecurrenceAdvance =
  | { status: 'NOT_A_SERIES' } | { status: 'NOT_YET_DUE'; at: string } | { status: 'UP_TO_DATE'; at: string }
  | { status: 'CREATED'; campaignId: string; index: number; skipped: number[]; skippedCount: number };
export interface CampaignProgressDto {
  readonly campaignId: string; readonly status: CampaignStatus; readonly version: number; readonly asOfUtc: string; readonly itemCount: number; readonly itemsRead: number;
  readonly byStatus: CampaignProgress['byStatus']; readonly overdueCount: number; readonly completion: { readonly met: boolean; readonly unmet: readonly string[] };
  /** Per-assignee table and overdue item ids: administrator and approver only (null for reviewers and read-only viewers). */
  readonly detail: { readonly byAssignee: CampaignProgress['byAssignee']; readonly overdueItemIds: readonly string[] } | null;
}

function summaryOf(rec: GovernanceRecord, materialized: number, nowUtc: string): CampaignSummaryDto {
  const p = campaignPayloadOf(rec);
  return {
    campaignId: p.rootRecordId, campaignKey: p.campaignKey, revision: p.revision, status: p.status, version: p.version, template: { templateId: p.template.templateId, version: p.template.version },
    period: p.period, isPastDue: (p.status === 'ACTIVE' || p.status === 'CLOSING') && (parseUtcIso(nowUtc) as number) > (parseUtcIso(p.period.dueAtUtc) as number), series: p.series,
    evidence: { snapshotId: p.evidence.snapshotId, contentHash: p.evidence.contentHash, collectedAtUtc: p.evidence.collectedAtUtc, coverageOverall: p.evidence.coverage.overall, legacy: p.evidence.coverage.legacy, collectionContext: p.evidence.collectionContext , authority: authorityOfRef(p.evidence), authorityNotice: authorityNotice(authorityOfRef(p.evidence)) },
    counts: { itemCount: p.itemRecordIds.length, reviewableCount: p.scopeResolution.reviewableCount, notReviewableCount: p.scopeResolution.notReviewableCount, materialized },
    rebasedFromCampaignId: p.rebasedFrom?.recordId ?? null,
    attributionGuarantee: p.attrVersion === 2 ? 'KEYED_COMMITMENT_V2' : (p.approvers ?? []).length > 0 ? 'LEGACY_UNKEYED_V1' : 'NO_PERSON_REFERENCES',
  };
}
function clampLimit(page: PageRequest): number | null {
  if (!page || !Number.isInteger(page.limit) || page.limit < 1 || page.limit > MAX_PAGE_LIMIT) return null;
  return page.limit;
}
const contentHashEq = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
/** Prefix of every campaign head key (a test asserts lineageHeadKey('CAMPAIGN', id) starts with it). Used to enumerate campaigns. */
export const CAMPAIGN_HEAD_PREFIX = `${KEY_FAMILIES.LINEAGE_HEAD.prefix}campaign:`;
